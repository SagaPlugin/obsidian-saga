import { Component, MarkdownView, type App } from 'obsidian';
import { Compartment, EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

interface DispatchedCommand { id: string }
interface CommandDispatcher { executeCommandById(id: string): boolean; executeCommand?(command: DispatchedCommand, event?: unknown): boolean }
const historyCompartment = new Compartment();
type GatedMethod = 'executeCommand' | 'executeCommandById';
interface CommandGate { decisions: Set<(id: string) => boolean>; method: GatedMethod; wrapped: unknown; descriptor: PropertyDescriptor | undefined; }
const commandGates = new WeakMap<CommandDispatcher, CommandGate>();
/**
 * Hotkeys and the palette call `executeCommand` directly (Obsidian 1.15.1); `executeCommandById` delegates to it.
 * Gating `executeCommand` therefore covers all three, and each command is decided exactly once. A dispatcher without
 * it (test doubles) is gated at `executeCommandById`. Shared by every overlay that hides a live editor.
 */
export function installHistoryCommandGate(dispatcher: CommandDispatcher, decide: (id: string) => boolean): () => void {
	let held = commandGates.get(dispatcher);
	if (!held) {
		const decisions = new Set<(id: string) => boolean>();
		const allowed = (id: string) => [...decisions].every(decision => decision(id));
		if (typeof dispatcher.executeCommand === 'function') {
			const original = dispatcher.executeCommand.bind(dispatcher);
			const wrapped = (command: DispatchedCommand, event?: unknown): boolean => !command?.id || allowed(command.id) ? original(command, event) : false;
			held = { decisions, method: 'executeCommand', wrapped, descriptor: Object.getOwnPropertyDescriptor(dispatcher, 'executeCommand') };
			dispatcher.executeCommand = wrapped;
		} else {
			const original = dispatcher.executeCommandById.bind(dispatcher);
			const wrapped = (id: string): boolean => allowed(id) ? original(id) : false;
			held = { decisions, method: 'executeCommandById', wrapped, descriptor: Object.getOwnPropertyDescriptor(dispatcher, 'executeCommandById') };
			dispatcher.executeCommandById = wrapped;
		}
		commandGates.set(dispatcher, held);
	}
	const gate = held; gate.decisions.add(decide);
	return () => {
		gate.decisions.delete(decide); if (gate.decisions.size) return;
		commandGates.delete(dispatcher);
		if (dispatcher[gate.method] !== gate.wrapped) return;
		if (gate.descriptor) Object.defineProperty(dispatcher, gate.method, gate.descriptor); else Reflect.deleteProperty(dispatcher, gate.method);
	};
}
export function historyEditorGuard() { return [EditorState.readOnly.of(true), EditorView.editable.of(false)]; }

/** Accepted Stage 0 seams, with one lifetime per real Markdown leaf. The native
 * buffer, mode, undo history and Properties remain the ordinary note's own. */
export class HistoryOverlayHost extends Component {
	root!: HTMLElement;
	private closed = false;
	private restore: (() => void) | null = null;
	constructor(private app: App, readonly view: MarkdownView, private foreground: () => boolean,
		private exited: () => void) { super(); }
	onload(): void {
		const view = this.view, path = view.file?.path, doc = view.contentEl.ownerDocument, win = doc.defaultView;
		if (!path || !win) throw new Error('History requires an attached native note.');
		const surfaces = Array.from(view.contentEl.children).filter((child): child is HTMLElement => child.instanceOf(win.HTMLElement) && child.matches('.markdown-source-view, .markdown-preview-view'));
		const commands = (this.app as unknown as { commands?: CommandDispatcher }).commands;
		if (!surfaces.length || surfaces.some(surface => !('inert' in surface)) || !commands?.executeCommandById) throw new Error('History cannot guard this native layout. The note remains available.');
		const focus = doc.activeElement as HTMLElement | null, mode = JSON.stringify(view.getState());
		const scroll = Array.from(view.contentEl.querySelectorAll<HTMLElement>('.cm-scroller, .markdown-preview-view')).map(element => ({ element, top: element.scrollTop, left: element.scrollLeft }));
		this.restore = () => {
			if (view.file?.path !== path || !view.contentEl.isConnected) return;
			for (const entry of scroll) if (entry.element.isConnected) { entry.element.scrollTop = entry.top; entry.element.scrollLeft = entry.left; }
			if (focus?.isConnected && view.contentEl.contains(focus)) focus.focus({ preventScroll: true });
			else if (view.getMode() === 'source') view.editor.focus();
		};
		if (view.getMode() === 'source') {
			const cm = (view.editor as unknown as { cm?: EditorView }).cm;
			if (!cm?.dom || !view.contentEl.contains(cm.dom) || cm.state.doc.toString() !== view.editor.getValue()) throw new Error('History cannot verify the native editor.');
			cm.dispatch({ effects: historyCompartment.get(cm.state) === undefined ? StateEffect.appendConfig.of(historyCompartment.of(historyEditorGuard())) : historyCompartment.reconfigure(historyEditorGuard()) });
			this.register(() => cm.dispatch({ effects: historyCompartment.reconfigure([]) }));
		}
		view.contentEl.addClass('saga-history-host'); this.register(() => view.contentEl.removeClass('saga-history-host'));
		this.root = view.contentEl.createDiv({ cls: 'saga-history-overlay', attr: { 'aria-label': 'Lore history', role: 'region' } }); this.register(() => this.root.remove());
		for (const surface of surfaces) {
			const inert = surface.inert, aria = surface.getAttribute('aria-hidden'); surface.inert = true; surface.setAttribute('aria-hidden', 'true'); surface.addClass('saga-history-covered');
			this.register(() => { surface.inert = inert; if (aria === null) surface.removeAttribute('aria-hidden'); else surface.setAttribute('aria-hidden', aria); surface.removeClass('saga-history-covered'); });
		}
		this.register(installHistoryCommandGate(commands, id => {
			if (!this.foreground()) return true;
			if (['command-palette:open', 'switcher:open', 'global-search:open', 'app:go-back', 'app:go-forward'].includes(id)
				|| id.startsWith('workspace:') || id.startsWith('saga:lore-history')) return true;
			if (['markdown:toggle-preview', 'markdown:toggle-source', 'app:open-settings'].includes(id)) { this.close(false); return true; }
			// Native document commands cannot edit the covered Latest buffer. Historical
			// controls receive normal browser undo/paste before hotkey propagation stops.
			return false;
		}));
		this.registerDomEvent(this.root, 'keydown', event => {
			if ((event.ctrlKey || event.metaKey) && ['p', 'o'].includes(event.key.toLowerCase()) || event.ctrlKey && event.key === 'Tab' || event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
			event.stopPropagation();
		});
		for (const type of ['beforeinput', 'paste', 'cut', 'drop'] as const) this.registerDomEvent(doc, type, event => { if (surfaces.some(surface => surface.contains(event.target as Node))) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
		this.registerDomEvent(doc, 'focusin', event => { if (surfaces.some(surface => surface.contains(event.target as Node))) this.root.querySelector('button')?.focus(); }, true);
		this.registerDomEvent(this.root, 'click', event => {
			if (!(event.target as Element | null)?.closest('a.internal-link') || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
			queueMicrotask(() => this.close(false));
		}, true);
		const validate = () => { if (view.leaf.view !== view || view.file?.path !== path || !view.contentEl.isConnected || !this.app.workspace.getLeavesOfType('markdown').includes(view.leaf) || JSON.stringify(view.getState()) !== mode) this.close(false); };
		this.registerEvent(this.app.workspace.on('file-open', validate)); this.registerEvent(this.app.workspace.on('layout-change', validate)); this.registerEvent(this.app.workspace.on('active-leaf-change', validate));
		this.registerEvent(this.app.vault.on('rename', validate)); this.registerEvent(this.app.vault.on('delete', file => { if (file === view.file) this.close(false); }));
		const observer = new win.MutationObserver(() => { if (surfaces.some(surface => surface.parentElement !== view.contentEl) || view.contentEl.ownerDocument !== doc || !this.root.isConnected) this.close(false); else validate(); });
		observer.observe(view.contentEl, { childList: true }); this.register(() => observer.disconnect());
	}
	close(focus = true): void { if (this.closed) return; this.closed = true; this.unload(); if (focus) this.restore?.(); this.restore = null; this.exited(); }
}
