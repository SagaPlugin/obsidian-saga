// The writing rails: Formatting attached to the writing host's left edge, Analysis to the inner edge of
// its vertical scrollbar. One controller owns the rails of the analysed surface (the manuscript stack or
// an eligible native Markdown editor), measures only that host, and retracts each rail independently
// behind a slim handle when its margin is too narrow. `main.ts` owns session state; the rail contents
// are built by `formatting-rail.ts` and `analysis-toolbar.ts`.
import type { EditorView } from '@codemirror/view';
import { isDomInstance } from '../shared/dom-instance';
import { buildFormattingRail } from './formatting-rail';
import { buildAnalysisRail, type AnalysisRailHost } from './analysis-toolbar';
import { RailPresence, railHandle, railPlacement, railShoulders, railSpace, type RailSpace, type RailState } from './writing-rail-model';

export type RailSide = 'left' | 'right';

/** What a rail's controls tell the rail frame. */
export interface RailContent {
	/** Reflect session state on the controls. */
	sync(): void;
	/** Whether a menu or flyout of this rail is open, which holds a revealed rail open. */
	holding(): boolean;
	/** Re-place open menus after the rail moved or scrolled. */
	reposition(): void;
	dispose(): void;
}

/** What the rail frame offers its controls. */
export interface RailContext {
	readonly side: RailSide;
	/**
	 * Place a menu or flyout beside its trigger: opened inward, centred on the trigger, kept inside the
	 * host's writing area and outside the rail's scroll clip. The panel must already be displayed.
	 */
	placeFlyout(trigger: HTMLElement, panel: HTMLElement): void;
	/** A menu or flyout closed; a revealed rail may retract after its grace. */
	released(): void;
}

export interface WritingRailsHost extends AnalysisRailHost {
	/** The analysed surface's rail host, or null when it has none. */
	container(): HTMLElement | null;
	/** Rails in any window, so a moved surface never leaves one behind. */
	queryAll<T extends Element = Element>(selector: string): T[];
	/** The editor formatting applies to: the focused or last writing target of the analysed surface. */
	formattingEditor(): EditorView | null;
}

/** Where a rail (or its retracted strip) stands, in host coordinates, for the scrollbar bridge. */
export interface RailBridgeSpan { top: number; height: number; shoulderTop: number; shoulderBottom: number }

const FLYOUT_GAP = 6;
const FLYOUT_MARGIN = 8;
const FLYOUT_MIN_WIDTH = 160;
const px = (value: number): string => `${Math.round(value)}px`;
const BRIDGE_PROPERTIES = ['--saga-bridge-width', '--saga-bridge-top', '--saga-bridge-height', '--saga-bridge-shoulder-top', '--saga-bridge-shoulder-bottom'] as const;
/**
 * Marks the rail host for the stylesheet. An attribute, not a class: a native note's host is the
 * `.cm-editor`, whose whole `class` attribute CodeMirror rewrites on every focus or theme change, which
 * would strip a class and leave the strips and the gutter bridge unstyled. CodeMirror leaves
 * attributes it did not set alone.
 */
const HOST_ATTR = 'data-saga-rail-host';

/** One edge-attached rail: its frame, scrolling control list and retracted handle. */
class WritingRail implements RailContext {
	readonly frame: HTMLElement;
	private readonly list: HTMLElement;
	private readonly handle: HTMLButtonElement;
	private readonly content: RailContent;
	private readonly presence: RailPresence;
	private readonly doc: Document;
	private space: RailSpace | null = null;
	private span: RailBridgeSpan | null = null;
	private scrolls = false;

