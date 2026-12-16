import { editStorylineKnowledge } from './knowledge/knowledge-storylines';
import { classifyPlotlineNote } from './storylines/planning-plotlines';
import { classifyThreadNote } from './storylines/planning-threads';
import { structureSwitchImpact } from './structure/story-structure-switch';
import { openStructureLibrary, type StructureLibraryStore } from './structure/story-structure-library';
import { customCatalogue, customCardFields, isCustomId, projectCatalogue, revisionChanges, type CustomStructure } from './structure/custom-story-structures';
import { revisionCardChanges } from './structure/story-structure-revision';
import { ButtonComponent, getFrontMatterInfo, Modal, Notice, parseYaml, TFile, TFolder, type App, type EventRef, type WorkspaceLeaf } from 'obsidian';
import { StaleLinkSnapshotError, type LoreLinkDocuments } from '../lore/linking/lore-link-documents';
import { get } from 'svelte/store';
import { activeNotePathStore, currentlySelectedNodes } from '../core/store';
import { configuredPathContains, configuredPathKey } from '../core/projects';
import { formatSagaBookValue } from '../lore/lore-book-values';
import { createFileViaTemporaryRename, validMarkdownTitle } from '../shared/safe-file-create';
import {
	buildPlotlineNote,
	createPlotlineId,
	createSeriesStorylineId,
	isSeriesStorylineId,
	PLOTLINE_FIELDS,
	plotlineColor,
	plotlineNameKey,
	PlotlineIndex,
	PLOTLINES_FOLDER,
	resolveProjectFolder,
	SERIES_STORYLINE_FIELD,
	type PlotlineIssue,
	type PlotlineRecord,
	type ProjectFolderResolution,
} from './storylines/planning-plotlines';
import {
	deriveMembership,
	plotlineLink,
	removePlotlineEntry,
	repairByExactName,
	repairRenamedEntries,
	replacePlotlineEntry,
	resolveSceneMembership,
	scenePlotlineLine,
	type PlotlineMembership,
	type ScenePlotlineLine,
	type SceneMembershipEntry,
	parsePlotlineEntry,
	preferOwnNote,
} from './storylines/planning-plotline-membership';
import {
	buildPlotlineBase,
	buildSeriesPlotlineBase,
	PLOTLINE_BASE_FILE,
	PLOTLINE_BASE_PROJECT_KEY,
	plotlineBaseTaken,
	plotlineTimeline,
	SERIES_PLOTLINE_BASE_FILE,
	type PlotlineTimeline,
} from './storylines/planning-plotline-base';
import { buildStoryStructureBase, plotPointTargets, STORY_STRUCTURE_BASE_FILE, storyStructureBaseTaken, type PacingBasis } from './structure/planning-story-structure';
import { measureTextStatistics, type SceneTextMetrics } from '../manuscript/manuscript-metrics';
import { buildProjectStatisticsBase, PROJECT_STATISTICS_BASE_FILE, projectStatisticsBaseTaken, type PlotPointInput, type ThreadCardInput } from '../statistics/project-statistics';
import { buildSeriesStatisticsBase, SERIES_STATISTICS_BASE_FILE } from '../statistics/series-statistics';
import { buildLoreExplorerBase, buildSeriesLoreExplorerBase, LORE_EXPLORER_BASE_FILE, loreExplorerBaseTaken, SERIES_LORE_EXPLORER_BASE_FILE } from '../lore/explorer/lore-explorer';
import { baseRefused, createBaseIfAbsent, type BaseCreationResult } from '../shared/base-files';
import { chapterFieldValue, readChapterFields, type ChapterField, type ChapterMarker } from './chapters/chapter-fields';
import { createOrderedChapterFolder, moveOrderedSceneToFolder } from './scenes/planning-scene-files';
import { canvasBook, chapterCreationStep, chapterFolderTitle, refreshedEdgeSides, sceneChapterFolder, type EdgeSidesChange } from './scenes/planning-chapter-sync';
import { reviewImportedCanvas } from './scenes/planning-import-review';
import type { ScrivenerProposal } from '../scrivener/scrivener-proposal';
import { buildSceneFieldEdit, readSceneFields, readSceneList, readScenePov, SCENE_FIELDS, sceneTension, sceneWordGoal, type SceneFieldRef, type SceneFieldValue } from './scenes/planning-scene-fields';
import { typeChangeColor } from './canvas/planning-colors';
import { connectedTextAddition, semanticEdgeColor } from './canvas/planning-connected-text';
import { storyPacing, type StoryPacing } from './structure/story-pacing';
import { isCutChapter } from '../manuscript/manuscript-exclusion';
import { PLANNING_COLORS } from './canvas/planning-colors';
import { assignableTargets, beatCardPlanning, beatInventory, isOrdinaryIdea, type BeatPlanning, type BeatTarget } from './structure/beat-inventory';
import { orderBinderPaths } from '../binder/binder-selection';
import { stripBinderOrderPrefix } from '../binder/binder-items';
import { openAddSceneDestination, SceneCreatedChapterError, type SceneDestination } from './scenes/planning-add-scene-modal';
import { actFolder, placedBySaga, chapterAtCard, chapterFolder, chapterForScenePath, chapterForSelection, groupAtPosition, missingPlotPoints, beatCardState, unresolvedBeatClaim, plotPoint, withBeatSynopsis, validChapterFolderPath } from './planning-model';
import { builtInStoryCatalogue, storyStructureDefinition, type StoryCatalogueResolver, type StoryStructureId } from './structure/planning-plot-structures';
import { PlanningCanvasFile } from './canvas/planning-canvas-file';
import { PlanningGraph } from './promises/planning-graph';
import { currentPayoffEndpoint, payoffChoices, type PayoffChoice, type PayoffSelection } from './promises/planning-payoff';
import { promiseTracking, type PromiseCardProblem, type PromiseRow } from './promises/planning-promises';
import { cardContentIdentity, planningCardEdit } from './canvas/planning-card';
import { planningBox, type PlanningBox, type PlanningGeometryChange } from './canvas/planning-layout';
import { placeAssignedPlotPoint, placeChapter, placeConnectedCard, placePlotPoints, placeThreadEvent, type ConnectedPlacement, type Placement } from './canvas/layout/placement';
import { facingSides, type ConnectionSides } from './canvas/layout/connections';
import { threadLine, type ThreadLine } from './canvas/layout/thread-line';
import { SAGA_SCENE_ID_PROPERTY } from './scenes/planning-scene-identity';
import { hasChapterSubfolder, PlanningSceneSync, type ChapterReconcileResult } from './scenes/planning-scene-sync';
import { plotlineFocus, promiseFocus, sameFocusTarget, threadFocus, type PlanningFocusIds, type PlanningFocusTarget } from './storylines/planning-focus';
import {
	buildThreadNote,
	compareThreads,
	createThreadId,
	isThreadId,
	isThreadRole,
	nextThreadCard,
	planOrphanThreadNote,
	rewriteThreadCardText,
	THREAD_ROLES,
	threadCanvasState,
	threadCardHeader,
	threadHeaderChanges,
	THREAD_FIELDS,
	ThreadNoteIndex,
	THREADS_FOLDER,
	type ThreadEventMarker,
	type ThreadRecord,
} from './storylines/planning-threads';
import { connectionDropOrigin, projectThreadEntries, resolvedThreadIds, sceneCardPath, threadEdgeEnds, ThreadIndex, type ThreadRename } from './storylines/planning-thread-projection';
import { openThreadCreateModal, openThreadEventModal, type ThreadLineChoice } from './storylines/planning-thread-modal';
import { trashVaultEntry } from '../shared/vault-trash';
import {
	continuationCandidates,
	deriveSeriesStorylines,
	SeriesMemberNotes,
	seriesStorylineEntries,
	seriesStorylineKeysByPath,
	storylineChainOf,
	threadResolution,
	type MemberStorylineNotes,
	type SeriesStorylineCandidate,
	type SeriesStorylineCandidateGroup,
	type SeriesStorylineContext,
	type SeriesStorylineEntry,
	type SeriesStorylines,
	type StorylineKind,
	type ThreadResolution,
} from './storylines/planning-series-storylines';
import {
	PlanningCanvasAdapter,
	readSagaCanvasMetadata,
	type CanvasSide,
	type PlanningCanvasScope,
	type PlanningCanvasObject,
	type PlanningCanvasSnapshot,
	type SagaCanvasMetadata,
} from './canvas/planning-canvas-adapter';

export type PlanningScope = PlanningCanvasScope;

/** Settings-backed project-folder associations (`main.ts`); folder names are never derived from project IDs. */
export interface ProjectFolderHost {
	/** The project's folder among `planningRoot`'s direct children; null when the root is unavailable. */
	resolve(projectId: string, planningRoot: string): ProjectFolderResolution | null;
	/** Associates the proposed project folder and creates it; returns its path. */
	claim(projectId: string): Promise<string>;
	/** The project's associated Trash folder path, or null while none is associated. */
	trashFolder(projectId: string): string | null;
	/** Associates the project's Trash folder on first use and creates it; returns its path. */
	claimTrash(projectId: string): Promise<string>;
	/** Changes whenever any project-folder association changes, so bindings re-resolve without a vault event. */
	associationKey(): string;
}

/** Where the project-selected story structure lives (`SagaProject.storyStructure`, owned by the plugin settings). */
export interface StoryStructureStore {
	get(projectId: string): StoryStructureId | null;
	custom?: StructureLibraryStore;
	set(projectId: string, structure: StoryStructureId, validate: () => void, adoption?: CustomStructure): Promise<void>;
}

/** A canonical beat card as the Beat Sheet read it; every write checks the card still is exactly this beat. */
export interface BeatCardRef { projectId?: string; canvasPath?: string; nodeId: string; cardId: string; structure: StoryStructureId; subtype: string }

/** One Chapter group, by its stable ID on one project's registered Canvas. */
export interface ChapterRef { projectId: string; canvasPath: string; chapterId: string }
/** A Chapter to edit: its group, or a manuscript folder whose group may not exist yet. */
export type ChapterTarget = ChapterRef | { projectId: string; canvasPath: string; folder: TFolder };

/** Beat Sheet planning changes; `null` clears a target or primary scene, `false` clears a flag. */
export interface BeatPlanningPatch { developed?: boolean; omitted?: boolean; target?: BeatTarget | null; primaryScene?: string | null }

/** Quiet period after the last metadata/file event before a Plotline rename is repaired in scenes. */
const RENAME_REPAIR_SETTLE_MS = 750;

type PlotlineEntriesTransform = (entries: readonly string[]) => string[] | null;
const THREAD_CARD_SIZE = { width: 260, height: 140 } as const;
const PROMISE_CARD_SIZE = { width: 260, height: 140 } as const;
const ROOM_REFUSED = 'Could not make room on the Planning Canvas; nothing was added.';
/** An addition that failed but left its new card on the Canvas: the room made for it stays, so nothing moves onto the card. */
class RoomStays extends Error {}
const PLOT_POINT_SIZE = { width: 260, height: 140 } as const;
/** The identity a copied Canvas object must not share with its original. */
function markerIdentity(marker: Extract<SagaCanvasMetadata, { kind: 'chapter-group' | 'act-group' | 'planning-card' }>): string {
	return `${marker.kind}:${marker.kind === 'chapter-group' ? marker.chapterId : marker.kind === 'act-group' ? marker.actId : marker.cardId}`;
}

/** What Add promise captured when its menu opened; everything is checked again before a write. */
export interface PromiseInvocation { file: TFile; path: string; projectId: string; canvasPath: string; sceneId: string | null }

export interface PlotlineCreateInput {
	name: string;
	type?: string;
	summary?: string;
	color?: string | null;
}

export interface ThreadCreateInput {
	name: string;
	summary?: string;
	color?: string | null;
}

/** Edit plotline: every Plotline value; the name is the note name. */
export interface PlotlineEditInput {
	name: string;
	type: string;
	summary: string;
	status: string;
	color: string | null;
}

/** Edit thread: every Thread-wide value; the name is the note name. */
export interface ThreadEditInput {
	name: string;
	summary: string;
	resolved: boolean;
	color: string | null;
}

/** A Thread event from Saga's creation flows; `scene` is the card to attach to, as the dialog saw it. */
export interface ThreadEventInput {
	role: string;
	customRole?: string;
	scene?: { nodeId: string; path: string } | null;
	/** Canvas-menu position; otherwise the card goes right of the scene, else the default insertion rule. */
	origin?: { x: number; y: number };
	/** A native connection dragged out of a Thread card: the new card is connected from it with these sides. */
	connectFrom?: { nodeId: string; fromSide: CanvasSide; toSide: CanvasSide } | null;
	/**
	 * Also connect the event of the same Thread before it in the manuscript (or the first one, when it comes first), and
	 * take over a plain line from that event to the next. Only with an attached scene; planned again on submit.
	 */
	connectPrevious?: boolean;
}

export interface ThreadDialogOptions {
	threadId?: string;
	/** Create thread only: continue this earlier Series segment (name and color prefilled). */
	continueFrom?: SeriesStorylineSource;
	sceneNodeId?: string;
	origin?: { x: number; y: number };
	connectFrom?: ThreadEventInput['connectFrom'];
}

/**
 * An earlier Series segment (or unconnected entity) as the Plot panel saw it. Every Series storyline action
 * revalidates it against the current derivation and refuses when anything differs.
 */
export interface SeriesStorylineSource {
	kind: StorylineKind;
	projectId: string;
	/** Local Plotline/Thread ID. */
	id: string;
	path: string;
	/** Its Series storyline ID when it is already part of a chain, else null. */
	storylineId: string | null;
	/**
	 * The active project the chooser was opened for: the continuation or connection is made there or not at all,
	 * so a project switch while a dialog is open can never create or connect in another book.
	 */
	targetProjectId: string;
}

/** Series-level storylines for the Series views; see `PlanningService.seriesStorylineView`. */
export interface SeriesStorylineView {
	storylines: SeriesStorylines;
	/** Connected chains, then unconnected local entities qualified by project (`seriesStorylineEntries`). */
	plotlines: readonly SeriesStorylineEntry[];
	threads: readonly SeriesStorylineEntry[];
	/** Entry keys of a member scene's valid Plotline/Thread links (links to another project's notes don't count). */
	sceneStorylines(projectId: string, scenePath: string): { plotlines: readonly string[]; threads: readonly string[] };
}

/** A local Plotline/Thread of the active project, as the Plot panel saw it. */
export interface SeriesStorylineLocal {
	kind: StorylineKind;
	id: string;
	path: string;
	storylineId: string | null;
}

export interface PlanningContext {
	projectId: string;
	canvasPath: string;
	selectedIds: readonly string[];
}

function samePath(left: string, right: string): boolean {
	return left.replace(/\\/gu, '/').toLocaleLowerCase() === right.replace(/\\/gu, '/').toLocaleLowerCase();
}

/** The Planning Bases an explicit "Create … Base" command can create; `series` ones live at the Series Planning root. */
export type PlanningBaseKind = 'plotlines' | 'story-structure' | 'statistics' | 'lore-explorer' | 'series-plotlines' | 'series-statistics' | 'series-lore-explorer';
const PLANNING_BASES: Readonly<Record<PlanningBaseKind, { file: string; series: boolean }>> = {
	'plotlines': { file: PLOTLINE_BASE_FILE, series: false },
	'story-structure': { file: STORY_STRUCTURE_BASE_FILE, series: false },
	'statistics': { file: PROJECT_STATISTICS_BASE_FILE, series: false },
	'lore-explorer': { file: LORE_EXPLORER_BASE_FILE, series: false },
	'series-plotlines': { file: SERIES_PLOTLINE_BASE_FILE, series: true },
	'series-statistics': { file: SERIES_STATISTICS_BASE_FILE, series: true },
	'series-lore-explorer': { file: SERIES_LORE_EXPLORER_BASE_FILE, series: true },
};

function childPath(root: string, name: string): string {
	const key = configuredPathKey(root);
	return key ? `${key}/${name}` : name;
}

function viewFilePath(leaf: WorkspaceLeaf): string | null {
	try {
		const view = leaf.view as unknown as { file?: { path?: unknown }; getViewType?: () => string };
		if (view.getViewType?.() !== 'canvas') return null;
		return typeof view.file?.path === 'string' ? view.file.path : null;
	} catch { return null; }
}

/** Project-scoped Planning state. Live adapters remain keyed by Canvas view instance. */
export class PlanningService {
	readonly graph = new PlanningGraph();
	/** The native editor-menu event is synchronous. Retain choices only for the current closed file revision. */
	private closedPayoffs: { file: TFile; projectId: string; mtime: number; size: number; choices: PayoffChoice[] } | null = null;
	private payoffRevision = 0;
	private adapters = new Map<WorkspaceLeaf, PlanningCanvasAdapter>();
	private events: EventRef[] = [];
	private scopeKey: string | null = null;
	private disposed = false;
	private sync: PlanningSceneSync | null = null;
	private preferredLeaf: WorkspaceLeaf | null = null;
	private pendingDeletion = new Set<string>();
	private listeners = new Set<() => void>();
	private markerOwners = new Map<string, string>();
	private moveQueue: Promise<void> = Promise.resolve();
	/** A manuscript restructuring owns every Planning write while it runs; events are skipped and `rescan` re-indexes. */
	private held = false;
	private readonly plotlineIndex = new PlotlineIndex();
	/** Thread notes share the Plotline index's project folder binding and event entry points. */
	private readonly threadIndex = new ThreadNoteIndex();
	private plotlineScope: PlanningScope | null = null;
	private plotlineFolder: ProjectFolderResolution | null = null;
	private plotlineGeneration = 0;
	private membershipRevision = 0;
	private membershipCache: { key: readonly unknown[]; value: PlotlineMembership } | null = null;
	private pendingRenames: { projectId: string; oldPath: string; id: string }[] = [];
	private renameRepairTimer: number | null = null;
	private activationRepairKey: string | null = null;
	/** Presentation-only Focus per live Canvas leaf; never persisted, cleared on scope change and unload. */
	private focusByLeaf = new Map<WorkspaceLeaf, PlanningFocusTarget>();
	private storylinePresentationKey: readonly unknown[] = [];
	/** Scene → Thread participation for the registered Canvas; the one derivation per file. */
	private readonly threadParticipation = new ThreadIndex();
	/** Scenes whose `saga-scene-threads` write failed (busy, conflicted, non-list); retried on the next trigger. */
	private threadRetry = new Map<string, string>();
	private pendingThreadRenames: (ThreadRename & { projectId: string })[] = [];
	private threadReconcileQueued = false;
	/** One queued Resolution-card sync at a time; it re-reads the Canvas when it runs. */
	private resolutionSyncQueued = false;
	/** Notes whose automatic "resolved" write failed this scope; reported once, retried on the next trigger. */
	private resolutionFailures = new Set<string>();
	/** Set once Saga's Bases view is registered (Obsidian ≥ 1.10); without it no Base is created. */
	private plotlineBaseEnabled = false;
	/** Scope whose Base was already ensured on activation; a Plotline creation always ensures again. */
	private plotlineBaseKey: string | null = null;
	private plotlineBaseRun: Promise<void> | null = null;
	/** Set once Saga's Story structure Bases view is registered; without it `Story structure.base` is never created. */
	private storyStructureBaseEnabled = false;
	/** Scope whose Story structure Base was already ensured on activation. */
	private storyStructureBaseKey: string | null = null;
	/** Set once Saga's Project statistics Bases view is registered; without it `Project statistics.base` is never created. */
	private projectStatisticsBaseEnabled = false;
	/** Set once Saga's Series statistics Bases view is registered; without it `Series statistics.base` is never created. */
	private seriesStatisticsBaseEnabled = false;
	/** Set once Saga's Lore explorer Bases view is registered; without it `Lore explorer.base` is never created. */
	private loreExplorerBaseEnabled = false;
	/**
	 * Saved-document text metrics of tracked scenes (Story structure and Project and Series statistics share them),
	 * keyed by path and invalidated by file mtime/size, so only changed scenes are re-read.
	 */
	private sceneMetrics = new Map<string, { mtime: number; size: number; metrics: SceneTextMetrics }>();
	/** Member scenes each open Series statistics view last read; pruning keeps them (released when the view unloads). */
	private readonly seriesMetricPaths = new Map<object, ReadonlySet<string>>();
	private switchingStructure = false;
	/** Opens (or reveals) the Beat Sheet, at a beat card when given; set by the plugin, which owns the view. */
	private beatSheetOpener: ((nodeId?: string) => void) | null = null;
	private storyStructureStore: StoryStructureStore | null = null;
	/** Settings-backed project-folder associations; without it only an existing legacy folder is recognized. */
	private folderHost: ProjectFolderHost | null = null;
	private folderAssociationKey = '';
	/** The active project's Series (current members in Series order), or null for a standalone project. */
	private seriesContext: () => SeriesStorylineContext | null = () => null;
	private seriesContextKey = '';
	/** Read-only Plotline/Thread indexes of the other Series members; bound lazily by `seriesStorylines`. */
	private readonly seriesNotes = new SeriesMemberNotes();
	private seriesCache: { key: readonly unknown[]; value: SeriesStorylines | null } | null = null;
	private seriesViewCache: { storylines: SeriesStorylines; value: SeriesStorylineView } | null = null;

	constructor(private app: App, private getScope: () => PlanningScope | null,
		private documents?: LoreLinkDocuments, private getProjectName: () => string = () => 'Project',
		private openPlotPanel: () => void = () => {}, private togglePlotPanel: () => void = this.openPlotPanel,
		private isPlotPanelOpen: () => boolean = () => false) {
		if (documents) this.sync = new PlanningSceneSync(app, documents,
			() => this.liveAdapter(),
			() => { for (const adapter of this.adapters.values()) adapter.refresh(); },
			(source, origin, contentNodeIds) => this.mirrorChapterChanges(source, origin, contentNodeIds),
			(id, origin, demote) => { for (const adapter of this.adapters.values()) if (adapter !== origin) {
				if (demote) adapter.demoteSceneCard(id, false);
				else adapter.removeSceneCard(id, false);
			} });
		this.events.push(app.workspace.on('layout-change', () => this.refresh()));
		this.events.push(app.workspace.on('active-leaf-change', leaf => { if (leaf && this.adapters.has(leaf)) this.preferredLeaf = leaf; this.refresh(); this.emit(); }));
		this.events.push(app.workspace.on('file-open', () => this.refresh()));
	}

	/** Before a manuscript restructuring reads Canvas bytes: every live Planning Canvas saves its pending state. */
	async flushLiveCanvases(): Promise<void> {
		for (const adapter of [...this.adapters.values()]) await adapter.flushBeforeFileMove();
	}

	/** Stop Planning reacting to vault, metadata and live Canvas events, and let queued work finish. */
	async hold(): Promise<void> {
		this.held = true;
		await this.sync?.idle();
		await this.moveQueue;
	}

	/** After a restructuring that owned its Canvas writes: rebuild the scene and Chapter index once. */
	rescan(): void {
		this.held = false;
		// `configure` ignores an unchanged scope; clearing it first runs the full initialization, which adopts markers.
		this.sync?.configure(null);
		this.scopeKey = null;
		this.refresh();
	}

	/** Rebinds only the registered primary Canvas in every live matching leaf. */
	refresh(changedCanvasPath?: string): void {
		if (this.disposed || this.held) return;
		let scope: PlanningScope | null;
		try { scope = this.getScope(); }
		catch { this.sync?.configure(null); this.clearAdapters(); this.scopeKey = null; this.resolvePlotlines(null, true); return; }
		const key = scope ? [scope.projectId, scope.manuscriptRoot, scope.planningRoot, scope.canvasPath].join('\u0000') : null;
		const scopeChanged = key !== this.scopeKey;
		if (scopeChanged) {
			this.closedPayoffs = null; this.payoffRevision++;
			this.clearAdapters();
			this.markerOwners.clear();
			this.threadParticipation.reset(); this.threadRetry.clear(); this.pendingThreadRenames = []; this.resolutionFailures.clear();
			// Metrics are validated by mtime/size, so a project switch only drops what no Series view still reads.
			this.scopeKey = key; this.plotlineBaseKey = null; this.storyStructureBaseKey = null; this.pruneSceneMetrics([]);
			this.folderAssociationKey = this.folderHost?.associationKey() ?? '';
			this.seriesNotes.reset(); this.seriesContextKey = this.currentSeriesContextKey();
			this.sync?.configure(scope);
			this.resolvePlotlines(scope, true);
			this.scheduleActivationRepair();
			if (scope) this.queueThreadProjection(scope, 'all');
			this.emit();
		} else {
			// Series rename, reorder, join or leave: presentation only, re-derived from the current members.
			const seriesKey = this.currentSeriesContextKey();
			// A project that joined a Series gets that Series' Plotline Base ensured again.
			if (seriesKey !== this.seriesContextKey) { this.seriesContextKey = seriesKey; this.seriesNotes.invalidate(); this.plotlineBaseKey = null; this.emit(); }
			// A claimed, migrated or natively renamed project folder changes only its association.
			const folderKey = this.folderHost?.associationKey() ?? '';
			if (folderKey !== this.folderAssociationKey) {
				this.folderAssociationKey = folderKey;
				const seriesChanged = this.seriesNotes.invalidate();
				if (this.resolvePlotlines(scope) || seriesChanged) this.emit();
			}
		}
		if (!scope?.canvasPath || !scope.manuscriptRoot || !scope.planningRoot) return;
		let leaves: Set<WorkspaceLeaf>;
		try { leaves = new Set(this.app.workspace.getLeavesOfType('canvas')); }
		catch { this.clearAdapters(); return; }
		// Focus survives view recreation in the same leaf, but not the leaf leaving the registered Canvas.
		for (const leaf of [...this.focusByLeaf.keys()])
			if (!leaves.has(leaf) || !samePath(viewFilePath(leaf) ?? '', scope.canvasPath)) this.focusByLeaf.delete(leaf);
		const hadLiveCanvas = this.adapters.size > 0;
		for (const [leaf, adapter] of this.adapters) {
			if (!leaves.has(leaf) || !samePath(viewFilePath(leaf) ?? '', scope.canvasPath)
				|| adapter.viewIdentity !== leaf.view) {
				adapter.dispose(); this.adapters.delete(leaf); this.emit();
			}
		}
		for (const leaf of leaves) {
			if (!samePath(viewFilePath(leaf) ?? '', scope.canvasPath)) continue;
			const adapter = this.adapters.get(leaf);
			if (adapter && !adapter.isDisposed) {
				try { adapter.refresh(); }
				catch { adapter.dispose(); this.adapters.delete(leaf); }
			} else {
				adapter?.dispose(); this.adapters.delete(leaf);
				try { this.adapters.set(leaf, new PlanningCanvasAdapter(this.app, leaf, scope,
					removed => { this.preferredLeaf = leaf; this.planningCanvasChanged(leaf, removed); },
					(nodeId, path) => { this.preferredLeaf = leaf; this.confirmManagedDeletion(nodeId, path); },
					path => this.sync?.shouldPresentPending(path) ?? false,
					origin => { this.preferredLeaf = leaf; this.openAddSceneDialog(undefined, undefined, origin); },
					{ addChapter: origin => { this.preferredLeaf = leaf; this.promptAddChapter(origin); },
						addPlotPoints: origin => { this.preferredLeaf = leaf; this.requestAddPlotPoints(origin); },
						changeStoryStructure: origin => { this.preferredLeaf = leaf; this.openStoryStructurePicker(origin); },
						newThread: origin => { this.preferredLeaf = leaf; void this.openThreadDialog('create', { origin }, leaf); },
						addThreadEvent: origin => { this.preferredLeaf = leaf; void this.openThreadDialog('event', { origin }, leaf); },
						addThreadEventFrom: (nodeId, drop) => {
							this.preferredLeaf = leaf;
							void this.openThreadDialog('event', { origin: connectionDropOrigin(drop, drop.toSide, THREAD_CARD_SIZE),
								connectFrom: { nodeId, fromSide: drop.fromSide, toSide: drop.toSide } }, leaf);
						},
						reconcileChapters: () => { this.preferredLeaf = leaf; this.runChapterReconciliation(); },
						openBeatSheet: nodeId => { this.preferredLeaf = leaf; this.beatSheetOpener?.(nodeId); },
						plot: () => { this.preferredLeaf = leaf; this.togglePlotPanel(); } },
					() => { this.preferredLeaf = leaf; this.emit(); }, {
						read: async path => (await this.sceneFields(path)).summary as string,
						write: async (path, value, expected) => {
							if (this.getScope()?.projectId !== scope.projectId || this.getScope()?.canvasPath !== scope.canvasPath)
								throw new Error('The Planning project changed. Summary was not saved.');
							await this.updateSceneField(path, 'summary', value, expected);
						} }, this.isPlotPanelOpen, {
						plotlineLine: path => this.scenePlotlineLine(path),
						focusIds: snapshot => this.focusIds(leaf, snapshot),
						threadColor: id => this.threadIndex.byId(id)?.color ?? null,
					}, () => this.storyStructureStore?.get(scope.projectId) ?? null, id => this.projectStoryCatalogue(scope.projectId)(id)));
					this.planningCanvasChanged(leaf);
					this.scheduleActivationRepair(); }
				catch { /* This leaf remains an ordinary native Canvas view. */ }
			}
		}
		if (this.adapters.size) {
			this.closedPayoffs = null; this.payoffRevision++;
		} else if (this.sync && (scopeChanged || hadLiveCanvas || changedCanvasPath === scope.canvasPath)) {
			this.closedPayoffs = null; this.payoffRevision++;
			void this.readClosedCanvasForMenus(scope).catch(() => { /* Unreadable Canvas offers no payoff. */ });
		}
	}

