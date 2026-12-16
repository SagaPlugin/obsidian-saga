import { FileView, MarkdownView, editorInfoField } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import type SagaPlugin from '../main';
import { AnalysisCache } from './analysis-cache';
import { forceRefreshEffect } from '../manuscript/editor/engine';
import { refreshHemingwayEffect } from '../manuscript/editor/hemingway-mode';
import { activeNotePathStore, currentlySelectedNodes, stackSceneFailures, stackTextBuffers } from '../core/store';
import { configuredPathContains, normalizeConfiguredRoot } from '../core/projects';

const STACK = 'manuscript-stack-view';

interface RegisteredEditor {
	manuscript: boolean;
	scenePath?: string;
	onFocusIn: () => void;
}

/** Owns the active writing surface, even while focus is in an analysis sidebar. */
export class AnalysisContext {
	readonly cache = new AnalysisCache();
	private leaf: WorkspaceLeaf | null = null;
	/** Obsidian's active leaf as last reported, a sidebar leaf included. */
	private workspaceLeaf: WorkspaceLeaf | null = null;
	private paths: string[] = [];
	private buffers: Record<string, string> = {};
	/** Stacked scenes whose editor failed to start; they have no text and are reported as unavailable, never empty. */
	private failures: ReadonlyMap<string, string> = new Map();
	private editors = new Map<EditorView, RegisteredEditor>();
	private lastFocusedEditor: EditorView | null = null;
	private activePath = '';
	private listeners = new Set<() => void>();
	private surfaceListeners = new Set<() => void>();
	private targetListeners = new Set<() => void>();
	private cleanup: (() => void)[] = [];
	private timer: number | undefined;
	private disposed = false;
	private surfaceRevision = 0;