	constructor(
		private readonly host: HTMLElement,
		readonly side: RailSide,
		name: string,
		label: string,
		listRole: 'toolbar' | 'group',
		build: (list: HTMLElement, rail: RailContext) => RailContent,
		/** The right rail continues across the scrollbar gutter; it reports where it stands, or null while hidden. */
		private readonly bridge?: (span: RailBridgeSpan | null) => void,
	) {
		this.doc = host.ownerDocument;
		const win = this.doc.defaultView ?? window;
		const id = `saga-writing-rail-${name}`;
		this.frame = host.createDiv({ cls: `saga-writing-rail mod-${side} is-pending`, attr: { id, 'data-rail': name } });
		this.frame.inert = true;
		this.list = this.frame.createDiv({ cls: 'saga-writing-rail-list', attr: { role: listRole, 'aria-label': label } });
		this.frame.createDiv({ cls: 'saga-writing-rail-fade mod-top', attr: { 'aria-hidden': 'true' } });
		this.frame.createDiv({ cls: 'saga-writing-rail-fade mod-bottom', attr: { 'aria-hidden': 'true' } });
		this.handle = host.createEl('button', { cls: `saga-writing-rail-handle mod-${side}`,
			attr: { type: 'button', 'aria-label': `Show ${label.toLowerCase()}`, title: `Show ${label.toLowerCase()}`, 'aria-controls': id, 'aria-expanded': 'false' } });
		this.handle.createSpan({ cls: 'saga-writing-rail-grip', attr: { 'aria-hidden': 'true' } });
		this.presence = new RailPresence({
			setTimeout: (callback, delay) => win.setTimeout(callback, delay),
			clearTimeout: id => win.clearTimeout(id),
		}, () => this.held(), state => this.render(state));
		this.content = build(this.list, this);

		// Hover reveals after a pause without taking the editor's focus; a press reveals at once.
		this.handle.addEventListener('pointerenter', () => this.presence.hoverHandle(true));
		this.handle.addEventListener('pointerleave', () => this.presence.hoverHandle(false));
		this.handle.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
		this.handle.addEventListener('click', event => {
			event.preventDefault(); event.stopPropagation();
			this.presence.reveal();
			// A keyboard activation (detail 0) continues into the rail; a pointer leaves focus in the editor.
			// The revealed rail covers the handle, so the pointer is inside it and leaving it releases it.
			if (event.detail === 0) this.focusFirstControl();
		});
		this.frame.addEventListener('pointerenter', () => this.presence.keep());
		this.frame.addEventListener('pointerleave', () => this.presence.release());
		this.frame.addEventListener('focusin', () => this.presence.keep());
		this.frame.addEventListener('focusout', event => {
			if (!(isDomInstance(event.relatedTarget, Node) && this.frame.contains(event.relatedTarget))) this.presence.release();
		});
		this.list.addEventListener('scroll', () => { this.updateFades(); this.content.reposition(); }, { passive: true });
	}

	get connected(): boolean { return this.frame.parentElement === this.host && this.handle.parentElement === this.host; }

	/** Width and natural height, read before any rail is written. */
	read(): { width: number; natural: number } {
		const borders = this.frame.offsetHeight - this.frame.clientHeight;
		return { width: this.frame.offsetWidth, natural: this.list.scrollHeight + borders };
	}

	/** Apply one measurement of the host. */
	apply(space: RailSpace, size: { width: number; natural: number }, bridged: boolean): void {
		this.space = space;
		const free = this.side === 'left' ? space.left : space.right;
		const inset = this.side === 'left' ? 0 : space.rightInset;
		const placement = railPlacement(space.areaTop, space.areaHeight, size.natural);
		const shoulders = railShoulders(space.areaTop, space.areaHeight, placement);
		const handle = railHandle(free, bridged);
		this.scrolls = placement.scrolls;
		// The rail and its retracted strip share one vertical footprint and its shoulders.
		const vertical = { '--saga-rail-top': px(placement.top), '--saga-rail-height': px(placement.height),
			'--saga-rail-shoulder-top': px(shoulders.top), '--saga-rail-shoulder-bottom': px(shoulders.bottom), '--saga-rail-inset': px(inset) };
		this.frame.setCssProps(vertical);
		this.frame.toggleClass('is-scrollable', placement.scrolls);
		// A strip narrowed at minimal margins narrows its shoulders with it, so they never overhang it.
		this.handle.setCssProps({ ...vertical, '--saga-rail-handle-width': px(handle.target), '--saga-rail-grip-width': px(handle.grip),
			'--saga-rail-shoulder-top': px(Math.min(shoulders.top, handle.grip)), '--saga-rail-shoulder-bottom': px(Math.min(shoulders.bottom, handle.grip)) });
		// Across a bridged gutter the shoulders are drawn at the workspace boundary instead.
		this.frame.toggleClass('is-bridged', bridged);
		this.handle.toggleClass('is-bridged', bridged);
		this.span = bridged ? { top: placement.top, height: placement.height, shoulderTop: shoulders.top, shoulderBottom: shoulders.bottom } : null;
		this.presence.measure(free, size.width);
		this.emitBridge();
		this.updateFades();
		this.content.reposition();
	}

