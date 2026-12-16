// The Analysis rail's controls: one Highlighting menu over the seven existing highlighting modes, then the
// participating-panel launchers. `main.ts` owns the session state and the panel coordinator; the rail frame
// (`writing-rails.ts`) owns placement, retraction and the host.
import { setIcon } from 'obsidian';
import { isDomInstance } from '../shared/dom-instance';
import type { RailContent, RailContext } from './writing-rails';

/** The highlighting modes in their established order, with their established icons and tooltips. */
export const HIGHLIGHT_MODES = [
	{ key: 'sentenceLength', label: 'Sentence length', icon: 'lines-of-text', title: 'Toggle Sentence Length Analysis' },
	{ key: 'paragraphLength', label: 'Paragraph length', icon: 'text', title: 'Toggle Paragraph Length Analysis' },
	{ key: 'dialogueHighlight', label: 'Dialogue highlight', icon: 'quote', title: 'Toggle Dialogue Highlight' },
	{ key: 'passiveHighlight', label: 'Passive voice', icon: 'mic-off', title: 'Toggle Passive Voice Highlights' },
	{ key: 'filterWords', label: 'Filter words', icon: 'eye-off', title: 'Toggle Filter Words Highlight' },
	{ key: 'showVsTell', label: 'Show vs Tell', icon: 'eye', title: 'Toggle Show vs Tell Detection' },
	{ key: 'wordWatcher', label: 'Word watcher', icon: 'alert-triangle', title: 'Toggle Word Watcher (forbidden words and -ly adverbs)' },
] as const;
export type HighlightMode = typeof HIGHLIGHT_MODES[number]['key'];

/** Panel entries after the Highlighting control, in their established order. */
export const TOOLBAR_PANELS = [
	{ key: 'proseAnalysis', icon: 'scan-text', title: 'Open Editorial side panel' },
	{ key: 'echoFinder', icon: 'refresh-cw', title: 'Open Note Echo Finder Sidepanel' },
	{ key: 'comments', icon: 'message-square', title: 'Open Comments Sidepanel' },
	{ key: 'dictionary', icon: 'book-open', title: 'Open dictionary side panel' },
	{ key: 'thesaurus', icon: 'book-copy', title: 'Open thesaurus side panel' },
	{ key: 'internalLinks', icon: 'link', title: 'Open Internal links side panel' },
	{ key: 'plot', icon: 'network', title: 'Toggle Plot side panel' },
] as const;
export type ToolbarPanel = typeof TOOLBAR_PANELS[number]['key'];

export type HighlightStates = Record<HighlightMode, boolean>;

/**
 * The one state action for the Highlighting menu and Editorial Metrics. Sentence and paragraph length are
 * mutually exclusive; Dialogue highlight suppresses both in the editor without changing their state.
 * Returns whether anything changed.
 */
export function applyHighlightMode(states: HighlightStates, key: HighlightMode, enabled: boolean): boolean {
	if (states[key] === enabled) return false;
	if (enabled && key === 'sentenceLength') states.paragraphLength = false;
	if (enabled && key === 'paragraphLength') states.sentenceLength = false;
	states[key] = enabled;
	return true;
}

export const activeHighlightCount = (states: Readonly<HighlightStates>): number =>
	HIGHLIGHT_MODES.reduce((count, mode) => count + (states[mode.key] ? 1 : 0), 0);

/** Whether an enabled mode is currently hidden by another (length modes under Dialogue highlight). */
export const highlightSuppressed = (states: Readonly<HighlightStates>, key: HighlightMode): boolean =>
	states.dialogueHighlight && (key === 'sentenceLength' || key === 'paragraphLength');

export interface AnalysisRailHost {
	readonly states: Readonly<HighlightStates & Record<ToolbarPanel, boolean>>;
	isEnabled(): boolean;
	toggleMode(key: HighlightMode): void;
	clearModes(): void;
	togglePanel(key: ToolbarPanel): void;
}

const HOVER_OPEN_DELAY = 500;
const HOVER_CLOSE_DELAY = 300;

/** The Highlighting control: hover (500 ms) or click/keyboard opens; a short grace period spans the gap. */
class HighlightMenu {
	readonly wrapper: HTMLElement;
	private readonly trigger: HTMLButtonElement;
	private readonly badge: HTMLElement;
	private readonly menu: HTMLElement;
	private readonly items = new Map<HighlightMode, HTMLButtonElement>();
	private readonly clear: HTMLButtonElement;
	private openedBy: 'hover' | 'pinned' | null = null;
	private openTimer: number | undefined;
	private closeTimer: number | undefined;
	private readonly doc: Document;
	private readonly win: Window;