	constructor(private plugin: SagaPlugin) {
		this.cleanup.push(currentlySelectedNodes.subscribe((paths: string[]) => {
			if (paths.length !== this.paths.length || paths.some((path, index) => path !== this.paths[index])) this.surfaceRevision++;
			this.paths = paths;
			if (this.isManuscript) this.schedule();
		}));
		this.cleanup.push(stackTextBuffers.subscribe((buffers: Record<string, string>) => {
			this.buffers = buffers;
			if (this.isManuscript) this.schedule();
		}));
		this.cleanup.push(stackSceneFailures.subscribe(failures => {
			const changed = failures.size !== this.failures.size || [...failures.keys()].some(path => !this.failures.has(path));
			this.failures = failures;
			if (changed && this.isManuscript) this.schedule();
		}));
		this.cleanup.push(activeNotePathStore.subscribe(path => {
			if (this.activePath === path) return;
			this.activePath = path;
			this.notifyTarget();
		}));
		plugin.registerEvent(plugin.app.workspace.on('editor-change', () => this.schedule()));
		plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', leaf => {
			this.workspaceLeaf = leaf;
			this.activate(leaf);
		}));
		plugin.registerEvent(plugin.app.workspace.on('file-open', () => this.activate(this.fileOpenSurface())));
		plugin.registerEvent(plugin.app.workspace.on('layout-change', () => {
			if (this.leaf && !plugin.app.workspace.getLeavesOfType(this.leaf.view.getViewType()).includes(this.leaf)) {
				this.activate(null);
			}
		}));
	}

	get activeLeaf(): WorkspaceLeaf | null { return this.leaf; }
	/** Changes whenever the analysed surface or its stack selection changes, so pending corrections can tell they are obsolete. */
	get surfaceGeneration(): number { return this.surfaceRevision; }
	/** Whether the analysed surface is in a pop-out window rather than the main window. */
	get inPopout(): boolean { return !!this.leaf && this.leaf.getContainer() !== this.plugin.app.workspace.rootSplit; }
	get isManuscript(): boolean { return this.leaf?.view.getViewType() === STACK; }
	get enabled(): boolean {
		if (this.isManuscript) {
			return typeof this.plugin.getActiveManuscriptRoot === 'function'
				? !!this.plugin.getActiveManuscriptRoot()
				: true;
		}
		const view = this.leaf?.view;
		return view instanceof MarkdownView && !!view.file && this.includesPath(view.file.path);
	}
	get container(): HTMLElement | null {
		const view = this.leaf?.view;
		if (!this.enabled) return null;
		if (this.isManuscript) return view?.containerEl.querySelector<HTMLElement>('.scrivenings-view-mount-wrapper') ?? null;
		return view?.containerEl.querySelector<HTMLElement>('.cm-editor') ?? null;
	}
	includesPath(path: string): boolean {
		if (typeof this.plugin.isPathInActiveManuscript === 'function') return this.plugin.isPathInActiveManuscript(path);
		// Compatibility for the standalone regression harness's pre-Stage 8 plugin fixture.
		const legacy = normalizeConfiguredRoot(this.plugin.settings.mySetting);
		return !!legacy && configuredPathContains(legacy, path);
	}
	currentPaths(): string[] {
		if (this.isManuscript) return this.enabled ? [...this.paths] : [];
		const view = this.leaf?.view;
		return this.enabled && view instanceof MarkdownView && view.file ? [view.file.path] : [];
	}
	/** Live source text of one of `currentPaths()`; null while a stacked scene has not loaded or for any other path. */
	documentText(path: string): string | null {
		if (!this.enabled) return null;
		if (this.isManuscript) return Object.prototype.hasOwnProperty.call(this.buffers, path) ? this.buffers[path] ?? null : null;
		const view = this.leaf?.view;
		return view instanceof MarkdownView && view.file?.path === path ? view.editor.getValue() : null;
	}
	/**
	 * Whether a stacked scene of `currentPaths()` could not be opened. Its `documentText` is null like a loading
	 * scene's, but it will not arrive: figures leave it out and say so.
	 */
	isUnavailable(path: string): boolean {
		return this.isManuscript && this.enabled && this.failures.has(path) && !Object.prototype.hasOwnProperty.call(this.buffers, path);
	}
	/** Reuse the existing registry for full-document edits and activity routing. */
	manuscriptEditors(path: string): EditorView[] {
		return [...this.editors].filter(([view, registration]) => registration.manuscript
			&& registration.scenePath === path && view.dom.isConnected).map(([view]) => view);
	}
	activate(leaf: WorkspaceLeaf | null): void {
		if (this.disposed) return;
		// Sidebar interactions must not replace the writing surface being analyzed.
		if (leaf && !this.isWritingArea(leaf)) return;
		if (leaf !== this.leaf) this.surfaceRevision++;
		this.leaf = leaf;
		this.notifyTarget();
		this.notifySurface();
		this.refresh();
	}
	/**
	 * A leaf that may become the analysed surface. In the main window: any leaf of the root split,
	 * never a sidebar leaf (sidebars belong to the main window's container but not its root split).
	 * In a pop-out, where a moved Binder, side panel or empty tab is an ordinary tab, only writing
	 * surfaces qualify: a file view (a note, a canvas) or the manuscript stack. Activating the
	 * Binder beside a pop-out stack therefore keeps the stack's toolbars, as the docked Binder does.
	 */
	private isWritingArea(leaf: WorkspaceLeaf): boolean {
		const { rootSplit } = this.plugin.app.workspace;
		if (leaf.getRoot() === rootSplit) return true;
		if (leaf.getContainer() === rootSplit) return false;
		return leaf.view instanceof FileView || leaf.view.getViewType() === STACK;
	}
	/**
	 * The surface a file-open re-evaluates: the active leaf when it is a writing surface (a
	 * pop-out included), otherwise (a sidebar) the analysed surface, or the main window's
	 * most recent leaf before there is one. In the main window alone these are the leaf the
	 * main window's most recent leaf always was; with a pop-out, a file-open while a sidebar
	 * panel is active no longer moves the analysis off a pop-out stack.
	 */
	private fileOpenSurface(): WorkspaceLeaf | null {
		const active = this.workspaceLeaf;
		if (active && this.isWritingArea(active)) return active;
		const { workspace } = this.plugin.app;
		return this.leaf && workspace.getLeavesOfType(this.leaf.view.getViewType()).includes(this.leaf)
			? this.leaf : workspace.getMostRecentLeaf(workspace.rootSplit);
	}
	release(leaf: WorkspaceLeaf): void {
		if (this.leaf === leaf) this.activate(null);
	}
	registerEditor(view: EditorView, manuscript: boolean, scenePath?: string): () => void {
		if (this.disposed) return () => {};
		const onFocusIn = () => { this.lastFocusedEditor = view; this.notifyTarget(); };
		view.dom?.addEventListener('focusin', onFocusIn);
		this.editors.set(view, { manuscript, scenePath, onFocusIn });
		if (view.hasFocus) this.lastFocusedEditor = view;
		// Inactive scene mounts must not repeatedly scan the complete registry.
		if (view.hasFocus || manuscript && scenePath === this.activePath
			&& this.leaf?.view.containerEl.contains(view.dom)) this.notifyTarget();
		// Native editor DOM may be mounted after file-open/layout events.
		this.schedule();
		return () => {
			const wasTarget = this.lastFocusedEditor === view || view.hasFocus || manuscript && scenePath === this.activePath;
			view.dom?.removeEventListener('focusin', onFocusIn);
			this.editors.delete(view);
			if (this.lastFocusedEditor === view) this.lastFocusedEditor = null;
			if (wasTarget) this.notifyTarget();
		};
	}
	ownsEditor(view: EditorView, manuscript: boolean, scenePath?: string): boolean {
		const registration = this.editors.get(view);
		return !!registration && registration.manuscript === manuscript && registration.scenePath === scenePath
			&& view.dom.isConnected;
	}
	/** The scene a registered stacked editor writes, if any. */
	editorScenePath(view: EditorView): string | undefined { return this.editors.get(view)?.scenePath; }

	formattingEditor(): EditorView | null {
		if (!this.enabled) return null;
		const surface = this.leaf?.view.containerEl;
		if (!surface) return null;
		// A read-only editor (one covered by snapshot review's Original or a Lore History overlay) is never a target.
		const candidates = [...this.editors.entries()].filter(([view, registration]) =>
			registration.manuscript === this.isManuscript && surface.contains(view.dom) && !view.state.readOnly);
		const focused = candidates.find(([view]) => view.hasFocus)?.[0];
		if (focused) return focused;
		if (this.lastFocusedEditor && candidates.some(([view]) => view === this.lastFocusedEditor)) {
			return this.lastFocusedEditor;
		}
		if (this.isManuscript && this.activePath) {
			return candidates.find(([, registration]) => registration.scenePath === this.activePath)?.[0] ?? null;
		}
		return candidates.length === 1 ? candidates[0]?.[0] ?? null : null;
	}
	/** The CodeMirror editor of the analysed native note, when the surface is one. */
	nativeEditor(): EditorView | null {
		return this.isManuscript ? null : this.formattingEditor();
	}
	/** Immediate activity boundary; independent of the debounced analysis cache. */
	subscribeTarget(listener: () => void): () => void {
		if (this.disposed) return () => {};
		this.targetListeners.add(listener);
		return () => this.targetListeners.delete(listener);
	}
	manuscriptTarget(): { view: EditorView; path: string } | null {
		if (!this.isManuscript) return null;
		const view = this.formattingEditor();
		const path = view && this.editors.get(view)?.scenePath;
		return view && path ? { view, path } : null;
	}
	private notifyTarget(): void {
		for (const listener of this.targetListeners) listener();
	}
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	subscribeSurface(listener: () => void): () => void {
		if (this.disposed) return () => {};
		this.surfaceListeners.add(listener);
		listener();
		return () => this.surfaceListeners.delete(listener);
	}
	private notifySurface(): void {
		for (const listener of this.surfaceListeners) listener();
	}
	schedule(): void {
		if (this.disposed) return;
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => this.refresh(), 200);
	}
	refresh(): void {
		if (this.disposed) return;
		window.clearTimeout(this.timer);
		if (this.isManuscript) {
			// An unavailable scene is left out rather than analysed as an empty one; loading scenes keep their place.
			this.cache.update(this.paths.filter(path => !this.isUnavailable(path))
				.map(path => ({ path, text: this.buffers[path] ?? '', bodyOnly: true })));
		} else {
			const view = this.leaf?.view;
			this.cache.update(this.enabled && view instanceof MarkdownView && view.file
				? [{ path: view.file.path, text: view.editor.getValue() }] : []);
		}
		this.plugin.mountAnalysisToolbar();
		for (const listener of this.listeners) listener();
	}
	refreshDecorations(): void {
		for (const [view, { manuscript }] of this.editors) {
			const file = view.state.field(editorInfoField, false)?.file;
			if (manuscript || file) view.dispatch({ effects: forceRefreshEffect.of() });
		}
		this.refresh();
	}
	refreshHemingway(): void {
		for (const [view] of this.editors) {
			if (view.dom?.isConnected) view.dispatch({ effects: refreshHemingwayEffect.of() });
		}
	}
	dispose(): void {
		this.disposed = true;
		window.clearTimeout(this.timer);
		for (const cleanup of this.cleanup) cleanup();
		this.cleanup = [];
		this.listeners.clear();
		this.surfaceListeners.clear();
		this.targetListeners.clear();
		for (const [view, registration] of this.editors) {
			view.dom?.removeEventListener('focusin', registration.onFocusIn);
		}
		this.editors.clear();
		this.lastFocusedEditor = null;
		this.cache.clear();
		this.buffers = {};
		this.failures = new Map();
		this.paths = [];
		this.activePath = '';
		this.leaf = null;
		this.workspaceLeaf = null;
	}
}