	sync(): void { this.content.sync(); }

	placeFlyout(trigger: HTMLElement, panel: HTMLElement): void {
		const hostRect = this.host.getBoundingClientRect(), frameRect = this.frame.getBoundingClientRect();
		const triggerRect = trigger.getBoundingClientRect();
		const areaTop = hostRect.top + (this.space?.areaTop ?? 0);
		const areaBottom = areaTop + (this.space?.areaHeight ?? hostRect.height);
		const room = this.side === 'left'
			? hostRect.right - frameRect.right - FLYOUT_GAP - FLYOUT_MARGIN - (this.space?.rightInset ?? 0)
			: frameRect.left - hostRect.left - FLYOUT_GAP - FLYOUT_MARGIN;
		panel.setCssProps({ '--saga-rail-flyout-max-width': px(Math.max(FLYOUT_MIN_WIDTH, room)) });
		const height = panel.offsetHeight;
		let top = triggerRect.top + triggerRect.height / 2 - height / 2;
		top = Math.min(top, areaBottom - FLYOUT_MARGIN - height);
		top = Math.max(top, areaTop + FLYOUT_MARGIN);
		panel.setCssProps({ '--saga-rail-flyout-top': px(top - frameRect.top - this.frame.clientTop) });
	}

	released(): void { this.presence.release(); }

	dispose(): void {
		// Closing an open menu releases the rail, so the presence timers are cancelled after it.
		this.content.dispose();
		this.presence.dispose();
		this.bridge?.(null);
		this.frame.remove();
		this.handle.remove();
	}

	/** Focus, an open menu or the pointer hold a revealed rail open. */
	private held(): boolean {
		return this.frame.contains(this.doc.activeElement) || this.content.holding()
			|| this.frame.matches(':hover') || this.handle.matches(':hover');
	}

	private focusFirstControl(): void {
		this.list.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
	}

	private render(state: RailState): void {
		// A focused handle that is about to disappear hands focus to the rail it stood for.
		const handleFocused = this.doc.activeElement === this.handle;
		this.frame.toggleClass('is-pending', state === 'pending');
		this.frame.toggleClass('is-expanded', state === 'expanded');
		this.frame.toggleClass('is-retracted', state === 'retracted');
		this.frame.toggleClass('is-revealed', state === 'revealed');
		// A retracted rail leaves the tab order and the accessibility tree; its handle takes its place.
		this.frame.inert = state === 'pending' || state === 'retracted';
		this.handle.toggleClass('is-shown', state === 'retracted');
		this.handle.setAttr('aria-expanded', String(state === 'revealed'));
		if (handleFocused && state !== 'retracted') this.focusFirstControl();
		this.emitBridge();
	}

	/** The bridge follows whichever is shown, the rail or its strip; both stand in the same span. */
	private emitBridge(): void {
		this.bridge?.(this.presence.state === 'pending' ? null : this.span);
	}

	private updateFades(): void {
		const list = this.list;
		this.frame.toggleClass('can-scroll-up', this.scrolls && list.scrollTop > 0);
		this.frame.toggleClass('can-scroll-down', this.scrolls && list.scrollTop + list.clientHeight < list.scrollHeight - 1);
	}
}

/** The parts of a rail host whose geometry decides the rails. */
interface RailHostParts {
	scroller: HTMLElement;
	/** The element spanning the full writable line box; null while there is none. */
	lines: HTMLElement | null;
	gutters: HTMLElement | null;
	/** A stack with scenes but no editor yet: wait rather than expand over prose about to arrive. */
	loading: boolean;
}

function hostParts(host: HTMLElement): RailHostParts {
	if (host.hasClass('scrivenings-view-mount-wrapper')) {
		const scroller = host.querySelector<HTMLElement>('.scrivenings-scrollable-stack');
		const lines = scroller?.querySelector<HTMLElement>('.cm-content, .saga-stack-scene-failure') ?? null;
		return { scroller: scroller ?? host, lines, gutters: null, loading: !!scroller && !lines };
	}
	const scroller = host.querySelector<HTMLElement>(':scope > .cm-scroller') ?? host;
	return { scroller, lines: scroller.querySelector<HTMLElement>('.cm-content'), gutters: scroller.querySelector<HTMLElement>('.cm-gutters'), loading: false };
}