	constructor(parent: HTMLElement, private readonly host: AnalysisRailHost, private readonly rail: RailContext) {
		this.doc = parent.ownerDocument;
		this.win = this.doc.defaultView ?? window;
		this.wrapper = parent.createDiv('saga-highlight-control');
		this.trigger = this.wrapper.createEl('button', { cls: 'saga-rail-button mod-analysis saga-highlight-trigger',
			attr: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'Highlighting' } });
		setIcon(this.trigger, 'highlighter');
		this.badge = this.trigger.createSpan({ cls: 'saga-highlight-count', attr: { 'aria-hidden': 'true' } });
		this.menu = this.wrapper.createDiv({ cls: 'saga-highlight-menu', attr: { role: 'menu', 'aria-label': 'Highlighting', tabindex: '-1' } });
		this.menu.createDiv({ cls: 'saga-highlight-menu-title', text: 'Highlighting' });
		for (const mode of HIGHLIGHT_MODES) {
			const item = this.menu.createEl('button', { cls: 'saga-highlight-item',
				attr: { type: 'button', role: 'menuitemcheckbox', 'aria-checked': 'false', title: mode.title, 'data-highlight-mode': mode.key, tabindex: '-1' } });
			setIcon(item.createSpan('saga-highlight-item-icon'), mode.icon);
			item.createSpan({ cls: 'saga-highlight-item-label', text: mode.label });
			setIcon(item.createSpan('saga-highlight-item-check'), 'check');
			this.keepEditorFocus(item);
			item.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); this.host.toggleMode(mode.key); });
			this.items.set(mode.key, item);
		}
		this.menu.createDiv({ cls: 'saga-highlight-menu-separator', attr: { 'aria-hidden': 'true' } });
		this.clear = this.menu.createEl('button', { cls: 'saga-highlight-item saga-highlight-clear',
			attr: { type: 'button', role: 'menuitem', tabindex: '-1', title: 'Turn off every highlighting mode. Comments, author highlights and Harper are not affected.' } });
		setIcon(this.clear.createSpan('saga-highlight-item-icon'), 'eraser');
		this.clear.createSpan({ cls: 'saga-highlight-item-label', text: 'Clear all' });
		this.keepEditorFocus(this.clear);
		this.clear.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); this.host.clearModes(); });

		this.keepEditorFocus(this.trigger);
		this.trigger.addEventListener('click', event => {
			event.preventDefault(); event.stopPropagation();
			if (!this.host.isEnabled()) return;
			// A keyboard activation (detail 0) moves focus into the menu; a pointer click keeps the editor's.
			if (this.openedBy === 'pinned') this.close(event.detail === 0);
			else this.open('pinned', event.detail === 0);
		});
		this.trigger.addEventListener('keydown', event => {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault();
				if (this.host.isEnabled()) this.open('pinned', true, event.key === 'ArrowUp' ? 'last' : 'first');
			}
		});
		this.trigger.addEventListener('pointerenter', () => {
			if (this.openedBy || !this.host.isEnabled()) return;
			this.win.clearTimeout(this.openTimer);
			this.openTimer = this.win.setTimeout(() => { this.openTimer = undefined; this.open('hover', false); }, HOVER_OPEN_DELAY);
		});
		this.trigger.addEventListener('pointerleave', () => { this.win.clearTimeout(this.openTimer); this.openTimer = undefined; });
		this.wrapper.addEventListener('pointerenter', () => { this.win.clearTimeout(this.closeTimer); this.closeTimer = undefined; });
		this.wrapper.addEventListener('pointerleave', () => { if (this.openedBy === 'hover') this.scheduleClose(); });
		this.menu.addEventListener('keydown', event => this.onMenuKey(event));
		this.sync();
	}

	private keepEditorFocus(element: HTMLElement): void {
		// As on every rail control: a pointer press keeps the editor's focus and selection.
		element.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
	}

	get isOpen(): boolean { return this.openedBy !== null; }

	sync(): void {
		const states = this.host.states;
		const count = activeHighlightCount(states);
		this.trigger.toggleClass('is-active', count > 0);
		this.badge.setText(count ? String(count) : '');
		this.badge.toggleClass('is-hidden', !count);
		const label = count ? `Highlighting (${count} active)` : 'Highlighting';
		this.trigger.setAttr('aria-label', label);
		this.trigger.setAttr('title', label);
		for (const mode of HIGHLIGHT_MODES) {
			const item = this.items.get(mode.key)!, active = states[mode.key], suppressed = active && highlightSuppressed(states, mode.key);
			item.setAttr('aria-checked', String(active));
			item.toggleClass('is-active', active);
			item.toggleClass('is-suppressed', suppressed);
			item.setAttr('title', suppressed ? `${mode.title}. Paused while Dialogue highlight is on.` : mode.title);
		}
		this.clear.disabled = !count;
	}

	open(by: 'hover' | 'pinned', focusMenu: boolean, focus: 'first' | 'last' = 'first'): void {
		this.win.clearTimeout(this.openTimer); this.openTimer = undefined;
		this.win.clearTimeout(this.closeTimer); this.closeTimer = undefined;
		const wasOpen = this.isOpen;
		// Pinning an open hover menu keeps it open; hover never unpins.
		this.openedBy = by === 'pinned' || this.openedBy === 'pinned' ? 'pinned' : 'hover';
		if (!wasOpen) {
			this.sync();
			this.wrapper.addClass('is-open');
			this.trigger.setAttr('aria-expanded', 'true');
			this.position();
			this.doc.addEventListener('pointerdown', this.onOutsidePointer, true);
			this.doc.addEventListener('keydown', this.onDocumentKey, true);
		}
		if (focusMenu) this.focusItem(focus === 'first' ? 0 : -1);
	}

	close(returnFocus = false): void {
		this.win.clearTimeout(this.openTimer); this.openTimer = undefined;
		this.win.clearTimeout(this.closeTimer); this.closeTimer = undefined;
		if (!this.isOpen) return;
		const hadFocus = this.menu.contains(this.doc.activeElement);
		this.openedBy = null;
		this.wrapper.removeClass('is-open');
		this.trigger.setAttr('aria-expanded', 'false');
		this.doc.removeEventListener('pointerdown', this.onOutsidePointer, true);
		this.doc.removeEventListener('keydown', this.onDocumentKey, true);
		if (returnFocus || hadFocus) this.trigger.focus();
		this.rail.released();
	}

	/** Follow the trigger when the rail scrolls or moves. */
	reposition(): void { if (this.isOpen) this.position(); }

	private scheduleClose(): void {
		this.win.clearTimeout(this.closeTimer);
		this.closeTimer = this.win.setTimeout(() => {
			this.closeTimer = undefined;
			// Keyboard focus inside the menu keeps it open.
			if (this.openedBy === 'hover' && !this.menu.contains(this.doc.activeElement)) this.close();
		}, HOVER_CLOSE_DELAY);
	}

	/** Open inward beside the trigger, kept inside the host's writing area so narrow panes and pop-outs keep it visible. */
	private position(): void { this.rail.placeFlyout(this.trigger, this.menu); }

	private readonly onOutsidePointer = (event: PointerEvent): void => {
		if (isDomInstance(event.target, Node) && this.wrapper.contains(event.target)) return;
		this.close();
	};

	private readonly onDocumentKey = (event: KeyboardEvent): void => {
		if (event.key !== 'Escape') return;
		event.preventDefault(); event.stopPropagation();
		this.close(this.menu.contains(this.doc.activeElement) || this.doc.activeElement === this.trigger);
	};

	private focusable(): HTMLButtonElement[] {
		return [...this.items.values(), this.clear].filter(item => !item.disabled);
	}

	private focusItem(index: number): void {
		const items = this.focusable();
		if (!items.length) return;
		items[(index + items.length) % items.length]!.focus();
	}

	private onMenuKey(event: KeyboardEvent): void {
		const items = this.focusable();
		const current = items.findIndex(item => item === this.doc.activeElement);
		if (event.key === 'ArrowDown') { event.preventDefault(); this.focusItem(current + 1); }
		else if (event.key === 'ArrowUp') { event.preventDefault(); this.focusItem(current < 0 ? -1 : current - 1); }
		else if (event.key === 'Home') { event.preventDefault(); this.focusItem(0); }
		else if (event.key === 'End') { event.preventDefault(); this.focusItem(-1); }
		else if (event.key === 'Tab') this.close();
	}

	dispose(): void {
		this.close();
		this.win.clearTimeout(this.openTimer); this.win.clearTimeout(this.closeTimer);
		this.openTimer = undefined; this.closeTimer = undefined;
	}
}

