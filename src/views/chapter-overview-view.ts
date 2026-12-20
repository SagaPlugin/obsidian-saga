import { ItemView, Menu, Notice, setIcon, TFile, TFolder, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import { get } from 'svelte/store';
import type SagaPlugin from '../main';
import { openBinderStatusMenu } from '../binder/binder-status-menu';
import { CHAPTER_FILTER_KINDS, narrativeLensNeedsPlanning, type NarrativeLensChapterCondition, type NarrativeLensPlanningFacts, type NarrativeLensQuery } from '../binder/narrative-lens';
import type { NarrativeLensChoice, NarrativeLensTarget } from '../binder/narrative-lens-controller';
import NarrativeLensDialog from '../components/narrativelens.svelte';
import {
	CHAPTER_MISSING, CHAPTER_OVERVIEW_COLUMNS, CHAPTER_OVERVIEW_TABS, chapterFilterMatches, chapterGroups, chapterOverviewCollapsed, chapterOverviewLines, chapterOverviewRows, chapterOverviewShown, chapterOverviewVisible, chapterSceneValues, isChapterOverviewTab,
	isChapterRow, normalizeHiddenChapterColumns, takesIdeas, type ChapterGroup, type ChapterIdea, type ChapterMissingKey, type ChapterOverviewColumn, type ChapterOverviewLine, type ChapterOverviewRow, type ChapterOverviewTab,
} from '../chapter-overview/chapter-overview';
import { MANUSCRIPT_GOALS_CHANGED } from '../core/manuscript-goals';
import type { DraftTarget } from '../core/session-drafts';
import { folderCache, normalizedPath, sessionDrafts, targetFolderPath } from '../core/store';
import { activeScenePaths, folderMeasuresScene, MANUSCRIPT_EXCLUSION_CHANGED } from '../manuscript/manuscript-exclusion';
import {
	CHAPTER_ENDING_TYPES, CHAPTER_PLANNING_FIELDS, CHAPTER_TONE_PROMPT, CHAPTER_TONE_SUGGESTIONS, chapterEndingLabel, chapterToneChoices, normalizeChapterTone,
	type ChapterField, type ChapterTextField,
} from '../planning/chapters/chapter-fields';
import { readSagaCanvasMetadata, type PlanningCanvasSnapshot } from '../planning/canvas/planning-canvas-adapter';
import { plotPoint } from '../planning/planning-model';
import { plotPointColor } from '../planning/canvas/planning-colors';
import { sceneCardPath } from '../planning/storylines/planning-thread-projection';
import type { BeatCardRef, ChapterTarget } from '../planning/planning-service';
import { sceneCount, sceneOverviewTitle, sceneOverviewTree, sceneOverviewWordSummary, type SceneOverviewNode, type SceneOverviewValue, type SceneOverviewWordSummary } from '../scene-overview/scene-overview';
import { chipCell, goalCell, projectGoalDetail, statusCell, storylineCell, wordsCell } from '../scene-overview/scene-overview-cells';
import { marker, SceneOverviewGoalModal } from '../scene-overview/scene-overview-dialogs';
import { openMissingPanel } from '../scene-overview/missing-panel';
import { SceneOverviewSource } from '../scene-overview/scene-overview-source';
import { isDomInstance } from '../shared/dom-instance';
import { focusedField, focusField, InlineText, OpenEditors } from '../shared/inline-text';
import { bindSearchDropdown } from '../shared/search-dropdown';
import { containsPath } from '../snapshots/snapshot-paths';
import { timelineChapterFolders } from '../timeline/events/timeline-event';
import { addPlanningCanvasAction } from './planning-canvas-action';

export const VIEW_TYPE_CHAPTER_OVERVIEW = 'saga-chapter-overview';

const REFRESH_DELAY = 200;
/** Progress tab: word recounts after scene saves, coalesced like Scene overview's. */
const WORDS_DELAY = 600;
/** A Chapter gathers the values of several scenes, so its cells show more pills than a scene's before "+N". */
const CHAPTER_CHIP_LIMIT = 6;
const TEXT_FIELDS: readonly ChapterTextField[] = ['summary', ...CHAPTER_PLANNING_FIELDS.map(field => field.key)];

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);
const failed = (error: unknown): void => { new Notice(errorText(error)); };
/**
 * A folder's identity for this session. Obsidian keeps one folder object through renames and moves, so a row, an open
 * editor and a draft stay with their Chapter while the Binder moves it.
 */
const folderIds = new WeakMap<TFolder, string>();
let folderCount = 0;
function folderId(folder: TFolder): string {
	let id = folderIds.get(folder);
	if (!id) folderIds.set(folder, id = `folder:${++folderCount}`);
	return id;
}
const chapterCount = (count: number) => `${count} ${count === 1 ? 'chapter' : 'chapters'}`;

interface RenderedRow { element: HTMLTableRowElement; signature: string }
/** The Canvas the shown planning values were read from; null without a usable one. */
interface LoadedCanvas { projectId: string; canvasPath: string; snapshot: PlanningCanvasSnapshot; groups: readonly ChapterGroup[]; tones: readonly string[] }
/** One Chapter's Narrative values. Only `own` plot points are assignments of the Chapter; the rest come from its scenes. */
interface ChapterNarrative { own: readonly SceneOverviewValue[]; plotPoints: readonly SceneOverviewValue[]; plotlines: readonly SceneOverviewValue[];
	threads: readonly SceneOverviewValue[]; promises: readonly SceneOverviewValue[]; pov: readonly SceneOverviewValue[] }

/**
 * Chapter overview: an on-demand workspace table of the active project's Chapters in Binder order. **Planning** edits
 * each Chapter's own fields in place, with its Ideas as rows beneath it, all on its Planning Canvas group; **Narrative**
 * shows the storylines of its scenes and assigns plot points to the Chapter itself; **Progress** shows status, scenes, words and word goals, and edits status and goals. Nothing opens a side panel: every value is edited where it stands and kept
 * by its existing authority. Creating, moving and renaming Chapters belong to the Binder, which the table follows.
 * It holds view state only (tab and hidden columns in the leaf state; the rest in memory).
 */
export class ChapterOverviewView extends ItemView {
	private readonly source: SceneOverviewSource;
	private tab: ChapterOverviewTab = 'planning';
	private hidden: ChapterOverviewColumn[] = [];
	private search = '';
	/** Filters shared by every tab, in memory: the lens dialog's conditions over Chapters, and values Chapters lack. */
	private filter: NarrativeLensQuery | null = null;
	private filterPlanning: NarrativeLensPlanningFacts | null = null;
	private filterMatches: ReadonlySet<string> | null = null;
	private filterGeneration = 0;
	private filterDialog: Record<string, unknown> | null = null;
	private readonly missing = new Set<ChapterMissingKey>();
	private closeMissingPanel: (() => void) | null = null;
	/** Rows the author collapsed (true) or opened (false); the others follow `chapterOverviewCollapsed`. */
	private chosen = new Map<string, boolean>();
	private collapsed: ReadonlySet<string> = new Set();
	private root = '';
	private tree: SceneOverviewNode[] = [];
	private treeStale = true;
	private canvas: LoadedCanvas | null = null;
	private canvasRead = false;
	private canvasProblem = '';
	private loads = 0;
	private applied = 0;
	private chapters: readonly ChapterOverviewRow[] = [];
	/** Narrative values derived during one render, by row. */
	private readonly narratives = new Map<string, ChapterNarrative>();
	private readonly rows = new Map<string, RenderedRow>();
	private renderedColumns = '';
	private readonly editors = new OpenEditors();
	private timer: number | null = null;
	private loadTimer: number | null = null;
	private wordsTimer: number | null = null;
	private wordsStale = true;
	private dirty = false;
	private resize: ResizeObserver | null = null;
	// DOM
	private shell: HTMLElement | null = null;
	private subtitle!: HTMLElement;
	private projectSummary!: HTMLElement;
	private projectProgress!: HTMLElement;
	private table!: HTMLTableElement;
	private readonly tabButtons = new Map<ChapterOverviewTab, HTMLButtonElement>();
	private searchInput!: HTMLInputElement;
	private filterButton!: HTMLButtonElement;
	private missingButton!: HTMLButtonElement;
	private count!: HTMLElement;
	private note!: HTMLElement;
	private message!: HTMLElement;
	private scroller!: HTMLElement;
	private head!: HTMLTableSectionElement;
	private body!: HTMLTableSectionElement;