/**
 * Owns the rails of the analysed surface. Geometry is read only from that host, on its own resize
 * observations (host, scroller and line box) and on theme or text-size changes, coalesced into one
 * animation frame; nothing polls, and nothing is measured while another surface is analysed.
 */
export class WritingRails {
	private hostEl: HTMLElement | null = null;
	/** The window the rails, observer and timers were made for; a host moved to another window is rebuilt. */
	private hostDoc: Document | null = null;
	private rails: WritingRail[] = [];
	private observer: ResizeObserver | null = null;
	private parts: RailHostParts | null = null;
	private lineWidth = -1;
	private frameRequest: number | undefined;
	/** The scroller whose track carries the right rail's bridge, and the track's top in host coordinates. */
	private bridged: HTMLElement | null = null;
	private trackTop = 0;
	private gutter = 0;

	constructor(private readonly host: WritingRailsHost) {}

	/** Attach to the analysed surface's host, or follow it to a new one. Cheap when nothing changed. */
	mount(): void {
		const container = this.host.container();
		if (container && container === this.hostEl && this.rails.every(rail => rail.connected)
			&& this.hostDoc === container.ownerDocument) {
			this.track();
			this.sync();
			return;
		}
		this.teardown();
		// A surface that moved (another tab, window or pop-out) leaves nothing behind.
		for (const stray of this.host.queryAll<HTMLElement>('.saga-writing-rail, .saga-writing-rail-handle')) stray.remove();
		for (const stale of this.host.queryAll<HTMLElement>(`[${HOST_ATTR}]`)) stale.removeAttribute(HOST_ATTR);
		if (!container) return;
		this.hostEl = container;
		this.hostDoc = container.ownerDocument;
		container.setAttribute(HOST_ATTR, '');
		const editor = () => this.host.formattingEditor();
		this.rails = [
			new WritingRail(container, 'left', 'formatting', 'Formatting', 'toolbar', (list, rail) => buildFormattingRail(list, rail, editor)),
			new WritingRail(container, 'right', 'analysis', 'Analysis', 'group', (list, rail) => buildAnalysisRail(list, rail, this.host),
				span => this.paintBridge(span)),
		];
		// The host window's own observer, so a pop-out host is observed by its window.
		const win = container.ownerDocument.defaultView ?? window;
		this.observer = new win.ResizeObserver(entries => this.resized(entries));
		this.observer.observe(container);
		this.track();
		this.sync();
		this.schedule();
	}

	/** Reflect session state (highlighting modes, active panel) on the rails. */
	sync(): void { for (const rail of this.rails) rail.sync(); }

	/** Theme, text size or presentation changed: measure again. */
	relayout(): void { this.schedule(); }

	dispose(): void {
		this.teardown();
		for (const stray of this.host.queryAll<HTMLElement>('.saga-writing-rail, .saga-writing-rail-handle')) stray.remove();
		for (const stale of this.host.queryAll<HTMLElement>(`[${HOST_ATTR}]`)) stale.removeAttribute(HOST_ATTR);
	}

	/** Observe the host's current scroller and line box; scenes and editors can be replaced under it. */
	private track(): void {
		const host = this.hostEl;
		if (!host || !this.observer) return;
		const next = hostParts(host);
		const previous = this.parts;
		if (previous && previous.scroller === next.scroller && previous.lines === next.lines
			&& previous.gutters === next.gutters && previous.loading === next.loading) return;
		for (const element of [previous?.scroller, previous?.lines, previous?.gutters]) {
			if (element && element !== host) this.observer.unobserve(element);
		}
		for (const element of [next.scroller, next.lines, next.gutters]) {
			if (element && element !== host) this.observer.observe(element);
		}
		if (previous?.scroller !== next.scroller) this.clearBridge();
		this.parts = next;
		this.lineWidth = -1;
		this.schedule();
	}

	private resized(entries: ResizeObserverEntry[]): void {
		let relevant = false;
		for (const entry of entries) {
			// The line box grows taller with every new line; only its width moves the margins.
			if (entry.target === this.parts?.lines) {
				if (entry.contentRect.width === this.lineWidth) continue;
				this.lineWidth = entry.contentRect.width;
			}
			relevant = true;
		}
		if (relevant) this.schedule();
	}