	metadataChanged(file: TFile, summary?: string, pov?: string): void {
		if (this.disposed || this.held) return;
		this.membershipEventSeen();
		if (!this.plotlineScope && this.seriesNotes.contains(file.path)) this.seriesNotes.set(file.path, this.frontmatter(file.path));
		else this.plotlinePathChanged(file.path, () => this.setNote(file.path, this.frontmatter(file.path)));
		this.sync?.metadataChanged(file);
		for (const [leaf, adapter] of this.adapters) {
			try { adapter.metadataChanged(file.path, summary, pov); }
			catch { adapter.dispose(); this.adapters.delete(leaf); }
		}
		this.emit();
	}
	fileChanged(file: TFile): void { if (this.held) return; if (!this.disposed) this.membershipEventSeen(); this.sync?.changed(file); }
	fileRenamed(oldPath: string, path: string): void {
		if (this.held) return;
		if (!this.disposed) { this.membershipRevision++;
			if (!this.plotlineScope && this.seriesNotes.bound) {
				if (this.seriesNotes.affectsBinding(oldPath) || this.seriesNotes.affectsBinding(path) || this.app.vault.getAbstractFileByPath(path) instanceof TFolder) this.seriesNotes.invalidate();
				else this.seriesNotes.rename(oldPath,path,() => this.frontmatter(path));
			} else this.plotlineRenamed(oldPath, path); }
		const migrate = () => this.migrateChapterFolders(oldPath, path).catch(this.showError);
		if (this.sync) this.sync.renamed(oldPath, path, migrate);
		else void migrate();
		this.emit();
	}
	fileDeleted(path: string): void {
		if (this.held) return;
		this.membershipRevision++;
		if (!this.disposed) { if (this.seriesNotes.affectsBinding(path)) this.seriesNotes.invalidate(); else this.seriesNotes.removeTree(path); }
		const threadDeleted = this.threadIndex.threads.some(thread => configuredPathContains(path, thread.path));
		const folder = this.plotlineIndex.folderPath;
		if (!this.disposed && folder && configuredPathContains(path, folder)) this.resolvePlotlines(this.plotlineScope, true);
		else if (!this.disposed && folder && configuredPathContains(folder, path)) {
			this.plotlineIndex.removeTree(path); this.threadIndex.removeTree(path);
		}
		this.sync?.deleted(path);
		const scope = this.getScope();
		if (!this.disposed && threadDeleted && scope) this.queueThreadProjection(scope, 'all');
		this.emit();
	}

	/** Valid Plotlines of the active project, sorted by name. Derived; nothing is persisted here. */
	get plotlines(): readonly PlotlineRecord[] { return this.plotlineIndex.plotlines; }
	/** Plotline-like notes in the project folder that are malformed, foreign, or share an ID. Never rewritten. */
	get plotlineIssues(): readonly PlotlineIssue[] { return this.plotlineIndex.issues; }
	/** Set when the project folder cannot be used: duplicate legacy folders, moved out, or a name conflict. */
	get projectFolderIssue(): string | null {
		const state = this.plotlineFolder;
		return state?.status === 'ambiguous'
			? `More than one project folder in the Planning root belongs to this project (${state.names.join(', ')}). Resolve the duplicate before creating Plotlines.`
			: state?.status === 'invalid' ? state.message : null;
	}

	/**
	 * Creates the note (and, lazily, the project and Plotlines folders) without touching any scene.
	 * `seriesStorylineId` is given only by a Series continuation (`continuePlotline`).
	 */
	async createPlotline(input: PlotlineCreateInput, seriesStorylineId?: string): Promise<TFile> {
		const scope = this.getScope();
		if (!scope) throw new Error('Select an active Planning project before creating a Plotline.');
		const name = input.name.trim();
		if (!validMarkdownTitle(name)) throw new Error('Choose a valid Plotline name without path separators, reserved characters, or trailing dots.');
		const color = input.color ? plotlineColor(input.color) : null;
		if (input.color && !color) throw new Error('Plotline color must be a #rrggbb value.');
		if (seriesStorylineId !== undefined && !isSeriesStorylineId(seriesStorylineId)) throw new Error('The Series storyline ID is invalid.');
		const values = { id: createPlotlineId(), project: formatSagaBookValue({ name: this.getProjectName(), id: scope.projectId }),
			type: input.type?.trim() ?? '', summary: input.summary?.trim() ?? '', color, ...(seriesStorylineId ? { seriesStorylineId } : {}) };
		const file = await this.createProjectNote(scope, { noun: 'Plotline', folderName: PLOTLINES_FOLDER, name,
			content: buildPlotlineNote(values), nameTaken: key => this.plotlineIndex.nameTaken(key) });
		// Expose it now; the metadata cache confirms the same values when it indexes the note.
		this.plotlineIndex.set(file.path, { [PLOTLINE_FIELDS.id]: values.id, [PLOTLINE_FIELDS.project]: values.project,
			[PLOTLINE_FIELDS.type]: values.type, [PLOTLINE_FIELDS.summary]: values.summary, [PLOTLINE_FIELDS.color]: color,
			...(seriesStorylineId ? { [SERIES_STORYLINE_FIELD]: seriesStorylineId } : {}) });
		// This creation ensures the Base itself, so the emit below must not start a second attempt.
		this.plotlineBaseKey = this.scopeKey;
		this.emit();
		await this.ensurePlotlineBase();
		return file;
	}

	/** Called after Saga's Plotline timeline Bases view registered; the Base is useless without it. */
	enablePlotlineBase(): void { this.plotlineBaseEnabled = true; this.emit(); }

	/**
	 * `Plotlines.base` at the project folder root, created once the project has a valid Plotline: on
	 * creation, and once per activation (so a deleted Base returns). For a Series member the same moment also
	 * ensures `Series plotlines.base` at the Series Planning root. An existing file of that name (any case,
	 * any kind) is left alone and never overwritten; nothing is ever deleted. One path lookup each, no scan.
	 */
	private ensurePlotlineBase(): Promise<void> {
		const create = async (folderPath: string, fileName: string, content: () => string): Promise<void> => {
			const key = configuredPathKey(folderPath), path = childPath(folderPath, fileName);
			try {
				const folder = key ? this.app.vault.getAbstractFileByPath(key) : this.app.vault.getRoot();
				if (!(folder instanceof TFolder) || plotlineBaseTaken(folder.children.map(child => child.name), fileName)) return;
				await this.app.vault.create(path, content());
			} catch (error) {
				// A file that appeared meanwhile is the Base; anything else is surfaced, never retried in a loop.
				if (!this.app.vault.getAbstractFileByPath(path))
					this.showError(new Error(`Could not create ${fileName}: ${error instanceof Error ? error.message : String(error)}`));
			}
		};
		const run = async (): Promise<void> => {
			const scope = this.plotlineScope, folderPath = this.plotlineIndex.folderPath;
			if (!this.plotlineBaseEnabled || this.disposed || !scope || !folderPath || !this.plotlines.length) return;
			await create(folderPath, PLOTLINE_BASE_FILE, () => buildPlotlineBase(scope.projectId));
			if (this.projectStatisticsBaseEnabled && !this.disposed && this.plotlineScope === scope)
				await create(folderPath, PROJECT_STATISTICS_BASE_FILE, () => buildProjectStatisticsBase(scope.projectId, PLOTLINE_BASE_PROJECT_KEY));
			if (this.loreExplorerBaseEnabled && !this.disposed && this.plotlineScope === scope)
				await create(folderPath, LORE_EXPLORER_BASE_FILE, () => buildLoreExplorerBase(scope.projectId, PLOTLINE_BASE_PROJECT_KEY));
			const series = this.activeSeriesContext();
			if (series && !this.disposed && this.plotlineScope === scope)
				await create(scope.planningRoot, SERIES_PLOTLINE_BASE_FILE, () => buildSeriesPlotlineBase(series.seriesId));
			if (series && !this.disposed && this.plotlineScope === scope) await this.ensureSeriesStatisticsBase(scope);
		};
		// Serialized, so creation and activation never race for the same path.
		const next = (this.plotlineBaseRun ?? Promise.resolve()).then(run, run);
		this.plotlineBaseRun = next;
		return next;
	}

	/** Activation half of `ensurePlotlineBase`: once per scope, only after layout-ready and a populated index. */
	private ensurePlotlineBaseOnActivation(): void {
		this.ensureStoryStructureBaseOnActivation();
		if (!this.plotlineBaseEnabled || this.disposed || !this.scopeKey || this.plotlineBaseKey === this.scopeKey
			|| !this.plotlines.length || !this.app.workspace.layoutReady) return;
		this.plotlineBaseKey = this.scopeKey;
		void this.ensurePlotlineBase();
	}

	/** Called after Saga's Story structure Bases view registered; the Base is useless without it. */
	enableStoryStructureBase(): void { this.storyStructureBaseEnabled = true; this.emit(); }

	/** Called after Saga's Project statistics Bases view registered; the Base is useless without it. */
	enableProjectStatisticsBase(): void { this.projectStatisticsBaseEnabled = true; this.storyStructureBaseKey = null; this.emit(); }

	/** Called after Saga's Series statistics Bases view registered; the Base is useless without it. */
	enableSeriesStatisticsBase(): void { this.seriesStatisticsBaseEnabled = true; this.storyStructureBaseKey = null; this.emit(); }

	/** Called after Saga's Lore explorer Bases view registered; the Base is useless without it. */
	enableLoreExplorerBase(): void { this.loreExplorerBaseEnabled = true; this.storyStructureBaseKey = null; this.emit(); }

	/**
	 * `Series statistics.base` and `Series lore explorer.base` at the Series Planning root, for a current Series
	 * member only, ensured with the project-folder Bases while their views are registered. An existing file of that
	 * name (any case, any kind) is never overwritten, nothing is deleted, and a failure is one Notice per Base that
	 * never fails the edit or activation that triggered it.
	 */
	private async ensureSeriesStatisticsBase(scope: PlanningScope): Promise<void> {
		const series = this.activeSeriesContext();
		if (this.disposed || !series) return;
		const bases = [
			{ enabled: this.seriesStatisticsBaseEnabled, file: SERIES_STATISTICS_BASE_FILE, build: () => buildSeriesStatisticsBase(series.seriesId) },
			{ enabled: this.loreExplorerBaseEnabled, file: SERIES_LORE_EXPLORER_BASE_FILE, build: () => buildSeriesLoreExplorerBase(series.seriesId) },
		];
		const key = configuredPathKey(scope.planningRoot);
		for (const base of bases) {
			if (!base.enabled || this.disposed) continue;
			const path = childPath(scope.planningRoot, base.file);
			try {
				const folder = key ? this.app.vault.getAbstractFileByPath(key) : this.app.vault.getRoot();
				if (!(folder instanceof TFolder) || plotlineBaseTaken(folder.children.map(child => child.name), base.file)) continue;
				await this.app.vault.create(path, base.build());
			} catch (error) {
				if (!this.app.vault.getAbstractFileByPath(path))
					this.showError(new Error(`Could not create ${base.file}: ${error instanceof Error ? error.message : String(error)}`));
			}
		}
	}

	/**
	 * Whether the explicit "Create … Base" command for `kind` applies: its Saga Bases view is registered, and a
	 * Series Base needs the active project to be a current member of an existing Series.
	 */
	baseAvailable(kind: PlanningBaseKind): boolean {
		if (this.disposed || !this.baseEnabled(kind)) return false;
		if (!PLANNING_BASES[kind].series) return true;
		let context: SeriesStorylineContext | null;
		try { context = this.seriesContext(); } catch { return false; }
		let scope: PlanningScope | null;
		try { scope = this.getScope(); } catch { return false; }
		return !!context && (!scope || context.members.some(member => member.id === scope.projectId));
	}

	/** The existing Pacing Base in the active project's resolved folder. Reading this never creates a folder or file. */
	existingStoryStructureBase(): TFile | null {
		const scope = this.getScope(), folder = this.plotlineFolder;
		if (!scope || this.plotlineScope?.projectId !== scope.projectId || folder?.status !== 'ready') return null;
		const owner = this.app.vault.getFolderByPath(childPath(scope.planningRoot, folder.name));
		const file = owner?.children.find(child => child.name.toLowerCase() === STORY_STRUCTURE_BASE_FILE.toLowerCase());
		return file instanceof TFile ? file : null;
	}