/** Builds the Analysis rail's controls into `list`: the Highlighting menu, then the panel launchers. */
export function buildAnalysisRail(list: HTMLElement, rail: RailContext, host: AnalysisRailHost): RailContent {
	const menu = new HighlightMenu(list, host, rail);
	list.createDiv({ cls: 'saga-rail-separator', attr: { 'aria-hidden': 'true' } });
	const launchers = TOOLBAR_PANELS.map(panel => {
		const button = list.createEl('button', { cls: 'saga-rail-button mod-analysis',
			attr: { type: 'button', 'aria-label': panel.title, title: panel.title, 'aria-pressed': 'false', 'data-analysis-state': panel.key } });
		setIcon(button, panel.icon);
		// The press guard keeps the editor's selection; one click (pointer, or Enter/Space) toggles once.
		button.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
		button.addEventListener('click', event => {
			event.preventDefault(); event.stopPropagation();
			if (host.isEnabled()) host.togglePanel(panel.key);
		});
		return { key: panel.key, button };
	});
	const sync = (): void => {
		for (const { key, button } of launchers) {
			const active = !!host.states[key];
			button.toggleClass('is-active', active);
			button.setAttr('aria-pressed', String(active));
		}
		menu.sync();
	};
	sync();
	return { sync, holding: () => menu.isOpen, reposition: () => menu.reposition(), dispose: () => menu.dispose() };
}
