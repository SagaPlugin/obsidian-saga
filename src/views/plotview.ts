import { ItemView, Menu, Modal, Notice, setIcon, TFile, TFolder, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { get } from 'svelte/store';
import type SagaPlugin from '../main';
import { KnowledgePanel, KnowledgeStorylineShortcuts } from '../planning/knowledge/knowledge-panel';
import { storylineEditorKnowledge } from '../planning/knowledge/knowledge-assignment';
import { parsePlotlineEntry } from '../planning/storylines/planning-plotline-membership';
import { activeNotePathStore, manuscriptManager, sessionDrafts } from '../core/store';
import { DRAFT_DISCARD_LABEL, DRAFT_SAVE_LABEL, DRAFT_USE_SAVED_LABEL, draftKey, type DraftTarget } from '../core/session-drafts';
import { binderCoreTitle, stripBinderOrderPrefix } from '../binder/binder-items';
import { compareBinderPaths } from '../binder/binder-selection';
import { openBinderRename } from '../binder/binder-rename';
import { actFolder, beatAssignmentLabel, beatCardState, beatText, chapterFolder, connectedPlotPoints, containingGroups, inheritingChapterNames, plotPoint, plotScenePath, plotTarget, scenePlotPoints,
	scenePlotPointTitle, validChapterFolderPath, type InheritingChapter, type PlotMode } from '../planning/planning-model';
import { hasChapterSubfolder } from '../planning/scenes/planning-scene-sync';
import { chapterSceneCards, chapterScenePlotPoints, chapterThreads, type ChapterScenePoint } from '../planning/chapters/chapter-context';
import { CHAPTER_ENDING_TYPES, CHAPTER_PLANNING_FIELDS, CHAPTER_TONE_PROMPT, chapterEndingLabel, chapterToneChoices, normalizeChapterTone, readChapterFields,
	type ChapterField } from '../planning/chapters/chapter-fields';
import { beatCardPlanning, beatInventory, formatBeatTarget, type BeatEntry, type BeatInventory } from '../planning/structure/beat-inventory';
import { renderBeatAssignments, renderBeatGuidance } from '../planning/structure/beat-detail-presentation';
import { placementLabel, renderBeatStrip } from '../planning/structure/story-structure-presentation';
import type { BeatPlanningPatch } from '../planning/planning-service';
import type { PlotPointBeat, StoryCatalogueResolver } from '../planning/structure/planning-plot-structures';
import { readSagaCanvasMetadata, type PlanningCanvasObject, type PlanningCanvasSnapshot } from '../planning/canvas/planning-canvas-adapter';
import { SCENE_TENSION_MAX, SCENE_TENSION_MIN, type SceneField, type SceneFieldRef } from '../planning/scenes/planning-scene-fields';
import { cardContentIdentity, PLANNING_CARD_TYPES, planningDisplayName } from '../planning/canvas/planning-card';
import { openCardTitleModal } from '../planning/canvas/planning-card-title-modal';
import { promiseIssueLabels, promiseTracking, type PromiseRef, type PromiseRow } from '../planning/promises/planning-promises';
import { promiseSummary } from '../statistics/project-statistics';
import { PLANNING_COLORS, plotPointColor } from '../planning/canvas/planning-colors';
import { filterPlotLoreCandidates, plotLoreTypeChoices, plotLoreTypeSections, rankMentionedCandidates, sceneMentionedLore, type PlotLoreSection } from '../planning/plot-panel-model';
import { bindPlotFieldHeights } from '../planning/plot-field-heights';
import type { LoreTypeProperty } from '../lore/types/lore-type-properties';
import { openPlotlineCreateModal, openPlotlineDeleteModal, openPlotlineEditModal } from '../planning/storylines/planning-plotline-modal';
import { openThreadDeleteModal, openThreadEditModal } from '../planning/storylines/planning-thread-modal';
import { plotlineEntryLabel } from '../planning/storylines/planning-plotline-membership';
import { bindSearchDropdown, type SearchDropdownBinding, type SearchDropdownFooter, type SearchDropdownIndicator } from '../shared/search-dropdown';
import { actionButton } from '../shared/action-button';
import { bindHeaderActions, createHeaderActions } from '../shared/header-actions';
import {
	planOrphanThreadNote,
	THREAD_ROLES,
	threadCanvasState,
	threadHeaderName,
	threadRoleLabel,
	type OrphanThreadPlan,
	type ThreadEventMarker,
	type ThreadRecord,
} from '../planning/storylines/planning-threads';
import { sceneThreadCards } from '../planning/storylines/planning-thread-projection';
import { openSeriesStorylineChooser, openSeriesStorylineDisconnectModal } from '../planning/storylines/planning-series-storyline-modal';
import { storylineChainOf, threadResolutionLabel, type SeriesStorylineCandidateGroup, type SeriesStorylines, type StorylineEntity, type StorylineKind,
	type ThreadResolution } from '../planning/storylines/planning-series-storylines';
import type { SeriesStorylineSource } from '../planning/planning-service';

export const VIEW_TYPE_PLOT = 'saga-plot-panel';
/** A beat pill: a Chapter's direct assignment, or a scene's context (`direct` false when only a Chapter supplies it). */
type PlotPointPillEntry = { readonly node: PlanningCanvasObject; readonly label: string; readonly beat: PlotPointBeat;
	readonly direct?: boolean; readonly chapters?: readonly InheritingChapter[] };

const SCENE_TEXT_FIELDS: readonly (readonly [SceneField, string])[] = [
	['summary', 'Summary'], ['goal', 'Goal'], ['conflict', 'Conflict'], ['outcome', 'Outcome'],
];

/** Semantic color class for relationship chips, derived only from native Saga metadata. */
export function plotRelationshipColor(node: PlanningCanvasObject, threads: readonly ThreadRecord[] = [], resolve?: StoryCatalogueResolver): { className: string; color: string } | null {
	const marker = readSagaCanvasMetadata(node.data);
	if (marker?.kind === 'chapter-group') return { className: 'saga-plot-semantic-chapter', color: PLANNING_COLORS.chapter };
	if (marker?.kind === 'thread-event') return { className: 'saga-plot-semantic-thread',
		color: threads.find(thread => thread.id === marker.threadId)?.color ?? PLANNING_COLORS.thread };
	if (marker?.kind !== 'planning-card') return null;
	if (marker.type === 'Promise') return { className: 'saga-plot-semantic-promise', color: PLANNING_COLORS.promise };
	if (marker.type === 'Payoff') return { className: 'saga-plot-semantic-payoff', color: PLANNING_COLORS.payoff };
	if (marker.type === 'Plot point') {
		const point = plotPoint(node, resolve);
		const color = point && plotPointColor(point.index, point.count);
		return point && color ? { className: `saga-plot-semantic-plotpoint-${point.subtype}`, color } : null;
	}
	return null;
}

function orphanPlanText(plan: Extract<OrphanThreadPlan, { ok: false }>): string {
	if (plan.reason === 'no-name') return 'no readable Thread name in its header';
	if (plan.reason === 'names-differ') return `cards disagree on the name (${plan.names.join(', ')})`;
	if (plan.reason === 'name-taken') return `a Thread named ${plan.names[0] ?? 'this'} already exists`;
	return 'another note in this project already uses its Thread ID';
}

/** The panel holds only view state; manuscript and native Canvas remain authoritative. */
export class PlotView extends ItemView {
	private knowledgePanel = new KnowledgePanel();
	private knowledgeShortcuts = new KnowledgeStorylineShortcuts();
	private unsubscribePlanning?: () => void;
	private unsubscribeLore?: () => void;
	private unsubscribeActive?: () => void;
	private unsubscribeSurface?: () => void;
	private unsubscribeDrafts?: () => void;
	private frame: number | undefined;
	private generation = 0;
	/** Explicit pin (view memory only): keeps one Canvas object in Plot until unpinned. */
	private pinnedId: string | null = null;
	private renderedKey = '';
	private releaseFieldHeights?: () => void;
	private releaseHeaderActions?: () => void;
	private closed = false;
	private selectionScope = '';
	private mode: PlotMode | 'project' = 'project';
	private readonly collapsedGuidance = new Set(['review', 'questions']);
	private readonly folds = new Map<string, boolean>();
	private selectedPoint: { context: string; id: string | null } | null = null;
	private focusAfterRender: string | null = null;
	/** Text being typed, kept across re-renders until saved. A refused draft moves to the session registry (`sessionDrafts`). */
	private readonly drafts = new Map<string, string>();
	private renderedContext = '';
	/** Lore-type sections added in this view for one scene before any lore is assigned (view memory only). */
	private addedLoreTypes: { path: string; keys: Set<string> } = { path: '', keys: new Set() };
	/** A just-added lore-type section whose search opens once the render lands. */
	private pendingLoreSearch: string | null = null;
	/** Promises & payoffs list filter (view memory only). */
	private promiseFilter: 'all' | 'unresolved' = 'all';
	/** Whether Storylines & focus is open under a selected item (view memory only). */
	private storylinesExpanded = false;
	/** The Storylines toggle was just used; keyboard focus returns to it once the render lands. */
	private pendingStorylinesFocus = false;

	constructor(leaf: WorkspaceLeaf, private plugin: SagaPlugin) { super(leaf); }
	getViewType(): string { return VIEW_TYPE_PLOT; }
	getDisplayText(): string { return 'Plot'; }
	getIcon(): string { return 'network'; }
	get isPinned(): boolean { return !this.closed && this.pinnedId !== null; }
	private releasePin(): void {
		if (this.pinnedId === null) return;
		this.pinnedId = null;
		if (!this.closed) this.plugin.refreshLoreDetailsPanel(true);
	}
	getState(): Record<string, unknown> { return {}; }
	async setState(state: unknown, _result: ViewStateResult): Promise<void> {
		if (state && typeof state === 'object' && typeof (state as Record<string, unknown>).objectId === 'string')
			this.pinnedId = (state as Record<string, string>).objectId ?? null;
		this.schedule();
	}
	async onOpen(): Promise<void> {
		this.closed = false;
		this.plugin.participatingPanelOpened('plot');
		this.registerDomEvent(this.contentEl, 'focusout', () => this.schedule());
		this.registerEvent(this.app.vault.on('modify', file => {
			if (file.path === this.plugin.planning.activeScope?.canvasPath) this.schedule();
		}));
		this.unsubscribePlanning = this.plugin.planning.subscribe(() => this.schedule());
		this.unsubscribeLore = this.plugin.loreIndex.subscribe(() => this.schedule());
		this.unsubscribeActive = activeNotePathStore.subscribe(() => this.schedule());
		this.unsubscribeSurface = this.plugin.analysis.subscribeSurface(() => this.schedule());
		// A draft refused or resolved in Beat Sheet (the same beat card) shows here too.
		this.unsubscribeDrafts = sessionDrafts.subscribe(() => this.schedule());
		this.schedule();
	}
	async onClose(): Promise<void> {
		this.knowledgePanel.close(); this.knowledgeShortcuts.close();
		const focused = this.contentEl.ownerDocument?.activeElement;
		if (focused && this.contentEl.contains(focused) && focused.matches('textarea, input')) (focused as HTMLElement).blur();
		this.closed = true;
		this.releaseFieldHeights?.();
		this.releaseFieldHeights = undefined;
		this.releaseHeaderActions?.();
		this.releaseHeaderActions = undefined;
		this.renderedKey = '';
		this.unsubscribePlanning?.(); this.unsubscribeLore?.(); this.unsubscribeActive?.(); this.unsubscribeSurface?.(); this.unsubscribeDrafts?.();
		this.unsubscribePlanning = this.unsubscribeLore = this.unsubscribeActive = this.unsubscribeSurface = this.unsubscribeDrafts = undefined;
		if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
		this.frame = undefined; this.generation++;
		this.plugin.participatingPanelClosed('plot');
	}
	private schedule(): void {
		if (this.closed) return;
		this.generation++;
		if (this.frame !== undefined) return;
		this.frame = window.requestAnimationFrame(() => { this.frame = undefined; void this.renderView(); });
	}
	private async renderView(): Promise<void> {
		const generation = ++this.generation;
		const container = this.contentEl.ownerDocument.createElement('div');
		this.contentEl.addClass('wa-sidebar-panel-container', 'saga-plot-panel');
		try {
			const snapshot = await this.renderContent(container, generation);
			// Only a selected item has its own details to keep in view; with none, Storylines is the panel's content.
			if (generation === this.generation && this.plugin.planning.activeScope) this.storylines(container, snapshot, !!container.dataset.plotContext);
		}
		catch (error) { container.createEl('p', { text: error instanceof Error ? error.message : String(error) }); }
		if (this.closed || generation !== this.generation) return;
		const key = container.dataset.plotContext + container.innerHTML + JSON.stringify(Array.from(container.querySelectorAll('input, textarea, select'))
			.map(input => [(input as HTMLInputElement).value, (input as HTMLInputElement).checked]));
		if (key === this.renderedKey) return;
		const context = container.dataset.plotContext ?? '';
		const focused = this.contentEl.ownerDocument.activeElement;
		if (focused && this.contentEl.contains(focused) && focused.matches('textarea, input:not([type=checkbox]):not([type=range])')) {
			if (context === this.renderedContext) return;
			(focused as HTMLElement).blur();
			this.schedule();
			return;
		}
		const restoreFocus = this.focusAfterRender ?? (focused && this.contentEl.contains(focused) ? focused.getAttribute('data-plot-focus') : null);
		this.renderedContext = context;
		this.renderedKey = key;
		const scroll = this.contentEl.scrollTop;
		this.releaseFieldHeights?.();
		this.releaseFieldHeights = bindPlotFieldHeights(this.app, container);
		this.releaseHeaderActions?.();
		this.contentEl.replaceChildren(...Array.from(container.childNodes));
		this.releaseHeaderActions = bindHeaderActions(this.contentEl);
		// Knowledge reads attach only to the tree that won; an unchanged target keeps its live section.
		if (this.plugin.knowledge) { this.knowledgePanel.bind(this.plugin, this.contentEl); this.knowledgeShortcuts.bind(this.plugin, this.contentEl); }
		this.contentEl.scrollTop = scroll;
		if (restoreFocus) Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-plot-focus]'))
			.find(el => el.getAttribute('data-plot-focus') === restoreFocus)?.focus({ preventScroll: true });
		this.focusAfterRender = null;
		if (this.pendingStorylinesFocus) this.contentEl.querySelector<HTMLElement>('.saga-plot-storylines-toggle')?.focus();
		this.pendingStorylinesFocus = false;
		const pending = this.pendingLoreSearch; this.pendingLoreSearch = null;
		if (pending !== null) Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-lore-section]'))
			.find(button => button.dataset.loreSection === pending)?.click();
	}
	/** Returns the snapshot it rendered from, so Storylines reads the same Canvas state. */
	private async renderContent(container: HTMLElement, generation: number): Promise<PlanningCanvasSnapshot | null> {
		const scope = this.plugin.planning.activeScope;
		if (!scope) { this.releasePin(); container.createEl('p', { cls: 'wa-panel-empty', text: 'Select an active planning project.' }); return null; }
		let snapshot: PlanningCanvasSnapshot | null;
		try { snapshot = await this.plugin.planning.snapshotForPlot(); }
		catch (error) { if (generation === this.generation) container.createEl('p', { text: error instanceof Error ? error.message : String(error) }); return null; }
		if (generation !== this.generation) return null;
		if (!snapshot) { container.createEl('p', { cls: 'wa-panel-empty', text: 'The planning canvas is unavailable.' }); return null; }
		const selectionScope = `${snapshot.projectId}\0${snapshot.canvasPath}`;
		if (this.selectionScope && this.selectionScope !== selectionScope) this.releasePin();
		this.selectionScope = selectionScope;
		// A pinned object that no longer exists (deleted, undone) releases the pin.
		if (this.pinnedId && !snapshot.nodes.some(node => node.id === this.pinnedId) && !snapshot.edges.some(edge => edge.id === this.pinnedId))
			this.releasePin();
		this.plugin.planning.graph.update(snapshot);
		const target = this.currentTarget(snapshot);
		if (!target) { container.createEl('p', { cls: 'wa-panel-empty', text: 'Select a scene, card, chapter, or connection in planning.' }); return snapshot; }
		container.dataset.plotContext = JSON.stringify([snapshot.projectId, snapshot.canvasPath, target.object.id, target.object.filePath]);
		this.mode = target.mode;
		const pin = this.pinBar(container, target.object.id, target.mode);
		if (target.mode === 'scene') await this.scene(container, snapshot, target.object, generation);
		else if (target.mode === 'chapter') this.chapter(container, snapshot, target.object, scope.manuscriptRoot);
		else if (target.mode === 'relationship') this.relationship(container, snapshot, target.object);
		else this.card(container, snapshot, target.object);
		const header = container.querySelector('.saga-plot-header');
		header?.insertBefore(pin, header.querySelector('.saga-plot-title'));
		return snapshot;
	}
	private currentTarget(snapshot:PlanningCanvasSnapshot) {
		const paths = this.plugin.analysis.currentPaths();
		const writing = this.plugin.analysis.enabled && paths.length > 0;
		const active = get(activeNotePathStore);
		// With a Canvas as the surface, Plot follows its selection only: the last manuscript note in the
		// active-note store is stale there and would keep a deselected scene on screen.
		const canvasSurface = this.plugin.analysis.activeLeaf?.view.getViewType() === 'canvas';
		const scenePath = writing ? plotScenePath(paths, active, this.plugin.analysis.isManuscript) ?? '' : canvasSurface ? '' : active;
		return plotTarget(snapshot, this.pinnedId, scenePath, writing);
	}
	/** Top of the panel: pin the shown object so selection changes elsewhere do not replace it. */
	private pinBar(parent: HTMLElement, objectId: string, mode: PlotMode): HTMLElement {
		const pinned = this.pinnedId === objectId;
		const noun = mode === 'relationship' ? 'connection' : mode;
		const bar = parent.createDiv(`saga-plot-pinbar${pinned ? ' is-pinned' : ''}`);
		if (pinned) bar.createSpan({ cls: 'saga-plot-pin-status', text: `Pinned ${noun}` });
		const label = pinned ? `Unpin this ${noun}` : `Pin this ${noun} in Plot`;
		const button = bar.createEl('button', { cls: 'saga-plot-pin-toggle', attr: { type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(pinned) } });
		setIcon(button, 'pin');
		button.addEventListener('click', () => { if (pinned) this.releasePin(); else this.pinnedId = objectId; this.schedule(); });
		return bar;
	}
	/** Persistent block below the per-selection inspector; every value is derived from the Plotline index. */
	private storylines(parent: HTMLElement, snapshot: PlanningCanvasSnapshot | null, collapsible = false): void {
		const planning = this.plugin.planning;
		const section = parent.createDiv('saga-plot-section saga-plot-storylines');
		if (collapsible) {
			this.storylinesToggle(section, snapshot);
			if (!this.storylinesExpanded) return;
		} else section.createEl('h4', { text: 'Storylines & focus' });
		if (planning.activeScope) this.structureSummary(section, snapshot);
		if (planning.focus) actionButton(section.createDiv('saga-plot-storylines-actions'), { text: 'Clear focus', icon: 'x', cls: 'saga-plot-focus-clear' })
			.addEventListener('click', () => planning.clearFocus());
		this.projectPlotlines(section);
		this.threads(section, snapshot);
		this.promises(section, snapshot);
	}
	private projectPlotlines(parent: HTMLElement): void {
		const planning = this.plugin.planning;
		const fold = this.disclosure(parent, 'Plotlines', { project: true, count: String(planning.plotlines.length) });
		const section = fold.body, header = fold.heading;
		const folderIssue = planning.projectFolderIssue;
		const focus = planning.focus;
		const actions = header.createDiv('saga-plot-storylines-actions');
		const series = planning.seriesStorylines;
		this.seriesActions(actions, 'plotline', series, !!folderIssue);
		const add = this.quietIconButton(actions, 'plus', 'Create plotline',
			() => openPlotlineCreateModal(this.app, input => planning.createPlotline(input)));
		if (folderIssue) add.disabled = true;
		if (!fold.open) return;
		const list = section.createDiv('saga-plot-storylines-list');
		const membership = planning.plotlineMembership;
		for (const plotline of planning.plotlines) {
			const count = membership.counts.get(plotline.id) ?? 0;
			const row = this.focusRow(list, 'saga-plot-storyline', plotline.name, plotline.summary,
				focus?.kind === 'plotline' && focus.id === plotline.id, () => planning.togglePlotlineFocus(plotline.id));
			const dot = row.createSpan({ cls: `saga-plot-storyline-dot${plotline.color ? '' : ' is-uncolored'}`, attr: { 'aria-hidden': 'true' } });
			if (plotline.color) dot.setCssProps({ '--saga-storyline-color': plotline.color });
			row.createSpan({ cls: 'saga-plot-storyline-name', text: plotline.name });
			row.createSpan({ cls: 'saga-plot-storyline-type', text: plotline.type.trim() });
			row.createSpan({ cls: 'saga-plot-storyline-count', text: String(count), attr: { title: `${count} scene${count === 1 ? '' : 's'}` } });
			this.quietIconButton(row, 'pencil', `Edit ${plotline.name}`,
				() => openPlotlineEditModal(this.app, plotline, values => planning.updatePlotline(plotline.id, plotline.path, values),
					this.plugin.knowledge ? storylineEditorKnowledge(this.plugin, 'plotline', plotline) : undefined));
			this.middleClickOpens(this.quietIconButton(row, 'file-text', `Open ${plotline.name}`, () => this.app.workspace.openLinkText(plotline.path, '', false)), plotline.path);
			this.quietIconButton(row, 'trash-2', `Delete ${plotline.name}`,
				() => openPlotlineDeleteModal(this.app, plotline.name, count, () => planning.deletePlotline(plotline.id, plotline.path)));
			this.seriesLine(row, 'plotline', plotline, series);
			this.knowledgeShortcut(row, 'plotline', plotline);
		}
		if (!planning.plotlines.length && !folderIssue) list.createDiv({ cls: 'saga-plot-storylines-empty', text: 'No plotlines yet.' });
		if (folderIssue) this.contextWarning(section, folderIssue);
		for (const issue of planning.plotlineIssues)
			this.middleClickOpens(this.referenceRow(section, 'Needs attention', issue.message, () => this.app.workspace.openLinkText(issue.path, '', false), issue.path), issue.path);
		this.seriesIssues(section, 'plotline', series);
		// Dangling memberships are never edited away; selecting the scene shows Relink to… / × on its pills.
		for (const scene of membership.dangling) {
			const name = binderCoreTitle(scene.scenePath.split('/').pop() ?? scene.scenePath, false, 'md');
			this.middleClickOpens(this.referenceRow(section, 'Unresolved plotline', `${name} · ${scene.entries.map(plotlineEntryLabel).join(', ')}`,
				() => planning.showSceneInPlanning(scene.scenePath).then(found => found ? undefined : planning.openScene(scene.scenePath)),
				`${scene.scenePath}: ${scene.entries.join(', ')}`), scene.scenePath);
		}
	}
	/** The collapsible heading under a selected item. Collapsed, nothing below it is built; a Focus stays clearable. */
	private storylinesToggle(section: HTMLElement, snapshot: PlanningCanvasSnapshot | null): void {
		const planning = this.plugin.planning, expanded = this.storylinesExpanded;
		const row = section.createDiv('saga-plot-storylines-heading');
		const toggle = row.createEl('button', { cls: `saga-plot-storylines-toggle${expanded ? ' is-open' : ''}`, attr: { type: 'button', 'aria-expanded': String(expanded) } });
		setIcon(toggle.createSpan({ cls: 'saga-plot-storylines-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
		toggle.createSpan({ cls: 'saga-plot-storylines-title', text: 'Storylines & focus' });
		const count = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`;
		if (!expanded) toggle.createSpan({ cls: 'saga-plot-storylines-counts', text: [count(planning.plotlines.length, 'plotline'), count(planning.threads.length, 'thread'),
			...(snapshot ? [count(planning.graph.all().length, 'promise')] : [])].join(' · ') });
		toggle.addEventListener('click', () => { this.storylinesExpanded = !expanded; this.pendingStorylinesFocus = true; this.schedule(); });
		if (!expanded && planning.focus) actionButton(row, { text: 'Clear focus', icon: 'x', cls: 'saga-plot-focus-clear' })
			.addEventListener('click', () => planning.clearFocus());
	}
	/** A Storylines row whose click (or Enter/Space) toggles Canvas Focus; its icon buttons keep their own actions. */
	private focusRow(list: HTMLElement, cls: string, name: string, summary: string, focused: boolean, toggle: () => Promise<void>): HTMLElement {
		const row = list.createDiv({ cls: `${cls}${focused ? ' is-focused' : ''}`, attr: {
			title: summary || name, role: 'button', tabindex: '0', 'aria-pressed': String(focused),
			'aria-label': `${focused ? 'Clear focus on' : 'Focus'} ${name}` } });
		const run = (): void => { void toggle().catch(error => new Notice(error instanceof Error ? error.message : String(error))); };
		row.addEventListener('click', event => {
			// Duck-typed so it also works in a popout window, where instanceof Element fails.
			const origin = event.target as { closest?: (selector: string) => unknown } | null;
			if (!origin?.closest?.('button')) run();
		});
		row.addEventListener('keydown', event => {
			if (event.target !== row || event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault(); if (!event.repeat) run();
		});
		return row;
	}
	/**
	 * Threads: `+` (Create thread), then one row per Thread note (scene count from the participation index,
	 * event count in the tooltip). Row click toggles Thread Focus; icons show its cards one by one, add an
	 * event, edit the note (name, summary, status, color), open it, and delete the Thread. Then problems.
	 * Invalid Thread notes open the note; cards whose Thread has no note in this project are listed per
	 * Thread with an explicit Create thread note action (names from their headers; refused rather than
	 * guessed); scenes whose projection write failed get a Retry. Nothing is adopted.
	 */
	private threads(parent: HTMLElement, snapshot: PlanningCanvasSnapshot | null): void {
		const planning = this.plugin.planning;
		const fold = this.disclosure(parent, 'Threads', { project: true });
		const section = fold.body, header = fold.heading, heading = fold.title;
		const series = planning.seriesStorylines;
		const resolutions = planning.threadResolutions(snapshot);
		// At a glance: how many Threads are still open (resolved here, by a card, or elsewhere in the Series count as resolved).
		if (planning.threads.length) {
			const open = planning.threads.filter(thread => !resolutions.get(thread.id)?.resolved).length;
			heading.createSpan({ cls: `saga-plot-thread-summary${open ? ' is-open' : ' is-resolved'}`,
				text: open ? `${open} unresolved` : 'All resolved', attr: { title: open ? `${open} of ${planning.threads.length} threads unresolved` : 'Every thread is resolved' } });
		}
		const actions = header.createDiv('saga-plot-storylines-actions');
		this.seriesActions(actions, 'thread', series, !!planning.projectFolderIssue);
		const add = this.quietIconButton(actions, 'plus', 'Create thread', () => planning.openThreadDialog('create'));
		if (planning.projectFolderIssue) add.disabled = true;
		if (!fold.open) return;
		const state = snapshot ? threadCanvasState(snapshot, planning.threads) : null;
		const list = section.createDiv('saga-plot-storylines-list');
		const counts = planning.threadSceneCounts, focus = planning.focus;
		for (const thread of planning.threads) {
			const scenes = counts.get(thread.id) ?? 0, events = state?.events.get(thread.id)?.length ?? 0;
			const row = this.focusRow(list, 'saga-plot-storyline saga-plot-thread-row', thread.name, thread.summary,
				focus?.kind === 'thread' && focus.id === thread.id, () => planning.toggleThreadFocus(thread.id));
			row.createSpan({ cls: 'saga-plot-storyline-dot', attr: { 'aria-hidden': 'true' } })
				.setCssProps({ '--saga-storyline-color': thread.color ?? PLANNING_COLORS.thread });
			row.createSpan({ cls: 'saga-plot-storyline-name', text: thread.name });
			const resolution = resolutions.get(thread.id);
			if (resolution) this.threadStatus(row, resolution); else row.createSpan();
			row.createSpan({ cls: 'saga-plot-storyline-count', text: String(scenes), attr: {
				title: `${scenes} scene${scenes === 1 ? '' : 's'} · ${events} event${events === 1 ? '' : 's'}` } });
			const locate = this.quietIconButton(row, 'locate', `Show ${thread.name} cards`, () => planning.showThreadCard(thread.id));
			if (state && !events) locate.disabled = true;
			this.quietIconButton(row, 'plus', `Add ${thread.name} event`, () => planning.openThreadDialog('event', { threadId: thread.id }));
			this.quietIconButton(row, 'pencil', `Edit ${thread.name}`,
				() => openThreadEditModal(this.app, thread, values => planning.updateThread(thread.id, thread.path, values),
					resolution?.byCard ? 'A Resolution card connected to a scene or chapter resolves this thread; remove or change that card to reopen it.' : null,
					this.plugin.knowledge ? storylineEditorKnowledge(this.plugin, 'thread', thread) : undefined));
			this.middleClickOpens(this.quietIconButton(row, 'file-text', `Open ${thread.name}`, () => this.app.workspace.openLinkText(thread.path, '', false)), thread.path);
			this.quietIconButton(row, 'trash-2', `Delete ${thread.name}`,
				() => openThreadDeleteModal(this.app, thread.name, events, scenes, () => planning.deleteThread(thread.id, thread.path)));
			this.seriesLine(row, 'thread', thread, series);
			this.knowledgeShortcut(row, 'thread', thread);
		}
		if (!planning.threads.length) list.createDiv({ cls: 'saga-plot-storylines-empty', text: 'No threads yet.' });
		this.seriesIssues(section, 'thread', series);
		const failed = planning.threadProjectionIssues;
		for (const issue of failed) {
			const name = binderCoreTitle(issue.path.split('/').pop() ?? issue.path, false, 'md');
			this.middleClickOpens(this.referenceRow(section, 'Thread sync failed', `${name} · ${issue.message}`,
				() => planning.showSceneInPlanning(issue.path).then(found => found ? undefined : planning.openScene(issue.path)), issue.path), issue.path);
		}
		if (failed.length) this.button(section.createDiv('saga-plot-thread-actions'), 'Retry thread sync', () => planning.retryThreadProjection(),
			'Write saga-scene-threads again for the scenes listed above.', { icon: 'refresh-cw', accent: true });
		if (!snapshot || !state) return;
		const label = (id: string) => { const node = snapshot.nodes.find(item => item.id === id); return node ? this.name(node) : id; };
		const show = (id: string) => () => planning.showPlanningObject(id);
		for (const issue of planning.threadIssues)
			this.middleClickOpens(this.referenceRow(section, 'Needs attention', issue.message, () => this.app.workspace.openLinkText(issue.path, '', false), issue.path), issue.path);
		for (const id of state.malformedIds) this.referenceRow(section, 'Needs attention', `Malformed Thread metadata · ${label(id)}`, show(id));
		for (const [threadId, nodeIds] of state.orphans) {
			const plan = planOrphanThreadNote(snapshot, nodeIds, name => planning.threadNameTaken(name), planning.threadIdTaken(threadId));
			for (const id of nodeIds) this.referenceRow(section, 'No thread note', plan.ok ? label(id) : `${label(id)} · ${orphanPlanText(plan)}`, show(id));
			const actions = section.createDiv('saga-plot-thread-actions');
			const create = actionButton(actions, { text: plan.ok ? `Create thread note: ${plan.name}` : 'Create thread note', icon: 'file-plus', accent: true,
				title: plan.ok ? `Create ${plan.name} in the project's Threads folder for these cards.` : 'Fix the Thread cards listed above first.' });
			create.disabled = !plan.ok;
			create.addEventListener('click', () => { void planning.createThreadNoteForCards(threadId).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
		}
	}
	/**
	 * Promises & payoffs: every Promise card with its location, its Payoff and its derived state, read from the
	 * graph the panel already keeps for this snapshot. Relationships the graph flags sit apart under Needs attention,
	 * and the filter only narrows the plain list, so a problem never hides.
	 */
	private promises(parent: HTMLElement, snapshot: PlanningCanvasSnapshot | null): void {
		const fold = this.disclosure(parent, 'Promises & payoffs', { project: true, count: snapshot ? String(this.plugin.planning.graph.all().length) : undefined });
		if (!fold.open) return;
		const section = fold.body, header = fold.heading;
		if (!snapshot) { section.createDiv({ cls: 'saga-plot-storylines-empty', text: 'Unavailable until the planning canvas can be read.' }); return; }
		const { promises, problems } = promiseTracking(snapshot, this.plugin.planning.graph.all());
		const summary = promiseSummary(promises), attention = summary.withIssues + problems.length;
		const filter = header.createDiv({ cls: 'saga-plot-promise-filter', attr: { role: 'group', 'aria-label': 'Filter promises' } });
		for (const [id, label] of [['all', 'All'], ['unresolved', 'Unresolved']] as const) {
			const pressed = this.promiseFilter === id;
			filter.createEl('button', { cls: pressed ? 'is-active' : '', text: label, attr: { type: 'button', 'aria-pressed': String(pressed) } })
				.addEventListener('click', () => { this.promiseFilter = id; this.schedule(); });
		}
		section.createDiv({ cls: 'saga-plot-promise-counts', text: [`${summary.promises} total`, `${summary.paidOff} resolved`, `${summary.unresolved} unresolved`,
			...(attention ? [`${attention} need${attention === 1 ? 's' : ''} attention`] : [])].join(' · ') });
		const list = section.createDiv('saga-plot-storylines-list');
		const shown = promises.filter(row => row.status === 'unresolved' || row.status === 'resolved' && this.promiseFilter === 'all');
		for (const row of shown) this.promiseRow(list, row);
		if (!shown.length) list.createDiv({ cls: 'saga-plot-storylines-empty', text: this.promiseFilter === 'all' ? 'No promises yet.' : 'No unresolved promises.' });
		if (!attention) return;
		section.createDiv({ cls: 'saga-plot-promise-attention', text: 'Needs attention' });
		const flagged = section.createDiv('saga-plot-storylines-list');
		for (const row of promises) if (row.status === 'attention') this.promiseRow(flagged, row);
		for (const item of problems) {
			const line = flagged.createDiv('saga-plot-promise-row is-card-problem');
			setIcon(line.createSpan({ cls: 'saga-plot-thread-status is-attention', attr: { title: item.problem, 'aria-label': item.problem, role: 'img' } }), 'alert-triangle');
			this.promiseTarget(line, item, 'saga-plot-promise-name');
			line.createDiv({ cls: 'saga-plot-promise-problem', text: item.problem });
		}
	}
	/**
	 * One Promise: status icon, name (full text in its tooltip), its scene, Show card, Edit title; then a connector and
	 * its Payoff with that Payoff's scene. The row toggles Promise Focus like a Plotline or Thread row, and the links and
	 * icons keep their own actions. Several Payoffs (always flagged) take a row each, and the scenes the graph reports
	 * for them together take their own row, because a scene can't be pinned on one of them.
	 */
	private promiseRow(list: HTMLElement, row: PromiseRow): void {
		const planning = this.plugin.planning, focus = planning.focus;
		const line = this.focusRow(list, 'saga-plot-promise-row', row.name, row.tooltip, focus?.kind === 'promise' && focus.id === row.promiseId, () => planning.togglePromiseFocus(row.promiseId));
		const state = row.status === 'resolved' ? 'Resolved' : row.status === 'unresolved' ? 'Unresolved' : row.problems.join(' · ');
		const status = line.createSpan({ cls: `saga-plot-thread-status is-${row.status === 'resolved' ? 'resolved' : row.status === 'unresolved' ? 'open' : 'attention'}`,
			attr: { title: state, 'aria-label': state, role: 'img' } });
		setIcon(status, row.status === 'resolved' ? 'circle-check' : row.status === 'unresolved' ? 'circle' : 'alert-triangle');
		line.createSpan({ cls: 'saga-plot-promise-name', text: row.name });
		this.promiseScenes(line, row.introductions, 'No scene');
		this.quietIconButton(line, 'locate', `Show ${row.name} card`, () => planning.showPlanningObject(row.promiseId));
		this.quietIconButton(line, 'pencil', `Edit title of ${row.name}`,
			() => openCardTitleModal(this.app, row.title, title => this.plugin.planning.updatePlanningCardTitle(row.promiseId, row.cardId, title)));
		const payoffLine = (build: () => void) => {
			setIcon(line.createSpan({ cls: 'saga-plot-promise-connector', attr: { 'aria-hidden': 'true' } }), 'corner-down-right');
			build();
			line.createSpan(); line.createSpan();
		};
		const single = row.payoffs.length === 1;
		for (const payoff of row.payoffs) payoffLine(() => {
			this.promiseTarget(line, payoff, 'saga-plot-promise-name is-payoff');
			this.promiseScenes(line, single ? row.payoffScenes : [], single ? 'No scene' : '');
		});
		if (!row.payoffs.length) payoffLine(() => {
			line.createSpan({ cls: 'saga-plot-promise-none is-name', text: row.status === 'unresolved' ? 'No payoff yet' : 'No payoff card' });
			line.createSpan();
		});
		if (!single && row.payoffScenes.length) payoffLine(() => {
			line.createSpan({ cls: 'saga-plot-promise-none is-name', text: 'Payoff scenes' });
			this.promiseScenes(line, row.payoffScenes, '');
		});
		if (row.status === 'attention') line.createDiv({ cls: 'saga-plot-promise-problem', text: state });
	}
	/** The right-hand scene column: the first scene as a quiet link; any others stay one `+N` with their names as its tooltip. */
	private promiseScenes(parent: HTMLElement, refs: readonly PromiseRef[], none: string): void {
		const cell = parent.createSpan('saga-plot-promise-scenes');
		const [first, ...rest] = refs;
		if (first) this.promiseTarget(cell, first, 'saga-plot-promise-scene');
		else if (none) cell.createSpan({ cls: 'saga-plot-promise-none', text: none });
		if (rest.length) cell.createSpan({ cls: 'saga-plot-promise-none', text: `+${rest.length}`, attr: { title: rest.map(ref => ref.name).join('\n') } });
	}
	private promiseTarget(parent: HTMLElement, ref: PromiseRef, cls: string): void {
		const button = parent.createEl('button', { cls, text: ref.name, attr: { type: 'button', title: ref.tooltip || ref.name } });
		button.addEventListener('click', () => { void this.plugin.planning.showPlanningObject(ref.nodeId).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
	}
	/** Resolved / unresolved marker: a small icon with the state (and where it was resolved) as its label. */
	private threadStatus(parent: HTMLElement, state: ThreadResolution): void {
		const text = threadResolutionLabel(state);
		const status = parent.createSpan({ cls: `saga-plot-thread-status ${state.resolved ? 'is-resolved' : 'is-open'}`,
			attr: { title: text, 'aria-label': text, role: 'img' } });
		setIcon(status, state.resolved ? 'circle-check' : 'circle');
	}

	/**
	 * Series storyline actions for one kind, shown only for a Series member after the first book: Continue from
	 * earlier project (the normal creation dialog, prefilled from the chosen earlier entity) and Connect existing
	 * (an unconnected local entity joins an earlier storyline). Standalone projects never see it.
	 */
	private seriesActions(actions: HTMLElement, kind: StorylineKind, series: SeriesStorylines | null, blocked: boolean): void {
		const planning = this.plugin.planning;
		const projectId = planning.activeScope?.projectId;
		const position = series?.members.find(member => member.id === projectId)?.position ?? 0;
		if (!series || position < 1) return;
		const noun = kind === 'plotline' ? 'plotline' : 'thread';
		const button = this.quietIconButton(actions, 'link', `Series ${noun}s`, () => {
			const groups = planning.seriesStorylineCandidates(kind);
			const locals = (kind === 'plotline' ? planning.plotlines : planning.threads)
				.filter(record => !record.seriesStorylineId && !record.seriesStorylineMalformed);
			const menu = new Menu();
			menu.addItem(item => item.setTitle('Continue from earlier project').setIcon('git-branch-plus').setDisabled(!groups.length)
				.onClick(() => this.continueFromEarlier(kind, groups)));
			menu.addItem(item => item.setTitle(`Connect existing ${noun}`).setIcon('link').setDisabled(!groups.length || !locals.length)
				.onClick(() => this.connectExisting(kind, groups)));
			const rect = button.getBoundingClientRect();
			menu.showAtPosition({ x: rect.right, y: rect.bottom });
		});
		if (blocked) button.disabled = true;
	}

	private seriesChoices(kind: StorylineKind, groups: readonly SeriesStorylineCandidateGroup[]) {
		const sources = new Map<string, SeriesStorylineSource>();
		// The dialog acts for the project it was opened in; the service refuses if another becomes active meanwhile.
		const targetProjectId = this.plugin.planning.activeScope?.projectId ?? '';
		const choiceGroups = groups.map(group => ({ project: group.project.name, choices: group.candidates.map(candidate => {
			const record = candidate.segment.record;
			const key = `${candidate.segment.projectId}\u0000${record.id}`;
			sources.set(key, { kind, projectId: candidate.segment.projectId, id: record.id, path: record.path, storylineId: record.seriesStorylineId ?? null,
				targetProjectId });
			return { key, name: record.name, detail: kind === 'plotline' ? record.type ?? '' : record.resolved ? 'Resolved' : '', color: record.color,
				chain: candidate.chain && candidate.chain.segments.length > 1 ? candidate.chain.segments.map(segment => segment.projectName).join(' → ') : '' };
		}) }));
		return { sources, groups: choiceGroups, fallbackColor: kind === 'thread' ? PLANNING_COLORS.thread : null };
	}

	private continueFromEarlier(kind: StorylineKind, groups: readonly SeriesStorylineCandidateGroup[]): void {
		const planning = this.plugin.planning;
		const { sources, groups: choices, fallbackColor } = this.seriesChoices(kind, groups);
		const noun = kind === 'plotline' ? 'plotline' : 'thread';
		openSeriesStorylineChooser(this.app, { title: 'Continue from earlier project', submitText: 'Continue', groups: choices, fallbackColor,
			description: `Choose the earlier ${noun} this project continues. A new local ${noun} is created and connected to it.` }, key => {
			const source = sources.get(key);
			const candidate = groups.flatMap(group => group.candidates).find(item => `${item.segment.projectId}\u0000${item.segment.record.id}` === key);
			if (!source || !candidate) throw new Error('That Series storyline changed; choose it again.');
			const record = candidate.segment.record, from = `${record.name} · ${candidate.segment.projectName}`;
			if (kind === 'plotline') openPlotlineCreateModal(this.app, input => planning.continuePlotline(source, input),
				{ name: record.name, type: record.type ?? '', color: record.color, from });
			else void planning.openThreadDialog('create', { continueFrom: source });
		});
	}

	private connectExisting(kind: StorylineKind, groups: readonly SeriesStorylineCandidateGroup[]): void {
		const planning = this.plugin.planning;
		const { sources, groups: choices, fallbackColor } = this.seriesChoices(kind, groups);
		const noun = kind === 'plotline' ? 'plotline' : 'thread';
		const locals: readonly StorylineEntity[] = (kind === 'plotline' ? planning.plotlines : planning.threads)
			.filter(record => !record.seriesStorylineId && !record.seriesStorylineMalformed);
		openSeriesStorylineChooser(this.app, { title: `Connect existing ${noun}`, submitText: 'Connect', groups: choices, fallbackColor,
			description: `Connect a ${noun} of this project to an earlier Series storyline. Its name, scenes and properties stay as they are.`,
			local: { label: `${noun === 'plotline' ? 'Plotline' : 'Thread'} in this project`, options: locals.map(record => ({ key: record.id, name: record.name })) } },
		async (key, localId) => {
			const source = sources.get(key), local = locals.find(record => record.id === localId);
			if (!source || !local) throw new Error('That Series storyline changed; choose it again.');
			await planning.connectSeriesStoryline({ kind, id: local.id, path: local.path, storylineId: null }, source);
		});
	}

	/**
	 * Secondary line under a connected local row: the chain's books in Series order, this book emphasized, the
	 * others opening their own note (middle-click: new tab) without switching project, then Disconnect.
	 */
	private seriesLine(row: HTMLElement, kind: StorylineKind, record: StorylineEntity, series: SeriesStorylines | null): void {
		if (!series || !record.seriesStorylineId) return;
		const planning = this.plugin.planning;
		const projectId = planning.activeScope?.projectId;
		const chain = storylineChainOf(series, kind, record);
		if (!chain) return;
		const line = row.createDiv({ cls: 'saga-plot-storyline-series', attr: { 'aria-label': 'Series storyline' } });
		// The row toggles Focus; the continuity line is navigation only.
		line.addEventListener('click', event => event.stopPropagation());
		setIcon(line.createSpan({ cls: 'saga-plot-storyline-series-icon', attr: { 'aria-hidden': 'true' } }), 'link');
		const path = line.createSpan('saga-plot-storyline-series-path');
		if (chain.segments.length === 1) path.createSpan({ cls: 'saga-plot-storyline-series-note', text: 'No other book continues it yet' });
		else chain.segments.forEach((segment, index) => {
			if (index) path.createSpan({ cls: 'saga-plot-storyline-series-arrow', text: '→', attr: { 'aria-hidden': 'true' } });
			const label = segment.record.name === record.name ? segment.projectName : `${segment.projectName} (${segment.record.name})`;
			if (segment.projectId === projectId && segment.record.id === record.id) {
				path.createSpan({ cls: 'saga-plot-storyline-series-current', text: segment.projectName, attr: { title: `${segment.record.name} · this project` } });
				return;
			}
			const link = path.createEl('button', { cls: 'saga-plot-storyline-series-link', text: label, attr: { type: 'button',
				title: `Open ${segment.record.name} (${segment.projectName})` } });
			link.addEventListener('click', () => { void this.app.workspace.openLinkText(segment.record.path, '', false); });
			this.middleClickOpens(link, segment.record.path);
		});
		const conflicts = chain.conflictProjectIds.map(id => series.members.find(member => member.id === id)?.name ?? id);
		if (conflicts.length) line.createSpan({ cls: 'saga-plot-storyline-series-warning', text: `Conflict in ${conflicts.join(', ')}`,
			attr: { title: 'More than one entity in that book carries this Series storyline. Disconnect the extra one.' } });
		const noun = kind === 'plotline' ? 'plotline' : 'thread';
		this.quietIconButton(line, 'unlink', `Disconnect ${record.name} from Series storyline`, () => openSeriesStorylineDisconnectModal(this.app, record.name, noun,
			() => planning.disconnectSeriesStoryline({ kind, id: record.id, path: record.path, storylineId: record.seriesStorylineId ?? null })));
	}

	/** This project's malformed or conflicting continuity (opens the note), and member folders left out of the Series. */
	private seriesIssues(section: HTMLElement, kind: StorylineKind, series: SeriesStorylines | null): void {
		if (!series) return;
		const projectId = this.plugin.planning.activeScope?.projectId;
		for (const issue of series.issues) {
			if (issue.kind === null) { if (kind === 'plotline' && issue.projectId !== projectId) this.contextWarning(section, issue.message); continue; }
			if (issue.kind !== kind || issue.projectId !== projectId || !issue.path) continue;
			const path = issue.path;
			this.middleClickOpens(this.referenceRow(section, 'Needs attention', issue.message, () => this.app.workspace.openLinkText(path, '', false), path), path);
		}
	}
	/**
	 * Threads of this scene, derived from direct edges between its card and Thread cards (either
	 * direction). Pills open the Thread note; removing participation stays a native edge deletion.
	 */
	private threadSelector(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject): void {
		const planning = this.plugin.planning;
		const cards = sceneThreadCards(snapshot, node.id);
		const section = this.disclosure(parent, 'Threads', { count: String(cards.length), expanded: cards.length > 0 }).body;
		section.classList.add('saga-plot-threads');
		const values = section.createDiv('saga-plot-plotline-values');
		const byThread = new Map<string, { card: PlanningCanvasObject; marker: ThreadEventMarker }[]>();
		for (const card of cards) {
			const marker = readSagaCanvasMetadata(card.data);
			if (marker?.kind === 'thread-event') byThread.set(marker.threadId, [...byThread.get(marker.threadId) ?? [], { card, marker }]);
		}
		const resolutions = cards.length ? planning.threadResolutions(snapshot) : null;
		for (const [threadId, events] of byThread) {
			const thread = planning.threads.find(item => item.id === threadId);
			const roles = events.map(event => threadRoleLabel(event.marker)).join(', ');
			const name = thread?.name ?? threadHeaderName(events[0]!.card.data.text) ?? 'Unknown thread';
			const item = values.createDiv(`saga-plot-lore-item saga-plot-lore-chip saga-plot-plotline-chip saga-plot-thread-chip${thread ? '' : ' is-unresolved'}`);
			item.createSpan({ cls: 'saga-plot-storyline-dot', attr: { 'aria-hidden': 'true' } })
				.setCssProps({ '--saga-storyline-color': thread?.color ?? PLANNING_COLORS.thread });
			const target = this.chipTarget(item, `${name} · ${roles}`, thread ? thread.path : 'This Thread has no note in this project.',
				() => thread ? this.app.workspace.openLinkText(thread.path, '', false) : planning.showPlanningObject(events[0]!.card.id));
			if (thread) this.middleClickOpens(target, thread.path);
			const resolution = resolutions?.get(threadId);
			if (thread && resolution) this.threadStatus(item, resolution);
		}
		const picker = section.createDiv('saga-plot-plotline-picker');
		const add = section.createEl('button', { cls: 'saga-plot-icon-button saga-plot-dashed-add', attr: { type: 'button', title: 'Add thread', 'aria-label': 'Add thread' } });
		setIcon(add, 'plus');
		add.createSpan({ text: 'Add thread' });
		add.addEventListener('click', () => {
			const existing = picker.querySelector<HTMLInputElement>('input.saga-plot-lore-search');
			if (existing) { existing.focus(); return; }
			const input = picker.createEl('input', { cls: 'saga-plot-control saga-plot-lore-search', type: 'search', attr: {
				placeholder: 'Search threads', 'aria-label': 'Search threads', autocomplete: 'off',
			} });
			// A scene can hold several events of one Thread, so every Thread stays listed.
			const candidates = planning.threads.map(thread => ({ title: thread.name, path: thread.path, id: thread.id }));
			this.bindSearch(picker, input, `threads-${node.id}`, candidates, candidate => {
				input.remove();
				void planning.openThreadDialog('event', { threadId: candidate.id, sceneNodeId: node.id });
			}, { label: 'New thread', action: () => {
				input.remove();
				void planning.openThreadDialog('create', { sceneNodeId: node.id });
			} });
			input.focus();
		});
	}
	private row(parent: HTMLElement, label: string, icon?: string, cls = ''): HTMLElement {
		const row = parent.createDiv(cls ? `saga-plot-row ${cls}` : 'saga-plot-row');
		const name = row.createDiv({ cls: 'saga-plot-row-label', text: label });
		if (icon) setIcon(name.createSpan({ prepend: true, attr: { 'aria-hidden': 'true' } }), icon);
		row.setAttribute('role', 'group'); row.setAttribute('aria-label', label);
		return row;
	}
	private button(parent: HTMLElement, label: string, action: () => void | Promise<void>, tooltip = '', style: { icon?: string; accent?: boolean } = {}): void {
		const button = actionButton(parent, { text: label, title: tooltip, ...style });
		button.addEventListener('click', () => { void Promise.resolve().then(action).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
	}
	private iconButton(parent: HTMLElement, icon: string, label: string, action: () => void | Promise<unknown>): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'saga-plot-icon-button', attr: { type: 'button', title: label, 'aria-label': label } });
		setIcon(button, icon);
		button.addEventListener('click', () => { void Promise.resolve().then(action).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
		return button;
	}
	private quietIconButton(parent: HTMLElement, icon: string, label: string, action: () => void | Promise<unknown>): HTMLButtonElement {
		const button = this.iconButton(parent, icon, label, action);
		button.classList.add('saga-plot-quiet-icon');
		return button;
	}
	/** The context heading, its icon row and the title below them. Returns the icon row; `renderContent` adds the pin. */
	private heading(parent: HTMLElement, title: string, name: string, tooltip = '', rename?: { kind: 'chapter' | 'scene'; path: string }): HTMLElement {
		const header = parent.createDiv('saga-plot-header');
		header.createDiv({ cls: 'saga-plot-kind', text: title });
		const actions = createHeaderActions(header);
		const heading = header.createEl('h3', { cls: 'saga-plot-title', text: rename ? '' : name, ...(tooltip ? { attr: { title: tooltip } } : {}) });
		if (rename) {
			const button = heading.createEl('button', { cls: 'saga-plot-rename-title', text: name,
				attr: { type: 'button', title: `Double-click to rename ${rename.kind}`, 'aria-label': `Rename ${rename.kind}: ${name}` } });
			const open = () => openBinderRename(this.plugin, rename.path, rename.kind === 'chapter' ? TFolder : TFile);
			button.addEventListener('dblclick', open);
			// Keyboard and assistive technology activate the button with a zero-detail click.
			button.addEventListener('click', event => { if (event.detail === 0) open(); });
		}
		return actions;
	}
	private disclosure(parent: HTMLElement, label: string, options: { project?: boolean; count?: string; expanded?: boolean } = {}) {
		const key = `${options.project ? 'project' : this.mode}:${label}`;
		const open = this.folds.get(key) ?? options.expanded ?? true;
		const section = parent.createEl('details', { cls: 'saga-plot-section saga-plot-fold' });
		section.open = open;
		const heading = section.createEl('summary', { cls: 'saga-plot-fold-heading', attr: { 'data-plot-focus': key } });
		setIcon(heading.createSpan({ cls: 'saga-plot-storylines-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
		const title = heading.createEl('h4', { text: label, cls: options.project ? 'saga-plot-storylines-label' : '' });
		if (options.count) heading.createSpan({ cls: 'saga-plot-fold-count', text: options.count });
		const body = section.createDiv('saga-plot-fold-body');
		section.addEventListener('toggle', () => {
			if (!section.isConnected || section.open === (this.folds.get(key) ?? options.expanded ?? true)) return;
			this.folds.set(key, section.open);
			this.schedule();
		});
		return { body, heading, title, open };
	}
	private section(parent: HTMLElement, label: string): HTMLElement {
		return this.disclosure(parent, label).body;
	}
	private menuButton(parent: HTMLElement, label: string, action: (menu: Menu) => void, showLabel = true): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'saga-plot-icon-button', attr: { type: 'button', title: label, 'aria-label': label } });
		setIcon(button, 'plus');
		if (showLabel && label.startsWith('Add ')) button.createSpan({ text: label });
		return this.opensMenu(button, action);
	}
	/** Opens the menu `action` builds below the button. */
	private opensMenu(button: HTMLButtonElement, action: (menu: Menu) => void): HTMLButtonElement {
		button.addEventListener('click', () => { try { const menu = new Menu(); action(menu); const rect = button.getBoundingClientRect(); menu.showAtPosition({ x: rect.right, y: rect.bottom }); }
			catch (error) { new Notice(error instanceof Error ? error.message : String(error)); } });
		return button;
	}
	/** A labelled card action in the flat action family; `accent` marks the card's one contextual primary (D-04). */
	private action(parent: HTMLElement, icon: string, label: string, run: () => void | Promise<unknown>, accent = false): HTMLButtonElement {
		const button = actionButton(parent, { text: label, icon, accent, cls: 'saga-plot-text-action' });
		button.addEventListener('click', () => { void Promise.resolve().then(run).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
		return button;
	}

	private structureSummary(parent: HTMLElement, snapshot: PlanningCanvasSnapshot | null): void {
		const planning = this.plugin.planning;
		const scope = planning.activeScope;
		if (!scope) return;
		const fold = this.disclosure(parent, 'Story structure', { project: true });
		if (!fold.open) return;
		const id = planning.activeStoryStructure();
		const definition = id && planning.resolveActiveStructure(id);
		if (definition) this.row(fold.body, 'Framework').createSpan({ cls: 'saga-plot-framework', text: definition.name });
		if (!definition || !snapshot) {
			fold.body.createDiv({ cls: 'saga-plot-empty', text: !definition ? 'No framework selected.' : 'Planning Canvas unavailable.' });
		} else {
			const inventory = beatInventory(snapshot, definition, scope.manuscriptRoot, planning.resolveActiveStructure);
			const c = inventory.counts, facts = fold.body.createDiv('saga-plot-structure-facts');
			const fact = (icon: string, label: string, tone: string) => {
				const item = facts.createSpan({ cls: tone });
				setIcon(item.createSpan({ attr: { 'aria-hidden': 'true' } }), icon);
				item.createSpan({ text: label });
			};
			fact('circle-check', `Developed ${c.developed}/${c.expected}`, 'is-progress');
			fact('link', `Assigned ${c.assigned}/${c.expected}`, 'is-progress');
			fact('circle-minus', `${c.omitted} omitted`, '');
			fact('triangle-alert', `${c.missing} missing`, c.missing ? 'is-warning' : '');
			if (c.conflicts || inventory.unresolved.length) fact('triangle-alert', `${c.conflicts} conflicting · ${inventory.unresolved.length} unresolved`, 'is-warning');
			renderBeatStrip(fold.body, definition);
		}
		const actions = fold.body.createDiv('saga-plot-beat-actions');
		this.action(actions, 'layers', 'Open Beat Sheet', () => planning.openBeatSheet(), true);
		const available = planning.baseAvailable('story-structure');
		const existing = available ? planning.existingStoryStructureBase() : null;
		const pacing = this.action(actions, 'chart-no-axes-column', available && !existing ? 'Create Pacing Base' : 'Pacing', async () => {
			try { await planning.openStoryStructureBase(scope.projectId, existing); }
			finally { this.schedule(); }
		});
		pacing.disabled = !available;
		if (!available) fold.body.createDiv({ cls: 'saga-plot-property-note', text: 'Enable Bases to open Pacing.' });
	}

	private beatRef(snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject, beat: PlotPointBeat) {
		const marker = readSagaCanvasMetadata(node.data);
		if (marker?.kind !== 'planning-card') throw new Error('The beat card changed.');
		return { projectId: snapshot.projectId, canvasPath: snapshot.canvasPath, nodeId: node.id, cardId: marker.cardId, structure: beat.structure, subtype: beat.subtype };
	}
	private connectBeat(snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject, beat: PlotPointBeat, target: PlanningCanvasObject) {
		const planning = this.plugin.planning;
		this.assertScope(snapshot.projectId, snapshot.canvasPath);
		if (target.type === 'group' && !chapterFolder(target, planning.activeScope?.manuscriptRoot ?? ''))
			return planning.connectPlanningEdge(node.id, target.id);
		return planning.assignBeat(this.beatRef(snapshot, node, beat), [target.id]);
	}

	private assignedPoints(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject, kind: 'scene' | 'chapter',
		connected: readonly PlotPointPillEntry[], fromScenes: readonly ChapterScenePoint[] = []): void {
		const fold = this.disclosure(parent, 'Plot points', { count: String(new Set([...connected, ...fromScenes].map(point => point.node.id)).size) });
		if (!fold.open) return;
		const points = fold.body;
		this.plotPointRows(points, snapshot, node, kind, connected);
		const add = this.menuButton(points, 'Add plot point', menu => {
			const available = snapshot.nodes.map(item => ({ item, point: plotPoint(item, this.plugin.planning.resolveActiveStructure) })).filter((entry): entry is { item: PlanningCanvasObject; point: PlotPointBeat } => !!entry.point
				&& !entry.point.storedOnly && entry.point.structure === this.plugin.planning.activeStoryStructure()
				// An inherited-only beat can still be assigned directly; the Chapter keeps supplying it either way.
				&& !connected.some(current => current.node.id === entry.item.id && current.direct !== false));
			for (const entry of available) menu.addItem(item => item.setTitle(entry.point.label).setIcon('plus').onClick(() =>
				void this.connectBeat(snapshot, entry.item, entry.point, node).catch(error => new Notice(error instanceof Error ? error.message : String(error)))));
			if (kind !== 'scene') return;
			menu.addItem(item => item.setTitle('Create missing plot-point cards in planning').setIcon('layout-dashboard').onClick(() => {
				if (!this.plugin.planning.activeStoryStructure()) { this.plugin.planning.openStoryStructurePicker(); return; }
				void this.plugin.planning.createBeatCards().then(() => this.plugin.planning.showPlanningObject(node.id), error => new Notice(error instanceof Error ? error.message : String(error)));
			}));
			menu.addItem(item => item.setTitle('Story Structure Library').setIcon('list-restart').onClick(() => this.plugin.planning.openStoryStructurePicker()));
		});
		add.className += ' saga-plot-dashed-add';
		if (!fromScenes.length) return;
		// Context only: the Chapter is not assigned these, and assigning one hands it to every scene in the Chapter.
		points.createDiv({ cls: 'saga-plot-chapter-scene-label saga-plot-source-heading', text: 'From scenes' });
		const planning = this.plugin.planning, active = planning.activeStoryStructure();
		for (const point of fromScenes) this.sourceRow(points, { label: beatAssignmentLabel(point.beat, active), color: plotPointColor(point.beat.index, point.beat.count) ?? null,
			scenes: point.scenes, open: () => point.beat.storedOnly || point.beat.structure !== active ? planning.showPlanningObject(point.node.id) : planning.openBeatSheet(point.node.id) });
	}

	/** One storyline value a Chapter holds: its pill, then a quiet indented list of the scenes it comes from (the whole Chapter first). Read-only. */
	private sourceRow(parent: HTMLElement, entry: { label: string; color: string | null; scenes: readonly PlanningCanvasObject[]; own?: boolean; tooltip?: string;
		notePath?: string; unresolved?: boolean; open: () => void | Promise<unknown> }): HTMLElement {
		const row = parent.createDiv({ cls: 'saga-plot-source-row', attr: { role: 'group', 'aria-label': entry.label } });
		const item = row.createDiv(`saga-plot-lore-item saga-plot-lore-chip saga-plot-plotline-chip${entry.unresolved ? ' is-unresolved' : ''}`);
		const dot = item.createSpan({ cls: `saga-plot-storyline-dot${entry.color ? '' : ' is-uncolored'}`, attr: { 'aria-hidden': 'true' } });
		if (entry.color) dot.setCssProps({ '--saga-storyline-color': entry.color });
		const target = this.chipTarget(item, entry.label, entry.tooltip ?? entry.label, entry.open);
		if (entry.notePath) this.middleClickOpens(target, entry.notePath);
		const sources = row.createDiv('saga-plot-source-scenes');
		if (entry.own) {
			const own = sources.createDiv('saga-plot-source-scene');
			setIcon(own.createSpan({ cls: 'saga-plot-object-icon', attr: { 'aria-hidden': 'true' } }), 'layers');
			own.createSpan({ text: 'Whole chapter' });
		}
		for (const scene of entry.scenes) {
			const link = sources.createEl('button', { cls: 'saga-plot-source-scene', attr: { type: 'button', title: planningDisplayName(scene).tooltip } });
			setIcon(link.createSpan({ cls: 'saga-plot-object-icon', attr: { 'aria-hidden': 'true' } }), 'file-text');
			link.createSpan({ text: scene.filePath ? binderCoreTitle(scene.filePath.split('/').pop() ?? '', false, 'md') : this.name(scene) });
			link.addEventListener('click', () => { void this.plugin.planning.openScene(scene.filePath ?? '').catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
			if (scene.filePath) this.middleClickOpens(link, scene.filePath);
		}
		return item;
	}

	private plotPointRows(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, target: PlanningCanvasObject, targetLabel: string,
		points: readonly PlotPointPillEntry[]): void {
		if (!points.length) return;
		const planning = this.plugin.planning, active = planning.activeStoryStructure();
		const context = JSON.stringify([snapshot.projectId, snapshot.canvasPath, target.id]);
		const previous = this.selectedPoint;
		const selected = previous?.context === context && (previous.id === null || points.some(point => point.node.id === previous.id))
			? previous.id : points[0]!.node.id;
		const choose = (id: string, open: boolean) => {
			this.selectedPoint = { context, id: open ? id : null };
			this.focusAfterRender = 'point:' + id;
			this.schedule();
		};
		const pills = parent.createDiv('saga-plot-assigned-points');
		for (const { node, beat, label, direct, chapters = [] } of points) {
			const isSelected = selected === node.id, shown = beatAssignmentLabel(beat, active);
			const pill = pills.createDiv({ cls: `saga-plot-beat-pill${isSelected ? ' is-selected' : ''}${beat.storedOnly || active !== beat.structure ? ' is-inactive' : ''}${direct === false ? ' is-inherited' : ''}` });
			pill.setCssProps({ '--saga-plot-semantic-color': plotPointColor(beat.index, beat.count)! });
			const open = pill.createEl('button', { cls: 'saga-plot-point-choice', attr: { type: 'button', 'aria-expanded': String(isSelected), 'data-plot-focus': 'point:' + node.id } });
			if (chapters.length) open.setAttribute('title', scenePlotPointTitle({ direct: direct !== false, chapters }, shown));
			setIcon(open.createSpan({ cls: 'saga-plot-point-glyph' }), isSelected ? 'circle-dot' : 'circle');
			open.createSpan({ text: shown });
			open.addEventListener('click', () => choose(node.id, !isSelected));
			// Only a direct edge can be removed here; an inherited beat belongs to its Chapter's connection.
			const edge = snapshot.edges.find(item => item.data.fromNode === node.id && item.data.toNode === target.id);
			if (edge) this.quietIconButton(pill, 'x', `Remove ${label} from this ${targetLabel}${chapters.length ? ` (${inheritingChapterNames(chapters)} still supplies it)` : ''}`,
				async () => {
					this.assertScope(snapshot.projectId, snapshot.canvasPath);
					if (beat.storedOnly || beat.structure !== active) planning.disconnectPlanningEdge(edge.id, node.id, target.id);
					else await planning.unassignBeat(this.beatRef(snapshot, node, beat), target.id, snapshot.edges
						.filter(item => item.data.fromNode === node.id && item.data.toNode === target.id).map(item => item.id));
				});
		}
		const point = points.find(item => item.node.id === selected);
		if (!point) return;
		const { node, beat, chapters = [] } = point;
		const card = parent.createDiv('saga-plot-beat-preview');
		card.setCssProps({ '--saga-plot-semantic-color': plotPointColor(beat.index, beat.count)! });
		const heading = card.createDiv('saga-plot-beat-heading');
		setIcon(heading.createSpan({ cls: 'saga-plot-point-glyph' }), 'circle-dot');
		heading.createEl('strong', { text: beat.label });
		heading.createSpan({ cls: 'saga-story-pill', text: beat.structureName ?? planning.resolveActiveStructure(beat.structure)?.name ?? 'Inactive structure' });
		this.quietIconButton(heading, 'chevron-up', 'Collapse beat details', () => choose(node.id, false));
		const synopsis = beatText(typeof node.data.text === 'string' ? node.data.text : '', beat.label).synopsis;
		this.row(card, 'Synopsis').createSpan({ cls: 'saga-plot-synopsis-preview', text: synopsis || 'No synopsis yet.' });
		if (chapters.length) this.row(card, point.direct === false ? 'From chapter' : 'Also from chapter').createSpan({ text: inheritingChapterNames(chapters) });
		if (beat.purpose) this.row(card, 'Narrative purpose').createSpan({ text: beat.purpose });
		const placement = card.createDiv('saga-plot-beat-placement');
		this.row(placement, 'Suggested placement', 'calendar').createSpan({ text: placementLabel(beat) ?? beat.placementNote ?? 'Unspecified' });
		this.row(placement, 'Personal target', 'locate').createSpan({ text: formatBeatTarget(beatCardPlanning(readSagaCanvasMetadata(node.data)).target) || 'Unset' });
		const actions = card.createDiv('saga-plot-beat-actions');
		this.action(actions, 'layers', 'Open Beat Sheet', () => planning.openBeatSheet(node.id), true);
		this.iconButton(actions, 'crosshair', 'Show on Canvas', () => planning.showPlanningObject(node.id));
	}
	/** A placeholder the shared shortcut reader fills with **Knowledge · N** when the storyline (or its Series chain) has items. */
	private knowledgeShortcut(row: HTMLElement, kind: StorylineKind, record: StorylineEntity): void {
		if (!this.plugin.knowledge || !record.knowledge?.ids.length && !record.seriesStorylineId) return;
		const slot = row.createSpan('saga-knowledge-shortcut');
		slot.dataset.knowledgeStoryline = record.path; slot.dataset.kind = kind;
	}
	/**
	 * Scene details' Knowledge fold, after Plot context and collapsed by default. Closed, it reads nothing; open, the panel
	 * shows this Scene's direct acquisitions, its reader revelations and items related through its Plotlines and Thread
	 * cards. POV and listed characters are suggestions only. A retargeted panel refuses an open dialog's save.
	 */
	private knowledgeFold(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject, file: TFile, fields: Record<string, unknown>): void {
		if (!this.plugin.knowledge) return;
		const fold = this.disclosure(parent, 'Knowledge', { expanded: false });
		if (!fold.open) return;
		const planning = this.plugin.planning, path = file.path;
		const storylines = planning.scenePlotlineIds(path).flatMap(id => planning.plotlines.filter(plotline => plotline.id === id).map(plotline => plotline.path));
		for (const card of sceneThreadCards(snapshot, node.id)) {
			const thread = readSagaCanvasMetadata(card.data);
			const record = thread?.kind === 'thread-event' ? planning.threads.find(item => item.id === thread.threadId) : undefined;
			if (record) storylines.push(record.path);
		}
		const pov = typeof fields.pov === 'string' ? fields.pov : '';
		const characters: unknown[] = Array.isArray(fields.characters) ? fields.characters : [];
		const suggested = [pov, ...characters].flatMap(ref => {
			const link = typeof ref === 'string' ? parsePlotlineEntry(ref)?.target ?? ref : null;
			const target = link ? this.app.metadataCache.getFirstLinkpathDest(link, path) : null;
			return target ? [target.path] : [];
		});
		this.knowledgePanel.place(fold.body, { kind: 'scene', projectId: snapshot.projectId, file, suggested, pov: pov ? plotlineEntryLabel(pov) : undefined,
			storylines: [...new Set(storylines)], current: () => !this.closed && this.currentTarget(snapshot)?.object.id === node.id });
	}
	private async scene(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject, generation: number): Promise<void> {
		const path = node.filePath; if (!path) return;
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) { parent.createEl('p', { text: 'Scene file is unavailable.' }); return; }
		let fields: Awaited<ReturnType<typeof this.plugin.planning.sceneFields>>;
		const loreTypes = this.plugin.getActiveLoreTypeProperties();
		try { fields = await this.plugin.planning.sceneFields(path, loreTypes.map(entry => entry.property)); }
		catch (error) { if (generation === this.generation) parent.createEl('p', { text: error instanceof Error ? error.message : String(error) }); return; }
		if (generation !== this.generation) return;
		const actions = this.heading(parent, 'Scene details', binderCoreTitle(file.name, false, 'md'), '', { kind: 'scene', path });
		this.middleClickOpens(this.iconButton(actions, 'file-search', 'Open scene in manuscript', () => this.plugin.planning.openScene(path)), path);
		this.iconButton(actions, 'crosshair', 'Show scene in Planning', () => this.plugin.planning.showPlanningObject(node.id).then(() => undefined));
		const summary = this.section(parent, 'Summary');
		const narrative = this.section(parent, 'Narrative fields');
		const marker = readSagaCanvasMetadata(node.data);
		for (const [field, label] of SCENE_TEXT_FIELDS) {
			// Goal, Conflict and Outcome get the narrative label/value budget (D-01).
			const fieldRow = field === 'summary' ? summary : this.row(narrative, label, undefined, 'saga-plot-narrative-row');
			const input = this.multilineControl(fieldRow, path, field, label, fields[field] as string);
			if (marker?.kind === 'scene' && !marker.pendingCopyOf && !marker.pendingDelete) {
				input.setAttribute('data-plot-height-key', `saga:plot-height:${JSON.stringify([snapshot.projectId, marker.sceneId, field])}`);
			}
		}
		this.tensionControl(narrative, path, fields.tension ?? null, fields.tensionRaw ?? null);
		const loreFold = this.disclosure(parent, 'POV & Lore');
		if (loreFold.open) {
			const loreSection = loreFold.body;
			this.loreSelector(loreSection, 'POV character', path, 'pov', fields.pov, true, 'character');
			const lore = loreSection.createDiv('saga-plot-lore-rows');
			this.loreSelector(lore, 'Characters', path, 'characters', fields.characters, false, 'character');
			this.loreSelector(lore, 'Locations', path, 'locations', fields.locations, false, 'location');
			this.loreTypeSections(lore, path, loreTypes, fields.loreAssignments, fields.lore as string[]);
			const resolved = this.app.metadataCache.resolvedLinks?.[path] ?? {};
			const explicit = new Set([...(fields.characters as string[]), ...(fields.locations as string[]),
				...(fields.lore as string[]), ...Object.values(fields.loreAssignments).flat(), fields.pov as string]);
			const derived = Object.keys(resolved).flatMap(target => {
				if (explicit.has(`[[${target}]]`) || explicit.has(target)) return [];
				const note = this.plugin.loreIndex.get(target);
				return note ? [note] : [];
			});
			if (derived.length) {
				const linked = this.disclosure(lore, 'Also linked in scene', { count: String(derived.length), expanded: false });
				if (linked.open) {
					const values = linked.body.createDiv('saga-plot-values');
					for (const note of derived) {
						const chip = values.createDiv('saga-plot-lore-item saga-plot-lore-chip');
						this.middleClickOpens(this.chipTarget(chip, note.title, note.path, () => this.app.workspace.openLinkText(note.path, path, false)), note.path, path);
					}
				}
			}
		}
		const connected = scenePlotPoints(snapshot, node.id, path, this.plugin.planning.activeScope?.manuscriptRoot ?? '', this.plugin.planning.resolveActiveStructure);
		this.assignedPoints(parent, snapshot, node, 'scene', connected);
		const contextFold = this.disclosure(parent, 'Plot context');
		if (!contextFold.open) { this.knowledgeFold(parent, snapshot, node, file, fields); return; }
		const context = contextFold.body;
		this.plotContext(context, snapshot, node);
		// Outermost first, as the folders nest: an Act above its Chapter.
		for (const group of [...containingGroups(snapshot, node.id)].reverse()) {
			const marker = readSagaCanvasMetadata(group.data);
			const row = this.referenceRow(context, marker?.kind === 'chapter-group' ? 'Chapter' : marker?.kind === 'act-group' ? 'Act' : 'Group', typeof group.data.label === 'string' ? group.data.label : 'Untitled',
				() => this.plugin.planning.showPlanningObject(group.id));
			if (marker?.kind === 'chapter-group') row.classList.add('saga-plot-context-chapter');
			if (marker?.kind === 'act-group') row.classList.add('saga-plot-context-act');
		}
		const edges = snapshot.edges.filter(edge => edge.data.fromNode === node.id || edge.data.toNode === node.id);
		for (const edge of edges) {
			if (connected.some(point => point.direct && point.node.id === edge.data.fromNode)) continue;
			const otherId = edge.data.fromNode === node.id ? edge.data.toNode : edge.data.fromNode;
			if (typeof otherId !== 'string') {
				context.createDiv({ cls: 'saga-plot-context-status', text: 'Broken endpoint: Canvas connection has an invalid endpoint.' });
				continue;
			}
			const other = snapshot.nodes.find(item => item.id === otherId);
			// Thread cards have their own Threads section.
			if (other && readSagaCanvasMetadata(other.data)?.kind === 'thread-event') continue;
			if (other && !this.isPromiseOrPayoff(other)) this.referenceRow(context, beatCardState(other.data, null) ? 'Connected plot point' : 'Connected idea', this.name(other),
				() => this.plugin.planning.showPlanningObject(other.id), planningDisplayName(other).tooltip);
			else if (!other) {
				this.referenceRow(context, 'Broken endpoint', `Missing object (${otherId})`, () => this.plugin.planning.showPlanningObject(otherId));
				context.createDiv({ cls: 'saga-plot-context-status', text: 'Broken endpoint' });
			}
		}
		this.plotlineSelector(context, path, fields.plotlines as string[]);
		this.threadSelector(context, snapshot, node);
		this.knowledgeFold(parent, snapshot, node, file, fields);
	}
	/**
	 * `saga-scene-tension` as a Low → High slider (1–10). Unset shows a dimmed slider; the value is written
	 * on release (`change`), never while dragging, through the one scene-metadata write path. `×` removes it.
	 */
	private tensionControl(parent: HTMLElement, path: string, value: number | null, raw: unknown): void {
		// Own row layout (not the two-column grid): the label holds the value, so the slider gets the full width.
		const row = parent.createDiv({ cls: `saga-plot-tension-row${value === null ? ' is-unset' : ''}`, attr: { role: 'group', 'aria-label': 'Tension' } });
		const label = row.createDiv({ cls: 'saga-plot-tension-label' });
		label.createSpan({ cls: 'saga-plot-row-label', text: 'Tension' });
		const shown = label.createSpan({ cls: 'saga-plot-tension-value', text: value === null ? 'Not set' : String(value) });
		const control = row.createDiv({ cls: 'saga-plot-tension' });
		control.createSpan({ cls: 'saga-plot-tension-end', text: 'Low', attr: { 'aria-hidden': 'true' } });
		const input = control.createEl('input', { cls: 'saga-plot-tension-slider', type: 'range', attr: {
			min: String(SCENE_TENSION_MIN), max: String(SCENE_TENSION_MAX), step: '1', 'aria-label': 'Scene tension, low to high',
		} });
		input.value = String(value ?? Math.round((SCENE_TENSION_MIN + SCENE_TENSION_MAX) / 2));
		control.createSpan({ cls: 'saga-plot-tension-end', text: 'High', attr: { 'aria-hidden': 'true' } });
		if (value === null) input.setAttribute('aria-valuetext', 'Not set');
		input.addEventListener('input', () => { shown.setText(input.value); row.classList.remove('is-unset'); input.removeAttribute('aria-valuetext'); });
		let committed = false;
		const commit = () => { committed = true; void this.plugin.planning.updateSceneField(path, 'tension', Number(input.value))
			.catch(error => new Notice(error instanceof Error ? error.message : String(error))); };
		input.addEventListener('change', commit);
		// An unset slider already rests on the middle value, so clicking it there fires no `change`.
		input.addEventListener('click', () => { if (value === null && !committed) commit(); });
		if (value !== null) this.quietIconButton(control, 'x', 'Clear tension', () => this.plugin.planning.updateSceneField(path, 'tension', null));
		const invalid = value === null && raw !== null && raw !== '' ? (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : JSON.stringify(raw)) : '';
		if (invalid) row.createDiv({ cls: 'saga-plot-tension-note', text: `Stored value ${invalid} is not a whole number from 1 to 10; setting the slider replaces it.` });
	}
	/**
	 * Saves on change. A refused or failed save keeps the text in the session registry for this project, target and
	 * field (D-10), so it survives re-renders, panel swaps and retargets. While it is kept, leaving the field writes
	 * nothing: **Save my text** retries through `save` against the saved value shown, **Use saved text** discards it.
	 * A draft written for a note since replaced at the same path is shown read-only with **Discard**.
	 * `commitOn` replaces the native `change` event for a field that decides itself when its value is final.
	 */
	private bindText(input: HTMLTextAreaElement | HTMLInputElement, parent: HTMLElement, target: DraftTarget, stored: string, save: (value: string) => void | Promise<void>,
		identity: { file?: object; context?: Readonly<Record<string, string>> } = {},
		commitOn: (run: () => void) => void = run => input.addEventListener('change', run)): void {
		const key = draftKey(target), kept = sessionDrafts.get(target);
		if (kept?.file !== undefined && identity.file !== undefined && kept.file !== identity.file) {
			// The field edits this note only once the earlier note's draft is gone, so it can never receive that text.
			input.value = stored; input.disabled = true;
			const recovery = parent.createDiv('saga-plot-draft-recovery');
			this.contextWarning(recovery, 'Your unsaved text was written for an earlier note at this path, so it cannot be saved here. Discard it to edit this field.');
			const text = recovery.createEl('textarea', { cls: 'saga-plot-control saga-plot-wide-control', attr: { readonly: '', 'aria-label': 'Unsaved text' } });
			text.value = kept.value;
			this.button(recovery, DRAFT_DISCARD_LABEL, () => { sessionDrafts.discard(target); this.schedule(); }, '', { icon: 'x' });
			return;
		}
		input.value = kept?.value ?? this.drafts.get(key) ?? stored;
		input.addEventListener('input', () => { if (sessionDrafts.edit(target, input.value) === null) this.drafts.set(key, input.value); });
		const commit = async (retry: boolean) => {
			const value = input.value;
			const attempt = retry ? sessionDrafts.edit(target, value) ?? undefined : undefined;
			if (!retry) this.drafts.set(key, value);
			try {
				await save(value);
				if (attempt !== undefined) sessionDrafts.resolve(target, attempt);
				else if (this.drafts.get(key) === value) this.drafts.delete(key);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				// Text typed while the save was pending is the draft, not the text that was sent.
				sessionDrafts.refuse(target, retry ? value : this.drafts.get(key) ?? value, stored, message, { attempt, ...identity });
				this.drafts.delete(key);
				new Notice(message);
			}
			this.schedule();
		};
		commitOn(() => { if (!sessionDrafts.get(target)) void commit(false); });
		if (kept) {
			const recovery = parent.createDiv('saga-plot-draft-recovery');
			this.contextWarning(recovery, kept.message);
			recovery.createDiv({ text: `Saved value: ${stored || '(empty)'}` });
			this.button(recovery, DRAFT_SAVE_LABEL, () => commit(true), '', { icon: 'save', accent: true });
			this.button(recovery, DRAFT_USE_SAVED_LABEL, () => { sessionDrafts.discard(target); this.schedule(); }, '', { icon: 'rotate-ccw' });
		}
	}

	private assertScope(projectId: string, canvasPath: string): void {
		const scope = this.plugin.planning.activeScope;
		if (scope?.projectId !== projectId || scope.canvasPath !== canvasPath)
			throw new Error('The active project or Planning Canvas changed. Your text is kept with the original item.');
	}

	private multilineControl(section: HTMLElement, path: string, field: SceneField, label: string, value: string): HTMLTextAreaElement {
		const input = section.createEl('textarea', { cls: 'saga-plot-control saga-plot-wide-control', attr: { 'aria-label': label } });
		const scope = this.plugin.planning.activeScope;
		this.bindText(input, section, { projectId: scope?.projectId ?? '', kind: 'scene', id: path, field }, value, next => {
			if (scope) this.assertScope(scope.projectId, scope.canvasPath);
			return this.plugin.planning.updateSceneField(path, field, next, value);
		}, { file: this.app.vault.getAbstractFileByPath(path) ?? undefined });
		return input;
	}
	private isPromiseOrPayoff(node: PlanningCanvasObject): boolean {
		const marker = readSagaCanvasMetadata(node.data);
		return node.type === 'text' && marker?.kind === 'planning-card' && (marker.type === 'Promise' || marker.type === 'Payoff');
	}
	private plotContext(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, scene: PlanningCanvasObject, showEmpty = true): void {
		const nodesById = new Map(snapshot.nodes.map(node => [node.id, node]));
		const graphRelationships = this.plugin.planning.graph.all();
		const relationships = graphRelationships.filter(item => item.introducingSceneIds.includes(scene.id) || item.payoffSceneIds.includes(scene.id));
		const directIds = new Set(snapshot.edges.flatMap(edge => {
			if (edge.data.fromNode === scene.id && typeof edge.data.toNode === 'string') return [edge.data.toNode];
			if (edge.data.toNode === scene.id && typeof edge.data.fromNode === 'string') return [edge.data.fromNode];
			return [];
		}).filter(id => { const node = nodesById.get(id); return !!node && this.isPromiseOrPayoff(node); }));
		const directCards = [...directIds].map(id => nodesById.get(id)!).sort((a, b) => {
			const rank = (node: PlanningCanvasObject) => {
				const marker = readSagaCanvasMetadata(node.data);
				if (marker?.kind !== 'planning-card') return 4;
				if (marker.type === 'Promise' && relationships.some(item => item.promiseId === node.id && item.introducingSceneIds.includes(scene.id))) return 0;
				if (marker.type === 'Payoff' && relationships.some(item => item.payoffIds.includes(node.id) && item.payoffSceneIds.includes(scene.id))) return 1;
				return marker.type === 'Promise' ? 2 : 3;
			};
			return rank(a) - rank(b) || this.name(a).localeCompare(this.name(b));
		});
		const issuesFor = (relation: typeof graphRelationships[number]) => promiseIssueLabels(relation);
		let shown = 0;
		const shownCounterparts = new Set<string>();
		const primary = directCards[0];
		if (primary) {
			const marker = readSagaCanvasMetadata(primary.data);
			if (marker?.kind === 'planning-card') {
				const isPromise = marker.type === 'Promise';
				const related = relationships.filter(item => isPromise ? item.promiseId === primary.id : item.payoffIds.includes(primary.id));
				const primaryCard = this.primaryContextCard(parent, marker.type ?? 'Plot card', typeof primary.data.text === 'string' ? primary.data.text : '',
					() => this.plugin.planning.showPlanningObject(primary.id));
				if (!related.length) this.contextWarning(primaryCard, isPromise ? 'No payoff connected yet.' : 'No Promise path resolved.');
				for (const relation of related) {
					const issues = issuesFor(relation);
					if (issues.length) this.contextWarning(primaryCard, issues.join(' · '));
					const counterpartIds = isPromise ? relation.payoffIds : [relation.promiseId];
					const sceneIds = (isPromise ? relation.payoffSceneIds : relation.introducingSceneIds).filter(id => id !== scene.id);
					for (const id of counterpartIds) {
						shownCounterparts.add(id);
						const counterpart = nodesById.get(id);
						const destination = sceneIds.map(sceneId => nodesById.get(sceneId)).find((item): item is PlanningCanvasObject => !!item)
							?? counterpart;
						this.reciprocalContextRow(parent, isPromise ? 'Payoff' : 'Promise',
							destination ? this.name(destination) : `Missing object (${id})`,
							destination ? () => this.plugin.planning.showPlanningObject(destination.id) : () => this.plugin.planning.showPlanningObject(id),
							destination ? planningDisplayName(destination).tooltip : '');
					}
					if (!counterpartIds.length) this.contextWarning(primaryCard, isPromise ? 'No payoff connected yet.' : 'No Promise card resolved.');
				}
				shown++;
			}
		}
		for (const card of directCards.slice(1)) {
			if (shownCounterparts.has(card.id)) continue;
			const marker = readSagaCanvasMetadata(card.data);
			const label = marker?.kind === 'planning-card' ? marker.type ?? 'Plot card' : 'Plot card';
			this.referenceRow(parent, label, this.name(card), () => this.plugin.planning.showPlanningObject(card.id), planningDisplayName(card).tooltip);
			shown++;
		}
		for (const relation of relationships.filter(item => !directIds.has(item.promiseId) && !item.payoffIds.some(id => directIds.has(id)))) {
			const promise = nodesById.get(relation.promiseId);
			this.referenceRow(parent, 'Promise', promise ? this.name(promise) : `Missing object (${relation.promiseId})`,
				() => this.plugin.planning.showPlanningObject(relation.promiseId), promise ? planningDisplayName(promise).tooltip : '');
			for (const id of relation.payoffIds) {
				const payoff = nodesById.get(id);
				this.referenceRow(parent, 'Payoff', payoff ? this.name(payoff) : `Missing object (${id})`,
					() => this.plugin.planning.showPlanningObject(id), payoff ? planningDisplayName(payoff).tooltip : '');
			}
			const issues = issuesFor(relation);
			if (issues.length) this.contextWarning(parent, issues.join(' · '));
			shown++;
		}
		if (!shown && showEmpty) parent.createEl('p', { cls: 'saga-plot-empty', text: 'Connect a promise or payoff card directly to this scene in planning.' });
	}
	private primaryContextCard(parent: HTMLElement, title: string, text: string, action: () => void | Promise<unknown>): HTMLElement {
		const card = parent.createDiv('saga-plot-context-card');
		const content = card.createDiv('saga-plot-context-primary');
		content.createEl('strong', { text: title });
		content.createDiv({ cls: 'saga-plot-context-text', text });
		this.quietIconButton(card, 'external-link', `Open ${title} in Planning`, action);
		return card;
	}
	private contextWarning(parent: HTMLElement, text: string): void {
		parent.createDiv({ cls: 'saga-plot-context-status', text });
	}
	private reciprocalContextRow(parent: HTMLElement, label: string, destination: string,
		destinationAction: () => void | Promise<unknown>, tooltip = ''): void {
		const row = parent.createDiv('saga-plot-context-reciprocal');
		row.createDiv({ cls: 'saga-plot-context-reciprocal-label', text: label });
		const destinationButton = row.createEl('button', { cls: 'saga-plot-context-destination', attr: { type: 'button', title: destination, ...(tooltip ? { 'aria-label': tooltip } : {}) } });
		destinationButton.createSpan({ text: destination });
		const chevron = destinationButton.createSpan({ cls: 'saga-plot-object-icon', attr: { 'aria-hidden': 'true' } }); setIcon(chevron, 'chevron-right');
		destinationButton.addEventListener('click', () => { void Promise.resolve().then(destinationAction).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
	}
	private loreSelector(parent: HTMLElement, label: string, path: string, field: SceneFieldRef,
		value: string | readonly string[], single: boolean, type: PlotLoreSection, sectionKey?: string): void {
		const row = this.row(parent, label);
		row.classList.add(single ? 'saga-plot-pov-row' : 'saga-plot-lore-row');
		const values = row.createDiv(single ? 'saga-plot-pov-values' : 'saga-plot-lore-values');
		const list: readonly string[] = typeof value === 'string' ? value ? [value] : [] : value;
		for (const entry of single ? [] : list) {
			const rawPath = entry.replace(/^\[\[|\]\]$/gu, '');
			const candidate = this.plugin.loreIndex.get(rawPath) ?? this.plugin.loreIndex.resolve(rawPath).candidates[0];
			const item = values.createDiv('saga-plot-lore-item');
			const target = this.chipTarget(item, candidate?.title ?? rawPath, candidate?.path ?? rawPath, () => candidate
				? this.app.workspace.openLinkText(candidate.path, path, false) : Promise.resolve());
			if (candidate) this.middleClickOpens(target, candidate.path, path);
			item.classList.add('saga-plot-lore-chip');
			this.quietIconButton(item, 'x', 'Remove ' + (candidate?.title ?? rawPath), () => this.plugin.planning.updateSceneField(path, field,
				single ? '' : list.filter(current => current !== entry)));
		}
		if (single) {
			const selectedPath = list[0]?.replace(/^\[\[|\]\]$/gu, '') ?? '';
			const selected = this.plugin.loreIndex.get(selectedPath) ?? this.plugin.loreIndex.resolve(selectedPath).candidates[0];
			const control = values.createDiv('saga-plot-pov-control');
			const input = control.createEl('input', { cls: 'saga-plot-control', type: 'search', attr: {
				placeholder: selected?.title ?? 'Choose a character', 'aria-label': label, autocomplete: 'off',
			} });
			input.value = selected?.title ?? selectedPath;
			const openOptions = this.bindLoreSearch(row, input, path, field, list, type, true);
			if (selectedPath) this.quietIconButton(control, 'x', 'Clear POV character', () => this.plugin.planning.updateSceneField(path, field, ''));
			this.quietIconButton(control, 'chevron-down', 'Choose POV character', openOptions);
		} else {
			const add = this.quietIconButton(row, 'plus', 'Add ' + label.toLocaleLowerCase(), () => {
				const existing = values.querySelector<HTMLInputElement>('input.saga-plot-lore-search');
				if (existing) { existing.focus(); return; }
				const input = values.createEl('input', { cls: 'saga-plot-control saga-plot-lore-search', type: 'search', attr: {
					placeholder: 'Search ' + label.toLocaleLowerCase(), 'aria-label': 'Search ' + label.toLocaleLowerCase(), autocomplete: 'off',
				} });
				this.bindLoreSearch(row, input, path, field, list, type, false);
				input.focus();
			});
			add.className += ' saga-plot-add';
			if (sectionKey !== undefined) add.dataset.loreSection = sectionKey;
		}
	}
	/** One section per configured non-Character/Location Lore type (its own property), Other lore (`saga-lore`), plus Add lore type. */
	private loreTypeSections(parent: HTMLElement, path: string, configured: readonly LoreTypeProperty[],
		assignments: Readonly<Record<string, readonly string[]>>, other: readonly string[]): void {
		if (this.addedLoreTypes.path !== path) this.addedLoreTypes = { path, keys: new Set() };
		const sections = plotLoreTypeSections(configured, assignments, this.addedLoreTypes.keys, other);
		for (const section of sections)
			this.loreSelector(parent, section.label, path, section.section === 'other' ? 'lore' : { loreProperty: section.property },
				section.entries, false, section.section, section.key);
		const choices = plotLoreTypeChoices(configured, new Set(sections.map(section => section.key)));
		// Adds a section, so a flat plus-and-label rather than a collection's dashed end slot (D-04).
		this.opensMenu(actionButton(parent, { text: 'Add lore type', icon: 'plus', cls: 'saga-plot-add-lore-type' }), menu => {
			for (const choice of choices) menu.addItem(item => item.setTitle(choice.label).setIcon('plus').onClick(() => {
				this.addedLoreTypes.keys.add(choice.key);
				this.pendingLoreSearch = choice.key;
				this.schedule();
			}));
			if (!choices.length) menu.addItem(item => item.setTitle('Every lore type is already shown').setDisabled(true));
		});
	}
	/** Own section below Plot points (owner decision): member pills, dangling pills with Relink to… and ×, never auto-removal. */
	private plotlineSelector(parent: HTMLElement, path: string, entries: readonly string[]): void {
		const planning = this.plugin.planning;
		const section = this.disclosure(parent, 'Plotlines', { count: String(entries.length), expanded: entries.length > 0 }).body;
		section.classList.add('saga-plot-plotlines');
		const values = section.createDiv('saga-plot-plotline-values');
		const failed = (error: unknown) => { new Notice(error instanceof Error ? error.message : String(error)); };
		planning.sceneMembership(path, entries).forEach((entry, index) => {
			const item = values.createDiv('saga-plot-lore-item saga-plot-lore-chip saga-plot-plotline-chip');
			if (entry.status === 'member') {
				const dot = item.createSpan({ cls: `saga-plot-storyline-dot${entry.plotline.color ? '' : ' is-uncolored'}`, attr: { 'aria-hidden': 'true' } });
				if (entry.plotline.color) dot.setCssProps({ '--saga-storyline-color': entry.plotline.color });
				this.middleClickOpens(this.chipTarget(item, entry.plotline.name, entry.plotline.path,
					() => this.app.workspace.openLinkText(entry.plotline.path, path, false)), entry.plotline.path, path);
			} else {
				item.classList.add('is-unresolved');
				const label = plotlineEntryLabel(entry.raw);
				item.createSpan({ cls: 'saga-plot-chip-label', text: label, attr: { title: entry.reason === 'unresolved'
					? `Unresolved plotline link: ${entry.raw}` : `Not a plotline of this project: ${entry.raw}` } });
				const relink: HTMLButtonElement = this.quietIconButton(item, 'link', `Relink ${label} to…`, () => {
					const menu = new Menu();
					for (const plotline of planning.plotlines) menu.addItem(choice => choice.setTitle(plotline.name).onClick(() =>
						void planning.relinkScenePlotline(path, index, entry.raw, plotline.id).catch(failed)));
					if (!planning.plotlines.length) menu.addItem(choice => choice.setTitle('No plotlines in this project').setDisabled(true));
					const rect = relink.getBoundingClientRect(); menu.showAtPosition({ x: rect.right, y: rect.bottom });
				});
			}
			const name = entry.status === 'member' ? entry.plotline.name : plotlineEntryLabel(entry.raw);
			this.quietIconButton(item, 'x', `Remove ${name}`, () => planning.removeScenePlotline(path, index, entry.raw));
		});
		const picker = section.createDiv('saga-plot-plotline-picker');
		const add = section.createEl('button', { cls: 'saga-plot-icon-button saga-plot-dashed-add', attr: { type: 'button', title: 'Add plotline', 'aria-label': 'Add plotline' } });
		setIcon(add, 'plus');
		add.createSpan({ text: 'Add plotline' });
		add.addEventListener('click', () => {
			const existing = picker.querySelector<HTMLInputElement>('input.saga-plot-lore-search');
			if (existing) { existing.focus(); return; }
			const input = picker.createEl('input', { cls: 'saga-plot-control saga-plot-lore-search', type: 'search', attr: {
				placeholder: 'Search plotlines', 'aria-label': 'Search plotlines', autocomplete: 'off',
			} });
			const members = new Set(planning.sceneMembership(path, entries).flatMap(entry => entry.status === 'member' ? [entry.plotline.id] : []));
			const candidates = planning.plotlines.filter(plotline => !members.has(plotline.id))
				.map(plotline => ({ title: plotline.name, path: plotline.path, id: plotline.id }));
			this.bindSearch(picker, input, `plotlines-${path}`, candidates, candidate => {
				input.remove();
				void planning.addScenePlotline(path, candidate.id).catch(failed);
			}, { label: 'New plotline', action: () => {
				input.remove();
				openPlotlineCreateModal(this.app, value => planning.createPlotlineForScene(path, value));
			} });
			input.focus();
		});
	}
	private bindLoreSearch(parent: HTMLElement, input: HTMLInputElement, path: string, field: SceneFieldRef,
		selected: readonly string[], type: PlotLoreSection, single: boolean): () => void {
		// List sections don't offer lore already assigned in this section; POV's single value is replaced, so it keeps every candidate.
		const assigned = new Set(single ? [] : selected.map(entry => {
			const rawPath = entry.replace(/^\[\[|\]\]$/gu, '');
			return (this.plugin.loreIndex.get(rawPath) ?? this.plugin.loreIndex.resolve(rawPath).candidates[0])?.path ?? rawPath;
		}));
		const candidates = filterPlotLoreCandidates(this.plugin.loreIndex.all(), type, this.plugin.getActiveLoreCatalog?.())
			.filter(candidate => !assigned.has(candidate.path))
			.sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
		// Mention status is ranking/presentation only, read from the link cache each time the list opens.
		const ranked = () => rankMentionedCandidates(candidates, this.sceneMentionedLore(path));
		return this.bindSearch(parent, input, (typeof field === 'string' ? field : field.loreProperty) + '-' + path, ranked, candidate => {
			const link = '[[' + candidate.path + ']]';
			if (single) input.value = candidate.title;
			else input.remove();
			void this.plugin.planning.updateSceneField(path, field, single ? link : [...new Set([...selected, link])])
				.catch(error => new Notice(error instanceof Error ? error.message : String(error)));
		});
	}
	/** Lore paths linked from the scene's text; links in Saga's own assignment properties are not mentions. */
	private sceneMentionedLore(path: string): Set<string> {
		return sceneMentionedLore(this.app.metadataCache, path, this.plugin.getActiveLoreTypeProperties());
	}
	/** Anchored search dropdown shared by lore and Plotline pickers; an optional footer action stays last. */
	private bindSearch<T extends { title: string; path: string; indicator?: SearchDropdownIndicator }>(parent: HTMLElement, input: HTMLInputElement, key: string,
		candidates: readonly T[] | (() => readonly T[]), choose: (candidate: T) => void, footer?: SearchDropdownFooter): SearchDropdownBinding {
		return bindSearchDropdown(parent, input, key, candidates, choose, footer);
	}
	private chipTarget(parent: HTMLElement, label: string, tooltip: string, action: () => void | Promise<unknown>, icon?: string): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'saga-plot-chip-target', attr: { type: 'button', ...(tooltip ? { title: tooltip } : {}) } });
		if (icon) { const glyph = button.createSpan({ cls: 'saga-plot-relationship-icon', attr: { 'aria-hidden': 'true' } }); setIcon(glyph, icon); }
		button.createSpan({ cls: 'saga-plot-chip-label', text: label });
		button.addEventListener('click', () => { void Promise.resolve().then(action).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
		return button;
	}
	private referenceRow(parent: HTMLElement, label: string, value: string, action: () => void | Promise<unknown>, tooltip = ''): HTMLButtonElement {
		const row = parent.createEl('button', { cls: 'saga-plot-reference-row', attr: { type: 'button', ...(tooltip ? { title: tooltip } : {}) } });
		row.createSpan({ cls: 'saga-plot-reference-row-label', text: label });
		const glyph = row.createSpan({ cls: 'saga-plot-object-icon', attr: { 'aria-hidden': 'true' } });
		setIcon(glyph, label === 'Chapter' || label === 'Act' || label === 'Group' ? 'layers' : label === 'Connected idea' ? 'lightbulb' : 'file-text');
		row.createSpan({ cls: 'saga-plot-reference-row-target', text: value });
		const chevron = row.createSpan({ cls: 'saga-plot-reference-row-chevron', attr: { 'aria-hidden': 'true' } }); setIcon(chevron, 'chevron-right');
		row.addEventListener('click', () => { void Promise.resolve().then(action).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
		return row;
	}
	private objectRow(parent: HTMLElement, icon: string, label: string, tooltip: string, action: () => void | Promise<unknown>): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'saga-plot-object-row', attr: { type: 'button', ...(tooltip ? { title: tooltip } : {}) } });
		const glyph = button.createSpan({ cls: 'saga-plot-object-icon', attr: { 'aria-hidden': 'true' } }); setIcon(glyph, icon);
		button.createSpan({ cls: 'saga-plot-object-name', text: label });
		button.addEventListener('click', () => { void Promise.resolve().then(action).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
		return button;
	}
	/** Middle-click on a note-opening control opens that note in a new tab; the primary click action is unchanged. */
	private middleClickOpens(control: HTMLElement, notePath: string, sourcePath = ''): void {
		// Suppresses the browser's middle-button autoscroll so the auxclick lands on the control.
		control.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
		control.addEventListener('auxclick', event => {
			if (event.button !== 1) return;
			event.preventDefault(); event.stopPropagation();
			void this.app.workspace.openLinkText(notePath, sourcePath, 'tab').catch(error => new Notice(error instanceof Error ? error.message : String(error)));
		});
	}
	private relationshipKind(node: PlanningCanvasObject): string {
		const marker = readSagaCanvasMetadata(node.data);
		return node.type === 'file' ? 'Scenes' : marker?.kind === 'chapter-group' ? 'Chapters' : node.type === 'group' ? 'Groups' : 'Cards';
	}
	private populateRelationshipMenu(menu: Menu, node: PlanningCanvasObject, marker: ReturnType<typeof readSagaCanvasMetadata>,
		snapshot: PlanningCanvasSnapshot, candidates: readonly PlanningCanvasObject[]): void {
		const edges = snapshot.edges.filter(edge => edge.data.fromNode === node.id || edge.data.toNode === node.id);
		const available = candidates.filter(other => other.id !== node.id
			&& !edges.some(edge => edge.data.fromNode === other.id && edge.data.toNode === node.id)
			&& !edges.some(edge => edge.data.fromNode === node.id && edge.data.toNode === other.id)
			&& (!plotPoint(node) || (other.type === 'file' && readSagaCanvasMetadata(other.data)?.kind === 'scene')
				|| readSagaCanvasMetadata(other.data)?.kind === 'chapter-group'));
		if (!available.length) {
			menu.addItem(item => item.setTitle('No available relationships').setDisabled(true));
			return;
		}
		for (const other of available) {
			const otherMarker = readSagaCanvasMetadata(other.data);
			const entityKind = ({ Scenes: 'Scene', Chapters: 'Chapter', Groups: 'Group', Cards: 'Card' } as const)[this.relationshipKind(other) as 'Scenes' | 'Chapters' | 'Groups' | 'Cards'];
			const entity = `${entityKind} · ${this.name(other)}`;
			const currentPromise = marker?.kind === 'planning-card' && marker.type === 'Promise';
			const currentPayoff = marker?.kind === 'planning-card' && marker.type === 'Payoff';
			const otherPromise = otherMarker?.kind === 'planning-card' && otherMarker.type === 'Promise';
			const otherPayoff = otherMarker?.kind === 'planning-card' && otherMarker.type === 'Payoff';
			let from = node.id, to = other.id, direction = `Connect this card to ${entity}`;
			const beat = plotPoint(node, this.plugin.planning.resolveActiveStructure);
			if (beat && !beat.storedOnly && beat.structure === this.plugin.planning.activeStoryStructure()) {
				menu.addItem(item => item.setTitle(`Assign ${beat.label} to ${entity}`).setIcon('plus')
					.onClick(() => void this.connectBeat(snapshot, node, beat, other).catch(error => new Notice(error instanceof Error ? error.message : String(error)))));
				continue;
			}
			else if (other.type === 'file' && readSagaCanvasMetadata(other.data)?.kind === 'scene' && currentPromise) {
				from = other.id; to = node.id; direction = `Connect ${entity} to this Promise`;
			} else if (other.type === 'file' && readSagaCanvasMetadata(other.data)?.kind === 'scene' && currentPayoff) {
				direction = `Connect this Payoff to ${entity}`;
			} else if (currentPayoff && otherPromise) {
				from = other.id; to = node.id; direction = `Connect ${entity} to this Payoff`;
			}
			const connect = (source: string, target: string, title: string) => menu.addItem(item => item.setTitle(title).setIcon('plus')
				.onClick(() => void this.plugin.planning.connectPlanningEdge(source, target)
					.catch(error => new Notice(error instanceof Error ? error.message : String(error)))));
			if (plotPoint(node) || currentPromise || currentPayoff || otherPromise || otherPayoff || other.type === 'file' || other.type === 'group') connect(from, to, direction);
			else {
				connect(node.id, other.id, `Connect this card to ${entity}`);
				connect(other.id, node.id, `Connect ${entity} to this card`);
			}
		}
	}
	/**
	 * A group that is not a Chapter can be connected to an Act folder, the folder directly above Chapter folders (CL-13).
	 * The same folder card and connection menu as a Chapter's; connecting moves nothing.
	 */
	private actFolder(parent: HTMLElement, node: PlanningCanvasObject, root: string): void {
		const folder = actFolder(node, root);
		const folderLabel = folder ? folder.slice(root.length).replace(/^[/\\]/u, '') : 'No folder connected';
		const connection = this.section(parent, 'Act folder');
		const folderCard = connection.createDiv('saga-plot-folder-card');
		const folderTarget = folderCard.createEl('button', { cls: 'saga-plot-folder-target', attr: { type: 'button', ...(folder ? { title: folderLabel } : { disabled: '' }) } });
		const folderGlyph = folderTarget.createSpan({ cls: 'saga-plot-folder-icon', attr: { 'aria-hidden': 'true' } }); setIcon(folderGlyph, 'folder');
		folderTarget.createSpan({ cls: 'saga-plot-folder-name', text: folderLabel });
		if (folder) folderTarget.addEventListener('click', () => { void this.openChapterFolder(folder).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
		const report = (error: unknown) => new Notice(error instanceof Error ? error.message : String(error));
		this.menuButton(folderCard, 'Act folder connection actions', menu => {
			const acts = this.app.vault.getAllLoadedFiles().filter((item): item is TFolder => item instanceof TFolder
				&& validChapterFolderPath(root, item.path) && hasChapterSubfolder(item, root)).sort((a, b) => a.path.localeCompare(b.path));
			if (!acts.length) menu.addItem(item => item.setTitle('No folder holds Chapter folders').setDisabled(true));
			for (const item of acts)
				menu.addItem(choice => choice.setTitle(`Connect ${item.path.slice(root.length).replace(/^[/\\]/u, '')}`).setIcon('folder').onClick(() =>
					void this.plugin.planning.connectAct(node.id, item.path).catch(report)));
			if (folder) menu.addItem(choice => choice.setTitle('Disconnect folder').setIcon('unlink').onClick(() =>
				void this.plugin.planning.connectAct(node.id, null).catch(report)));
		}, false);
	}
	private chapter(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject, root: string): void {
		const folder = chapterFolder(node, root);
		const connectedFolder = folder ? this.app.vault.getFolderByPath(folder) : null;
		const chapterName = connectedFolder ? binderCoreTitle(connectedFolder.name, true)
			: typeof node.data.label === 'string' ? node.data.label : 'Chapter';
		const actions = this.heading(parent, 'Chapter details', chapterName, '',
			connectedFolder ? { kind: 'chapter', path: connectedFolder.path } : undefined);
		this.iconButton(actions, 'crosshair', 'Show chapter in Planning', () => this.plugin.planning.showPlanningObject(node.id).then(() => undefined));
		this.chapterFields(parent, snapshot, node);
		const folderLabel = folder ? folder.slice(root.length).replace(/^[/\\]/u, '') || chapterName : 'No folder connected';
		const connection = this.section(parent, 'Connected folder');
		const folderCard = connection.createDiv('saga-plot-folder-card');
		const folderTarget = folderCard.createEl('button', { cls: 'saga-plot-folder-target', attr: { type: 'button', ...(folder ? { title: folderLabel } : { disabled: '' }) } });
		const folderGlyph = folderTarget.createSpan({ cls: 'saga-plot-folder-icon', attr: { 'aria-hidden': 'true' } }); setIcon(folderGlyph, 'folder');
		folderTarget.createSpan({ cls: 'saga-plot-folder-name', text: folderLabel });
		if (folder) folderTarget.addEventListener('click', () => { void this.openChapterFolder(folder).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });
		this.menuButton(folderCard, 'Folder connection actions', menu => {
			for (const item of this.app.vault.getAllLoadedFiles().filter((item): item is TFolder => item instanceof TFolder
				&& validChapterFolderPath(root, item.path)).sort((a, b) => a.path.localeCompare(b.path)))
				menu.addItem(choice => choice.setTitle(`Connect ${item.path.slice(root.length).replace(/^[/\\]/u, '')}`).setIcon('folder').onClick(() =>
					void this.plugin.planning.connectChapter(node.id, item.path).catch(error => new Notice(error instanceof Error ? error.message : String(error)))));
			menu.addItem(choice => choice.setTitle('Create folder').setIcon('folder-plus').onClick(() => {
				const modal = new Modal(this.app); modal.titleEl.setText('Create chapter folder');
				const parentSelect = modal.contentEl.createEl('select', { attr: { 'aria-label': 'Parent folder' } });
				parentSelect.createEl('option', { text: 'Top level', value: root });
				for (const parentFolder of this.app.vault.getAllLoadedFiles().filter((item): item is TFolder => item instanceof TFolder
					&& validChapterFolderPath(root, item.path)).sort((a, b) => a.path.localeCompare(b.path)))
					parentSelect.createEl('option', { text: parentFolder.path.slice(root.length).replace(/^[/\\]/u, ''), value: parentFolder.path });
				const input = modal.contentEl.createEl('input', { type: 'text', placeholder: 'Folder name', attr: { 'aria-label': 'Folder name' } });
				const add = modal.contentEl.createEl('button', { text: 'Create and connect', attr: { type: 'button' } });
				add.addEventListener('click', () => { void this.plugin.planning.createChapterFolder(node.id, parentSelect.value, input.value).then(() => modal.close(), error => new Notice(error instanceof Error ? error.message : String(error))); });
				modal.open(); input.focus();
			}));
			if (folder) menu.addItem(choice => choice.setTitle('Disconnect folder').setIcon('unlink').onClick(() =>
				void this.plugin.planning.connectChapter(node.id, null).catch(error => new Notice(error instanceof Error ? error.message : String(error)))));
		}, false);
		const contained = chapterSceneCards(snapshot, node, root);
		const scenes = this.disclosure(parent, 'Scenes', { count: String(contained.length) }).body;
		for (const item of contained) {
			const row = this.objectRow(scenes, 'file-text', this.name(item), planningDisplayName(item).tooltip, () => this.plugin.planning.openScene(item.filePath ?? ''));
			if (item.filePath) this.middleClickOpens(row, item.filePath);
		}
		if (!contained.length) scenes.createEl('p', { cls: 'saga-plot-empty', text: 'No scenes in this chapter.' });
		const addScene = scenes.createEl('button', { cls: 'saga-plot-icon-button saga-plot-dashed-add', attr: {
			type: 'button', title: folder ? 'Add scene to this Chapter' : 'Connect a folder to this Chapter before adding a scene',
			'aria-label': folder ? 'Add scene to this Chapter' : 'Connect a folder to this Chapter before adding a scene',
		} });
		setIcon(addScene, 'file-plus');
		addScene.createSpan({ text: 'Add scene to chapter' });
		addScene.disabled = !folder;
		if (folder) addScene.addEventListener('click', () => this.plugin.planning.openAddSceneDialog(node.id, folder));
		const connected = connectedPlotPoints(snapshot, node.id, this.plugin.planning.resolveActiveStructure);
		this.assignedPoints(parent, snapshot, node, 'chapter', connected, chapterScenePlotPoints(snapshot, contained, this.plugin.planning.resolveActiveStructure));
		const fold = this.disclosure(parent, 'Plot context');
		if (!fold.open) return;
		const context = fold.body;
		const nodesById = new Map(snapshot.nodes.map(item => [item.id, item]));
		let renderedContext = false;
		for (const scene of contained) {
			const connectedEdges = snapshot.edges.filter(edge => edge.data.fromNode === scene.id || edge.data.toNode === scene.id);
			const brokenEdges = connectedEdges.filter(edge => {
				const other = edge.data.fromNode === scene.id ? edge.data.toNode : edge.data.fromNode;
				return typeof other !== 'string' || !nodesById.has(other);
			});
			const hasRelationships = this.plugin.planning.graph.forScene(scene.id).length > 0;
			const hasDirectPlotContext = connectedEdges.some(edge => {
				const otherId = edge.data.fromNode === scene.id ? edge.data.toNode : edge.data.fromNode;
				const other = typeof otherId === 'string' ? nodesById.get(otherId) : undefined;
				return !!other && this.isPromiseOrPayoff(other);
			});
			if (!hasRelationships && !hasDirectPlotContext && !brokenEdges.length) continue;
			renderedContext = true;
			const sceneContext = context.createDiv('saga-plot-chapter-scene-context');
			sceneContext.createDiv({ cls: 'saga-plot-chapter-scene-label', text: this.name(scene) });
			this.plotContext(sceneContext, snapshot, scene, false);
			for (const edge of brokenEdges) {
				const other = edge.data.fromNode === scene.id ? edge.data.toNode : edge.data.fromNode;
				const missingId = typeof other === 'string' ? other : 'invalid endpoint';
				this.referenceRow(sceneContext, 'Broken endpoint', `Missing object (${missingId})`, () => this.plugin.planning.showPlanningObject(missingId));
				this.contextWarning(sceneContext, 'Broken endpoint');
			}
		}
		// Cards connected to the Chapter group itself. Thread cards and assigned plot points have their own places.
		const listed = new Set<unknown>();
		for (const edge of snapshot.edges) {
			const { fromNode, toNode } = edge.data;
			if (fromNode !== node.id && toNode !== node.id) continue;
			const otherId = fromNode === node.id ? toNode : fromNode;
			if (listed.has(otherId)) continue;
			listed.add(otherId);
			const other = typeof otherId === 'string' ? nodesById.get(otherId) : undefined;
			if (other && (other.type !== 'text' || connected.some(point => point.node.id === other.id) || readSagaCanvasMetadata(other.data)?.kind === 'thread-event')) continue;
			renderedContext = true;
			if (!other) {
				const missingId = typeof otherId === 'string' ? otherId : 'invalid endpoint';
				this.referenceRow(context, 'Broken endpoint', `Missing object (${missingId})`, () => this.plugin.planning.showPlanningObject(missingId));
				continue;
			}
			const card = readSagaCanvasMetadata(other.data);
			this.referenceRow(context, this.isPromiseOrPayoff(other) && card?.kind === 'planning-card' ? card.type ?? 'Plot card'
				: beatCardState(other.data, null) ? 'Connected plot point' : 'Connected idea', this.name(other),
			() => this.plugin.planning.showPlanningObject(other.id), planningDisplayName(other).tooltip);
		}
		if (!renderedContext) context.createEl('p', { cls: 'saga-plot-empty', text: 'No promises, payoffs or ideas in this chapter.' });
		this.chapterStorylines(context, snapshot, node, contained);
	}
	/** Plotlines of the Chapter's scenes, and Threads of its scenes or of the Chapter itself. Both are edited where they are kept. */
	private chapterStorylines(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject, scenes: readonly PlanningCanvasObject[]): void {
		const planning = this.plugin.planning;
		const plotlines = planning.plotlines.flatMap(plotline => {
			const holders = scenes.filter(scene => scene.filePath && planning.scenePlotlineIds(scene.filePath).includes(plotline.id));
			return holders.length ? [{ plotline, holders }] : [];
		});
		const plotlineFold = this.disclosure(parent, 'Plotlines', { count: String(plotlines.length), expanded: plotlines.length > 0 });
		for (const { plotline, holders } of plotlines) this.sourceRow(plotlineFold.body, { label: plotline.name, color: plotline.color, scenes: holders, tooltip: plotline.path,
			notePath: plotline.path, open: () => this.app.workspace.openLinkText(plotline.path, '', false) });
		if (!plotlines.length) plotlineFold.body.createEl('p', { cls: 'saga-plot-empty', text: 'No scene in this chapter has a plotline.' });

		const threads = chapterThreads(snapshot, node, scenes);
		const threadFold = this.disclosure(parent, 'Threads', { count: String(threads.length), expanded: threads.length > 0 });
		const resolutions = threads.length ? planning.threadResolutions(snapshot) : null;
		for (const entry of threads) {
			const first = entry.cards[0]!, thread = planning.threads.find(item => item.id === entry.threadId);
			const roles = [...new Set(entry.cards.map(item => threadRoleLabel(item.marker)))].join(', ');
			const item = this.sourceRow(threadFold.body, { label: `${thread?.name ?? threadHeaderName(first.card.data.text) ?? 'Unknown thread'} · ${roles}`,
				color: thread?.color ?? PLANNING_COLORS.thread, scenes: entry.scenes, own: entry.own, unresolved: !thread,
				tooltip: thread ? thread.path : 'This Thread has no note in this project.', ...(thread ? { notePath: thread.path } : {}),
				open: () => thread ? this.app.workspace.openLinkText(thread.path, '', false) : planning.showPlanningObject(first.card.id) });
			item.classList.add('saga-plot-thread-chip');
			const resolution = resolutions?.get(entry.threadId);
			if (thread && resolution) this.threadStatus(item, resolution);
		}
		if (!threads.length) threadFold.body.createEl('p', { cls: 'saga-plot-empty', text: 'No threads in this chapter.' });
	}
	/** Summary and the Chapter's planning fields, saved on its Canvas group whether the Canvas is open or closed. */
	private chapterFields(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject): void {
		const marker = readSagaCanvasMetadata(node.data);
		if (marker?.kind !== 'chapter-group') return;
		const { projectId, canvasPath } = snapshot, { chapterId } = marker, fields = readChapterFields(marker);
		const save = (field: ChapterField, value: string, expected: string) => {
			this.assertScope(projectId, canvasPath);
			return this.plugin.planning.updateChapterField({ projectId, canvasPath, chapterId }, field, value, expected);
		};
		const target = (field: ChapterField): DraftTarget => ({ projectId, kind: 'canvas', id: `${canvasPath}#${node.id}`, field });
		const text = (host: HTMLElement, field: ChapterField, label: string, prompt = '') => {
			const input = host.createEl('textarea', { cls: 'saga-plot-control saga-plot-wide-control', attr: { 'aria-label': label, ...(prompt ? { placeholder: prompt, title: prompt } : {}),
				'data-plot-height-key': `saga:plot-height:${JSON.stringify([projectId, 'chapter', chapterId, field])}` } });
			this.bindText(input, host, target(field), fields[field], value => save(field, value, fields[field]));
		};
		text(this.section(parent, 'Summary'), 'summary', 'Summary');
		const planning = this.section(parent, 'Narrative fields');
		for (const { key, label, prompt } of CHAPTER_PLANNING_FIELDS) {
			text(this.row(planning, label, undefined, 'saga-plot-narrative-row'), key, label, prompt);
			if (key !== 'ending') continue;
			const type = this.row(planning, 'Ending type', undefined, 'saga-plot-narrative-row')
				.createEl('select', { cls: 'saga-plot-control dropdown', attr: { 'aria-label': 'Ending type', 'data-plot-focus': 'chapter-ending-type' } });
			const stored = fields.endingType;
			type.createEl('option', { text: 'Not set', value: '' });
			for (const choice of CHAPTER_ENDING_TYPES) type.createEl('option', { text: choice.label, value: choice.key });
			// An ending type Saga doesn't know stays until the author changes it.
			if (stored && !CHAPTER_ENDING_TYPES.some(choice => choice.key === stored)) type.createEl('option', { text: chapterEndingLabel(stored), value: stored });
			type.value = stored;
			type.addEventListener('change', () => { void Promise.resolve().then(() => save('endingType', type.value, stored)).catch(error => {
				type.value = stored;
				new Notice(error instanceof Error ? error.message : String(error));
				this.schedule();
			}); });
		}
		this.toneControl(planning, target('tone'), fields.tone, chapterToneChoices(snapshot), (value, expected) => save('tone', value, expected));
	}
	/**
	 * Emotional tone: the suggested tones and the author's own in one searchable field, where any other text is a new tone.
	 * Typing filters the list, so the text is final only on a choice, Enter or leaving the field, not on every `change`.
	 */
	private toneControl(parent: HTMLElement, target: DraftTarget, stored: string, choices: readonly string[], save: (value: string, expected: string) => Promise<void>): void {
		const row = this.row(parent, 'Emotional tone', undefined, 'saga-plot-narrative-row');
		const control = row.createDiv('saga-plot-pov-values').createDiv('saga-plot-pov-control');
		const input = control.createEl('input', { cls: 'saga-plot-control', type: 'search', attr: { placeholder: CHAPTER_TONE_PROMPT, title: CHAPTER_TONE_PROMPT, 'aria-label': 'Emotional tone', autocomplete: 'off' } });
		let expected = stored, pending = Promise.resolve(), touched = false, commit = (): void => {};
		this.bindText(input, row, target, stored, value => {
			const tone = normalizeChapterTone(value, choices);
			// One after the other: a second choice is made against the first one's saved value, not the one first shown.
			return pending = pending.catch(() => {}).then(async () => { await save(tone, expected); expected = tone; });
		}, {}, run => { commit = () => { touched = false; run(); }; });
		const set = (value: string): void => {
			input.value = value;
			// While a refused tone is kept, a choice replaces that text; its own buttons save it.
			if (sessionDrafts.edit(target, value) === null) commit();
		};
		const open = this.bindSearch(control, input, `chapter-tone-${target.id}`, choices.map(tone => ({ title: tone, path: tone })), choice => set(choice.title),
			{ label: 'Use what you typed', action: () => commit() });
		input.addEventListener('input', () => { touched = true; });
		input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); open.close(); commit(); } });
		row.addEventListener('focusout', event => { if (touched && !(event.relatedTarget && row.contains(event.relatedTarget as Node))) commit(); });
		if (stored) this.quietIconButton(control, 'x', 'Clear emotional tone', () => set(''));
		this.quietIconButton(control, 'chevron-down', 'Choose emotional tone', open);
	}
	private card(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject): void {
		const isGroup = node.type === 'group';
		const point = plotPoint(node, this.plugin.planning.resolveActiveStructure);
		const marker = readSagaCanvasMetadata(node.data);
		const headerActions = this.heading(parent, point ? 'Plot point details' : marker?.kind === 'act-group' ? 'Act details' : isGroup ? 'Group details' : 'Card details',
			point?.label ?? this.name(node), planningDisplayName(node).tooltip);
		this.iconButton(headerActions, 'crosshair', 'Show card in Planning', () => this.plugin.planning.showPlanningObject(node.id).then(() => undefined));
		const thread = node.type === 'text' && marker?.kind === 'thread-event' ? marker : null;
		if (node.type !== 'text' || (marker && marker.kind !== 'planning-card' && !thread)) {
			parent.createEl('p', { cls: 'saga-plot-empty', text: isGroup ? 'Native group. Use Planning to edit this object.' : 'This native Canvas object has no card fields.' });
			const root = this.plugin.planning.activeScope?.manuscriptRoot;
			if (isGroup && root && (!marker || marker.kind === 'act-group')) this.actFolder(parent, node, root);
			return;
		}
		if (point) this.iconButton(headerActions, 'list-checks', 'Open in Beat Sheet', () => this.plugin.planning.openBeatSheet(node.id));
		if (beatCardState(node.data, null)?.status === 'unresolved') {
			this.contextWarning(parent, 'Unresolved plot point. Check its beat identity on the Planning Canvas.');
			return;
		}
		const scope = this.plugin.planning.activeScope;
		const definition = point && scope && this.plugin.planning.activeStoryStructure() === point.structure
			? this.plugin.planning.resolveActiveStructure(point.structure) : null;
		if (point && definition && scope && !point.storedOnly) {
			const inventory = beatInventory(snapshot, definition, scope.manuscriptRoot, this.plugin.planning.resolveActiveStructure);
			const entry = inventory.beats.find(item => item.beat.subtype === point.subtype);
			if (!entry || entry.status !== 'card' || entry.node?.id !== node.id) {
				this.contextWarning(parent, 'Conflicting beat identity. Review the cards on the Planning Canvas.');
				return;
			}
			this.guidedCard(parent, snapshot, entry, inventory, scope.manuscriptRoot);
			this.cardRelationships(parent, snapshot, node, marker, entry.text);
			return;
		}
		const section = this.section(parent, point ? 'Synopsis' : 'Content');
		const content = section.createEl('textarea', { cls: 'saga-plot-control saga-plot-wide-control', attr: { 'aria-label': point ? 'Beat synopsis' : 'Card content' } });
		const expectedText = typeof node.data.text === 'string' ? node.data.text : '';
		content.value = point ? beatText(expectedText, point.label).synopsis : expectedText;
		const identity = cardContentIdentity(node);
		if (identity !== null) this.bindText(content, section, { projectId: snapshot.projectId, kind: 'canvas', id: `${snapshot.canvasPath}#${node.id}`,
			field: point ? 'synopsis' : 'content' }, content.value, value => {
			this.assertScope(snapshot.projectId, snapshot.canvasPath);
			return this.plugin.planning.updatePlanningCardContent(node.id, identity, value, expectedText,
				point ? { projectId: snapshot.projectId, canvasPath: snapshot.canvasPath, structure: point.structure, subtype: point.subtype } : undefined);
		}, point ? { context: { structure: point.structure, subtype: point.subtype } } : {});
		else content.disabled = true;
		const properties = this.section(parent, 'Properties');
		if (thread) this.threadProperties(properties, node, thread);
		else this.cardTypeProperties(properties, node, marker);
		this.cardRelationships(parent, snapshot, node, marker, expectedText);
	}
	private guidedCard(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, entry: BeatEntry, inventory: BeatInventory, root: string): void {
		const { beat, node } = entry;
		const marker = node && readSagaCanvasMetadata(node.data);
		if (!node || marker?.kind !== 'planning-card') return;
		const planning = this.plugin.planning;
		const ref = this.beatRef(snapshot, node, beat);
		const synopsis = this.section(parent, 'Synopsis');
		const input = synopsis.createEl('textarea', { cls: 'saga-plot-control saga-plot-wide-control', attr: { 'aria-label': 'Beat synopsis' } });
		this.bindText(input, synopsis, { projectId: snapshot.projectId, kind: 'canvas', id: `${snapshot.canvasPath}#${node.id}`, field: 'synopsis' }, entry.synopsis,
			value => planning.updateBeatSynopsis(ref, value, entry.text), { context: { structure: ref.structure, subtype: ref.subtype } });

		const assignments = this.disclosure(parent, 'Manuscript assignments', { count: String(entry.assignments.length) });
		if (assignments.open) {
			renderBeatAssignments(assignments.body, entry, {
				app: this.app, root, snapshot, openScene: path => planning.openScene(path),
				openChapter: path => this.openChapterFolder(path), middleClick: (button, path) => this.middleClickOpens(button, path),
			});
		}
		const save = (patch: BeatPlanningPatch) => {
			void planning.updateBeatPlanning(ref, entry.planning, patch).catch(error => {
				new Notice(error instanceof Error ? error.message : String(error));
				this.renderedKey = ''; this.schedule();
			});
		};
		const details = this.section(parent, 'Beat planning');
		this.row(details, 'Framework').createSpan({ cls: 'saga-plot-framework', text: planning.resolveActiveStructure(beat.structure)?.name });
		this.row(details, 'Suggested placement').createSpan({ text: [placementLabel(beat), beat.placementNote].filter(Boolean).join(' · ') || 'Unspecified' });
		this.row(details, 'Personal target').createSpan({ text: formatBeatTarget(entry.planning.target) || 'Unset' });
		const state = this.row(details, 'Development').createEl('select', { attr: { 'aria-label': 'Development state' } });
		state.createEl('option', { value: 'auto', text: entry.synopsis.trim() ? 'In development' : 'Undeveloped' });
		state.createEl('option', { value: 'developed', text: 'Developed' });
		state.value = entry.planning.developed ? 'developed' : 'auto';
		state.addEventListener('change', () => save({ developed: state.value === 'developed' }));
		const omit = this.row(details, 'Intentionally omitted').createEl('input', { type: 'checkbox', attr: { 'aria-label': 'Intentionally omitted' } });
		omit.checked = entry.planning.omitted;
		omit.addEventListener('change', () => save({ omitted: omit.checked }));
		// Direct and inherited scenes alike, in manuscript order.
		const scenes = [...entry.assignments, ...entry.inherited].filter(item => item.sceneId).sort((a, b) => compareBinderPaths(a.path, b.path));
		if ((beat.kind === 'Moment' && scenes.length) || entry.primary) {
			const primary = this.row(details, 'Primary scene').createEl('select', { attr: { 'aria-label': 'Primary scene' } });
			primary.createEl('option', { text: 'Unset', value: '' });
			if (beat.kind === 'Moment') for (const item of scenes) primary.createEl('option', { text: stripBinderOrderPrefix(item.name), value: item.sceneId });
			if (entry.primary && entry.primary.status !== 'valid')
				primary.createEl('option', { text: entry.primary.status === 'not-moment' ? 'Unavailable for a Phase' : 'No longer assigned', value: entry.primary.sceneId, attr: { disabled: '' } });
			primary.value = entry.primary?.sceneId ?? '';
			primary.addEventListener('change', () => save({ primaryScene: primary.value || null }));
		}
		if (entry.ideas.length) {
			const ideas = this.disclosure(parent, 'Connected ideas', { expanded: false, count: String(entry.ideas.length) });
			if (ideas.open) for (const idea of entry.ideas) this.objectRow(ideas.body, 'sticky-note', idea.title, idea.preview, () => planning.showPlanningObject(idea.nodeId));
		}
		const guide = this.disclosure(parent, 'Guidance', { expanded: false });
		if (guide.open) renderBeatGuidance(guide.body, beat, inventory.definition, inventory, this.collapsedGuidance, other => {
			void this.plugin.openBeatSheet(undefined, other).catch(error => new Notice(error instanceof Error ? error.message : String(error)));
		});
	}

	/** Thread + Role pickers. The generic Type selector never appears, so a Thread card cannot become an Idea. */
	private threadProperties(properties: HTMLElement, node: PlanningCanvasObject, marker: ThreadEventMarker): void {
		const threads = this.plugin.planning.threads;
		const orphan = !threads.some(item => item.id === marker.threadId);
		const threadSelect = this.row(properties, 'Thread').createEl('select', { attr: { 'aria-label': 'Thread' } });
		for (const item of threads) threadSelect.createEl('option', { text: item.name, value: item.id });
		if (orphan) {
			const shown = threadHeaderName(node.data.text);
			threadSelect.createEl('option', { text: shown ? `Unknown: ${shown}` : 'Unknown thread', value: marker.threadId, attr: { disabled: '' } });
		}
		threadSelect.value = marker.threadId;
		const roleRow = this.row(properties, 'Role');
		const roleSelect = roleRow.createEl('select', { attr: { 'aria-label': 'Role' } });
		for (const { role, label } of THREAD_ROLES) roleSelect.createEl('option', { text: label, value: role });
		roleSelect.value = marker.role;
		let custom: HTMLInputElement | null = null;
		const save = (): void => {
			try {
				this.plugin.planning.updateThreadEvent(node.id, marker, { threadId: threadSelect.value, role: roleSelect.value,
					...(roleSelect.value === 'custom' ? { customRole: custom?.value ?? '' } : {}) });
			} catch (error) { new Notice(error instanceof Error ? error.message : String(error)); this.schedule(); }
		};
		const customRow = (): HTMLInputElement => {
			const row = this.row(properties, 'Custom role');
			roleRow.after(row);
			const input = row.createEl('input', { cls: 'saga-plot-control', type: 'text', attr: { 'aria-label': 'Custom role' } });
			input.value = marker.customRole ?? '';
			input.disabled = orphan;
			input.addEventListener('change', save);
			return input;
		};
		if (marker.role === 'custom') custom = customRow();
		threadSelect.addEventListener('change', save);
		roleSelect.addEventListener('change', () => {
			// Choosing Custom asks for its text first; the card changes when the text is entered.
			if (roleSelect.value === 'custom' && !custom) { custom = customRow(); custom.focus(); return; }
			save();
		});
		// A card without a Thread note can only be reassigned; its Role waits for a known Thread.
		roleSelect.disabled = orphan;
		if (orphan) this.contextWarning(properties, 'This card\'s Thread has no note in this project. Choose a Thread, or create its note from Storylines.');
	}
	private cardTypeProperties(properties: HTMLElement, node: PlanningCanvasObject, marker: ReturnType<typeof readSagaCanvasMetadata>): void {
		const type = this.row(properties, 'Type').createEl('select');
		const canonical = marker?.kind === 'planning-card' && !!marker.plotPointSubtype;
		const storedType = marker?.kind === 'planning-card' ? marker.type ?? '' : 'Idea';
		for (const value of canonical ? ['Plot point'] : PLANNING_CARD_TYPES) type.createEl('option', { text: value, value });
		if (!canonical && !(PLANNING_CARD_TYPES as readonly string[]).includes(storedType))
			type.createEl('option', { text: `Legacy: ${storedType || 'Unspecified'}`, value: storedType, attr: { disabled: '' } });
		type.value = storedType;
		type.disabled = canonical;
		const title = canonical ? null : this.row(properties, 'Title').createEl('input', { cls: 'saga-plot-control', type: 'text', attr: { 'aria-label': 'Title' } });
		if (title) title.value = marker?.kind === 'planning-card' ? marker.title ?? '' : '';
		const storedCategory = marker?.kind === 'planning-card' ? marker.category ?? '' : '';
		const save = () => { void this.plugin.planning.updatePlanningCard(node.id, type.value, storedCategory, title?.value)
			.catch(error => new Notice(error instanceof Error ? error.message : String(error))); };
		type.addEventListener('change', save);
		title?.addEventListener('change', save);
		const beat = plotPoint(node, this.plugin.planning.resolveActiveStructure);
		if (beat) properties.createDiv({ cls: 'saga-plot-property-note', text: beatAssignmentLabel(beat, this.plugin.planning.activeStoryStructure()) });
	}
	private cardRelationships(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, node: PlanningCanvasObject,
		marker: ReturnType<typeof readSagaCanvasMetadata>, expectedText: string): void {
		const edges = snapshot.edges.filter(edge => edge.data.fromNode === node.id || edge.data.toNode === node.id).sort((left, right) => {
			const otherId = (edge: PlanningCanvasObject) => edge.data.fromNode === node.id ? edge.data.toNode : edge.data.fromNode;
			const leftNode = snapshot.nodes.find(item => item.id === otherId(left));
			const rightNode = snapshot.nodes.find(item => item.id === otherId(right));
			const rank = (item: PlanningCanvasObject | undefined) => item ? ['Scenes', 'Chapters', 'Groups', 'Cards'].indexOf(this.relationshipKind(item)) : 4;
			return rank(leftNode) - rank(rightNode) || (leftNode ? this.name(leftNode) : String(otherId(left))).localeCompare(rightNode ? this.name(rightNode) : String(otherId(right)));
		});
		const related = this.section(parent, 'Relationships');
		const beat = plotPoint(node, this.plugin.planning.resolveActiveStructure);
		const groups = new Map<string, HTMLElement>();
		const groupOrder = ['Scenes', 'Chapters', 'Groups', 'Cards', 'Broken'];
		for (const kind of groupOrder.slice(0, 4)) {
			const group = related.createDiv('saga-plot-relationship-group');
			const heading = group.createDiv('saga-plot-relationship-heading');
			heading.createDiv({ cls: 'saga-plot-relationship-label', text: kind });
			this.menuButton(heading, `Add ${kind.toLocaleLowerCase()} relationship`, menu => this.populateRelationshipMenu(menu, node, marker, snapshot,
				snapshot.nodes.filter(item => this.relationshipKind(item) === kind)), false);
			group.createDiv('saga-plot-values'); groups.set(kind, group);
		}
		for (const edge of edges) {
			const otherId = edge.data.fromNode === node.id ? edge.data.toNode : edge.data.fromNode;
			if (typeof otherId !== 'string') continue;
			const other = snapshot.nodes.find(item => item.id === otherId);
			const kind = !other ? 'Broken' : this.relationshipKind(other);
			let group = groups.get(kind);
			if (!group) {
				group = related.createDiv('saga-plot-relationship-group');
				group.createDiv('saga-plot-relationship-heading').createDiv({ cls: 'saga-plot-relationship-label', text: kind });
				group.createDiv('saga-plot-values'); groups.set(kind, group);
			}
			const values = group.querySelector('.saga-plot-values') as HTMLElement;
			const chip = values.createDiv('saga-plot-relationship-pill');
			chip.setAttribute('aria-label', `${kind}: ${other ? this.name(other) : 'Missing object'}`);
			if (other) {
				const semantic = plotRelationshipColor(other, this.plugin.planning.threads, this.plugin.planning.resolveActiveStructure);
				if (semantic) {
					chip.classList.add(semantic.className);
					chip.style.setProperty('--saga-plot-semantic-color', semantic.color);
				}
				this.chipTarget(chip, this.name(other), planningDisplayName(other).tooltip,
				() => this.plugin.planning.showPlanningObject(other.id), kind === 'Scenes' ? 'file-text' : kind === 'Chapters' || kind === 'Groups' ? 'folder' : 'sticky-note');
			} else chip.createSpan({ text: `Missing object ${otherId}` });
			this.quietIconButton(chip, 'x', `Remove relationship to ${other ? this.name(other) : 'missing object'}`, async () => {
				this.assertScope(snapshot.projectId, snapshot.canvasPath);
				if (beat && !beat.storedOnly && beat.structure === this.plugin.planning.activeStoryStructure() && other
					&& edge.data.fromNode === node.id && (kind === 'Scenes' || kind === 'Chapters')) {
					await this.plugin.planning.unassignBeat(this.beatRef(snapshot, node, beat), other.id,
						edges.filter(item => item.data.fromNode === node.id && item.data.toNode === other.id).map(item => item.id));
				} else this.plugin.planning.disconnectPlanningEdge(edge.id, String(edge.data.fromNode), String(edge.data.toNode));
			});
		}
		if (!edges.length) related.createEl('p', { cls: 'saga-plot-empty', text: 'No relationships connected.' });
		const add = this.menuButton(related, 'Add relationship', menu => {
			this.populateRelationshipMenu(menu, node, marker, snapshot, snapshot.nodes);
		});
		add.className += ' saga-plot-dashed-add';
		if (marker?.kind === 'planning-card' && (marker.type === 'Promise' || marker.type === 'Payoff')) {
			const contexts = this.section(parent, 'Plot context');
			const isPromise = marker.type === 'Promise';
			const graphRelationships = this.plugin.planning.graph.all();
			const related = graphRelationships.filter(item => isPromise ? item.promiseId === node.id : item.payoffIds.includes(node.id));
			const primaryCard = this.primaryContextCard(contexts, marker.type, expectedText, () => this.plugin.planning.showPlanningObject(node.id));
			if (!related.length) this.contextWarning(primaryCard, isPromise ? 'No payoff connected yet.' : 'No Promise path resolved.');
			for (const relation of related) {
				const issues = promiseIssueLabels(relation);
				if (issues.length) this.contextWarning(primaryCard, issues.join(' · '));
				const others = marker.type === 'Promise' ? relation.payoffIds : [relation.promiseId];
				for (const id of others) {
					const other = snapshot.nodes.find(item => item.id === id);
					const sceneIds = isPromise ? relation.payoffSceneIds : relation.introducingSceneIds;
					const destination = sceneIds.map(sceneId => snapshot.nodes.find(item => item.id === sceneId)).find((item): item is PlanningCanvasObject => !!item) ?? other;
					this.reciprocalContextRow(contexts, isPromise ? 'Payoff' : 'Promise', destination ? this.name(destination) : `Missing object (${id})`,
						destination ? () => this.plugin.planning.showPlanningObject(destination.id) : () => this.plugin.planning.showPlanningObject(id),
						destination ? planningDisplayName(destination).tooltip : '');
				}
			}
		}
	}
	private relationship(parent: HTMLElement, snapshot: PlanningCanvasSnapshot, edge: PlanningCanvasObject): void {
		const source = snapshot.nodes.find(item => item.id === edge.data.fromNode);
		const destination = snapshot.nodes.find(item => item.id === edge.data.toNode);
		this.heading(parent, 'Relationship details', this.name(edge), planningDisplayName(edge).tooltip);
		const section = this.section(parent, 'Connection');
		for (const [label, node] of [['Source', source], ['Destination', destination]] as const) {
			const row = this.row(section, label);
			if (node) this.button(row, this.name(node), () => this.plugin.planning.showPlanningObject(node.id).then(() => {}), planningDisplayName(node).tooltip, { icon: 'crosshair' });
			else row.createSpan({ text: 'Missing object' });
		}
		const canonical = source && plotPoint(source, this.plugin.planning.resolveActiveStructure);
		const targetKind = destination && readSagaCanvasMetadata(destination.data)?.kind;
		section.createDiv({ text: `Semantic type: ${canonical && (targetKind === 'scene' || targetKind === 'chapter-group')
			? !canonical.storedOnly && canonical.structure === this.plugin.planning.activeStoryStructure() ? 'Plot point assignment' : 'Inactive plot point connection'
			: 'Native Canvas connection'}` });
		if (!source || !destination) section.createDiv({ text: 'This connection has a missing endpoint.' });
		else if (plotPoint(destination) && (readSagaCanvasMetadata(source.data)?.kind === 'scene'
			|| readSagaCanvasMetadata(source.data)?.kind === 'chapter-group'))
			section.createDiv({ text: 'Reverse plot-point direction. Connect Plot point → Scene/Chapter.' });
	}
	private name(node: PlanningCanvasObject): string {
		return planningDisplayName(node).label;
	}
	private async openChapterFolder(path: string): Promise<void> {
		await manuscriptManager.selectFolder(this.app, path);
		let leaf = this.app.workspace.getLeavesOfType('manuscript-stack-view')[0];
		if (!leaf) {
			leaf = this.app.workspace.getLeaf('tab');
			await leaf.setViewState({ type: 'manuscript-stack-view', active: true, state: { pinned: true } });
		}
		await this.app.workspace.revealLeaf(leaf);
	}
}