	async openStoryStructureBase(projectId: string, expectedFile?: TFile | null): Promise<void> {
		if (projectId !== this.activeScope?.projectId) throw new Error('The active project changed.');
		if (!this.baseAvailable('story-structure')) throw new Error('Enable Bases to open Pacing.');
		let file = this.existingStoryStructureBase();
		if (expectedFile && file !== expectedFile) throw new Error('The Pacing Base moved or was deleted.');
		if (!file) {
			const result = await this.createBase('story-structure', projectId);
			if (result.status === 'unavailable' || result.status === 'failed') throw new Error(result.message);
			file = this.app.vault.getFileByPath(result.path);
		}
		if (projectId !== this.activeScope?.projectId) throw new Error('The active project changed.');
		if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'base')
			throw new Error('The Story structure Base path is occupied by another item.');
		const open = this.app.workspace.getLeavesOfType('bases').find(leaf => 'file' in leaf.view && leaf.view.file === file);
		if (open) await this.app.workspace.revealLeaf(open);
		else await this.app.workspace.getLeaf('tab').openFile(file);
	}

	private baseEnabled(kind: PlanningBaseKind): boolean {
		switch (kind) {
			case 'plotlines': case 'series-plotlines': return this.plotlineBaseEnabled;
			case 'story-structure': return this.storyStructureBaseEnabled;
			case 'statistics': return this.projectStatisticsBaseEnabled;
			case 'lore-explorer': case 'series-lore-explorer': return this.loreExplorerBaseEnabled;
			case 'series-statistics': return this.seriesStatisticsBaseEnabled;
		}
	}

	/**
	 * Explicit creation of one Planning Base, independent of content (no Plotline, Tension or activation needed).
	 * The same builders, paths and refusal rules as the automatic Bases: a proposed project folder is claimed and
	 * created like the first Plotline does, an ambiguous or invalid one is refused, a Series Base goes to the Series
	 * Planning root of a current member, and any same-named child (any case, any kind) is left alone. Serialized
	 * with the automatic Bases; never throws.
	 */
	createBase(kind: PlanningBaseKind, expectedProjectId?: string): Promise<BaseCreationResult> {
		const { file, series } = PLANNING_BASES[kind];
		const run = async (): Promise<BaseCreationResult> => {
			let scope: PlanningScope | null;
			try { scope = this.getScope(); } catch { scope = null; }
			if (this.disposed || !scope) return baseRefused(file, 'select an active project with a valid Planning root and Planning Canvas first.');
			if (expectedProjectId && scope.projectId !== expectedProjectId) return baseRefused(file, 'the active project changed.');
			if (!this.baseEnabled(kind)) return baseRefused(file, 'its Saga Bases view is unavailable (Obsidian 1.10 or later with Bases enabled).');
			this.resolvePlotlines(scope);
			const projectId = scope.projectId;
			if (series) {
				const context = this.activeSeriesContext();
				if (!context) return baseRefused(file, 'the active project is not in a Series.');
				return createBaseIfAbsent(this.app, scope.planningRoot, file, () => kind === 'series-plotlines' ? buildSeriesPlotlineBase(context.seriesId)
					: kind === 'series-lore-explorer' ? buildSeriesLoreExplorerBase(context.seriesId) : buildSeriesStatisticsBase(context.seriesId));
			}
			const resolution = this.plotlineFolder;
			if (!resolution) return baseRefused(file, 'the Planning root is unavailable.');
			if (resolution.status === 'ambiguous' || resolution.status === 'invalid') return baseRefused(file, this.projectFolderIssue ?? 'the project folder is unavailable.');
			let folder: TFolder;
			try {
				folder = await this.ensureProjectFolder(scope, resolution);
				if (resolution.status === 'missing') this.resolvePlotlines(scope);
			} catch (error) {
				return { status: 'failed', message: `Could not create ${file}: ${error instanceof Error ? error.message : String(error)}` };
			}
			const current = this.getScope();
			if (this.disposed || current?.projectId !== projectId || current.planningRoot !== scope.planningRoot)
				return baseRefused(file, 'the Planning project changed during creation.');
			return createBaseIfAbsent(this.app, folder.path, file, () => kind === 'plotlines' ? buildPlotlineBase(projectId)
				: kind === 'story-structure' ? buildStoryStructureBase(projectId, PLOTLINE_BASE_PROJECT_KEY)
					: kind === 'lore-explorer' ? buildLoreExplorerBase(projectId, PLOTLINE_BASE_PROJECT_KEY)
						: buildProjectStatisticsBase(projectId, PLOTLINE_BASE_PROJECT_KEY));
		};
		const next = (this.plotlineBaseRun ?? Promise.resolve()).then(run, run);
		this.plotlineBaseRun = next.then(() => undefined);
		return next;
	}

	/** Connects the settings-backed project-folder associations (resolution, first-creation claims, Trash). */
	setProjectFolderHost(host: ProjectFolderHost): void {
		this.folderHost = host;
		if (this.sync) this.sync.trashFolderOf = projectId => host.trashFolder(projectId);
	}

	/** The project folder of `projectId` in `root` (direct children only); null when the root is unavailable. */
	private projectFolderResolution(projectId: string, root: string, name: string): ProjectFolderResolution | null {
		if (this.folderHost) return this.folderHost.resolve(projectId, root);
		const folder = root === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(root);
		return folder instanceof TFolder ? resolveProjectFolder(folder.children.filter(child => child instanceof TFolder).map(child => child.name),
			{ id: projectId, name }) : null;
	}

	/** Associates the proposed folder before its first creation (`claim`), else creates the associated one. */
	private async ensureProjectFolder(scope: PlanningScope, resolution: Extract<ProjectFolderResolution, { status: 'missing' | 'ready' }>): Promise<TFolder> {
		if (resolution.status === 'missing' && !resolution.associated && this.folderHost) {
			const path = await this.folderHost.claim(scope.projectId);
			const claimed = this.app.vault.getAbstractFileByPath(path);
			if (!(claimed instanceof TFolder)) throw new Error(`Obsidian did not create ${path}.`);
			return claimed;
		}
		return this.ensurePlanningFolder(childPath(scope.planningRoot, resolution.name));
	}

	/** Connects the settings-backed story-structure selection; without it no structure is ever active. */
	setStoryStructureStore(store: StoryStructureStore): void { this.storyStructureStore = store; }

	storyStructureDeleted(projectId: string): void {
		if (this.getScope()?.projectId !== projectId) return;
		for (const adapter of this.adapters.values()) adapter.refresh();
		this.emit();
	}

	/**
	 * `Story structure.base` at the project folder root. Activation only ensures it inside an existing project
	 * folder; a Scene Tension edit or Add plot points (`createFolder`) also creates the project folder, like
	 * the first Plotline does. An existing file of that name (any case, any kind) is never overwritten, and
	 * a failure never fails the edit that triggered it. Serialized with the Plotline Base.
	 */
	private ensureStoryStructureBase(createFolder: boolean): Promise<void> {
		const run = async (): Promise<void> => {
			const scope = this.getScope();
			if (!this.storyStructureBaseEnabled && !this.projectStatisticsBaseEnabled && !this.seriesStatisticsBaseEnabled && !this.loreExplorerBaseEnabled || this.disposed || !scope) return;
			this.resolvePlotlines(scope);
			// The Series statistics Base sits at the Series Planning root; it shares this activation.
			await this.ensureSeriesStatisticsBase(scope);
			const resolution = this.plotlineFolder;
			if (!resolution || resolution.status === 'ambiguous' || resolution.status === 'invalid' || resolution.status === 'missing' && !createFolder) return;
			const folderPath = childPath(scope.planningRoot, resolution.name), path = `${folderPath}/${STORY_STRUCTURE_BASE_FILE}`;
			try {
				const folder = await this.ensureProjectFolder(scope, resolution);
				if (resolution.status === 'missing') this.resolvePlotlines(scope);
				if (this.storyStructureBaseEnabled && !storyStructureBaseTaken(folder.children.map(child => child.name)))
					await this.app.vault.create(path, buildStoryStructureBase(scope.projectId, PLOTLINE_BASE_PROJECT_KEY));
			} catch (error) {
				if (!this.app.vault.getAbstractFileByPath(path))
					this.showError(new Error(`Could not create ${STORY_STRUCTURE_BASE_FILE}: ${error instanceof Error ? error.message : String(error)}`));
			}
			// Project statistics shares the project folder and this activation; same refusal rules.
			const statistics = `${folderPath}/${PROJECT_STATISTICS_BASE_FILE}`;
			try {
				const folder = this.app.vault.getAbstractFileByPath(folderPath);
				if (this.projectStatisticsBaseEnabled && !this.disposed && folder instanceof TFolder
					&& !projectStatisticsBaseTaken(folder.children.map(child => child.name)))
					await this.app.vault.create(statistics, buildProjectStatisticsBase(scope.projectId, PLOTLINE_BASE_PROJECT_KEY));
			} catch (error) {
				if (!this.app.vault.getAbstractFileByPath(statistics))
					this.showError(new Error(`Could not create ${PROJECT_STATISTICS_BASE_FILE}: ${error instanceof Error ? error.message : String(error)}`));
			}
			// Lore explorer shares the project folder and this activation; same refusal rules.
			const explorer = `${folderPath}/${LORE_EXPLORER_BASE_FILE}`;
			try {
				const folder = this.app.vault.getAbstractFileByPath(folderPath);
				if (!this.loreExplorerBaseEnabled || this.disposed || !(folder instanceof TFolder)
					|| loreExplorerBaseTaken(folder.children.map(child => child.name))) return;
				await this.app.vault.create(explorer, buildLoreExplorerBase(scope.projectId, PLOTLINE_BASE_PROJECT_KEY));
			} catch (error) {
				if (!this.app.vault.getAbstractFileByPath(explorer))
					this.showError(new Error(`Could not create ${LORE_EXPLORER_BASE_FILE}: ${error instanceof Error ? error.message : String(error)}`));
			}
		};
		const next = (this.plotlineBaseRun ?? Promise.resolve()).then(run, run);
		this.plotlineBaseRun = next;
		return next;
	}

	private ensureStoryStructureBaseOnActivation(): void {
		if (!this.storyStructureBaseEnabled && !this.projectStatisticsBaseEnabled && !this.seriesStatisticsBaseEnabled && !this.loreExplorerBaseEnabled || this.disposed || !this.scopeKey || this.storyStructureBaseKey === this.scopeKey
			|| !this.plotlineIndex.folderPath || !this.app.workspace.layoutReady) return;
		this.storyStructureBaseKey = this.scopeKey;
		void this.ensureStoryStructureBase(false);
	}

	/**
	 * The Story structure Bases view's data, derived on demand and never stored: tracked scenes in manuscript
	 * order (numeric-aware, case-insensitive full path), their body word counts (frontmatter excluded, the
	 * manuscript metrics' `measureText`), Tension from the metadata cache, and Plot point -> Scene/Chapter
	 * edges from the registered Canvas (live view, else the closed file). `shown` is the Base query result.
	 */
	async storyStructure(projectId: string, shown: ReadonlySet<string> | null, basis: PacingBasis = 'current', projectGoal: number | null = null,
		folderGoals: Readonly<Record<string, number>> = {}, isCut: (path: string) => boolean = () => false): Promise<StoryPacing | null> {
		const scope = this.getScope();
		if (!scope || scope.projectId !== projectId) return null;
		await this.sync?.whenIdle();
		if (!this.sameScope(scope) || this.getScope()?.canvasPath !== scope.canvasPath) return null;
		const tracked = (this.sync?.scenePaths() ?? []).sort((left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }));
		// Measured positions describe the book: scenes cut from the manuscript, and Chapters whose scenes are all cut, are left out.
		const paths = tracked.filter(path => !isCut(path));
		const ownScenes = new Map<string, string[]>();
		for (const path of tracked) {
			const folder = sceneChapterFolder(scope.manuscriptRoot, path);
			if (folder) ownScenes.set(folder, [...ownScenes.get(folder) ?? [], path]);
		}
		// A planned (still empty) Chapter is left out only when it is cut itself.
		const cutChapter = (folder: string) => isCut(folder) || isCutChapter(isCut, folder, ownScenes.get(folder) ?? []);
		const scenes = await Promise.all(paths.map(async path => {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) throw new Error(`Tracked scene is unavailable: ${path}`);
			const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
			return { path, words: (await this.sceneTextMetrics(file)).words,
				tension: sceneTension(fm?.[SCENE_FIELDS.tension]), goal: sceneWordGoal(fm?.[SCENE_FIELDS.wordGoal]) };
		}));
		this.pruneSceneMetrics(tracked);
		let snapshot = this.snapshot();
		if (!snapshot) {
			try { snapshot = await new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId).snapshot(); }
			catch { snapshot = null; }
		}
		if (!this.sameScope(scope) || this.getScope()?.canvasPath !== scope.canvasPath) return null;
		if (snapshot && (snapshot.projectId !== projectId || snapshot.canvasPath !== scope.canvasPath)) snapshot = null;
		const active = this.activeStoryStructure();
		const resolve = this.projectStoryCatalogue(projectId);
		const definition = active ? storyStructureDefinition(active, resolve) : null;
		const inventory = definition && snapshot ? beatInventory(snapshot, definition, scope.manuscriptRoot, resolve) : null;
		let chapters: Map<string, number | null> | undefined;
		if (basis === 'chapters' && snapshot) {
			const goals = new Map(Object.entries(folderGoals).filter(([path]) => validChapterFolderPath(scope.manuscriptRoot, path) && !cutChapter(path)));
			chapters = new Map();
			for (const node of snapshot.nodes) {
				const path = chapterFolder(node, scope.manuscriptRoot);
				if (path && !chapters.has(path) && !cutChapter(path) && this.app.vault.getFolderByPath(path)) chapters.set(path, goals.get(path) ?? null);
			}
			// Physical Chapter folders can be planned before their Canvas groups exist.
			const candidates = new Set<string | null>(goals.keys());
			for (const path of paths) candidates.add(sceneChapterFolder(scope.manuscriptRoot, path));
			for (const path of candidates) {
				if (!path || chapters.has(path)) continue;
				const folder = this.app.vault.getFolderByPath(path);
				if (folder && !hasChapterSubfolder(folder, scope.manuscriptRoot)) chapters.set(path, goals.get(path) ?? null);
			}
		}
		const result = storyPacing(scenes, definition, inventory, shown, basis, projectGoal, chapters);
		if (!snapshot) result.plotPointNotice = 'The Planning Canvas could not be read.';
		else if (!active) result.plotPointNotice = 'Choose a story structure to see its plot points.';
		return result;
	}

	/** One tracked scene's saved-document metrics, re-read only when its mtime/size changed. */
	private async sceneTextMetrics(file: TFile): Promise<SceneTextMetrics> {
		const cached = this.sceneMetrics.get(file.path);
		if (cached && cached.mtime === file.stat.mtime && cached.size === file.stat.size) return cached.metrics;
		const stat = { mtime: file.stat.mtime, size: file.stat.size };
		const metrics = measureTextStatistics(await this.app.vault.cachedRead(file));
		this.sceneMetrics.set(file.path, { ...stat, metrics });
		return metrics;
	}
	private pruneSceneMetrics(paths: readonly string[]): void {
		const tracked = new Set(paths);
		const series = [...this.seriesMetricPaths.values()];
		for (const path of this.sceneMetrics.keys()) if (!tracked.has(path) && !series.some(held => held.has(path))) this.sceneMetrics.delete(path);
	}

	/**
	 * Series statistics' manuscript input: saved-document metrics of the given member scenes (any Series member,
	 * active or not) from the same shared cache, so the active book's scenes are never measured twice. `owner`
	 * is the reading view; its paths stay cached until it reads again or `releaseSeriesSceneMetrics` drops them.
	 */
	async seriesSceneMetrics(owner: object, paths: readonly string[]): Promise<Map<string, SceneTextMetrics>> {
		return this.sceneMetricsFor(owner, paths);
	}

	/** A Series statistics view unloaded: its member scenes are no longer kept for it. */
	releaseSeriesSceneMetrics(owner: object): void { this.releaseSceneMetrics(owner); }

	/**
	 * Saved-document metrics (including the Revision prose fingerprint) of any manuscript notes, tracked or not, from
	 * the shared cache. `owner` is the reading consumer (a Series statistics view, a Scene overview's Revision tab);
	 * its paths stay cached until it reads again or `releaseSceneMetrics` drops them. An unreadable path has no fingerprint.
	 */
	async sceneMetricsFor(owner: object, paths: readonly string[]): Promise<Map<string, SceneTextMetrics>> {
		const previous = this.seriesMetricPaths.get(owner);
		this.seriesMetricPaths.set(owner, new Set(paths));
		const empty = { words: 0, characters: 0, sentences: 0, paragraphs: 0 };
		const entries = await Promise.all(paths.map(async path => {
			const file = this.app.vault.getAbstractFileByPath(path);
			return [path, file instanceof TFile ? await this.sceneTextMetrics(file) : empty] as const;
		}));
		if (previous) this.pruneSceneMetrics(this.sync?.scenePaths() ?? []);
		return new Map(entries);
	}

	/** A consumer of `sceneMetricsFor` closed: its paths are no longer kept for it. */
	releaseSceneMetrics(owner: object): void {
		if (this.seriesMetricPaths.delete(owner)) this.pruneSceneMetrics(this.sync?.scenePaths() ?? []);
	}

	/**
	 * Project statistics' manuscript input: the active project's tracked scenes with their saved-document metrics
	 * (the cache Story structure uses). Null for another project, whose scenes Planning doesn't track.
	 */
	async statisticsScenes(projectId: string): Promise<{ manuscriptRoot: string; scenes: { path: string; metrics: SceneTextMetrics }[] } | null> {
		const scope = this.getScope();
		if (!scope || scope.projectId !== projectId) return null;
		const paths = this.sync?.scenePaths() ?? [];
		const empty = { words: 0, characters: 0, sentences: 0, paragraphs: 0 };
		const scenes = await Promise.all(paths.map(async path => {
			const file = this.app.vault.getAbstractFileByPath(path);
			return { path, metrics: file instanceof TFile ? await this.sceneTextMetrics(file) : empty };
		}));
		this.pruneSceneMetrics(paths);
		return this.getScope()?.projectId === projectId ? { manuscriptRoot: scope.manuscriptRoot, scenes } : null;
	}

	/**
	 * Project statistics' Planning input, read from the registered Canvas (live view, else the closed file):
	 * Thread events with the scenes/Chapters they attach to, canonical Plot points with their targets, the
	 * Promise/Payoff relationships (a local graph, so the Plot panel's graph is untouched) and each Thread's
	 * derived resolution. Null for another project or an unreadable Canvas.
	 */
	async statisticsPlanning(projectId: string, includeBeatCounts = false): Promise<{
		threadEvents: ThreadCardInput[]; plotPoints: PlotPointInput[]; plotPointConflicts: string[];
		beatCounts: ReturnType<typeof beatInventory>['counts'] | null;
		promises: readonly PromiseRow[]; promiseProblems: readonly PromiseCardProblem[];
		resolved: ReadonlySet<string>; structure: string | null;
	} | null> {
		const scope = this.getScope();
		if (!scope || scope.projectId !== projectId) return null;
		let snapshot = this.snapshot();
		if (!snapshot) {
			try { snapshot = await new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId).snapshot(); }
			catch { snapshot = null; }
		}
		if (!snapshot || !this.sameScope(scope) || this.getScope()?.canvasPath !== scope.canvasPath
			|| snapshot.projectId !== projectId || snapshot.canvasPath !== scope.canvasPath) return null;
		const byId = new Map(snapshot.nodes.map(node => [node.id, node] as const));
		const threadEvents: ThreadCardInput[] = [];
		for (const node of snapshot.nodes) {
			const marker = node.type === 'text' ? readSagaCanvasMetadata(node.data) : null;
			if (marker?.kind !== 'thread-event') continue;
			const scenes: string[] = [], chapterFolders: string[] = [];
			for (const edge of snapshot.edges) {
				const other = edge.data.fromNode === node.id ? edge.data.toNode : edge.data.toNode === node.id ? edge.data.fromNode : null;
				const target = typeof other === 'string' ? byId.get(other) : undefined;
				if (!target) continue;
				const path = sceneCardPath(target), folder = path ? null : chapterFolder(target, scope.manuscriptRoot);
				if (path) scenes.push(path); else if (folder) chapterFolders.push(folder);
			}
			threadEvents.push({ nodeId: node.id, threadId: marker.threadId, role: marker.role, scenes, chapterFolders });
		}
		const graph = new PlanningGraph();
		graph.update(snapshot);
		const resolutions = this.threadResolutions(snapshot);
		const structure = this.activeStoryStructure();
		const tracking = promiseTracking(snapshot, graph.all());
		const resolve = this.projectStoryCatalogue(projectId);
		const definition = structure ? resolve(structure) : null;
		const projection = plotPointTargets(snapshot, scope.manuscriptRoot, structure, resolve);
		const inventory = includeBeatCounts && definition ? beatInventory(snapshot, definition, scope.manuscriptRoot, resolve) : null;
		return {
			beatCounts: inventory?.counts ?? null, threadEvents, plotPoints: projection.points, plotPointConflicts: projection.conflicts,
			promises: tracking.promises, promiseProblems: tracking.problems,
			resolved: new Set([...resolutions].flatMap(([id, resolution]) => resolution.resolved ? [id] : [])),
			structure: structure ? storyStructureDefinition(structure, this.projectStoryCatalogue(projectId)).name : null,
		};
	}

	/**
	 * The Plotline timeline Bases view's data. `projectId` is the Base's owning project; only the active
	 * project has an index. `shown` is the Base query result, so user-added Base filters still apply.
	 */
	plotlineTimeline(projectId: string, shown: ReadonlySet<string> | null): PlotlineTimeline | null {
		if (!this.plotlineScope || this.plotlineScope.projectId !== projectId || this.getScope()?.projectId !== projectId) return null;
		return plotlineTimeline(this.plotlines, this.plotlineMembership.scenes, shown);
	}

	/**
	 * Creates a Thread note in `<project folder>/Threads/`. `id` is passed only to give orphan cards their
	 * missing note; it must not belong to any Thread note of this project already.
	 */
	async createThread(input: ThreadCreateInput, id: string = createThreadId(), seriesStorylineId?: string): Promise<TFile> {
		const scope = this.getScope();
		if (!scope) throw new Error('Select an active Planning project before creating a Thread.');
		const name = input.name.trim();
		if (!validMarkdownTitle(name)) throw new Error('Choose a valid Thread name without path separators, reserved characters, or trailing dots.');
		const color = input.color ? plotlineColor(input.color) : null;
		if (input.color && !color) throw new Error('Thread color must be a #rrggbb value.');
		if (!isThreadId(id) || this.threadIndex.idTaken(id)) throw new Error('That Thread ID already belongs to a note in this project.');
		if (seriesStorylineId !== undefined && !isSeriesStorylineId(seriesStorylineId)) throw new Error('The Series storyline ID is invalid.');
		const values = { id, project: formatSagaBookValue({ name: this.getProjectName(), id: scope.projectId }),
			summary: input.summary?.trim() ?? '', color, ...(seriesStorylineId ? { seriesStorylineId } : {}) };
		const file = await this.createProjectNote(scope, { noun: 'Thread', folderName: THREADS_FOLDER, name,
			content: buildThreadNote(values), nameTaken: key => this.threadIndex.nameTaken(key) || this.threadIndex.idTaken(id) });
		this.threadIndex.set(file.path, { [THREAD_FIELDS.id]: id, [THREAD_FIELDS.project]: values.project,
			[THREAD_FIELDS.summary]: values.summary, [THREAD_FIELDS.color]: color,
			...(seriesStorylineId ? { [SERIES_STORYLINE_FIELD]: seriesStorylineId } : {}) });
		this.emit();
		return file;
	}

	/** Orphan cards: creates their missing Thread note under their existing ID, named from their headers. */
	async createThreadNoteForCards(threadId: string): Promise<TFile> {
		const snapshot = await this.snapshotForPlot();
		const orphans = snapshot ? threadCanvasState(snapshot, this.threads).orphans.get(threadId) : undefined;
		if (!snapshot || !orphans?.length) throw new Error('Those Thread cards changed; review them before creating a note.');
		const plan = planOrphanThreadNote(snapshot, orphans, name => this.threadIndex.nameTaken(name), this.threadIndex.idTaken(threadId));
		if (!plan.ok) throw new Error(plan.reason === 'id-taken' ? 'Another note in this project already uses this Thread ID; review it first.'
			: plan.reason === 'name-taken' ? `A Thread named ${plan.names[0]} already exists in this project.`
			: 'These Thread cards have missing or conflicting names; fix their headers first.');
		const file = await this.createThread({ name: plan.name }, threadId);
		// The cards' scenes can be projected now that their Thread has a note.
		const scope = this.getScope();
		if (scope) this.queueThreadProjection(scope, 'all');
		return file;
	}

	/**
	 * Edit thread: changed properties first (one frontmatter write, empty values as YAML null), then a
	 * rename through Obsidian's file manager, which updates links. The rename event rewrites the card
	 * headers and relinks scenes, exactly as for a rename made anywhere else.
	 */
	async updateThread(id: string, expectedPath: string, input: ThreadEditInput): Promise<void> {
		const thread = this.threadIndex.byId(id);
		if (thread?.resolved && !input.resolved) {
			const snapshot = await this.snapshotForPlot().catch(() => null);
			if (snapshot && resolvedThreadIds(snapshot).has(id))
				throw new Error(`A Resolution card attached to a scene or Chapter resolves ${thread.name}; remove or change that card to reopen it.`);
		}
		await this.editProjectNote({ noun: 'Thread', id, idField: THREAD_FIELDS.id, record: thread, expectedPath, name: input.name,
			color: input.color, nameTaken: name => this.threadIndex.nameTaken(name),
			next: color => ({ [THREAD_FIELDS.summary]: input.summary.trim() || null, [THREAD_FIELDS.resolved]: input.resolved,
				[THREAD_FIELDS.color]: color }),
			// The legacy status text is never written here; it stays in the note as it is.
			current: thread && { [THREAD_FIELDS.summary]: thread.summary.trim() || null, [THREAD_FIELDS.resolved]: thread.resolved,
				[THREAD_FIELDS.color]: thread.color } });
	}

	/**
	 * Edit plotline: same order as Edit thread. The rename event starts the existing Plotline rename repair,
	 * and a color change repaints the Scene-card lines and the timeline through the index.
	 */
	async updatePlotline(id: string, expectedPath: string, input: PlotlineEditInput): Promise<void> {
		const plotline = this.plotlineIndex.byId(id);
		await this.editProjectNote({ noun: 'Plotline', id, idField: PLOTLINE_FIELDS.id, record: plotline, expectedPath, name: input.name,
			color: input.color, nameTaken: name => this.plotlineIndex.nameTaken(name),
			next: color => ({ [PLOTLINE_FIELDS.type]: input.type.trim() || null, [PLOTLINE_FIELDS.summary]: input.summary.trim() || null,
				[PLOTLINE_FIELDS.status]: input.status.trim() || null, [PLOTLINE_FIELDS.color]: color }),
			current: plotline && { [PLOTLINE_FIELDS.type]: plotline.type.trim() || null, [PLOTLINE_FIELDS.summary]: plotline.summary.trim() || null,
				[PLOTLINE_FIELDS.status]: plotline.status.trim() || null, [PLOTLINE_FIELDS.color]: plotline.color } });
	}

	/**
	 * Shared by Edit thread and Edit plotline. Refuses a changed/missing note, an invalid name or color, or a
	 * name another note owns (a note of that kind in the project, a Markdown file in the same folder, or the
	 * exact target path; a case-only rename of this note is allowed). Writes only differing properties in
	 * one `processFrontMatter` that re-checks the ID, indexes the result, and renames last.
	 */
	private async editProjectNote(options: { noun: string; id: string; idField: string; expectedPath: string;
		record: { name: string; path: string } | undefined; name: string; color: string | null;
		nameTaken: (name: string) => boolean; next: (color: string | null) => Record<string, string | boolean | null>;
		current: Record<string, string | boolean | null> | undefined }): Promise<void> {
		const { noun, id, idField, record, current } = options;
		const file = this.app.vault.getAbstractFileByPath(options.expectedPath);
		if (!this.getScope() || !record || !current || record.path !== options.expectedPath || !(file instanceof TFile))
			throw new Error(`This ${noun} changed; review it before editing.`);
		const name = options.name.trim();
		if (!validMarkdownTitle(name)) throw new Error(`Choose a valid ${noun} name without path separators, reserved characters, or trailing dots.`);
		const color = options.color ? plotlineColor(options.color) : null;
		if (options.color && !color) throw new Error(`${noun} color must be a #rrggbb value.`);
		const folder = file.parent && file.parent.path !== '/' ? `${file.parent.path}/` : '';
		const finalPath = `${folder}${name}.md`;
		if (name !== record.name) {
			// A case-only rename of this note is allowed; any other note of that name blocks it.
			const target = this.app.vault.getAbstractFileByPath(finalPath);
			const clash = plotlineNameKey(name) !== plotlineNameKey(record.name) && options.nameTaken(name)
				|| (file.parent?.children ?? []).some(child => child !== file && child instanceof TFile && child.extension === 'md'
					&& plotlineNameKey(child.basename) === plotlineNameKey(name))
				|| (!!target && target !== file);
			if (clash) throw new Error(`A ${noun} named ${name} already exists in this project.`);
		}
		const next = options.next(color);
		const keys = Object.keys(next).filter(key => next[key] !== current[key]);
		if (keys.length) {
			let written: Record<string, unknown> | null = null;
			await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
				if (frontmatter[idField] !== id) throw new Error(`This ${noun} note changed; review it before editing.`);
				for (const key of keys) frontmatter[key] = next[key];
				written = { ...frontmatter };
			});
			// Expose it now; the metadata cache confirms the same values when it re-indexes the note.
			if (written && this.setNote(file.path, written)) this.emit();
		}
		if (name === record.name) return;
		try { await this.app.fileManager.renameFile(file, finalPath); }
		catch (error) {
			throw new Error(`${keys.length ? `Saved the ${noun} properties, but could` : 'Could'} not rename the note: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * Delete thread (after confirmation): removes its cards in one native mutation + save (the Canvas is
	 * opened first when it has cards and no live view), then trashes the note with the user's delete
	 * setting. Cards go first so a failed trash leaves a valid Thread without cards, never orphans. The
	 * card removal and the note deletion re-project the scenes, which drops their links to it.
	 */
	async deleteThread(id: string, expectedPath: string): Promise<void> {
		const scope = this.getScope();
		const check = (): { scope: PlanningScope; thread: ThreadRecord; file: TFile } => {
			const thread = this.threadIndex.byId(id), file = this.app.vault.getAbstractFileByPath(expectedPath);
			if (!scope || !this.sameScope(scope) || !thread || thread.path !== expectedPath || !(file instanceof TFile))
				throw new Error('This Thread changed; review it before deleting.');
			return { scope, thread, file };
		};
		const before = check();
		let adapter = this.liveAdapter();
		if (!adapter) {
			const closed = await new PlanningCanvasFile(this.app, before.scope.canvasPath, before.scope.projectId).snapshot();
			if (threadCanvasState(closed, this.threads).events.get(id)?.length)
				adapter = this.adapters.get(await this.liveLeaf('Open the Planning Canvas to delete Thread cards.'));
		}
		const { thread, file } = check();
		if (adapter) {
			const snapshot = adapter.snapshot();
			if (!snapshot || snapshot.projectId !== before.scope.projectId || snapshot.canvasPath !== before.scope.canvasPath)
				throw new Error('Open the Planning Canvas to delete Thread cards.');
			const targets = snapshot.nodes.flatMap(node => {
				const marker = node.type === 'text' ? readSagaCanvasMetadata(node.data) : null;
				return marker?.kind === 'thread-event' && marker.threadId === id ? [{ nodeId: node.id, expected: marker }] : [];
			});
			if (!adapter.removeMarkedTextNodes(targets)) throw new Error(`Could not remove the ${thread.name} cards; nothing was deleted.`);
		}
		try { await trashVaultEntry(this.app, file); }
		catch (error) {
			throw new Error(`Removed the ${thread.name} cards, but could not move its note to trash: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (this.app.vault.getAbstractFileByPath(expectedPath) !== file) this.threadIndex.remove(expectedPath);
		if (this.sameScope(before.scope)) this.queueThreadProjection(before.scope, 'all');
		this.emit();
	}

	/** Show cards: selects and zooms to the Thread's next card by Canvas position, wrapping around. */
	async showThreadCard(id: string): Promise<void> {
		const thread = this.threadIndex.byId(id);
		if (!thread) throw new Error('That Thread is no longer available.');
		const leaf = await this.liveLeaf('Open the Planning Canvas to show Thread cards.');
		const adapter = this.adapters.get(leaf), snapshot = adapter?.snapshot();
		if (!adapter || !snapshot) throw new Error('Open the Planning Canvas to show Thread cards.');
		const next = nextThreadCard(snapshot, id);
		if (!next) throw new Error(`${thread.name} has no cards on the Planning Canvas.`);
		await this.app.workspace.revealLeaf(leaf);
		this.preferredLeaf = leaf;
		if (!adapter.focusObject(next)) throw new Error('Could not select the Thread card.');
	}

	/** Shared by Plotline and Thread notes: lazily creates the project folder and kind folder, then the note. */
	private async createProjectNote(scope: PlanningScope, options: { noun: string; folderName: string; name: string; content: string;
		nameTaken: (name: string) => boolean }): Promise<TFile> {
		const { noun, folderName, name, content } = options;
		this.resolvePlotlines(scope);
		const resolution = this.plotlineFolder;
		if (!resolution) throw new Error('The Planning root is unavailable.');
		if (resolution.status === 'ambiguous' || resolution.status === 'invalid') throw new Error(this.projectFolderIssue ?? 'The project folder is unavailable.');
		const projectFolder = await this.ensureProjectFolder(scope, resolution);
		const folder = await this.ensurePlanningFolder(`${projectFolder.path}/${folderName}`);
		this.resolvePlotlines(scope);
		const finalPath = `${folder.path}/${name}.md`;
		const collision = () => options.nameTaken(name) || !!this.app.vault.getAbstractFileByPath(finalPath)
			|| folder.children.some(child => child instanceof TFile && child.extension === 'md'
				&& plotlineNameKey(child.basename) === plotlineNameKey(name));
		if (collision()) throw new Error(`A ${noun} named ${name} already exists in this project.`);
		const file = await createFileViaTemporaryRename(this.app, {
			destinationPath: folder.path,
			finalPath,
			content,
			pendingPrefix: `saga_${noun.toLocaleLowerCase()}_pending`,
			unavailableMessage: `Obsidian did not expose the temporary ${noun} file. Creation was cancelled.`,
			validateBeforeRename: () => {
				const current = this.getScope();
				if (current?.projectId !== scope.projectId || current.planningRoot !== scope.planningRoot)
					throw new Error(`The Planning project changed. The ${noun} was not created.`);
				if (this.app.vault.getAbstractFileByPath(folder.path) !== folder)
					throw new Error(`The ${folderName} folder changed during creation.`);
				if (collision()) throw new Error(`A ${noun} named ${name} appeared during creation.`);
			},
		});
		return file;
	}

	/** Valid Thread notes of the active project, sorted by name. */
	get threads(): readonly ThreadRecord[] { return this.threadIndex.threads; }
	/** Thread-like notes in the project folder that are malformed, foreign, mixed, or share an ID. Never rewritten. */
	get threadIssues(): readonly PlotlineIssue[] { return this.threadIndex.issues; }

	/** Whether a Thread note of this project (valid or not) already uses this name / this ID. */
	threadNameTaken(name: string): boolean { return this.threadIndex.nameTaken(name); }
	threadIdTaken(id: string): boolean { return this.threadIndex.idTaken(id); }

	// --- Series storylines (`saga-series-storyline-id`) ------------------------------------------------

	/** Connects the settings-backed Series membership; without it every project behaves as standalone. */
	setSeriesContext(provider: () => SeriesStorylineContext | null): void {
		this.seriesContext = provider; this.seriesContextKey = this.currentSeriesContextKey(); this.seriesNotes.invalidate(); this.emit();
	}

	/** The active project's Series, only while the Planning scope is live and the project is a current member. */
	private activeSeriesContext(): SeriesStorylineContext | null {
		const scope = this.plotlineScope;
		if (this.disposed || !scope) return null;
		let context: SeriesStorylineContext | null;
		try { context = this.seriesContext(); } catch { return null; }
		return context && context.members.some(member => member.id === scope.projectId) ? context : null;
	}

	private currentSeriesContextKey(): string {
		let context: SeriesStorylineContext | null = null;
		try { context = this.seriesContext(); } catch { context = null; }
		return context ? JSON.stringify([context.seriesId, context.seriesName, context.members.map(member => [member.id, member.name])]) : '';
	}

	private ensureMemberNotes(root: string, members: readonly {id:string; name:string}[]) {
		this.seriesNotes.ensure(root, members, {
			resolveFolder: (memberId, root) => this.folderHost?.resolve(memberId, root) ?? null,
			childFolders: root => {
				const folder = root === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(root);
				return folder instanceof TFolder ? folder.children.filter(child => child instanceof TFolder).map(child => child.name) : null;
			},
			notes: path => {
				const folder = this.app.vault.getAbstractFileByPath(path);
				return folder instanceof TFolder ? this.plotlineNotes(folder) : [];
			},
		});
	}
	/** Explicit note-only consumer. The existing member reader can bind the active book without opening its Canvas. */
	knowledgeStorylineNotes(project: {id:string; name:string}, root: string) {
		const context = this.seriesContext(), scoped = context?.members.some(m => m.id === project.id) ? context : null;
		let notes: Map<string, MemberStorylineNotes>;
		if (this.plotlineScope?.projectId === project.id && this.plotlineScope.planningRoot === root) {
			notes = scoped ? this.seriesMemberNotes(scoped, this.plotlineScope, true) : new Map([[project.id, {
				status:this.plotlineFolder?.status === 'ready' ? 'ready' : this.plotlineFolder?.status === 'missing' ? 'missing' : 'ambiguous',
				plotlines:this.plotlines, threads:this.threads }]]);
		} else {
			this.ensureMemberNotes(root, scoped?.members ?? [project]); notes = this.seriesNotes.notes(true);
		}
		const active = notes.get(project.id);
		if (active && this.plotlineScope?.projectId === project.id) notes.set(project.id,{...active, noteIssues:[...this.plotlineIssues,...this.threadIssues].map(i => i.message)});
		if (scoped && this.plotlineScope?.projectId === project.id && this.plotlineScope.planningRoot === root) {
			const view = this.seriesStorylineView(scoped.seriesId);
			return {notes, entries:view ? [...view.plotlines,...view.threads] : [], issues:view?.storylines.issues ?? []};
		}
		const storylines = scoped ? deriveSeriesStorylines(scoped, notes) : null;
		return {notes, entries:storylines ? [...seriesStorylineEntries(storylines, notes, 'plotline'), ...seriesStorylineEntries(storylines, notes, 'thread')] : [], issues:storylines?.issues ?? []};
	}
	releaseKnowledgeNotes() { if (!this.plotlineScope) this.seriesNotes.reset(); }
	async editKnowledgeAssociation(project: {id:string; name:string}, root: string, kind: StorylineKind, id: string, path: string, expected: unknown,
		itemId: string, attach: boolean, current: () => boolean) {
		const file = this.app.vault.getAbstractFileByPath(path), documents = this.documents;
		const bound = () => {
			if (!current() || this.disposed || this.app.vault.getAbstractFileByPath(path) !== file) return false;
			const member = this.knowledgeStorylineNotes(project,root).notes.get(project.id);
			return member?.status === 'ready' && (kind === 'plotline' ? member.plotlines : member.threads).some(r => r.id === id && r.path === path);
		};
		if (!(file instanceof TFile) || !documents || !bound()) throw new Error('Review the active storyline and Knowledge owner before editing.');
		const snapshot = await documents.snapshot(file), edit = editStorylineKnowledge(snapshot.content, expected, itemId, attach);
		const classify = kind === 'plotline' ? classifyPlotlineNote : classifyThreadNote;
		const match = classify(path, edit.values, project.id);
		if (match.kind !== 'candidate' || match.record.id !== id || PLOTLINE_FIELDS.id in edit.values && THREAD_FIELDS.id in edit.values)
			throw new Error('The saved storyline identity changed.');
		if (edit.content !== snapshot.content) await documents.applyMetadata(snapshot, edit.content, bound);
		const verified = await documents.snapshot(file);
		if (!bound() || verified.content !== edit.content || verified.stored !== edit.content) throw new Error('Storyline write changed before verification.');
		if (this.setNote(path,edit.values)) this.emit();
	}

	/** Every current member's valid notes: the active project from its own indexes, the others read-only. */
	private seriesMemberNotes(context: SeriesStorylineContext, scope: PlanningScope, withIssues = false): Map<string, MemberStorylineNotes> {
		const others = context.members.filter(member => member.id !== scope.projectId);
		this.ensureMemberNotes(scope.planningRoot, others);
		const notes = this.seriesNotes.notes(withIssues);
		const status = this.plotlineFolder?.status === 'invalid' ? 'ambiguous' : this.plotlineFolder?.status ?? 'missing';
		notes.set(scope.projectId, { status, plotlines: this.plotlines, threads: this.threads });
		return notes;
	}

	/**
	 * The current Series' Plotline and Thread chains, derived from note metadata (nothing stored), or null for
	 * a standalone project, where continuity metadata is dormant. Cached on the indexes and the member set.
	 */
	get seriesStorylines(): SeriesStorylines | null {
		const context = this.activeSeriesContext(), scope = this.plotlineScope;
		if (!context || !scope) return null;
		const notes = this.seriesMemberNotes(context, scope);
		const key = [this.scopeKey, this.currentSeriesContextKey(), this.plotlineIndex.plotlines, this.threadIndex.threads, this.seriesNotes.revision,
			this.plotlineFolder?.status];
		if (this.seriesCache?.key.every((value, index) => value === key[index])) return this.seriesCache.value;
		const value = deriveSeriesStorylines(context, notes);
		this.seriesCache = { key, value };
		return value;
	}

	/**
	 * The Series views' storyline data (Series Timeline filters, Series Plotline timeline) for `seriesId`, from
	 * the same derivation as the Plot panel — never a second continuity index or Planning working set. Only the
	 * active project's Series has it (its members, active or not, are indexed); another Series gets null.
	 * Scene lookups read the member scene's persisted `saga-scene-plotlines` / `saga-scene-threads` links from
	 * the metadata cache, so no Canvas is read. Cached on the derivation's identity.
	 */
	seriesStorylineView(seriesId: string): SeriesStorylineView | null {
		const context = this.activeSeriesContext(), scope = this.plotlineScope, storylines = this.seriesStorylines;
		if (!context || !scope || !storylines || storylines.seriesId !== seriesId) return null;
		if (this.seriesViewCache?.storylines === storylines) return this.seriesViewCache.value;
		const notes = this.seriesMemberNotes(context, scope);
		const plotlines = seriesStorylineEntries(storylines, notes, 'plotline'), threads = seriesStorylineEntries(storylines, notes, 'thread');
		const keys = { plotlines: seriesStorylineKeysByPath(plotlines), threads: seriesStorylineKeysByPath(threads) };
		// A link counts only when it resolves to a valid note of the scene's own project, as project membership does.
		const resolve = (projectId: string, scenePath: string, field: 'plotlines' | 'threads') => [...new Set(this.cachedPlotlineEntries(scenePath, field)
			.flatMap(raw => {
				const parsed = parsePlotlineEntry(raw);
				const hit = parsed ? keys[field].get(this.resolveLink(parsed.target, scenePath, notes.get(projectId)?.[field] ?? []) ?? '') : undefined;
				return hit && hit.projectId === projectId ? [hit.key] : [];
			}))];
		const value: SeriesStorylineView = { storylines, plotlines, threads,
			sceneStorylines: (projectId, scenePath) => ({ plotlines: resolve(projectId, scenePath, 'plotlines'), threads: resolve(projectId, scenePath, 'threads') }) };
		this.seriesViewCache = { storylines, value };
		return value;
	}

	/** Continue from earlier project / Connect existing: eligible earlier entities of this kind, by project. */
	seriesStorylineCandidates(kind: StorylineKind): SeriesStorylineCandidateGroup[] {
		const context = this.activeSeriesContext(), scope = this.plotlineScope, storylines = this.seriesStorylines;
		if (!context || !scope || !storylines) return [];
		return continuationCandidates(storylines, kind, scope.projectId, this.seriesMemberNotes(context, scope));
	}

	/**
	 * Revalidates a source the UI showed: still a current, **earlier** Series member's valid note of that kind,
	 * at the same path, with the same continuity; its chain has no segment in this project and no conflict.
	 */
	private seriesSource(source: SeriesStorylineSource, kind: StorylineKind): SeriesStorylineCandidate {
		const scope = this.getScope();
		const stale = () => new Error('That Series storyline changed; choose it again.');
		if (!scope || source.kind !== kind || !this.seriesTargetActive(source)) throw stale();
		const candidate = this.seriesStorylineCandidates(kind).flatMap(group => group.candidates)
			.find(item => item.segment.projectId === source.projectId && item.segment.record.id === source.id);
		const record = candidate?.segment.record;
		if (!candidate || !record || record.path !== source.path || (record.seriesStorylineId ?? null) !== source.storylineId) throw stale();
		return candidate;
	}

	/** The project the UI acted for is still the active, live Planning project. */
	private seriesTargetActive(source: SeriesStorylineSource): boolean {
		return !this.disposed && this.getScope()?.projectId === source.targetProjectId && this.plotlineScope?.projectId === source.targetProjectId;
	}

	/**
	 * Continue a Plotline from an earlier project: the ordinary local creation, carrying the source's Series
	 * storyline ID (a new one is first given to an unconnected source). Summary and Status stay local.
	 */
	continuePlotline(source: SeriesStorylineSource, input: PlotlineCreateInput): Promise<TFile> {
		return this.continueSeriesStoryline(source, input.name, id => this.createPlotline(input, id));
	}

	/**
	 * Shared by both kinds. Revalidates, prechecks the local name, then — only for an unconnected source —
	 * writes a new ID to the source (guarded) before the local creation. If the creation fails without the new
	 * note carrying the ID, that source write is rolled back while it is still Saga's value; if even that fails,
	 * the error names the source, which is then a valid one-segment chain, never a false connection.
	 */
	private async continueSeriesStoryline(source: SeriesStorylineSource, name: string, create: (storylineId: string) => Promise<TFile>): Promise<TFile> {
		const kind = source.kind, noun = kind === 'plotline' ? 'Plotline' : 'Thread';
		const candidate = this.seriesSource(source, kind);
		if (!validMarkdownTitle(name.trim())) throw new Error(`Choose a valid ${noun} name without path separators, reserved characters, or trailing dots.`);
		if (this.localIndex(kind).nameTaken(name.trim())) throw new Error(`A ${noun} named ${name.trim()} already exists in this project.`);
		const storylineId = candidate.segment.record.seriesStorylineId ?? createSeriesStorylineId();
		const assigned = !candidate.segment.record.seriesStorylineId;
		if (assigned) await this.writeSeriesStoryline(kind, candidate.segment.record, null, storylineId);
		try {
			// The source write awaited; a project switch meanwhile must not create the continuation in another book.
			if (!this.seriesTargetActive(source)) throw new Error('The active project changed; nothing was created. Choose the Series storyline again.');
			return await create(storylineId);
		} catch (error) {
			const created = this.localIndex(kind).records.some(record => record.seriesStorylineId?.toLocaleLowerCase() === storylineId.toLocaleLowerCase());
			if (assigned && !created) await this.rollbackSeriesStoryline(candidate, storylineId, error);
			throw error;
		}
	}

	/**
	 * Connect existing: gives an unconnected local entity the Series storyline of an earlier segment (a new ID is
	 * first written to an unconnected source). Refused when either side changed, the local entity is already
	 * connected or malformed, or the chain already has a segment in this project. Nothing else is rewritten.
	 */
	async connectSeriesStoryline(local: SeriesStorylineLocal, source: SeriesStorylineSource): Promise<void> {
		const kind = local.kind;
		const own = () => {
			const record = this.localIndex(kind).byId(local.id);
			if (!this.activeSeriesContext() || !record || record.path !== local.path || record.seriesStorylineMalformed
				|| (record.seriesStorylineId ?? null) !== local.storylineId) throw new Error('This local entity changed; review it before connecting.');
			if (record.seriesStorylineId) throw new Error(`${record.name} is already part of a Series storyline; disconnect it first.`);
			return record;
		};
		own();
		const candidate = this.seriesSource(source, kind);
		const storylineId = candidate.segment.record.seriesStorylineId ?? createSeriesStorylineId();
		const assigned = !candidate.segment.record.seriesStorylineId;
		if (assigned) await this.writeSeriesStoryline(kind, candidate.segment.record, null, storylineId);
		try { await this.writeSeriesStoryline(kind, own(), null, storylineId); }
		catch (error) {
			if (assigned) await this.rollbackSeriesStoryline(candidate, storylineId, error);
			throw error;
		}
	}

	/** Undoes Saga's own first write to a source, only while it still holds exactly that value. */
	private async rollbackSeriesStoryline(candidate: SeriesStorylineCandidate, storylineId: string, cause: unknown): Promise<void> {
		const { record, projectName } = candidate.segment;
		try { await this.writeSeriesStoryline(candidate.kind, record, storylineId, null); }
		catch {
			throw new Error(`${cause instanceof Error ? cause.message : String(cause)} ${record.name} (${projectName}) kept its new Series storyline ID with no continuation; disconnect it there if it is unwanted.`);
		}
	}

	/**
	 * Removes only this local note's `saga-series-storyline-id`. The note, its scene membership, its Thread cards
	 * and edges, and every other segment stay exactly as they are; a one-segment remainder keeps its ID.
	 */
	async disconnectSeriesStoryline(local: SeriesStorylineLocal): Promise<void> {
		const record = this.localIndex(local.kind).byId(local.id);
		if (!record || record.path !== local.path || !local.storylineId || record.seriesStorylineId !== local.storylineId)
			throw new Error('This Series storyline changed; review it before disconnecting.');
		await this.writeSeriesStoryline(local.kind, record, local.storylineId, null);
	}

	private localIndex(kind: StorylineKind): PlotlineIndex | ThreadNoteIndex { return kind === 'plotline' ? this.plotlineIndex : this.threadIndex; }

	/**
	 * One guarded frontmatter write of `saga-series-storyline-id` (null removes the key). Refuses unless the note
	 * is still at that path with the same local ID and exactly the expected continuity value (null: none);
	 * indexes the result at once. Works for another member's note too; nothing else in the note changes.
	 */
	private async writeSeriesStoryline(kind: StorylineKind, record: { id: string; path: string; name: string }, expected: string | null,
		next: string | null): Promise<void> {
		const idField = kind === 'plotline' ? PLOTLINE_FIELDS.id : THREAD_FIELDS.id;
		const file = this.app.vault.getAbstractFileByPath(record.path);
		if (!(file instanceof TFile)) throw new Error(`${record.name} changed; review it before changing its Series storyline.`);
		let written: Record<string, unknown> | null = null;
		await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			const raw: unknown = frontmatter[SERIES_STORYLINE_FIELD];
			const current = raw === undefined || raw === null || raw === '' ? null : raw;
			const matches = expected === null ? current === null : typeof current === 'string' && current.toLocaleLowerCase() === expected.toLocaleLowerCase();
			if (frontmatter[idField] !== record.id || !matches) throw new Error(`${record.name} changed; review it before changing its Series storyline.`);
			if (next === null) delete frontmatter[SERIES_STORYLINE_FIELD];
			else frontmatter[SERIES_STORYLINE_FIELD] = next;
			written = { ...frontmatter };
		});
		if (written && this.setNote(file.path, written)) this.emit();
	}

	/** Both planning-note indexes see every note in the project folder; each ignores the other kind. */
	private setNote(path: string, frontmatter: Readonly<Record<string, unknown>> | null | undefined): boolean {
		const plotline = this.plotlineIndex.set(path, frontmatter);
		const series = this.seriesNotes.set(path, frontmatter);
		return this.threadIndex.set(path, frontmatter) || plotline || series;
	}

	/** The active project's Trash folder, associated on first use; without a host the move is refused. */
	private claimTrashFolder(): Promise<string> {
		const scope = this.getScope();
		if (!scope || !this.folderHost) return Promise.reject(new Error('The project Trash folder is unavailable.'));
		return this.folderHost.claimTrash(scope.projectId);
	}

	private async ensurePlanningFolder(path: string): Promise<TFolder> {
		const existing = this.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFolder) return existing;
		if (existing) throw new Error(`${path} is a file; the Plotline folder cannot be created there.`);
		await this.app.vault.createFolder(path);
		const created = this.app.vault.getAbstractFileByPath(path);
		if (!(created instanceof TFolder)) throw new Error(`Obsidian did not create ${path}.`);
		return created;
	}

	/**
	 * Cache first. Without a cache entry at that moment the note is resolved once more asynchronously:
	 * during a vault rename event Obsidian may not have re-keyed the entry to the new path yet, and a note
	 * created by a temp-file rename (Saga, sync tools, other plugins) may have no entry at all until edited.
	 */
	private frontmatter(path: string): Readonly<Record<string, unknown>> | undefined {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return undefined;
		const cache = this.app.metadataCache.getFileCache(file);
		if (!cache && file.extension === 'md') this.resolvePlotlineLater(file);
		return cache?.frontmatter;
	}

	/** A rename is not a content change, so no metadata event follows; this result must always be applied. */
	private resolvePlotlineLater(file: TFile): void {
		const generation = this.plotlineGeneration;
		void this.app.vault.cachedRead(file).then(content => {
			const active = generation === this.plotlineGeneration && this.plotlineIndex.contains(file.path);
			if (this.disposed || !active && !this.seriesNotes.contains(file.path)) return;
			const cache = this.app.metadataCache.getFileCache(file);
			let frontmatter: Readonly<Record<string, unknown>> | null = cache ? cache.frontmatter ?? null : null;
			if (!cache) {
				const info = getFrontMatterInfo(content);
				let parsed: unknown = null;
				try { parsed = info.exists ? parseYaml(info.frontmatter) : null; } catch { parsed = null; }
				frontmatter = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
			}
			if (active ? this.setNote(file.path, frontmatter) : this.seriesNotes.set(file.path, frontmatter)) this.emit();
		}, () => { /* Unreadable notes stay out of the index. */ });
	}

	/**
	 * Binds the index to this project's folder (direct children of the Planning root only) and rebuilds
	 * it from that folder's descendants when the folder changes. Returns whether anything changed.
	 */
	private resolvePlotlines(scope: PlanningScope | null, force = false): boolean {
		let resolution: ProjectFolderResolution | null = null;
		let folder: TFolder | null = null;
		try {
			if (scope) {
				resolution = this.projectFolderResolution(scope.projectId, scope.planningRoot, this.getProjectName());
				const candidate = resolution?.status === 'ready' ? this.app.vault.getAbstractFileByPath(childPath(scope.planningRoot, resolution.name)) : null;
				folder = candidate instanceof TFolder ? candidate : null;
			}
		} catch { resolution = null; folder = null; }
		const statusChanged = this.plotlineFolder?.status !== resolution?.status;
		const sameScope = this.plotlineScope?.projectId === scope?.projectId && this.plotlineScope?.planningRoot === scope?.planningRoot;
		this.plotlineScope = scope; this.plotlineFolder = resolution;
		if (!force && sameScope && (folder?.path ?? null) === this.plotlineIndex.folderPath) return statusChanged;
		this.plotlineGeneration++;
		const notes = folder ? [...this.plotlineNotes(folder)] : [];
		this.plotlineIndex.reset(folder?.path ?? null, scope?.projectId ?? '', notes);
		this.threadIndex.reset(folder?.path ?? null, scope?.projectId ?? '', notes);
		return true;
	}

	private *plotlineNotes(folder: TFolder): Generator<{ path: string; frontmatter: Readonly<Record<string, unknown>> | undefined }> {
		const pending = [folder];
		for (let current = pending.pop(); current; current = pending.pop()) for (const child of current.children) {
			if (child instanceof TFolder) pending.push(child);
			else if (child instanceof TFile && child.extension === 'md')
				yield { path: child.path, frontmatter: this.frontmatter(child.path) };
		}
	}

	private plotlinePathChanged(path: string, apply: () => boolean): void {
		const scope = this.plotlineScope, folder = this.plotlineIndex.folderPath;
		if (!scope || !configuredPathContains(scope.planningRoot, path)) return;
		// Outside the bound folder, only a newly appearing project folder (or another Series member's note) can matter.
		if (folder && configuredPathContains(folder, path) || this.seriesNotes.contains(path) ? apply() : this.resolvePlotlines(scope)) this.emit();
	}

	/** Note renames keep their indexed metadata; folder renames touching the project folder rebuild it. */
	private plotlineRenamed(oldPath: string, path: string): void {
		const scope = this.plotlineScope, folder = this.plotlineIndex.folderPath;
		if (!scope || !configuredPathContains(scope.planningRoot, oldPath) && !configuredPathContains(scope.planningRoot, path)) return;
		const isFolder = this.app.vault.getAbstractFileByPath(path) instanceof TFolder;
		// Other Series members' notes: a folder change drops the binding (rebuilt on the next read), a note is patched.
		const seriesChanged = isFolder || this.seriesNotes.affectsBinding(oldPath) || this.seriesNotes.affectsBinding(path)
			? this.seriesNotes.invalidate() : this.seriesNotes.rename(oldPath, path, () => this.frontmatter(path));
		// Valid Plotlines at or below the renamed path; their scene links are repaired once metadata settles.
		const moved = this.plotlineIndex.plotlines.filter(plotline => configuredPathContains(oldPath, plotline.path));
		if (moved.length) this.pendingRenames.push(...moved.map(plotline => ({ projectId: scope.projectId, oldPath: plotline.path, id: plotline.id })));
		// Renamed Thread notes re-project their scenes once Obsidian's own link updater has settled.
		const threads = this.threadIndex.threads.filter(thread => configuredPathContains(oldPath, thread.path));
		if (threads.length) this.pendingThreadRenames.push(...threads.map(thread => ({ projectId: scope.projectId, oldPath: thread.path, id: thread.id })));
		if (moved.length || threads.length) this.scheduleRenameRepair();
		const changed =!folder || isFolder || configuredPathContains(oldPath, folder)
			? this.resolvePlotlines(scope, !!folder && (configuredPathContains(oldPath, folder)
				|| configuredPathContains(folder, oldPath) || configuredPathContains(folder, path)))
			: this.renameNote(oldPath, path);
		// Headers show the note name, so only a name change rewrites them (a folder move keeps every name).
		const renamed = threads.filter(thread => { const next = this.threadIndex.byId(thread.id); return !!next && next.name !== thread.name; });
		if (renamed.length) this.syncThreadHeaders(scope, renamed.map(thread => thread.id));
		if (changed || seriesChanged) this.emit();
	}

	/**
	 * Rewrites the Saga header of every card of these Threads to the current note name: one revalidated
	 * `updateThreadNodes` mutation in a live view (mirrored to the others), else one CAS write to the closed
	 * Canvas file. Runs in the scene-sync queue; user notes below the header are never touched.
	 */
	private syncThreadHeaders(scope: PlanningScope, threadIds: readonly string[]): void {
		const run = async (): Promise<void> => {
			if (!this.sameScope(scope)) return;
			const threads = threadIds.map(id => this.threadIndex.byId(id)).filter((thread): thread is ThreadRecord => !!thread);
			const adapter = this.liveAdapter();
			if (adapter) {
				const snapshot = adapter.snapshot();
				if (!snapshot || snapshot.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath) return;
				const changes = threads.flatMap(thread => threadHeaderChanges(snapshot, thread.id, thread.name));
				if (!changes.length) return;
				if (!adapter.updateThreadNodes(changes)) throw new Error('the Canvas refused the change');
				const settled = adapter.snapshot();
				if (settled) for (const other of this.adapters.values()) if (other !== adapter)
					other.mirrorManagedObjects(settled, { nodeIds: [], edgeIds: [], contentNodeIds: changes.map(change => change.nodeId) });
				return;
			}
			const canvas = new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId);
			const snapshot = await canvas.snapshot();
			const changes = threads.flatMap(thread => threadHeaderChanges(snapshot, thread.id, thread.name));
			for (const change of changes)
				if (!await canvas.writeText(change.nodeId, change.expected, change.text)) throw new Error('a Thread card changed');
			if (this.sameScope(scope) && !this.liveAdapter()) await canvas.commit();
		};
		const failed = (error: unknown) => this.showError(new Error(`Renamed the Thread, but could not update its card headers: ${
			error instanceof Error ? error.message : String(error)}. The note name is still authoritative.`));
		if (this.sync) void this.sync.runFileOperation(run).catch(failed);
		else void run().catch(failed);
	}

	/**
	 * A registered view that can still read its Canvas (a leaf may have navigated away): the preferred, else
	 * the active, else any live one. Scene sync and Thread header sync use it to choose live vs closed file.
	 */
	private liveAdapter(): PlanningCanvasAdapter | undefined {
		return this.liveCanvas(this.preferredLeaf ? this.adapters.get(this.preferredLeaf) : undefined)?.adapter;
	}
	private liveCanvas(first = this.activeAdapter()): { adapter: PlanningCanvasAdapter; snapshot: PlanningCanvasSnapshot } | undefined {
		for (const adapter of [first, this.activeAdapter(), ...this.adapters.values()]) {
			if (!adapter || adapter.isDisposed) continue;
			const snapshot = adapter.snapshot();
			if (snapshot) return { adapter, snapshot };
		}
		return undefined;
	}

	private renameNote(oldPath: string, path: string): boolean {
		// One lookup serves both indexes (an uncached note is resolved once, asynchronously).
		let looked = false, frontmatter: Readonly<Record<string, unknown>> | undefined;
		const lookup = () => { if (!looked) { looked = true; frontmatter = this.frontmatter(path); } return frontmatter; };
		const plotline = this.plotlineIndex.rename(oldPath, path, lookup);
		return this.threadIndex.rename(oldPath, path, lookup) || plotline;
	}

	/** Scene counts per Plotline and dangling entries, derived from tracked scenes' metadata cache. */
	get plotlineMembership(): PlotlineMembership {
		const key = [this.scopeKey, this.sync?.sceneVersion ?? -1, this.plotlineIndex.plotlines, this.membershipRevision];
		if (this.membershipCache?.key.every((value, index) => value === key[index])) return this.membershipCache.value;
		const scenes = (this.sync?.scenePaths() ?? []).map(path => ({ path, entries: this.cachedPlotlineEntries(path) }));
		const value = deriveMembership(scenes, (target, from) => this.resolveLink(target, from, this.plotlines), this.plotlines);
		this.membershipCache = { key, value };
		return value;
	}

	/** Valid Plotline IDs a tracked scene belongs to (the cached membership; empty for other notes). */
	scenePlotlineIds(scenePath: string): readonly string[] { return this.plotlineMembership.byScene.get(scenePath) ?? []; }

	/**
	 * Valid Thread IDs a scene's `saga-scene-threads` links resolve to: the persisted projection of its Canvas
	 * participation, so it is available without reading the Canvas.
	 */
	sceneThreadIds(scenePath: string): readonly string[] {
		const byPath = new Map(this.threads.map(thread => [thread.path, thread.id] as const));
		const ids = this.cachedPlotlineEntries(scenePath, 'threads').flatMap(raw => {
			const parsed = parsePlotlineEntry(raw);
			const id = parsed ? byPath.get(this.resolveLink(parsed.target, scenePath, this.threads) ?? '') : undefined;
			return id ? [id] : [];
		});
		return [...new Set(ids)];
	}

	/** Classifies a scene's `saga-scene-plotlines` entries as read from its authoritative document. */
	sceneMembership(scenePath: string, entries: readonly string[]): SceneMembershipEntry[] {
		return resolveSceneMembership(entries, target => this.resolveLink(target, scenePath, this.plotlines), this.plotlines);
	}

	async addScenePlotline(scenePath: string, plotlineId: string): Promise<void> {
		await this.editScenePlotlines(scenePath, entries => {
			const plotline = this.plotlineIndex.byId(plotlineId);
			if (!plotline) throw new Error('That Plotline is no longer available.');
			if (this.sceneMembership(scenePath, entries).some(entry => entry.status === 'member' && entry.plotline.id === plotlineId)) return null;
			return [...entries, this.plotlineLinkFor(plotline, scenePath)];
		});
	}

	async removeScenePlotline(scenePath: string, index: number, expected: string): Promise<void> {
		await this.editScenePlotlines(scenePath, entries => removePlotlineEntry(entries, index, expected));
	}

	async relinkScenePlotline(scenePath: string, index: number, expected: string, plotlineId: string): Promise<void> {
		await this.editScenePlotlines(scenePath, entries => {
			const plotline = this.plotlineIndex.byId(plotlineId);
			if (!plotline) throw new Error('That Plotline is no longer available.');
			return replacePlotlineEntry(entries, index, expected, this.plotlineLinkFor(plotline, scenePath));
		});
	}

	/** + New plotline from a scene: create, then assign. The Plotline stays if assignment fails. */
	async createPlotlineForScene(scenePath: string, input: PlotlineCreateInput): Promise<TFile> {
		const file = await this.createPlotline(input);
		try {
			const plotline = this.plotlines.find(record => record.path === file.path);
			if (!plotline) throw new Error('The new Plotline is not indexed yet.');
			await this.addScenePlotline(scenePath, plotline.id);
		} catch (error) {
			throw new Error(`Created ${file.basename}, but could not add it to the scene: ${error instanceof Error ? error.message : String(error)}`);
		}
		return file;
	}

	/** Uses the user's delete setting. Scene links to it are left in place and surface as dangling. */
	async deletePlotline(id: string, expectedPath: string): Promise<void> {
		const plotline = this.plotlineIndex.byId(id), file = this.app.vault.getAbstractFileByPath(expectedPath);
		if (!plotline || plotline.path !== expectedPath || !(file instanceof TFile))
			throw new Error('This Plotline changed; review it before deleting.');
		await trashVaultEntry(this.app, file);
		if (this.app.vault.getAbstractFileByPath(expectedPath) !== file) this.plotlineIndex.remove(expectedPath);
		this.membershipRevision++; this.emit();
	}

	/**
	 * With `own` (the scene project's notes of the field's kind), a link naming one of them resolves to it even
	 * when Obsidian's first match is a same-named note of another Series book (`preferOwnNote`).
	 */
	private resolveLink(target: string, scenePath: string, own?: readonly { path: string }[]): string | null {
		let resolved: string | null;
		try { resolved = this.app.metadataCache.getFirstLinkpathDest(target, scenePath)?.path ?? null; }
		catch { return null; }
		return own ? preferOwnNote(target, resolved, own) : resolved;
	}

	/** Shortest unambiguous wikilink; Obsidian qualifies it when a same-named note exists elsewhere. */
	private plotlineLinkFor(plotline: PlotlineRecord, scenePath: string, alias: string | null = null): string {
		return this.noteLinkFor(plotline.path, plotline.name, scenePath, alias);
	}

	private noteLinkFor(notePath: string, name: string, scenePath: string, alias: string | null): string {
		const file = this.app.vault.getAbstractFileByPath(notePath);
		if (!(file instanceof TFile)) throw new Error(`${name} is unavailable.`);
		return plotlineLink(this.app.metadataCache.fileToLinktext(file, scenePath, true), alias);
	}

	private cachedPlotlineEntries(path: string, field: 'plotlines' | 'threads' = 'plotlines'): string[] {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return [];
		const value: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter?.[SCENE_FIELDS[field]];
		return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string')
			: typeof value === 'string' && value ? [value] : [];
	}

	private sameScope(scope: PlanningScope): boolean {
		const current = this.getScope();
		return !this.disposed && current?.projectId === scope.projectId && current.manuscriptRoot === scope.manuscriptRoot;
	}

	/** One snapshot → transform → one safe metadata write. A null transform result writes nothing. */
	private async editScenePlotlines(path: string, transform: PlotlineEntriesTransform, scope = this.getScope()): Promise<void> {
		await this.editSceneList(path, 'plotlines', transform, scope);
	}

	private async editSceneList(path: string, field: 'plotlines' | 'threads', transform: PlotlineEntriesTransform, scope = this.getScope()): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!scope || !this.sameScope(scope) || !configuredPathContains(scope.manuscriptRoot, path) || !(file instanceof TFile) || !this.documents)
			throw new Error('This scene is outside the active manuscript.');
		const snapshot = await this.documents.snapshot(file);
		const next = transform(readSceneList(snapshot.content, field));
		const edit = next && buildSceneFieldEdit(snapshot.content, field, next);
		if (!edit) return;
		await this.documents.applyMetadata(snapshot, edit.content,
			() => this.getScope()?.projectId === scope.projectId && configuredPathContains(scope.manuscriptRoot, file.path));
		this.membershipRevision++; this.emit();
	}

	/** A metadata/file event invalidates derived membership and postpones a pending rename repair. */
	private membershipEventSeen(): void {
		this.membershipRevision++;
		if (this.renameRepairTimer !== null) this.scheduleRenameRepair();
	}

	private scheduleRenameRepair(): void {
		if (this.renameRepairTimer !== null) window.clearTimeout(this.renameRepairTimer);
		this.renameRepairTimer = window.setTimeout(() => { this.renameRepairTimer = null; this.runRenameRepairs(); }, RENAME_REPAIR_SETTLE_MS);
	}

	/**
	 * Live repair: entries that no longer resolve and named a renamed Plotline's old path/basename now
	 * link to it (found by ID). Entries Obsidian already updated resolve and are left alone.
	 */
	private runRenameRepairs(): void {
		const scope = this.getScope(), pending = this.pendingRenames, pendingThreads = this.pendingThreadRenames;
		this.pendingRenames = []; this.pendingThreadRenames = [];
		const threadRenames = scope ? pendingThreads.filter(item => item.projectId === scope.projectId) : [];
		if (scope && threadRenames.length) this.queueThreadProjection(scope, 'all', threadRenames);
		const renames = scope ? pending.filter(item => item.projectId === scope.projectId) : [];
		if (!scope || !renames.length) return;
		this.repairScenes(scope, scenePath => entries => {
			let next: string[] | null = null;
			for (const rename of renames) {
				const plotline = this.plotlineIndex.byId(rename.id);
				if (!plotline) continue;
				next = repairRenamedEntries(next ?? entries, rename.oldPath, target => !!this.resolveLink(target, scenePath),
					alias => this.plotlineLinkFor(plotline, scenePath, alias)) ?? next;
			}
			return next;
		});
	}

	/** On project activation and Canvas open: an unresolved entry naming exactly one Plotline is relinked. */
	private scheduleActivationRepair(): void {
		const scope = this.getScope();
		if (!scope || !this.sync || !this.scopeKey || this.activationRepairKey === this.scopeKey) return;
		this.activationRepairKey = this.scopeKey;
		this.repairScenes(scope, scenePath => entries => repairByExactName(entries, target => !!this.resolveLink(target, scenePath),
			this.plotlines, (plotline, alias) => this.plotlineLinkFor(plotline, scenePath, alias)),
		() => { this.activationRepairKey = null; });
	}

	/** Runs in the scene-sync queue, one scene at a time; the metadata cache only preselects candidates. */
	private repairScenes(scope: PlanningScope, transformFor: (scenePath: string) => PlotlineEntriesTransform, onStart = () => {}): void {
		const sync = this.sync;
		if (!sync) return;
		void sync.runFileOperation(async () => {
			onStart();
			for (const path of sync.scenePaths()) {
				if (!this.sameScope(scope)) return;
				let candidate = false;
				try { const cached = this.cachedPlotlineEntries(path); candidate = cached.length > 0 && !!transformFor(path)(cached); }
				catch { candidate = false; }
				if (candidate) await this.repairScene(scope, path, transformFor(path));
			}
		}).catch(() => { /* Best-effort: anything left dangling stays surfaced in Plot. */ });
	}

	/** A stale snapshot (buffer sync, a concurrent link update) is retried once, later in the queue. */
	private async repairScene(scope: PlanningScope, path: string, transform: PlotlineEntriesTransform, retried = false): Promise<void> {
		try { await this.editScenePlotlines(path, transform, scope); }
		catch (error) {
			if (error instanceof StaleLinkSnapshotError && !retried && this.sync)
				void this.sync.runFileOperation(() => this.repairScene(scope, path, transform, true)).catch(() => {});
		}
	}

	// --- Scene-thread projection (`saga-scene-threads`) ----------------------------------------------

	/** Participating scenes per Thread ID, from the one per-file participation index. */
	get threadSceneCounts(): ReadonlyMap<string, number> { return this.threadParticipation.sceneCounts(); }
	/** Scenes whose projection write failed; they are retried on the next trigger or with Retry. */
	get threadProjectionIssues(): readonly { path: string; message: string }[] {
		return [...this.threadRetry].map(([path, message]) => ({ path, message }));
	}
	retryThreadProjection(): void {
		const scope = this.getScope();
		if (scope && this.threadRetry.size) this.queueThreadProjection(scope, [...this.threadRetry.keys()]);
	}

	/**
	 * Canvas-side trigger. A structural change (including undo/redo) re-derives participation and writes only
	 * the scenes whose Thread set changed; a newly attached view (Canvas open) reconciles every scene.
	 */
	private threadCanvasChanged(adapter: PlanningCanvasAdapter, opened: boolean): void {
		const scope = this.getScope(), snapshot = adapter.snapshot();
		if (!scope || !snapshot || snapshot.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath) return;
		const changed = this.threadParticipation.update(snapshot);
		if (opened) this.queueThreadProjection(scope, 'all');
		else if (changed.length || this.threadRetry.size) this.queueThreadProjection(scope, changed);
	}

	/**
	 * Writes run in the scene-sync queue, one scene at a time, through the safe metadata path. `all`
	 * re-reads the Canvas (live view, else the closed file) and writes only scenes whose metadata-cache value
	 * mismatches; a path list (Canvas-driven) goes straight to the authoritative document. Retry-set scenes
	 * join every run.
	 */
	private queueThreadProjection(scope: PlanningScope, paths: 'all' | readonly string[], renames: readonly ThreadRename[] = []): void {
		const sync = this.sync;
		if (!sync || !this.documents) return;
		if (paths === 'all' && !renames.length) {
			if (this.threadReconcileQueued) return;
			this.threadReconcileQueued = true;
		}
		void sync.runFileOperation(async () => {
			if (paths === 'all' && !renames.length) this.threadReconcileQueued = false;
			if (!this.sameScope(scope)) return;
			if (paths === 'all') {
				const snapshot = this.snapshot() ?? await new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId).snapshot();
				if (!this.sameScope(scope) || snapshot.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath) return;
				this.threadParticipation.update(snapshot);
				this.queueThreadResolution(snapshot);
			}
			const tracked = new Set(sync.scenePaths());
			const targets = new Set([...(paths === 'all' ? tracked : paths), ...this.threadRetry.keys()]);
			let changed = false;
			for (const path of targets) {
				if (!this.sameScope(scope)) return;
				if (!tracked.has(path)) { changed = this.threadRetry.delete(path) || changed; continue; }
				const transform = this.threadTransform(path, renames);
				if (paths === 'all' && !this.threadRetry.has(path)) {
					let candidate = true;
					try { candidate = !!transform(this.cachedPlotlineEntries(path, 'threads')); } catch { candidate = true; }
					if (!candidate) continue;
				}
				try { await this.editSceneList(path, 'threads', transform, scope); changed = this.threadRetry.delete(path) || changed; }
				catch (error) {
					if (!this.sameScope(scope)) return;
					this.threadRetry.set(path, error instanceof Error ? error.message : String(error)); changed = true;
				}
			}
			if (changed) this.emit();
		}).catch(() => { /* Failures are per scene and kept in the retry set. */ });
	}

	/** Wanted Threads are those with a valid note; a card that cannot be linked keeps unknown entries. */
	private threadTransform(path: string, renames: readonly ThreadRename[]): PlotlineEntriesTransform {
		return entries => {
			const participation = this.threadParticipation.get(path);
			const wanted = participation.threadIds.map(id => this.threadIndex.byId(id))
				.filter((thread): thread is ThreadRecord => !!thread).sort(compareThreads);
			const keepUnknown = participation.unresolved || wanted.length !== participation.threadIds.length;
			return projectThreadEntries(entries, wanted.map(thread => thread.id), keepUnknown, target => {
				const resolved = this.resolveLink(target, path, this.threads);
				return { resolves: !!resolved, threadId: resolved ? this.threads.find(thread => thread.path === resolved)?.id ?? null : null };
			}, renames, (id, alias) => {
				const thread = this.threadIndex.byId(id);
				if (!thread) throw new Error('That Thread is no longer available.');
				return this.noteLinkFor(thread.path, thread.name, path, alias);
			});
		};
	}

	// --- Thread resolution (`saga-thread-resolved`) --------------------------------------------------

	/**
	 * Every local Thread's resolution: its own checkbox, a Resolution card on `snapshot` attached to a scene or
	 * Chapter, or a resolved segment of its Series storyline. Derived; nothing is written here.
	 */
	threadResolutions(snapshot: Pick<PlanningCanvasSnapshot, 'nodes' | 'edges'> | null): Map<string, ThreadResolution> {
		const byCard = snapshot ? resolvedThreadIds(snapshot) : new Set<string>();
		const series = this.seriesStorylines, projectId = this.plotlineScope?.projectId ?? '';
		return new Map(this.threads.map(thread => [thread.id, threadResolution(thread, byCard.has(thread.id),
			series ? storylineChainOf(series, 'thread', thread) : null, projectId)]));
	}

	/**
	 * A Resolution card attached to a scene or Chapter resolves its whole Thread: `saga-thread-resolved: true` on
	 * this project's note and on every other segment of its Series storyline (current members only; a chain in
	 * conflict is resolved locally only). Only unresolved notes are written, one guarded write each, in the
	 * scene-sync queue, from a fresh Canvas read. Removing the card never un-resolves anything. A failed write is
	 * reported once per note and tried again on the next trigger; orphan cards (no note) resolve nothing.
	 */
	private queueThreadResolution(snapshot: PlanningCanvasSnapshot | null): void {
		const scope = this.getScope();
		if (this.disposed || !snapshot || !scope || snapshot.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath) return;
		if (this.resolutionSyncQueued || !this.threadResolutionTargets(scope, snapshot).length) return;
		this.resolutionSyncQueued = true;
		const run = async (): Promise<void> => {
			this.resolutionSyncQueued = false;
			if (!this.sameScope(scope)) return;
			const current = this.snapshot() ?? await new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId).snapshot();
			if (!this.sameScope(scope) || current.projectId !== scope.projectId || current.canvasPath !== scope.canvasPath) return;
			for (const target of this.threadResolutionTargets(scope, current)) {
				if (!this.sameScope(scope)) return;
				try { await this.writeThreadResolved(target); this.resolutionFailures.delete(target.path); }
				catch (error) {
					if (this.resolutionFailures.has(target.path)) continue;
					this.resolutionFailures.add(target.path);
					this.showError(new Error(`Could not mark ${target.name}${target.projectName ? ` (${target.projectName})` : ''} as resolved: ${
						error instanceof Error ? error.message : String(error)}`));
				}
			}
		};
		const failed = () => { this.resolutionSyncQueued = false; };
		if (this.sync) void this.sync.runFileOperation(run).catch(failed);
		else void run().catch(failed);
	}

	/** The unresolved notes a Canvas's Resolution cards should resolve: this project's, then the other segments'. */
	private threadResolutionTargets(scope: PlanningScope, snapshot: Pick<PlanningCanvasSnapshot, 'nodes' | 'edges'>):
		{ id: string; path: string; name: string; projectName: string | null }[] {
		const resolved = resolvedThreadIds(snapshot);
		if (!resolved.size) return [];
		const targets: { id: string; path: string; name: string; projectName: string | null }[] = [];
		let series: SeriesStorylines | null | undefined;
		for (const id of resolved) {
			const thread = this.threadIndex.byId(id);
			if (!thread) continue;
			if (!thread.resolved) targets.push({ id: thread.id, path: thread.path, name: thread.name, projectName: null });
			if (!thread.seriesStorylineId) continue;
			if (series === undefined) series = this.seriesStorylines;
			const chain = series ? storylineChainOf(series, 'thread', thread) : null;
			if (!chain || chain.conflictProjectIds.length) continue;
			for (const segment of chain.segments) if (segment.projectId !== scope.projectId && !segment.record.resolved)
				targets.push({ id: segment.record.id, path: segment.record.path, name: segment.record.name, projectName: segment.projectName });
		}
		return targets;
	}

	/** One guarded write: refuses unless the note still carries that Thread ID; changes only `saga-thread-resolved`. */
	private async writeThreadResolved(target: { id: string; path: string }): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(target.path);
		if (!(file instanceof TFile)) throw new Error('the note moved or was deleted');
		let written: Record<string, unknown> | null = null;
		await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			if (frontmatter[THREAD_FIELDS.id] !== target.id) throw new Error('the note changed');
			if (frontmatter[THREAD_FIELDS.resolved] === true) return;
			frontmatter[THREAD_FIELDS.resolved] = true;
			written = { ...frontmatter };
		});
		if (written && this.setNote(file.path, written)) this.emit();
	}

	get synchronizationIssues(): readonly string[] { return this.sync?.problems ?? []; }
	subscribe(listener: () => void): () => void { this.listeners.add(listener); listener(); return () => this.listeners.delete(listener); }
	/**
	 * Like `subscribe`, but forwards only emits that changed a storyline reader's inputs: the scope, both local
	 * indexes, scene membership events, tracked scenes, the Series context and the other members' notes.
	 * Selection-only and other UI emits (frequent on the Canvas) are dropped, so the Timeline and Series views
	 * don't re-derive for them. Compared by identity, like the card-line presentation key.
	 */
	subscribeStorylines(listener: () => void): () => void {
		let last: readonly unknown[] = [];
		return this.subscribe(() => {
			const next = [this.scopeKey, this.plotlineIndex.plotlines, this.threadIndex.threads, this.membershipRevision,
				this.sync?.sceneVersion ?? -1, this.seriesContextKey, this.seriesNotes.revision, this.plotlineFolder?.status];
			if (next.length === last.length && next.every((value, index) => value === last[index])) return;
			last = next;
			listener();
		});
	}
	syncPlotButtons(): void { for (const adapter of this.adapters.values()) adapter.syncPlotPanelState(); }
	private emit(): void {
		this.syncStorylinePresentation();
		this.ensurePlotlineBaseOnActivation();
		for (const listener of this.listeners) listener();
	}

	/** Repaints card lines and Focus only when the Plotline set or membership inputs changed. */
	private syncStorylinePresentation(): void {
		if (this.disposed || !this.adapters.size) return;
		const key = [this.scopeKey, this.plotlineIndex.plotlines, this.threadIndex.threads, this.membershipRevision, this.sync?.sceneVersion ?? -1];
		if (key.length === this.storylinePresentationKey.length && key.every((value, index) => value === this.storylinePresentationKey[index])) return;
		this.storylinePresentationKey = key;
		for (const adapter of this.adapters.values()) {
			try { adapter.plotlinesChanged(); }
			catch { /* Presentation only; the adapter's next refresh repaints. */ }
		}
	}

	private scenePlotlineLine(path: string): ScenePlotlineLine | null {
		const ids = this.plotlineMembership.byScene.get(path);
		return ids ? scenePlotlineLine(ids, this.plotlines) : null;
	}

	/** A Focus whose Plotline or Thread note left the index ends; the Plot panel learns about it on the next emit. */
	private focusIds(leaf: WorkspaceLeaf, snapshot: () => PlanningCanvasSnapshot | null): PlanningFocusIds | null {
		const target = this.focusByLeaf.get(leaf);
		if (!target) return null;
		if (!this.focusTargetExists(target)) {
			this.focusByLeaf.delete(leaf);
			queueMicrotask(() => { if (!this.disposed) for (const listener of this.listeners) listener(); });
			return null;
		}
		const current = snapshot();
		if (!current) return null;
		if (target.kind === 'promise') {
			this.graph.update(current);
			return promiseFocus(current, this.graph.all().find(item => item.promiseId === target.id)
				?? { promiseId: target.id, payoffIds: [], introducingSceneIds: [], payoffSceneIds: [] });
		}
		return target.kind === 'thread' ? threadFocus(current, target.id)
			: plotlineFocus(current, new Set(this.plotlineMembership.scenes.get(target.id) ?? []));
	}

	private focusTargetExists(target: PlanningFocusTarget): boolean {
		if (target.kind === 'promise') {
			// With no live Canvas, Focus has nothing to show yet; toggling opens it and checks again.
			const snapshot = this.snapshot(), node = snapshot?.nodes.find(item => item.id === target.id);
			const marker = node?.type === 'text' ? readSagaCanvasMetadata(node.data) : null;
			return !snapshot || marker?.kind === 'planning-card' && marker.type === 'Promise';
		}
		return !!(target.kind === 'thread' ? this.threadIndex.byId(target.id) : this.plotlineIndex.byId(target.id));
	}

	/** The leaf Storylines acts on: the active registered Canvas, else the preferred one, else any live one. */
	private focusLeaf(): WorkspaceLeaf | null {
		return this.activeAdapter()?.leaf ?? [...this.adapters.values()].find(adapter => !adapter.isDisposed)?.leaf ?? null;
	}

	/** Focus shown in Storylines: that of the leaf Storylines would act on. */
	get focus(): PlanningFocusTarget | null {
		const leaf = this.focusLeaf(), target = leaf ? this.focusByLeaf.get(leaf) : undefined;
		return target && this.focusTargetExists(target) ? target : null;
	}

	/** Toggles Plotline Focus in the active Canvas view, opening the registered Canvas first when none is live. */
	togglePlotlineFocus(id: string): Promise<void> { return this.toggleFocus({ kind: 'plotline', id }); }
	/** Thread Focus: the Thread's cards, its participating scenes, the edges among them, and their groups. */
	toggleThreadFocus(id: string): Promise<void> { return this.toggleFocus({ kind: 'thread', id }); }
	/** Promise Focus: the Promise, its Payoff, the scenes on either side, the cards between them and their groups. */
	togglePromiseFocus(id: string): Promise<void> { return this.toggleFocus({ kind: 'promise', id }); }

	private async toggleFocus(target: PlanningFocusTarget): Promise<void> {
		const unavailable = `That ${target.kind === 'thread' ? 'Thread' : target.kind === 'promise' ? 'Promise' : 'Plotline'} is no longer available.`;
		if (!this.focusTargetExists(target)) throw new Error(unavailable);
		const leaf = await this.liveLeaf('Open the Planning Canvas to use Focus.');
		if (!this.focusTargetExists(target)) throw new Error(unavailable);
		if (sameFocusTarget(this.focusByLeaf.get(leaf), target)) this.focusByLeaf.delete(leaf);
		else this.focusByLeaf.set(leaf, target);
		this.adapters.get(leaf)?.focusChanged();
		this.emit();
	}

	/** The leaf Storylines acts on; with no live registered Canvas, opens it in a new tab first. */
	private async liveLeaf(unavailable: string): Promise<WorkspaceLeaf> {
		const leaf = this.focusLeaf();
		if (leaf) return leaf;
		const scope = this.getScope(), file = scope ? this.app.vault.getAbstractFileByPath(scope.canvasPath) : null;
		if (!(file instanceof TFile)) throw new Error('The Planning Canvas is unavailable.');
		const opened = this.app.workspace.getLeaf('tab');
		await opened.openFile(file, { active: true }); this.refresh();
		if (!this.adapters.has(opened)) throw new Error(unavailable);
		this.preferredLeaf = opened;
		return opened;
	}

	clearFocus(): void {
		const leaf = this.focusLeaf();
		if (!leaf || !this.focusByLeaf.delete(leaf)) return;
		this.adapters.get(leaf)?.focusChanged();
		this.emit();
	}
	private planningCanvasChanged(leaf: WorkspaceLeaf,
		change?: { nodeIds: readonly string[]; edgeIds: readonly string[]; movedNodeIds: readonly string[];
			geometryNodeIds?: readonly string[]; colorNodeIds?: readonly string[];
			colorEdgeIds?: readonly string[]; structural: boolean }): void {
		// A restructuring rewrites the Canvas file; live views reload it and must not feed back until the rescan.
		if (this.held) return;
		const adapter = this.adapters.get(leaf);
		if (adapter) {
			const settled = change?.movedNodeIds.length ? adapter.snapshot() : null;
			if (change?.movedNodeIds.length) for (const nodeId of change.movedNodeIds) {
				this.moveQueue = this.moveQueue.then(() => this.sync?.runFileOperation(
					() => this.moveSceneForChapterDrop(adapter, nodeId, settled)))
					.catch(this.showError);
			}
			if (!change || change.structural) this.reconcilePlanningMarkers(adapter);
			if (change && (change.structural || change.nodeIds.length || change.edgeIds.length
				|| change.geometryNodeIds?.length || change.colorNodeIds?.length || change.colorEdgeIds?.length)) {
				const source = adapter.snapshot();
				if (source) for (const other of this.adapters.values()) if (other !== adapter)
					other.mirrorManagedObjects(source, change);
			}
		}
		if (!change || change.structural) this.sync?.canvasChanged();
		if (adapter && (!change || change.structural)) this.threadCanvasChanged(adapter, !change);
		// A Resolution card attached or a card's role changed: resolve its Thread here and across the Series.
		if (adapter && (!change || change.structural || change.nodeIds.length || change.edgeIds.length)) this.queueThreadResolution(adapter.snapshot());
		this.emit();
	}
	private async moveSceneForChapterDrop(adapter: PlanningCanvasAdapter, nodeId: string, snapshot: PlanningCanvasSnapshot | null): Promise<void> {
		const scope = this.getScope();
		if (!scope || !snapshot || adapter.isDisposed || adapter.isDragging
			|| snapshot.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath) return;
		const node = snapshot.nodes.find(item => item.id === nodeId), marker = node && readSagaCanvasMetadata(node.data);
		if (!node?.filePath || marker?.kind !== 'scene' || !this.sync?.owns(node.filePath, marker.sceneId)) return;
		const file = this.app.vault.getAbstractFileByPath(node.filePath);
		if (!(file instanceof TFile) || file.extension !== 'md') return;
		const destination = chapterAtCard(snapshot, nodeId, scope.manuscriptRoot);
		if (destination.ambiguous) { new Notice('Planning: Scene overlaps connected chapters; manuscript file was left in place.'); return; }
		if (!destination.chapter) {
			if (chapterForScenePath(snapshot, scope.manuscriptRoot, file.path))
				new Notice('Planning: Scene is outside connected chapters; manuscript file remains in its current folder.');
			return;
		}
		const folder = chapterFolder(destination.chapter, scope.manuscriptRoot);
		if (!folder || file.parent?.path === folder) return;
		try {
			for (const other of this.adapters.values()) if (other !== adapter) {
				if (other.isDragging) return;
				await other.awaitPendingSave();
			}
			await adapter.flushBeforeFileMove();
		}
		catch (error) {
			if (adapter.isDisposed || this.disposed || this.getScope()?.projectId !== scope.projectId) return;
			throw error;
		}
		const current = adapter.snapshot(), currentScope = this.getScope();
		const latest = current?.nodes.find(item => item.id === nodeId);
		const latestMarker = latest && readSagaCanvasMetadata(latest.data);
		if (!current || !latest || this.disposed || adapter.isDisposed || currentScope?.projectId !== scope.projectId
			|| currentScope.canvasPath !== scope.canvasPath || adapter.isDragging
			|| latest.filePath !== file.path || latestMarker?.kind !== 'scene' || latestMarker.sceneId !== marker.sceneId
			|| ['x', 'y', 'width', 'height'].some(key => latest.data[key] !== node.data[key])
			|| chapterAtCard(current, nodeId, scope.manuscriptRoot).chapter?.id !== destination.chapter.id
			|| chapterFolder(current.nodes.find(item => item.id === destination.chapter!.id)!, scope.manuscriptRoot) !== folder
			|| !this.sync?.owns(file.path, marker.sceneId)) return;
		await moveOrderedSceneToFolder(this.app, file, folder);
	}
	private reconcilePlanningMarkers(adapter: PlanningCanvasAdapter): void {
		const snapshot = adapter.snapshot(); if (!snapshot) return;
		const liveIds = new Set([...this.adapters.values()].flatMap(item => item.snapshot()?.nodes.map(node => node.id) ?? []));
		for (const [key, id] of this.markerOwners) if (!liveIds.has(id)) this.markerOwners.delete(key);
		const currentBeats = new Map(snapshot.nodes.map(node => [node.id, node.type === 'text' ? beatCardState(node.data, null) : null]));
		for (const [key, id] of this.markerOwners) {
			if (!key.startsWith('beat:') || !currentBeats.has(id)) continue;
			const state = currentBeats.get(id);
			if (!state || state.status === 'unresolved' || key !== `beat:${state.beat.structure}:${state.beat.subtype}`) this.markerOwners.delete(key);
		}
		for (const node of snapshot.nodes) {
			const marker = readSagaCanvasMetadata(node.data);
			if (marker?.kind !== 'chapter-group' && marker?.kind !== 'act-group' && marker?.kind !== 'planning-card') continue;
			const state = currentBeats.get(node.id);
			if (state && state.status === 'unresolved') continue;
			const identity = markerIdentity(marker);
			const owner = this.markerOwners.get(identity);
			const duplicate = !!owner && owner !== node.id;
			if (!owner) this.markerOwners.set(identity, node.id);
			const beatKey = state && `beat:${state.beat.structure}:${state.beat.subtype}`;
			const beatOwner = beatKey && this.markerOwners.get(beatKey);
			const duplicatePoint = !!beatOwner && beatOwner !== node.id;
			if (beatKey && !beatOwner && !duplicate) this.markerOwners.set(beatKey, node.id);
			if (!duplicate && !duplicatePoint) continue;
			// A copied Chapter or Act group keeps its look but not its folder: one group per folder.
			const replacement: SagaCanvasMetadata = marker.kind === 'chapter-group'
				? { ...marker, chapterId: crypto.randomUUID(), folderPath: '' }
				: marker.kind === 'act-group' ? { ...marker, actId: crypto.randomUUID(), folderPath: '' }
				: { ...marker, cardId: duplicate ? crypto.randomUUID() : marker.cardId,
					...(duplicatePoint || duplicate && !!marker.plotPointSubtype ? { type: 'Idea', plotPointSubtype: '',
						...(isCustomId(marker.plotPointStructure) && { plotPointName: undefined, plotPointStructureName: undefined,
							plotPointIndex: undefined, plotPointCount: undefined }),
						// The copy is an ordinary Idea: the original beat keeps its Beat Sheet state.
						plotPointDeveloped: undefined, plotPointOmitted: undefined, plotPointTargetStart: undefined,
						plotPointTargetEnd: undefined, plotPointPrimaryScene: undefined, plotPointPlacedX: undefined, plotPointPlacedY: undefined,
						...(marker.plotPointStructure !== undefined ? { plotPointStructure: '' } : {}) } : {}) };
			if (adapter.writeSagaMetadata(node.id, replacement)) {
				this.markerOwners.set(markerIdentity(replacement), node.id);
			}
			else new Notice(`Planning: Could not assign a fresh identity to copied Canvas object ${node.id}.`);
		}
	}
	private showError = (error: unknown): void => { new Notice(error instanceof Error ? error.message : String(error)); };
	private contextOriginValid(scope: PlanningScope | null, leaf: WorkspaceLeaf | null): boolean {
		const current = this.getScope();
		const adapter = leaf && this.adapters.get(leaf);
		return !!scope && !!current && !!leaf && !!adapter && !adapter.isDisposed
			&& adapter.viewIdentity === leaf.view && samePath(viewFilePath(leaf) ?? '', scope.canvasPath)
			&& current.projectId === scope.projectId && current.canvasPath === scope.canvasPath
			&& adapter.scope.projectId === scope.projectId && adapter.scope.canvasPath === scope.canvasPath;
	}
	get activeScope(): PlanningScope | null { return this.getScope(); }
	openAddSceneDialog(chapterId?: string, expectedFolderPath?: string, origin?: { x: number; y: number }): void {
		if (!this.sync) return;
		void this.buildAddSceneDialog(chapterId, expectedFolderPath, origin).catch(this.showError);
	}
	private async buildAddSceneDialog(chapterId?: string, expectedFolderPath?: string, origin?: { x: number; y: number }): Promise<void> {
		const scope = this.getScope();
		const originLeaf = origin ? this.preferredLeaf : null;
		const snapshot = chapterId ? await this.snapshotForPlot()
			: origin && originLeaf ? this.adapters.get(originLeaf)?.snapshot() ?? null : this.snapshot();
		const chapter = chapterId ? snapshot?.nodes.find(node => node.id === chapterId) ?? null
			: origin && snapshot && scope ? groupAtPosition(snapshot, origin, node => !!chapterFolder(node, scope.manuscriptRoot))
				: snapshot && chapterForSelection(snapshot);
		const folder = chapter && scope ? chapterFolder(chapter, scope.manuscriptRoot) : null;
		if (chapterId && (!scope || !chapter || !folder || folder !== expectedFolderPath)) {
			this.showError(new Error('Connect a folder to this Chapter before adding a scene.'));
			return;
		}
		const modal = new Modal(this.app);
		modal.titleEl.setText('Add scene');
		modal.modalEl.addClass('saga-add-scene-modal');
		if (folder) modal.contentEl.createEl('p', { cls: 'saga-add-scene-intro', text: `Create in ${folder}` });
		const input = modal.contentEl.createEl('input', { type: 'text', placeholder: 'Scene title' });
		input.addClass('saga-planning-scene-title');
		const row = modal.contentEl.createDiv('modal-button-container');
		new ButtonComponent(row).setButtonText('Cancel').onClick(() => modal.close());
		// One creation per dialog: a repeated click or Enter while the scene is being created adds nothing.
		let creating = false;
		new ButtonComponent(row).setButtonText('Add scene').setCta().onClick(() => {
			if (creating) return;
			if (origin && !this.contextOriginValid(scope, originLeaf)) {
				this.showError(new Error('The Planning Canvas changed; choose Add scene again.')); return;
			}
			if (originLeaf) this.preferredLeaf = originLeaf;
			creating = true;
			void this.addScene(input.value, folder, chapter?.id, origin).then(() => modal.close(), error => { creating = false; this.showError(error); });
		});
		input.addEventListener('keydown', event => { if (event.key === 'Enter') {
			event.preventDefault(); row.querySelector<HTMLButtonElement>('.mod-cta')?.click();
		} });
		modal.open(); input.focus();
	}
	private promptAddChapter(origin?: { x: number; y: number }): void {
		const scope = this.getScope();
		const originLeaf = origin ? this.preferredLeaf : null;
		const modal = new Modal(this.app); modal.titleEl.setText('Add chapter');
		const input = modal.contentEl.createEl('input', { type: 'text', placeholder: 'Chapter title' });
		const row = modal.contentEl.createDiv();
		new ButtonComponent(row).setButtonText('Cancel').onClick(() => modal.close());
		new ButtonComponent(row).setButtonText('Add chapter').setCta().onClick(() => {
			if (origin && !this.contextOriginValid(scope, originLeaf)) {
				this.showError(new Error('The Planning Canvas changed; choose Add chapter again.')); return;
			}
			if (originLeaf) this.preferredLeaf = originLeaf;
			void this.addChapter(input.value, origin).then(() => { modal.close(); this.openPlotPanel(); }, this.showError);
		});
		input.addEventListener('keydown', event => { if (event.key === 'Enter') {
			event.preventDefault(); row.querySelector<HTMLButtonElement>('.mod-cta')?.click();
		} });
		modal.open(); input.focus();
	}

	async addScene(title: string, folderPath: string | null = null, chapterId?: string,
		origin?: { x: number; y: number }): Promise<TFile> {
		if (!this.sync) throw new Error('Planning scene synchronization is unavailable.');
		if (chapterId) {
			const scope = this.getScope();
			const snapshot = await this.snapshotForPlot();
			const chapter = snapshot?.nodes.find(node => node.id === chapterId);
			if (!scope || !chapter || chapterFolder(chapter, scope.manuscriptRoot) !== folderPath)
				throw new Error('The Chapter folder connection changed; choose Add scene again.');
		}
		const file = await this.sync.addScene(title, folderPath ?? undefined, chapterId, origin);
		await this.sync.whenIdle();
		this.emit(); return file;
	}

	addChapter(title: string, origin?: { x: number; y: number }): Promise<string> {
		const adapter = (origin && this.preferredLeaf ? this.adapters.get(this.preferredLeaf) : undefined)
			?? this.activeAdapter() ?? this.adapters.values().next().value;
		const snapshot = adapter?.snapshot();
		if (!adapter || !snapshot || !title.trim() || origin && (snapshot.projectId !== this.getScope()?.projectId
			|| snapshot.canvasPath !== this.getScope()?.canvasPath))
			return Promise.reject(new Error('Open the primary Planning Canvas and enter a chapter title.'));
		const selectedGroup = origin ? groupAtPosition(snapshot, origin)
			: snapshot.selectedIds.map(id => snapshot.nodes.find(item => item.id === id && item.type === 'group'))
				.find((item): item is PlanningCanvasObject => !!item);
		const root = this.getScope()?.manuscriptRoot;
		try {
			// A Chapter without a folder yet: at the click, in the selected group, else after the book's last Chapter.
			const placement: Placement = placeChapter(snapshot, root ? canvasBook(snapshot, root) : [],
				{ folder: null, ...(origin ? { click: origin } : {}), ...(selectedGroup ? { groupId: selectedGroup.id } : {}) });
			const { x, y, width, height } = placement.box;
			const id = this.withRoomLive(adapter, placement.changes, 'Could not make room inside the selected native group.', () => {
				const created = adapter.createPlanningNode('group', title.trim(), x, y, { kind: 'chapter-group', chapterId: crypto.randomUUID() }, { width, height });
				if (!created) throw new Error('The native Canvas could not create this Chapter group.');
				return created;
			});
			adapter.focusObject(id); this.emit(); return Promise.resolve(id);
		} catch (error) { return Promise.reject(error instanceof Error ? error : new Error(String(error))); }
	}

	/**
	 * One addition to a live Canvas that may first make room: the moves, then `add`, in this task, so native history keeps
	 * them as one Undo step. When `add` fails the moves are put back, so no gap stays behind.
	 */
	private withRoomLive<T>(adapter: PlanningCanvasAdapter, changes: readonly PlanningGeometryChange[], refused: string, add: () => T): T {
		if (changes.length && !adapter.applyGeometry(changes)) throw new Error(refused);
		try { return add(); }
		catch (error) {
			if (error instanceof RoomStays) throw error;
			const message = error instanceof Error ? error.message : String(error);
			if (changes.length && !adapter.applyGeometry(changes.map(({ id, before, after }) => ({ id, before: after, after: before }))))
				throw new Error(`${message} The space made for it stays; move the cards back on the Planning Canvas.`);
			throw error;
		}
	}

	/**
	 * Manual, idempotent Chapter reconciliation of the registered Canvas (live view, else the closed file):
	 * every manuscript folder that directly holds scenes gets a connected Chapter group containing their cards.
	 */
	async reconcileChapters(): Promise<ChapterReconcileResult> {
		if (!this.sync || !this.getScope()) throw new Error('Choose an active Planning project first.');
		const result = await this.sync.reconcileChapters();
		this.emit(); return result;
	}
	beginManuscriptImport(projectId: string, paths: ReadonlySet<string>): () => Promise<void> {
		if (!this.sync) return () => Promise.reject(new Error('Planning synchronization is unavailable.'));
		return this.sync.beginImport(projectId, paths);
	}

	/** Verify the imported cards and Chapters, then fill empty connected Chapter summaries. Runs in the scene-sync queue. */
	async finishImportedChapters(plan: ScrivenerProposal, validate: () => void): Promise<string[]> {
		const sync = this.sync, scope = this.getScope();
		if (!sync || !scope || scope.projectId !== plan.history.owner.projectId || scope.manuscriptRoot !== plan.manuscriptRoot)
			throw new Error('The book’s Planning Canvas is unavailable.');
		let omissions: string[] = [];
		await sync.runFileOperation(async () => {
			const live = this.liveCanvas(), closed = live ? null : new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId);
			const snapshot = live?.snapshot ?? await closed!.snapshot();
			const guard = () => {
				validate();
				if (!this.sameScope(scope) || (closed && this.liveAdapter())) throw new Error('The Planning Canvas changed during import.');
			};
			guard();
			const review = reviewImportedCanvas(plan, snapshot);
			if (review.problems.length) throw new Error(review.problems.slice(0, 5).join('\n')
				+ (review.problems.length > 5 ? `\n…and ${review.problems.length - 5} more.` : ''));
			for (const { node, marker, summary } of review.summaries) {
				guard();
				if (live) live.adapter.updateGroupSummary(node.id, summary, '');
				else if (!await closed!.writeMarker(node.id, { ...marker, summary })) throw new Error('The connected Chapter changed.');
			}
			if (closed) await closed.commit(guard);
			if (live && review.summaries.length) {
				const latest = live.adapter.snapshot();
				if (latest) this.mirrorChapterChanges(latest, live.adapter, review.summaries.map(entry => entry.node.id));
				await live.adapter.flushBeforeFileMove();
			}
			omissions = review.omissions;
		});
		this.emit();
		return omissions;
	}
	runChapterReconciliation(): void {
		void this.reconcileChapters().then(({ created, moved, acts, chapters, problems }) => {
			const parts = [created ? `added ${created} chapter group${created === 1 ? '' : 's'}` : '',
				acts ? `added ${acts} act group${acts === 1 ? '' : 's'}` : '',
				chapters ? `moved ${chapters} chapter${chapters === 1 ? '' : 's'} to ${chapters === 1 ? 'its act' : 'their acts'}` : '',
				moved ? `moved ${moved} scene card${moved === 1 ? '' : 's'}` : '',
				// The problems were each announced in their own notice during the run.
				problems ? `${problems} problem${problems === 1 ? '' : 's'} left, see the notices` : ''].filter(Boolean);
			new Notice(parts.length ? `Planning chapters: ${parts.join(', ')}.` : 'Planning chapters already match the manuscript folders.');
		}, this.showError);
	}

	readonly resolveActiveStructure: StoryCatalogueResolver = id => isCustomId(id)
		? this.projectStoryCatalogue()(id) : builtInStoryCatalogue(id);

	projectStoryCatalogue(projectId = this.getScope()?.projectId): StoryCatalogueResolver {
		return projectCatalogue(projectId ? this.storyStructureStore?.custom?.adoptions(projectId) : undefined);
	}

	/** The active project's selected story structure, or null when none is selected yet. */
	activeStoryStructure(): StoryStructureId | null {
		const scope = this.getScope();
		return scope && this.storyStructureStore ? this.storyStructureStore.get(scope.projectId) : null;
	}

	/**
	 * Add plot points: with no structure selected the structure picker opens first; otherwise only the active
	 * structure's missing canonical cards are created (idempotent).
	 */
	requestAddPlotPoints(origin?: { x: number; y: number }): void {
		const structure = this.activeStoryStructure();
		if (!structure) { this.openStoryStructurePicker(origin); return; }
		const name = storyStructureDefinition(structure, this.projectStoryCatalogue()).name;
		void this.addPlotPoints(origin, structure).then(count => this.plotPointsAddedNotice(name, count), this.showError);
	}

	private plotPointsAddedNotice(name: string, count: number): void {
		new Notice(count ? `Added ${count} missing plot point${count === 1 ? '' : 's'} (${name}).`
			: `All plot points of ${name} are already on this Canvas.`);
	}

	/** The live registered Canvas plot points go into: the clicked one for a context-menu origin. */
	private plotPointAdapter(origin?: { x: number; y: number }): { adapter: PlanningCanvasAdapter; snapshot: PlanningCanvasSnapshot } {
		const adapter = (origin && this.preferredLeaf ? this.adapters.get(this.preferredLeaf) : undefined)
			?? this.activeAdapter() ?? this.adapters.values().next().value;
		const snapshot = adapter?.snapshot();
		if (!adapter || adapter.registeredCanvasChanged || !snapshot || snapshot.projectId !== this.getScope()?.projectId
			|| snapshot.canvasPath !== this.getScope()?.canvasPath)
			throw new Error('Open the primary Planning Canvas first.');
		return { adapter, snapshot };
	}

	/** `only` limits the insertion to one missing beat (the Beat Sheet's Create card); otherwise every missing beat. */
	async addPlotPoints(origin?: { x: number; y: number }, structure = this.activeStoryStructure(), only?: string): Promise<number> {
		if (!structure) throw new Error('Choose a story structure first.');
		if (this.switchingStructure) throw new Error('A story structure change is already in progress.');
		const { adapter, snapshot } = this.plotPointAdapter(origin);
		return this.insertMissingPlotPoints(adapter, snapshot, structure, origin, only);
	}

	private insertMissingPlotPoints(adapter: PlanningCanvasAdapter, snapshot: PlanningCanvasSnapshot, structure: StoryStructureId,
		origin?: { x: number; y: number }, only?: string): number {
		const resolve = this.projectStoryCatalogue(snapshot.projectId);
		const missing = missingPlotPoints(snapshot, structure, resolve).filter(point => only === undefined || point.subtype === only);
		if (isCustomId(structure)) {
			const definition = storyStructureDefinition(structure, resolve);
			const changes = revisionCardChanges(snapshot, definition);
			if (changes.length) {
				const signature = JSON.stringify(changes);
				for (const other of this.adapters.values()) if (other !== adapter) {
					const mirror = other.snapshot();
					if (!mirror || other.registeredCanvasChanged || JSON.stringify(revisionCardChanges(mirror, definition)) !== signature)
						throw new Error('Open Canvas views disagree about the beat cards. Review them before updating.');
				}
				if (!adapter.updateMarkedTextNodes(changes)) throw new Error('The Canvas could not refresh the custom beat cards.');
				const settled = adapter.snapshot(), ids = changes.map(change => change.nodeId);
				if (settled) for (const other of this.adapters.values()) if (other !== adapter)
					other.mirrorManagedObjects(settled, { nodeIds: [], edgeIds: [], contentNodeIds: ids, colorNodeIds: ids, onlyContentNodes: true });
			}
		}
		const selectedGroup = origin ? undefined : snapshot.nodes.find(node => node.type === 'group' && snapshot.selectedIds.includes(node.id));
		const current = adapter.snapshot(); if (!current) throw new Error('Planning Canvas closed during insertion.');
		// Under the book, each below its place in the story (the structure's suggested placement), moving nothing; at a
		// click or in a selected group, in a row there. Cards of the structure still in their row keep that row's height.
		const scope = this.getScope(), assigned = (id: string) => current.edges.some(edge => edge.data.fromNode === id
			&& current.nodes.some(item => item.id === edge.data.toNode && (item.type === 'file' || item.type === 'group')));
		const rowIds = current.nodes.filter(node => plotPoint(node, resolve)?.structure === structure && placedBySaga(node) && !assigned(node.id)).map(node => node.id);
		const boxes = missing.length ? placePlotPoints(current, scope ? canvasBook(current, scope.manuscriptRoot) : [], { size: PLOT_POINT_SIZE, rowIds,
			positions: missing.map(point => point.placement ? (point.placement.start + point.placement.end) / 200 : null),
			...(origin ? { click: origin } : selectedGroup ? { groupId: selectedGroup.id } : {}) }) : [];
		// Placement moves nothing, so a structure switch keeps the previous plot points exactly where they are.
		missing.forEach((point, at) => {
			const { x, y } = boxes[at]!;
			// The placed position goes with the card: while it stays there, an assignment moves it (CL-06).
			const id = adapter.createPlanningNode('text', point.label, x, y, { kind: 'planning-card', cardId: crypto.randomUUID(),
				type: 'Plot point', plotPointSubtype: point.subtype, plotPointStructure: point.structure, ...customCardFields(point),
				plotPointPlacedX: x, plotPointPlacedY: y });
			if (!id) throw new Error(`The native Canvas could not create ${point.label}; retry adds only missing points.`);
		});
		this.emit();
		if (missing.length) void this.ensureStoryStructureBase(true);
		return missing.length;
	}

	/**
	 * `openCanvas` (the Beat Sheet): choosing or Add missing first opens the registered Canvas when no live view
	 * exists, because adopting a structure adds and keeps cards there. Browsing and Inspect never open it.
	 */
	openStoryStructurePicker(origin?: { x: number; y: number }, options: { openCanvas?: boolean } = {}): void {
		const scope = this.getScope(), originLeaf = origin ? this.preferredLeaf : null, store = this.storyStructureStore;
		if (!scope || !store) { this.showError(new Error('Choose an active Planning project first.')); return; }
		openStructureLibrary(this.app, scope.projectId, () => store.get(scope.projectId), store.custom, (id, active, definition, update) => {
			const choose = () => {
				if (!this.sameScope(scope) || this.getScope()?.canvasPath !== scope.canvasPath || active !== this.activeStoryStructure()
					|| origin && !this.contextOriginValid(scope, originLeaf)) throw new Error('The Planning Canvas changed. Reopen the structure library.');
				if (originLeaf) this.preferredLeaf = originLeaf;
				this.chooseStoryStructure(id, origin, definition, update);
			};
			if (options.openCanvas && !this.liveAdapter()) void this.revealRegisteredCanvas().then(leaf => {
				if (!leaf) throw new Error('The primary Planning Canvas is unavailable.');
				choose();
			}).catch(this.showError);
			else choose();
		});
	}

	private chooseStoryStructure(structure: StoryStructureId, origin?: { x: number; y: number }, incoming?: CustomStructure, update = false): void {
		const scope = this.getScope();
		if (!scope) return;
		let live: ReturnType<PlanningService['plotPointAdapter']>;
		try { live = this.plotPointAdapter(origin); }
		catch (error) { this.showError(error); return; }
		const previous = this.activeStoryStructure();
		const own = this.storyStructureStore?.custom?.adoptions(scope.projectId).find(s => s.id === structure);
		const revision = update && own && incoming ? customCatalogue(incoming) : undefined;
		const impact = structureSwitchImpact(live.snapshot, previous, structure, scope.manuscriptRoot, this.projectStoryCatalogue(scope.projectId), revision);
		const name = incoming?.name ?? storyStructureDefinition(structure, this.projectStoryCatalogue(scope.projectId)).name;
		const patches = incoming && revisionCardChanges(live.snapshot, customCatalogue(incoming));
		const before = patches && JSON.stringify(patches);
		const run = (remove = false) => void this.switchStoryStructure(structure, origin, remove, {
			adapter: live.adapter, signature: impact.signature, before, previousAdoption: JSON.stringify(own),
		}, incoming, update).then(({ removed, added }) => {
			if (update && incoming) new Notice(`Adopted ${incoming.name}, revision ${incoming.revision}. Added ${added} and removed ${removed} plot points.`);
			else if (removed) new Notice(`Story structure changed to ${name}: removed ${removed} and added ${added} plot point${added === 1 ? '' : 's'}.`);
			else this.plotPointsAddedNotice(name, added);
		}, this.showError);
		if (!impact.cards.length && !revision) { run(); return; }
		const modal = new Modal(this.app);
		modal.titleEl.setText(revision ? 'Review structure update' : 'Switch story structure');
		if (revision && own && incoming) {
			modal.contentEl.createEl('p', { text: `Update ${own.name} from project revision ${own.revision} to library revision ${incoming.revision}.` });
			const changes = modal.contentEl.createEl('ul');
			for (const change of revisionChanges(own, incoming)) changes.createEl('li', { text: change });
			modal.contentEl.createEl('p', { text: `Canonical name lines to refresh: ${patches?.filter(p => p.text !== p.expectedText).length ?? 0}. Native beat colours to update: ${patches?.filter(p => p.color).length ?? 0}. Author-written first lines and personal colours are preserved.` });
		}
		if (impact.cards.length) {
			modal.contentEl.createEl('p', { text: `Keep the ${impact.cards.length} previous plot points on the Canvas as inactive cards. ${revision ? 'Their text and connections are retained.' : 'Switch back to reactivate them.'}` });
			modal.contentEl.createEl('p', { text: `Cards with authored synopsis: ${impact.authored}. Native connections: ${impact.edgeCount}. Direct scene or chapter assignments that will stop counting: ${previous ? impact.assignments : 0}.` });
			const list = modal.contentEl.createEl('details');
			list.createEl('summary', { text: 'Affected plot points' });
			const items = list.createEl('ul');
			impact.cards.forEach(({ beat }, index) => items.createEl('li', { text: [beat.label, impact.synopses[index]].filter(Boolean).join(' · ') }));
			if (impact.connections.length) {
				const detail = modal.contentEl.createEl('details');
				detail.createEl('summary', { text: 'Affected connections' });
				const edges = detail.createEl('ul');
				for (const label of impact.connections) edges.createEl('li', { text: label });
			}
			modal.contentEl.createEl('p', { text: impact.ambiguous ? 'Resolve the duplicate beat identities before removing these cards.'
				: 'Remove previous plot points deletes these cards, their text and all their connections.' });
		}
		const row = modal.contentEl.createDiv('modal-button-container');
		new ButtonComponent(row).setButtonText(revision ? 'Adopt revision and keep cards' : 'Keep previous plot points').setCta().onClick(() => { modal.close(); run(); });
		new ButtonComponent(row).setButtonText('Cancel').onClick(() => modal.close());
		if (impact.cards.length && !impact.ambiguous) new ButtonComponent(row).setButtonText(revision ? 'Adopt and delete removed beats' : 'Remove previous plot points').setWarning().onClick(() => { modal.close(); run(true); });
		modal.open();
	}

	async switchStoryStructure(structure: StoryStructureId, origin?: { x: number; y: number }, remove = false,
		preview?: { adapter: PlanningCanvasAdapter; signature: string; before?: string; previousAdoption?: string }, incoming?: CustomStructure, update = false): Promise<{ removed: number; added: number }> {
		const scope = this.getScope(), store = this.storyStructureStore;
		if (!scope || !store) throw new Error('Choose an active Planning project first.');
		if (this.switchingStructure) throw new Error('A story structure change is already in progress.');
		const { adapter, snapshot } = this.plotPointAdapter(origin);
		const previous = store.get(scope.projectId), resolve = this.projectStoryCatalogue(scope.projectId);
		const own = () => store.custom?.adoptions(scope.projectId).find(s => s.id === structure);
		const checkDefinition = () => {
			if (!isCustomId(structure)) return;
			const expected = update ? store.custom?.library().find(s => s.id === structure) : own() ?? store.custom?.library().find(s => s.id === structure);
			if (!expected || !incoming || incoming.id !== structure || JSON.stringify(expected) !== JSON.stringify(incoming)
				|| update && (previous !== structure || !own()) || preview && JSON.stringify(own()) !== preview.previousAdoption)
				throw new Error('The custom definition changed. Reopen the structure library.');
		};
		checkDefinition();
		const revision = update && incoming ? customCatalogue(incoming) : undefined;
		const impactFor = (current: PlanningCanvasSnapshot) => structureSwitchImpact(current, previous, structure, scope.manuscriptRoot, resolve, revision);
		const impact = impactFor(snapshot);
		const checkIncoming = (current: PlanningCanvasSnapshot) => {
			if (incoming && preview && JSON.stringify(revisionCardChanges(current, customCatalogue(incoming))) !== preview.before)
				throw new Error('The affected custom cards changed. Review the structure again.');
		};
		checkIncoming(snapshot);
		if (preview && (preview.adapter !== adapter || preview.signature !== impact.signature) || remove && impact.ambiguous)
			throw new Error('The affected plot points changed. Review the switch again.');
		const validate = () => {
			const current = adapter.snapshot();
			if (!this.sameScope(scope) || this.getScope()?.canvasPath !== scope.canvasPath || !current
				|| adapter.isDisposed || adapter.registeredCanvasChanged || adapter.isDragging || adapter.isReadOnly || ![...this.adapters.values()].includes(adapter)
				|| current.projectId !== scope.projectId || current.canvasPath !== scope.canvasPath)
				throw new Error('The live Planning Canvas changed. Reopen the structure picker.');
			return current;
		};
		const checkImpact = (current: PlanningCanvasSnapshot) => {
			if (impactFor(current).signature !== impact.signature)
				throw new Error('The affected cards or connections changed. Review them again.');
			if (remove) for (const other of this.adapters.values()) if (other !== adapter) {
				const mirror = other.snapshot();
				if (other.registeredCanvasChanged || !mirror || impactFor(mirror).signature !== impact.signature)
					throw new Error('Open Canvas views disagree about the previous plot points. Review them before removing cards.');
			}
		};
		this.switchingStructure = true;
		try {
			if (previous !== structure || update) await store.set(scope.projectId, structure, () => {
				if (store.get(scope.projectId) !== previous) throw new Error('The selected story structure changed.');
				checkDefinition();
				const current = validate(); checkImpact(current); checkIncoming(current);
			}, incoming);
			try {
				const current = validate();
				if (store.get(scope.projectId) !== structure) throw new Error('The project selection changed.');
				checkImpact(current); checkIncoming(current);
				const added = this.insertMissingPlotPoints(adapter, current, structure, origin);
				const targets = remove ? impact.cards.map(({ node }) => ({ nodeId: node.id, expected: readSagaCanvasMetadata(node.data)! })) : [];
				if (targets.length) {
					checkImpact(validate());
					if (!adapter.removeMarkedTextNodes(targets, true)) throw new Error('Canvas could not remove the previous plot points. Inspect the outgoing cards and their connections.');
					this.emit();
				}
				return { removed: targets.length, added };
			} catch (error) {
				throw new Error(`${storyStructureDefinition(structure, this.projectStoryCatalogue(scope.projectId)).name} was selected. ${error instanceof Error ? error.message : String(error)} Use Add missing to finish creating cards, or select the previous framework again.`);
			}
		} finally {
			this.switchingStructure = false;
			// The Canvas button is Story Structure Library until a structure is chosen, then Add plot points.
			for (const view of this.adapters.values()) view.syncStructureButton();
		}
	}

	private mirrorChapterChanges(source: PlanningCanvasSnapshot, origin: PlanningCanvasAdapter, contentNodeIds: readonly string[] = []): void {
		for (const other of this.adapters.values()) if (other !== origin)
			other.mirrorManagedObjects(source, { nodeIds: [], edgeIds: [], contentNodeIds });
	}

	async connectChapter(chapterId: string, folderPath: string | null): Promise<void> {
		const scope = this.getScope(), adapter = this.activeAdapter() ?? this.adapters.values().next().value;
		const node = adapter?.snapshot()?.nodes.find(item => item.id === chapterId);
		const marker = node && readSagaCanvasMetadata(node.data);
		if (!scope || !adapter || marker?.kind !== 'chapter-group') throw new Error('Select a Saga Chapter group.');
		if (folderPath) {
			const folder = this.app.vault.getAbstractFileByPath(folderPath);
			if (!(folder instanceof TFolder) || !validChapterFolderPath(scope.manuscriptRoot, folderPath))
				throw new Error('Choose a manuscript folder outside Saga Trash and Snapshots.');
			const other = adapter.snapshot()?.nodes.find(item => item.id !== chapterId
				&& chapterFolder(item, scope.manuscriptRoot) === folderPath);
			if (other) throw new Error('That manuscript folder is already connected to another Chapter group.');
		}
		const chapterLabel = folderPath ? chapterFolderTitle(folderPath) : undefined;
		if (!adapter.writeSagaMetadata(chapterId, { ...marker, folderPath: folderPath ?? '' }, undefined, chapterLabel))
			throw new Error('Could not save the Chapter folder connection.');
		const latest = adapter.snapshot();
		if (latest) this.mirrorChapterChanges(latest, adapter, chapterLabel === undefined ? [] : [chapterId]);
		this.emit();
	}

	/**
	 * Connects a group the author drew to an Act folder (a folder directly above Chapter folders), or disconnects it with
	 * null. The group becomes an Act group and takes the folder's Binder title; nothing moves. A Chapter group never becomes
	 * an Act.
	 */
	async connectAct(groupId: string, folderPath: string | null): Promise<void> {
		const scope = this.getScope(), adapter = this.activeAdapter() ?? this.adapters.values().next().value;
		const node = adapter?.snapshot()?.nodes.find(item => item.id === groupId);
		const marker = node && readSagaCanvasMetadata(node.data);
		if (!scope || !adapter || node?.type !== 'group' || marker && marker.kind !== 'act-group')
			throw new Error('Select a group that is not a Chapter.');
		if (folderPath) {
			const folder = this.app.vault.getAbstractFileByPath(folderPath);
			if (!(folder instanceof TFolder) || !validChapterFolderPath(scope.manuscriptRoot, folderPath) || !hasChapterSubfolder(folder, scope.manuscriptRoot))
				throw new Error('Choose a manuscript folder that holds Chapter folders.');
			if (adapter.snapshot()?.nodes.some(item => item.id !== groupId && actFolder(item, scope.manuscriptRoot) === folderPath))
				throw new Error('That folder is already connected to another Act group.');
		} else if (!marker) return;
		const label = folderPath ? chapterFolderTitle(folderPath) : undefined;
		const next = { kind: 'act-group', actId: marker?.actId ?? crypto.randomUUID(), folderPath: folderPath ?? '' } as const;
		if (!adapter.writeSagaMetadata(groupId, next, undefined, label)) throw new Error('Could not save the Act folder connection.');
		const latest = adapter.snapshot();
		if (latest) this.mirrorChapterChanges(latest, adapter, label === undefined ? [] : [groupId]);
		this.emit();
	}

	async createChapterFolder(chapterId: string, parentPath: string, title: string): Promise<string> {
		const scope = this.getScope();
		if (!scope || (parentPath !== scope.manuscriptRoot && !validChapterFolderPath(scope.manuscriptRoot, parentPath)))
			throw new Error('Choose a manuscript parent folder outside Saga Trash and Snapshots.');
		const folder = await createOrderedChapterFolder(this.app, parentPath, title);
		try { await this.connectChapter(chapterId, folder.path); }
		catch (error) { throw new Error(`Created ${folder.path}, but could not connect it: ${error instanceof Error ? error.message : String(error)}`); }
		return folder.path;
	}

	private async migrateChapterFolders(oldPath: string, path: string): Promise<void> {
		const scope = this.getScope(); if (!scope) return;
		const live = this.liveCanvas();
		const canvas = live ? null : new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId);
		const snapshot = live?.snapshot ?? await canvas!.snapshot();
		const stillCurrent = () => {
			const current = this.getScope();
			return current?.projectId === scope.projectId && current.canvasPath === scope.canvasPath && !this.disposed;
		};
		if (!stillCurrent() || snapshot.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath) return;
		const updates = snapshot.nodes.flatMap(node => {
			const marker = readSagaCanvasMetadata(node.data);
			if (node.type !== 'group' || marker?.kind !== 'chapter-group' && marker?.kind !== 'act-group' || !marker.folderPath
				|| !configuredPathContains(oldPath, marker.folderPath)) return [];
			const folderPath = path + marker.folderPath.slice(oldPath.length);
			const chapterLabel = marker.folderPath === oldPath && validChapterFolderPath(scope.manuscriptRoot, folderPath)
				? chapterFolderTitle(folderPath) : undefined;
			return [{ id: node.id, marker: { ...marker, folderPath }, chapterLabel }];
		});
		if (!updates.length) return;
		if (live) {
			const { adapter } = live;
			for (const update of updates) {
				if (!adapter.writeSagaMetadata(update.id, update.marker, undefined, update.chapterLabel))
					throw new Error('Could not migrate a Chapter folder connection.');
			}
			const latest = adapter.snapshot();
			if (latest) this.mirrorChapterChanges(latest, adapter, updates.filter(update => update.chapterLabel !== undefined).map(update => update.id));
			// Save now: native Canvas rewrites renamed paths from disk and reloads the view, which would revert
			// an unsaved migration (the settled re-run in PlanningSceneSync repairs a revert that still happens).
			try { await adapter.flushBeforeFileMove(); } catch { /* The native debounced save still follows. */ }
		} else if (canvas) {
			for (const update of updates) if (!await canvas.writeMarker(update.id, update.marker, update.chapterLabel))
				throw new Error('Could not migrate a closed Canvas Chapter connection.');
			if (!stillCurrent()) return;
			if (this.liveAdapter()) return this.migrateChapterFolders(oldPath, path);
			await canvas.commit();
		}
		this.emit();
	}
	private confirmManagedDeletion(nodeId: string, path: string): void {
		if (this.pendingDeletion.has(nodeId) || !this.sync) return;
		this.pendingDeletion.add(nodeId);
		const modal = new Modal(this.app);
		modal.titleEl.setText('Confirm scene deletion');
		modal.titleEl.addClass('mod-warning');
		modal.contentEl.createEl('p', { text: `Move ${path.split('/').pop() ?? 'this scene'} to the manuscript Trash?` });
		const row = modal.contentEl.createDiv();
		new ButtonComponent(row).setButtonText('Cancel').onClick(() => modal.close());
		new ButtonComponent(row).setButtonText('Move scene to trash').setWarning().onClick(() => {
			void this.sync?.deleteCard(nodeId, path, () => this.claimTrashFolder()).then(() => modal.close(),
				error => { new Notice(error instanceof Error ? error.message : String(error)); modal.close(); });
		});
		modal.onClose = () => { this.pendingDeletion.delete(nodeId); modal.contentEl.empty(); };
		modal.open();
	}

	/** The active Planning context has no persisted copy outside the native Canvas. */
	context(): PlanningContext | null {
		const snapshot = this.activeAdapter()?.snapshot();
		return snapshot ? {
			projectId: snapshot.projectId,
			canvasPath: snapshot.canvasPath,
			selectedIds: snapshot.selectedIds,
		} : null;
	}

	/** A read-only view of native Canvas objects for later Planning stages. */
	snapshot(): PlanningCanvasSnapshot | null {
		const adapter = this.activeAdapter();
		if (adapter) return adapter.snapshot();
		for (const fallback of this.adapters.values()) {
			const snapshot = fallback.snapshot();
			if (snapshot) return snapshot;
		}
		return null;
	}

	/** Plot reads persisted Canvas data when no registered Canvas view is open. */
	async snapshotForPlot(): Promise<PlanningCanvasSnapshot | null> {
		await this.sync?.whenIdle();
		const live = this.snapshot();
		if (live) return live;
		const scope = this.getScope();
		return scope ? new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId).snapshot() : null;
	}

	/** Same-file Canvas leaves all contain the same serialized objects but distinct runtime objects. */
	liveViewCount(): number { return this.adapters.size; }

	object(nodeOrEdgeId: string): PlanningCanvasObject | null {
		const snapshot = this.snapshot();
		return snapshot?.nodes.find(item => item.id === nodeOrEdgeId)
			?? snapshot?.edges.find(item => item.id === nodeOrEdgeId) ?? null;
	}

	containedNodeIds(outerNodeId: string): readonly string[] {
		return this.activeAdapter()?.containedNodeIds(outerNodeId) ?? [];
	}

	connectedEdgeIds(nodeId: string): readonly string[] {
		return this.activeAdapter()?.connectedEdgeIds(nodeId) ?? [];
	}

	readSagaMetadata(nodeId: string): SagaCanvasMetadata | null {
		const node = this.snapshot()?.nodes.find(candidate => candidate.id === nodeId);
		return node ? readSagaCanvasMetadata(node.data) : null;
	}

	/** `loreProperties` are the per-Lore-type assignment properties to read into `loreAssignments`. */
	async sceneFields(path: string, loreProperties: readonly string[] = []): Promise<ReturnType<typeof readSceneFields>> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile) || !this.documents) throw new Error('The scene is unavailable.');
		return readSceneFields((await this.documents.snapshot(file)).content, loreProperties);
	}

	/**
	 * Bulk metadata editing (Scene overview): one guarded snapshot of the scene's current document → `transform`
	 * of the strictly read assignment list → one property write through the same buffer-safe path as Plot.
	 * A list that is present but malformed is refused. Returns whether the scene changed.
	 */
	async transformSceneAssignments(path: string, field: SceneFieldRef, transform: (entries: readonly string[]) => readonly string[] | null): Promise<boolean> {
		if (typeof field === 'string' && field !== 'characters' && field !== 'locations' && field !== 'lore')
			throw new Error('Only lore assignments are edited here.');
		return this.transformSceneProperty(path, field, content => {
			const next = transform(readSceneList(content, field));
			return next ? [...next] : undefined;
		});
	}

	/** As `transformSceneAssignments`, for the single POV link; `transform` receives the current (strictly read) value. */
	async transformScenePov(path: string, transform: (current: string) => string | null): Promise<boolean> {
		return this.transformSceneProperty(path, 'pov', content => transform(readScenePov(content)) ?? undefined);
	}

	/**
	 * Sets (a positive whole number) or clears (`null`) a scene's word-count goal, `saga-scene-word-goal`, through
	 * the same guarded property path. Returns whether the scene changed.
	 */
	async setSceneWordGoal(path: string, goal: number | null): Promise<boolean> {
		return this.transformSceneProperty(path, 'wordGoal', () => goal);
	}

	/** Sets (1–10) or clears (`null`) a scene's Tension through the same guarded property path. Returns whether the scene changed. */
	async setSceneTension(path: string, tension: number | null): Promise<boolean> {
		const changed = await this.transformSceneProperty(path, 'tension', () => tension);
		if (changed && tension !== null) void this.ensureStoryStructureBase(true);
		return changed;
	}

	/**
	 * As `transformSceneAssignments`, for `saga-scene-plotlines`: `transform` receives the entries, their
	 * membership classification and the canonical link maker Plot uses when adding a Plotline.
	 */
	async transformScenePlotlines(path: string, transform: (entries: readonly string[], membership: readonly SceneMembershipEntry[],
		linkFor: (plotlineId: string) => string) => string[] | null): Promise<boolean> {
		let changed = false;
		await this.editScenePlotlines(path, entries => {
			const next = transform(entries, this.sceneMembership(path, entries), id => {
				const plotline = this.plotlineIndex.byId(id);
				if (!plotline) throw new Error('That Plotline is no longer available.');
				return this.plotlineLinkFor(plotline, path);
			});
			changed = next !== null;
			return next;
		});
		return changed;
	}

	/** `next` returns the new value (`null` removes the property) or `undefined` for no change. */
	private async transformSceneProperty(path: string, field: SceneFieldRef, next: (content: string) => SceneFieldValue | undefined): Promise<boolean> {
		const scope = this.getScope(), file = this.app.vault.getAbstractFileByPath(path);
		if (!scope || !this.sameScope(scope) || !configuredPathContains(scope.manuscriptRoot, path) || !(file instanceof TFile) || !this.documents)
			throw new Error('This scene is outside the active manuscript.');
		const snapshot = await this.documents.snapshot(file);
		const value = next(snapshot.content);
		const edit = value === undefined ? null : buildSceneFieldEdit(snapshot.content, field, value);
		if (!edit) return false;
		await this.documents.applyMetadata(snapshot, edit.content,
			() => this.getScope()?.projectId === scope.projectId && configuredPathContains(scope.manuscriptRoot, file.path));
		this.metadataChanged(file, undefined, field === 'pov' && typeof value === 'string' ? value : undefined);
		return true;
	}

	async updateSceneField(path: string, field: SceneFieldRef, value: SceneFieldValue, expectedValue?: string): Promise<void> {
		const scope = this.getScope(), file = this.app.vault.getAbstractFileByPath(path);
		if (!scope || !configuredPathContains(scope.manuscriptRoot, path) || !(file instanceof TFile) || !this.documents)
			throw new Error('This scene is outside the active manuscript.');
		const snapshot = await this.documents.snapshot(file);
		if (expectedValue !== undefined && typeof field === 'string' && readSceneFields(snapshot.content)[field] !== expectedValue)
			throw new Error(`Scene ${field} changed while editing. Review the current value before replacing it.`);
		const edit = buildSceneFieldEdit(snapshot.content, field, value);
		if (edit) await this.documents.applyMetadata(snapshot, edit.content,
			() => this.getScope()?.projectId === scope.projectId && configuredPathContains(scope.manuscriptRoot, file.path));
		this.metadataChanged(file, field === 'summary' && typeof value === 'string' ? value : undefined,
			field === 'pov' && typeof value === 'string' ? value : undefined);
		if (field === 'tension' && value !== null) void this.ensureStoryStructureBase(true);
	}
	/**
	 * Saves one of a Chapter's own fields (Summary included) on its Canvas group, with the Canvas open or closed. The
	 * Chapter is found by its stable ID, so a folder moved meanwhile keeps the text, and the rest of the marker is taken
	 * from the current Canvas. Refused when the field no longer holds the value it was edited from. A folder without a
	 * group gets one with its first value.
	 */
	updateChapterField(target: ChapterTarget, field: ChapterField, value: string, expected: string): Promise<void> {
		const stored = chapterFieldValue(field, value);
		// Nothing to write is no reason to add a group.
		if ('folder' in target && stored === undefined && expected === '') return Promise.resolve();
		return this.editChapter(target, marker => {
			if ((marker ? readChapterFields(marker)[field] : '') !== expected)
				throw new Error('This Chapter changed on the Planning Canvas while you were editing. Your text is kept; review it and save again.');
		}, async ({ live, closed }, node, marker) => {
			const next: SagaCanvasMetadata = { ...marker, [field]: stored };
			if (live) {
				if (!live.writeSagaMetadata(node.id, next)) throw new Error('Could not save the Chapter on the Planning Canvas.');
				this.mirrorLive(live, { nodeIds: [], edgeIds: [] });
			} else {
				// The file stores no undefined members.
				const written = Object.fromEntries(Object.entries(next).filter(([, item]) => item !== undefined)) as SagaCanvasMetadata;
				if (!await closed!.writeMarker(node.id, written)) throw new Error('Could not save the Chapter.');
			}
		});
	}

	/**
	 * Adds an ordinary Idea card connected from a Chapter group, with the Canvas open or closed, moving nothing. Like any
	 * Idea it is the author's to move, retype or connect on the Canvas. Resolves with the card's ID.
	 */
	async addChapterIdea(target: ChapterTarget, value: string): Promise<string> {
		const text = value.trim();
		if (!text) throw new Error('Enter the idea.');
		let created = '';
		await this.editChapter(target, () => {}, async ({ live, closed }, node, _marker, snapshot) => {
			const marker = planningCardEdit({ id: '', type: 'text', data: {} }, 'Idea', '');
			const placement = placeConnectedCard(snapshot, { size: PROMISE_CARD_SIZE, partner: { nodeId: node.id, outgoing: true } });
			const addition = connectedTextAddition(snapshot, text, placement.box, marker, node, undefined, placement.lines);
			if (live) {
				this.withRoomLive(live, placement.changes, ROOM_REFUSED, () => live.addConnectedText(addition));
				this.mirrorLive(live, { nodeIds: [], edgeIds: [], geometryNodeIds: placement.changes.map(change => change.id) });
			} else {
				if (!await closed!.applyGeometry(placement.changes)) throw new Error(ROOM_REFUSED);
				await closed!.addConnectedText(addition);
			}
			created = addition.nodes[0].id;
		});
		return created;
	}

	/** Replaces an ordinary Idea card's text, refusing if the card or its text changed since it was read. */
	updateIdeaText(ref: { projectId: string; canvasPath: string; nodeId: string }, value: string, expected: string): Promise<void> {
		return this.editRegisteredCanvas(async ({ scope, snapshot, live, closed }) => {
			if (scope.projectId !== ref.projectId || scope.canvasPath !== ref.canvasPath)
				throw new Error('The active project or its Planning Canvas changed; nothing was saved.');
			const node = snapshot.nodes.find(item => item.id === ref.nodeId);
			if (!node || !isOrdinaryIdea(node) || node.data.text !== expected)
				throw new Error('This idea changed on the Planning Canvas while you were editing. Your text is kept; review it and save again.');
			if (!value.trim()) throw new Error('An idea needs text. Delete its card on the Planning Canvas to remove it.');
			if (value === expected) return;
			if (live) {
				if (!live.updateNodeData(node.id, { text: value }) || live.snapshot()?.nodes.find(item => item.id === node.id)?.data.text !== value)
					throw new Error('The Planning Canvas did not keep the idea.');
				this.mirrorLive(live, { nodeIds: [], edgeIds: [], contentNodeIds: [node.id] });
			} else if (!await closed!.writeText(node.id, readSagaCanvasMetadata(node.data), value)) throw new Error('Could not save the idea.');
		});
	}

	/**
	 * Assigns a beat to a whole Chapter: the direct Plot point → Chapter edge, which its scenes inherit. An existing
	 * assignment is left as it is. A folder without a group gets one in the same write, once the beat has been checked.
	 */
	assignBeatToChapter(ref: BeatCardRef, target: ChapterTarget): Promise<void> {
		return this.editChapter(target, (_marker, snapshot, scope) => { this.requireBeatCard(snapshot, ref, scope); }, async ({ live, closed }, chapter, _marker, snapshot) => {
			const beat = snapshot.nodes.find(node => node.id === ref.nodeId)!;
			await this.assignTargets(this.getScope()!.manuscriptRoot, snapshot, live, closed, beat, [chapter.id],
				() => 'Could not assign the plot point on the Planning Canvas.');
		});
	}

	/**
	 * One guarded edit of a Chapter's group. A folder target uses its connected group, or creates it through the ordinary
	 * Chapter placement in the same write, after every folder move has settled: a Chapter that was just moved can look
	 * unconnected, and a second group must never be made for it. `check` runs before anything is created.
	 */
	private async editChapter(target: ChapterTarget, check: (marker: ChapterMarker | null, snapshot: PlanningCanvasSnapshot, scope: PlanningScope) => void,
		edit: (canvas: { live: PlanningCanvasAdapter | null; closed: PlanningCanvasFile | null }, node: PlanningCanvasObject, marker: ChapterMarker, snapshot: PlanningCanvasSnapshot) => Promise<void>): Promise<void> {
		if ('folder' in target) await this.sync?.chaptersSettled();
		return this.editRegisteredCanvas(async ({ scope, snapshot, live, closed }) => {
			if (scope.projectId !== target.projectId || scope.canvasPath !== target.canvasPath)
				throw new Error('The active project or its Planning Canvas changed; nothing was saved.');
			const find = (current: PlanningCanvasSnapshot) => current.nodes.flatMap(node => {
				const marker = node.type === 'group' ? readSagaCanvasMetadata(node.data) : null;
				return marker?.kind === 'chapter-group' && ('folder' in target ? samePath(chapterFolder(node, scope.manuscriptRoot) ?? '', target.folder.path)
					: marker.chapterId === target.chapterId) ? [{ node, marker }] : [];
			});
			let current = snapshot, found = find(current);
			if (found.length > 1) throw new Error('folder' in target ? 'Several Chapter groups are connected to this folder. Keep one connection on the Planning Canvas first.'
				: 'Several Chapter groups share this identity on the Planning Canvas. Resolve the copy first.');
			if (!found.length && !('folder' in target)) throw new Error('This Chapter is no longer on the Planning Canvas.');
			check(found[0]?.marker ?? null, current, scope);
			if (!found.length && 'folder' in target) {
				current = await this.createChapterGroup(scope, current, target.folder, live, closed);
				found = find(current);
				if (found.length !== 1) throw new Error('The Planning Canvas did not keep the new Chapter group.');
			}
			await edit({ live, closed }, found[0]!.node, found[0]!.marker, current);
		});
	}

	/** Adds a lowest-level folder's Chapter group where scene sync would, and returns the resulting Canvas. */
	private async createChapterGroup(scope: PlanningScope, snapshot: PlanningCanvasSnapshot, folder: TFolder,
		live: PlanningCanvasAdapter | null, closed: PlanningCanvasFile | null): Promise<PlanningCanvasSnapshot> {
		if (this.app.vault.getAbstractFileByPath(folder.path) !== folder || !validChapterFolderPath(scope.manuscriptRoot, folder.path) || hasChapterSubfolder(folder, scope.manuscriptRoot))
			throw new Error('This folder is no longer a Chapter of the manuscript.');
		const step = chapterCreationStep(snapshot, scope.manuscriptRoot, folder.path);
		if (step.kind === 'issue') throw new Error(step.message);
		if (!(live ? live.applyGeometry(step.changes) : await closed!.applyGeometry(step.changes)))
			throw new Error('The Planning Canvas changed; try again.');
		const failed = 'Could not add this Chapter to the Planning Canvas.';
		/** Nothing of the addition stays: the moves that made room go back. */
		const undo = async (message: string): Promise<never> => {
			const back = step.changes.map(({ id, before, after }) => ({ id, before: after, after: before }));
			if (!(live ? live.applyGeometry(back) : await closed!.applyGeometry(back)))
				throw new Error(`${message} The space made for it stays; move the cards back on the Planning Canvas.`);
			throw new Error(message);
		};
		// The first Chapter of an Act folder brings its Act group, created first so it stands behind the Chapter.
		const actMarker = step.act && { kind: 'act-group', actId: crypto.randomUUID(), folderPath: step.act.folderPath } as const;
		const actId = step.act && actMarker ? (live ? live.createPlanningNode('group', step.act.title, step.act.box.x, step.act.box.y, actMarker,
			{ width: step.act.box.width, height: step.act.box.height }) : await closed!.createGroup(step.act.title, step.act.box, actMarker)) : null;
		if (step.act && !actId) await undo(failed);
		const marker: ChapterMarker = { kind: 'chapter-group', chapterId: crypto.randomUUID(), folderPath: folder.path };
		const { x, y, width, height } = step.box;
		if (!(live ? live.createPlanningNode('group', step.title, x, y, marker, { width, height }) : await closed!.createGroup(step.title, step.box, marker, PLANNING_COLORS.chapter))) {
			if (actId && actMarker && !(live ? live.removeMarkedGroup(actId, actMarker) : await closed!.remove(actId)))
				throw new Error(`${failed} Its new Act group stays; remove it on the Canvas.`);
			await undo(failed);
		}
		if (live) this.mirrorLive(live, { nodeIds: [], edgeIds: [], geometryNodeIds: step.changes.map(change => change.id) });
		const after = live ? live.snapshot() : await closed!.snapshot();
		if (!after) throw new Error('The Planning Canvas changed; try again.');
		return after;
	}

	async updatePlanningCard(nodeId: string, type: string, category: string, title?: string): Promise<void> {
		const adapter = this.activeAdapter() ?? this.adapters.values().next().value;
		const node = adapter?.snapshot()?.nodes.find(item => item.id === nodeId);
		if (!adapter || !node || node.type !== 'text') throw new Error('Select a native Canvas text card.');
		const old = readSagaCanvasMetadata(node.data);
		const next = planningCardEdit(node, type, category, title) as Extract<SagaCanvasMetadata, { kind: 'planning-card' }>;
		const oldType = old && old.kind === 'planning-card' ? old.type : undefined;
		const typeChanged = oldType !== type;
		if (typeChanged) {
			const color = typeChangeColor(type);
			if (color) {
				if (!adapter.updateNodeData(nodeId, { saga: next, color }))
					throw new Error('Could not save planning-card type and color.');
			} else if (!adapter.writeSagaMetadata(nodeId, next)) throw new Error('Could not save planning-card metadata.');
		} else if (!adapter.writeSagaMetadata(nodeId, next)) throw new Error('Could not save planning-card metadata.');
		if (typeChanged) {
			adapter.recolorSemanticEdgesForNode(nodeId);
			const settled = adapter.snapshot();
			if (settled) for (const other of this.adapters.values()) if (other !== adapter) {
				// The active Canvas owns the save; mirrors copy the Type and its one-time default color.
				const mirrorOptions = { nodeIds: [], edgeIds: [], colorNodeIds: [nodeId] };
				other.mirrorManagedObjects(settled, mirrorOptions);
			}
		}
		this.emit();
	}

	/**
	 * Sets only a planning card's optional Title; its Type, Category and native text stay as stored. A live Canvas
	 * takes the ordinary card edit; a closed one takes the guarded file write, so Plot can edit it without opening it.
	 */
	updatePlanningCardTitle(nodeId: string, cardId: string, title: string): Promise<void> {
		const run = async (): Promise<void> => {
			const scope = this.getScope();
			if (!scope) throw new Error('Select an active Planning project first.');
			const adapter = this.liveAdapter();
			const canvas = adapter ? null : new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId);
			const snapshot = adapter ? adapter.snapshot() : await canvas!.snapshot();
			const node = snapshot?.nodes.find(item => item.id === nodeId);
			const marker = node ? readSagaCanvasMetadata(node.data) : null;
			if (!node || marker?.kind !== 'planning-card' || marker.cardId !== cardId) throw new Error('This planning card changed; reopen it before editing its title.');
			const type = marker.type ?? '', category = marker.category ?? '';
			if (!canvas) { await this.updatePlanningCard(nodeId, type, category, title); return; }
			if (!await canvas.writeMarker(nodeId, planningCardEdit(node, type, category, title))) throw new Error('Could not save the planning card title.');
			if (!this.sameScope(scope) || this.liveAdapter()) throw new Error('The Planning Canvas changed while saving; edit the title again.');
			await canvas.commit();
			this.emit();
		};
		return this.sync ? this.sync.runFileOperation(run) : run();
	}

	/** Add promise's eligibility: a tracked manuscript scene of the active project with a registered Canvas. */
	promiseInvocation(file: TFile): PromiseInvocation | null {
		const scope = this.getScope();
		if (!scope || !this.sync?.scenePaths().includes(file.path)) return null;
		const id: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter?.[SAGA_SCENE_ID_PROPERTY];
		return { file, path: file.path, projectId: scope.projectId, canvasPath: scope.canvasPath, sceneId: typeof id === 'string' && id ? id : null };
	}

	private async readClosedCanvasForMenus(scope: PlanningScope): Promise<void> {
		const revision = this.payoffRevision, file = this.app.vault.getAbstractFileByPath(scope.canvasPath);
		if (!(file instanceof TFile)) return;
		const { mtime, size } = file.stat;
		const snapshot = await new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId).snapshot();
		if (revision === this.payoffRevision && !this.disposed && !this.adapters.size && this.sameScope(scope)
			&& this.getScope()?.canvasPath === scope.canvasPath && file === this.app.vault.getAbstractFileByPath(scope.canvasPath)
			&& file.stat.mtime === mtime && file.stat.size === size) {
			this.closedPayoffs = { file, projectId: scope.projectId, mtime, size, choices: payoffChoices(snapshot, this.graph) };
		}
	}

	payoffMenuChoices(invocation: PromiseInvocation): PayoffChoice[] {
		const live = this.liveCanvas(this.preferredLeaf ? this.adapters.get(this.preferredLeaf) : undefined);
		if (live) return live.snapshot.projectId === invocation.projectId && live.snapshot.canvasPath === invocation.canvasPath
			? payoffChoices(live.snapshot, this.graph) : [];
		const cache = this.closedPayoffs;
		return cache && cache.projectId === invocation.projectId && cache.file.path === invocation.canvasPath
			&& cache.file === this.app.vault.getAbstractFileByPath(invocation.canvasPath)
			&& cache.file.stat.mtime === cache.mtime && cache.file.stat.size === cache.size ? cache.choices : [];
	}

	/**
	 * Add promise: one native Promise card and its Scene → Promise edge, beside the scene's card, moving nothing and
	 * never opening or revealing the Canvas. A live view takes native creation and history; a closed Canvas takes one
	 * guarded write of both objects. Runs in the scene-sync queue and revalidates everything first; either both exist
	 * afterwards or neither does. Resolves with the new card's ID.
	 */
	async addPromise(invocation: PromiseInvocation, input: { text: string; title?: string }): Promise<string> {
		return this.addScenePlanningCard(invocation, input);
	}

	async addPayoff(invocation: PromiseInvocation, input: { text: string; title?: string }, selection: PayoffSelection,
		ownsScene: () => boolean): Promise<string> {
		return this.addScenePlanningCard(invocation, input, { selection, ownsScene });
	}

	private async addScenePlanningCard(invocation: PromiseInvocation, input: { text: string; title?: string },
		payoff?: { selection: PayoffSelection; ownsScene: () => boolean }): Promise<string> {
		const text = input.text.trim();
		const type = payoff ? 'Payoff' : 'Promise';
		if (!text) throw new Error(`Enter the ${type.toLowerCase()}.`);
		let created = '';
		const run = async (): Promise<void> => {
			const scope = this.getScope();
			if (!scope || scope.projectId !== invocation.projectId || scope.canvasPath !== invocation.canvasPath)
				throw new Error(`The active project or its Planning Canvas changed; reopen Add ${type.toLowerCase()}.`);
			const adapter = this.liveAdapter();
			const canvas = adapter ? null : new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId);
			const snapshot = adapter ? adapter.snapshot() : await canvas!.snapshot();
			if (!snapshot || snapshot.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath)
				throw new Error('The Planning Canvas changed; try again.');
			const checkScene = () => {
				if (!this.sameScope(scope) || this.getScope()?.canvasPath !== invocation.canvasPath || payoff && !payoff.ownsScene())
					throw new Error('The invoking scene or its Planning Canvas changed. Reopen the manuscript menu.');
				return this.promiseSceneCard(snapshot, invocation);
			};
			const scene = checkScene();
			const fromId = payoff && currentPayoffEndpoint(payoffChoices(snapshot, this.graph), payoff.selection);
			const from = fromId ? snapshot.nodes.find(node => node.id === fromId)! : scene;
			const marker = planningCardEdit({ id: '', type: 'text', data: {} }, type, '', input.title?.trim() || undefined);
			// Next to the scene, opening a gap outside its Chapter when nothing is free nearby.
			// A Payoff also continues from its endpoint: endpoint → Payoff → scene.
			const placement: ConnectedPlacement = placeConnectedCard(snapshot, { size: PROMISE_CARD_SIZE,
				partner: { nodeId: scene.id, outgoing: !payoff }, ...(payoff ? { others: [{ nodeId: from.id, outgoing: true }] } : {}) });
			const { x, y } = placement.box, [sceneLine, fromLine] = placement.lines;
			const addition = () => connectedTextAddition(snapshot, text, placement.box, marker, from, payoff ? scene : undefined,
				payoff ? [fromLine!, sceneLine!] : [sceneLine!]);
			if (adapter) {
				if (adapter.isDragging) throw new Error('Finish moving cards on the Planning Canvas, then try again.');
				let trainEdgeIds: ReadonlySet<string> | undefined;
				if (payoff) {
					for (const other of this.adapters.values()) {
						if (other === adapter) continue;
						const peer = other.snapshot();
						if (!peer || peer.projectId !== scope.projectId || peer.canvasPath !== scope.canvasPath) continue;
						if (other.isDragging || this.promiseSceneCard(peer, invocation).id !== scene.id)
							throw new Error('The scene differs or is moving in another Planning Canvas view. Try again after the views settle.');
						currentPayoffEndpoint(payoffChoices(peer, new PlanningGraph()), payoff.selection);
					}
					const batch = addition();
					this.withRoomLive(adapter, placement.changes, ROOM_REFUSED, () => adapter.addConnectedText(batch));
					trainEdgeIds = batch.trainEdgeIds;
					created = batch.nodes[0].id;
				} else created = this.withRoomLive(adapter, placement.changes, ROOM_REFUSED, () => {
					const id = adapter.createPlanningNode('text', text, x, y, marker as Extract<SagaCanvasMetadata, { kind: 'planning-card' }>, PROMISE_CARD_SIZE);
					if (!id) throw new Error('The native Canvas could not create the Promise card.');
					if (!adapter.connectEdge(scene.id, id, sceneLine)) {
						if (!adapter.removeMarkedTextNodes([{ nodeId: id, expected: marker }]))
							throw new RoomStays('Could not connect the Promise card or remove it again; delete it on the Planning Canvas.');
						throw new Error('Could not connect the Promise card to the scene; nothing was added.');
					}
					return id;
				});
				const settled = adapter.snapshot();
				if (settled) for (const other of this.adapters.values()) if (other !== adapter)
					other.mirrorManagedObjects(settled, { nodeIds: [], edgeIds: [], trainEdgeIds, geometryNodeIds: placement.changes.map(change => change.id) });
			} else {
				const batch = addition();
				if (!await canvas!.applyGeometry(placement.changes)) throw new Error(ROOM_REFUSED);
				await canvas!.addConnectedText(batch);
				await canvas!.commit(() => {
					checkScene();
					if (this.liveAdapter() || payoff && this.app.workspace.getLeavesOfType('canvas').some(leaf => viewFilePath(leaf) === scope.canvasPath))
						throw new Error('The Planning Canvas opened while saving; nothing was added. Try again.');
				});
				created = batch.nodes[0].id;
			}
			this.emit();
		};
		await (this.sync ? this.sync.runFileOperation(run) : run());
		return created;
	}

	/** The one scene card of the invoking scene, after checking the scene is still that file at that path with that ID. */
	private promiseSceneCard(snapshot: PlanningCanvasSnapshot, invocation: PromiseInvocation): PlanningCanvasObject {
		const { file, path, sceneId } = invocation;
		if (file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file || !this.sync?.scenePaths().includes(path))
			throw new Error('The scene moved or left the manuscript. Reopen the manuscript menu.');
		const id: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter?.[SAGA_SCENE_ID_PROPERTY];
		if (typeof id !== 'string' || !id || sceneId !== null && id !== sceneId) throw new Error("The scene's identity changed. Reopen the manuscript menu.");
		const cards = snapshot.nodes.filter(node => sceneCardPath(node) === path);
		const marker = cards.length === 1 ? readSagaCanvasMetadata(cards[0]!.data) : null;
		if (!cards.length) throw new Error('This scene has no card on the Planning Canvas yet.');
		if (marker?.kind !== 'scene' || marker.sceneId !== id) throw new Error("This scene's Planning Canvas card is ambiguous. Repair it before adding a card.");
		return cards[0]!;
	}

	async updatePlanningCardContent(nodeId: string, cardId: string, value: string, expectedText: string,
		expectedBeat?: { projectId: string; canvasPath: string; structure: StoryStructureId; subtype: string }): Promise<void> {
		const scope = this.getScope();
		const adapter = this.activeAdapter() ?? this.adapters.values().next().value;
		const snapshot = adapter?.snapshot();
		const node = snapshot?.nodes.find(item => item.id === nodeId);
		const identityMatches = !!node && cardContentIdentity(node) === cardId;
		if (!scope || !adapter || snapshot?.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath
			|| !node || node.type !== 'text' || !identityMatches)
			throw new Error('This planning card changed; reopen it before editing content.');
		if (node.data.text !== expectedText) throw new Error('Card content changed while editing; reopen the card.');
		if (expectedBeat) {
			const point = plotPoint(node, this.projectStoryCatalogue(scope.projectId));
			if (scope.projectId !== expectedBeat.projectId || scope.canvasPath !== expectedBeat.canvasPath
				|| point?.structure !== expectedBeat.structure || point.subtype !== expectedBeat.subtype)
				throw new Error('This beat changed. Reopen it before editing the synopsis.');
			value = withBeatSynopsis(expectedText, point.label, value);
		}
		if (!adapter.updateNodeData(nodeId, { text: value })) throw new Error('Could not save the native Canvas card content.');
		const latest = adapter.snapshot()?.nodes.find(item => item.id === nodeId);
		const latestIdentityMatches = !!latest && cardContentIdentity(latest) === cardId;
		if (!latest || latest.data.text !== value || !latestIdentityMatches)
			throw new Error('Canvas did not retain the updated card content.');
		const settled = adapter.snapshot();
		if (settled) for (const other of this.adapters.values()) if (other !== adapter)
			other.mirrorManagedObjects(settled, { nodeIds: [], edgeIds: [], contentNodeIds: [nodeId] });
		this.emit();
	}

	async connectPlanningEdge(fromNode: string, toNode: string): Promise<string> {
		const scope = this.getScope();
		const adapter = this.activeAdapter() ?? this.adapters.values().next().value;
		const snapshot = adapter?.snapshot();
		if (!scope || !adapter || snapshot?.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath
			|| !snapshot.nodes.some(node => node.id === fromNode) || !snapshot.nodes.some(node => node.id === toNode))
			throw new Error('The Planning Canvas or selected objects changed; try again.');
		if (snapshot.edges.some(edge => edge.data.fromNode === fromNode && edge.data.toNode === toNode))
			throw new Error('Those objects are already connected in that direction.');
		const edgeId = this.connectLive(adapter, fromNode, toNode);
		if (!edgeId) throw new Error('Could not create a native Canvas relationship.');
		this.emit();
		return edgeId;
	}

	/**
	 * One native edge on a live view, mirrored to the other live views of the same Canvas. Without planned sides it takes
	 * the two sides that face each other.
	 */
	private connectLive(adapter: PlanningCanvasAdapter, fromNode: string, toNode: string, sides?: ConnectionSides): string | null {
		const snapshot = sides ? null : adapter.snapshot();
		const edgeId = adapter.connectEdge(fromNode, toNode, sides ?? (snapshot ? facingSides(snapshot, fromNode, toNode) : undefined));
		if (!edgeId) return null;
		const settled = adapter.snapshot();
		if (settled) for (const other of this.adapters.values()) if (other !== adapter)
			other.mirrorExplicitEdgeMutation(settled, edgeId, fromNode, toNode, true);
		return edgeId;
	}
	private disconnectLive(adapter: PlanningCanvasAdapter, edgeId: string, expectedFrom: string, expectedTo: string): boolean {
		if (!adapter.removeEdge(edgeId, expectedFrom, expectedTo)) return false;
		const settled = adapter.snapshot();
		if (settled) for (const other of this.adapters.values()) if (other !== adapter)
			other.mirrorExplicitEdgeMutation(settled, edgeId, expectedFrom, expectedTo, false);
		return true;
	}

	disconnectPlanningEdge(edgeId: string, expectedFrom: string, expectedTo: string): void {
		const scope = this.getScope();
		const adapter = this.activeAdapter() ?? this.adapters.values().next().value;
		const snapshot = adapter?.snapshot();
		if (!scope || !adapter || snapshot?.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath
			|| !snapshot.edges.some(edge => edge.id === edgeId && edge.data.fromNode === expectedFrom && edge.data.toNode === expectedTo))
			throw new Error('This relationship changed; reopen the card before removing it.');
		if (!this.disconnectLive(adapter, edgeId, expectedFrom, expectedTo)) throw new Error('Could not remove the native Canvas relationship.');
		this.emit();
	}

	/**
	 * Card details Thread/Role pickers: one live mutation rewriting the card's Saga metadata and only its
	 * Saga header (never user notes or edges). Refused unless the card is unchanged and the chosen Thread has a note in this project.
	 */
	updateThreadEvent(nodeId: string, expected: ThreadEventMarker, next: { threadId: string; role: string; customRole?: string }): void {
		const scope = this.getScope();
		const adapter = this.activeAdapter() ?? this.adapters.values().next().value;
		const snapshot = adapter?.snapshot();
		if (!scope || !adapter || snapshot?.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath)
			throw new Error('Open the Planning Canvas to edit Thread cards.');
		const node = snapshot.nodes.find(item => item.id === nodeId);
		const marker = node?.type === 'text' ? readSagaCanvasMetadata(node.data) : null;
		if (!node || marker?.kind !== 'thread-event' || JSON.stringify(marker) !== JSON.stringify(expected))
			throw new Error('This Thread card changed; reopen it before editing.');
		const thread = this.threadIndex.byId(next.threadId);
		if (!thread) throw new Error('Choose a Thread that has a note in this project.');
		if (!isThreadRole(next.role)) throw new Error('Choose a Thread role.');
		const customRole = next.role === 'custom' ? next.customRole?.trim() : undefined;
		if (next.role === 'custom' && !customRole) throw new Error('Enter a custom role.');
		const saga: ThreadEventMarker = { kind: 'thread-event', threadId: thread.id, role: next.role, ...(customRole ? { customRole } : {}) };
		const before = typeof node.data.text === 'string' ? node.data.text : '';
		const text = rewriteThreadCardText(before, saga, thread.name);
		if (JSON.stringify(saga) === JSON.stringify(marker) && text === before) return;
		if (!adapter.updateThreadNodes([{ nodeId, expected: marker, saga, text }])) throw new Error('Could not save the Thread card.');
		this.queueThreadResolution(adapter.snapshot());
		const settled = adapter.snapshot();
		if (settled) for (const other of this.adapters.values()) if (other !== adapter)
			other.mirrorManagedObjects(settled, { nodeIds: [], edgeIds: [], contentNodeIds: [nodeId] });
		this.emit();
	}

	/**
	 * Create Thread / Add Thread Event dialogs. The scene to attach to is the one given (Scene details) or
	 * the single selected scene card of the Canvas the dialog acts on; it is revalidated on submit.
	 */
	openThreadDialog(kind: 'create' | 'event', options: ThreadDialogOptions = {}, leaf: WorkspaceLeaf | null = null): Promise<void> {
		return this.buildThreadDialog(kind, options, leaf).catch(this.showError);
	}

	/** With the Canvas closed, Scene details read the closed file; submitting opens the Canvas and revalidates. */
	private async buildThreadDialog(kind: 'create' | 'event', options: ThreadDialogOptions, leaf: WorkspaceLeaf | null): Promise<void> {
		const snapshot = (leaf ? this.adapters.get(leaf)?.snapshot() : null) ?? await this.snapshotForPlot();
		const connectFrom = options.connectFrom ?? null;
		// A card dragged out of a Thread card joins that card, not a scene; its Thread is the default choice.
		const source = connectFrom ? snapshot?.nodes.find(item => item.id === connectFrom.nodeId) : undefined;
		const sourceMarker = source ? readSagaCanvasMetadata(source.data) : null;
		const presetThread = options.threadId ?? (sourceMarker?.kind === 'thread-event' && this.threadIndex.byId(sourceMarker.threadId)
			? sourceMarker.threadId : undefined);
		const selected = !connectFrom && snapshot?.selectedIds.length === 1 ? snapshot.selectedIds[0] : undefined;
		const node = snapshot?.nodes.find(item => item.id === (options.sceneNodeId ?? selected));
		const path = node ? sceneCardPath(node) : null;
		if (options.sceneNodeId && !path) throw new Error('This scene has no managed card on the Planning Canvas.');
		const scene = node && path ? { nodeId: node.id, path } : null;
		const sceneName = scene ? (scene.path.split('/').pop() ?? scene.path).replace(/\.md$/iu, '') : null;
		const origin = options.origin;
		const continueFrom = kind === 'create' ? options.continueFrom : undefined;
		const continued = continueFrom ? this.seriesSource(continueFrom, 'thread').segment : null;
		if (kind === 'create') openThreadCreateModal(this.app, sceneName, input => {
			const create = (storylineId?: string) => this.createThreadWithEvent({ name: input.name, color: input.color, role: input.role,
				customRole: input.customRole, scene: input.attach ? scene : null, origin }, leaf, storylineId);
			return continueFrom ? this.continueSeriesStoryline(continueFrom, input.name, create) : create();
		}, continued && { name: continued.record.name, color: continued.record.color, from: `${continued.record.name} · ${continued.projectName}` });
		else {
			if (!this.threads.length) throw new Error('Create a thread first; this project has no Thread notes.');
			// A dragged connection already joins its event; only an attached scene offers the line to the previous event.
			const lineChoice = scene && snapshot && !connectFrom
				? (threadId: string) => this.threadLineChoice(snapshot, threadId, scene, origin) : undefined;
			openThreadEventModal(this.app, this.threads, presetThread ?? null, sceneName, input => this.addThreadEvent(input.threadId,
				{ role: input.role, customRole: input.customRole, scene: input.attach ? scene : null, origin, connectFrom,
					connectPrevious: input.attach && input.connectPrevious }, leaf), lineChoice);
		}
	}

	/**
	 * Create Thread: the note, then its first card (and edge). Everything that can be checked before the note
	 * exists is checked first; if the card still fails, the note is kept and the error says so.
	 */
	async createThreadWithEvent(input: ThreadEventInput & { name: string; color?: string | null }, leaf: WorkspaceLeaf | null = null,
		seriesStorylineId?: string): Promise<TFile> {
		const adapter = await this.threadAdapter(leaf);
		this.prepareThreadEvent(adapter, input);
		if (this.threadIndex.nameTaken(input.name.trim())) throw new Error(`A Thread named ${input.name.trim()} already exists in this project.`);
		const file = await this.createThread({ name: input.name, color: input.color ?? null }, createThreadId(), seriesStorylineId);
		const thread = this.threads.find(record => record.path === file.path);
		try {
			if (!thread) throw new Error('The new Thread is not indexed yet.');
			await this.addThreadEvent(thread.id, input, adapter.leaf);
		} catch (error) {
			throw new Error(`Created ${file.basename}, but could not add its first card: ${error instanceof Error ? error.message : String(error)}`);
		}
		return file;
	}

	/** A new card of an existing Thread; attached scenes get an edge in the canonical direction for its role. */
	async addThreadEvent(threadId: string, input: ThreadEventInput, leaf: WorkspaceLeaf | null = null): Promise<string> {
		const adapter = await this.threadAdapter(leaf);
		const thread = this.threadIndex.byId(threadId);
		if (!thread) throw new Error('Choose a Thread that has a note in this project.');
		const { marker, placement, scene, line } = this.prepareThreadEvent(adapter, input, thread.id);
		// Every write of one addition runs in this task, so native history keeps it as one Undo step.
		// Without its card nothing stays, including the room made for it.
		const id = this.withRoomLive(adapter, placement.changes, 'Could not make room for the Thread card.', () => {
			const created = adapter.createPlanningNode('text', threadCardHeader(marker, thread.name), placement.box.x, placement.box.y, marker);
			if (!created) throw new Error('The native Canvas could not create the Thread card.');
			return created;
		});
		// Planned sides follow the request: the scene first, then the previous and the next event.
		const sides = [...placement.lines];
		let connected = true, replaced: string | null = null, kept = false;
		if (scene) {
			const ends = threadEdgeEnds(marker.role, scene.nodeId, id);
			connected = !!adapter.connectEdge(ends.fromNode, ends.toNode, sides.shift());
		}
		// The dragged connection keeps its direction and sides: source Thread card → new card.
		if (input.connectFrom) connected = !!adapter.connectEdge(input.connectFrom.nodeId, id,
			{ fromSide: input.connectFrom.fromSide, toSide: input.connectFrom.toSide }) && connected;
		if (line) {
			const before = line.previousId ? adapter.connectEdge(line.previousId, id, sides.shift()) : null;
			const after = line.nextId ? adapter.connectEdge(id, line.nextId, sides.shift()) : null;
			const joined = (!line.previousId || !!before) && (!line.nextId || !!after);
			connected = joined && connected;
			// The line the new event takes over goes only once both of its new lines exist.
			if (joined && line.replacedEdgeId && line.previousId && line.nextId) {
				if (adapter.removeEdge(line.replacedEdgeId, line.previousId, line.nextId)) replaced = line.replacedEdgeId;
				else kept = true;
			}
		}
		const settled = adapter.snapshot();
		if (settled) for (const other of this.adapters.values()) if (other !== adapter) other.mirrorManagedObjects(settled,
			{ nodeIds: [], edgeIds: replaced ? [replaced] : [], geometryNodeIds: placement.changes.map(change => change.id) });
		if (!scene) adapter.focusObject(id);
		this.emit();
		if (!connected) throw new Error(`Added the ${thread.name} card, but could not connect it; connect it on the Canvas.`);
		if (kept) throw new Error(`Added the ${thread.name} card, but could not remove the line it replaces; remove it on the Canvas.`);
		return id;
	}

	/** The Canvas-menu leaf when it is still live, else the view Storylines acts on (opened when none is). */
	private async threadAdapter(leaf: WorkspaceLeaf | null): Promise<PlanningCanvasAdapter> {
		const origin = leaf && this.contextOriginValid(this.getScope(), leaf) ? leaf : null;
		if (leaf && !origin) throw new Error('The Planning Canvas changed; choose the Thread action again.');
		const target = origin ?? await this.liveLeaf('Open the Planning Canvas to add Thread cards.');
		const adapter = this.adapters.get(target);
		if (!adapter || adapter.isDisposed) throw new Error('Open the Planning Canvas to add Thread cards.');
		this.preferredLeaf = target;
		return adapter;
	}

	/** Validates role, scene and placement against the live Canvas; nothing is written here. */
	private prepareThreadEvent(adapter: PlanningCanvasAdapter, input: ThreadEventInput, threadId = createThreadId()):
		{ marker: ThreadEventMarker; placement: ConnectedPlacement; scene: { nodeId: string; path: string } | null; line: ThreadLine | null } {
		const scope = this.getScope(), snapshot = adapter.snapshot();
		if (!scope || !snapshot || snapshot.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath)
			throw new Error('Open the Planning Canvas to add Thread cards.');
		if (!isThreadRole(input.role)) throw new Error('Choose a Thread role.');
		const customRole = input.role === 'custom' ? input.customRole?.trim() : undefined;
		if (input.role === 'custom' && !customRole) throw new Error('Enter a custom role.');
		const marker: ThreadEventMarker = { kind: 'thread-event', threadId, role: input.role, ...(customRole ? { customRole } : {}) };
		const node = input.scene ? snapshot.nodes.find(item => item.id === input.scene!.nodeId) : undefined;
		if (input.scene && (!node || sceneCardPath(node) !== input.scene.path))
			throw new Error('The selected scene changed; choose the Thread action again.');
		const source = input.connectFrom ? snapshot.nodes.find(item => item.id === input.connectFrom!.nodeId) : undefined;
		if (input.connectFrom && (source?.type !== 'text' || readSagaCanvasMetadata(source.data)?.kind !== 'thread-event'))
			throw new Error('The Thread card you connected from changed; drag the connection again.');
		if (node && !planningBox(node)) throw new Error('The scene card has invalid geometry; repair it before adding Thread cards.');
		// A selected group is the target only for a card with neither a clicked position nor a scene, as before.
		const selectedGroup = input.origin || node ? undefined : snapshot.nodes.find(item => item.type === 'group' && snapshot.selectedIds.includes(item.id));
		// Planned again here: the Canvas may have changed while the dialog was open.
		const found = input.connectPrevious && input.scene ? threadLine(snapshot, this.manuscriptOrder(), threadId, input.scene.path) : null;
		const line = found && (found.previousId || found.nextId) ? found : null;
		const placement = this.planThreadEvent(snapshot, threadId, input.scene ? { nodeId: input.scene.nodeId, outgoing: threadEdgeEnds(marker.role, input.scene.nodeId, '').fromNode === input.scene.nodeId } : null,
			line, input.origin, selectedGroup?.id);
		return { marker, placement, scene: input.scene ?? null, line };
	}

	/** Scene paths in Binder order, which is the order of the manuscript. */
	private manuscriptOrder(): string[] {
		return orderBinderPaths(this.sync?.scenePaths() ?? []);
	}

	/** Where a Thread event goes, with the sides of its scene line and then of its lines to the previous and next event. */
	private planThreadEvent(snapshot: PlanningCanvasSnapshot, threadId: string, scene: { nodeId: string; outgoing: boolean } | null,
		line: ThreadLine | null, click?: { x: number; y: number }, groupId?: string): ConnectedPlacement {
		const events = [...line?.previousId ? [{ nodeId: line.previousId, outgoing: true }] : [], ...line?.nextId ? [{ nodeId: line.nextId, outgoing: false }] : []];
		return placeThreadEvent(snapshot, { size: THREAD_CARD_SIZE, threadId, events, replacedEdgeId: line?.replacedEdgeId ?? null,
			...(scene ? { scene } : {}), ...(click ? { click } : {}), ...(groupId ? { groupId } : {}) });
	}

	/**
	 * The event Add thread event offers to connect to, for a new event of `threadId` at `scene`: the one before it in the
	 * manuscript, else the first one after it. Null when there is none or the Canvas cannot be planned on (submitting
	 * then reports why). Off by default when its line would run across more than two cards. The scene line's direction,
	 * which follows the role, is not known yet and barely moves the card, so the plan assumes card → scene.
	 */
	private threadLineChoice(snapshot: PlanningCanvasSnapshot, threadId: string, scene: { nodeId: string; path: string },
		origin?: { x: number; y: number }): ThreadLineChoice | null {
		try {
			const order = this.manuscriptOrder(), line = threadLine(snapshot, order, threadId, scene.path), other = line.previousId ?? line.nextId;
			if (!other) return null;
			const placement = this.planThreadEvent(snapshot, threadId, { nodeId: scene.nodeId, outgoing: false }, line, origin);
			return { next: !line.previousId, event: this.threadEventName(snapshot, other, order), on: !placement.lines.slice(1).some(item => item.crossed > 2) };
		} catch { return null; }
	}

	/** `<Role> in <scene>` for a Thread event card, naming the first of its scenes in the manuscript. */
	private threadEventName(snapshot: PlanningCanvasSnapshot, nodeId: string, order: readonly string[]): string {
		const card = snapshot.nodes.find(node => node.id === nodeId), marker = card ? readSagaCanvasMetadata(card.data) : null;
		const role = marker?.kind !== 'thread-event' ? 'Event' : marker.role === 'custom' && marker.customRole ? marker.customRole
			: THREAD_ROLES.find(item => item.role === marker.role)?.label ?? marker.role;
		const place = new Map(order.map((path, index) => [path, index]));
		const scenes = snapshot.edges.flatMap(edge => edge.data.fromNode === nodeId ? [edge.data.toNode] : edge.data.toNode === nodeId ? [edge.data.fromNode] : [])
			.flatMap(id => { const card = snapshot.nodes.find(node => node.id === id), path = card ? sceneCardPath(card) : null; return path && place.has(path) ? [path] : []; })
			.sort((a, b) => place.get(a)! - place.get(b)!);
		return scenes[0] ? `${role} in ${(scenes[0].split('/').pop() ?? scenes[0]).replace(/\.md$/iu, '')}` : role;
	}

	async showPlanningObject(nodeId: string): Promise<boolean> {
		const leaf = await this.revealRegisteredCanvas();
		return (leaf && this.adapters.get(leaf)?.focusObject(nodeId)) ?? false;
	}

	/** The preferred (else first) live registered Canvas view, opened in a new tab when none is open, and revealed. */
	private async revealRegisteredCanvas(): Promise<WorkspaceLeaf | null> {
		const scope = this.getScope(); if (!scope) return null;
		let leaf = (this.preferredLeaf && this.adapters.has(this.preferredLeaf) ? this.preferredLeaf : undefined)
			?? [...this.adapters.keys()][0];
		if (!leaf) {
			const file = this.app.vault.getAbstractFileByPath(scope.canvasPath);
			if (!(file instanceof TFile)) return null;
			leaf = this.app.workspace.getLeaf('tab');
			await leaf.openFile(file, { active: true }); this.refresh();
		}
		await this.app.workspace.revealLeaf(leaf);
		this.preferredLeaf = leaf;
		return leaf;
	}

	async showSceneInPlanning(path: string): Promise<boolean> {
		const snapshot = this.snapshot() ?? (this.getScope() ? await new PlanningCanvasFile(this.app,
			this.getScope()!.canvasPath, this.getScope()!.projectId).snapshot() : null);
		const node = snapshot?.nodes.find(item => item.type === 'file' && item.filePath === path
			&& readSagaCanvasMetadata(item.data)?.kind === 'scene');
		return node ? this.showPlanningObject(node.id) : false;
	}

	async openScene(path: string): Promise<void> {
		const scope = this.getScope(), file = this.app.vault.getAbstractFileByPath(path);
		if (!scope || !configuredPathContains(scope.manuscriptRoot, path) || !(file instanceof TFile))
			throw new Error('The scene is outside the active manuscript.');
		const manuscript = this.app.workspace.getLeavesOfType('manuscript-stack-view')[0];
		if (manuscript && get(currentlySelectedNodes).includes(path)) {
			activeNotePathStore.set(path); await this.app.workspace.revealLeaf(manuscript); return;
		}
		let leaf = this.app.workspace.getLeavesOfType('markdown').find(candidate =>
			(candidate.view as unknown as { file?: TFile }).file === file);
		if (!leaf) { leaf = this.app.workspace.getLeaf('tab'); await leaf.openFile(file, { active: true }); }
		await this.app.workspace.revealLeaf(leaf);
	}

	// ---------------------------------------------------------------------------------------------------------
	// Beat Sheet: every edit goes through the live registered Canvas when one is open, else the closed file.

	setBeatSheetOpener(open: (nodeId?: string) => void): void { this.beatSheetOpener = open; }
	openBeatSheet(nodeId?: string): void { this.beatSheetOpener?.(nodeId); }

	/** Explicit navigation only: opens the registered Canvas in a new tab when none is open. */
	async openPlanningCanvas(): Promise<boolean> { return !!await this.revealRegisteredCanvas(); }

	/**
	 * One guarded edit of the registered Canvas in the scene-sync queue: the live view (native save, history and
	 * mirrors) when one can read it, else one compare-and-swap write of the closed file that is refused if a view
	 * opened meanwhile.
	 */
	private editRegisteredCanvas(edit: (target: { scope: PlanningScope; snapshot: PlanningCanvasSnapshot;
		live: PlanningCanvasAdapter | null; closed: PlanningCanvasFile | null }) => Promise<void>): Promise<void> {
		const run = async (): Promise<void> => {
			const scope = this.getScope();
			if (!scope) throw new Error('Choose an active Planning project first.');
			const live = this.liveAdapter() ?? null;
			const closed = live ? null : new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId);
			const snapshot = live ? live.snapshot() : await closed!.snapshot();
			if (!snapshot || !this.sameScope(scope) || this.getScope()?.canvasPath !== scope.canvasPath || snapshot.projectId !== scope.projectId || snapshot.canvasPath !== scope.canvasPath)
				throw new Error('The Planning Canvas changed; try again.');
			if (live?.isReadOnly) throw new Error('The Planning Canvas is read-only.');
			if (live?.isDragging) throw new Error('Finish moving cards on the Planning Canvas, then try again.');
			await edit({ scope, snapshot, live, closed });
			if (closed) await closed.commit(() => {
				if (!this.sameScope(scope) || this.getScope()?.canvasPath !== scope.canvasPath || this.liveAdapter()
					|| this.app.workspace.getLeavesOfType('canvas').some(leaf => viewFilePath(leaf) === scope.canvasPath))
					throw new Error('The Planning Canvas opened while saving; nothing was changed. Try again.');
			});
			this.emit();
		};
		return this.sync ? this.sync.runFileOperation(run) : run();
	}

	/** The card must still be the one canonical card of exactly this beat, with this card identity. */
	private requireBeatCard(snapshot: PlanningCanvasSnapshot, ref: BeatCardRef, scope: PlanningScope) {
		if (ref.projectId !== undefined && (ref.projectId !== scope.projectId || ref.canvasPath !== scope.canvasPath || this.activeStoryStructure() !== ref.structure))
			throw new Error('The selected project, Canvas or story structure changed.');
		const resolve = this.projectStoryCatalogue(scope.projectId);
		const claimants = snapshot.nodes.filter(item => {
			const state = item.type === 'text' ? beatCardState(item.data, ref.structure, resolve) : null;
			const point = state?.status === 'unresolved' ? unresolvedBeatClaim(item, resolve) : state?.beat;
			return point && !point.storedOnly && point.structure === ref.structure && point.subtype === ref.subtype;
		});
		const node = claimants.length === 1 && claimants[0]!.id === ref.nodeId ? claimants[0]! : null;
		const marker = node && readSagaCanvasMetadata(node.data);
		const beat = node && plotPoint(node, resolve);
		if (!node || !beat || marker?.kind !== 'planning-card' || marker.cardId !== ref.cardId)
			throw new Error('This beat card changed on the Planning Canvas. Review it in the Beat Sheet and try again.');
		return { node, marker, beat };
	}

	/** Replaces only the synopsis below the beat's name line, refusing if the card's text changed since it was read. */
	updateBeatSynopsis(ref: BeatCardRef, synopsis: string, expectedText: string): Promise<void> {
		return this.editRegisteredCanvas(async ({ scope, snapshot, live, closed }) => {
			const { node, marker, beat } = this.requireBeatCard(snapshot, ref, scope);
			if (node.data.text !== expectedText) throw new Error('This beat changed on the Planning Canvas while you were editing. Your text is kept; review it and save again.');
			const text = withBeatSynopsis(expectedText, beat.label, synopsis);
			if (text === expectedText) return;
			if (live) {
				if (!live.updateNodeData(node.id, { text }) || live.snapshot()?.nodes.find(item => item.id === node.id)?.data.text !== text)
					throw new Error('The Planning Canvas did not keep the synopsis.');
				this.mirrorLive(live, { nodeIds: [], edgeIds: [], contentNodeIds: [node.id] });
			} else if (!await closed!.writeText(node.id, marker, text)) throw new Error('Could not save the synopsis.');
		});
	}

	/** Development, omission, personal target and primary scene on the card; refused if they changed since read. */
	updateBeatPlanning(ref: BeatCardRef, expected: BeatPlanning, patch: BeatPlanningPatch): Promise<void> {
		return this.editRegisteredCanvas(async ({ scope, snapshot, live, closed }) => {
			const { node, marker, beat } = this.requireBeatCard(snapshot, ref, scope);
			// Directly assigned, or held by a Chapter the beat is assigned to (Chapter inheritance).
			const holds = (targetId: unknown, item: PlanningCanvasObject, path: string): boolean => {
				if (targetId === item.id) return true;
				const group = snapshot.nodes.find(other => other.id === targetId);
				const folder = group && chapterFolder(group, scope.manuscriptRoot);
				return !!folder && configuredPathContains(folder, path);
			};
			if (patch.primaryScene && (beat.kind !== 'Moment' || !snapshot.nodes.some(item => {
				const scene = readSagaCanvasMetadata(item.data), path = sceneCardPath(item);
				return scene?.kind === 'scene' && scene.sceneId === patch.primaryScene && !!path
					&& snapshot.edges.some(edge => edge.data.fromNode === node.id && holds(edge.data.toNode, item, path));
			}))) throw new Error('The primary scene must still be directly assigned to this Moment or held by a Chapter assigned to it.');
			if (JSON.stringify(beatCardPlanning(marker)) !== JSON.stringify(expected))
				throw new Error('This beat changed on the Planning Canvas. Review it and try again.');
			const flag = (value: boolean | undefined, current: boolean | undefined) => value === undefined ? current : value || undefined;
			const target = patch.target === undefined ? expected.target : patch.target;
			const primary = patch.primaryScene === undefined ? expected.primaryScene : patch.primaryScene;
			const next: SagaCanvasMetadata = { ...marker,
				plotPointDeveloped: flag(patch.developed, marker.plotPointDeveloped === true || undefined),
				plotPointOmitted: flag(patch.omitted, marker.plotPointOmitted === true || undefined),
				plotPointTargetStart: target?.start, plotPointTargetEnd: target?.end, plotPointPrimaryScene: primary ?? undefined };
			if (live) {
				if (!live.writeSagaMetadata(node.id, next)) throw new Error('Could not save the beat on the Planning Canvas.');
				this.mirrorLive(live, { nodeIds: [], edgeIds: [] });
			} else {
				// The file stores no undefined members.
				const stored = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)) as SagaCanvasMetadata;
				if (!await closed!.writeMarker(node.id, stored)) throw new Error('Could not save the beat.');
			}
		});
	}

	/** Direct Plot point → Scene/Chapter edges; an existing assignment is left as it is (idempotent). */
	assignBeat(ref: BeatCardRef, targetNodeIds: readonly string[]): Promise<number> {
		let added = 0;
		return this.editRegisteredCanvas(async ({ scope, snapshot, live, closed }) => {
			const { node } = this.requireBeatCard(snapshot, ref, scope);
			const targets = new Map(assignableTargets(snapshot, scope.manuscriptRoot).map(target => [target.nodeId, target] as const));
			if (targetNodeIds.some(id => !targets.has(id)))
				throw new Error('A selected scene or chapter changed on the Planning Canvas. Choose it again.');
			added = await this.assignTargets(scope.manuscriptRoot, snapshot, live, closed, node, targetNodeIds,
				(id, before) => `Could not assign ${targets.get(id)!.name}${before ? ` (${before} assigned before it)` : ''}.`);
		}).then(() => added);
	}

	/**
	 * A plot point's new assignments in one write: the connections and, while the card is still where Saga put it, its move
	 * next to the first new target in manuscript order (CL-06, a trial), so one Undo restores both. The card's stored
	 * connection sides follow it (CL-10). Removing an assignment or drawing a connection on the Canvas never moves it.
	 */
	private async assignTargets(root: string, snapshot: PlanningCanvasSnapshot, live: PlanningCanvasAdapter | null, closed: PlanningCanvasFile | null,
		beat: PlanningCanvasObject, ids: readonly string[], failed: (id: string, before: number) => string): Promise<number> {
		const fresh = [...new Set(ids)].filter(id => !snapshot.edges.some(edge => edge.data.fromNode === beat.id && edge.data.toNode === id));
		const move = this.assignmentMove(root, snapshot, beat, fresh);
		if (move && !(live ? live.applyGeometry(move.changes) : await closed!.applyGeometry(move.changes))) throw new Error('The Planning Canvas changed; try again.');
		const back = move ? move.changes.map(({ id: moved, before, after }) => ({ id: moved, before: after, after: before })) : [];
		// A card the author had placed takes the automatic place because it had no assignment left: it is Saga's again.
		const marker = move?.claim ? readSagaCanvasMetadata(beat.data) : null;
		if (move?.claim && marker?.kind === 'planning-card') {
			const placed = { ...marker, plotPointPlacedX: move.box.x, plotPointPlacedY: move.box.y };
			if (!(live ? live.writeSagaMetadata(beat.id, placed) : await closed!.writeMarker(beat.id, placed))) {
				if (live && back.length && !live.applyGeometry(back))
					throw new Error('The Planning Canvas changed, and the plot point card stays where it moved; move it back on the Planning Canvas.');
				throw new Error('The Planning Canvas changed; try again.');
			}
		}
		const base = move?.after ?? snapshot;
		let added = 0;
		for (const id of move ? [move.targetId, ...fresh.filter(other => other !== move.targetId)] : fresh) {
			const target = snapshot.nodes.find(item => item.id === id)!;
			const sides = move?.targetId === id ? move.sides : facingSides(base, beat.id, id);
			const created = live ? this.connectLive(live, beat.id, id, sides) : await closed!.addEdge(beat.id, id, semanticEdgeColor(beat, target), sides);
			if (!created) {
				// Without its connection the move goes back too: a card never moves on its own. A closed file is not written at all.
				if (move && !added && live) {
					const restored = (!back.length || live.applyGeometry(back)) && (marker?.kind !== 'planning-card'
						|| live.writeSagaMetadata(beat.id, { ...marker, plotPointPlacedX: marker.plotPointPlacedX, plotPointPlacedY: marker.plotPointPlacedY }));
					if (!restored) throw new Error(`${failed(id, added)} The plot point card stays where it moved; move it back on the Planning Canvas.`);
				}
				throw new Error(failed(id, added));
			}
			added++;
		}
		if (move?.refresh.length) { if (live) live.applyEdgeSides(move.refresh); else await closed!.applyEdgeSides(move.refresh); }
		if (move && live) this.mirrorLive(live, { nodeIds: [], edgeIds: [], geometryNodeIds: move.changes.map(change => change.id) });
		return added;
	}
	/**
	 * Where a plot point goes for the first of its new targets in manuscript order, with the sides of that connection: when
	 * Saga placed it, or when it has no assignment left, wherever the author put it (owner decision after the stage 5 check).
	 * `claim` marks a card the author placed, which becomes Saga's. Null when it stays: the author placed it and it is still
	 * assigned, nothing new is assigned, or the Canvas cannot be planned on (the assignment is still made).
	 */
	private assignmentMove(root: string, snapshot: PlanningCanvasSnapshot, beat: PlanningCanvasObject, fresh: readonly string[]):
		{ targetId: string; box: PlanningBox; changes: PlanningGeometryChange[]; sides: ConnectionSides; refresh: EdgeSidesChange[];
			after: PlanningCanvasSnapshot; claim: boolean } | null {
		const assignable = new Set(assignableTargets(snapshot, root).map(target => target.nodeId));
		const claim = !placedBySaga(beat);
		if (!fresh.length || claim && snapshot.edges.some(edge => edge.data.fromNode === beat.id && assignable.has(String(edge.data.toNode)))) return null;
		const place = new Map(canvasBook(snapshot, root).map((path, at) => [path, at]));
		const at = (id: string) => {
			const item = snapshot.nodes.find(node => node.id === id), path = item && (sceneCardPath(item) ?? chapterFolder(item, root));
			return path ? place.get(path) ?? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER;
		};
		const targetId = [...fresh].sort((a, b) => at(a) - at(b) || (a < b ? -1 : a > b ? 1 : 0))[0]!;
		try {
			const plan = placeAssignedPlotPoint(snapshot, beat.id, targetId), line = plan.lines[0]!;
			const moved = new Map(plan.changes.map(change => [change.id, change.after]));
			const after = { ...snapshot, nodes: snapshot.nodes.map(node => moved.has(node.id) ? { ...node, data: { ...node.data, ...moved.get(node.id) } } : node) };
			const refresh = refreshedEdgeSides(after, new Set(snapshot.edges.filter(edge => edge.data.fromNode === beat.id || edge.data.toNode === beat.id).map(edge => edge.id)));
			return { targetId, box: plan.box, changes: [...plan.changes], sides: { fromSide: line.fromSide, toSide: line.toSide }, refresh, after, claim };
		} catch { return null; }
	}

	/** Removes every direct edge from the beat to one target; neither endpoint and no other edge is touched. */
	unassignBeat(ref: BeatCardRef, targetNodeId: string, edgeIds: readonly string[]): Promise<void> {
		return this.editRegisteredCanvas(async ({ scope, snapshot, live, closed }) => {
			const { node } = this.requireBeatCard(snapshot, ref, scope);
			const current = snapshot.edges.filter(edge => edge.data.fromNode === node.id && edge.data.toNode === targetNodeId).map(edge => edge.id);
			if (!current.length || current.length !== edgeIds.length || current.some(id => !edgeIds.includes(id)))
				throw new Error('This assignment changed on the Planning Canvas. Review it and try again.');
			for (const id of current) {
				const removed = live ? this.disconnectLive(live, id, node.id, targetNodeId) : await closed!.removeEdge(id, node.id, targetNodeId);
				if (!removed) throw new Error('Could not remove the assignment from the Planning Canvas.');
			}
		});
	}

	/** Missing beat cards need the live Canvas: it is opened explicitly, then only the missing cards are added. */
	async createBeatCards(only?: string): Promise<number> {
		const structure = this.activeStoryStructure();
		if (!structure) throw new Error('Choose a story structure first.');
		if (!this.liveAdapter() && !await this.revealRegisteredCanvas()) throw new Error('The primary Planning Canvas is unavailable.');
		const count = await this.addPlotPoints(undefined, structure, only);
		this.plotPointsAddedNotice(storyStructureDefinition(structure, this.projectStoryCatalogue()).name, count);
		return count;
	}

	/** Reveals the beat on the Canvas and adds an empty Idea card beside it, connected from the beat. */
	async addBeatIdea(ref: BeatCardRef): Promise<string> {
		const leaf = await this.revealRegisteredCanvas();
		const adapter = leaf ? this.adapters.get(leaf) : undefined, snapshot = adapter?.snapshot(), scope = this.getScope();
		if (!adapter || !snapshot || !scope || adapter.registeredCanvasChanged) throw new Error('Open the primary Planning Canvas first.');
		if (adapter.isReadOnly || adapter.isDragging) throw new Error('The Planning Canvas is busy or read-only. Try again when it is editable.');
		const { node } = this.requireBeatCard(snapshot, ref, scope);
		const { box: { x, y }, changes, lines: [line] } = placeConnectedCard(snapshot, { size: PROMISE_CARD_SIZE, partner: { nodeId: node.id, outgoing: true } });
		const marker = planningCardEdit({ id: '', type: 'text', data: {} }, 'Idea', '') as Extract<SagaCanvasMetadata, { kind: 'planning-card' }>;
		const moved = changes.map(change => change.id);
		const id = this.withRoomLive(adapter, changes, ROOM_REFUSED, () => {
			const added = adapter.createPlanningNode('text', '', x, y, marker, PROMISE_CARD_SIZE);
			if (!added) throw new Error('The native Canvas could not create the Idea card.');
			// The card first, so other views can take its connection; the moves follow only once the addition holds.
			this.mirrorLive(adapter, { nodeIds: [], edgeIds: [] });
			if (!this.connectLive(adapter, node.id, added, line)) {
				const removed = adapter.removeMarkedTextNodes([{ nodeId: added, expected: marker }]);
				this.mirrorLive(adapter, { nodeIds: removed ? [added] : [], edgeIds: [] });
				if (!removed) throw new RoomStays('Could not connect the new Idea to the beat or remove it again; delete it on the Planning Canvas.');
				throw new Error('Could not connect the new Idea to the beat; nothing was added.');
			}
			return added;
		});
		if (moved.length) this.mirrorLive(adapter, { nodeIds: [], edgeIds: [], geometryNodeIds: moved });
		adapter.focusObject(id);
		this.emit();
		return id;
	}

	/**
	 * Add scene with a destination: an existing chapter, or a new ordered chapter folder created first. The new
	 * managed scene card is then assigned to the beat. A scene created but not attached stays, with the reason.
	 */
	createBeatScene(ref: BeatCardRef, label: string, initialFolder: string): void {
		const scope = this.getScope();
		if (!scope || !this.sync) { this.showError(new Error('Choose an active Planning project first.')); return; }
		const title = (path: string) => path === scope.manuscriptRoot ? 'Manuscript root'
			: path.slice(scope.manuscriptRoot.length + 1).split('/').map(stripBinderOrderPrefix).join('/');
		const destinations: SceneDestination[] = this.manuscriptFolders(scope).map(path => ({ path, title: title(path) }));
		openAddSceneDestination(this.app, { intro: `The new scene is assigned to ${label}.`, destinations, initial: initialFolder,
			create: async choice => {
				if (!this.sameScope(scope)) throw new Error('The active project changed; nothing was created.');
				if (!choice.title.trim()) throw new Error('Enter a scene title.');
				let folder = choice.folder;
				if (choice.newChapter) {
					if (!choice.newChapter.name) throw new Error('Enter a chapter title.');
					// Read at submit: the dialog may offer a chapter created by an earlier partial attempt.
					if (!this.manuscriptFolders(scope).includes(choice.newChapter.parent)) throw new Error('Choose the folder that will contain the new chapter.');
					folder = (await createOrderedChapterFolder(this.app, choice.newChapter.parent, choice.newChapter.name)).path;
				}
				let file: TFile;
				try { file = await this.addScene(choice.title, folder); }
				catch (error) {
					if (!choice.newChapter) throw error;
					// The dialog switches to the created chapter, so a retry adds only the scene.
					throw new SceneCreatedChapterError(`Created the chapter ${choice.newChapter.name}, but not the scene: ${error instanceof Error ? error.message : String(error)}`,
						{ path: folder, title: title(folder) });
				}
				const snapshot = await this.snapshotForPlot();
				const card = snapshot?.nodes.find(node => sceneCardPath(node) === file.path);
				try {
					if (!card) throw new Error('its Planning card is not ready yet.');
					await this.assignBeat(ref, [card.id]);
				} catch (error) {
					// The scene exists; the dialog closes and the reason is reported once.
					this.showError(new Error(`Created ${file.basename}, but could not attach it to ${label}: ${error instanceof Error ? error.message : String(error)} Use Assign existing to attach it.`));
				}
			} });
	}

	/** The manuscript root and its folders (not Saga's Trash or Snapshots), in Binder order. */
	private manuscriptFolders(scope: PlanningScope): string[] {
		const root = this.app.vault.getAbstractFileByPath(scope.manuscriptRoot);
		const folders: string[] = [];
		const visit = (folder: TFolder) => {
			if (folder.path !== scope.manuscriptRoot && !validChapterFolderPath(scope.manuscriptRoot, folder.path)) return;
			folders.push(folder.path);
			for (const child of folder.children) if (child instanceof TFolder) visit(child);
		};
		if (root instanceof TFolder) visit(root);
		return orderBinderPaths(folders);
	}

	private mirrorLive(adapter: PlanningCanvasAdapter, options: Parameters<PlanningCanvasAdapter['mirrorManagedObjects']>[1]): void {
		const settled = adapter.snapshot();
		if (settled) for (const other of this.adapters.values()) if (other !== adapter) other.mirrorManagedObjects(settled, options);
	}

	/** Mutations target only the active registered Canvas view and native save/history. */
	writeSagaMetadata(nodeId: string, metadata: SagaCanvasMetadata): boolean {
		return this.activeAdapter()?.writeSagaMetadata(nodeId, metadata) ?? false;
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.closedPayoffs = null; this.payoffRevision++;
		this.sync?.configure(null);
		for (const event of this.events) this.app.workspace.offref(event);
		this.events = [];
		this.clearAdapters();
		this.listeners.clear(); this.markerOwners.clear();
		this.plotlineGeneration++; this.plotlineIndex.reset(null, ''); this.threadIndex.reset(null, ''); this.plotlineScope = null; this.plotlineFolder = null;
		if (this.renameRepairTimer !== null) window.clearTimeout(this.renameRepairTimer);
		this.renameRepairTimer = null; this.pendingRenames = []; this.membershipCache = null; this.sceneMetrics.clear(); this.seriesMetricPaths.clear();
		this.threadParticipation.reset(); this.threadRetry.clear(); this.pendingThreadRenames = [];
		this.seriesNotes.reset(); this.seriesCache = null;
	}

	private clearAdapters(): void {
		this.preferredLeaf = null;
		this.focusByLeaf.clear();
		this.storylinePresentationKey = [];
		for (const adapter of this.adapters.values()) adapter.dispose();
		this.adapters.clear();
	}

	private activeAdapter(): PlanningCanvasAdapter | undefined {
		const leaf = this.app.workspace.activeLeaf;
		return (leaf ? this.adapters.get(leaf) : undefined)
			?? (this.preferredLeaf ? this.adapters.get(this.preferredLeaf) : undefined);
	}
}