	private schedule(): void {
		const host = this.hostEl;
		if (!host || this.frameRequest !== undefined) return;
		const win = this.hostDoc?.defaultView ?? window;
		this.frameRequest = win.requestAnimationFrame(() => { this.frameRequest = undefined; this.layout(); });
	}

	/** Read the host's geometry once, then write every rail. */
	private layout(): void {
		const host = this.hostEl, parts = this.parts;
		if (!host?.isConnected || !parts) return;
		const hostRect = host.getBoundingClientRect();
		if (!hostRect.width || !hostRect.height || parts.loading) return;
		const scroller = parts.scroller, scrollerRect = scroller.getBoundingClientRect();
		const space = railSpace({
			host: hostRect,
			scroller: scrollerRect,
			scrollbarInnerEdge: scrollerRect.left + scroller.clientLeft + scroller.clientWidth,
			scrollerBorderTop: scroller.clientTop,
			lines: this.lineBox(parts),
		});
		// Only Obsidian's styled scrollbars have a track Saga can paint; native ones keep the rail's own joins.
		const bridgeable = scroller !== host && space.gutter > 0 && host.ownerDocument.body.hasClass('styled-scrollbars');
		this.gutter = bridgeable ? space.gutter : 0;
		this.trackTop = space.trackTop;
		const sizes = this.rails.map(rail => rail.read());
		this.rails.forEach((rail, index) => rail.apply(space, sizes[index]!, rail.side === 'right' && bridgeable));
	}

	/**
	 * Continue the right rail across the scrollbar gutter to the workspace boundary. The surface, border
	 * and shoulders are painted as the scroller's own track background within the rail's span, so the
	 * native thumb stays on top, in place and interactive, and nothing outside the span changes.
	 */
	private paintBridge(span: RailBridgeSpan | null): void {
		const scroller = this.parts?.scroller;
		if (!span || !scroller || !this.gutter) { this.clearBridge(); return; }
		if (this.bridged !== scroller) this.clearBridge();
		this.bridged = scroller;
		scroller.addClass('saga-rail-bridged');
		scroller.setCssProps({
			'--saga-bridge-width': px(this.gutter),
			'--saga-bridge-top': px(span.top - this.trackTop),
			'--saga-bridge-height': px(span.height),
			'--saga-bridge-shoulder-top': px(Math.min(span.shoulderTop, this.gutter)),
			'--saga-bridge-shoulder-bottom': px(Math.min(span.shoulderBottom, this.gutter)),
		});
	}

	private clearBridge(): void {
		const scroller = this.bridged;
		if (!scroller) return;
		this.bridged = null;
		scroller.removeClass('saga-rail-bridged');
		for (const name of BRIDGE_PROPERTIES) scroller.style.removeProperty(name);
	}

	/** The writable line box: the line element's content box, widened over any visible editor gutters. */
	private lineBox(parts: RailHostParts): { left: number; right: number } | null {
		const lines = parts.lines;
		if (!lines?.isConnected) return null;
		const rect = lines.getBoundingClientRect();
		const style = (lines.ownerDocument.defaultView ?? window).getComputedStyle(lines);
		let left = rect.left + (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.paddingLeft) || 0);
		const right = rect.right - (parseFloat(style.borderRightWidth) || 0) - (parseFloat(style.paddingRight) || 0);
		const gutters = parts.gutters?.isConnected ? parts.gutters.getBoundingClientRect() : null;
		if (gutters && gutters.width > 0) left = Math.min(left, gutters.left);
		return { left, right };
	}

	private teardown(): void {
		if (this.frameRequest !== undefined) {
			const win = this.hostDoc?.defaultView ?? window;
			win.cancelAnimationFrame(this.frameRequest);
			this.frameRequest = undefined;
		}
		this.observer?.disconnect();
		this.observer = null;
		for (const rail of this.rails) rail.dispose();
		this.clearBridge();
		this.rails = [];
		this.hostEl?.removeAttribute(HOST_ATTR);
		this.hostEl = null;
		this.hostDoc = null;
		this.parts = null;
		this.lineWidth = -1;
	}
}