	constructor(leaf: WorkspaceLeaf, private readonly plugin: SagaPlugin) {
		super(leaf);
		this.source = new SceneOverviewSource(plugin);
	}

	getViewType(): string { return VIEW_TYPE_CHAPTER_OVERVIEW; }
	getDisplayText(): string { return 'Chapter overview'; }
	getIcon(): string { return 'layers'; }
	getState(): Record<string, unknown> { return { tab: this.tab, hidden: [...this.hidden] }; }
	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const record = state && typeof state === 'object' ? state as Record<string, unknown> : {};
		if (record.hidden !== undefined) this.hidden = normalizeHiddenChapterColumns(record.hidden);
		if (isChapterOverviewTab(record.tab)) this.tab = record.tab;
		if (this.shell) this.applyTab();
		await super.setState(state, result);
	}

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		this.contentEl.addClass('saga-scene-overview-container');
		addPlanningCanvasAction(this, this.plugin);
		// Scene overview's table, toolbar and tabs; `saga-chapter-overview` scopes what differs.
		const shell = this.shell = this.contentEl.createDiv({ cls: 'saga-scene-overview saga-chapter-overview' });
		this.header(shell);
		// Scene overview's project line, on the tab that shows words and goals.
		this.projectSummary = shell.createDiv({ cls: 'saga-so-project-goal' });
		this.toolButton(this.projectSummary, 'target', 'Project goal').addEventListener('click', () => this.openGoal(null));
		this.projectProgress = this.projectSummary.createSpan();
		this.toolbar(shell);
		this.note = shell.createDiv({ cls: 'saga-so-note' });
		this.message = shell.createDiv({ cls: 'saga-so-message' });
		this.scroller = shell.createDiv({ cls: 'saga-so-scroller', attr: { tabindex: '0', role: 'region', 'aria-label': 'Chapters' } });
		// Values fade out beside the Chapter names once the table is scrolled sideways, as on the Plotline timeline.
		this.scroller.addEventListener('scroll', () => this.scroller.toggleClass('is-scrolled', this.scroller.scrollLeft > 0), { passive: true });
		this.table = this.scroller.createEl('table', { cls: 'saga-so-table' });
		this.head = this.table.createTHead();
		this.body = this.table.createTBody();
		this.root = normalizedPath(get(targetFolderPath));
		this.subscribe();
		this.resize = new ResizeObserver(() => {
			if (!this.dirty || !this.shell?.isShown()) return;
			this.dirty = false;
			this.scheduleLoad(0);
			this.scheduleWords();
		});
		this.resize.observe(shell);
		this.applyTab();
		this.scheduleLoad(0);
	}

	async onClose(): Promise<void> {
		this.closeMissingPanel?.();
		this.closeFilter(false);
		this.filterGeneration++;
		// Text being typed is saved, as when its field loses focus; a refusal keeps it as a session draft.
		this.editors.commit();
		for (const timer of [this.timer, this.loadTimer, this.wordsTimer]) if (timer !== null) window.clearTimeout(timer);
		this.timer = this.loadTimer = this.wordsTimer = null;
		this.resize?.disconnect();
		this.resize = null;
		this.editors.clear();
		this.rows.clear();
		this.source.resetNarrative();
		this.shell = null;
		this.contentEl.empty();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Events

	private subscribe(): void {
		const { app } = this, { planning } = this.plugin;
		// The Binder's own cache: a Chapter created, moved, renamed or removed there shows here at once.
		this.register(folderCache.subscribe(() => { this.treeStale = this.wordsStale = true; this.schedule(); this.scheduleWords(); }));
		this.register(targetFolderPath.subscribe(value => {
			const root = normalizedPath(value);
			if (root === this.root) return;
			this.root = root;
			this.chosen.clear();
			this.closeMissingPanel?.();
			this.closeFilter(false);
			this.filterGeneration++;
			this.filter = this.filterPlanning = this.filterMatches = null;
			this.missing.clear();
			this.canvas = null;
			this.canvasRead = false;
			this.source.invalidate();
			this.source.resetNarrative();
			this.treeStale = this.wordsStale = true;
			this.schedule();
			this.scheduleLoad();
			this.scheduleWords();
		}));
		this.register(planning.subscribe(() => this.scheduleLoad()));
		this.register(this.plugin.subscribeProjectSettings(() => { this.source.invalidate(); this.scheduleLoad(); }));
		// A closed Canvas changes only through its file; body words follow scene saves.
		this.registerEvent(app.vault.on('modify', file => {
			if (!(file instanceof TFile)) return;
			if (file.path === planning.activeScope?.canvasPath) this.scheduleLoad();
			else if (file.extension === 'md' && containsPath(this.root, normalizedPath(file.path))) { this.wordsStale = true; this.scheduleWords(); }
		}));
		this.registerEvent(app.metadataCache.on('changed', file => {
			const path = normalizedPath(file.path);
			if (!containsPath(this.root, path)) return;
			// POV, plotlines and word goals are scene properties.
			this.source.invalidate(path);
			if (this.tab !== 'planning') this.schedule();
		}));
		this.registerEvent(app.vault.on('rename', (file, oldPath) => {
			const from = normalizedPath(oldPath), to = normalizedPath(file.path);
			this.chosen = new Map([...this.chosen].map(([path, collapsed]) => [containsPath(from, path) ? `${to}${path.slice(from.length)}` : path, collapsed] as const));
			this.source.invalidate();
			this.scheduleLoad();
		}));
		// Lore titles behind POV, and Plotline or Thread names and colours.
		this.register(this.plugin.loreIndex.subscribe(() => { this.source.invalidate(); if (this.tab === 'narrative') this.schedule(); }));
		// A draft refused or resolved in Plot (the same Chapter) shows here too.
		this.register(sessionDrafts.subscribe(() => this.schedule()));
		for (const name of [MANUSCRIPT_GOALS_CHANGED, 'scene-statuses-changed', MANUSCRIPT_EXCLUSION_CHANGED]) {
			const changed = () => this.schedule();
			window.addEventListener(name, changed);
			this.register(() => window.removeEventListener(name, changed));
		}
	}

	/** Coalesces bursts; a hidden view only marks itself dirty and catches up when shown. */
	private schedule(): void {
		// Every data change comes through here or a Canvas read; opening rows and typing a search keep the filter's result.
		this.filterMatches = null;
		if (!this.shell) return;
		if (!this.shell.isShown()) { this.dirty = true; return; }
		if (this.timer !== null) return;
		this.timer = window.setTimeout(() => { this.timer = null; this.render(); }, REFRESH_DELAY);
	}

	private scheduleLoad(delay = REFRESH_DELAY): void {
		if (!this.shell) return;
		if (!this.shell.isShown()) { this.dirty = true; return; }
		if (this.loadTimer !== null) window.clearTimeout(this.loadTimer);
		this.loadTimer = window.setTimeout(() => { this.loadTimer = null; void this.readCanvas(); }, delay);
	}

	/** Words are counted only while Progress is shown; pending staleness is caught up when it is shown again. */
	private scheduleWords(delay = WORDS_DELAY): void {
		if (!this.shell || this.tab !== 'progress' || !this.wordsStale) return;
		if (!this.shell.isShown()) { this.dirty = true; return; }
		if (this.wordsTimer !== null) window.clearTimeout(this.wordsTimer);
		this.wordsTimer = window.setTimeout(() => { this.wordsTimer = null; void this.countWords(); }, delay);
	}

	private async countWords(): Promise<void> {
		this.wordsStale = false;
		this.readTree();
		if (!await this.source.countWords(this.tree.filter(node => !node.isFolder).map(node => node.path))) this.wordsStale = true;
		this.schedule();
	}

	/** Reads the registered Canvas (the live view, else the closed file) and renders. An older read never replaces a newer one. */
	private async readCanvas(): Promise<void> {
		const id = ++this.loads, { planning } = this.plugin, scope = planning.activeScope;
		let canvas: LoadedCanvas | null = null, problem = '';
		if (scope) {
			try {
				const snapshot = await planning.snapshotForPlot();
				if (snapshot) canvas = { projectId: snapshot.projectId, canvasPath: snapshot.canvasPath, snapshot,
					groups: chapterGroups(snapshot, scope.manuscriptRoot), tones: chapterToneChoices(snapshot) };
				else problem = 'The Planning Canvas is unavailable.';
				// Scene overview's reading of threads, promises and beats, only while the tab that shows it is open.
				if (this.tab === 'narrative' || [...this.missing].some(key => key === 'plotPoints' || key === 'threads' || key === 'promises')) await this.source.loadNarrative();
				if (this.filter && narrativeLensNeedsPlanning(this.filter)) this.filterPlanning = (await this.plugin.narrativeLens.loadPlanning())?.facts ?? null;
			} catch (error) { problem = errorText(error); }
		}
		if (!this.shell || id < this.applied || planning.activeScope?.projectId !== scope?.projectId) return;
		this.applied = id;
		this.canvas = canvas;
		this.canvasProblem = problem;
		this.canvasRead = true;
		this.filterMatches = null;
		this.render();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Static structure

	private header(parent: HTMLElement): void {
		const header = parent.createDiv({ cls: 'saga-so-header' });
		setIcon(header.createDiv({ cls: 'saga-so-header-icon', attr: { 'aria-hidden': 'true' } }), 'layers');
		const heading = header.createDiv({ cls: 'saga-so-heading' });
		heading.createEl('h2', { text: 'Chapter overview' });
		this.subtitle = heading.createDiv({ cls: 'saga-so-subtitle' });
		const tabs = header.createDiv({ cls: 'saga-so-tabs', attr: { role: 'tablist', 'aria-label': 'Chapter overview tabs' } });
		for (const entry of CHAPTER_OVERVIEW_TABS) {
			const button = tabs.createEl('button', { cls: 'saga-so-tab', attr: { type: 'button', role: 'tab' } });
			setIcon(button.createSpan({ cls: 'saga-so-tab-icon', attr: { 'aria-hidden': 'true' } }), entry.icon);
			button.createSpan({ text: entry.label });
			button.addEventListener('click', () => {
				if (this.tab === entry.key) return;
				this.tab = entry.key;
				this.app.workspace.requestSaveLayout();
				this.applyTab();
			});
			this.tabButtons.set(entry.key, button);
		}
	}

	private toolbar(parent: HTMLElement): void {
		const bar = parent.createDiv({ cls: 'saga-so-toolbar' });
		const search = bar.createDiv({ cls: 'saga-so-search' });
		setIcon(search.createSpan({ cls: 'saga-so-search-icon', attr: { 'aria-hidden': 'true' } }), 'search');
		this.searchInput = search.createEl('input', { type: 'search', attr: { placeholder: 'Search chapters...', 'aria-label': 'Search chapters', spellcheck: 'false' } });
		this.searchInput.addEventListener('input', () => { this.search = this.searchInput.value; this.render(); });
		const chevron = (button: HTMLButtonElement) => { setIcon(button.createSpan({ cls: 'saga-so-tool-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-down'); return button; };
		this.filterButton = chevron(this.toolButton(bar, 'filter', 'Filter'));
		this.filterButton.setAttribute('aria-haspopup', 'dialog');
		// The dialog treats its toggle as its own control, so a click closes it rather than reopening it.
		this.filterButton.dataset.narrativeLensToggle = '';
		this.filterButton.addEventListener('click', () => this.toggleFilter());
		const missingHost = bar.createDiv({ cls: 'saga-so-filter-host' });
		this.missingButton = chevron(this.toolButton(missingHost, 'circle-dashed', 'Missing'));
		this.missingButton.setAttribute('aria-haspopup', 'dialog');
		this.missingButton.addEventListener('click', () => this.toggleMissing(missingHost));
		const columns = chevron(this.toolButton(bar, 'columns-3', 'Columns'));
		columns.addEventListener('click', () => this.columnsMenu(columns));
		bar.createDiv({ cls: 'saga-so-spacer' });
		this.count = bar.createDiv({ cls: 'saga-so-selection', attr: { 'aria-live': 'polite' } });
	}

	private toolButton(parent: HTMLElement, icon: string, label: string): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'saga-so-tool', attr: { type: 'button' } });
		setIcon(button.createSpan({ cls: 'saga-so-tool-icon', attr: { 'aria-hidden': 'true' } }), icon);
		button.createSpan({ cls: 'saga-so-tool-label', text: label });
		return button;
	}

	private columnsMenu(button: HTMLElement): void {
		const menu = new Menu();
		for (const column of CHAPTER_OVERVIEW_COLUMNS[this.tab]) {
			const shown = !this.hidden.includes(column.key);
			menu.addItem(item => item.setTitle(column.label).setIcon(column.icon).setChecked(shown).onClick(() => {
				this.hidden = shown ? [...this.hidden, column.key] : this.hidden.filter(key => key !== column.key);
				this.app.workspace.requestSaveLayout();
				this.render();
			}));
		}
		this.showMenu(menu, button);
	}

	/** Below the button, so a menu opened from the keyboard opens there too. */
	private showMenu(menu: Menu, button: HTMLElement): void {
		const rect = button.getBoundingClientRect();
		menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
	}

	private applyTab(): void {
		for (const [key, button] of this.tabButtons) {
			button.toggleClass('is-active', key === this.tab);
			button.setAttribute('aria-selected', String(key === this.tab));
		}
		this.shell?.toggleClass('is-even', this.tab !== 'progress');
		if (this.tab === 'narrative') this.scheduleLoad(0);
		if (this.tab === 'progress') { this.wordsStale = true; this.scheduleWords(0); }
		this.render();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Rendering

	private get columns() { return CHAPTER_OVERVIEW_COLUMNS[this.tab].filter(column => column.key !== 'ideas' && !this.hidden.includes(column.key)); }
	private get showsIdeas(): boolean { return this.tab === 'planning' && !!this.canvas && !this.hidden.includes('ideas'); }

	private readTree(): void {
		if (!this.treeStale) return;
		this.tree = sceneOverviewTree(get(folderCache), this.root);
		this.treeStale = false;
	}

	private render(): void {
		if (!this.shell) return;
		const { root } = this, projectId = this.source.projectId;
		this.narratives.clear();
		this.subtitle.setText(root ? [this.source.projectName, `Manuscript: ${sceneOverviewTitle(root.split('/').pop() ?? root)}`].filter(Boolean).join(' · ') : '');
		this.note.hide();
		this.count.setText('');
		this.projectSummary.toggle(this.tab === 'progress' && !!root && !!projectId);
		if (!root || !projectId) return this.showMessage('Choose an active project with a manuscript folder to see its chapters.');
		this.readTree();
		const canvas = this.canvas?.projectId === projectId ? this.canvas : null;
		this.chapters = chapterOverviewRows(this.tree, canvas?.groups ?? [],
			timelineChapterFolders(root, this.tree.filter(node => !node.isFolder).map(node => node.path)), path => this.folderKey(path));
		if (this.tab !== 'progress' && this.canvasRead && !canvas) {
			this.note.setText(`${this.canvasProblem || 'This project has no Planning Canvas.'} ${this.tab === 'planning' ? 'Planning fields and Ideas are' : 'Plot points, Threads and Promises/Payoffs are'} kept on it, so they can’t be shown or edited.`);
			this.note.show();
		}
		if (this.tab === 'progress') {
			// The manuscript total and the project goal count active scenes only, as in Scene overview.
			const all = this.tree.filter(node => !node.isFolder).map(node => node.path), active = activeScenePaths(all, this.plugin.manuscriptCutPredicate());
			const { words } = sceneOverviewWordSummary(active, path => this.source.savedWords(path), () => null);
			this.projectProgress.setText(projectGoalDetail(words, this.plugin.getActiveProject()?.manuscriptWordGoal, all.length - active.length).join(' · '));
		}
		const total = this.chapters.filter(isChapterRow).length;
		const outside = this.tree.filter(node => !node.isFolder && node.depth === 0).length;
		if (!total) return this.showMessage('This manuscript has no chapters yet. Add a folder in the Binder and it appears here.');
		this.collapsed = chapterOverviewCollapsed(this.chapters, this.chosen);
		const shown = chapterOverviewShown(this.chapters, this.search, this.tab === 'narrative' ? row => this.narrativeText(row) : undefined, this.allowed());
		const conditions = this.filter?.conditions.length ?? 0;
		this.filterButton.toggleClass('is-active', conditions > 0);
		this.filterButton.querySelector('.saga-so-tool-label')?.setText(conditions ? `Filter · ${conditions}` : 'Filter');
		this.missingButton.toggleClass('is-active', this.missing.size > 0);
		this.missingButton.querySelector('.saga-so-tool-label')?.setText(this.missing.size ? `Missing · ${this.missing.size}` : 'Missing');
		const visible = chapterOverviewVisible(this.chapters, this.collapsed, shown);
		const matched = shown ? this.chapters.filter(row => isChapterRow(row) && shown.has(row.key)).length : total;
		this.count.setText([shown ? `${matched} of ${chapterCount(total)}` : chapterCount(total),
			...(outside ? [`${sceneCount(outside)} outside any chapter`] : [])].join(' · '));
		if (!visible.length) return this.showMessage('No chapters match the search and filters.', 'Clear search and filters', () => {
			this.search = this.searchInput.value = '';
			this.missing.clear();
			this.closeMissingPanel?.();
			this.closeFilter(false);
			void this.applyFilter(null);
		});
		this.message.hide();
		this.scroller.show();
		this.renderLines(chapterOverviewLines(visible, { ideas: this.showsIdeas, collapsed: this.collapsed, unsaved: row => !!this.newIdeaDraft(row) }));
	}

	private folderKey(path: string): string {
		const folder = this.app.vault.getAbstractFileByPath(path);
		return folder instanceof TFolder ? folderId(folder) : path;
	}

	private renderLines(lines: readonly ChapterOverviewLine[]): void {
		const columns = `${this.tab}:${this.columns.map(column => column.key).join(',')}`;
		if (columns !== this.renderedColumns) {
			this.editors.commit();
			this.head.empty();
			this.body.empty();
			this.rows.clear();
			const row = this.head.insertRow();
			row.createEl('th', { cls: 'saga-so-title', text: 'Manuscript' });
			for (const column of this.columns) row.createEl('th', { cls: `saga-so-col saga-so-col-${column.key}`, text: column.label });
			// Planning and Narrative share their width evenly between the columns, so they scroll sideways only in a narrow pane.
			this.table.setCssProps({ '--saga-co-texts': String(this.columns.filter(column => column.key !== 'tone').length) });
			this.renderedColumns = columns;
		}
		const scroll = { top: this.scroller.scrollTop, left: this.scroller.scrollLeft }, keep = new Set(lines.map(line => line.key));
		for (const [key, row] of this.rows) if (!keep.has(key)) { this.editors.commit(key); row.element.remove(); this.rows.delete(key); }
		const open = this.editors.held();
		let previous: HTMLTableRowElement | null = null;
		for (const line of lines) {
			let row = this.rows.get(line.key);
			const added = !row;
			if (!row) this.rows.set(line.key, row = { element: this.body.createEl('tr'), signature: '' });
			const expected: ChildNode | null = previous ? previous.nextSibling : this.body.firstChild;
			if (expected !== row.element) {
				// Moving an open field would drop its focus, so it saves first. Lines added or removed around it leave it alone.
				if (!added) this.editors.commit(line.key);
				this.body.insertBefore(row.element, expected);
			}
			const signature = this.signature(line);
			if (row.signature !== signature && !open.has(line.key)) { this.renderLine(row.element, line); row.signature = signature; }
			previous = row.element;
		}
		this.scroller.scrollTop = scroll.top;
		this.scroller.scrollLeft = scroll.left;
	}

	private showMessage(text: string, action?: string, run?: () => void): void {
		this.message.empty();
		this.message.createDiv({ text });
		if (action && run) this.message.createEl('button', { text: action, attr: { type: 'button' } }).addEventListener('click', run);
		this.message.show();
		this.scroller.hide();
	}

	/** An active folder measures its active scenes; a cut folder its own content, as in Scene overview. */
	private measured(row: ChapterOverviewRow): string[] {
		const cut = this.plugin.manuscriptCutPredicate(), path = row.path;
		return path === null ? [] : row.scenes.filter(scene => folderMeasuresScene(cut, path, scene));
	}
	private words(row: ChapterOverviewRow): SceneOverviewWordSummary {
		return sceneOverviewWordSummary(this.measured(row), scene => this.source.savedWords(scene), scene => this.source.sceneGoal(scene));
	}

	private signature({ row, idea }: ChapterOverviewLine): string {
		const path = row.path;
		if (idea === 'new') return JSON.stringify(['new', row.title, row.group?.chapterId, row.depth, this.columns.length, this.newIdeaDraft(row)?.revision]);
		if (idea) return JSON.stringify([idea, row.depth, this.columns.length, sessionDrafts.get(this.canvasDraft(idea.nodeId, 'text'))?.revision]);
		return JSON.stringify([row.kind, row.title, row.depth, row.number, row.conflict, path, this.collapsed.has(path ?? row.key), !!path && this.plugin.isManuscriptCut(path),
			this.tab === 'planning' ? [this.canvas?.canvasPath, row.group?.nodeId, row.group?.fields, this.showsIdeas && (row.group?.ideas.length ?? 0), this.draftsOf(row).map(draft => [draft.id, draft.field, draft.revision])]
				: this.tab === 'narrative' ? [this.source.narrativeLoaded, row.group?.nodeId, !!this.canvas, this.narrative(row)]
				: path === null ? null : [this.source.statusValues(path), row.scenes.length, this.words(row), this.plugin.settings.folderWordGoals[path]]]);
	}

	/** Renders a line anew, keeping keyboard focus on the same field when the line had it. */
	private renderLine(element: HTMLTableRowElement, { row, idea }: ChapterOverviewLine): void {
		const focused = focusedField(element);
		element.empty();
		if (idea) {
			element.className = 'saga-so-row is-scene saga-co-idea-row';
			this.ideaCell(element, row, idea);
		} else {
			// Acts and Chapters are both folders of the manuscript, as in Scene overview; Ideas are the items beneath them.
			element.className = 'saga-so-row is-folder';
			this.titleCell(element, row);
			for (const { key } of this.columns) this.valueCell(element.createEl('td', { cls: `saga-so-col saga-so-col-${key}` }), row, key);
		}
		focusField(element, focused);
	}

	private valueCell(cell: HTMLElement, row: ChapterOverviewRow, key: ChapterOverviewColumn): void {
		if (row.kind === 'heading') return;
		if (this.tab === 'progress') this.progressCell(cell, row, key);
		else if (row.kind === 'act') return;
		else if (this.tab === 'narrative') this.narrativeCell(cell, row, key);
		else if (row.conflict || !this.canvas || row.path !== null && !row.group && !this.app.vault.getFolderByPath(row.path)) cell.createSpan({ cls: 'saga-so-empty', text: '—' });
		else if (key === 'tone') this.toneCell(cell, row);
		else this.textCell(cell, row, key as ChapterTextField);
	}

	private titleCell(element: HTMLTableRowElement, row: ChapterOverviewRow): void {
		const path = row.path, key = path ?? row.key;
		const inner = element.createEl('td', { cls: 'saga-so-title' }).createDiv({ cls: 'saga-so-title-inner' });
		inner.setCssProps({ '--saga-so-depth': String(row.depth) });
		const ideas = this.showsIdeas ? row.group?.ideas.length ?? 0 : 0, collapsed = this.collapsed.has(key);
		if (this.showsIdeas && takesIdeas(row) || this.chapters.some(other => other.parent === key)) {
			const toggle = inner.createEl('button', { cls: 'clickable-icon saga-so-toggle', attr: { type: 'button', 'data-field': 'toggle',
				'aria-label': `${collapsed ? 'Expand' : 'Collapse'} ${row.title}`, 'aria-expanded': String(!collapsed) } });
			setIcon(toggle, collapsed ? 'chevron-right' : 'chevron-down');
			toggle.addEventListener('click', () => { this.chosen.set(key, !collapsed); this.render(); });
		} else inner.createSpan({ cls: 'saga-so-toggle-spacer' });
		setIcon(inner.createSpan({ cls: 'saga-so-node-icon is-folder', attr: { 'aria-hidden': 'true' } }), path === null ? 'layers' : 'folder');
		if (path === null) inner.createSpan({ cls: 'saga-so-node-title', text: row.title });
		else {
			const name = inner.createEl('button', { cls: 'saga-so-node-title saga-co-open', text: row.title, attr: { type: 'button', 'data-field': 'name',
				title: [row.number === null ? '' : `Chapter ${row.number}`, path, 'Double-click to open in the manuscript'].filter(Boolean).join('\n') } });
			const open = () => { void this.plugin.showFolderInManuscript(path).catch(failed); };
			name.addEventListener('dblclick', open);
			// Keyboard and assistive technology activate the button with a zero-detail click.
			name.addEventListener('click', event => { if (event.detail === 0) open(); });
		}
		if (path !== null && this.plugin.isManuscriptCut(path)) {
			element.addClass('is-cut');
			setIcon(inner.createSpan({ cls: 'saga-so-cut', attr: { role: 'img', 'aria-label': 'Cut from the manuscript', title: 'Cut from the manuscript' } }), 'scissors');
		}
		if (row.conflict) {
			const text = 'Several Chapter groups are connected to this folder. Keep one connection on the Planning Canvas to edit it here.';
			setIcon(inner.createSpan({ cls: 'saga-co-conflict', attr: { role: 'img', 'aria-label': text, title: text } }), 'alert-triangle');
		}
		if (ideas && collapsed) {
			const count = inner.createSpan({ cls: 'saga-co-idea-count', attr: { title: `${ideas} ${ideas === 1 ? 'idea' : 'ideas'}` } });
			setIcon(count.createSpan({ attr: { 'aria-hidden': 'true' } }), 'lightbulb');
			count.createSpan({ text: String(ideas) });
		}
	}

	private revealButton(parent: HTMLElement, name: string, nodeId: string): void {
		const reveal = parent.createEl('button', { cls: 'clickable-icon saga-co-reveal', attr: { type: 'button', 'data-field': 'reveal', 'aria-label': `Show ${name} on Canvas`, title: 'Show on Canvas' } });
		setIcon(reveal, 'crosshair');
		reveal.addEventListener('click', () => { void this.plugin.planning.showPlanningObject(nodeId).catch(failed); });
	}

	private progressCell(cell: HTMLElement, row: ChapterOverviewRow, column: ChapterOverviewColumn): void {
		const path = row.path;
		if (path === null) { cell.createSpan({ cls: 'saga-so-empty', text: '—' }); return; }
		if (column === 'words') wordsCell(cell, this.words(row).words, row.kind === 'act');
		else if (column === 'scenes') {
			const active = this.measured(row).length, cut = row.scenes.length - active;
			cell.createSpan({ cls: 'saga-so-number', text: active.toLocaleString(), attr: { title: cut ? `${sceneCount(active)}, ${cut} cut from the manuscript` : sceneCount(active) } });
		} else if (column === 'status') {
			const button = cell.createEl('button', { cls: 'saga-co-cell-button', attr: { type: 'button', 'aria-label': `Status of ${row.title}`, 'aria-haspopup': 'menu' } });
			statusCell(button, this.source.statusValues(path));
			button.addEventListener('click', () => {
				// The menu opens again after each choice, when this row may have been rendered anew; it stays where it was.
				const rect = button.getBoundingClientRect(), at = { x: rect.left, y: rect.bottom + 4 };
				openBinderStatusMenu(this.plugin, [path], menu => menu.showAtPosition(at));
			});
		} else {
			goalCell(cell, row.title, this.plugin.settings.folderWordGoals[path], null, this.words(row));
			cell.querySelector('button')?.addEventListener('click', () => this.openGoal(path));
		}
	}

	/** Scene overview's goal dialog for one folder, or the project (`null`). */
	private openGoal(path: string | null): void {
		const project = this.plugin.getActiveProject(), root = this.source.root, folder = path === null ? null : this.app.vault.getFolderByPath(path);
		if (!project || !root || path !== null && !folder) return;
		const current = (path === null ? project.manuscriptWordGoal : this.plugin.settings.folderWordGoals[path]) ?? null;
		new SceneOverviewGoalModal(this.app, this.source, [], () => this.schedule(), { label: path === null ? 'Project' : 'Folder', name: path ?? project.name, current,
			save: goal => this.plugin.setManuscriptGoal(project.id, root, folder, path, current, goal) }).open();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Filters

	/** Chapters both filters show, or null without one. */
	private allowed(): ReadonlySet<string> | null {
		if (!this.filter && !this.missing.size) return null;
		if (this.filter) this.filterMatches ??= new Set(this.matching(this.filter, this.filterPlanning).map(row => row.key));
		return new Set(this.chapters.filter(row => isChapterRow(row) && (!this.filter || this.filterMatches!.has(row.key)) && [...this.missing].every(key => this.lacks(row, key))).map(row => row.key));
	}

	/** Chapters meeting a query. Scene conditions use the narrative lens's facts, so they mean what they mean in the Binder. */
	private matching(query: NarrativeLensQuery, planning: NarrativeLensPlanningFacts | null, session = this.plugin.narrativeLens.session()): ChapterOverviewRow[] {
		const { itemStatuses } = this.plugin.settings;
		return chapterFilterMatches(this.chapters, query, {
			scenes: condition => new Set(session.matches({ match: 'any', conditions: [condition] }, planning)),
			statuses: path => {
				const ids = [...itemStatuses[path] ?? []];
				for (let folder = path.slice(0, Math.max(0, path.lastIndexOf('/'))); folder && containsPath(this.root, folder); folder = folder.slice(0, Math.max(0, folder.lastIndexOf('/')))) ids.push(...itemStatuses[folder] ?? []);
				return ids;
			},
			holdsThread: (threadId, folder) => planning?.threadFolders?.get(threadId)?.has(folder) ?? false,
			plotPoint: id => {
				const scenes = new Set<string>(), groups = new Set<string>(), snapshot = this.canvas?.snapshot, nodes = new Map(snapshot?.nodes.map(node => [node.id, node] as const));
				const cards = new Set((snapshot?.nodes ?? []).filter(node => { const beat = this.beatRef(node.id)?.ref; return !!beat && `${beat.structure}/${beat.subtype}` === id; }).map(node => node.id));
				for (const { data } of snapshot?.edges ?? []) {
					const target = typeof data.fromNode === 'string' && cards.has(data.fromNode) && typeof data.toNode === 'string' ? nodes.get(data.toNode) : undefined;
					const path = target && sceneCardPath(target);
					if (path) scenes.add(normalizedPath(path)); else if (target) groups.add(target.id);
				}
				return { scenes, groups };
			},
		});
	}

	/** The choices only a Chapter's conditions have. */
	private chapterChoices(kind: NarrativeLensChapterCondition['kind']): readonly NarrativeLensChoice[] {
		if (kind === 'endingType') return CHAPTER_ENDING_TYPES.map(type => ({ value: type.key, label: type.label }));
		if (kind === 'tone') return (this.canvas?.tones ?? CHAPTER_TONE_SUGGESTIONS).map(tone => ({ value: tone, label: tone }));
		return (this.canvas?.snapshot.nodes ?? []).flatMap(node => this.beatRef(node.id) ?? []).sort((left, right) => left.index - right.index)
			.map(({ ref, label, color }) => ({ value: `${ref.structure}/${ref.subtype}`, label, icon: { dot: true as const, ...(color ? { color } : {}) } }));
	}

	private async applyFilter(query: NarrativeLensQuery | null): Promise<void> {
		const generation = ++this.filterGeneration, projectId = this.source.projectId;
		const planning = query && narrativeLensNeedsPlanning(query) ? await this.plugin.narrativeLens.loadPlanning() : null;
		if (generation !== this.filterGeneration || projectId !== this.source.projectId) return;
		this.filter = query?.conditions.length ? { match: query.match, conditions: query.conditions.map(condition => ({ ...condition })) } : null;
		this.filterPlanning = planning?.facts ?? null;
		this.filterMatches = null;
		this.render();
	}

	/** Scene overview's filter dialog, over Chapters: the same conditions and presets, the Chapter's own first. */
	private toggleFilter(): void {
		if (this.filterDialog) { this.closeFilter(true); return; }
		if (!this.shell) return;
		this.closeMissingPanel?.();
		const applied = () => this.filter, session = this.plugin.narrativeLens.session();
		const target: NarrativeLensTarget = {
			// Read live, for the dialog's Clear button.
			get query() { return applied(); },
			title: 'Filter chapters',
			description: 'Show only chapters that match, or hold a scene that does. The Binder is not filtered.',
			applyLabel: 'Apply filter',
			apply: query => this.applyFilter(query),
			clear: () => { void this.applyFilter(null); },
			subject: { one: 'chapter', many: 'chapters', icon: 'folder', total: this.chapters.filter(isChapterRow).length, kinds: CHAPTER_FILTER_KINDS, choices: kind => kind === 'endingType' || kind === 'tone' || kind === 'plotPoint' ? this.chapterChoices(kind) : [],
				count: (query, planning) => this.matching(query, planning, session).length },
		};
		this.filterDialog = mount(NarrativeLensDialog, { target: this.shell, props: { controller: this.plugin.narrativeLens, anchor: this.filterButton, onclose: (focus: boolean) => this.closeFilter(focus), target } });
		this.filterButton.setAttribute('aria-expanded', 'true');
	}
	private closeFilter(focus: boolean): void {
		const dialog = this.filterDialog;
		if (!dialog) return;
		this.filterDialog = null;
		void unmount(dialog);
		this.filterButton.setAttribute('aria-expanded', 'false');
		if (focus) this.filterButton.focus();
	}

	private toggleMissing(host: HTMLElement): void {
		if (this.closeMissingPanel) { this.closeMissingPanel(); return; }
		this.closeFilter(false);
		this.closeMissingPanel = openMissingPanel(host, this.missingButton, {
			title: 'Show only chapters missing', items: CHAPTER_MISSING,
			checked: key => this.missing.has(key as ChapterMissingKey),
			toggle: (key, missing) => {
				if (missing) this.missing.add(key as ChapterMissingKey); else this.missing.delete(key as ChapterMissingKey);
				// Plot points, threads and promises may not have been read yet on this tab.
				if (missing && !this.source.narrativeLoaded) this.scheduleLoad(0);
				this.render();
			},
			clear: () => { this.missing.clear(); this.render(); },
			active: () => this.missing.size > 0,
			closed: () => { this.closeMissingPanel = null; },
		});
	}

	/** Whether a Chapter has no value where the table would show "—". What can't be known or doesn't apply isn't missing. */
	private lacks(row: ChapterOverviewRow, key: ChapterMissingKey): boolean {
		if (key === 'status' || key === 'goal') {
			if (row.path === null) return false;
			return key === 'status' ? !this.source.statusValues(row.path).length : !this.plugin.settings.folderWordGoals[row.path] && this.words(row).goal === null;
		}
		if (key === 'pov' || key === 'plotlines') return row.path !== null && !this.narrative(row)[key].length;
		if (!this.canvas) return false;
		if (key === 'plotPoints' || key === 'threads' || key === 'promises') {
			if (row.path === null || !this.source.narrativeLoaded) return false;
			const values = this.narrative(row);
			return !values[key].length && (key !== 'plotPoints' || !values.own.length);
		}
		if (row.conflict) return false;
		return key === 'ideas' ? !row.group?.ideas.length : !row.group?.fields[key].trim();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Narrative

	/** What a Chapter's scenes hold, each value once with its scenes, and the plot points assigned to the Chapter itself. */
	private narrative(row: ChapterOverviewRow): ChapterNarrative {
		const known = this.narratives.get(row.key);
		if (known) return known;
		const { source } = this, scenes = row.kind === 'act' || row.kind === 'heading' ? [] : row.scenes.map(path => ({ path, name: sceneOverviewTitle(path.split('/').pop()?.replace(/\.md$/iu, '') ?? path), values: source.values(path) }));
		const from = (kind: Parameters<typeof chapterSceneValues>[1], values: (scene: typeof scenes[number]) => readonly SceneOverviewValue[], whole: readonly SceneOverviewValue[] = []) =>
			chapterSceneValues([...(whole.length ? [{ name: 'Whole chapter', values: whole }] : []), ...scenes.map(scene => ({ name: scene.name, values: values(scene) }))], kind);
		const own = row.path === null || row.kind === 'act' ? [] : source.plotPoints(row.path);
		// A scene's direct assignments only: what it inherits is the Chapter's own, already listed.
		const points = from('plotPoints', scene => source.plotPoints(scene.path)).sort((left, right) => source.plotPointOrder(left.key) - source.plotPointOrder(right.key));
		const narrative: ChapterNarrative = {
			own: own.map(value => ({ ...value, title: [`${value.label}\nWhole chapter`, points.find(point => point.key === value.key)?.title?.split('\n')[1]].filter(Boolean).join(', ') })),
			plotPoints: points.filter(point => !own.some(value => value.key === point.key)).map(point => ({ ...point, inherited: true })),
			plotlines: from('plotlines', scene => scene.values.plotlines), threads: from('threads', scene => scene.values.threads ?? [], row.path === null ? [] : source.chapterThreads(row.path)),
			promises: from('promises', scene => scene.values.promises ?? []), pov: from('pov', scene => scene.values.pov ? [scene.values.pov] : []),
		};
		this.narratives.set(row.key, narrative);
		return narrative;
	}
	private narrativeText(row: ChapterOverviewRow): string[] {
		return Object.values(this.narrative(row)).flatMap((values: readonly SceneOverviewValue[]) => values.map(value => [value.label, value.detail].filter(Boolean).join(' · ')));
	}

	private narrativeCell(cell: HTMLElement, row: ChapterOverviewRow, column: ChapterOverviewColumn): void {
		if (row.path === null) { cell.createSpan({ cls: 'saga-so-empty', text: '—' }); return; }
		const values = this.narrative(row);
		if (column === 'plotPoints') this.plotPointsCell(cell, row, values);
		else if (column === 'threads' || column === 'promises') storylineCell(cell, values[column], column === 'threads', CHAPTER_CHIP_LIMIT);
		else if (column === 'plotlines' || column === 'pov') chipCell(cell, values[column], column === 'plotlines', false, CHAPTER_CHIP_LIMIT);
	}

	/**
	 * The Chapter's own beats first, coloured and removable, then its scenes' in Scene overview's muted style, which
	 * belong to those scenes. **Assign plot point** assigns to the whole Chapter, as in Plot.
	 */
	private plotPointsCell(cell: HTMLElement, row: ChapterOverviewRow, { own, plotPoints }: ChapterNarrative): void {
		const wrap = cell.createDiv({ cls: 'saga-co-beats' }), chips = wrap.createDiv({ cls: 'saga-so-chips' }), editable = !!this.canvas && !row.conflict;
		const beat = (parent: HTMLElement, value: SceneOverviewValue, cls: string) => {
			const button = parent.createEl('button', { cls, attr: { type: 'button', 'data-field': `beat:${value.key}`, 'aria-label': `Open ${value.label} in Beat Sheet`, title: value.title ?? value.label } });
			marker(button, value.color ? { dot: true, color: value.color } : { dot: true });
			button.createSpan({ cls: 'saga-so-chip-label', text: value.label });
			button.addEventListener('click', () => { if (value.key) this.plugin.planning.openBeatSheet(value.key); });
		};
		for (const value of own) {
			const chip = chips.createSpan({ cls: 'saga-so-chip saga-co-own-beat' });
			beat(chip, value, 'saga-co-beat-name');
			if (!editable || !row.group) continue;
			const remove = chip.createEl('button', { cls: 'clickable-icon saga-co-beat-remove', attr: { type: 'button', 'aria-label': `Remove ${value.label} from ${row.title}`, title: 'Remove from this chapter' } });
			setIcon(remove, 'x');
			remove.addEventListener('click', () => { void this.removeBeat(row, value.key).catch(failed); });
		}
		for (const value of plotPoints) beat(chips, value, 'saga-so-chip saga-so-beat is-inherited');
		if (!own.length && !plotPoints.length) chips.createSpan({ cls: 'saga-so-empty', text: '—' });
		if (!editable) return;
		const add = wrap.createEl('button', { cls: 'clickable-icon saga-co-beat-add', attr: { type: 'button', 'data-field': 'add-beat', 'aria-label': `Assign plot point to ${row.title}`, 'aria-haspopup': 'menu', title: 'Assign plot point' } });
		setIcon(add, 'plus');
		add.addEventListener('click', () => this.beatMenu(row, own, add));
	}

	/** The active framework's beat cards this Chapter doesn't have yet, in order. */
	private beatMenu(row: ChapterOverviewRow, own: readonly SceneOverviewValue[], button: HTMLElement): void {
		const menu = new Menu(), { planning } = this.plugin, chapter = this.chapterTarget(row);
		const beats = (this.canvas?.snapshot.nodes ?? []).flatMap(node => this.beatRef(node.id) ?? []).filter(({ ref }) => !own.some(value => value.key === ref.nodeId)).sort((left, right) => left.index - right.index);
		for (const { ref, label } of beats)
			menu.addItem(item => item.setTitle(label).setIcon('plus').onClick(() => { void this.saved(() => planning.assignBeatToChapter(ref, chapter)).catch(failed); }));
		if (!beats.length) menu.addItem(item => item.setTitle(!planning.activeStoryStructure() ? 'Choose a story structure in the Beat Sheet first' : own.length ? 'Every plot point is already assigned' : 'No plot point cards on the Planning Canvas yet').setDisabled(true));
		if (!beats.length) menu.addItem(item => item.setTitle('Open Beat Sheet').setIcon('list-checks').onClick(() => planning.openBeatSheet()));
		this.showMenu(menu, button);
	}

	/** A beat card of the active framework as its guarded writes name it. */
	private beatRef(nodeId: string | null): { ref: BeatCardRef; label: string; index: number; color: string | null } | null {
		const { planning } = this.plugin, canvas = this.canvas, node = canvas?.snapshot.nodes.find(item => item.id === nodeId);
		const point = node && plotPoint(node, planning.resolveActiveStructure), card = node && readSagaCanvasMetadata(node.data);
		if (!canvas || !node || !point || point.storedOnly || point.structure !== planning.activeStoryStructure() || card?.kind !== 'planning-card') return null;
		return { label: point.label, index: point.index, color: plotPointColor(point.index, point.count) ?? null, ref: { projectId: canvas.projectId, canvasPath: canvas.canvasPath, nodeId: node.id, cardId: card.cardId, structure: point.structure, subtype: point.subtype } };
	}

	/** Removes the Chapter's assignment; the same beat on a scene stays. */
	private async removeBeat(row: ChapterOverviewRow, nodeId: string | null): Promise<void> {
		const beat = this.beatRef(nodeId), chapter = row.group?.nodeId;
		if (!beat || !chapter || !this.canvas) throw new Error('This plot point changed on the Planning Canvas.');
		const edges = this.canvas.snapshot.edges.filter(edge => edge.data.fromNode === nodeId && edge.data.toNode === chapter).map(edge => edge.id);
		await this.saved(() => this.plugin.planning.unassignBeat(beat.ref, chapter, edges));
	}

	// -------------------------------------------------------------------------------------------------------------
	// Planning fields

	/**
	 * What a write names: the group's stable ID, or the folder whose first value adds its group. Taken when a cell is
	 * rendered, never when it saves: the row's path may have changed by then, the folder object has not.
	 */
	private chapterTarget(row: ChapterOverviewRow): ChapterTarget {
		const canvas = this.canvas;
		if (!canvas) throw new Error('The Planning Canvas is unavailable.');
		const base = { projectId: canvas.projectId, canvasPath: canvas.canvasPath };
		if (row.group) return { ...base, chapterId: row.group.chapterId };
		const folder = row.path === null ? null : this.app.vault.getAbstractFileByPath(row.path);
		if (!(folder instanceof TFolder)) throw new Error('This chapter’s folder is no longer available.');
		return { ...base, folder };
	}

	private canvasDraft(id: string, field: string): DraftTarget {
		return { projectId: this.canvas?.projectId ?? '', kind: 'canvas', id: `${this.canvas?.canvasPath ?? ''}#${id}`, field };
	}
	/**
	 * A field's draft identity. A Chapter with a group shares Plot's, the Canvas object. One without is named by its
	 * folder object; a draft kept that way is still offered after a move and once the Chapter has a group.
	 */
	private draftTarget(row: ChapterOverviewRow, field: string): DraftTarget {
		const byFolder = this.canvasDraft(row.path === null ? '' : this.folderKey(row.path), field);
		return row.group && !sessionDrafts.get(byFolder) ? this.canvasDraft(row.group.nodeId, field) : byFolder;
	}
	private draftsOf(row: ChapterOverviewRow) {
		if (!this.canvas || row.kind === 'act' || row.kind === 'heading') return [];
		return [...TEXT_FIELDS, 'tone'].flatMap(field => sessionDrafts.get(this.draftTarget(row, field)) ?? []);
	}
	/** A refused new Idea keeps its line until it is saved or given up. */
	private newIdeaDraft(row: ChapterOverviewRow) { return this.canvas && takesIdeas(row) ? sessionDrafts.get(this.draftTarget(row, 'new-idea')) : undefined; }

	/** Runs a write and re-reads the Canvas, so the row shows the saved value when its editor closes, after a refusal too. */
	private async saved(write: () => Promise<unknown>): Promise<void> {
		try { await write(); }
		finally { await this.readCanvas(); }
	}
	private saveField(target: ChapterTarget, field: ChapterField, value: string, expected: string): Promise<void> {
		return this.saved(() => this.plugin.planning.updateChapterField(target, field, value, expected));
	}

	/** An editor opened in a line keeps that line as it is; closing it renders the line anew and may return focus to its field. */
	private release(editor: object, key: string, focus?: string): void {
		this.editors.close(editor);
		const row = this.rows.get(key);
		if (row) row.signature = '';
		this.render();
		focusField(this.rows.get(key)?.element, focus);
	}
	private hold(key: string, field: string) {
		return { opened: (editor: InlineText) => this.editors.open(editor, key),
			closed: (editor: InlineText, refocus: boolean) => this.release(editor, key, refocus ? field : undefined) };
	}

	private textCell(cell: HTMLElement, row: ChapterOverviewRow, field: ChapterTextField): void {
		const entry = CHAPTER_PLANNING_FIELDS.find(item => item.key === field), chapter = this.chapterTarget(row);
		if (field === 'ending') this.endingType(cell, row);
		new InlineText(cell.createDiv({ cls: 'saga-co-text', attr: { 'data-field': field } }), { value: row.group?.fields[field] ?? '', label: `${entry?.label ?? 'Summary'} of ${row.title}`,
			...(entry ? { prompt: entry.prompt } : {}), drafts: sessionDrafts, target: this.draftTarget(row, field),
			save: (value, expected) => this.saveField(chapter, field, value, expected), ...this.hold(row.key, field) });
	}

	/** The type at the top of the Ending cell, so a run of equal endings shows when scanning the column. */
	private endingType(cell: HTMLElement, row: ChapterOverviewRow): void {
		const stored = row.group?.fields.endingType ?? '', chapter = this.chapterTarget(row);
		const button = cell.createEl('button', { cls: `saga-co-choice${stored ? '' : ' is-empty'}`, attr: { type: 'button', 'data-field': 'endingType',
			'aria-label': `Ending type of ${row.title}: ${stored ? chapterEndingLabel(stored) : 'not set'}`, 'aria-haspopup': 'menu' } });
		button.createSpan({ text: stored ? chapterEndingLabel(stored) : 'Type' });
		setIcon(button.createSpan({ cls: 'saga-co-choice-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-down');
		button.addEventListener('click', () => {
			const menu = new Menu();
			const choose = (value: string) => { if (value !== stored) void this.saveField(chapter, 'endingType', value, stored).catch(failed); };
			menu.addItem(item => item.setTitle('Not set').setChecked(!stored).onClick(() => choose('')));
			for (const type of CHAPTER_ENDING_TYPES) menu.addItem(item => item.setTitle(type.label).setChecked(type.key === stored).onClick(() => choose(type.key)));
			// An ending type Saga doesn't know stays until the author changes it.
			if (stored && !CHAPTER_ENDING_TYPES.some(type => type.key === stored)) menu.addItem(item => item.setTitle(stored).setChecked(true).setDisabled(true));
			this.showMenu(menu, button);
		});
	}

	/** The tone as a pill; editing offers the suggestions and the book's own tones, and any other text is a new tone. */
	private toneCell(cell: HTMLElement, row: ChapterOverviewRow): void {
		const stored = row.group?.fields.tone ?? '', target = this.draftTarget(row, 'tone'), chapter = this.chapterTarget(row);
		if (sessionDrafts.get(target)) {
			new InlineText(cell.createDiv({ cls: 'saga-co-text', attr: { 'data-field': 'tone' } }), { value: stored, label: `Emotional tone of ${row.title}`, prompt: CHAPTER_TONE_PROMPT, drafts: sessionDrafts, target,
				save: (value, expected) => this.saveField(chapter, 'tone', value, expected), ...this.hold(row.key, 'tone') });
			return;
		}
		const button = cell.createEl('button', { cls: `saga-co-choice${stored ? ' is-tone' : ' is-empty'}`, attr: { type: 'button', 'data-field': 'tone', title: CHAPTER_TONE_PROMPT,
			'aria-label': `Emotional tone of ${row.title}: ${stored || 'not set'}` } });
		button.createSpan({ text: stored || '—' });
		button.addEventListener('click', () => this.editTone(cell, row, chapter, stored, target));
	}

	private editTone(cell: HTMLElement, row: ChapterOverviewRow, chapter: ChapterTarget, stored: string, target: DraftTarget): void {
		cell.empty();
		const host = cell.createDiv('saga-co-tone'), tones = this.canvas?.tones ?? CHAPTER_TONE_SUGGESTIONS, token = {};
		const input = host.createEl('input', { type: 'search', attr: { placeholder: CHAPTER_TONE_PROMPT, 'aria-label': `Emotional tone of ${row.title}`, autocomplete: 'off' } });
		input.value = stored;
		let done = false;
		/** One outcome per opening: a choice, the typed text, or null to keep the saved tone. */
		const finish = (value: string | null, refocus = true) => {
			if (done) return;
			done = true;
			const tone = value === null ? stored : normalizeChapterTone(value, tones);
			const close = () => { binding.dispose(); this.release(token, row.key, refocus ? 'tone' : undefined); };
			if (tone === stored) { close(); return; }
			input.readOnly = true;
			void this.saveField(chapter, 'tone', tone, stored).catch(error => { sessionDrafts.refuse(target, tone, stored, errorText(error)); }).then(close);
		};
		this.editors.open(token, row.key);
		// Ahead of the dropdown's own keys: Escape keeps the saved tone instead of only closing the list.
		host.addEventListener('keydown', event => {
			if (event.isComposing) return;
			if (event.key === 'Enter' && event.target === input) { event.preventDefault(); finish(input.value); }
			else if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(null); }
		}, true);
		const binding = bindSearchDropdown(host, input, `chapter-tone-${row.key}`,
			[...(stored ? [{ title: 'Not set', path: '' }] : []), ...tones.map(tone => ({ title: tone, path: tone }))],
			choice => finish(choice.path), { label: 'Use what you typed', action: () => finish(input.value) }, true);
		host.addEventListener('focusout', event => {
			if (!(isDomInstance(event.relatedTarget, HTMLElement) && host.contains(event.relatedTarget))) finish(input.value, false);
		});
		binding();
		input.select();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Ideas

	/**
	 * One Idea card as a line under its Chapter, across the table: its title or first line, then the rest muted, edited in
	 * place as the card's whole text, with **Show on Canvas** at the table's right edge. The last line adds one.
	 */
	private ideaCell(element: HTMLTableRowElement, row: ChapterOverviewRow, idea: ChapterIdea | 'new'): void {
		const canvas = this.canvas!;
		const inner = element.createEl('td', { cls: 'saga-so-title', attr: { colspan: String(this.columns.length + 1) } }).createDiv({ cls: 'saga-so-title-inner' });
		inner.setCssProps({ '--saga-so-depth': String(row.depth + 1) });
		inner.createSpan({ cls: 'saga-so-toggle-spacer' });
		setIcon(inner.createSpan({ cls: 'saga-so-node-icon is-scene', attr: { 'aria-hidden': 'true' } }), idea === 'new' ? 'plus' : 'lightbulb');
		const host = inner.createDiv({ cls: 'saga-co-text', attr: { 'data-field': 'idea' } });
		if (idea === 'new') { this.newIdea(host, row); return; }
		new InlineText(host, { value: idea.text, label: `idea: ${idea.title}`, drafts: sessionDrafts, target: this.canvasDraft(idea.nodeId, 'text'),
			display: button => {
				const text = button.createSpan({ cls: 'saga-inline-text-value', text: idea.title });
				if (idea.preview) text.createSpan({ cls: 'saga-co-idea-preview', text: ` ${idea.preview}` });
			},
			save: (value, expected) => this.saved(() => this.plugin.planning.updateIdeaText({ projectId: canvas.projectId, canvasPath: canvas.canvasPath, nodeId: idea.nodeId }, value, expected)),
			...this.hold(`${row.key}/idea:${idea.nodeId}`, 'idea') });
		this.revealButton(inner, idea.title, idea.nodeId);
	}

	/** **Add idea**, which becomes the editor. Enter adds the card, near its Chapter and already connected, and returns here for the next. */
	private newIdea(host: HTMLElement, row: ChapterOverviewRow): void {
		const chapter = this.chapterTarget(row), target = this.draftTarget(row, 'new-idea');
		const write = () => new InlineText(host, { value: '', label: `new idea for ${row.title}`, prompt: 'A note or idea for this chapter', drafts: sessionDrafts, target, create: true,
			save: value => this.saved(() => this.plugin.planning.addChapterIdea(chapter, value)), ...this.hold(`${row.key}/new`, 'idea') });
		if (sessionDrafts.get(target)) { write(); return; }
		host.createEl('button', { cls: 'saga-inline-text saga-co-add', text: 'Add idea', attr: { type: 'button', 'aria-label': `Add idea to ${row.title}` } })
			.addEventListener('click', () => { host.empty(); write(); });
	}
}

/** Shows the Chapter overview, reusing an open one. */
export async function openChapterOverview(workspace: { getLeavesOfType(type: string): WorkspaceLeaf[]; getLeaf(kind: 'tab'): WorkspaceLeaf; revealLeaf(leaf: WorkspaceLeaf): Promise<void> }): Promise<void> {
	const existing = workspace.getLeavesOfType(VIEW_TYPE_CHAPTER_OVERVIEW)[0];
	const leaf = existing ?? workspace.getLeaf('tab');
	if (!existing) await leaf.setViewState({ type: VIEW_TYPE_CHAPTER_OVERVIEW, active: true });
	await workspace.revealLeaf(leaf);
}
