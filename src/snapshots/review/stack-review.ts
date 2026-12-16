import { FuzzySuggestModal, Notice, setIcon, setTooltip, TFile, TFolder, type App, type WorkspaceLeaf } from 'obsidian';
import { Compartment, StateEffect, Transaction, type Extension, type Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { get } from 'svelte/store';
import type SagaPlugin from '../../main';
import { currentlySelectedNodes } from '../../core/store';
import { inspectSceneId } from '../../planning/scenes/planning-scene-identity';
import { normalizeVisibleText } from '../../shared/markdown-visible-text';
import { historyEditorGuard, installHistoryCommandGate } from '../../lore/history/ui/lore-history-host';
import { segmentedControl } from '../../views/editorial-view';
import { actionButton, actionIconButton } from '../../shared/action-button';
import { applyRecovery, planRecovery, RECOVERY_LABELS, recoveryAction } from './recovery';
import { nextRecoveryToken } from './recovery-provenance';
import { createSnapshotReader } from './review-reader';
import {
	compareFormatting, compareScene, lineEndingStyle, prepareComparisonInput,
	type ComparisonBasis, type ComparisonHunk, type LineEndings, type PreparedComparisonInput,
} from '../snapshot-compare';
import { correspondScenes, type LiveSceneIdentity } from '../snapshot-correspondence';
import { ComparisonFreshness } from '../snapshot-freshness';
import { rootRelativePath } from '../snapshot-manifest';
import { packageChoice, type SnapshotPackageChoice } from '../snapshot-modals';
import { readPackageScene, type HistoricalText } from '../snapshot-reader';
import type { SnapshotPackage } from '../snapshot-store';
import { currentVersion } from '../workspace/snapshot-versions';
import { documentChangeGuard, livePlaces, REVIEW_INSPECT_EVENT, REVIEW_LABELS, reviewField, reviewKind, reviewMenuProviders, setReview, type ReviewMode } from './review-editor';

/**
 * Snapshot review in the manuscript stack (docs/architecture.md › Stack review): one session per stack leaf. The stack stays the only
 * editor; review reads the live editors and one selected protected package and draws presentation only. It attaches
 * to each live editor through one compartment, appended once per editor lifetime and later only reconfigured, so no
 * editor is remounted and no document or history entry is created. Nothing runs while review is off.
 */

export type ReviewPresentationMode = ReviewMode | 'original';

interface SceneState {
	path: string;
	historical: HistoricalText | null;
	/** Correspondence class and reason, for coverage disclosure. */
	coverage: string;
	covered: boolean;
	/** Proven absent from a whole-manuscript snapshot: the whole scene is one addition against empty text. */
	added: boolean;
	prepared: Map<string, PreparedComparisonInput>;
	/** The captured scene's payload path, for the recovery's archive reread. */
	record: string | null;
}
interface EditorEntry { path: string; timer: number; hunks: ComparisonHunk[]; live: PreparedComparisonInput | null; stale: boolean; lineEndings: { old: LineEndings; new: LineEndings } | null;
	/** The exact document the hunks were computed from; a recovery requires the editor to still hold it. */
	doc: Text | null }

const RESTRUCTURING_COMMANDS = new Set(['saga:split-scene-from-here', 'saga:split-chapter-from-here', 'saga:merge-scenes', 'saga:merge-chapters', 'saga:undo-manuscript-restructuring']);
const compartments = new WeakMap<EditorView, Compartment>();
/** The chosen baseline per project for this app session (SR-16); cleared on a project switch. */
const baselines = new Map<string, string>();
const editorText = (text: string) => text.replace(/\r\n?/gu, '\n');
const sceneName = (path: string) => path.split('/').pop()?.replace(/\.md$/iu, '') ?? path;
const ENDINGS: Record<LineEndings, string> = { none: 'none', lf: 'LF', crlf: 'CRLF', cr: 'CR', mixed: 'mixed' };

export function forgetSnapshotReviewBaselines(): void { baselines.clear(); }

class BaselineChoice extends FuzzySuggestModal<SnapshotPackageChoice> {
	constructor(app: App, private choices: SnapshotPackageChoice[], private chosen: (choice: SnapshotPackageChoice) => void) {
		super(app);
		this.setPlaceholder(choices.length ? 'Compare the manuscript with which snapshot?' : 'This book has no snapshots yet');
		this.emptyStateText = 'No snapshots found. Take one from the Binder: Create snapshot.';
	}
	getItems(): SnapshotPackageChoice[] { return this.choices; }
	getItemText(choice: SnapshotPackageChoice): string { return choice.text; }
	onChooseItem(choice: SnapshotPackageChoice): void { this.chosen(choice); }
}

export class StackReview {
	mode: ReviewPresentationMode = 'margin';
	basis: ComparisonBasis = 'prose';
	private pkg: SnapshotPackage | null = null;
	private scenes = new Map<string, SceneState>();
	private editors = new Map<EditorView, EditorEntry>();
	private cleanups: (() => void)[] = [];
	private originalCleanup: (() => void) | null = null;
	private popover: { element: HTMLElement; close: () => void } | null = null;
	private freshness: ComparisonFreshness;
	private current = -1;
	private disposed = false;
	private refreshTimer = 0;
	/** A scene whose first difference is revealed after the next refresh (Review in manuscript). */
	private focus: string | null = null;
	private preparing = false;
	private message: string | null = null;
	private readonly bar: HTMLElement;
	private readonly baselineButton: HTMLButtonElement;
	private readonly modeSlot: HTMLElement;
	private readonly basisSlot: HTMLElement;
	private readonly statusEl: HTMLElement;
	private readers: EditorView[] = [];
	private readonly previousButton: HTMLButtonElement;
	private readonly nextButton: HTMLButtonElement;
	/** Releases this session's Harper suppression; null while Harper checks the stack. Off by default, session-only. */
	private releaseHarper: (() => void) | null = null;

	constructor(private plugin: SagaPlugin, private leaf: WorkspaceLeaf, private host: HTMLElement, private onClose: () => void) {
		this.freshness = new ComparisonFreshness(plugin.restructuringSession, state => {
			if (state === 'withdraw') {
				this.closeOriginal(false);
				this.closePopover();
				for (const view of this.editors.keys()) this.present(view, null);
				this.render();
			} else this.scheduleRefresh(0);
		}, () => plugin.restructuring.hasPending(plugin.getActiveProject()?.id));

		this.bar = createDiv({ cls: 'document-search-container saga-review-bar', attr: { role: 'toolbar', 'aria-label': 'Snapshot review' } });
		// Three columns: the centred controls, including Previous/Next, never move when the status pills change
		// length; the pills take the right-hand column. The view header's Snapshot review toggle closes review.
		const row = this.bar.createDiv('saga-review-row');
		row.createDiv({ cls: 'saga-review-side', attr: { 'aria-hidden': 'true' } });
		const controls = row.createDiv('saga-review-controls');
		this.baselineButton = controls.createEl('button', { cls: 'saga-review-baseline', attr: { type: 'button' } });
		this.baselineButton.addEventListener('mousedown', event => event.preventDefault());
		this.baselineButton.addEventListener('click', () => { void this.chooseBaseline(); });
		this.modeSlot = controls.createDiv('saga-review-slot');
		this.basisSlot = controls.createDiv('saga-review-slot');
		const navigation = controls.createDiv('saga-review-buttons');
		this.previousButton = this.iconButton(navigation, 'chevron-up', 'Previous difference', () => this.step(-1));
		this.nextButton = this.iconButton(navigation, 'chevron-down', 'Next difference', () => this.step(1));
		const side = row.createDiv('saga-review-side');
		this.statusEl = side.createDiv({ cls: 'saga-review-status', attr: { role: 'status', 'aria-live': 'polite' } });
		const find = host.querySelector(':scope > .saga-find-container');
		if (find) find.after(this.bar); else host.prepend(this.bar);
		this.cleanups.push(() => this.bar.remove());

		this.cleanups.push(currentlySelectedNodes.subscribe(() => this.scheduleRefresh(300)));
		// A click on removed text (Inline) inspects it.
		const onInspect = (event: Event) => {
			const target = event.target as HTMLElement | null, editor = target?.closest<HTMLElement>('.cm-editor');
			const view = editor ? EditorView.findFromDOM(editor) : null, index = (event as CustomEvent<{ index: number }>).detail?.index;
			if (view && this.editors.has(view) && typeof index === 'number' && index >= 0) this.inspect(view, index, target ?? undefined);
		};
		host.addEventListener(REVIEW_INSPECT_EVENT, onInspect);
		this.cleanups.push(() => host.removeEventListener(REVIEW_INSPECT_EVENT, onInspect));
		const ref = plugin.app.workspace.on('layout-change', () => {
			if (!plugin.app.workspace.getLeavesOfType(leaf.view.getViewType()).includes(leaf)) this.dispose();
		});
		this.cleanups.push(() => plugin.app.workspace.offref(ref));
		this.installCommandGate();
		// Harper's marks would compete with the review marks: off for this stack until the header switch turns it on.
		this.setHarper(false);
		this.cleanups.push(() => this.setHarper(true));
		const project = plugin.getActiveProject();
		const remembered = project ? baselines.get(project.id) : undefined;
		if (project && remembered) void this.restoreBaseline(project.id, remembered);
		this.render();
	}

	private iconButton(parent: HTMLElement, icon: string, label: string, action: () => void): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'clickable-icon document-search-button', attr: { type: 'button', 'aria-label': label } });
		setIcon(button, icon);
		setTooltip(button, label, { placement: 'top' });
		button.addEventListener('mousedown', event => event.preventDefault());
		button.addEventListener('click', action);
		return button;
	}

	get isOriginal(): boolean { return this.originalCleanup !== null; }

	/** Whether Harper checks this stack during the review (the view header's Harper checking switch). */
	get harperOn(): boolean { return this.releaseHarper === null; }

	setHarper(on: boolean): void {
		if (on) {
			const release = this.releaseHarper;
			this.releaseHarper = null;
			release?.();
		} else if (!this.releaseHarper && !this.disposed) {
			this.releaseHarper = this.plugin.harperCompatibility?.suppress(this.host) ?? null;
		}
	}

	// ── Toolbar ─────────────────────────────────────────────────────────────────────────────────────────

	private render(): void {
		if (this.disposed) return;
		const manifest = this.pkg?.manifest;
		this.baselineButton.empty();
		setIcon(this.baselineButton.createSpan({ cls: 'saga-review-baseline-icon', attr: { 'aria-hidden': 'true' } }), 'history');
		this.baselineButton.createSpan({ cls: 'saga-review-baseline-label', text: manifest && this.pkg ? packageChoice(this.pkg).text : 'Compare with…' });
		setTooltip(this.baselineButton, manifest ? `Compare with: ${this.pkg ? packageChoice(this.pkg).text : ''}. Choose another snapshot.` : 'Choose a snapshot to compare with', { placement: 'top' });
		this.modeSlot.empty();
		segmentedControl(this.modeSlot, 'Presentation', [{ id: 'margin', label: 'Margin' }, { id: 'inline', label: 'Inline' }, { id: 'original', label: 'Original' }],
			this.mode, mode => this.setMode(mode), { disabled: !manifest || this.freshness.suspended });
		this.basisSlot.empty();
		segmentedControl(this.basisSlot, 'Compare', [{ id: 'prose', label: 'Prose' }, { id: 'markdown', label: 'Markdown' }],
			this.basis, basis => this.setBasis(basis), { disabled: !manifest || this.freshness.suspended });
		const differences = this.ordered().length;
		this.previousButton.disabled = this.nextButton.disabled = !differences || this.isOriginal;
		this.statusEl.empty();
		for (const pill of this.pills(differences)) {
			const element = this.statusEl.createSpan({ cls: `saga-editorial-pill${pill.tone ? ` is-${pill.tone}` : ''}`, text: pill.text });
			if (pill.tooltip) setTooltip(element, pill.tooltip, { placement: 'bottom' });
		}
	}

	private pills(differences: number): { text: string; tone?: 'warning' | 'active'; tooltip?: string }[] {
		if (this.freshness.suspended) return [{ text: 'Paused', tone: 'warning', tooltip: 'Paused while the manuscript is restructured; it resumes when that finishes.' }];
		if (this.message) return [{ text: 'Unavailable', tone: 'warning', tooltip: this.message }];
		if (!this.pkg) return [{ text: 'Choose a snapshot' }];
		if (this.preparing) return [{ text: 'Preparing…' }];
		const pills: { text: string; tone?: 'warning' | 'active'; tooltip?: string }[] = [];
		const stale = [...this.editors.values()].some(entry => entry.stale);
		if (this.isOriginal) pills.push({ text: 'Snapshot text · read-only', tone: 'active', tooltip: 'Showing the text as it was in the snapshot. Choose Margin or Inline to return to the current text.' });
		else pills.push({ text: stale ? 'Updating…' : differences === 1 ? '1 difference' : `${differences || 'No'} differences` });
		const paths = this.stackPaths(), added = paths.filter(path => this.scenes.get(path)?.added);
		const uncovered = paths.filter(path => !this.scenes.get(path)?.covered && !this.scenes.get(path)?.added);
		if (added.length) pills.push({ text: added.length === 1 ? '1 new scene' : `${added.length} new scenes`,
			tooltip: `New since the snapshot, marked as additions:\n${added.map(sceneName).join('\n')}` });
		if (uncovered.length) pills.push({ text: `${uncovered.length} of ${paths.length} not in snapshot`, tone: 'warning',
			tooltip: uncovered.map(path => `${sceneName(path)}: ${this.scenes.get(path)?.coverage || 'Not in this snapshot'}`).join('\n') });
		const endings = this.basis === 'markdown' ? [...this.editors.values()].find(entry => entry.lineEndings)?.lineEndings : null;
		if (endings) pills.push({ text: `Line endings ${ENDINGS[endings.old]} → ${ENDINGS[endings.new]}`, tooltip: 'The line endings differ between the snapshot and the current text.' });
		if (this.freshness.pendingInterrupted) pills.push({ text: 'Interrupted restructuring', tone: 'warning', tooltip: 'Run “Review interrupted manuscript restructuring”.' });
		return pills;
	}

	private async chooseBaseline(): Promise<void> {
		const project = this.plugin.getActiveProject();
		if (!project) return;
		let packages: SnapshotPackage[] = [];
		try { packages = await this.plugin.snapshots.listProjectPackages(project.id); }
		catch (error) { console.error('[Saga] Snapshots could not be listed.', error); new Notice('Snapshots could not be listed.'); return; }
		new BaselineChoice(this.plugin.app, packages.map(packageChoice), choice => {
			if (choice.package.status === 'unavailable' || !choice.package.manifest) {
				new Notice(`This snapshot is unavailable${choice.package.issue ? `: ${choice.package.issue}` : '.'} It remains at ${choice.path}.`, 10000);
				return;
			}
			baselines.set(project.id, choice.package.captureId);
			this.pkg = choice.package;
			this.message = null;
			this.scenes.clear();
			this.scheduleRefresh(0);
		}).open();
	}

	/**
	 * Review in manuscript (docs/architecture.md › Snapshots workspace): use `pkg` as the baseline and, once compared, reveal the first difference
	 * of `focus` (a scene path) when it is stacked. Uses the ordinary review session; nothing else changes.
	 */
	useBaseline(pkg: SnapshotPackage, focus?: string): void {
		const project = this.plugin.getActiveProject();
		if (!project || pkg.projectId !== project.id || pkg.status === 'unavailable' || !pkg.manifest) return;
		baselines.set(project.id, pkg.captureId);
		this.pkg = pkg;
		this.message = null;
		this.scenes.clear();
		this.focus = focus ?? null;
		if (this.isOriginal) this.setMode('margin');
		this.scheduleRefresh(0);
	}

	private async restoreBaseline(projectId: string, captureId: string): Promise<void> {
		const pkg = (await this.plugin.snapshots.listProjectPackages(projectId)).find(item => item.captureId === captureId);
		if (this.disposed || this.plugin.getActiveProject()?.id !== projectId) return;
		if (!pkg || pkg.status === 'unavailable') { baselines.delete(projectId); this.message = 'The snapshot chosen earlier is no longer available'; this.render(); return; }
		this.pkg = pkg;
		this.scheduleRefresh(0);
	}

	// ── Comparison ──────────────────────────────────────────────────────────────────────────────────────

	private stackPaths(): string[] { return [...get(currentlySelectedNodes)]; }

	private viewsFor(path: string): EditorView[] {
		const container = this.leaf.view.containerEl;
		return this.plugin.analysis.manuscriptEditors(path).filter(view => container.contains(view.dom));
	}

	private scheduleRefresh(delay: number): void {
		if (this.disposed) return;
		window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => { void this.refresh(); }, delay);
	}

	/** Resolves correspondence for the stacked scenes against the baseline and (re)attaches every stacked editor. */
	private async refresh(): Promise<void> {
		if (this.disposed || this.freshness.suspended || !this.pkg) { this.render(); return; }
		const token = this.freshness.token(), project = this.plugin.getActiveProject();
		if (!project || this.pkg.projectId !== project.id) { this.dispose(); return; }
		this.preparing = true; this.render();
		const verified = await this.plugin.snapshots.verifyPackage(this.pkg);
		if (this.disposed) return;
		if (verified.status === 'unavailable' || !verified.manifest) {
			this.preparing = false;
			this.message = `The snapshot is unavailable${verified.issue ? `: ${verified.issue}` : ''}`;
			for (const view of [...this.editors.keys()]) this.detach(view);
			this.closeOriginal(true);
			this.render();
			return;
		}
		this.pkg = verified;
		const manifest = verified.manifest;
		const root = this.plugin.getActiveManuscriptRoot() ?? '';
		const relativeOf = (path: string) => !root || root === '/' ? path : path.slice(root.length + 1);
		// A whole-manuscript snapshot can say a scene is new (SR-22), but only against the complete current inventory, so
		// a duplicate ID anywhere in the book still withholds the claim; other scopes compare the stacked scenes alone.
		const live: LiveSceneIdentity[] = [];
		let liveComplete = false;
		const rootFolder = manifest.scope !== 'manuscript' || !root ? null : root === '/' ? this.plugin.app.vault.getRoot() : this.plugin.app.vault.getAbstractFileByPath(root);
		if (rootFolder instanceof TFolder) {
			const inventory = await currentVersion(this.plugin.app, rootFolder, root, () => null);
			if (this.disposed) return;
			for (const scene of inventory.scenes) if (scene.path) live.push({ path: scene.path, relative: scene.relative, id: scene.id });
			liveComplete = true;
		}
		const inventoried = new Set(live.map(scene => scene.path));
		for (const path of this.stackPaths()) {
			if (inventoried.has(path)) continue;
			const file = this.plugin.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) continue;
			const id = inspectSceneId(await this.plugin.app.vault.cachedRead(file));
			live.push({ path, relative: relativeOf(path), id: id.kind === 'valid' ? { kind: 'valid', id: id.id! } : id.kind === 'malformed' ? { kind: 'malformed', message: id.message ?? '' } : { kind: 'missing' } });
			liveComplete = false;
		}
		const stacked = new Set(this.stackPaths());
		const correspondence = correspondScenes(live, liveComplete, {
			scope: manifest.scope, origin: manifest.origin,
			scenes: manifest.scenes.map(scene => ({ relative: rootRelativePath(manifest, scene.path), id: scene.id })),
			folders: manifest.entries.filter(entry => entry.kind === 'folder').map(entry => rootRelativePath(manifest, entry.path)),
		});
		const scenes = new Map<string, SceneState>();
		for (const scene of live) {
			if (!stacked.has(scene.path)) continue;
			const entry = correspondence.live.get(scene.path)!;
			let historical: HistoricalText | null = null, recordPath: string | null = null;
			if (entry.class === 'matched' || entry.class === 'paired') {
				const record = manifest.scenes.find(item => rootRelativePath(manifest, item.path) === entry.historical);
				if (record) { recordPath = record.path; historical = await readPackageScene(this.plugin.snapshots.store!, verified, record.path); }
			}
			const previous = this.scenes.get(scene.path);
			const reuse = previous && previous.historical?.status === historical?.status && previous.historical && historical
				&& previous.historical.status !== 'unavailable' && historical.status !== 'unavailable' && previous.historical.raw === historical.raw;
			scenes.set(scene.path, {
				path: scene.path, historical,
				coverage: entry.class === 'not-covered' ? 'Not in this snapshot' : entry.class === 'added' ? 'New since the snapshot'
					: entry.class === 'matched' || entry.class === 'paired' ? '' : `Not matched: ${entry.reason ?? 'its scene ID does not identify it in this snapshot'}`,
				covered: !!historical && historical.status !== 'unavailable',
				added: entry.class === 'added',
				prepared: reuse ? previous.prepared : new Map<string, PreparedComparisonInput>(),
				record: recordPath,
			});
		}
		if (!this.freshness.accepts(token) || this.disposed) return;
		this.scenes = scenes;
		this.preparing = false;
		for (const [view, entry] of [...this.editors]) if (!view.dom.isConnected || !scenes.has(entry.path)) this.detach(view);
		for (const path of scenes.keys()) for (const view of this.viewsFor(path)) { this.attach(view, path); this.compute(view); }
		if (this.mode === 'original') this.openOriginal();
		this.render();
		const focus = this.focus;
		this.focus = null;
		if (focus) {
			const first = this.ordered().findIndex(item => this.editors.get(item.view)?.path === focus);
			if (first >= 0) { this.current = first - 1; this.step(1); }
		}
	}

	private attach(view: EditorView, path: string): void {
		if (this.editors.has(view)) return;
		let compartment = compartments.get(view);
		const extension = this.extension(path);
		if (!compartment) {
			compartment = new Compartment();
			compartments.set(view, compartment);
			view.dispatch({ effects: StateEffect.appendConfig.of(compartment.of(extension)), annotations: Transaction.addToHistory.of(false) });
		} else view.dispatch({ effects: compartment.reconfigure(extension), annotations: Transaction.addToHistory.of(false) });
		this.editors.set(view, { path, timer: 0, hunks: [], live: null, stale: false, lineEndings: null, doc: null });
		reviewMenuProviders.set(view, (menu, position) => this.addMenuItems(view, menu, position));
	}

	private detach(view: EditorView): void {
		const entry = this.editors.get(view);
		if (!entry) return;
		window.clearTimeout(entry.timer);
		this.editors.delete(view);
		reviewMenuProviders.delete(view);
		const compartment = compartments.get(view);
		if (compartment && view.dom.isConnected) view.dispatch({ effects: compartment.reconfigure([]), annotations: Transaction.addToHistory.of(false) });
	}

	private extension(path: string, original = false): Extension {
		const base: Extension[] = [
			reviewField,
			EditorView.updateListener.of(update => {
				if (update.docChanged && !this.freshness.suspended) this.schedule(update.view);
			}),
			EditorView.domEventHandlers({
				mousedown: (event, target) => {
					// Ctrl/Cmd-click on any review mark inspects it (Obsidian's modifier for acting on a marked span).
					const marked = (event.ctrlKey || event.metaKey) && event.button === 0
						? (event.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-saga-review-index]') : null;
					if (marked) {
						event.preventDefault();
						this.inspect(target, Number(marked.getAttribute('data-saga-review-index')), marked);
						return true;
					}
					// The Margin bar is the line's ::before, left of the text: it inspects and never moves the caret.
					const line = (event.target as HTMLElement | null)?.closest?.('.saga-review-line');
					if (!line || event.offsetX >= 0) return false;
					event.preventDefault();
					this.inspect(target, Number(line.getAttribute('data-saga-review-index')), line as HTMLElement);
					return true;
				},
			}),
		];
		// Original: covered editors are read-only, so the registered-editor lookups and the full-document guard refuse
		// them (RD-7), and a last-line filter rejects any local document change while session synchronization passes.
		return original ? [...base, historyEditorGuard(), documentChangeGuard(() => this.isOriginal, () => {
			const file = this.plugin.app.vault.getAbstractFileByPath(path);
			return file instanceof TFile ? this.plugin.documents.get(file)?.text ?? null : null;
		}, () => console.warn(`[Saga] A change to ${path} was refused while the snapshot text is shown.`))] : base;
	}

	private schedule(view: EditorView): void {
		const entry = this.editors.get(view);
		if (!entry) return;
		// Stale results lose authority at once (no navigation or inspection); only this scene is recomputed.
		entry.stale = true;
		this.closePopover();
		window.clearTimeout(entry.timer);
		entry.timer = window.setTimeout(() => this.compute(view), 400);
		this.render();
	}

	private prepared(scene: SceneState, key: string, body: string, basis: ComparisonBasis): PreparedComparisonInput {
		let input = scene.prepared.get(key);
		if (!input) { input = prepareComparisonInput(body, basis); scene.prepared.set(key, input); }
		return input;
	}

	private compute(view: EditorView): void {
		const entry = this.editors.get(view);
		if (!entry || this.disposed || this.freshness.suspended) return;
		const scene = this.scenes.get(entry.path), historical = scene?.historical;
		entry.stale = false;
		const oldBody = scene?.added ? '' : historical && historical.status !== 'unavailable' ? historical.body : null;
		if (!scene || oldBody === null) {
			entry.hunks = []; entry.live = null; entry.lineEndings = null;
			this.present(view, null);
			this.render();
			return;
		}
		const body = view.state.doc.toString();
		const old = this.prepared(scene, this.basis, oldBody, this.basis);
		const live = prepareComparisonInput(body, this.basis);
		const result = compareScene(old, live);
		let hunks = result.status === 'unavailable' ? [] : result.hunks;
		if (this.basis === 'prose' && result.status !== 'unavailable') {
			// RD-16: formatting changes where the prose is unchanged keep their own marker.
			const formatting = compareFormatting(result, this.prepared(scene, 'markdown', oldBody, 'markdown'), prepareComparisonInput(body, 'markdown'));
			hunks = [...hunks, ...formatting].sort((a, b) => a.new.from - b.new.from || a.old.from - b.old.from);
		}
		// RD-6: line endings are judged on the session's exact text, not the editor's LF-normalized document.
		const file = this.plugin.app.vault.getAbstractFileByPath(entry.path);
		const session = file instanceof TFile ? this.plugin.documents.get(file) : undefined;
		const oldEndings = lineEndingStyle(oldBody), newEndings = lineEndingStyle(session?.text ?? body);
		entry.lineEndings = oldEndings !== newEndings && oldEndings !== 'none' && newEndings !== 'none' ? { old: oldEndings, new: newEndings } : null;
		entry.hunks = hunks;
		entry.doc = view.state.doc;
		entry.live = this.basis === 'prose' ? live : prepareComparisonInput(body, 'markdown');
		this.present(view, this.isOriginal ? null : { mode: this.mode as ReviewMode, hunks, live: entry.live, current: -1 });
		this.render();
	}

	private present(view: EditorView, presentation: Parameters<typeof setReview.of>[0]): void {
		if (!view.dom.isConnected) return;
		view.dispatch({ effects: setReview.of(presentation), annotations: Transaction.addToHistory.of(false) });
	}

	/** Every current difference in stack order: scene order, then position. Stale scenes contribute nothing. */
	private ordered(): { view: EditorView; index: number; hunk: ComparisonHunk }[] {
		const result: { view: EditorView; index: number; hunk: ComparisonHunk }[] = [];
		for (const path of this.stackPaths()) {
			for (const [view, entry] of this.editors) {
				if (entry.path !== path || entry.stale) continue;
				entry.hunks.forEach((hunk, index) => result.push({ view, index, hunk }));
				break;
			}
		}
		return result;
	}

	// ── Navigation and inspection ───────────────────────────────────────────────────────────────────────

	/** Reveals the next difference with a scroll effect only: no selection change and no selection history. */
	step(direction: 1 | -1): void {
		const all = this.ordered();
		if (!all.length || this.isOriginal) return;
		this.current = this.current < 0 && direction < 0 ? all.length - 1 : (this.current + direction + all.length) % all.length;
		const { view, index, hunk } = all[this.current]!;
		for (const [other, entry] of this.editors) {
			this.present(other, { mode: this.mode as ReviewMode, hunks: entry.hunks, live: entry.live, current: other === view ? index : -1 });
		}
		const entry = this.editors.get(view)!;
		const at = entry.live ? livePlaces(hunk, entry.live, view.state.doc.length).anchor : 0;
		view.dispatch({ effects: EditorView.scrollIntoView(at, { y: 'center' }), annotations: Transaction.addToHistory.of(false) });
		this.statusEl.empty();
		this.statusEl.createSpan({ cls: 'saga-editorial-pill is-active', text: `${this.current + 1} of ${all.length}` });
		this.statusEl.createSpan({ cls: 'saga-editorial-pill', text: `${REVIEW_LABELS[reviewKind(hunk)]} · ${sceneName(entry.path)}` });
	}

	/** The selected (or given) difference in an anchored, dismissible popover with the historical text and copy. */
	inspect(view?: EditorView, index?: number, anchor?: HTMLElement): void {
		const all = this.ordered();
		const item = view && index !== undefined ? all.find(entry => entry.view === view && entry.index === index) : all[this.current];
		if (!item || this.isOriginal) return;
		this.closePopover();
		const entry = this.editors.get(item.view)!, hunk = item.hunk;
		const doc = this.host.ownerDocument;
		const popover = this.host.createDiv({ cls: 'saga-review-popover', attr: { role: 'dialog', 'aria-label': 'Difference from the snapshot' } });
		popover.createDiv({ cls: 'saga-review-popover-title', text: `${REVIEW_LABELS[reviewKind(hunk)]} · ${sceneName(entry.path)}` });
		if (hunk.oldText || !hunk.formatting) {
			popover.createDiv({ cls: 'saga-review-popover-label', text: 'In the snapshot' });
			popover.createDiv({ cls: 'saga-review-popover-text is-old', text: hunk.oldText || 'Nothing' });
		}
		popover.createDiv({ cls: 'saga-review-popover-label', text: 'Now' });
		const now = popover.createDiv({ cls: 'saga-review-popover-text' });
		now.createSpan({ cls: 'saga-review-popover-context', text: hunk.before.slice(-40) });
		now.createSpan({ cls: 'saga-review-popover-change', text: hunk.newText || '∅' });
		now.createSpan({ cls: 'saga-review-popover-context', text: hunk.after.slice(0, 40) });
		const note = hunk.formatting ? 'A change in formatting only; the prose is the same.'
			: hunk.confidence === 'coarse' ? 'Too large for a detailed comparison here; the full text is in Original.'
				: hunk.ambiguous ? 'The same text repeats here, so this place is approximate.' : '';
		if (note) popover.createDiv({ cls: 'saga-review-popover-note', text: note });
		const actions = popover.createDiv('saga-review-popover-actions');
		// The reviewed action is the authorization (SR-18): no second confirmation, one undoable edit.
		const action = recoveryAction(hunk), blocked = this.recoveryBlocked(item.view, hunk);
		const recover = actionButton(actions, { text: RECOVERY_LABELS[action], icon: action === 'remove' ? 'eraser' : 'history', accent: true });
		recover.disabled = !!blocked;
		recover.addEventListener('click', () => { void this.recover(item.view, hunk); });
		if (blocked) popover.insertBefore(createDiv({ cls: 'saga-review-popover-note', text: blocked }), actions);
		const copy = actionButton(actions, { text: 'Copy text from the snapshot', icon: 'copy' });
		copy.disabled = !hunk.oldText;
		copy.addEventListener('click', () => { void navigator.clipboard.writeText(hunk.oldText).then(() => new Notice('Copied the text from the snapshot.')); });
		const close = () => { this.closePopover(); };
		const anchorRect = anchor?.getBoundingClientRect() ?? (() => {
			const at = entry.live ? livePlaces(hunk, entry.live, item.view.state.doc.length).anchor : 0;
			const coords = item.view.coordsAtPos(at);
			return coords ? { left: coords.left, right: coords.right, top: coords.top, bottom: coords.bottom } : this.bar.getBoundingClientRect();
		})();
		const hostRect = this.host.getBoundingClientRect();
		popover.setCssProps({
			'--saga-review-popover-left': `${Math.max(8, Math.min(anchorRect.left - hostRect.left, hostRect.width - 360))}px`,
			'--saga-review-popover-top': `${anchorRect.bottom - hostRect.top + 6}px`,
		});
		const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } };
		const onDown = (event: MouseEvent) => { if (!popover.contains(event.target as Node)) close(); };
		popover.addEventListener('keydown', onKey);
		doc.addEventListener('mousedown', onDown, true);
		this.popover = { element: popover, close: () => { doc.removeEventListener('mousedown', onDown, true); popover.remove(); } };
		// Opened from the keyboard, focus moves into the popover; a pointer leaves typing focus where it is.
		if (!anchor) copy.focus({ preventScroll: true });
	}

	/** The difference at a document position: its marked text, or the place of a removal. */
	private hunkAt(view: EditorView, position: number): number {
		const entry = this.editors.get(view);
		if (!entry?.live || entry.stale) return -1;
		return entry.hunks.findIndex(hunk => {
			const places = livePlaces(hunk, entry.live!, view.state.doc.length);
			return places.ranges.some(range => range.from <= position && position <= range.to)
				|| (!places.ranges.some(range => range.to > range.from) && Math.abs(places.anchor - position) <= 1);
		});
	}

	/** Right-click on a difference: inspect it, or recover it directly. */
	private addMenuItems(view: EditorView, menu: Parameters<NonNullable<ReturnType<typeof reviewMenuProviders.get>>>[0], position: number | null): boolean {
		if (position === null || this.isOriginal || this.freshness.suspended) return false;
		const index = this.hunkAt(view, position), hunk = this.editors.get(view)?.hunks[index];
		if (!hunk) return false;
		menu.addItem(item => item.setTitle('Inspect difference').setIcon('history').onClick(() => this.inspect(view, index)));
		const action = recoveryAction(hunk), blocked = this.recoveryBlocked(view, hunk);
		if (!blocked) menu.addItem(item => item.setTitle(RECOVERY_LABELS[action]).setIcon(action === 'remove' ? 'eraser' : 'history').onClick(() => { void this.recover(view, hunk); }));
		menu.addSeparator();
		return true;
	}

	/** Why this difference cannot be recovered now, or null. Checked again, in full, when the action runs. */
	private recoveryBlocked(view: EditorView, hunk: ComparisonHunk): string | null {
		const entry = this.editors.get(view), scene = entry ? this.scenes.get(entry.path) : undefined;
		const historical = scene?.historical;
		// Recovery edits text, never structure: a new scene is removed in the Binder, not emptied here.
		if (scene?.added) return 'This scene is new since the snapshot. To remove it, delete the scene in the Binder.';
		if (!entry || !scene || !historical || historical.status === 'unavailable') return 'The snapshot text of this scene is unavailable.';
		if (historical.status === 'changed') return 'The snapshot was changed outside Saga since it was taken, so its text can be copied but not recovered.';
		if (historical.status === 'stored') return 'An older snapshot\'s text is not verified, so it can be copied but not recovered.';
		if (this.plugin.restructuringSession.busy || this.freshness.suspended) return 'Wait for the manuscript restructuring to finish.';
		if (entry.stale || view.state.doc !== entry.doc) return 'The text has changed; the comparison is updating.';
		const file = this.plugin.app.vault.getAbstractFileByPath(entry.path);
		const session = file instanceof TFile ? this.plugin.documents.get(file) : undefined;
		if (!session) return 'This scene is not open for editing.';
		if (session.text.includes('\r')) return 'This scene uses Windows line endings, which a recovery would change throughout. Copy the text instead.';
		const check = planRecovery(entry.doc.toString(), historical.body, hunk);
		return 'refused' in check ? check.refused : null;
	}

	/**
	 * One explicit recovery (docs/architecture.md › Stack review, Recovery): every input is revalidated after the archive reread, immediately before one
	 * exact, isolated, undoable transaction on the originating editor. Anything stale refuses and writes nothing.
	 */
	private async recover(view: EditorView, hunk: ComparisonHunk): Promise<void> {
		const entry = this.editors.get(view), scene = entry ? this.scenes.get(entry.path) : undefined;
		const refuse = (reason: string) => { new Notice(`Nothing was changed. ${reason}`, 8000); };
		const blocked = this.recoveryBlocked(view, hunk);
		if (!entry || !scene || !scene.record || !this.pkg || blocked) { refuse(blocked ?? 'The snapshot text of this scene is unavailable.'); return; }
		const expected = entry.doc, pkg = this.pkg;
		const reread = await readPackageScene(this.plugin.snapshots.store!, pkg, scene.record);
		if (this.disposed || this.pkg !== pkg) return;
		if (reread.status !== 'verified' || scene.historical?.status !== 'verified' || reread.raw !== scene.historical.raw) { refuse('The snapshot changed since it was compared.'); this.scheduleRefresh(0); return; }
		const again = this.recoveryBlocked(view, hunk);
		if (again || view.state.doc !== expected || !this.editors.get(view)?.hunks.includes(hunk)) { refuse(again ?? 'The text has changed; review the difference again.'); return; }
		if (this.plugin.snapshots.busy || this.plugin.documents.isLocked(entry.path)) { refuse('Wait for the current snapshot operation to finish.'); return; }
		const check = planRecovery(expected.toString(), reread.body, hunk);
		if ('refused' in check) { refuse(check.refused); return; }
		const failure = applyRecovery(view, check.plan, nextRecoveryToken());
		if (failure) { refuse(failure); return; }
		this.closePopover();
		new Notice(`${RECOVERY_LABELS[check.plan.action]}: done. Undo restores the previous text.`, 4000);
	}

	private closePopover(): void {
		const popover = this.popover;
		this.popover = null;
		popover?.close();
	}

	setMode(mode: ReviewPresentationMode): void {
		if (this.freshness.suspended || !this.pkg) return;
		this.mode = mode;
		this.closePopover();
		if (mode === 'original') { for (const view of this.editors.keys()) this.present(view, null); this.openOriginal(); this.render(); return; }
		this.closeOriginal(true);
		for (const view of this.editors.keys()) this.compute(view);
		this.render();
	}

	setBasis(basis: ComparisonBasis): void {
		this.basis = basis;
		this.closePopover();
		for (const view of this.editors.keys()) this.compute(view);
		if (this.isOriginal) this.openOriginal();
		this.render();
	}

	// ── Original ────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * A separate read-only reader over the stack in the same leaf. The live stack stays mounted at its size and scroll
	 * position but is inert and hidden from assistive technology; the review toolbar stays usable to return.
	 */
	private openOriginal(): void {
		this.closeOriginal(false);
		const manifest = this.pkg?.manifest;
		if (!manifest) return;
		const doc = this.host.ownerDocument;
		const active = doc.activeElement;
		const focus = active?.instanceOf(HTMLElement) && this.host.contains(active) ? active : null;
		const covered = Array.from(this.host.children).filter((child): child is HTMLElement => child.instanceOf(HTMLElement) && child !== this.bar);
		const stack = this.host.querySelector<HTMLElement>('.scrivenings-stack-container');
		const scrollers = Array.from(this.host.querySelectorAll<HTMLElement>('.scrivenings-scrollable-stack')).map(element => ({ element, top: element.scrollTop }));
		const undo: (() => void)[] = [];
		for (const element of covered) {
			const inert = element.inert, aria = element.getAttribute('aria-hidden');
			element.inert = true; element.setAttribute('aria-hidden', 'true');
			undo.push(() => { element.inert = inert; if (aria === null) element.removeAttribute('aria-hidden'); else element.setAttribute('aria-hidden', aria); });
		}
		for (const [view, entry] of this.editors) {
			const compartment = compartments.get(view);
			if (!compartment) continue;
			view.dispatch({ effects: compartment.reconfigure(this.extension(entry.path, true)), annotations: Transaction.addToHistory.of(false) });
			undo.push(() => { if (view.dom.isConnected && this.editors.has(view)) view.dispatch({ effects: compartment.reconfigure(this.extension(entry.path)), annotations: Transaction.addToHistory.of(false) }); });
		}
		this.host.addClass('saga-review-host');
		undo.push(() => this.host.removeClass('saga-review-host'));
		const reader = this.host.createDiv({ cls: 'saga-review-original', attr: { role: 'region', 'aria-label': 'Snapshot text, read-only' } });
		undo.push(() => { this.destroyReaders(); reader.remove(); });
		const place = () => reader.setCssProps({ '--saga-review-top': `${(stack?.offsetTop ?? this.bar.offsetTop + this.bar.offsetHeight)}px` });
		place();
		const observer = new (doc.defaultView ?? window).ResizeObserver(() => place());
		observer.observe(this.bar);
		undo.push(() => observer.disconnect());
		// The stack's own scroller, rows, width, indents and dividers, so the snapshot reads as the scene does now.
		const scroller = reader.createDiv({ cls: 'scrivenings-scrollable-stack saga-review-original-stack', attr: { tabindex: '0' } });
		const source = this.basis === 'markdown';
		const paths = this.stackPaths();
		paths.forEach((path, index) => {
			const scene = this.scenes.get(path);
			const row = scroller.createDiv('scrivenings-editor-row');
			const header = row.createDiv('saga-review-original-scene');
			header.createSpan({ cls: 'saga-review-original-scene-title', text: sceneName(path) });
			const historical = scene?.historical;
			if (!historical || historical.status === 'unavailable') {
				header.createSpan({ cls: 'saga-review-original-scene-note', text: historical?.status === 'unavailable' ? historical.reason : scene?.coverage || 'Not in this snapshot' });
			} else {
				if (historical.status === 'changed') header.createSpan({ cls: 'saga-review-original-scene-note', text: 'Changed outside Saga since the snapshot: copy only' });
				const text = source ? historical.body : normalizeVisibleText(historical.body, { bodyOnly: true }).text;
				const copy = actionIconButton(header, 'copy', `Copy ${sceneName(path)} from the snapshot`);
				copy.addEventListener('click', () => { void navigator.clipboard.writeText(text).then(() => new Notice('Copied the text from the snapshot.')); });
				const wrapper = row.createDiv('scrivenings-minimal-editor-wrapper');
				this.readers.push(createSnapshotReader(wrapper.createDiv('scrivenings-cm6-container cm-sizer'), editorText(historical.body), source));
			}
			if (index < paths.length - 1) scroller.createDiv({ cls: 'scrivenings-dashed-divider', attr: { 'aria-hidden': 'true' } });
		});
		scroller.focus({ preventScroll: true });
		this.originalCleanup = () => {
			for (const step of undo.reverse()) step();
			for (const entry of scrollers) if (entry.element.isConnected) entry.element.scrollTop = entry.top;
			// Focus returns to the same element without dispatching a selection.
			if (focus?.isConnected) focus.focus({ preventScroll: true });
		};
	}

	private destroyReaders(): void {
		for (const reader of this.readers.splice(0)) reader.destroy();
	}

	private closeOriginal(returnToMargin: boolean): void {
		const cleanup = this.originalCleanup;
		this.originalCleanup = null;
		cleanup?.();
		if (returnToMargin && this.mode === 'original') this.mode = 'margin';
	}

	/** The shared overlay gate (executeCommand: hotkeys and the palette). Only consulted while Original is shown. */
	private installCommandGate(): void {
		const commands = (this.plugin.app as unknown as { commands?: Parameters<typeof installHistoryCommandGate>[0] }).commands;
		if (!commands?.executeCommandById) return;
		this.cleanups.push(installHistoryCommandGate(commands, id => {
			if (!this.isOriginal || id.startsWith('saga:snapshot-review')) return true;
			const onStack = this.plugin.app.workspace.getMostRecentLeaf() === this.leaf || this.leaf.view.containerEl.contains(this.leaf.view.containerEl.ownerDocument.activeElement);
			if (!RESTRUCTURING_COMMANDS.has(id) && !(onStack && (id.startsWith('saga:') || id.startsWith('editor:')))) return true;
			new Notice('The snapshot text is read-only. Return to the current text to use this command.');
			return false;
		}));
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		window.clearTimeout(this.refreshTimer);
		this.closePopover();
		this.closeOriginal(false);
		for (const view of [...this.editors.keys()]) this.detach(view);
		for (const cleanup of this.cleanups.splice(0).reverse()) cleanup();
		this.freshness.dispose();
		this.onClose();
	}
}
