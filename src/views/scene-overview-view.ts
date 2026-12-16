import { MANUSCRIPT_GOALS_CHANGED } from '../core/manuscript-goals';
import { folderMeasuresScene, MANUSCRIPT_EXCLUSION_CHANGED } from '../manuscript/manuscript-exclusion';
import { ItemView, Menu, Notice, Platform, setIcon, TFile, TFolder, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import { get } from 'svelte/store';
import NarrativeLensDialog from '../components/narrativelens.svelte';
import { narrativeLensNeedsPlanning, type NarrativeLensPlanningFacts, type NarrativeLensQuery } from '../binder/narrative-lens';
import type { NarrativeLensTarget } from '../binder/narrative-lens-controller';
import type SagaPlugin from '../main';
import { folderCache, normalizedPath, sessionDrafts, targetFolderPath } from '../core/store';
import { focusedField, focusField, InlineText, OpenEditors } from '../shared/inline-text';
import { SCENE_TENSION_MAX } from '../planning/scenes/planning-scene-fields';
import { selectionModeForClick } from '../binder/binder-selection';
import { containsPath } from '../snapshots/snapshot-paths';
import { isDomInstance } from '../shared/dom-instance';
import {
	isSceneOverviewTab, isSceneOverviewTextColumn, migrateSceneOverviewPaths, normalizeRevisionColumns, normalizeSceneOverviewColumns, retainSceneOverviewPaths, SCENE_OVERVIEW_COLUMNS, SCENE_OVERVIEW_NARRATIVE_COLUMNS, SCENE_OVERVIEW_PLANNING_COLUMNS,
	SCENE_OVERVIEW_TABS, SCENE_OVERVIEW_TEXT_FIELDS, sceneCount, sceneOverviewCheckState,
	sceneOverviewColumn, sceneOverviewColumnValues, sceneOverviewDescendants, sceneOverviewFilterable, sceneOverviewFilterComplete,
	sceneOverviewRowScenes, sceneOverviewSelect, sceneOverviewShownRows, sceneOverviewShownSelection, sceneOverviewTabColumns, sceneOverviewTitle, sceneOverviewTree,
	sceneOverviewVisibleRows, sceneOverviewWordSummary,
	type SceneOverviewColumn, type SceneOverviewFilter, type SceneOverviewNode, type SceneOverviewSelection,
	type SceneOverviewTab, type SceneOverviewTextColumn, type SceneOverviewWordSummary,
} from '../scene-overview/scene-overview';
import { addPlanningCanvasAction } from './planning-canvas-action';
import { chipCell, goalCell, projectGoalDetail, statusCell, storylineCell, wordsCell } from '../scene-overview/scene-overview-cells';
import { openMissingPanel } from '../scene-overview/missing-panel';
import { SceneOverviewSource, type SceneOverviewResult } from '../scene-overview/scene-overview-source';
import {
	RevisionPassesModal, SceneOverviewEditModal, SceneOverviewGoalModal, SceneOverviewRevisionModal, SCENE_TENSION_EDIT,
	type RevisionBulkScope, type RevisionDialogContext, type SceneOverviewDialogKind,
} from '../scene-overview/scene-overview-dialogs';
import {
	addState, emptyCounts, missingSuggestedPasses, revisionIssueText, revisionMarkRefusal, revisionPercent, revisionProgress, revisionRollup, revisionState,
	type EffectivePass, type EffectivePasses, type ResolvedScene, type RevisionCounts, type RevisionState, type StoredBook,
} from '../scene-overview/revision';

export const VIEW_TYPE_SCENE_OVERVIEW = 'saga-scene-overview';

const REFRESH_DELAY = 200;
/** Narrative tab: word recounts and Canvas re-reads after saves, coalesced like the Binder header's word total. */
const NARRATIVE_DELAY = 600;

const EDIT_BUTTONS: readonly { kind: SceneOverviewDialogKind; label: string; icon: string }[] = [
	{ kind: 'pov', label: 'POV', icon: 'user' },
	{ kind: 'characters', label: 'Characters', icon: 'users' },
	{ kind: 'locations', label: 'Locations', icon: 'map-pin' },
	{ kind: 'lore', label: 'Lore', icon: 'book-open' },
	{ kind: 'plotlines', label: 'Plotlines', icon: 'git-branch' },
	{ kind: 'status', label: 'Status', icon: 'tag' },
];


/** Revision cells: one state icon per scene/pass; folders show their descendant roll-up. */
const REVISION_ICONS: Record<RevisionState, string> = { none: 'circle', complete: 'circle-check', modified: 'circle-alert', unavailable: 'circle-help' };
const REVISION_LABELS: Record<RevisionState, string> = { none: 'Not reviewed', complete: 'Completed', modified: 'Modified since review', unavailable: 'Comparison unavailable' };
const ROLLUP_ICONS = { none: 'circle', partial: 'circle-dot', complete: 'circle-check' } as const;
const reviewedOn = (time: number) => new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** The active book's Revision inputs for one render: applicable passes, its completion record and verified ownership. */
interface RevisionView { passes: EffectivePasses; book: StoredBook; resolved: Map<string, ResolvedScene>; visible: EffectivePass[] }


/** Columns the Missing panel offers, every tab's, each once (Word count is never missing). */
const MISSING_COLUMNS = [...SCENE_OVERVIEW_COLUMNS, ...SCENE_OVERVIEW_PLANNING_COLUMNS, ...SCENE_OVERVIEW_NARRATIVE_COLUMNS]
	.filter((column, index, all) => sceneOverviewFilterable(column.key) && all.findIndex(other => other.key === column.key) === index);

interface RenderedRow { element: HTMLTableRowElement; signature: string }

/**
 * Scene overview: an on-demand workspace table of the active project's manuscript hierarchy (Binder folders and
 * scenes in Binder order). The **Metadata** tab shows each scene's POV, assignments,
 * Plotlines and Binder statuses with focused bulk-edit dialogs; the **Planning** tab edits each scene's Summary, Goal,
 * Conflict, Outcome and Tension in place; the **Narrative** tab shows Plotlines, Canvas Threads
 * and Promises/Payoffs, word counts and word goals, and edits only word goals; the **Revision** tab shows one column
 * per revision pass with each scene's review state and folder roll-ups. All tabs share one hierarchy, expansion,
 * selection, search and filter state. It holds view state only (tab and per-tab columns in the leaf state; the rest
 * in memory); every value is read from and written to its existing Saga authority.
 */
export class SceneOverviewView extends ItemView {
	private readonly source: SceneOverviewSource;
	private tab: SceneOverviewTab = 'metadata';
	private columnsByTab: Record<SceneOverviewTab, SceneOverviewColumn[]> = {
		metadata: normalizeSceneOverviewColumns(null, 'metadata'), planning: normalizeSceneOverviewColumns(null, 'planning'), narrative: normalizeSceneOverviewColumns(null, 'narrative'), revision: [],
	};
	/** Revision: pass columns hidden through Columns (leaf state `revisionColumns`), so new passes show by default. */
	private revisionHidden: string[] = [];
	/** Revision only: show scenes with an incomplete pass ('*': any pass; otherwise every listed pass, AND). */
	private incomplete = new Set<string>();
	private incompletePanel: HTMLElement | null = null;
	private closeIncompletePanel: (() => void) | null = null;
	private revision: RevisionView | null = null;
	private revisionTimer: number | null = null;
	private fingerprintsStale = true;
	private fingerprintsLoading = false;
	/** Scenes with a single-cell mark or reset in flight. */
	private readonly revisionBusy = new Set<string>();
	private search = '';
	private filters: SceneOverviewFilter[] = [];
	private collapsed = new Set<string>();
	private selection: SceneOverviewSelection = { selected: new Set(), anchor: null };
	private root = '';
	private tree: SceneOverviewNode[] = [];
	private descendants = new Map<string, string[]>();
	private treeStale = true;
	private shown: Set<string> | null = null;
	private visible: SceneOverviewNode[] = [];
	private readonly rows = new Map<string, RenderedRow>();
	private order: string[] = [];
	private renderedColumns = '';
	private plotlineSignature = '';
	private threadSignature = '';
	private timer: number | null = null;
	private dirty = false;
	private resize: ResizeObserver | null = null;
	/** Missing-value filters (one per column, AND) and their panel. */
	private closeMissingPanel: (() => void) | null = null;
	/**
	 * Condition filter: the narrative lens's conditions and rules (POV character, Lore note, Plotline, Thread,
	 * Promise/Payoff, Tension, Binder status; Match all/any), kept here only, so the Binder and stack are untouched.
	 */
	private lensQuery: NarrativeLensQuery | null = null;
	private lensPlanning: NarrativeLensPlanningFacts | null = null;
	private lensMatches: Set<string> | null = null;
	private lensStale = false;
	private lensDialog: Record<string, unknown> | null = null;
	private lensApplyGeneration = 0;
	/** Narrative tab loading: pending Canvas re-read and word recount, coalesced and only while the tab is shown. */
	private narrativeTimer: number | null = null;
	private canvasStale = true;
	private wordsStale = true;
	private canvasAvailable = true;
	// DOM
	private shell: HTMLElement | null = null;
	private subtitle!: HTMLElement;
	private tabButtons = new Map<SceneOverviewTab, HTMLButtonElement>();
	private searchInput!: HTMLInputElement;
	private filterButton!: HTMLButtonElement;
	private missingButton!: HTMLButtonElement;
	private selectionLabel!: HTMLElement;
	private clearSelectionButton!: HTMLButtonElement;
	private projectSummary!: HTMLElement;
	private projectGoalButton!: HTMLButtonElement;
	private projectProgress!: HTMLElement;
	private goalButton!: HTMLButtonElement;
	private tensionButton!: HTMLButtonElement;
	/** Planning tab texts being edited. */
	private readonly editors = new OpenEditors();
	private revisionSummary!: HTMLElement;
	private revisionProgressText!: HTMLElement;
	private incompleteButton!: HTMLButtonElement;
	private incompleteHost!: HTMLElement;
	private markButton!: HTMLButtonElement;
	private editBar!: HTMLElement;
	private editButtons: HTMLButtonElement[] = [];
	private note!: HTMLElement;
	private scroller!: HTMLElement;
	private table!: HTMLTableElement;
	private head!: HTMLTableSectionElement;
	private body!: HTMLTableSectionElement;
	private headCheck: HTMLInputElement | null = null;
	private message!: HTMLElement;

	constructor(leaf: WorkspaceLeaf, private readonly plugin: SagaPlugin) {
		super(leaf);
		this.source = new SceneOverviewSource(plugin);
	}

	getViewType(): string { return VIEW_TYPE_SCENE_OVERVIEW; }
	getDisplayText(): string { return 'Scene overview'; }
	getIcon(): string { return 'table-2'; }

	private get columns(): SceneOverviewColumn[] { return this.columnsByTab[this.tab]; }

	/** `columns` keeps the Metadata tab's key from before the Narrative tab existed. */
	getState(): Record<string, unknown> {
		return { tab: this.tab, columns: [...this.columnsByTab.metadata], planningColumns: [...this.columnsByTab.planning], narrativeColumns: [...this.columnsByTab.narrative],
			revisionColumns: { hidden: [...this.revisionHidden] } };
	}
	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const record = state && typeof state === 'object' ? state as Record<string, unknown> : {};
		if (record.columns !== undefined) this.columnsByTab.metadata = normalizeSceneOverviewColumns(record.columns, 'metadata');
		if (record.planningColumns !== undefined) this.columnsByTab.planning = normalizeSceneOverviewColumns(record.planningColumns, 'planning');
		if (record.narrativeColumns !== undefined) this.columnsByTab.narrative = normalizeSceneOverviewColumns(record.narrativeColumns, 'narrative');
		if (record.revisionColumns !== undefined) this.revisionHidden = normalizeRevisionColumns(record.revisionColumns);
		if (isSceneOverviewTab(record.tab)) this.tab = record.tab;
		if (this.shell) this.applyTab();
		await super.setState(state, result);
	}

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		this.contentEl.addClass('saga-scene-overview-container');
		addPlanningCanvasAction(this, this.plugin);
		const shell = this.shell = this.contentEl.createDiv({ cls: 'saga-scene-overview' });
		this.header(shell);
		this.projectSummary = shell.createDiv({ cls: 'saga-so-project-goal' });
		this.projectGoalButton = this.toolButton(this.projectSummary, 'target', 'Project goal', () => this.openScopeGoal(null), false);
		this.projectProgress = this.projectSummary.createSpan();
		this.revisionSummary = shell.createDiv({ cls: 'saga-so-project-goal saga-so-revision-summary' });
		this.toolButton(this.revisionSummary, 'list-checks', 'Manage passes', () => this.openPasses(), false);
		this.revisionProgressText = this.revisionSummary.createSpan({ attr: { 'aria-live': 'polite' } });
		this.toolbar(shell);
		this.note = shell.createDiv({ cls: 'saga-so-note' });
		this.note.hide();
		this.message = shell.createDiv({ cls: 'saga-so-message' });
		this.scroller = shell.createDiv({ cls: 'saga-so-scroller', attr: { tabindex: '0', 'aria-label': 'Scenes' } });
		this.table = this.scroller.createEl('table', { cls: 'saga-so-table', attr: { role: 'grid', 'aria-multiselectable': 'true' } });
		this.head = this.table.createTHead();
		this.body = this.table.createTBody();
		this.body.addEventListener('click', event => this.rowClick(event));
		this.body.addEventListener('dblclick', event => this.rowDoubleClick(event));
		this.scroller.addEventListener('keydown', event => this.keydown(event));
		this.root = normalizedPath(get(targetFolderPath));
		this.subscribe();
		this.resize = new ResizeObserver(() => {
			if (!this.shell?.isShown()) return;
			if (this.dirty) this.schedule();
			this.scheduleNarrative();
			this.scheduleRevision();
		});
		this.resize.observe(shell);
		this.applyTab();
	}

	async onClose(): Promise<void> {
		// Text being typed is saved, as when its field loses focus; a refusal keeps it as a session draft.
		this.editors.commit();
		this.editors.clear();
		if (this.timer !== null) window.clearTimeout(this.timer);
		if (this.narrativeTimer !== null) window.clearTimeout(this.narrativeTimer);
		if (this.revisionTimer !== null) window.clearTimeout(this.revisionTimer);
		this.timer = this.narrativeTimer = this.revisionTimer = null;
		this.closeMissingPanel?.();
		this.closeIncompletePanel?.();
		this.source.resetRevision();
		this.revision = null;
		this.closeLens(false);
		this.lensApplyGeneration++;
		this.resize?.disconnect(); this.resize = null;
		this.rows.clear();
		this.source.invalidate();
		this.source.resetNarrative();
		this.shell = null;
		this.contentEl.empty();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Events

	private subscribe(): void {
		const { app } = this;
		this.register(folderCache.subscribe(() => { this.treeStale = true; this.wordsStale = true; this.lensStale = true; this.schedule(); this.scheduleNarrative(); }));
		this.register(targetFolderPath.subscribe(value => {
			const root = normalizedPath(value);
			if (root === this.root) return;
			// Another project or manuscript: its selection, expansion and filters don't carry over.
			this.root = root;
			this.selection = { selected: new Set(), anchor: null };
			this.collapsed.clear();
			this.filters = [];
			this.incomplete.clear();
			this.closeMissingPanel?.();
			this.closeIncompletePanel?.();
			this.closeLens(false);
			this.lensApplyGeneration++;
			this.lensQuery = null;
			this.lensPlanning = this.lensMatches = null;
			this.source.invalidate();
			this.source.resetNarrative();
			this.source.resetRevision();
			this.canvasStale = this.wordsStale = this.fingerprintsStale = true;
			this.treeStale = true;
			this.schedule();
			this.scheduleNarrative();
			this.scheduleRevision();
		}));
		this.registerEvent(app.metadataCache.on('changed', file => {
			const path = normalizedPath(file.path);
			if (!this.inRoot(path)) return;
			this.source.invalidate(path);
			this.lensStale = true;
			this.schedule();
		}));
		this.registerEvent(app.vault.on('modify', file => {
			if (!(file instanceof TFile)) return;
			const path = normalizedPath(file.path);
			// Body words and Revision fingerprints follow saves; Canvas Threads and Promises/Payoffs follow the registered Canvas file.
			if (file.extension === 'md' && this.inRoot(path)) { this.wordsStale = this.fingerprintsStale = true; this.scheduleNarrative(); this.scheduleRevision(); }
			else if (file.extension === 'canvas' && path === normalizedPath(this.plugin.planning.activeScope?.canvasPath ?? '')) {
				this.canvasStale = true;
				this.scheduleNarrative();
				this.reloadLensPlanning();
			}
		}));
		this.registerEvent(app.vault.on('rename', (file, oldPath) => {
			const from = normalizedPath(oldPath), to = normalizedPath(file.path);
			this.selection = { selected: migrateSceneOverviewPaths(this.selection.selected, from, to),
				anchor: this.selection.anchor && containsPath(from, this.selection.anchor) ? `${to}${this.selection.anchor.slice(from.length)}` : this.selection.anchor };
			this.collapsed = new Set(migrateSceneOverviewPaths(this.collapsed, from, to));
			this.source.invalidate();
			this.lensStale = true;
			// Canvas values are keyed by scene path; a moved scene is re-read with the next Canvas read.
			this.canvasStale = this.wordsStale = this.fingerprintsStale = true;
			this.scheduleNarrative();
			this.scheduleRevision();
		}));
		// Pass definitions and completion records (this view's own marks, Manage passes, locator bookkeeping).
		this.register(this.plugin.revision.subscribe(() => {
			if (this.tab !== 'revision') return;
			this.fingerprintsStale = true;
			this.schedule();
			this.scheduleRevision();
		}));
		const goalsChanged = () => { if (this.tab === 'narrative') this.schedule(); };
		window.addEventListener(MANUSCRIPT_GOALS_CHANGED, goalsChanged);
		this.register(() => window.removeEventListener(MANUSCRIPT_GOALS_CHANGED, goalsChanged));
		const statuses = () => { this.lensStale = true; this.schedule(); };
		window.addEventListener('scene-statuses-changed', statuses);
		this.register(() => window.removeEventListener('scene-statuses-changed', statuses));
		// A planning text refused or resolved in Plot (the same scene field) shows here too.
		this.register(sessionDrafts.subscribe(() => { if (this.tab === 'planning') this.schedule(); }));
		// Cut marks change row presentation and the Narrative totals; nothing is read again.
		const cut = () => this.schedule();
		window.addEventListener(MANUSCRIPT_EXCLUSION_CHANGED, cut);
		this.register(() => window.removeEventListener(MANUSCRIPT_EXCLUSION_CHANGED, cut));
		// Plotline names/colours: membership changes arrive as each scene's own metadata change. Thread names, colours
		// and resolution are baked into the Canvas values, so a change re-reads them.
		this.register(this.plugin.planning.subscribeStorylines(() => {
			const planning = this.plugin.planning;
			const plotlines = JSON.stringify(planning.plotlines.map(plotline => [plotline.id, plotline.name, plotline.color]));
			const threads = JSON.stringify(planning.threads.map(thread => [thread.id, thread.name, thread.color, thread.resolved]));
			if (plotlines !== this.plotlineSignature) { this.plotlineSignature = plotlines; this.lensStale = true; this.schedule(); }
			if (threads !== this.threadSignature) { this.threadSignature = threads; this.canvasStale = true; this.scheduleNarrative(); this.reloadLensPlanning(); }
		}));
		// Lore titles, classification and the active lore scope.
		this.register(this.plugin.loreIndex.subscribe(() => { this.source.invalidate(); this.lensStale = true; this.schedule(); }));
		this.register(this.plugin.subscribeProjectSettings(() => {
			this.source.invalidate(); this.lensStale = this.canvasStale = true;
			this.schedule(); this.scheduleNarrative();
		}));
	}

	private inRoot(path: string): boolean { return Boolean(this.root) && containsPath(this.root, path) && path !== this.root; }

	/** Coalesces bursts; a hidden view only marks itself dirty and catches up when shown. */
	private schedule(): void {
		if (!this.shell) return;
		if (!this.shell.isShown()) { this.dirty = true; return; }
		if (this.timer !== null) return;
		this.timer = window.setTimeout(() => { this.timer = null; this.render(); }, REFRESH_DELAY);
	}

	/** Narrative data is read only while that tab is active; pending staleness is caught up when it is shown again. */
	private scheduleNarrative(delay = NARRATIVE_DELAY): void {
		if (!this.shell || this.tab !== 'narrative' || (!this.canvasStale && !this.wordsStale)) return;
		if (!this.shell.isShown()) { this.dirty = true; return; }
		if (this.narrativeTimer !== null) window.clearTimeout(this.narrativeTimer);
		this.narrativeTimer = window.setTimeout(() => { this.narrativeTimer = null; void this.loadNarrative(); }, delay);
	}

	private async loadNarrative(): Promise<void> {
		if (!this.shell || this.tab !== 'narrative') return;
		const canvas = this.canvasStale, words = this.wordsStale;
		this.canvasStale = this.wordsStale = false;
		const root = this.root;
		if (canvas) this.canvasAvailable = await this.source.loadNarrative();
		if (words) {
			if (this.treeStale) this.render();
			if (!await this.source.countWords(this.tree.filter(row => !row.isFolder).map(row => row.path))) this.wordsStale = true;
		}
		if (this.root !== root) return;
		this.updateNote();
		this.schedule();
	}

	/**
	 * Revision fingerprints are read only while that tab is shown, after scene saves, renames and record changes
	 * (coalesced like the Narrative word recount), and only for scenes with a completion of a monitored pass.
	 */
	private scheduleRevision(delay = NARRATIVE_DELAY): void {
		if (!this.shell || this.tab !== 'revision' || !this.fingerprintsStale) return;
		if (!this.shell.isShown()) { this.dirty = true; return; }
		if (this.revisionTimer !== null) window.clearTimeout(this.revisionTimer);
		this.revisionTimer = window.setTimeout(() => { this.revisionTimer = null; void this.loadRevision(); }, delay);
	}

	private async loadRevision(): Promise<void> {
		if (!this.shell || this.tab !== 'revision') return;
		this.fingerprintsStale = false;
		if (this.treeStale) this.render();
		const projectId = this.source.projectId;
		if (!projectId) return;
		const monitored = new Set(this.plugin.revision.passes().passes.filter(pass => pass.monitored).map(pass => pass.id));
		const resolved = this.source.revisionScenes(this.tree.filter(row => !row.isFolder).map(row => row.path));
		const paths = [...resolved.values()].filter(scene => scene.record && Object.keys(scene.record.passes).some(id => monitored.has(id))).map(scene => scene.path);
		this.fingerprintsLoading = true;
		const loaded = await this.source.loadFingerprints(paths);
		this.fingerprintsLoading = false;
		if (!loaded || projectId !== this.source.projectId) return;
		this.schedule();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Static structure

	/** The tab switch sits at the right of the header line, so it adds no row above the table. */
	private header(parent: HTMLElement): void {
		const header = parent.createDiv({ cls: 'saga-so-header' });
		setIcon(header.createDiv({ cls: 'saga-so-header-icon', attr: { 'aria-hidden': 'true' } }), 'table-2');
		const heading = header.createDiv({ cls: 'saga-so-heading' });
		heading.createEl('h2', { text: 'Scene overview' });
		this.subtitle = heading.createDiv({ cls: 'saga-so-subtitle' });
		const tabs = header.createDiv({ cls: 'saga-so-tabs', attr: { role: 'tablist', 'aria-label': 'Scene overview tabs' } });
		for (const entry of SCENE_OVERVIEW_TABS) {
			const button = tabs.createEl('button', { cls: 'saga-so-tab', attr: { type: 'button', role: 'tab' } });
			setIcon(button.createSpan({ cls: 'saga-so-tab-icon', attr: { 'aria-hidden': 'true' } }), entry.icon);
			button.createSpan({ text: entry.label });
			button.addEventListener('click', () => this.setTab(entry.key));
			this.tabButtons.set(entry.key, button);
		}
	}

	private toolbar(parent: HTMLElement): void {
		const bar = parent.createDiv({ cls: 'saga-so-toolbar' });
		const search = bar.createDiv({ cls: 'saga-so-search' });
		setIcon(search.createSpan({ cls: 'saga-so-search-icon', attr: { 'aria-hidden': 'true' } }), 'search');
		this.searchInput = search.createEl('input', { type: 'search', attr: { placeholder: 'Search scenes...', 'aria-label': 'Search scenes', spellcheck: 'false' } });
		this.searchInput.addEventListener('input', () => { this.search = this.searchInput.value; this.render(); });
		this.filterButton = this.toolButton(bar, 'filter', 'Filter', () => this.toggleLens());
		this.filterButton.setAttribute('aria-haspopup', 'dialog');
		// The lens dialog treats its toggle as its own control, so a click closes it rather than reopening it.
		this.filterButton.dataset.narrativeLensToggle = '';
		const missingHost = bar.createDiv({ cls: 'saga-so-filter-host' });
		this.missingButton = this.toolButton(missingHost, 'circle-dashed', 'Missing', () => this.toggleMissingPanel(missingHost));
		this.missingButton.setAttribute('aria-haspopup', 'dialog');
		// Revision only: the Missing panel's pattern for passes that are not currently complete.
		this.incompleteHost = bar.createDiv({ cls: 'saga-so-filter-host' });
		this.incompleteButton = this.toolButton(this.incompleteHost, 'list-todo', 'Incomplete', () => this.toggleIncompletePanel());
		this.incompleteButton.setAttribute('aria-haspopup', 'dialog');
		this.toolButton(bar, 'columns-3', 'Columns', event => this.columnsMenu(event));
		bar.createDiv({ cls: 'saga-so-spacer' });
		this.selectionLabel = bar.createDiv({ cls: 'saga-so-selection', attr: { 'aria-live': 'polite' } });
		this.clearSelectionButton = bar.createEl('button', { cls: 'clickable-icon saga-so-clear-selection', attr: { type: 'button', 'aria-label': 'Clear selection', title: 'Clear selection' } });
		setIcon(this.clearSelectionButton, 'x');
		this.clearSelectionButton.addEventListener('click', () => this.setSelection({ selected: new Set(), anchor: null }));
		// Narrative tab: the only edit there, in the toolbar line (no edit row).
		this.goalButton = this.toolButton(bar, 'target', 'Set word goal', () => this.openGoal(this.selectedScenes()), false);
		this.goalButton.addClass('saga-so-goal-tool');
		// Planning tab: texts are edited in their cells; Tension can also be set for a selection.
		this.tensionButton = this.toolButton(bar, 'activity', 'Set tension', () => this.openTension(this.selectedScenes()), false);
		// Revision tab: the bulk pass dialog for the selection, the filtered scenes or the whole manuscript.
		this.markButton = this.toolButton(bar, 'check-check', 'Mark passes', () => this.openRevisionBulk(null, null), false);
		this.editBar = parent.createDiv({ cls: 'saga-so-edit-bar', attr: { role: 'toolbar', 'aria-label': 'Edit selected scenes' } });
		this.editButtons = EDIT_BUTTONS.map(entry => {
			const button = this.toolButton(this.editBar, entry.icon, entry.label, () => this.openEdit(entry.kind), false);
			button.dataset.kind = entry.kind;
			return button;
		});
	}

	private toolButton(parent: HTMLElement, icon: string, label: string, action: (event: MouseEvent) => void, chevron = true): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'saga-so-tool', attr: { type: 'button' } });
		setIcon(button.createSpan({ cls: 'saga-so-tool-icon', attr: { 'aria-hidden': 'true' } }), icon);
		button.createSpan({ cls: 'saga-so-tool-label', text: label });
		if (chevron) setIcon(button.createSpan({ cls: 'saga-so-tool-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-down');
		button.addEventListener('click', action);
		return button;
	}

	private columnsMenu(event: MouseEvent): void {
		const menu = new Menu();
		const tab = this.tab;
		if (tab === 'revision') {
			const passes = this.plugin.revision.passes().passes;
			if (!passes.length) menu.addItem(item => item.setTitle('No revision passes yet').setDisabled(true));
			for (const pass of passes) {
				const shown = !this.revisionHidden.includes(pass.id);
				menu.addItem(item => item.setTitle(pass.name).setIcon('list-checks').setChecked(shown).onClick(() => {
					this.revisionHidden = shown ? [...this.revisionHidden, pass.id] : this.revisionHidden.filter(id => id !== pass.id);
					this.app.workspace.requestSaveLayout();
					this.rebuild();
				}));
			}
		}
		for (const column of sceneOverviewTabColumns(tab)) {
			const shown = this.columnsByTab[tab].includes(column.key);
			menu.addItem(item => item.setTitle(column.label).setIcon(column.icon).setChecked(shown).onClick(() => {
				const current = this.columnsByTab[tab];
				this.columnsByTab[tab] = shown ? current.filter(key => key !== column.key) : normalizeSceneOverviewColumns([...current, column.key], tab);
				this.app.workspace.requestSaveLayout();
				this.rebuild();
			}));
		}
		const target = isDomInstance(event.currentTarget, HTMLElement) ? event.currentTarget.getBoundingClientRect() : null;
		if (target) menu.showAtPosition({ x: target.left, y: target.bottom + 4 });
		else menu.showAtMouseEvent(event);
	}

	private setTab(tab: SceneOverviewTab): void {
		if (tab === this.tab) return;
		const leaving = this.tab;
		this.tab = tab;
		this.closeMissingPanel?.();
		this.closeIncompletePanel?.();
		// Revision's fingerprints and shared metrics are released when the tab is left and read again when it is shown.
		if (leaving === 'revision') { this.source.resetRevision(); this.revision = null; }
		this.app.workspace.requestSaveLayout();
		this.applyTab();
	}

	/** Shows the active tab's controls and columns; entering Narrative reads the Canvas and counts words, Revision its fingerprints. */
	private applyTab(): void {
		for (const [key, button] of this.tabButtons) {
			button.toggleClass('is-active', key === this.tab);
			button.setAttribute('aria-selected', String(key === this.tab));
		}
		const narrative = this.tab === 'narrative', revision = this.tab === 'revision';
		this.projectSummary.toggle(narrative);
		this.revisionSummary.toggle(revision);
		this.editBar.toggle(this.tab === 'metadata');
		this.goalButton.toggle(narrative);
		this.tensionButton.toggle(this.tab === 'planning');
		this.shell?.toggleClass('is-even', this.tab === 'planning');
		this.markButton.toggle(revision);
		this.incompleteHost.toggle(revision);
		this.shell?.toggleClass('is-narrative', narrative);
		this.shell?.toggleClass('is-revision', revision);
		if (narrative) { this.canvasStale = this.wordsStale = true; this.scheduleNarrative(0); }
		if (revision) { this.fingerprintsStale = true; this.scheduleRevision(0); }
		this.updateNote();
		this.rebuild();
	}

	/**
	 * Narrative: why Threads and Promises/Payoffs are empty when no registered Canvas could be read. Revision: malformed
	 * pass or progress records, which are ignored and never repaired.
	 */
	private updateNote(): void {
		const revision = this.tab === 'revision' && this.revision
			? [...this.revision.passes.problems.map(problem => problem.message), ...(this.revision.book.problem ? [this.revision.book.problem] : [])] : [];
		const show = revision.length > 0 || (this.tab === 'narrative' && this.source.narrativeLoaded && !this.canvasAvailable);
		this.note.toggle(show);
		if (revision.length) this.note.setText(revision.join(' '));
		else if (show) this.note.setText('No Planning Canvas could be read for this project, so Plot points, Threads and Promises/Payoffs are unavailable.');
	}

	// -------------------------------------------------------------------------------------------------------------
	// Rendering

	/** Full rebuild of the table (tab or columns changed, view state restored). Scroll position is kept. */
	private rebuild(): void {
		this.renderedColumns = '';
		this.render();
	}

	private render(): void {
		if (!this.shell) return;
		this.dirty = false;
		const root = this.root;
		const projectName = this.source.projectName;
		const rootName = sceneOverviewTitle(root.split('/').pop() ?? root);
		this.subtitle.setText(root ? [projectName, `Manuscript: ${rootName}`].filter(Boolean).join(' · ') : '');
		if (this.treeStale) {
			this.tree = sceneOverviewTree(get(folderCache), root);
			this.treeStale = false;
			this.descendants = new Map(this.tree.filter(row => row.isFolder).map(row => [row.path, sceneOverviewDescendants(this.tree, row.path)]));
			const scenes = new Set(this.tree.filter(row => !row.isFolder).map(row => row.path));
			const selected = retainSceneOverviewPaths(this.selection.selected, scenes);
			if (selected !== this.selection.selected) this.selection = { selected, anchor: this.selection.anchor && this.tree.some(row => row.path === this.selection.anchor) ? this.selection.anchor : null };
			const folders = new Set(this.tree.filter(row => row.isFolder).map(row => row.path));
			for (const path of [...this.collapsed]) if (!folders.has(path)) this.collapsed.delete(path);
		}
		const sceneTotal = this.tree.filter(row => !row.isFolder).length;
		this.projectSummary.toggle(this.tab === 'narrative' && !!root && !!this.source.projectId);
		this.revisionSummary.toggle(this.tab === 'revision' && !!root && !!this.source.projectId);
		if (!root || !this.source.projectId) return this.showMessage('Choose an active project with a manuscript folder to see its scenes.');

		if (this.tab === 'revision') this.prepareRevision();
		this.shown = sceneOverviewShownRows(this.tree, path => this.source.values(path), this.search, this.filters, this.columns, this.allowedScenes());
		// D-06: a search or filter keeps only the checks it shows. Deferred while the tab's values first load, so a
		// scene is never unchecked only because its Canvas values or fingerprints are not read yet.
		if (this.shownSettled()) this.selection = sceneOverviewShownSelection(this.selection, this.shown);
		if (this.tab === 'revision') this.updateRevisionSummary();
		if (this.tab === 'narrative') {
			const paths = this.tree.filter(row => !row.isFolder).map(row => row.path);
			// The manuscript total and the project goal count active scenes only; cut scenes are named apart.
			const isCut = this.plugin.manuscriptCutPredicate();
			const active = paths.filter(path => !isCut(path));
			const { words } = sceneOverviewWordSummary(active, path => this.source.savedWords(path), () => null);
			const goal = this.plugin.getActiveProject()?.manuscriptWordGoal;
			const detail = projectGoalDetail(words, goal, paths.length - active.length);
			if (this.shown) detail.push(`Filter shows ${paths.filter(path => this.shown!.has(path)).length} of ${sceneCount(paths.length)}`);
			this.projectProgress.setText(detail.join(' · '));
		}
		if (!this.tree.length) return this.showMessage('This manuscript has no scenes yet.');
		if (this.tab === 'revision' && this.revision && !this.revision.passes.passes.length) {
			// An empty pass list is its own state, never a fabricated 100%.
			const standalone = !this.plugin.revision.scope()?.seriesId;
			const blocked = this.revision.passes.problems.length > 0;
			return this.showMessage(blocked ? 'The saved revision passes can’t be used until they are fixed (see above).'
				: 'No revision passes yet. Passes are independent editing work items, such as Structure, Dialogue or Proofread, separate from Binder statuses.',
			blocked ? undefined : standalone ? 'Add suggested passes' : 'Manage passes',
			blocked ? undefined : standalone ? () => { void this.addSuggestedPasses(); } : () => this.openPasses());
		}
		this.visible = sceneOverviewVisibleRows(this.tree, this.collapsed, this.shown);
		const conditions = this.lensQuery?.conditions.length ?? 0;
		this.filterButton.toggleClass('is-active', conditions > 0);
		this.filterButton.querySelector('.saga-so-tool-label')?.setText(conditions ? `Filter · ${conditions}` : 'Filter');
		const missing = this.filters.filter(sceneOverviewFilterComplete).length;
		this.missingButton.toggleClass('is-active', missing > 0);
		this.missingButton.querySelector('.saga-so-tool-label')?.setText(missing ? `Missing · ${missing}` : 'Missing');
		this.incompleteButton.toggleClass('is-active', this.incomplete.size > 0);
		this.incompleteButton.querySelector('.saga-so-tool-label')?.setText(this.incomplete.size ? `Incomplete · ${this.incomplete.size}` : 'Incomplete');
		if (this.shown && !this.visible.length) {
			this.showMessage('No scenes match the search and filters.', 'Clear search and filters', () => {
				this.search = ''; this.searchInput.value = ''; this.filters = []; this.closeMissingPanel?.();
				this.incomplete.clear(); this.closeIncompletePanel?.();
				this.closeLens(false); void this.applyLens(null);
			});
			this.updateSelectionUi(sceneTotal);
			return;
		}
		this.message.hide();
		this.scroller.show();
		const columnsKey = this.tab === 'revision'
			? `revision:${(this.revision?.visible ?? []).map(pass => `${pass.id}\u0001${pass.name}\u0001${pass.monitored}`).join('|')}`
			: `${this.tab}:${this.columns.join(',')}`;
		if (columnsKey !== this.renderedColumns) {
			this.editors.commit();
			this.renderHead();
			this.table.setCssProps({ '--saga-co-texts': String(this.columns.filter(isSceneOverviewTextColumn).length) });
			this.body.empty();
			this.rows.clear();
			this.order = [];
			this.renderedColumns = columnsKey;
		}
		const nextOrder = this.visible.map(row => row.path);
		const sameOrder = nextOrder.length === this.order.length && nextOrder.every((path, index) => path === this.order[index]);
		const scrollTop = this.scroller.scrollTop;
		if (!sameOrder) {
			// Reuse existing row elements; only rows whose content changed are re-rendered.
			const keep = new Set(nextOrder);
			for (const [path, row] of this.rows) if (!keep.has(path)) { this.editors.commit(path); row.element.remove(); this.rows.delete(path); }
		}
		const open = this.editors.held();
		let previous: HTMLTableRowElement | null = null;
		for (const node of this.visible) {
			const signature = this.rowSignature(node);
			let row = this.rows.get(node.path);
			if (!row) {
				row = { element: this.body.createEl('tr'), signature: '' };
				this.rows.set(node.path, row);
			}
			if (row.signature !== signature && !open.has(node.path)) {
				const focused = focusedField(row.element);
				this.renderRow(row.element, node);
				row.signature = signature;
				focusField(row.element, focused);
			}
			if (!sameOrder) {
				const expected: ChildNode | null = previous ? previous.nextSibling : this.body.firstChild;
				if (expected !== row.element) { this.editors.commit(node.path); this.body.insertBefore(row.element, expected); }
			}
			previous = row.element;
		}
		this.order = nextOrder;
		this.scroller.scrollTop = scrollTop;
		if (this.tab === 'revision') this.updateRevisionHead();
		this.updateSelectionUi(sceneTotal);
	}

	private showMessage(text: string, action?: string, run?: () => void): void {
		this.message.empty();
		this.message.createDiv({ text });
		if (action && run) {
			const button = this.message.createEl('button', { text: action, attr: { type: 'button' } });
			button.addEventListener('click', run);
		}
		this.message.show();
		this.scroller.hide();
		if (!this.root || !this.tree.length) this.updateSelectionUi(0);
	}

	private renderHead(): void {
		this.head.empty();
		const row = this.head.insertRow();
		const check = row.createEl('th', { cls: 'saga-so-check' });
		this.headCheck = check.createEl('input', { type: 'checkbox', attr: { 'aria-label': 'Select all shown scenes' } });
		this.headCheck.addEventListener('click', () => {
			const scenes = this.shownScenes();
			const all = scenes.length > 0 && scenes.every(path => this.selection.selected.has(path));
			this.setSelection({ selected: all ? new Set() : new Set(scenes), anchor: null });
		});
		row.createEl('th', { cls: 'saga-so-title', text: 'Manuscript' });
		if (this.tab === 'revision') {
			// One column per pass: its name and the current progress of the scope the summary describes.
			for (const pass of this.revision?.visible ?? []) {
				const th = row.createEl('th', { cls: 'saga-so-col saga-so-col-pass' });
				th.dataset.pass = pass.id;
				th.createDiv({ cls: 'saga-so-pass-heading', text: pass.name });
				th.createDiv({ cls: 'saga-so-pass-count' });
			}
			return;
		}
		for (const key of this.columns) row.createEl('th', { cls: `saga-so-col saga-so-col-${key}`, text: sceneOverviewColumn(key).label });
	}

	/** A folder's descendant word counts and the goals that exist (no target is invented for scenes without one). */
	private folderWords(path: string): SceneOverviewWordSummary {
		// An active folder measures its active scenes; a cut folder measures its own (all cut) content.
		const isCut = this.plugin.manuscriptCutPredicate();
		const scenes = (this.descendants.get(path) ?? []).filter(scene => folderMeasuresScene(isCut, path, scene));
		return sceneOverviewWordSummary(scenes, scene => this.source.savedWords(scene), scene => this.source.sceneGoal(scene));
	}

	private rowSignature(node: SceneOverviewNode): string {
		if (this.tab === 'revision') {
			const scene = node.isFolder ? null : this.revision?.resolved.get(node.path);
			return JSON.stringify([node.title, node.depth, node.isFolder && this.collapsed.has(node.path), this.plugin.isManuscriptCut(node.path), scene?.issue ?? null, scene?.dormant ?? 0,
				this.revisionBusy.has(node.path), (this.revision?.visible ?? []).map(pass => node.isFolder ? this.folderCounts(node.path, pass)
					: [this.revisionStateOf(node.path, pass), scene?.record?.passes[pass.id]?.completedAt ?? null])]);
		}
		const values = node.isFolder ? null : this.source.values(node.path);
		const status = node.isFolder ? this.source.statusValues(node.path) : values!.status;
		const words = node.isFolder && this.tab === 'narrative' ? this.folderWords(node.path) : null;
		return JSON.stringify([node.title, node.depth, node.isFolder && this.collapsed.has(node.path), this.plugin.isManuscriptCut(node.path),
			values && this.columns.map(column => column === 'status' ? null : column === 'words' ? values.words ?? null : sceneOverviewColumnValues(values, column)),
			node.isFolder && this.columns.includes('plotPoints') ? this.source.plotPoints(node.path) : null,
			values && this.tab === 'planning' ? this.columns.filter(isSceneOverviewTextColumn).map(column => [values[column], sessionDrafts.get(this.textDraft(node.path, column))?.revision]) : null,
			this.columns.includes('status') ? status : null, words, words && this.plugin.settings.folderWordGoals[node.path]]);
	}

	private renderRow(element: HTMLTableRowElement, node: SceneOverviewNode): void {
		element.empty();
		element.className = `saga-so-row ${node.isFolder ? 'is-folder' : 'is-scene'}`;
		element.dataset.path = node.path;
		element.setAttribute('aria-level', String(node.depth + 1));
		const check = element.createEl('td', { cls: 'saga-so-check' });
		check.createEl('input', { type: 'checkbox', attr: { 'aria-label': `Select ${node.title}` } });
		const title = element.createEl('td', { cls: 'saga-so-title' });
		const inner = title.createDiv({ cls: 'saga-so-title-inner' });
		inner.setCssProps({ '--saga-so-depth': String(node.depth) });
		if (node.isFolder) {
			const collapsed = this.collapsed.has(node.path);
			const toggle = inner.createEl('button', { cls: 'clickable-icon saga-so-toggle', attr: { type: 'button',
				'aria-label': `${collapsed ? 'Expand' : 'Collapse'} ${node.title}`, 'aria-expanded': String(!collapsed) } });
			setIcon(toggle, collapsed ? 'chevron-right' : 'chevron-down');
		} else inner.createSpan({ cls: 'saga-so-toggle-spacer' });
		setIcon(inner.createSpan({ cls: `saga-so-node-icon ${node.isFolder ? 'is-folder' : 'is-scene'}`, attr: { 'aria-hidden': 'true' } }), node.isFolder ? 'folder' : 'file-text');
		inner.createSpan({ cls: 'saga-so-node-title', text: node.title, attr: { title: node.path } });
		if (this.plugin.isManuscriptCut(node.path)) {
			element.addClass('is-cut');
			setIcon(inner.createSpan({ cls: 'saga-so-cut', attr: { role: 'img', 'aria-label': 'Cut from the manuscript', title: 'Cut from the manuscript' } }), 'scissors');
		}
		if (this.tab === 'revision') { this.revisionCells(element, inner, node); return; }
		const values = node.isFolder ? null : this.source.values(node.path);
		const folderWords = node.isFolder && (this.columns.includes('words') || this.columns.includes('goal')) ? this.folderWords(node.path) : null;
		for (const column of this.columns) {
			const cell = element.createEl('td', { cls: `saga-so-col saga-so-col-${column}` });
			if (column === 'status') statusCell(cell, node.isFolder ? this.source.statusValues(node.path) : values!.status);
			else if (column === 'words') wordsCell(cell, values ? values.words ?? null : folderWords!.words, node.isFolder);
			else if (column === 'goal') goalCell(cell, node.title, values ? values.goal : this.plugin.settings.folderWordGoals[node.path], values?.words ?? null, folderWords);
			// A folder row shows its Chapter's own assignments; a scene row its context, inherited beats included.
			else if (column === 'plotPoints') chipCell(cell, values ? sceneOverviewColumnValues(values, column) : this.source.plotPoints(node.path), true, true);
			else if (!values) cell.createSpan({ cls: 'saga-so-empty', text: '—' });
			else if (isSceneOverviewTextColumn(column)) this.textCell(cell, node, column, values[column] ?? '');
			else if (column === 'tension') this.tensionCell(cell, node, values.tension ?? null);
			else if (column === 'threads' || column === 'promises') storylineCell(cell, sceneOverviewColumnValues(values, column), column === 'threads');
			else chipCell(cell, sceneOverviewColumnValues(values, column), column === 'plotlines');
		}
	}

	// -------------------------------------------------------------------------------------------------------------
	// Planning

	/** The scene field's draft identity, shared with Plot. */
	private textDraft(path: string, column: SceneOverviewTextColumn) {
		return { projectId: this.source.projectId ?? '', kind: 'scene' as const, id: path, field: SCENE_OVERVIEW_TEXT_FIELDS[column] };
	}

	/** One planning text, edited in place and saved as Plot saves it. */
	private textCell(cell: HTMLElement, node: SceneOverviewNode, column: SceneOverviewTextColumn, value: string): void {
		const file = this.app.vault.getAbstractFileByPath(node.path);
		if (!(file instanceof TFile)) { cell.createSpan({ cls: 'saga-so-empty', text: '—' }); return; }
		const host = cell.createDiv({ cls: 'saga-co-text', attr: { 'data-field': column } });
		new InlineText(host, { value, label: `${sceneOverviewColumn(column).label} of ${node.title}`, drafts: sessionDrafts, target: this.textDraft(node.path, column), file,
			save: (next, expected) => this.source.saveText(file, column, next, expected),
			opened: editor => this.editors.open(editor, node.path),
			closed: (editor, refocus) => {
				this.editors.close(editor);
				if (refocus) host.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
				// The note's own metadata event brings the saved value; this catches what the row held back meanwhile.
				this.schedule();
			} });
	}

	/** Tension as its number over a bar on the 1–10 scale; a click offers the scale. */
	private tensionCell(cell: HTMLElement, node: SceneOverviewNode, value: number | null): void {
		const button = cell.createEl('button', { cls: 'saga-co-cell-button saga-so-tension', attr: { type: 'button', 'data-field': 'tension', 'aria-haspopup': 'menu',
			'aria-label': `Tension of ${node.title}: ${value ?? 'not set'}` } });
		button.createSpan({ cls: value === null ? 'saga-so-empty' : 'saga-so-number', text: value === null ? '—' : String(value) });
		if (value !== null) button.createDiv({ cls: 'saga-so-progress', attr: { 'aria-hidden': 'true' } }).createDiv({ cls: 'saga-so-progress-fill' }).setCssProps({ width: `${value / SCENE_TENSION_MAX * 100}%` });
		button.addEventListener('click', () => {
			const menu = new Menu(), rect = button.getBoundingClientRect();
			const choose = (tension: number | null) => { if (tension !== value) void this.setTension(node.path, tension); };
			menu.addItem(item => item.setTitle('Not set').setChecked(value === null).onClick(() => choose(null)));
			for (let tension = 1; tension <= SCENE_TENSION_MAX; tension++) menu.addItem(item => item.setTitle(String(tension)).setChecked(tension === value).onClick(() => choose(tension)));
			menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
		});
	}
	private async setTension(path: string, tension: number | null): Promise<void> {
		const result = await this.source.apply({ kind: 'tension', tension }, [path]);
		for (const failure of result.failed) new Notice(`${failure.title}: ${failure.reason}`);
		this.edited(result);
	}
	private openTension(scenes: readonly string[]): void {
		if (scenes.length) new SceneOverviewGoalModal(this.app, this.source, scenes, result => this.edited(result), undefined, SCENE_TENSION_EDIT).open();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Selection

	private shownScenes(): string[] {
		return this.tree.filter(row => !row.isFolder && (!this.shown || this.shown.has(row.path))).map(row => row.path);
	}

	/**
	 * Whether the shown rows rest on read values. Until the Narrative tab's Canvas values, or (with an Incomplete
	 * filter) the Revision tab's fingerprints, are first read, a scene can be hidden only because they are missing.
	 * Later re-reads replace values in place, so the rows stay settled through them.
	 */
	private shownSettled(): boolean {
		if (this.tab === 'narrative') return this.source.narrativeLoaded;
		if (this.tab === 'revision') return !this.incomplete.size || this.source.fingerprintsLoaded;
		return true;
	}

	private setSelection(selection: SceneOverviewSelection): void {
		this.selection = selection;
		this.updateSelectionUi(this.tree.filter(row => !row.isFolder).length);
	}

	/** Selection changes only touch row classes and checkboxes, never row content. */
	private updateSelectionUi(sceneTotal: number): void {
		const selected = this.selection.selected;
		const count = this.selectedScenes().length;
		for (const node of this.visible) {
			const row = this.rows.get(node.path);
			if (!row) continue;
			const state = sceneOverviewCheckState(this.tree, node, this.shown, selected);
			row.element.toggleClass('is-selected', state === 'all');
			row.element.toggleClass('is-partly-selected', state === 'some');
			row.element.setAttribute('aria-selected', String(state === 'all'));
			const box = row.element.querySelector<HTMLInputElement>('td.saga-so-check input');
			if (box) {
				box.checked = state === 'all';
				box.indeterminate = state === 'some';
				box.disabled = node.isFolder && !sceneOverviewRowScenes(this.tree, node, this.shown).length;
			}
		}
		if (this.headCheck) {
			const scenes = this.shownScenes();
			this.headCheck.checked = scenes.length > 0 && count === scenes.length;
			this.headCheck.indeterminate = count > 0 && count < scenes.length;
		}
		// Count, Clear and every bulk action use the same checked rows the search/filters show (D-06).
		this.selectionLabel.setText(count ? `${sceneCount(count)} selected` : sceneTotal ? `${sceneCount(sceneTotal)}` : '');
		this.clearSelectionButton.toggle(count > 0);
		for (const button of this.editButtons) {
			button.disabled = count === 0;
			button.setAttribute('title', count ? `Edit ${button.textContent ?? ''} of ${sceneCount(count)}` : 'Select scenes to edit');
		}
		this.goalButton.disabled = count === 0;
		this.goalButton.setAttribute('title', count ? `Set the word goal of ${sceneCount(count)}` : 'Select scenes to set a word goal');
		this.tensionButton.disabled = count === 0;
		this.tensionButton.setAttribute('title', count ? `Set the tension of ${sceneCount(count)}` : 'Select scenes to set their tension');
		const passes = this.revision?.passes.passes.length ?? 0;
		this.markButton.disabled = !passes || !sceneTotal;
		this.markButton.setAttribute('title', !passes ? 'Add revision passes first' : count
			? `Mark passes for ${sceneCount(count)} selected, the filtered scenes or the whole manuscript` : 'Mark passes for the filtered scenes or the whole manuscript');
	}

	private rowClick(event: MouseEvent): void {
		const target = event.target;
		if (!isDomInstance(target, HTMLElement)) return;
		const row = target.closest<HTMLTableRowElement>('tr.saga-so-row');
		const path = row?.dataset.path;
		if (!row || !path) return;
		const beat = target.closest<HTMLElement>('[data-beat-node]')?.dataset.beatNode;
		if (beat) { this.plugin.planning.openBeatSheet(beat); return; }
		// A planning cell's own control edits its value and leaves the selection alone.
		if (target.closest('.saga-co-text, .saga-so-tension')) return;
		if (target.closest('.saga-so-toggle')) {
			if (this.collapsed.has(path)) this.collapsed.delete(path);
			else this.collapsed.add(path);
			this.render();
			return;
		}
		// A scene's pass cell toggles that one pass; a folder's opens the bulk dialog for it. Neither changes the selection.
		const pass = target.closest<HTMLElement>('.saga-so-revision-cell')?.dataset.pass;
		if (pass) {
			if (row.hasClass('is-folder')) this.openRevisionBulk(path, pass);
			else void this.toggleRevision(path, pass);
			return;
		}
		// A scene's goal button edits that one scene's goal and leaves the selection alone.
		if (target.closest('.saga-so-goal-button')) {
			if (row.hasClass('is-folder')) this.openScopeGoal(path);
			else this.openGoal([path]);
			return;
		}
		const checkbox = isDomInstance(target, HTMLInputElement) && target.type === 'checkbox';
		const mode = selectionModeForClick(event, Platform.isMacOS);
		// The checkbox toggles (Shift adds a range); a row click follows the standard click/Ctrl/Shift rules.
		const effective = checkbox ? (event.shiftKey ? 'toggle-range' : 'toggle') : mode;
		this.setSelection(sceneOverviewSelect(this.tree, this.visible, this.shown, this.selection, path, effective));
		if (!checkbox) this.scroller.focus({ preventScroll: true });
	}

	private rowDoubleClick(event: MouseEvent): void {
		const target = event.target;
		if (!isDomInstance(target, HTMLElement) || target.closest('.saga-so-check, .saga-so-toggle, .saga-so-goal-button, .saga-so-beat, .saga-so-revision-cell, .saga-co-text, .saga-so-tension')) return;
		const row = target.closest<HTMLTableRowElement>('tr.saga-so-row.is-scene');
		const path = row?.dataset.path;
		if (!path) return;
		void this.plugin.planning.openScene(path).catch(error => new Notice(error instanceof Error ? error.message : String(error)));
	}

	private keydown(event: KeyboardEvent): void {
		if (event.target !== this.scroller) return;
		const mod = Platform.isMacOS ? event.metaKey : event.ctrlKey;
		if (mod && event.key.toLowerCase() === 'a') { event.preventDefault(); this.setSelection({ selected: new Set(this.shownScenes()), anchor: null }); }
		else if (event.key === 'Escape' && this.selection.selected.size) { event.preventDefault(); this.setSelection({ selected: new Set(), anchor: null }); }
	}

	// -------------------------------------------------------------------------------------------------------------
	// Editing

	/** Selected scenes the search/filters show, in manuscript order: the only scenes a selection-based action changes. */
	private selectedScenes(): string[] {
		return this.tree.filter(row => !row.isFolder && this.selection.selected.has(row.path) && (!this.shown || this.shown.has(row.path))).map(row => row.path);
	}

	/** Written scenes refresh through their own metadata/status events; their cached values are dropped at once too. */
	private edited(result: SceneOverviewResult): void {
		for (const path of result.changed) this.source.invalidate(path);
		this.schedule();
	}

	private openEdit(kind: SceneOverviewDialogKind): void {
		const scenes = this.selectedScenes();
		if (!scenes.length) return;
		new SceneOverviewEditModal(this.app, this.source, kind, scenes, result => this.edited(result)).open();
	}

	public editProjectGoal(projectId: string): void {
		if (projectId !== this.source.projectId) return;
		this.setTab('narrative');
		this.openScopeGoal(null);
	}

	private openScopeGoal(path: string | null): void {
		const project = this.plugin.getActiveProject(), root = this.source.root;
		if (!project || !root) return;
		const folder = path === null ? null : this.app.vault.getFolderByPath(path);
		if (path !== null && !(folder instanceof TFolder)) return;
		const current = (path === null ? project.manuscriptWordGoal : this.plugin.settings.folderWordGoals[path]) ?? null;
		new SceneOverviewGoalModal(this.app, this.source, [], result => this.edited(result), {
			label: path ? 'Folder' : 'Project', name: path ?? project.name, current,
			save: goal => this.plugin.setManuscriptGoal(project.id, root, folder, path, current, goal),
		}).open();
	}

	private openGoal(scenes: readonly string[]): void {
		if (!scenes.length) return;
		new SceneOverviewGoalModal(this.app, this.source, scenes, result => this.edited(result)).open();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Revision

	/** Resolves the active book's passes, completion record and verified scene ownership for this render. */
	private prepareRevision(): void {
		const projectId = this.source.projectId;
		if (!projectId) { this.revision = null; return; }
		const passes = this.plugin.revision.passes();
		const hidden = new Set(this.revisionHidden);
		this.revision = { passes, book: this.plugin.revision.book(projectId),
			resolved: this.source.revisionScenes(this.tree.filter(row => !row.isFolder).map(row => row.path)),
			visible: passes.passes.filter(pass => !hidden.has(pass.id)) };
		// An Incomplete choice for a pass that no longer applies is dropped.
		for (const id of [...this.incomplete]) if (id !== '*' && !passes.passes.some(pass => pass.id === id)) this.incomplete.delete(id);
		this.updateNote();
	}

	/**
	 * A scene/pass state over the verified record. Until its fingerprint has loaded, a monitored completion is compared
	 * with itself (shown as complete) and the summary says the check is still running.
	 */
	private revisionStateOf(path: string, pass: EffectivePass): RevisionState {
		const completion = this.revision?.resolved.get(path)?.record?.passes[pass.id];
		const current = this.source.fingerprint(path);
		return revisionState(completion, pass.monitored, current === undefined ? completion?.fingerprint : current);
	}

	/** The lens condition filter and, on the Revision tab, the Incomplete filter, combined by AND. */
	private allowedScenes(): Set<string> | null {
		const lens = this.lensMatched();
		const incomplete = this.incompleteMatched();
		if (!lens || !incomplete) return lens ?? incomplete;
		return new Set([...lens].filter(path => incomplete.has(path)));
	}

	private incompleteMatched(): Set<string> | null {
		if (this.tab !== 'revision' || !this.incomplete.size || !this.revision) return null;
		const passes = this.revision.passes.passes;
		const every = passes.filter(pass => this.incomplete.has(pass.id));
		const any = this.incomplete.has('*');
		if (!every.length && !any) return null;
		return new Set(this.tree.filter(row => !row.isFolder && (!any || passes.some(pass => this.revisionStateOf(row.path, pass) !== 'complete'))
			&& every.every(pass => this.revisionStateOf(row.path, pass) !== 'complete')).map(row => row.path));
	}

	/** The scenes the summary and header counts describe: those the search/filters show, else the whole manuscript. */
	private revisionScopeScenes(): string[] {
		return this.tree.filter(row => !row.isFolder && (!this.shown || this.shown.has(row.path))).map(row => row.path);
	}

	/** A folder cell's roll-up: its descendant scenes the search/filters show (collapsed ones included). */
	private folderCounts(path: string, pass: EffectivePass): RevisionCounts {
		const counts = emptyCounts();
		for (const scene of this.descendants.get(path) ?? []) if (!this.shown || this.shown.has(scene)) addState(counts, this.revisionStateOf(scene, pass));
		return counts;
	}

	private updateRevisionSummary(): void {
		const revision = this.revision;
		if (!revision) { this.revisionProgressText.setText(''); return; }
		const passes = revision.passes.passes;
		if (!passes.length) { this.revisionProgressText.setText('No revision passes'); return; }
		const scenes = this.revisionScopeScenes(), total = this.tree.filter(row => !row.isFolder).length;
		const progress = revisionProgress(scenes, passes, (path, passId) => this.revisionStateOf(path, passes.find(pass => pass.id === passId)!),
			path => revision.resolved.get(path)?.issue ?? null);
		const { totals } = progress;
		const percent = revisionPercent(totals);
		const detail = [this.shown ? `Filtered: ${scenes.length} of ${sceneCount(total)}` : 'Whole manuscript',
			percent === null ? 'No scenes' : `${percent}% complete`, `${totals.complete.toLocaleString()} of ${totals.pairs.toLocaleString()} scene passes`,
			`${progress.completeScenes} of ${sceneCount(progress.scenes)} fully reviewed`];
		if (totals.modified) detail.push(`${totals.modified} modified since review`);
		if (totals.unavailable) detail.push(`${totals.unavailable} comparison unavailable`);
		if (progress.unresolved) detail.push(`${sceneCount(progress.unresolved)} with an unresolved scene ID`);
		if (this.fingerprintsLoading || this.fingerprintsStale) detail.push('checking for changes…');
		this.revisionProgressText.setText(detail.join(' · '));
		this.revisionSummary.setAttribute('title', 'Complete counts only passes whose completion is current. Modified since review and comparison unavailable are counted separately and never as complete.');
	}

	/** Header counts per pass for the summary's scope; updated in place without rebuilding the table. */
	private updateRevisionHead(): void {
		const scenes = this.revisionScopeScenes();
		for (const th of Array.from(this.head.querySelectorAll<HTMLElement>('th.saga-so-col-pass'))) {
			const pass = this.revision?.visible.find(entry => entry.id === th.dataset.pass);
			if (!pass) continue;
			const counts = emptyCounts();
			for (const path of scenes) addState(counts, this.revisionStateOf(path, pass));
			th.querySelector('.saga-so-pass-count')?.setText(`${counts.complete}/${counts.pairs}${counts.modified ? ` · ${counts.modified} modified` : ''}`);
			th.setAttribute('title', [`${pass.name}${pass.owner === 'series' ? ' (Series pass)' : ''}`,
				pass.monitored ? 'Modified since review is on: completed scenes whose visible prose changed are shown separately.' : 'Modified since review is off.',
				`${counts.complete} complete · ${counts.modified} modified since review · ${counts.unavailable} comparison unavailable · ${counts.none} not reviewed`].join('\n'));
		}
	}

	/** One cell per visible pass: a scene's state button, or a folder's descendant roll-up that opens the bulk dialog. */
	private revisionCells(element: HTMLTableRowElement, inner: HTMLElement, node: SceneOverviewNode): void {
		const scene = node.isFolder ? null : this.revision?.resolved.get(node.path) ?? null;
		const issue = scene ? revisionIssueText(scene) : null;
		if (issue) {
			const icon = inner.createSpan({ cls: 'saga-so-identity', attr: { role: 'img', 'aria-label': issue, title: issue } });
			setIcon(icon, 'alert-triangle');
		}
		const refusal = scene ? revisionMarkRefusal(scene) : null;
		for (const pass of this.revision?.visible ?? []) {
			const cell = element.createEl('td', { cls: 'saga-so-col saga-so-col-pass' });
			if (node.isFolder) {
				const counts = this.folderCounts(node.path, pass);
				const rollup = revisionRollup(counts);
				if (rollup === 'empty') { cell.createSpan({ cls: 'saga-so-empty', text: '—' }); continue; }
				const label = `${node.title} — ${pass.name}: ${counts.complete} of ${sceneCount(counts.pairs)} complete${counts.modified ? `, ${counts.modified} modified since review` : ''}`
					+ `${counts.unavailable ? `, ${counts.unavailable} comparison unavailable` : ''}. Mark or reset this folder's scenes.`;
				const button = cell.createEl('button', { cls: `saga-so-revision-cell is-folder is-${rollup}`, attr: { type: 'button', 'aria-label': label, title: label } });
				button.dataset.pass = pass.id;
				setIcon(button.createSpan({ cls: 'saga-so-revision-icon', attr: { 'aria-hidden': 'true' } }), ROLLUP_ICONS[rollup]);
				button.createSpan({ cls: 'saga-so-number', text: `${counts.complete}/${counts.pairs}` });
				if (counts.modified) {
					const modified = button.createSpan({ cls: 'saga-so-revision-modified', attr: { 'aria-hidden': 'true' } });
					setIcon(modified, REVISION_ICONS.modified);
					modified.createSpan({ text: String(counts.modified) });
				}
				continue;
			}
			const state = this.revisionStateOf(node.path, pass);
			const completion = scene?.record?.passes[pass.id];
			const when = completion ? ` ${reviewedOn(completion.completedAt)}` : '';
			const action = state === 'complete' ? 'Click to mark not reviewed.' : refusal ? refusal : state === 'none' ? 'Click to mark complete.' : 'Click to mark complete with the current text.';
			const explanation = state === 'modified' ? ` The visible prose changed after it was marked complete${when}.`
				: state === 'unavailable' ? ` Marked complete${when}, but the reviewed or current text can't be compared, so it is not counted as complete.`
				: state === 'complete' ? `${when}.` : '.';
			const label = `${pass.name}: ${REVISION_LABELS[state]}${explanation} ${action}`;
			const button = cell.createEl('button', { cls: `saga-so-revision-cell is-${state}`, attr: { type: 'button', 'aria-label': label, title: label } });
			button.dataset.pass = pass.id;
			button.disabled = this.revisionBusy.has(node.path) || (state !== 'complete' && !!refusal);
			setIcon(button.createSpan({ cls: 'saga-so-revision-icon', attr: { 'aria-hidden': 'true' } }), REVISION_ICONS[state]);
		}
	}

	/** One scene and pass: complete → not reviewed; not reviewed, modified or unavailable → complete with the current text. */
	private async toggleRevision(path: string, passId: string): Promise<void> {
		const pass = this.revision?.passes.passes.find(entry => entry.id === passId);
		if (!pass || this.revisionBusy.has(path)) return;
		const state = this.revisionStateOf(path, pass);
		this.revisionBusy.add(path);
		this.render();
		try {
			const result = state === 'complete' ? await this.source.resetRevisionMarks([{ path, passIds: [passId] }])
				: await this.source.markRevision([{ path, passIds: [passId] }]);
			const failure = result.failed[0];
			if (failure) new Notice(`${failure.title}: ${failure.reason}`);
		} catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
		finally {
			this.revisionBusy.delete(path);
			this.fingerprintsStale = true;
			this.schedule();
			this.scheduleRevision();
		}
	}

	private revisionContext(): RevisionDialogContext | null {
		const revision = this.revision;
		if (!revision?.passes.passes.length) return null;
		const passes = revision.passes.passes;
		return { passes, sceneOf: path => revision.resolved.get(path),
			stateOf: (path, passId) => { const pass = passes.find(entry => entry.id === passId); return pass ? this.revisionStateOf(path, pass) : 'none'; } };
	}

	/**
	 * The bulk dialog. A folder cell acts on that folder's scenes the filter shows (collapsed ones included), named as
	 * "Chapter 4: all 9 scenes" or "Chapter 4: 6 of 9 scenes shown by the filter". The toolbar offers the selection (only
	 * ever shown scenes), the scenes the search/filters show, and the whole manuscript.
	 */
	private openRevisionBulk(folder: string | null, passId: string | null): void {
		const context = this.revisionContext();
		if (!context) return;
		const all = this.tree.filter(row => !row.isFolder).map(row => row.path);
		const scopes: RevisionBulkScope[] = [];
		if (folder) {
			const node = this.tree.find(row => row.path === folder);
			const scenes = this.descendants.get(folder) ?? [];
			const shown = this.shown ? scenes.filter(path => this.shown!.has(path)) : scenes;
			const title = node?.title ?? folder;
			scopes.push({ key: 'folder', label: title, scenes: shown,
				detail: this.shown ? `${title}: ${shown.length} of ${sceneCount(scenes.length)} shown by the search and filters` : `${title}: all ${sceneCount(scenes.length)}` });
		} else {
			const selected = this.selectedScenes();
			if (selected.length) scopes.push({ key: 'selected', label: `Selected · ${selected.length}`, scenes: selected, detail: `${sceneCount(selected.length)} selected` });
			if (this.shown) {
				const shown = this.shownScenes();
				scopes.push({ key: 'shown', label: `Shown · ${shown.length}`, scenes: shown, detail: `${sceneCount(shown.length)} shown by the search and filters` });
			}
			scopes.push({ key: 'all', label: `Whole manuscript · ${all.length}`, scenes: all,
				detail: `Whole manuscript: all ${sceneCount(all.length)}${this.shown ? ` (${all.length - this.shownScenes().length} outside the filter)` : ''}` });
		}
		new SceneOverviewRevisionModal(this.app, this.source, context, scopes, scopes[0]!.key, passId, result => this.revisionEdited(result)).open();
	}

	private revisionEdited(result: SceneOverviewResult): void {
		for (const path of result.changed) this.source.invalidate(path);
		this.fingerprintsStale = true;
		this.schedule();
		this.scheduleRevision();
	}

	private openPasses(): void {
		const project = this.plugin.getActiveProject();
		if (!project) return;
		const scope = this.plugin.revision.scope();
		const series = scope?.seriesId ? this.plugin.settings.series.find(record => record.id === scope.seriesId)?.name ?? null : null;
		new RevisionPassesModal(this.app, this.plugin.revision, { project: project.name, series }).open();
	}

	private async addSuggestedPasses(): Promise<void> {
		const passes = missingSuggestedPasses(this.plugin.revision.passes().passes.map(pass => pass.name));
		if (!passes.length) return;
		try { await this.plugin.revision.changePasses({ kind: 'add', owner: 'project', passes }); }
		catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
	}

	private toggleIncompletePanel(): void {
		if (this.incompletePanel) { this.closeIncompletePanel?.(); return; }
		this.closeMissingPanel?.();
		this.closeLens(false);
		const host = this.incompleteHost;
		const panel = this.incompletePanel = host.createDiv({ cls: 'saga-so-filter-panel', attr: { role: 'dialog', 'aria-label': 'Incomplete passes', tabindex: '-1' } });
		this.incompleteButton.setAttribute('aria-expanded', 'true');
		const doc = panel.ownerDocument;
		const outside = (event: MouseEvent) => { if (isDomInstance(event.target, Node) && !host.contains(event.target)) this.closeIncompletePanel?.(); };
		const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); this.closeIncompletePanel?.(); this.incompleteButton.focus(); } };
		doc.addEventListener('mousedown', outside, true);
		panel.addEventListener('keydown', escape);
		this.closeIncompletePanel = () => {
			doc.removeEventListener('mousedown', outside, true);
			panel.remove();
			this.incompletePanel = null;
			this.closeIncompletePanel = null;
			this.incompleteButton.setAttribute('aria-expanded', 'false');
		};
		this.renderIncompletePanel(panel);
		panel.focus();
	}

	/** "Any pass", then one checkbox per pass; a checked pass shows only scenes where it is not currently complete (AND). */
	private renderIncompletePanel(panel: HTMLElement): void {
		panel.empty();
		panel.createDiv({ cls: 'saga-so-filter-title', text: 'Show only scenes not complete in' });
		const list = panel.createDiv({ cls: 'saga-so-missing-list' });
		const passes = this.revision?.passes.passes ?? [];
		if (!passes.length) list.createDiv({ cls: 'saga-so-muted', text: 'No revision passes yet.' });
		for (const entry of passes.length ? [{ id: '*', name: 'Any pass' }, ...passes] : []) {
			const item = list.createEl('label', { cls: 'saga-so-missing-item' });
			const box = item.createEl('input', { type: 'checkbox' });
			box.checked = this.incomplete.has(entry.id);
			setIcon(item.createSpan({ cls: 'saga-so-missing-icon', attr: { 'aria-hidden': 'true' } }), entry.id === '*' ? 'list-todo' : 'list-checks');
			item.createSpan({ text: entry.name });
			box.addEventListener('change', () => {
				if (box.checked) this.incomplete.add(entry.id); else this.incomplete.delete(entry.id);
				clear.disabled = !this.incomplete.size;
				this.render();
			});
		}
		panel.createDiv({ cls: 'saga-so-muted saga-so-filter-help', text: 'Not reviewed, modified since review and comparison unavailable count as not complete.' });
		const footer = panel.createDiv({ cls: 'saga-so-filter-footer' });
		const clear = footer.createEl('button', { text: 'Clear', attr: { type: 'button' } });
		clear.disabled = !this.incomplete.size;
		clear.addEventListener('click', () => { this.incomplete.clear(); this.renderIncompletePanel(panel); this.render(); });
	}

	// -------------------------------------------------------------------------------------------------------------
	// Filters

	/** The condition filter's matching scenes, re-evaluated with the lens's fact gathering only after data changed. */
	private lensMatched(): Set<string> | null {
		if (!this.lensQuery) return null;
		if (this.lensStale || !this.lensMatches) {
			this.lensMatches = new Set(this.plugin.narrativeLens.session().matches(this.lensQuery, this.lensPlanning));
			this.lensStale = false;
		}
		return this.lensMatches;
	}

	/** Thread and Promise/Payoff conditions read the Canvas through the lens controller, again after it changes. */
	private reloadLensPlanning(): void {
		const query = this.lensQuery;
		if (!query || !narrativeLensNeedsPlanning(query)) return;
		void this.plugin.narrativeLens.loadPlanning().then(planning => {
			if (this.lensQuery !== query) return;
			this.lensPlanning = planning?.facts ?? null;
			this.lensStale = true;
			this.schedule();
		});
	}

	private async applyLens(query: NarrativeLensQuery | null): Promise<void> {
		const generation = ++this.lensApplyGeneration;
		const projectId = this.source.projectId;
		const planning = query && narrativeLensNeedsPlanning(query) ? await this.plugin.narrativeLens.loadPlanning() : null;
		if (generation !== this.lensApplyGeneration || projectId !== this.source.projectId) return;
		this.lensQuery = query && query.conditions.length ? { match: query.match, conditions: query.conditions.map(condition => ({ ...condition })) } : null;
		this.lensPlanning = planning?.facts ?? null;
		this.lensMatches = null;
		this.lensStale = true;
		this.render();
	}

	/** The narrative lens dialog, mounted with this view as its target: same conditions, pickers and live count. */
	private toggleLens(): void {
		if (this.lensDialog) { this.closeLens(true); return; }
		if (!this.shell) return;
		this.closeMissingPanel?.();
		this.closeIncompletePanel?.();
		// The dialog reads the applied query live (its Clear button), so `query` is a getter over the view's state.
		const applied = () => this.lensQuery;
		const target: NarrativeLensTarget = {
			get query() { return applied(); },
			title: 'Filter scenes',
			description: 'Show only matching scenes in the Scene overview. The Binder is not filtered.',
			applyLabel: 'Apply filter',
			apply: query => this.applyLens(query),
			clear: () => { void this.applyLens(null); },
		};
		this.lensDialog = mount(NarrativeLensDialog, { target: this.shell, props: {
			controller: this.plugin.narrativeLens, anchor: this.filterButton, onclose: (focus: boolean) => this.closeLens(focus), target,
		} });
		this.filterButton.setAttribute('aria-expanded', 'true');
	}

	private closeLens(focus: boolean): void {
		const dialog = this.lensDialog;
		if (!dialog) return;
		this.lensDialog = null;
		void unmount(dialog);
		this.filterButton.setAttribute('aria-expanded', 'false');
		if (focus) this.filterButton.focus();
	}

	/** One checkbox per column of both tabs; a checked column shows only scenes with no value there (all checked: AND). */
	private toggleMissingPanel(host: HTMLElement): void {
		if (this.closeMissingPanel) { this.closeMissingPanel(); return; }
		this.closeLens(false);
		this.closeIncompletePanel?.();
		this.closeMissingPanel = openMissingPanel(host, this.missingButton, {
			title: 'Show only scenes missing',
			items: MISSING_COLUMNS.map(column => ({ key: column.key, icon: column.icon, label: column.key === 'status' ? 'Binder status' : column.key === 'pov' ? 'POV character' : column.label })),
			checked: key => this.filters.some(filter => filter.column === key && filter.mode === 'missing'),
			toggle: (key, missing) => {
				this.filters = this.filters.filter(filter => filter.column !== key);
				if (missing) this.filters.push({ column: key as SceneOverviewColumn, mode: 'missing', value: '' });
				this.render();
			},
			clear: () => { this.filters = []; this.render(); },
			active: () => this.filters.length > 0,
			closed: () => { this.closeMissingPanel = null; },
		});
	}
}

/** Shows the Scene overview, reusing an open one. */
export async function openSceneOverview(workspace: { getLeavesOfType(type: string): WorkspaceLeaf[]; getLeaf(kind: 'tab'): WorkspaceLeaf; revealLeaf(leaf: WorkspaceLeaf): Promise<void> }, editGoalFor?: string): Promise<void> {
	const existing = workspace.getLeavesOfType(VIEW_TYPE_SCENE_OVERVIEW)[0];
	const leaf = existing ?? workspace.getLeaf('tab');
	if (!existing) await leaf.setViewState({ type: VIEW_TYPE_SCENE_OVERVIEW, active: true });
	await workspace.revealLeaf(leaf);
	if (editGoalFor && leaf.view instanceof SceneOverviewView) leaf.view.editProjectGoal(editGoalFor);
}
