import { planMoveSettings } from './planning/knowledge/knowledge-configuration';
import { maintainKnowledgeReferences, verifiedRenamedClaims, type KnowledgeRename } from './planning/knowledge/knowledge-renames';
import { reviewKnowledgeRecovery } from './planning/knowledge/knowledge-repair';
import { KnowledgeStorage } from './planning/knowledge/knowledge-storage';
import { withKnowledgeLearnerTypes } from './planning/knowledge/knowledge-learners';
import type { KnowledgeOwner } from './planning/knowledge/knowledge-model';
import { KnowledgeView, openKnowledge, VIEW_TYPE_KNOWLEDGE, type KnowledgeFocus } from './views/knowledge-view';
import type { EventKnowledgeEntry } from './planning/knowledge/knowledge-authoring';
import { preflightKnowledgeMove } from './planning/knowledge/knowledge-move';
import { planKnowledgeTransitions } from './planning/knowledge/knowledge-owner';
import { RelationshipStorage } from './lore/relationships/relationship-storage';
import { maintainRelationshipReferences, planRelationshipTransitions, preflightRelationshipMove, verifiedRenamedRelationshipClaims } from './lore/relationships/relationship-owner';
import { reviewRelationshipRecovery } from './lore/relationships/relationship-dialogs';
import { RelationshipsView, VIEW_TYPE_RELATIONSHIPS, openRelationships } from './views/relationships-view';
import type { WorkspacePoint } from './lore/relationships/relationship-point';
import { folderGoals, itemPathsUnder, MANUSCRIPT_GOALS_CHANGED, manuscriptGoal, migrateItemPaths } from './core/manuscript-goals';
import { cutPredicate, isCut as isCutPath, isCutChapter, MANUSCRIPT_EXCLUSION_CHANGED, normalizeManuscriptExclusions, setManuscriptCut as withManuscriptCut, subscribeManuscriptExclusion } from './manuscript/manuscript-exclusion';
import { activeChapterFolders, eventSceneChapter, migrateCutChapterEvents, normalizeCutChapterEvents, planCutChapterEvents } from './manuscript/manuscript-cut';
import { EventChapters, inManuscriptFolder, normalizePendingEventChapters } from './manuscript/event-chapters';
import { setManuscriptStructureTracker } from './manuscript/manuscript-structure';
import { deleteProjectStructure, readLibrary, validateCustomStructure } from './planning/structure/custom-story-structures';
import { openPrimaryLocationMap } from './maps/locations/maps-location-actions';
import { requestAtlasConnection } from './maps/atlas/maps-atlas-consent';
import { reopenAtlasLocalStore } from './maps/atlas/maps-atlas-local';
import { cancelAtlasDownloads } from './maps/atlas/maps-atlas-local-ui';
import { preflightMapsTransitions } from './maps/storage/maps-file-operations';
import { NameGeneratorController } from './name-generator/name-generator-controller';
import { ScrivenerImportSession } from './scrivener/scrivener-session';
import { ManuscriptRestructuringSession } from './manuscript/restructuring/session';
import { ManuscriptRestructuring, type SplitCapture } from './manuscript/restructuring/service';
import { registerLoreHistoryUI, type LoreHistoryUI } from './lore/history/ui/lore-history-ui';
import { NameGeneratorModal } from './name-generator/name-generator-modal';
import { MapsLoreService } from './maps/locations/maps-lore';
import { MapsView, VIEW_TYPE_MAPS } from './views/maps-view';
import { releaseAtlasRenderer } from './maps/atlas/maps-atlas-stage';
import { removeOwnerAtlas } from './maps/locations/maps-location-actions';
import { MapsStorage } from './maps/storage/maps-storage';
import { MapsFollower } from './maps/storage/maps-follow';
import { MapsChecks } from './maps/storage/maps-checks';
import { MapsChecksDatabase } from './maps/storage/maps-checks-database';
import { MAPS_CHECK_CODE } from './maps/workers/maps-read-worker-source';
import { MapsJourneySummary } from './maps/timeline/maps-journey-summary';
import { configuredMapsOwners, mapsConfigurationPaths, resolveMapsOwner, type MapsOwnerScope } from './maps/storage/maps-owner';
import { LoreHistoryStorage } from './lore/history/storage/lore-history-storage';
import { configuredHistoryOwners, planHistoryTransitions, resolveHistoryOwner } from './lore/history/storage/lore-history-owner';
import { maintainHistoryReferenceBatch } from './lore/history/lore-history-references';
import { GeographyService } from './maps/locations/geography';
import { RetiredGeographyView, VIEW_TYPE_GEOGRAPHY } from './views/geography-view';
import { LoreDetailsView, VIEW_TYPE_LORE_DETAILS } from './views/lore-details-view';
import { LoreImagePathMigrations } from './lore/images/lore-images';
import { effectiveLoreCatalog } from './core/projects';
import { renameCatalogType } from './lore/types/lore-type-identity';
import { FileSystemAdapter, Plugin, MarkdownView, TAbstractFile, TFile, TFolder, Menu, Notice, requireApiVersion, type Editor, type WorkspaceLeaf } from 'obsidian';
import { BinderView, VIEW_TYPE_MANUSCRIPT_BINDER } from './views/binderview';
import { ManuscriptView, VIEW_TYPE_MANUSCRIPT_STACK } from './views/manuscriptview';
import type { StackReview } from './snapshots/review/stack-review';
import { openSnapshots, SnapshotsView, VIEW_TYPE_SNAPSHOTS } from './views/snapshots-view';
import { setCurrentBatch } from './manuscript/replace/replace-batch';
import type { SceneRange, StackRevealResult } from './manuscript/manuscript-navigation';
import type { Text } from '@codemirror/state';
import { clearActiveProjectWorkingSet, manuscriptManager, migrateActiveWorkingPaths, sessionDrafts, targetFolderPath } from './core/store';
import { NarrativeLensController } from './binder/narrative-lens-controller';
import {
	SagaSettings,
	DEFAULT_SETTINGS,
	DEFAULT_DICTIONARY_URL_TEMPLATE,
	LEGACY_DICTIONARY_URL_TEMPLATE,
	LORE_SETTINGS_VERSION,
	SagaSettingTab,
	type StoredComment,
} from './core/settings';
import { writingAnalysisExtension } from './manuscript/editor/engine';
import { historyMarkerEditorExtension } from './lore/history/ui/lore-history-marker-editor';
import { linkExclusionMarkerExtension } from './manuscript/editor/link-exclusion-markers';
import { SceneDocuments } from './manuscript/scene-documents';
import { localDateKey, resolveWritingOwner } from './writing-history/writing-history';
import { WritingHistoryStore } from './writing-history/writing-history-storage';
import { WritingHistoryTracker } from './writing-history/writing-history-tracker';
import { exportWritingHistoryCsv, importWritingHistoryCsv, registerWritingHistoryCommands } from './writing-history/writing-history-commands';
import { normalizeWritingGoals, WritingGoalSettings, type WritingScopeKey } from './writing-history/writing-history-statistics';
import { openWritingHistoryView, VIEW_TYPE_WRITING_HISTORY, WritingHistoryView } from './views/writing-history-view';
import { openSceneOverview, SceneOverviewView, VIEW_TYPE_SCENE_OVERVIEW } from './views/scene-overview-view';
import { ChapterOverviewView, openChapterOverview, VIEW_TYPE_CHAPTER_OVERVIEW } from './views/chapter-overview-view';
import { BeatSheetView, openBeatSheet, VIEW_TYPE_BEAT_SHEET } from './views/beat-sheet-view';
import { importProjectCover, projectCoverFile, type ProjectCoverSource } from './core/project-cover';
import { LoreLinker } from './lore/linking/lore-linker';
import { LinkWordingGuard } from './lore/linking/lore-link-rename';
import { InternalLinksController, showInternalLinkError, type InternalLinksMode, type LinkOccurrenceLocator, type LinkPointerCapture } from './lore/linking/internal-links';
import { registerLoreLinkProgress } from './lore/linking/lore-link-progress';
import { LoreApplicabilityPreparation } from './lore/lore-preparation';
import { EffectiveLoreIndex } from './lore/lore-index';
import { LoreFileExplorerAdapter } from './lore/lore-file-explorer';
import { LoreManualAssignment } from './lore/details/lore-assignment';
import { LoreScopeControl } from './lore/details/lore-scope-control';
import { normalizeExportFolder, renamedExportFolder } from './manuscript/html-export';
import { ManuscriptCompile } from './manuscript/compile/compile-controller';
import { normalizeCompileSettings, type BookDetails } from './manuscript/compile/compile-options';
import { LoreCreateModal } from './lore/creation/lore-create-modal';
import { eligibleLoreSelection } from './lore/creation/lore-create';
import { nativeWritingSelectionTarget, type WritingSelectionTarget } from './manuscript/editor/writing-selection';
import { LoreAliasModal } from './lore/linking/lore-alias-modal';
import { PlanningService } from './planning/planning-service';
import { PlotView, VIEW_TYPE_PLOT } from './views/plotview';
import { openAddPayoffModal, openAddPromiseModal } from './planning/promises/planning-promise-modal';
import { binderCoreTitle, stripBinderOrderPrefix } from './binder/binder-items';
import { registerPlotlineTimelineView } from './views/plotline-timeline-view';
import { registerStoryStructureView } from './views/story-structure-view';
import { registerProjectStatisticsView } from './views/project-statistics-view';
import { registerSeriesStatisticsView } from './views/series-statistics-view';
import { registerLoreExplorerView } from './views/lore-explorer-view';
import { acquireHistoryChronology } from './lore/history/lore-history-chronology';
import { historyChronologyPath } from './lore/history/ui/lore-history-controller';
import { readObsidianPropertyTypes } from './lore/types/lore-property-types';
import { registerTimelineView } from './views/timeline-view';
import { KnowledgeTimelineLinks, registerKnowledgeTimelineView, showKnowledgeOnTimeline, switchTimelineBaseView } from './views/knowledge-timeline-view';
import { timelineManuscript, type TimelineCutContext, type TimelineMode, type TimelineScope } from './timeline/timeline-view-model';
import { TimelineEventView, VIEW_TYPE_TIMELINE_EVENT } from './views/timeline-event-view';
import { openTimelineFilter } from './views/timeline-filter-dialog';
import { applyPlanningConfigurationTransition, saveConfigurationSnapshot } from './planning/planning-file-operations';
import { calendarAuthoringBlock, retainRemovedCalendarOwner, withProjectCalendarConfiguration, withProjectUsesSeriesCalendar, withSeriesCalendarConfiguration,
	withSeriesCalendarConversions, withProjectCalendarConversions, type StoredCalendarConversions } from './timeline/calendar/calendar-settings';
import { calendarRemovalBlockers, countCalendarRevisionUsage, planCalendarRemoval } from './timeline/calendar/calendar-draft';
import { TimelineCalendarChoices, timelineCalendarsRelevant, type ChronologyCalendarRequest, type TimelineCalendarOwner } from './timeline/calendar/calendar-chronology';
import type { CalendarRef } from './timeline/calendar/calendar-model';
import { ensurePrimaryPlanningCanvases } from './planning/planning-initialization';
import { addLoreContextMenuItems, LoreAliasAssignment } from './lore/linking/lore-alias';
import { TimelineEventModal } from './timeline/events/timeline-event-modal';
import { eligibleTimelineEventSelection, manuscriptScenePaths, setChapterNumberingExclusion, timelineEntryInvocation, timelineWritingSurfaceAvailable } from './timeline/events/timeline-event';
import { SETTINGS_RECORD } from './manuscript/restructuring/planner';
import { confirmAction } from './shared/confirm-action';
import { migrateTemplateAssignments, normalizeTemplateAssignments, removeDeletedTemplatePaths } from './lore/creation/lore-template-assignments';
import { Snapshots } from './snapshots/snapshots';
import { SnapshotStore, vaultSnapshotStoreHost } from './snapshots/snapshot-store';
import { HarperCompatibility } from './manuscript/editor/harper-compatibility';
import { ManuscriptAutoOrder } from './binder/manuscript-auto-order';
import { ManuscriptFrontmatterControl } from './manuscript/editor/manuscript-frontmatter-control';
import { AnalysisContext } from './analysis/analysis-context';
import { EditorialStyleService } from './analysis/editorial-style';
import { filterPlotLoreCandidates } from './planning/plot-panel-model';
import { RevisionService, type RevisionStored } from './scene-overview/revision-service';
import { CommentContext, migrateCommentProjects } from './manuscript/editor/comments';
import { EditorialView } from './views/editorial-view';
import { HIGHLIGHT_MODES, applyHighlightMode, type HighlightMode } from './views/analysis-toolbar';
import { WritingRails } from './views/writing-rails';
import {
	NoteEchoFinderView,
	CommentsView,
	DictionaryView,
	ThesaurusView,
	InternalLinksView,
} from './views/panels';
import {
	adverbAtPosition,
	createLookupHomeRequest,
	createLookupRequest,
	isIgnoredAdverb,
	persistAdverbException,
	type LookupKind,
} from './manuscript/editor/writing-surface-actions';
import { migrateCollapsedFolderPaths, onlyCollapsedFolderPaths } from './binder/binder-drag';
import { normalizeHemingwayAnchor } from './manuscript/editor/hemingway-mode';
import type { LoreTypeProperty } from './lore/types/lore-type-properties';
import { seriesStorylineContinuity, seriesStorylineDetail, seriesStorylineLabel, storylineChainOf, type SeriesStorylineEntry,
	type StorylineKind } from './planning/storylines/planning-series-storylines';
import { withLoreAssociatedProperties, type LoreAssociatedProperty } from './lore/types/lore-associated-properties';
import {
	addTimelineCategory,
	editTimelineCategory,
	normalizeTimelineCategories,
	removeTimelineCategory,
	timelineCategoryUsage,
	timelineEventsFrontmatter,
	type TimelineCategory,
	type TimelineCategoryInput,
} from './timeline/timeline-categories';
import { migrateProjectTimelineBase, PROJECT_TIMELINE_BASE_FILE, TIMELINE_EVENTS_FOLDER } from './timeline/timeline-base';
import { registerBaseCommands } from './core/base-commands';
import { trashVaultEntry } from './shared/vault-trash';
import { WindowDocuments } from './shared/window-documents';
import {
	activeManuscriptRoot,
	isProjectCoverExtension,
	activeEffectiveTimelineScope,
	resolveEffectiveTimelineScope,
	activeEffectiveLoreScope,
	activeProject,
	addProjectRecord,
	associateProjectFolder,
	addSeriesRecord,
	configuredPathContains,
	configuredPathKey,
	configuredPathsOverlap,
	createStableProjectId,
	createStableSeriesId,
	createSeriesFromStandaloneProject,
	editProjectRecord,
	editSeriesRecord,
	effectivePlanningRootOf,
	effectiveLoreTypes,
	effectiveLoreTypeProperties,
	effectiveTimelineCategories,
	timelineCategoryOwner,
	joinProjectToSeries,
	legacyProjectFolderPrefix,
	leaveSeriesForStandalone,
	migrateConfiguredManuscriptRoots,
	migrateConfiguredPlanningPaths,
	migrateProjectSettings,
	movedCoverImagePath,
	moveProjectInSeries,
	normalizeLoreTypes,
	normalizeConfiguredRoot,
	operationalFolderReservedNames,
	OPERATIONAL_FOLDER_FIELD,
	operationalParentPath,
	orderedSeriesProjects,
	projectOperationalPath,
	planningFolderReservedNames,
	planPlanningConfigurationTransition,
	projectFolderBaseName,
	refreshConfigurationAttention,
	resolveEffectivePlanningScope,
	resolveEffectiveLoreScope,
	resolveEffectiveProjectFolder,
	resolveProjectFolder,
	resolveProjectOperationalFolder,
	removeProjectRecord,
	removeSeriesRecord,
	selectActiveProject,
	selectBinderSeriesProject,
	transitionActiveProjectWorkingSet,
	uniqueProjectFolderName,
	validateProjectRoots,
	PROJECT_CONFIGURATION_CHANGED_EVENT,
	type OperationalFolderKind,
	type ProjectFolderResolution,
	type ProjectRootKind,
	type EffectiveLoreScope,
	type EffectiveProjectFolder,
	type EffectiveTimelineScope,
	type SagaProject,
	type SagaSeries,
	type SeriesFolderKind,
	type SnapshotScope,
	type VaultPathKind,
	type VaultRename,
} from './core/projects';

const MANUSCRIPT_WIDTH_MIN = 600;
const MANUSCRIPT_WIDTH_MAX = 1400;
const MANUSCRIPT_WIDTH_STEP = 25;
const DEFAULT_MANUSCRIPT_WIDTH = 1050;

export const VIEW_TYPE_PROSE_ANALYSIS = 'writing-analysis-prose-panel';
export const VIEW_TYPE_ECHO_FINDER = 'writing-analysis-echo-panel';
export const VIEW_TYPE_COMMENTS = 'writing-comments-panel';
export const VIEW_TYPE_DICTIONARY = 'writing-dictionary-panel';
export const VIEW_TYPE_THESAURUS = 'writing-thesaurus-panel';
export const VIEW_TYPE_INTERNAL_LINKS = 'saga-internal-links-panel';

type ParticipatingPanel = 'proseAnalysis' | 'echoFinder' | 'comments' | 'internalLinks' | 'plot' | 'timelineEvent' | 'loreDetails' | LookupKind;

const PARTICIPATING_PANELS: Record<ParticipatingPanel, string> = {
	proseAnalysis: VIEW_TYPE_PROSE_ANALYSIS,
	echoFinder: VIEW_TYPE_ECHO_FINDER,
	comments: VIEW_TYPE_COMMENTS,
	dictionary: VIEW_TYPE_DICTIONARY,
	thesaurus: VIEW_TYPE_THESAURUS,
	internalLinks: VIEW_TYPE_INTERNAL_LINKS,
	plot: VIEW_TYPE_PLOT,
	timelineEvent: VIEW_TYPE_TIMELINE_EVENT,
	loreDetails: VIEW_TYPE_LORE_DETAILS,
};

export default class SagaPlugin extends Plugin {
	settings!: SagaSettings;
	private settingsWriteTail = Promise.resolve();

	/** Hold the shared data.json writer across a guarded read, write and verification. */
	withSettingsWrite<T>(action: (write: (data: unknown) => Promise<void>) => Promise<T>): Promise<T> {
		const run = this.settingsWriteTail.then(() => action(data => super.saveData(data)));
		this.settingsWriteTail = run.then(() => {}, () => {});
		return run;
	}
	override saveData(data: unknown): Promise<void> {
		const live = data === this.settings;
		const snapshot = data && typeof data === 'object' && !Array.isArray(data) ? data as Partial<SagaSettings> : null;
		const inheritedClaims = snapshot?.knowledgeClaims === this.settings?.knowledgeClaims;
		const inheritedRelationshipClaims = snapshot?.relationshipClaims === this.settings?.relationshipClaims;
		const moving = !live && snapshot && (this.settings?.knowledgePending?.some(p => p.ownerTransition) || this.settings?.relationshipPending?.some(p => p.ownerTransition));
		// A copied ordinary save may already be queued when the move publishes its
		// settings. Rebase only the fields this caller inherited from the live owner.
		const ownerAtRequest = moving ? {
			projects: this.settings.projects, series: this.settings.series, activeProjectId: this.settings.activeProjectId, comments: this.settings.comments
		} : null;
		return this.withSettingsWrite(write => {
			if (live) return write(this.settings);
			if (!snapshot || !this.settings || !ownerAtRequest && snapshot.knowledgePending === this.settings.knowledgePending
				&& (!inheritedClaims || snapshot.knowledgeClaims === this.settings.knowledgeClaims)
				&& snapshot.relationshipPending === this.settings.relationshipPending
				&& (!inheritedRelationshipClaims || snapshot.relationshipClaims === this.settings.relationshipClaims)) return write(data);
			const next = { ...snapshot };
			if (this.settings.knowledgePending) next.knowledgePending = this.settings.knowledgePending; else delete next.knowledgePending;
			if (inheritedClaims) {
				if (this.settings.knowledgeClaims) next.knowledgeClaims = this.settings.knowledgeClaims; else delete next.knowledgeClaims;
			}
			if (this.settings.relationshipPending) next.relationshipPending = this.settings.relationshipPending; else delete next.relationshipPending;
			if (inheritedRelationshipClaims) {
				if (this.settings.relationshipClaims) next.relationshipClaims = this.settings.relationshipClaims; else delete next.relationshipClaims;
			}
			if (ownerAtRequest) {
				if (next.projects === ownerAtRequest.projects) next.projects = this.settings.projects;
				if (next.series === ownerAtRequest.series) next.series = this.settings.series;
				if (next.activeProjectId === ownerAtRequest.activeProjectId) next.activeProjectId = this.settings.activeProjectId;
				if (next.comments === ownerAtRequest.comments) next.comments = this.settings.comments;
			}
			return write(next);
		});
	}

	nameGenerator!: NameGeneratorController;
	analysis!: AnalysisContext;
	/** The active project's effective editorial style sheet (Editorial → Style sheet and Consistency). */
	editorialStyle!: EditorialStyleService;
	revision!: RevisionService;
	comments!: CommentContext;
	documents!: SceneDocuments;
	/** Export (advanced) dialogs and the shared export reader (`manuscript/compile/`). */
	compile!: ManuscriptCompile;
	writingHistory!: WritingHistoryTracker;
	readonly scrivenerImport = new ScrivenerImportSession();
	readonly restructuringSession = new ManuscriptRestructuringSession();
	restructuring!: ManuscriptRestructuring;
	writingGoals!: WritingGoalSettings;
	lorePreparation!: LoreApplicabilityPreparation;
	geography!: GeographyService;
	maps!: MapsStorage;
	mapsFollow?: MapsFollower;
	/** Journey distances for statistics, over the Maps Timeline's own derivation; read-only. */
	mapsJourneys!: MapsJourneySummary;
	loreHistory!: LoreHistoryStorage;
	knowledge!: KnowledgeStorage;
	/** The Lore relationship collection of the active owner (`src/lore/relationships/`). */
	relationships!: RelationshipStorage;
	historyUI!: LoreHistoryUI;
	private historyConfigurationMoving = false;
	private historyConfigurationRenames = new Set<string>();
	private historyConfigurationStale = false;
	private pendingHistoryRenames: { oldPath: string; newPath: string }[] = [];
	mapsLore!: MapsLoreService;
	loreIndex!: EffectiveLoreIndex;
	loreLinker!: LoreLinker;
	/** Keeps manuscript link wording (and full paths) through Obsidian's native rename updates. */
	linkWording!: LinkWordingGuard;
	loreAliases!: LoreAliasAssignment;
	internalLinks!: InternalLinksController;
	planning!: PlanningService;
	/** The active project's temporary Binder/manuscript filter (Narrative lens). */
	narrativeLens!: NarrativeLensController;
	private loreIndexStarted = false;
	private loreFileExplorer!: LoreFileExplorerAdapter;
	private loreScopeControl!: LoreScopeControl;
	private loreImageMigrations!: LoreImagePathMigrations;
	private manuscriptOrder!: ManuscriptAutoOrder;
	private manuscriptFrontmatter!: ManuscriptFrontmatterControl;
	snapshots!: Snapshots;
	/** Read by snapshot review for its session-only Harper switch. */
	harperCompatibility?: HarperCompatibility;
	public activeEchoHighlightWord: string | null = null;
	private activePanel: ParticipatingPanel | null = null;
	private lorePanelSyncQueued = false;
	private loreDetailsDismissedPath: string | null = null;
	// Last reconciled navigation, not another active-note authority. Metadata events
	// on the same surface must not displace a panel the owner just explicitly opened.
	private lorePanelSurface?: { leaf: WorkspaceLeaf | null; file: TFile | null };
	private lorePanelNavigationPending = false;
	private panelReplacing = false;
	private lookupSessionQueries: Partial<Record<LookupKind, string>> = {};
	private panelTransition: Promise<void> = Promise.resolve();
	private formattedSurfaceEl: HTMLElement | null = null;
	/** The main window and each pop-out; manuscript UI state is applied to every one of them. */
	private windowDocuments!: WindowDocuments;
	/** The Formatting and Analysis writing rails of the analysed surface; their state stays in `states`. */
	private writingRails?: WritingRails;
	private manuscriptStackActive = false;
	private statusBarItemEl: HTMLElement | null = null;
	private unsubscribeSurface?: () => void;
	private statusMigrationSaveTimer: number | undefined;
	private binderStateSaveTimer: number | undefined;
	/** Keeps the Chapters stored in Timeline Events current after Saga's structure changes. */
	public eventChapters?: EventChapters;
	private projectRenameTimer: number | undefined;
	private pendingKnowledgeRenames: KnowledgeRename[] = [];
	private pendingProjectRenames: VaultRename[] = [];
	private projectTransition: Promise<void> = Promise.resolve();
	/** Whether Saga's Timeline Bases view registered (Obsidian ≥ 1.10, Bases enabled); new `Timeline.base` files then use it. */
	public timelineViewRegistered = false;
	/** Whether the Timeline Bases' Knowledge view registered with it; new Timeline Bases then add its entry. */
	public knowledgeTimelineRegistered = false;
	/** Live Knowledge views and the pending **Show on Timeline** item. */
	readonly knowledgeTimelineLinks = new KnowledgeTimelineLinks();
	/** Timeline views re-derive after project/Series/category settings change (every change goes through the transition queue). */
	private readonly projectSettingsListeners = new Set<() => void>();
	/** Session display-calendar choice per Timeline owner (custom calendars; presentation only, never saved). */
	readonly timelineCalendarChoices = new TimelineCalendarChoices();
	/** Timeline views highlight the event the Event Details panel shows; the panel's leaf state is the only record of it. */
	private readonly timelineSelectionListeners = new Set<() => void>();
	private activeRoot: string | null = null;
	private unloading = false;
	
	public states = {
		sentenceLength: false, paragraphLength: false, dialogueHighlight: false, wordWatcher: false,
		passiveHighlight: false, filterWords: false, showVsTell: false,
		proseAnalysis: false, echoFinder: false, comments: false,
		dictionary: false, thesaurus: false, internalLinks: false, plot: false, timelineEvent: false, loreDetails: false,
	};

	async onload() {
		this.windowDocuments = new WindowDocuments(this.app, this);
		this.writingRails = new WritingRails({
			states: this.states,
			isEnabled: () => this.analysis.enabled,
			container: () => this.analysis.container,
			queryAll: selector => this.windowDocuments.queryAll(selector),
			formattingEditor: () => this.analysis.formattingEditor(),
			toggleMode: key => this.setHighlightMode(key, !this.states[key]),
			clearModes: () => this.clearHighlightModes(),
			togglePanel: key => { if (this.isParticipatingPanel(key)) void this.toggleToolbarPanel(key); },
		});
		// Theme and text-size changes can move the writing margins without resizing the host.
		this.registerEvent(this.app.workspace.on('css-change', () => this.writingRails?.relayout()));
		await this.loadSettings();
		this.windowDocuments.apply(doc => {
			this.applyWindowUi(doc);
			return () => {
				doc.body.removeClass('saga-manuscript-formatting', 'has-manuscript-formatting', 'has-active-manuscript-stack');
				doc.documentElement.style.removeProperty('--saga-manuscript-width');
				doc.documentElement.style.removeProperty('--saga-manuscript-paragraph-indent');
			};
		});
		this.nameGenerator = new NameGeneratorController(this.settings.nameGeneratorCsvFolderPath);
		this.register(() => this.nameGenerator.dispose());
		const openNameGenerator = () => { new NameGeneratorModal(this.app, this.nameGenerator, () => this.analysis.manuscriptTarget()).open(); };
		this.addCommand({ id: 'open-name-generator', name: 'Open name generator', callback: openNameGenerator });
		this.addRibbonIcon('user', 'Open name generator', openNameGenerator);
		this.analysis = new AnalysisContext(this);
		this.comments = new CommentContext(this);
		this.documents = new SceneDocuments(this.app);
		// Writing History lives beside data.json; it loads after layout and records what editors observe until then.
		this.writingHistory = new WritingHistoryTracker({
			store: new WritingHistoryStore(this.app.vault.adapter, `${this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`}/writing-history`),
			owner: path => resolveWritingOwner(this.settings, path),
			now: () => new Date(),
		});
		const writingToday = () => localDateKey(new Date());
		const writingCommands = { tracker: () => this.writingHistory, settings: () => this.settings, today: writingToday };
		registerWritingHistoryCommands(this, writingCommands);
		// Goals are settings; the view and Statistics panels only read the tracker's store, so closing them never affects recording.
		this.writingGoals = new WritingGoalSettings(() => this.settings.writingGoals, async goals => { this.settings.writingGoals = goals; await this.saveData(this.settings); });
		this.register(() => this.writingGoals.dispose());
		const openWritingHistory = (scope?: WritingScopeKey) => { void openWritingHistoryView(this.app.workspace, scope); };
		this.registerView(VIEW_TYPE_WRITING_HISTORY, leaf => new WritingHistoryView(leaf, {
			tracker: () => this.writingHistory, goals: this.writingGoals, settings: () => this.settings, today: writingToday,
			subscribeSettings: listener => this.subscribeProjectSettings(listener),
			exportHistory: (scope, label) => exportWritingHistoryCsv(this.app, writingCommands, scope, label),
			importHistory: () => importWritingHistoryCsv(this.app, writingCommands),
		}));
		this.addRibbonIcon('bar-chart-2', 'Open writing history', () => openWritingHistory());
		this.addCommand({ id: 'open-writing-history', name: 'Open writing history', callback: () => openWritingHistory() });
		this.registerEvent(this.app.workspace.on('quit', tasks => tasks.add(async () => {
			this.writingHistory.flushAll();
			await this.writingHistory.store.flush();
		})));
		this.lorePreparation = new LoreApplicabilityPreparation(this.app);
		const adapter = this.app.vault.adapter;
		this.maps = new MapsStorage(this.app.vault, file => trashVaultEntry(this.app, file), MAPS_CHECK_CODE && adapter instanceof FileSystemAdapter
			? new MapsChecks(MAPS_CHECK_CODE, new MapsChecksDatabase(adapter.getBasePath()), () => this.app.workspace.layoutReady) : null);
		this.mapsJourneys = new MapsJourneySummary(this.app, this);
		this.geography = new GeographyService(this.app, this.lorePreparation, () => ({ scope: this.getActiveEffectiveLoreScope(), catalog: this.getActiveLoreCatalog() }));
		this.loreIndex = new EffectiveLoreIndex(this.app, this.lorePreparation, this.settings);
		this.editorialStyle = new EditorialStyleService({
			settings: () => this.settings,
			write: update => this.queueProjectTransition(async () => {
				const before = this.settings.editorialStyleSheets;
				this.settings.editorialStyleSheets = update(before);
				try { await this.saveData(this.settings); }
				catch (error) { this.settings.editorialStyleSheets = before; throw error; }
			}, false), // Editorial preferences serialize with project changes without refreshing project consumers.
			lore: () => this.loreIndex.all().map(candidate => ({ path: candidate.path, title: candidate.title, aliases: candidate.aliases, applicable: candidate.applicability.applicable })),
			subscribeLore: listener => this.loreIndex.subscribe(() => listener()),
			subscribeProjects: listener => this.subscribeProjectSettings(listener),
			dialogueChanged: () => this.dialogueConventionChanged(),
			// Character style sheets: the names dialogue tags resolve to, and each scene's POV (D16).
			characters: () => filterPlotLoreCandidates(this.loreIndex.all(), 'character', this.getActiveLoreCatalog())
				.filter(candidate => candidate.applicability.applicable).map(candidate => ({ path: candidate.path, title: candidate.title, aliases: candidate.aliases })),
			loreNote: path => {
				const candidate = this.loreIndex.get(path);
				return candidate ? { path: candidate.path, title: candidate.title, aliases: candidate.aliases } : null;
			},
			// Undefined until the Narrative lens exists, so no POV is cached as absent during start-up.
			scenePov: path => this.narrativeLens ? this.narrativeLens.scenePov(path) : undefined,
			subscribeMetadata: listener => {
				const ref = this.app.metadataCache.on('changed', file => listener(file.path));
				return () => this.app.metadataCache.offref(ref);
			},
			manuscriptScenes: () => {
				const root = this.getActiveManuscriptRoot();
				return root ? manuscriptScenePaths(this.app, root) : [];
			},
		});
		this.register(() => this.editorialStyle.dispose());
		this.revision = new RevisionService({
			settings: () => this.settings,
			write: update => this.queueProjectTransition(async () => {
				const before = { passes: this.settings.revisionPasses, completion: this.settings.revisionCompletion };
				const next = update(before);
				if (next.passes === before.passes && next.completion === before.completion) return;
				this.settings.revisionPasses = next.passes;
				this.settings.revisionCompletion = next.completion;
				try { await this.saveData(this.settings); }
				catch (error) { this.settings.revisionPasses = before.passes; this.settings.revisionCompletion = before.completion; throw error; }
			}, false), // Revision records serialize with project changes without refreshing project consumers.
			subscribeProjects: listener => this.subscribeProjectSettings(listener),
			newPassId: () => `pass-${crypto.randomUUID()}`,
			report: message => { new Notice(message); },
		});
		this.register(() => this.revision.dispose());
		this.knowledge = new KnowledgeStorage(this, action => this.queueProjectTransition(action, false));
		this.register(() => this.knowledge.dispose());
		this.addCommand({id:'recover-knowledge-operation', name:'Review interrupted Knowledge operation', checkCallback: checking => {
			if (!this.settings.knowledgePending?.length) return false;
			if (!checking) reviewKnowledgeRecovery(this);
			return true;
		}});
		this.register(this.subscribeProjectSettings(() => this.knowledge.configurationChanged()));
		// Nothing relationship-specific runs on load: the collection is read only when Lore Details shows relationships.
		this.relationships = new RelationshipStorage(this, action => this.queueProjectTransition(action, false));
		this.register(() => this.relationships.dispose());
		this.addCommand({id:'recover-relationships-operation', name:'Review interrupted Relationships operation', checkCallback: checking => {
			if (!this.settings.relationshipPending?.length) return false;
			if (!checking) reviewRelationshipRecovery(this);
			return true;
		}});
		this.register(this.subscribeProjectSettings(() => this.relationships.configurationChanged()));
		this.loreHistory = new LoreHistoryStorage(this.app, this.loreIndex, this.lorePreparation, {
			configurationIdentity: () => JSON.stringify([this.settings.activeProjectId, this.settings.projects, this.settings.series]),
			ownerCurrent: owner => {
				try { const current = resolveHistoryOwner(this.settings, this.settings.activeProjectId, path => this.vaultPathKind(path)); return current.kind === owner.kind && current.id === owner.id && current.folder === owner.folder && current.loreRoot === owner.loreRoot && current.planningRoot === owner.planningRoot; }
				catch { return false; }
			},
			beforeExclusive: owner => this.knowledge.recovery.assertAvailable(owner, true),
			catalog: owner => (owner.kind === 'project' ? this.settings.projects : this.settings.series).find(record => record.id === owner.id)!,
			barrier: action => this.queueProjectTransition(action),
			configuration: { read: () => this.loadData(), write: value => this.saveData(value) },
			sceneDocuments: () => this.loreLinker.documents,
		});
		this.register(() => this.loreHistory.dispose());
		this.loreImageMigrations = new LoreImagePathMigrations(this.app, this.loreIndex, this.lorePreparation, () => this.getActiveEffectiveLoreScope(),
			() => this.settings.projects.map(project => resolveEffectiveLoreScope(this.settings, project.id, path => this.vaultPathKind(path))));
		this.register(() => this.loreImageMigrations.dispose());
		this.mapsFollow = new MapsFollower(this.maps, () => { const active = this.getMapsOwner(); return active.status === 'ready' ? active.owner : null; },
			mapId => this.app.workspace.getLeavesOfType(VIEW_TYPE_MAPS).some(leaf => leaf.view instanceof MapsView && leaf.view.occupies(mapId)));
		this.mapsLore = new MapsLoreService(this.app, this.maps, this.lorePreparation, this.geography, this.loreIndex, () => ({ owner: this.getMapsOwner(), catalog: this.getActiveLoreCatalog() }));
		this.loreAliases = new LoreAliasAssignment(this.lorePreparation);
		this.loreLinker = new LoreLinker(this);
		this.compile = new ManuscriptCompile(this);
		this.compile.start();
		this.internalLinks = new InternalLinksController(this);
		this.planning = new PlanningService(this.app, () => {
			const project = this.getActiveProject();
			const manuscriptRoot = this.getActiveManuscriptRoot();
			if (!project || !manuscriptRoot) return null;
			const scope = resolveEffectivePlanningScope(this.settings, project.id, path => this.vaultPathKind(path));
			return scope.status === 'ready' && scope.root && scope.canvas
				? { projectId: project.id, manuscriptRoot, planningRoot: scope.root, canvasPath: scope.canvas }
				: null;
		}, this.loreLinker.documents, () => this.getActiveProject()?.name ?? 'Project',
			() => { void this.openPlotPanel(); }, () => { void this.togglePlotPanel(); },
			() => this.activePanel === 'plot' && this.app.workspace.getLeavesOfType(VIEW_TYPE_PLOT).length > 0);
		this.planning.setProjectFolderHost({
			resolve: (projectId, root) => this.projectFolderResolution(projectId, root),
			claim: projectId => this.claimProjectFolder(projectId),
			trashFolder: projectId => {
				const folder = resolveProjectOperationalFolder(this.settings.projects, projectId, 'Trash');
				return folder?.status === 'ready' && folder.associated ? folder.path : null;
			},
			claimTrash: projectId => this.claimProjectOperationalFolder(projectId, 'Trash'),
			associationKey: () => JSON.stringify(this.settings.projects.map(project =>
				[project.id, project.planningFolderName ?? null, project.legacyPlanningFolderName ?? null, project.trashFolderName ?? null])),
		});
		this.narrativeLens = this.addChild(new NarrativeLensController(this, update => this.queueProjectTransition(async () => {
			const before = this.settings.narrativeLensPresets;
			this.settings.narrativeLensPresets = update(this.settings);
			try { await this.saveData(this.settings); }
			catch (error) { this.settings.narrativeLensPresets = before; throw error; }
		}, false)));
		// Plotlines.base is created only where its timeline view can render (Obsidian ≥ 1.10, Bases enabled).
		if (registerPlotlineTimelineView(this, this.planning, {
			activeProjectId: () => this.getActiveProject()?.id ?? null,
			settings: () => this.settings,
			// Chapter numbers follow cut marks as well as project settings.
			subscribe: listener => this.subscribeProjectSettingsAndCuts(listener),
		})) this.planning.enablePlotlineBase();
		if (registerStoryStructureView(this, this.planning, () => this.getActiveProject()?.id ?? null)) this.planning.enableStoryStructureBase();
		const statisticsHost = {
			planning: this.planning, loreIndex: this.loreIndex, maps: this.maps, loreHistory: this.loreHistory,
			activeProjectId: () => this.getActiveProject()?.id ?? null,
			settings: () => this.settings,
			subscribe: (listener: () => void) => this.subscribeProjectSettings(listener),
			revision: this.revision,
			timelineFolder: () => this.getActiveEffectiveTimelineScope().folder,
			mapsOwner: () => { const resolution = this.getMapsOwner(); return resolution.status === 'ready' ? resolution.owner : null; },
			journeys: (owner: MapsOwnerScope, projectId: string, mode: TimelineMode) => this.mapsJourneys.summary(owner, projectId, mode),
			historyOwner: () => { try { return resolveHistoryOwner(this.settings, this.settings.activeProjectId, path => this.vaultPathKind(path)); } catch { return null; } },
			openChapter: (folder: string) => { void this.showFolderInManuscript(folder); },
			isCut: (path: string) => this.isManuscriptCut(path),
			writingHistory: {
				aggregate: () => this.writingHistory.store.state === 'ready' ? this.writingHistory.store.live : null,
				trackingStart: () => { const meta = this.writingHistory.store.meta; return meta ? localDateKey(new Date(meta.trackingSince)) : null; },
				today: writingToday,
				goals: () => this.writingGoals.goals,
				subscribe: (listener: () => void) => {
					const store = this.writingHistory.store.subscribe(listener), goals = this.writingGoals.subscribe(listener);
					return () => { store(); goals(); };
				},
				open: (scope: WritingScopeKey) => openWritingHistory(scope),
			},
			// Custom calendars: Chronology statistics read the owner's display calendar.
			calendar: { request: (owner: TimelineCalendarOwner) => this.chronologyCalendar(owner),
				subscribe: (listener: () => void) => this.timelineCalendarChoices.subscribe(listener),
				choose: (owner: TimelineCalendarOwner, scaleKey: string) => this.timelineCalendarChoices.set(owner, scaleKey) },
		};
		if (registerProjectStatisticsView(this, statisticsHost)) this.planning.enableProjectStatisticsBase();
		// Series statistics reads the same services, plus each member's Timeline and project folder.
		if (registerSeriesStatisticsView(this, {
			...statisticsHost,
			memberTimelineFolder: projectId => { const scope = this.getEffectiveTimelineScope(projectId); return scope.status === 'ready' ? scope.folder : null; },
			projectFolder: projectId => this.getEffectiveProjectFolder(projectId).projectFolder ?? null,
			inActiveManuscript: path => this.isPathInActiveManuscript(path),
		})) this.planning.enableSeriesStatisticsBase();
		// Lore explorer reads the active project's Lore index and its effective History owner (the Series for a member).
		if (registerLoreExplorerView(this, {
			savedViews: {
				read: () => this.settings.loreExplorerSavedViews,
				change: update => this.queueProjectTransition(async () => {
					const before = this.settings.loreExplorerSavedViews;
					this.settings.loreExplorerSavedViews = update(before);
					try { await this.saveData(this.settings); }
					catch (error) { this.settings.loreExplorerSavedViews = before; throw error; }
				}, false), // Presentation saves serialize with project changes without refreshing project consumers.
			},
			loreIndex: this.loreIndex, loreHistory: this.loreHistory,
			settings: () => this.settings,
			activeProjectId: () => this.getActiveProject()?.id ?? null,
			subscribe: listener => this.subscribeProjectSettings(listener),
			historyOwner: statisticsHost.historyOwner,
			// The History surface's own acquisition: every scoped Event/Scene once, through the authoritative reader.
			acquireChronology: (owner, current) => acquireHistoryChronology(this.app, this, owner, async path => {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) throw new Error('Chronology file disappeared.');
				return (await this.loreLinker.documents.snapshot(file)).content;
			}, current, this.chronologyCalendar(owner)),
			calendarChoices: this.timelineCalendarChoices,
			chronologyPath: (owner, path) => historyChronologyPath(this, owner, path),
			openHistory: async (path, focus) => {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) throw new Error('That Lore note no longer exists.');
				await this.historyUI.open(file, focus);
			},
			propertyTypes: () => readObsidianPropertyTypes(this.app),
		})) this.planning.enableLoreExplorerBase();
		this.timelineViewRegistered = registerTimelineView(this, {
			settings: () => this.settings,
			calendarChoices: this.timelineCalendarChoices,
			// Planning indexes Plotlines, Threads and scene membership for the active project only. Chips stay the
			// project's local entities; a connected one only names its Series books in the tooltip.
			storylines: projectId => {
				if (this.getActiveProject()?.id !== projectId) return null;
				const series = this.planning.seriesStorylines;
				const local = (kind: StorylineKind) => (record: { id: string; name: string; color: string | null; seriesStorylineId?: string }) => {
					const detail = series ? seriesStorylineContinuity(storylineChainOf(series, kind, record)) : null;
					return { id: record.id, name: record.name, color: record.color, ...(detail ? { detail } : {}) };
				};
				return {
					plotlines: this.planning.plotlines.map(local('plotline')),
					threads: this.planning.threads.map(local('thread')),
					scenePlotlines: path => this.planning.scenePlotlineIds(path),
					sceneThreads: path => this.planning.sceneThreadIds(path),
				};
			},
			// The Series Timeline filters by Series storyline (chains across books, plus unconnected local ones).
			seriesStorylines: seriesId => {
				const view = this.planning.seriesStorylineView(seriesId);
				if (!view) return null;
				const entry = (item: SeriesStorylineEntry) => ({ id: item.key, name: seriesStorylineLabel(item), color: item.color,
					detail: seriesStorylineDetail(item) });
				return { plotlines: view.plotlines.map(entry), threads: view.threads.map(entry),
					sceneStorylines: (projectId, path) => view.sceneStorylines(projectId, path) };
			},
			subscribeStorylines: listener => this.planning.subscribeStorylines(listener),
			// Chapter numbers and cut markers follow cut marks as well as project settings.
			subscribe: listener => this.subscribeProjectSettingsAndCuts(listener),
			cut: () => this.timelineCutContext(),
			selectEvent: (path, scope) => { void this.toggleTimelineEventPanel(path, scope); },
			selectedEvent: () => this.selectedTimelineEvent(),
			newEvent: () => this.openNewTimelineEvent(),
			openFilter: (host, anchor, owner, target, onclose) => openTimelineFilter(this, host, anchor, owner, target, onclose),
			// The Events / Knowledge switch, once the Knowledge view registered beside the Timeline views.
			knowledgeAvailable: () => this.knowledgeTimelineRegistered,
			showKnowledge: (container, stored) => { void switchTimelineBaseView(this.knowledgeTimelineHost(), container, 'knowledge', stored)
				.catch(error => new Notice(error instanceof Error ? error.message : String(error))); },
			subscribeSelection: listener => {
				this.timelineSelectionListeners.add(listener);
				return () => { this.timelineSelectionListeners.delete(listener); };
			},
		});
		// The Knowledge view of the same Timeline Bases: registered only beside Saga's Timeline view.
		this.knowledgeTimelineRegistered = this.timelineViewRegistered && registerKnowledgeTimelineView(this.knowledgeTimelineHost());
		this.register(() => { this.projectSettingsListeners.clear(); this.timelineSelectionListeners.clear(); this.timelineCalendarChoices.clear(); this.knowledgeTimelineLinks.clear(); });
		// Chapter numbering everywhere (Timeline, Event dialogs, Knowledge, statistics, export, restructuring) skips cut scenes.
		setChapterNumberingExclusion(path => this.isManuscriptCut(path));
		this.register(() => setChapterNumberingExclusion(null));
		// Saga's own structure changes renumber the Chapters stored in Timeline Events.
		const eventChapters = new EventChapters({
			app: this.app, documents: this.loreLinker.documents,
			active: () => { const project = this.getActiveProject(), root = this.getActiveManuscriptRoot(); return project && root !== null ? { projectId: project.id, root } : null; },
			eventsFolder: projectId => { const scope = this.getEffectiveTimelineScope(projectId); return scope.status === 'ready' && scope.folder ? `${scope.folder}/${TIMELINE_EVENTS_FOLDER}` : null; },
			settings: () => this.settings,
			save: () => this.saveData(this.settings),
			barrier: action => this.runProjectBarrier(action, false),
			recordChanged: () => this.notifyManuscriptExclusionChanged(),
		});
		this.eventChapters = eventChapters;
		setManuscriptStructureTracker(eventChapters.track);
		this.register(() => { setManuscriptStructureTracker(null); eventChapters.dispose(); });
		// Series storylines derive from the current members in authoritative Series order; standalone → none.
		this.planning.setSeriesContext(() => {
			const project = this.getActiveProject();
			const series = project?.seriesId ? this.settings.series.find(record => record.id === project.seriesId) : undefined;
			return project && series ? { seriesId: series.id, seriesName: series.name,
				members: orderedSeriesProjects(this.settings.projects, series.id).map(member => ({ id: member.id, name: member.name })) } : null;
		});
		this.planning.setStoryStructureStore({
			get: projectId => this.settings.projects.find(project => project.id === projectId)?.storyStructure ?? null,
			custom: {
				library: () => this.settings.storyStructureLibrary ?? [],
				adoptions: id => this.settings.projects.find(p => p.id === id)?.adoptedStoryStructures ?? [],
				otherUsers: (id, projectId) => this.settings.projects.filter(p => p.id !== projectId && p.adoptedStoryStructures?.some(s => s.id === id)).map(p => p.name),
				remove: preview => this.queueProjectTransition(async () => {
					if (this.settings.activeProjectId !== preview.projectId) throw new Error('The active project changed. Reopen the library.');
					const change = deleteProjectStructure(this.settings.projects, this.settings.storyStructureLibrary ?? [], preview);
					await saveConfigurationSnapshot({ ...this.settings, ...change }, () => this.loadData(), data => this.saveData(data));
					Object.assign(this.settings, change);
					this.planning.storyStructureDeleted(preview.projectId);
				}),
				write: (expected, value, retained) => this.queueProjectTransition(async () => {
					const library = this.settings.storyStructureLibrary ?? [], id = value.id;
					const own = retained && this.settings.projects.find(p => p.id === retained.projectId)?.adoptedStoryStructures?.find(s => s.id === id);
					if (library.find(s => s.id === id) !== expected || expected && expected.id !== id
						|| retained && (!own || JSON.stringify(own) !== JSON.stringify(retained.definition)))
						throw new Error('The library definition changed. Reopen it before saving.');
					const next = validateCustomStructure(value);
					const storyStructureLibrary = library.map(s => s.id === id ? next : s);
					if (!expected) storyStructureLibrary.push(next);
					await saveConfigurationSnapshot({ ...this.settings, storyStructureLibrary }, () => this.loadData(), data => this.saveData(data));
					this.settings.storyStructureLibrary = storyStructureLibrary;
				}, false),
			},
			set: (projectId, structure, validate, adoption) => this.queueProjectTransition(async () => {
				validate();
				const retained = this.settings.projects.find(p => p.id === projectId)?.adoptedStoryStructures ?? [];
				await this.persistProjectConfiguration(editProjectRecord(this.settings.projects, projectId, { storyStructure: structure,
					...(adoption && { adoptedStoryStructures: [...retained.filter(s => s.id !== structure), adoption] }) }),
					this.settings.activeProjectId);
			}),
		});
		registerLoreLinkProgress(this);
		// Typing, clicking or scrolling in any window (pop-outs included) defers automatic lore linking.
		const loreInteractionEvents = ['keydown', 'pointerdown', 'wheel'] as const;
		this.windowDocuments.apply(doc => {
			const interaction = () => this.loreLinker.interaction();
			for (const event of loreInteractionEvents) doc.addEventListener(event, interaction, { capture: true, passive: true });
			return () => { for (const event of loreInteractionEvents) doc.removeEventListener(event, interaction, { capture: true }); };
		});
		this.loreFileExplorer = new LoreFileExplorerAdapter(this.app, this.loreIndex);
		this.registerEvent(this.app.workspace.on('layout-change', () => this.loreFileExplorer.rebind()));
		this.loreScopeControl = new LoreScopeControl(this.app, this.loreIndex,
			new LoreManualAssignment(this.lorePreparation), () => this.settings);
		this.registerEvent(this.app.workspace.on('layout-change', () => this.loreScopeControl.sync()));
		this.registerEvent(this.app.workspace.on('file-open', () => this.loreScopeControl.sync()));
		const snapshotStoreHost = vaultSnapshotStoreHost(this.app);
		this.snapshots = new Snapshots(this.app, this.documents, () => this.analysis.refreshDecorations(), {
			store: snapshotStoreHost ? new SnapshotStore(snapshotStoreHost) : null,
			barrier: action => this.runProjectBarrier(action, false),
			restructuring: { busy: () => this.restructuringSession.busy, interrupted: id => this.restructuring.interrupted(id) },
		});
		this.restructuring = new ManuscriptRestructuring(this, this.restructuringSession);
		this.register(() => this.restructuring.dispose());
		this.linkWording = new LinkWordingGuard({
			app: this.app, documents: this.loreLinker.documents, busy: () => this.snapshots.busy || this.restructuringSession.busy,
			manuscriptRoots: () => this.settings.projects.map(project => project.manuscriptRoot ?? '').filter(Boolean),
		});
		this.harperCompatibility = new HarperCompatibility(this);
		this.register(() => this.harperCompatibility?.dispose());
		this.manuscriptOrder = new ManuscriptAutoOrder({
			root: () => this.getActiveManuscriptRoot(),
			eligible: path => this.isPathInActiveManuscript(path),
			paused: () => this.snapshots.busy || this.restructuringSession.busy,
			lookup: path => this.app.vault.getAbstractFileByPath(path),
			rename: async (file, path) => {
				await this.documents.flushWithin(file.path);
				await this.app.fileManager.renameFile(file, path);
			},
		});
		this.manuscriptFrontmatter = new ManuscriptFrontmatterControl(this.app, path => this.isPathInActiveManuscript(path));
		this.registerEvent(this.app.workspace.on('layout-change', () => this.manuscriptFrontmatter.sync()));
		this.registerEvent(this.app.workspace.on('file-open', () => this.manuscriptFrontmatter.sync()));
		this.register(targetFolderPath.subscribe(() => {
			this.manuscriptOrder.sweep();
			this.manuscriptFrontmatter.sync();
		}));
		this.register(this.snapshots.subscribe(busy => { if (!busy) this.manuscriptOrder.sweep(); }));
		this.registerEvent(this.app.vault.on('modify', file => { this.maps.changed(file.path); this.loreHistory.changed(file.path); this.knowledge.ledgerChanged(file.path); this.relationships.collectionChanged(file.path); if (file instanceof TFile) {
			this.lorePreparation.changed(file);
			this.documents.modified(file); this.loreLinker.loreChanged(file.path); this.loreIndex.modified(file); this.loreLinker.changed(file.path);
			// A running restructuring owns its Planning writes; Planning rescans once when it settles.
			const restructured = this.restructuringSession.owns(file.path);
			if (file.extension === 'md' && !restructured) this.planning.fileChanged(file);
			if (file.extension === 'canvas' && !restructured) this.planning.refresh(file.path);
		} }));
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
			sessionDrafts.rename(oldPath, file.path);
			this.lorePreparation.structuralChange();
			this.loreHistory.changed(oldPath); this.loreHistory.changed(file.path); this.knowledge.ledgerChanged(oldPath); this.knowledge.ledgerChanged(file.path);
			this.relationships.collectionChanged(oldPath); this.relationships.collectionChanged(file.path);
			// Restructuring journals every durable path change itself (settings, History, Knowledge, Canvas); only
			// in-memory consumers follow its renames here, so nothing writes behind its inverse.
			const restructured = this.restructuringSession.owns(oldPath);
			const historyNewPath = file.path, ownedHistoryRename = restructured || this.historyConfigurationRenames.has(`${oldPath}\0${historyNewPath}`);
			if (this.historyConfigurationMoving && !ownedHistoryRename) this.historyConfigurationStale = true;
			if (!ownedHistoryRename && (file instanceof TFolder || file instanceof TFile && file.extension === 'md')) {
				const owners = configuredHistoryOwners(this.settings), projects = this.settings.projects;
				const relevant = owners.some(owner => !!owner.loreRoot && (configuredPathContains(owner.loreRoot, oldPath) || configuredPathContains(oldPath, owner.loreRoot)))
					|| projects.some(project => !!project.manuscriptRoot && (configuredPathContains(project.manuscriptRoot, oldPath) || configuredPathContains(oldPath, project.manuscriptRoot)))
					|| owners.some(owner => configuredPathContains(owner.planningRoot, oldPath));
				if (relevant) this.pendingHistoryRenames.push({ oldPath, newPath: historyNewPath });
			}
			if (file instanceof TFolder || file instanceof TFile && (isProjectCoverExtension(file.extension) || file.extension === 'md'))
				this.loreImageMigrations.renamed(oldPath, file.path, file instanceof TFolder || file instanceof TFile && isProjectCoverExtension(file.extension));
			void this.maps.renamed(oldPath, file.path, configuredMapsOwners(this.settings)).catch(error => new Notice(error instanceof Error ? error.message : 'Maps rename needs repair.'));
			if (!restructured) this.planning.fileRenamed(oldPath, file.path);
			// Character style sheets follow their note (CS-06); restructuring never renames Lore notes.
			if (!restructured) void this.editorialStyle.renamed(oldPath, file.path).catch(error => console.error('[Saga] Could not update character style sheets after a rename:', error));
			migrateActiveWorkingPaths(oldPath, file.path);
			this.loreLinker.loreChanged(oldPath); this.loreLinker.loreChanged(file.path);
			if (this.configuredRootAvailabilityMayChange(file)) this.loreLinker.invalidate();
			if (file instanceof TFile || file instanceof TFolder) { this.loreLinker.renamed(file, oldPath); this.linkWording.renamed(file, oldPath); }
			if (file instanceof TFile || file instanceof TFolder) this.loreIndex.renamed(file, oldPath);
			const assignments = migrateTemplateAssignments(this.settings.loreTemplateAssignments, oldPath, file.path);
			let templateFolder = this.settings.loreTemplateFolder;
			if (templateFolder && configuredPathContains(oldPath, templateFolder))
				templateFolder = `${configuredPathKey(file.path)}${configuredPathKey(templateFolder).slice(configuredPathKey(oldPath).length)}` || '/';
			if (JSON.stringify(assignments) !== JSON.stringify(this.settings.loreTemplateAssignments) || templateFolder !== this.settings.loreTemplateFolder) {
				this.settings.loreTemplateAssignments = assignments;
				this.settings.loreTemplateFolder = templateFolder;
				void this.saveData(this.settings);
			}
			const exportFolder = renamedExportFolder(this.settings.htmlExportFolder, oldPath, file.path);
			if (file instanceof TFolder && exportFolder !== this.settings.htmlExportFolder) void this.saveHtmlExportFolder(exportFolder);
			if (!restructured) {
				this.migrateStatusPaths(file, oldPath);
				this.migrateBinderCollapsedPaths(file.path, oldPath);
				this.comments.migratePaths(file.path, oldPath);
				this.revision.renamed(oldPath, file.path);
			}
			// One native rename batch serves every claimed owner store: Knowledge and Lore relationships.
			if (!ownedHistoryRename && (this.settings.knowledgeClaims?.length || this.settings.relationshipClaims?.length))
				this.pendingKnowledgeRenames.push({file, oldPath, newPath:file.path});
			this.queueConfiguredRootRename(file.path, oldPath);
			if (file instanceof TFile && file.extension === 'canvas' && !restructured) this.planning.refresh(file.path);
			this.manuscriptOrder.renamed(file, oldPath);
			this.manuscriptFrontmatter.sync();
		}));
		this.registerEvent(this.app.vault.on('create', file => {
			this.maps.changed(file.path);
			this.knowledge.ledgerChanged(file.path);
			this.relationships.collectionChanged(file.path);
			this.loreHistory.changed(file.path);
			this.manuscriptOrder.created(file);
			if (file instanceof TFile && file.extension === 'md' && !this.restructuringSession.owns(file.path)) this.planning.fileChanged(file);
			this.loreLinker.loreChanged(file.path);
			if (!this.scrivenerImport.ownsCreation(file.path)) this.loreLinker.changed(file.path);
			if (file instanceof TFile || file instanceof TFolder) this.loreIndex.created(file);
			if (file instanceof TFile && file.extension === 'canvas') this.planning.refresh(file.path);
			if (this.configuredRootAvailabilityMayChange(file)) void this.queueProjectTransition(() => this.refreshProjectReadiness());
		}));
		this.registerEvent(this.app.vault.on('delete', file => {
			const restructured = this.restructuringSession.owns(file.path);
			if (file instanceof TFolder && !restructured) this.moveFolderGoals(file.path, null);
			// A permanent delete removes the item's cut marks, so a new note at the reused path starts active.
			if (!restructured && this.migrateExclusionPaths(file.path, null)) this.scheduleStatusMigrationSave();
			if (!restructured) this.revision.deleted(file.path);
			this.maps.changed(file.path);
			this.knowledge.ledgerChanged(file.path);
			this.relationships.collectionChanged(file.path);
			this.loreHistory.changed(file.path);
			this.manuscriptOrder.deleted(file);
			if (!restructured) this.planning.fileDeleted(file.path);
			this.loreLinker.loreChanged(file.path);
			this.loreLinker.removed(file.path);
			if (file instanceof TFile || file instanceof TFolder) this.linkWording.deleted(file);
			if (this.configuredRootAvailabilityMayChange(file)) this.loreLinker.invalidate();
			this.loreIndex.deleted(file.path);
			if (file instanceof TFile && file.extension === 'canvas') this.planning.refresh();
			const assignments = removeDeletedTemplatePaths(this.settings.loreTemplateAssignments, file.path);
			const templateFolder = this.settings.loreTemplateFolder && configuredPathContains(file.path, this.settings.loreTemplateFolder)
				? null : this.settings.loreTemplateFolder;
			if (JSON.stringify(assignments) !== JSON.stringify(this.settings.loreTemplateAssignments) || templateFolder !== this.settings.loreTemplateFolder) {
				this.settings.loreTemplateAssignments = assignments;
				this.settings.loreTemplateFolder = templateFolder;
				void this.saveData(this.settings);
			}
			if (this.configuredRootAvailabilityMayChange(file)) void this.queueProjectTransition(() => this.refreshProjectReadiness());
		}));
		this.registerEvent(this.app.metadataCache.on('changed', file => {
			this.loreLinker.loreChanged(file.path); this.loreIndex.metadataChanged(file); this.planning.metadataChanged(file);
			this.linkWording.metadataChanged(file);
		}));
		// Build the saved effective root after Obsidian has finished its startup vault/layout load.
		this.app.workspace.onLayoutReady(() => {
			if (this.unloading) return;
			this.loreIndexStarted = true;
			const receipt = (this.manifest.dir ?? this.app.vault.configDir + '/plugins/saga') + '/scrivener-imports/pending.jsonl';
			void this.app.vault.adapter.exists(receipt).then(pending => {
				if (pending && !this.unloading) new Notice('Scrivener import needs review. Open Import Scrivener project in Book projects for the recovery record.', 12000);
			}).catch(() => {});
			void this.writingHistory.store.load();
			void this.loreIndex.configure(this.settings);
			this.loreLinker.start();
			this.loreFileExplorer.rebind();
			this.loreScopeControl.sync();
			this.manuscriptOrder.start();
			this.eventChapters?.start();
			this.manuscriptFrontmatter.sync();
			this.planning.refresh();
			void this.restructuring.start();
			if (this.settings.projects.some(project => this.projectFolderNeedsMigration(project.id)))
				void this.queueProjectTransition(() => this.migrateLegacyProjectFolders());
		});

		// Register CodeMirror 6 extension once for standard note views
		this.registerEditorExtension(writingAnalysisExtension(this));
		this.registerEditorExtension(historyMarkerEditorExtension());
		this.registerEditorExtension(linkExclusionMarkerExtension());

		// Register the plugin's workspace views.
		this.registerView(VIEW_TYPE_MANUSCRIPT_BINDER, (leaf) => new BinderView(leaf, this));
		this.registerView(VIEW_TYPE_MANUSCRIPT_STACK, (leaf) => new ManuscriptView(leaf, this));
		this.registerView(VIEW_TYPE_PROSE_ANALYSIS, (leaf) => new EditorialView(leaf, this));
		this.registerView(VIEW_TYPE_ECHO_FINDER, (leaf) => new NoteEchoFinderView(leaf, this));
		this.registerView(VIEW_TYPE_COMMENTS, (leaf) => new CommentsView(leaf, this));
		this.registerView(VIEW_TYPE_DICTIONARY, (leaf) => new DictionaryView(leaf, this));
		this.registerView(VIEW_TYPE_THESAURUS, (leaf) => new ThesaurusView(leaf, this));
		this.registerView(VIEW_TYPE_INTERNAL_LINKS, (leaf) => new InternalLinksView(leaf, this));
		this.registerView(VIEW_TYPE_MAPS, leaf => new MapsView(leaf, this));
		this.registerView(VIEW_TYPE_GEOGRAPHY, leaf => new RetiredGeographyView(leaf, this));
		this.registerView(VIEW_TYPE_LORE_DETAILS, leaf => new LoreDetailsView(leaf, this));
		this.register(this.analysis.subscribeSurface(() => this.refreshLoreDetailsPanel()));
		this.register(this.loreIndex.subscribe(paths => {
			const view = this.analysis.activeLeaf?.view;
			if (!paths || view instanceof MarkdownView && paths.some(path => view.file?.path === path)) this.refreshLoreDetailsPanel();
		}));
		this.register(this.subscribeProjectSettings(() => this.refreshLoreDetailsPanel()));
		this.registerEvent(this.app.workspace.on('layout-change', () => this.refreshLoreDetailsPanel()));
		this.addCommand({ id: 'cycle-map-generation-diagnostics', name: 'Cycle map generation diagnostics (developer)', checkCallback: checking => {
			const view = this.app.workspace.getActiveViewOfType(MapsView); if (!view?.getState().mapId) return false;
			if (!checking) { const mode = view.cycleDiagnostic(); new Notice(mode ? `Map generation diagnostics: ${mode}` : 'Generation diagnostics need a generated region v2 map.'); }
			return true;
		} });
		this.addCommand({ id: 'open-geographical-atlas', name: 'Open geographical atlas', callback: () => {
			const owner = this.getMapsOwner();
			if (owner.status === 'ready') void this.openAtlas(owner.owner); else new Notice(owner.message);
		} });
		this.addCommand({ id: 'remove-geographical-atlas', name: 'Remove geographical atlas', callback: () => { void removeOwnerAtlas(this).catch(error => new Notice(error instanceof Error ? error.message : 'The atlas could not be removed.')); } });
		this.addCommand({ id: 'open-location-map', name: 'Open map for active location', callback: () => { const file = this.app.workspace.getActiveFile(); if (file) void openPrimaryLocationMap(this, file).catch(error => new Notice(String(error))); } });
		this.registerView(VIEW_TYPE_PLOT, (leaf) => new PlotView(leaf, this));
		this.registerView(VIEW_TYPE_TIMELINE_EVENT, (leaf) => new TimelineEventView(leaf, this));
		this.registerView(VIEW_TYPE_SCENE_OVERVIEW, leaf => new SceneOverviewView(leaf, this));
		this.registerView(VIEW_TYPE_CHAPTER_OVERVIEW, leaf => new ChapterOverviewView(leaf, this));
		this.addCommand({ id: 'open-chapter-overview', name: 'Open chapter overview',
			checkCallback: checking => {
				if (!this.getActiveProject()) return false;
				if (!checking) void this.openChapterOverview().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
				return true;
			} });
		this.registerView(VIEW_TYPE_SNAPSHOTS, leaf => new SnapshotsView(leaf, this));
		// The Knowledge workspace needs only an active project: no Canvas, Base or Lore History.
		this.registerView(VIEW_TYPE_KNOWLEDGE, leaf => new KnowledgeView(leaf, this));
		this.addCommand({ id: 'open-knowledge', name: 'Open knowledge',
			checkCallback: checking => {
				if (!this.getActiveProject()) return false;
				if (!checking) void this.openKnowledge().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
				return true;
			} });
		// The Relationships workspace serves the active project's owner only, as its Lore index does.
		this.registerView(VIEW_TYPE_RELATIONSHIPS, leaf => new RelationshipsView(leaf, this));
		this.addCommand({ id: 'open-relationships', name: 'Open relationships',
			checkCallback: checking => {
				if (!this.getActiveProject()) return false;
				if (!checking) void this.openRelationships().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
				return true;
			} });
		this.registerView(VIEW_TYPE_BEAT_SHEET, leaf => new BeatSheetView(leaf, this));
		// Canvas card menus and Plot open the Beat Sheet through the Planning service, which owns no views.
		this.planning.setBeatSheetOpener(nodeId => { void this.openBeatSheet(nodeId).catch(error => new Notice(error instanceof Error ? error.message : String(error))); });

		// Bind the one active project's valid manuscript root into the existing working set.
		targetFolderPath.set(this.getActiveManuscriptRoot() ?? '');

		// Attach the unified multi-featured setting tab blueprint
		this.addSettingTab(new SagaSettingTab(this.app, this));

		this.registerLifecycleCommandsAndEvents();
		this.historyUI = registerLoreHistoryUI(this);
	}
	private registerLifecycleCommandsAndEvents() {
		this.statusBarItemEl = this.addStatusBarItem();
		this.statusBarItemEl.setText('Manuscript stack: Inactive');
		this.statusBarItemEl.addClass('saga-manuscript-status');
		this.sharedWindow().scriveningsStatusBarEl = this.statusBarItemEl;
		this.unsubscribeSurface = this.analysis.subscribeSurface(() => this.syncWorkspaceUi());

		this.addRibbonIcon('folder-tree', 'Open binder sidebar', () => this.initLeafView(VIEW_TYPE_MANUSCRIPT_BINDER, 'left'));
		
		this.addCommand({
			id: 'open-manuscript-binder',
			name: 'Open manuscript binder sidebar',
			callback: () => this.initLeafView(VIEW_TYPE_MANUSCRIPT_BINDER, 'left')
		});
		// Native Replace (Mod+H) reaches only Markdown editors, so the stack has its own command, with no default hotkey (D6).
		this.addCommand({ id: 'find-and-replace-in-manuscript', name: 'Find and replace in manuscript', checkCallback: checking => {
			const view = this.app.workspace.getActiveViewOfType(ManuscriptView);
			if (!view) return false;
			if (!checking) view.showSearch(true);
			return true;
		} });
		// Undo batch is a plugin-session record; unload ends it.
		this.register(() => setCurrentBatch(null));
		this.addCommand({ id: 'open-plot-panel', name: 'Open plot panel', callback: () => { void this.openPlotPanel(); } });
		this.addCommand({ id: 'reconcile-planning-chapters', name: 'Reconcile planning chapters with manuscript folders',
			checkCallback: checking => {
				if (!this.planning.activeScope) return false;
				if (!checking) this.planning.runChapterReconciliation();
				return true;
			} });
		this.addCommand({ id: 'open-beat-sheet', name: 'Open beat sheet',
			checkCallback: checking => {
				if (!this.planning.activeScope) return false;
				if (!checking) void this.openBeatSheet().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
				return true;
			} });
		this.addCommand({ id: 'change-story-structure', name: 'Story Structure Library',
			checkCallback: checking => {
				if (!this.planning.activeScope) return false;
				if (!checking) this.planning.openStoryStructurePicker();
				return true;
			} });
		this.addCommand({ id: 'show-scene-in-planning', name: 'Show scene in planning canvas',
			checkCallback: checking => {
				const path = this.analysis?.currentPaths()?.[0];
				if (!path || this.analysis.currentPaths().length !== 1) return false;
				if (!checking) void this.planning.showSceneInPlanning(path).then(found => {
					if (!found) new Notice('This scene has no managed planning card.');
				}, error => new Notice(error instanceof Error ? error.message : String(error)));
				return true;
			} });
		registerBaseCommands(this, {
			app: this.app,
			planning: this.planning,
			activeProjectId: () => this.getActiveProject()?.id ?? null,
			activeSeriesId: () => {
				const seriesId = this.getActiveProject()?.seriesId;
				return seriesId && this.settings.series.some(record => record.id === seriesId) ? seriesId : null;
			},
			timelineScope: () => this.getActiveEffectiveTimelineScope(),
			// Same availability as the event-triggered Timeline Bases: Bases exist from Obsidian 1.9.
			basesAvailable: () => requireApiVersion('1.9.0'),
			timelineViewRegistered: () => this.timelineViewRegistered,
			knowledgeViewRegistered: () => this.knowledgeTimelineRegistered,
			calendarColumns: () => {
				const projectId = this.getActiveProject()?.id;
				return !!projectId && timelineCalendarsRelevant(this.settings, { kind: 'project', id: projectId }, []);
			},
			claimProjectFolder: projectId => this.claimProjectFolder(projectId),
		});

		this.registerContextMenuRules();
		this.registerRestructuringCommands();

		this.app.workspace.onLayoutReady(() => {
			this.analysis.activate(this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit));
		});
	}

	/** Split items for the scene under a native or stacked editor's menu; the capture is taken when the menu opens. */
	public addRestructuringMenuItems(menu: Menu, capture: () => SplitCapture): void {
		let captured: SplitCapture | null = null, refusal: string | null = null;
		try { captured = capture(); } catch (error) { refusal = error instanceof Error ? error.message : String(error); }
		const run = (kind: 'split-scene' | 'split-chapter') => {
			if (captured) void this.restructuring.split(kind, captured);
			else new Notice(refusal ?? 'Choose a position in the scene.');
		};
		menu.addSeparator();
		menu.addItem(item => item.setTitle('Split scene from here').setIcon('scissors').onClick(() => run('split-scene')));
		menu.addItem(item => item.setTitle('Split chapter from here').setIcon('separator-horizontal').onClick(() => run('split-chapter')));
	}

	/** Command palette equivalents; no default hotkeys. */
	private registerRestructuringCommands() {
		const editorCapture = (): SplitCapture | null => {
			const native = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (native?.file && this.isPathInActiveManuscript(native.file.path) && native.getMode() === 'source') {
				const editor = native.editor, ranges = editor.listSelections();
				if (ranges.length !== 1) return null;
				return { path: native.file.path, surface: 'native', text: editor.getValue(),
					position: Math.min(editor.posToOffset(ranges[0]!.anchor), editor.posToOffset(ranges[0]!.head)) };
			}
			const view = this.analysis.formattingEditor(), path = view ? this.analysis.editorScenePath(view) : undefined;
			if (!view || !path || view.state.readOnly || view.state.selection.ranges.length !== 1 || !this.isPathInActiveManuscript(path)) return null;
			return { path, surface: 'stack', text: view.state.doc.toString(), position: view.state.selection.main.from };
		};
		for (const kind of ['split-scene', 'split-chapter'] as const) this.addCommand({
			id: `${kind}-from-here`, name: kind === 'split-scene' ? 'Split scene from here' : 'Split chapter from here',
			checkCallback: checking => {
				const capture = editorCapture();
				if (!capture) return false;
				if (!checking) void this.restructuring.split(kind, capture);
				return true;
			},
		});
		for (const kind of ['merge-scenes', 'merge-chapters'] as const) this.addCommand({
			id: kind, name: kind === 'merge-scenes' ? 'Merge scenes' : 'Merge chapters',
			checkCallback: checking => {
				if (!this.getActiveProject() || (this.restructuring.binder?.selection().length ?? 0) < 2) return false;
				if (!checking) this.restructuring.mergeFromBinder(kind);
				return true;
			},
		});
		this.addCommand({ id: 'undo-manuscript-restructuring', name: 'Undo last manuscript restructuring', checkCallback: checking => {
			if (!this.restructuring.canUndo(this.getActiveProject()?.id)) return false;
			if (!checking) void this.restructuring.undo();
			return true;
		} });
		this.addCommand({ id: 'open-snapshots', name: 'Open snapshots', checkCallback: checking => {
			if (!this.getActiveProject() || this.getActiveManuscriptRoot() === null) return false;
			if (!checking) void this.openSnapshots().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
			return true;
		} });
		// Snapshot review in the active stack; no default hotkeys.
		const stack = () => this.app.workspace.getActiveViewOfType(ManuscriptView);
		this.addCommand({ id: 'snapshot-review-toggle', name: 'Snapshot review: turn on or off', checkCallback: checking => {
			const view = stack();
			if (!view || !this.getActiveProject()) return false;
			if (!checking) view.toggleSnapshotReview();
			return true;
		} });
		for (const [id, name, run] of [
			['snapshot-review-next', 'Snapshot review: next difference', (review: StackReview) => review.step(1)],
			['snapshot-review-previous', 'Snapshot review: previous difference', (review: StackReview) => review.step(-1)],
			['snapshot-review-inspect', 'Snapshot review: inspect the current difference', (review: StackReview) => review.inspect()],
		] as const) this.addCommand({ id, name, checkCallback: checking => {
			const review = stack()?.snapshotReview;
			if (!review) return false;
			if (!checking) run(review);
			return true;
		} });
		this.addCommand({ id: 'review-manuscript-restructuring', name: 'Review interrupted manuscript restructuring', checkCallback: checking => {
			if (!this.restructuring.hasPending(this.getActiveProject()?.id)) return false;
			if (!checking) void this.restructuring.reviewRecovery();
			return true;
		} });
	}

	private registerContextMenuRules() {
		this.registerEvent(
			this.app.workspace.on('editor-menu', (menu: Menu, editor, info) => {
				const file = info.file;
				if (file) {
					const capture = this.internalLinks.nativeCapture(file, editor);
					if (capture) this.addLinkContextMenuItems(menu, capture);
				}
				if (file && editor.getSelection().trim()) {
					const target = nativeWritingSelectionTarget(editor, () => this.ownsNativeEditor(editor, file));
					this.addLoreMenuItem(menu, file, editor.getSelection(), 'markdown', target);
					this.addTimelineEventMenuItem(menu, file, editor.getSelection(), 'markdown', target);
				}
				if (file && this.ownsNativeEditor(editor, file)) this.addPromiseMenuItems(menu, file,
					() => this.ownsNativeEditor(editor, file), () => editor.focus());
				if (file && this.isPathInActiveManuscript(file.path) && this.ownsNativeEditor(editor, file)) this.addRestructuringMenuItems(menu, () => {
					const ranges = editor.listSelections();
					if (ranges.length !== 1) throw new Error('Use a single cursor or selection to split.');
					const range = ranges[0]!;
					return { path: file.path, surface: 'native', text: editor.getValue(),
						position: Math.min(editor.posToOffset(range.anchor), editor.posToOffset(range.head)) };
				});
				if (!file || !this.analysis.includesPath(file.path)) return;
				this.addOpenCommentMenuItems(menu, this.comments.takeNativePointer(file.path));
				const selectionText = editor.getSelection();
				if (selectionText.trim()) {
					menu.addItem(item => item.setTitle('Add comment').setIcon('message-square').onClick(async () => {
						const from = editor.posToOffset(editor.getCursor('from'));
						const to = editor.posToOffset(editor.getCursor('to'));
						this.comments.captureSelectionFromEditor(file.path, from, to, selectionText);
						if (await this.comments.createFromSelection()) await this.openCommentsPanel();
					}));
					this.addLookupMenuItems(menu, selectionText);
				}
				if (!this.states.wordWatcher) return;
				const cursor = editor.getCursor();
				const lineText = editor.getLine(cursor.line);
				const targetWord = adverbAtPosition(lineText, cursor.ch)
					?? adverbAtPosition('', 0, selectionText);

				if (targetWord && !isIgnoredAdverb(targetWord, this.settings.adverbExceptions, this.settings.forbiddenWords)) {
					menu.addItem((item) => {
						item.setTitle(`Ignore adverb: "${targetWord}"`).setIcon('eye-off').onClick(async () => {
							if (await persistAdverbException(this, targetWord)) {
								new Notice(`"${targetWord}" added to adverb exceptions.`);
							}
						});
					});
				}
			})
		);
	}
	/** Attach the writing rails to the analysed surface (cheap when it has not changed). */
	public mountAnalysisToolbar() {
		this.writingRails?.mount();
	}

	/**
	 * The one state action shared by the Highlighting menu and Editorial Metrics: the same mutual exclusion,
	 * Dialogue suppression and refresh whichever control changes a mode.
	 */
	public setHighlightMode(key: HighlightMode, enabled: boolean): void {
		if (!this.analysis.enabled || !applyHighlightMode(this.states, key, enabled)) return;
		this.writingRails?.sync();
		this.refreshEditor();
	}
	/** Clear all: only the seven highlighting modes; comments, the echo word and Harper are untouched. */
	public clearHighlightModes(): void {
		let changed = false;
		for (const mode of HIGHLIGHT_MODES) changed = applyHighlightMode(this.states, mode.key, false) || changed;
		if (!changed) return;
		this.writingRails?.sync();
		this.refreshEditor();
	}
	private async toggleToolbarPanel(key: ParticipatingPanel): Promise<void> {
		await this.toggleParticipatingPanel(key);
		this.syncPanelButtons();
		this.refreshEditor();
	}

	private ownsNativeEditor(editor: Editor, file: TFile): boolean {
		return this.app.workspace.getLeavesOfType('markdown').some(leaf => {
			const view = leaf.view;
			return view instanceof MarkdownView && view.file === file && view.editor === editor;
		});
	}

	public addLoreMenuItem(menu: Menu, file: TFile, selection: string,
		viewType: 'markdown' | typeof VIEW_TYPE_MANUSCRIPT_STACK, selectionTarget: WritingSelectionTarget): boolean {
		const project = this.getActiveProject();
		const manuscriptRoot = this.getActiveManuscriptRoot();
		const scope = this.loreIndex.effectiveScope;
		const activeNative = viewType === 'markdown' ? this.app.workspace.getActiveViewOfType(MarkdownView) : null;
		const activeStack = viewType === VIEW_TYPE_MANUSCRIPT_STACK ? this.app.workspace.getActiveViewOfType(ManuscriptView) : null;
		if (!eligibleLoreSelection(selection, file.path, project, manuscriptRoot, scope)
			|| (viewType === 'markdown' && activeNative?.file !== file)
			|| (viewType === VIEW_TYPE_MANUSCRIPT_STACK && !activeStack)) return false;
		const invocation = { sourcePath: file.path, selection, projectId: project!.id, loreRoot: scope.root!, sourceFile: file, selectionTarget };
		addLoreContextMenuItems(menu, () => {
			try { new LoreCreateModal(this.app, this, invocation).open(); }
			catch (error) { new Notice(error instanceof Error ? error.message : 'Add lore is unavailable.'); }
		}, () => {
			void LoreAliasModal.openFor(this.app, this, invocation)
				.catch(error => new Notice(error instanceof Error ? error.message : 'Add alias is unavailable.'));
		});
		return true;
	}
	public addTimelineEventMenuItem(menu: Menu, file: TFile, selection: string,
		viewType: 'markdown' | typeof VIEW_TYPE_MANUSCRIPT_STACK, selectionTarget: WritingSelectionTarget): boolean {
		const project = this.getActiveProject();
		const manuscriptRoot = this.getActiveManuscriptRoot();
		const scope = this.getActiveEffectiveTimelineScope();
		const activeNative = viewType === 'markdown' ? this.app.workspace.getActiveViewOfType(MarkdownView) : null;
		const activeStack = viewType === VIEW_TYPE_MANUSCRIPT_STACK ? this.app.workspace.getActiveViewOfType(ManuscriptView) : null;
		if (!eligibleTimelineEventSelection(selection, file.path, project, manuscriptRoot, scope)
			|| !timelineWritingSurfaceAvailable(viewType, file, activeNative?.file ?? null, !!activeStack)) return false;
		const invocation = { sourcePath: file.path, sourceFile: file, selection, projectId: project!.id,
			timelineFolder: scope.folder!, selectionTarget };
		menu.addItem(item => item.setTitle('Add timeline event').setIcon('calendar-plus').onClick(() => {
			// A broken custom calendar refuses before the dialog opens, saying why; it is repaired in Settings.
			const blocked = calendarAuthoringBlock(this.settings, invocation.projectId);
			if (blocked) { new Notice(blocked, 10000); return; }
			try { new TimelineEventModal(this.app, this, invocation).open(); }
			catch (error) { new Notice(error instanceof Error ? error.message : 'Add timeline event is unavailable.'); }
		}));
		return true;
	}
	/** Project and Series Timeline **New event**: an Event of the active project, with an optional chosen Scene. A Knowledge
	 * acquisition dialog's **New event** passes its staged acquisition into the dialog's Add knowledge section. */
	public openNewTimelineEvent(knowledge?: EventKnowledgeEntry): void {
		const project = this.getActiveProject();
		const scope = this.getActiveEffectiveTimelineScope();
		const invocation = timelineEntryInvocation(project, scope);
		if (!invocation) {
			new Notice(project ? scope.message ?? 'Set a Planning root for the active project to add timeline events.' : 'Choose an active project to add timeline events.');
			return;
		}
		// A broken custom calendar refuses before the dialog opens, saying why; it is repaired in Settings.
		const blocked = calendarAuthoringBlock(this.settings, invocation.projectId);
		if (blocked) { new Notice(blocked, 10000); return; }
		try { new TimelineEventModal(this.app, this, invocation, knowledge).open(); }
		catch (error) { new Notice(error instanceof Error ? error.message : 'Add timeline event is unavailable.'); }
	}
	/** Anywhere in a tracked manuscript scene, with or without a selection. `restoreFocus` returns to the invoking editor. */
	public addPromiseMenuItems(menu: Menu, file: TFile, ownsScene: () => boolean, focus: () => void): boolean {
		const invocation = this.planning.promiseInvocation(file);
		if (!invocation) return false;
		const restoreFocus = () => { if (ownsScene()) focus(); };
		const sceneName = stripBinderOrderPrefix(file.basename) || file.basename;
		menu.addItem(item => item.setTitle('Add promise').setIcon('handshake').onClick(() => {
			openAddPromiseModal(this.app, sceneName, input => this.planning.addPromise(invocation, input), restoreFocus);
		}));
		const choices = this.planning.payoffMenuChoices(invocation);
		if (choices.length) menu.addItem(item => item.setTitle('Add payoff').setIcon('circle-check').onClick(() =>
			openAddPayoffModal(this.app, sceneName, choices,
				(input, selection) => this.planning.addPayoff(invocation, input, selection, ownsScene), restoreFocus)));
		return true;
	}
	public addLookupMenuItems(menu: Menu, selectionText: string): void {
		if (!selectionText.trim()) return;
		menu.addItem(item => item.setTitle('Dictionary').setIcon('book-open').onClick(() => {
			void this.openLookupPanel('dictionary', selectionText);
		}));
		menu.addItem(item => item.setTitle('Thesaurus').setIcon('book-copy').onClick(() => {
			void this.openLookupPanel('thesaurus', selectionText);
		}));
	}
	public async openLookupPanel(kind: LookupKind, selectedText: string): Promise<void> {
		const template = kind === 'dictionary'
			? this.settings.dictionaryUrlTemplate
			: this.settings.thesaurusUrlTemplate;
		const result = createLookupRequest(kind, template, selectedText);
		if (!result.request) {
			new Notice(result.error);
			return;
		}
		this.lookupSessionQueries[kind] = result.request.query;
		await this.openParticipatingPanel(kind, {
			url: result.request.url,
			query: result.request.query,
		});
	}
	public async openCommentsPanel(): Promise<void> {
		await this.openParticipatingPanel('comments');
	}
	/** "Open comment" for each comment anchored under a manuscript right-click; overlapping comments are told apart by their text. */
	public addOpenCommentMenuItems(menu: Menu, comments: StoredComment[]): void {
		for (const comment of comments) {
			const excerpt = (comment.body.split('\n').find(line => line.trim()) ?? comment.text).trim();
			const title = comments.length === 1 ? 'Open comment' : `Open comment: ${excerpt.length > 40 ? `${excerpt.slice(0, 40)}…` : excerpt}`;
			menu.addItem(item => item.setTitle(title).setIcon('message-square').onClick(async () => {
				// The panel is revealed first so its card can be scrolled into a visible list.
				await this.openCommentsPanel();
				this.comments.show(comment.id);
			}));
		}
	}
	/** Reveal a range of a stacked scene in the first Manuscript view stacking it; `unstacked` when none does. */
	public revealManuscriptRange(path: string, resolve: (doc: Text) => SceneRange | null): StackRevealResult {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_MANUSCRIPT_STACK)) {
			if (!(leaf.view instanceof ManuscriptView)) continue;
			const result = leaf.view.revealRange(path, resolve);
			if (result === 'unstacked') continue;
			if (result === 'revealed') this.app.workspace.setActiveLeaf(leaf, { focus: false });
			return result;
		}
		return 'unstacked';
	}
	public async openInternalLinksPanel(mode: InternalLinksMode = 'active', locator?: LinkOccurrenceLocator): Promise<void> {
		this.internalLinks.setMode(mode);
		if (locator) this.internalLinks.select(locator);
		await this.openParticipatingPanel('internalLinks', { mode });
	}
	public async openMap(mapId: string | ((current: () => boolean) => Promise<string | null>), owner: { kind: 'project' | 'series'; id: string }, loadingKind?: 'village' | 'city' | 'landscape'): Promise<void> {
		const leaf = this.app.workspace.getLeaf('tab');
		const opening = leaf.setViewState({ type: VIEW_TYPE_MAPS, active: true, state: { mapId: typeof mapId === 'string' ? mapId : '', ownerId: owner.id, ownerKind: owner.kind, pending: typeof mapId === 'function', ...(loadingKind ? { loadingKind } : {}) } });
		// Native setViewState activates only after the view's asynchronous setState
		// completes. Show the loading tab while the strict cold preflight runs.
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		await opening;
		if (typeof mapId === 'function') {
			const waiting = leaf.view, current = () => {
				const state = waiting.getState();
				return leaf.view === waiting && this.app.workspace.getLeavesOfType(VIEW_TYPE_MAPS).includes(leaf)
					&& state.mapId === '' && state.ownerId === owner.id && state.ownerKind === owner.kind;
			};
			let resolved: string | null;
			try { resolved = await mapId(current); }
			catch (error) { if (current()) leaf.detach(); throw error; }
			if (!current()) return;
			if (!resolved) { leaf.detach(); return; }
			await leaf.setViewState({ type: VIEW_TYPE_MAPS, active: true, state: { mapId: resolved, ownerId: owner.id, ownerKind: owner.kind, ...(loadingKind ? { loadingKind } : {}) } });
		}
		await this.app.workspace.revealLeaf(leaf);
	}
	/** Opens the owner's Atlas in a new tab: as is, focused on a placed Location, or locating one. Creates nothing. */
	public async openAtlas(owner: { kind: 'project' | 'series'; id: string }, target: { focus?: string; locate?: string; primary?: true } = {}): Promise<void> {
		// Choosing the Atlas is where its connection is decided, without a trip to Settings. Declining stays where you were.
		if (!await requestAtlasConnection(this, 'map')) return;
		const leaf = this.app.workspace.getLeaf('tab');
		await leaf.setViewState({ type: VIEW_TYPE_MAPS, active: true, state: { atlas: true, ownerId: owner.id, ownerKind: owner.kind, ...target } });
		await this.app.workspace.revealLeaf(leaf);
	}
	public async openPlotPanel(objectId?: string): Promise<void> {
		await this.openParticipatingPanel('plot', objectId ? { objectId } : undefined);
	}
	public togglePlotPanel(): Promise<void> { return this.toggleParticipatingPanel('plot'); }
	/** Timeline Base selection: opens the Event Details panel, or points the open one at this event. */
	public async openTimelineEventPanel(path: string): Promise<void> {
		await this.openParticipatingPanel('timelineEvent', { path });
	}
	/**
	 * Selecting the event the panel already shows closes the panel; decided inside the serialized transition. A pinned
	 * panel keeps its event and stays open, whichever event is selected.
	 */
	public toggleTimelineEventPanel(path: string, scope: TimelineScope = 'project'): Promise<void> {
		return this.enqueuePanelTransition(async () => {
			try {
				const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_TIMELINE_EVENT)[0]?.view;
				if (view instanceof TimelineEventView && view.isPinned) { await this.showParticipatingPanel('timelineEvent'); return; }
				if (this.selectedTimelineEvent() === path) { this.closeParticipatingPanel('timelineEvent', true); return; }
				await this.showParticipatingPanel('timelineEvent', { path, scope });
			} finally {
				// Timeline views highlight a click at once; when the transition changed nothing (no right leaf, a
				// failure) re-announcing the panel's actual event puts that highlight back.
				this.timelineEventSelectionChanged();
			}
		});
	}
	/** The event the Event Details panel shows, read from its leaf. */
	public selectedTimelineEvent(): string | null {
		const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_TIMELINE_EVENT)[0]?.view;
		return view instanceof TimelineEventView ? view.eventPath : null;
	}
	public timelineEventSelectionChanged(): void {
		for (const listener of [...this.timelineSelectionListeners]) {
			try { listener(); } catch (error) { console.error('[Saga] Timeline selection listener failed:', error); }
		}
	}
	/** Called after every queued project/Series/category settings transition. */
	/** History, Lore explorer and Maps read World time on the owner's display calendar (custom calendars). */
	public chronologyCalendar(owner: TimelineCalendarOwner): ChronologyCalendarRequest | null {
		return { settings: this.settings, choice: this.timelineCalendarChoices.get(owner) };
	}

	/**
	 * The effective style sheet switched the dialogue quotation convention (D2): analysis layers, editor decorations
	 * and every stack's Find matching are recomputed together, because they share the one recognizer.
	 */
	private dialogueConventionChanged(): void {
		this.analysis.cache.invalidateDialogue();
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_MANUSCRIPT_STACK)) {
			if (leaf.view instanceof ManuscriptView) leaf.view.findSession()?.refreshMatching();
		}
		this.analysis.refreshDecorations();
	}

	public subscribeProjectSettings(listener: () => void): () => void {
		this.projectSettingsListeners.add(listener);
		return () => { this.projectSettingsListeners.delete(listener); };
	}
	/** Project settings and cut marks (manuscript content exclusion): Chapter numbering and cut markers follow both. */
	private subscribeProjectSettingsAndCuts(listener: () => void): () => void {
		const settings = this.subscribeProjectSettings(listener), cuts = subscribeManuscriptExclusion(listener);
		return () => { settings(); cuts(); };
	}
	public addLinkContextMenuItems(menu: Menu, capture: LinkPointerCapture): void {
		menu.addItem(item => item.setTitle('Open linked note').setIcon('external-link').onClick(() => {
			void this.internalLinks.openPointer(capture).catch(showInternalLinkError);
		}));
		menu.addItem(item => item.setTitle('Review/remove link').setIcon('link').onClick(() => {
			void this.internalLinks.reviewPointer(capture)
				.then(locator => this.openInternalLinksPanel('active', locator))
				.catch(showInternalLinkError);
		}));
	}
	private isParticipatingPanel(key: keyof typeof this.states): key is ParticipatingPanel {
		return key === 'proseAnalysis' || key === 'echoFinder' || key === 'comments'
			|| key === 'dictionary' || key === 'thesaurus' || key === 'internalLinks' || key === 'plot' || key === 'timelineEvent' || key === 'loreDetails';
	}
	private setActivePanel(key: ParticipatingPanel | null): void {
		this.activePanel = key;
		for (const panelKey of Object.keys(PARTICIPATING_PANELS) as ParticipatingPanel[]) {
			this.states[panelKey] = panelKey === key;
		}
		this.syncPanelButtons();
		this.planning?.syncPlotButtons();
	}
	private syncPanelButtons(): void {
		this.writingRails?.sync();
	}
	private enqueuePanelTransition(operation: () => Promise<void>): Promise<void> {
		const guardedOperation = () => this.unloading ? Promise.resolve() : operation();
		const transition = this.panelTransition.then(guardedOperation, guardedOperation);
		this.panelTransition = transition.catch(error => {
			if (this.activePanel
				&& this.app.workspace.getLeavesOfType(PARTICIPATING_PANELS[this.activePanel]).length === 0) {
				this.setActivePanel(null);
			}
			console.error('[Saga] Failed to update a side panel:', error);
		});
		return this.panelTransition;
	}
	private toggleParticipatingPanel(key: ParticipatingPanel): Promise<void> {
		return this.enqueuePanelTransition(async () => {
			const isOpen = this.app.workspace.getLeavesOfType(PARTICIPATING_PANELS[key]).length > 0;
			if (this.activePanel === key && isOpen) {
				this.closeParticipatingPanel(key, true);
				return;
			}
			if (key === 'dictionary' || key === 'thesaurus') {
				const state = this.lookupStateForToolbar(key);
				if (!state) return;
				await this.showParticipatingPanel(key, state);
				return;
			}
			await this.showParticipatingPanel(key);
		});
	}
	private lookupStateForToolbar(kind: LookupKind): Record<string, unknown> | null {
		const template = kind === 'dictionary'
			? this.settings.dictionaryUrlTemplate
			: this.settings.thesaurusUrlTemplate;
		const previousQuery = this.lookupSessionQueries[kind];
		const result = previousQuery
			? createLookupRequest(kind, template, previousQuery)
			: createLookupHomeRequest(kind, template);
		if (!result.request) {
			new Notice(result.error);
			return null;
		}
		return { url: result.request.url, query: result.request.query };
	}
	private openParticipatingPanel(key: ParticipatingPanel, state?: Record<string, unknown>): Promise<void> {
		return this.enqueuePanelTransition(() => this.showParticipatingPanel(key, state));
	}
	private async showParticipatingPanel(key: ParticipatingPanel, state?: Record<string, unknown>): Promise<void> {
		if (this.unloading) return;
		this.panelReplacing = true;
		for (const otherKey of Object.keys(PARTICIPATING_PANELS) as ParticipatingPanel[]) {
			if (otherKey === key) continue;
			this.app.workspace.getLeavesOfType(PARTICIPATING_PANELS[otherKey]).forEach(leaf => leaf.detach());
		}
		this.panelReplacing = false;
		this.setActivePanel(key);

		let targetLeaf = this.app.workspace.getLeavesOfType(PARTICIPATING_PANELS[key])[0];
		if (!targetLeaf) {
			targetLeaf = this.app.workspace.getRightLeaf(false) ?? undefined;
			if (!targetLeaf) {
				this.setActivePanel(null);
				return;
			}
			await targetLeaf.setViewState({ type: PARTICIPATING_PANELS[key], active: true, state });
			if (this.unloading) {
				targetLeaf.detach();
				return;
			}
		} else if (state) {
			await targetLeaf.setViewState({ type: PARTICIPATING_PANELS[key], active: true, state });
		}
		this.app.workspace.rightSplit?.expand();
		const fromPopout = this.analysis.inPopout;
		await this.app.workspace.revealLeaf(targetLeaf);
		// Revealing focuses the main window, where Obsidian then activates that window's last tab unless one of
		// its leaves is active. For a pop-out surface that would move the analysis, toolbars and panel context
		// to an unrelated main-window note. The panel becomes the active leaf instead, as clicking it would;
		// a sidebar leaf never replaces the analysed surface. The main window alone is unchanged.
		if (fromPopout && this.app.workspace.getLeavesOfType(PARTICIPATING_PANELS[key]).includes(targetLeaf)) {
			this.app.workspace.setActiveLeaf(targetLeaf, { focus: false });
		}
	}
	private closeParticipatingPanel(key: ParticipatingPanel, collapseSidebar: boolean): void {
		if (key !== 'loreDetails') this.loreDetailsDismissedPath = null;
		this.app.workspace.getLeavesOfType(PARTICIPATING_PANELS[key]).forEach(leaf => leaf.detach());
		this.clearPanelSpecificState(key);
		if (this.activePanel === key) this.setActivePanel(null);
		if (collapseSidebar) this.app.workspace.rightSplit?.collapse();
	}
	private clearPanelSpecificState(key: ParticipatingPanel): void {
		if (key === 'comments' && this.comments.selectedId) this.comments.select(null);
		if (key === 'echoFinder' && this.activeEchoHighlightWord) {
			this.activeEchoHighlightWord = null;
			this.refreshEditor();
		}
	}
	public participatingPanelOpened(key: ParticipatingPanel, openedLeaf?: WorkspaceLeaf): void {
		if (this.unloading) return;
		this.panelReplacing = true;
		for (const otherKey of Object.keys(PARTICIPATING_PANELS) as ParticipatingPanel[]) {
			if (otherKey === key) {
				if (openedLeaf && key === 'loreDetails') this.app.workspace.getLeavesOfType(PARTICIPATING_PANELS[key]).filter(leaf => leaf !== openedLeaf).forEach(leaf => leaf.detach());
				continue;
			}
			this.app.workspace.getLeavesOfType(PARTICIPATING_PANELS[otherKey]).forEach(leaf => leaf.detach());
		}
		this.panelReplacing = false;
		this.setActivePanel(key);
	}
	public participatingPanelClosed(key: ParticipatingPanel): void {
		if (key === 'loreDetails' && this.activePanel === key && !this.panelReplacing) {
			const view = this.analysis.activeLeaf?.view;
			this.loreDetailsDismissedPath = view instanceof MarkdownView ? view.file?.path ?? null : null;
		}
		this.clearPanelSpecificState(key);
		if (this.activePanel === key) this.setActivePanel(null);
		if (key !== 'loreDetails') this.refreshLoreDetailsPanel();
	}

	/** Automatic Lore fallback shares the serialized coordinator and the existing active main-area surface. */
	public refreshLoreDetailsPanel(afterUnpin = false): void {
		if (this.unloading) return;
		if (afterUnpin) { this.lorePanelNavigationPending = true; this.loreDetailsDismissedPath = null; }
		const activeLeaf = this.analysis.activeLeaf;
		const activeView = activeLeaf?.view;
		const activeFile = activeView instanceof MarkdownView ? activeView.file : null;
		if (!this.lorePanelSurface || this.lorePanelSurface.leaf !== activeLeaf || this.lorePanelSurface.file !== activeFile) {
			this.lorePanelSurface = { leaf: activeLeaf, file: activeFile };
			this.lorePanelNavigationPending = true;
			this.loreDetailsDismissedPath = null;
		}
		if (this.lorePanelSyncQueued) return;
		this.lorePanelSyncQueued = true;
		void this.enqueuePanelTransition(async () => {
			this.lorePanelSyncQueued = false;
			const navigation = this.lorePanelNavigationPending; this.lorePanelNavigationPending = false;
			const surface = this.analysis.activeLeaf?.view;
			const scope = this.getActiveEffectiveLoreScope();
			const file = surface instanceof MarkdownView && surface.file instanceof TFile && scope.status === 'ready'
				&& scope.root && configuredPathContains(scope.root, surface.file.path) ? surface.file : null;
			if (this.loreDetailsDismissedPath !== file?.path) this.loreDetailsDismissedPath = null;
			const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_LORE_DETAILS)[0];
			if (leaf?.view instanceof LoreDetailsView) {
				await leaf.view.follow(file);
				if (!leaf.view.lorePath) this.closeParticipatingPanel('loreDetails', true);
				return;
			}
			const competing = this.activePanel && this.activePanel !== 'loreDetails'
				? this.app.workspace.getLeavesOfType(PARTICIPATING_PANELS[this.activePanel])[0]?.view : undefined;
			// Read the owning view's pin; automatic navigation must not replace it.
			if ((competing as { readonly isPinned?: boolean } | undefined)?.isPinned) return;
			if (!file || this.loreDetailsDismissedPath === file.path || !navigation && this.activePanel && this.activePanel !== 'loreDetails') return;
			await this.showParticipatingPanel('loreDetails');
			const opened = this.app.workspace.getLeavesOfType(VIEW_TYPE_LORE_DETAILS)[0]?.view;
			if (opened instanceof LoreDetailsView) {
				// Re-evaluate after the async leaf open: navigation may have changed while it was loading.
				const active = this.analysis.activeLeaf?.view;
				const currentScope = this.getActiveEffectiveLoreScope();
				await opened.follow(active instanceof MarkdownView && active.file && currentScope.status === 'ready' && currentScope.root
					&& configuredPathContains(currentScope.root, active.file.path) ? active.file : null);
				if (!opened.lorePath) this.closeParticipatingPanel('loreDetails', true);
			}
		});
	}
	public loreFrontmatterControl(file: TFile) { return this.loreScopeControl.frontmatterFor(file); }

	public isNoteInTargetFolder(): boolean {
		const activeFile = this.app.workspace.getActiveFile();
		return activeFile ? this.isPathInActiveManuscript(activeFile.path) : false;
	}

	public getActiveProject(): SagaProject | null { return activeProject(this.settings); }
	/** Shows a manuscript folder in the stacked manuscript, as selecting it in the Binder does (existing leaf first). */
	public async showFolderInManuscript(folder: string): Promise<void> {
		if (!this.isPathInActiveManuscript(folder)) return;
		await manuscriptManager.selectFolder(this.app, folder);
		const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_MANUSCRIPT_STACK)[0];
		if (leaf) { await this.app.workspace.revealLeaf(leaf); return; }
		const created = this.app.workspace.getLeaf('tab');
		await created.setViewState({ type: VIEW_TYPE_MANUSCRIPT_STACK, active: true, state: { pinned: true } });
		await this.app.workspace.revealLeaf(created);
	}
	public getMapsOwner() { return resolveMapsOwner(this.settings, this.settings.activeProjectId, path => this.vaultPathKind(path)); }
	public getActiveLoreCatalog() { return effectiveLoreCatalog(this.settings, this.settings.activeProjectId); }
	public getActiveLoreTypes(): readonly string[] { return effectiveLoreTypes(this.settings, this.settings.activeProjectId); }
	/** Active catalog's Lore types with their stable per-type scene assignment properties. */
	public getActiveLoreTypeProperties(): readonly LoreTypeProperty[] { return effectiveLoreTypeProperties(this.settings, this.settings.activeProjectId); }
	public getActiveManuscriptRoot(): string | null { return this.activeRoot; }
	public getActiveEffectiveLoreScope(): EffectiveLoreScope {
		return activeEffectiveLoreScope(this.settings, path => this.vaultPathKind(path));
	}
	public getActiveEffectiveTimelineScope(): EffectiveTimelineScope {
		return activeEffectiveTimelineScope(this.settings, path => this.vaultPathKind(path), root => this.planningChildFolderNames(root));
	}
	/** Any project's Timeline scope (Settings shows each project's derived Timeline folder). */
	/** `<effective Planning root>/<project folder>`, where the project's `Images/` (its cover) lives. */
	public getEffectiveProjectFolder(projectId: string): EffectiveProjectFolder {
		return resolveEffectiveProjectFolder(this.settings, projectId, path => this.vaultPathKind(path), root => this.planningChildFolderNames(root), 'project images');
	}

	/** The project's cover as a vault image, or null when it has none or the file is missing or unsupported. */
	public getProjectCoverFile(projectId: string): TFile | null {
		return projectCoverFile(this.app, this.settings.projects.find(project => project.id === projectId));
	}

	/**
	 * Imports the chosen image into the project's `Images/` folder (created now if needed) and makes it the cover,
	 * replacing any earlier one. A copy this call made is trashed again if saving the setting fails.
	 */
	public setProjectCoverImage(projectId: string, source: ProjectCoverSource): Promise<void> {
		return this.queueProjectTransition(async () => {
			if (!this.settings.projects.some(project => project.id === projectId)) throw new Error('That project no longer exists.');
			const imported = await importProjectCover(this.app, this.getEffectiveProjectFolder(projectId), source, () => this.claimProjectFolderNow(projectId));
			try {
				const projects = editProjectRecord(this.settings.projects, projectId, { coverImage: imported.path });
				await this.persistProjectConfiguration(projects, this.settings.activeProjectId);
			} catch (error) {
				const copy = imported.created;
				if (copy) {
					// The original failure still decides the outcome; a copy that could not be trashed is named, not hidden.
					try { await trashVaultEntry(this.app, copy); }
					catch { throw new AggregateError([error], `${error instanceof Error ? error.message : String(error)} The imported copy remains at ${copy.path}.`); }
				}
				throw error;
			}
		});
	}

	/** Stores the project's export book details (title, author, contact, language, cover use, matter notes). */
	public saveProjectBookDetails(projectId: string, details: BookDetails | undefined): Promise<void> {
		return this.queueProjectTransition(async () => {
			const projects = editProjectRecord(this.settings.projects, projectId, { bookDetails: details });
			await this.persistProjectConfiguration(projects, this.settings.activeProjectId);
		});
	}

	/** Clears the cover setting only; the image file stays in `Images/`. */
	public removeProjectCoverImage(projectId: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const projects = editProjectRecord(this.settings.projects, projectId, { coverImage: undefined });
			await this.persistProjectConfiguration(projects, this.settings.activeProjectId);
		});
	}

	public getEffectiveTimelineScope(projectId: string): EffectiveTimelineScope {
		return resolveEffectiveTimelineScope(this.settings, projectId, path => this.vaultPathKind(path), root => this.planningChildFolderNames(root));
	}

	/** The project's folder among `root`'s direct children, by its settings association (see `resolveProjectFolder`). */
	private projectFolderResolution(projectId: string, root: string): ProjectFolderResolution | null {
		const project = this.settings.projects.find(record => record.id === projectId);
		if (!project || !this.folderExists(root)) return null;
		const child = (name: string) => root === '/' ? name : `${configuredPathKey(root)}/${name}`;
		return resolveProjectFolder(this.planningChildFolderNames(root), project, planningFolderReservedNames(this.settings, projectId),
			name => this.vaultPathKind(child(name)) === 'file');
	}

	/**
	 * Associates the project folder's proposed clean name, then creates the folder; returns its path. An already
	 * associated (or legacy) folder is returned as it is. The association is saved first, so a restart never leaves
	 * an unassociated Saga folder behind; if the folder cannot be created (something appeared at that name), the
	 * association is taken back, so nothing that appeared there is ever adopted.
	 */
	public claimProjectFolder(projectId: string): Promise<string> {
		const scope = this.getEffectiveProjectFolder(projectId);
		if (scope.status === 'ready' && scope.projectFolder && scope.associated !== false) return Promise.resolve(scope.projectFolder);
		let path = '';
		return this.queueProjectTransition(async () => { path = await this.claimProjectFolderNow(projectId); })
			.then(() => { if (!path) throw new Error('Saga is unloading; the project folder was not created.'); return path; });
	}

	/** `claimProjectFolder` inside an already queued project transition. */
	private async claimProjectFolderNow(projectId: string): Promise<string> {
		const scope = resolveEffectiveProjectFolder(this.settings, projectId, path => this.vaultPathKind(path), root => this.planningChildFolderNames(root), 'project files');
		if (scope.status !== 'ready' || !scope.projectFolder) throw new Error(scope.message ?? 'The project folder is unavailable.');
		if (scope.associated !== false) return scope.projectFolder;
		const path = scope.projectFolder;
		await this.claimFolder(projectId, 'planningFolderName', path);
		return path;
	}

	/**
	 * The project's folder in the manuscript parent's shared `Snapshots`/`Trash` folder, associated on first use
	 * (same save-then-create rule as `claimProjectFolder`). `expectedName`, when given, must still be the proposal.
	 */
	public claimProjectOperationalFolder(projectId: string, kind: OperationalFolderKind, expectedName?: string): Promise<string> {
		const folder = resolveProjectOperationalFolder(this.settings.projects, projectId, kind, parent => this.childNames(parent));
		if (folder?.status === 'ready' && folder.associated && (!expectedName || expectedName === folder.name)) return Promise.resolve(folder.path);
		let path = '';
		return this.queueProjectTransition(async () => {
			const current = resolveProjectOperationalFolder(this.settings.projects, projectId, kind, parent => this.childNames(parent));
			if (!current) throw new Error('Configure a manuscript root before using Snapshots or Trash.');
			if (current.status === 'invalid') throw new Error(current.message);
			if (expectedName && current.name !== expectedName) throw new Error(`The ${kind} folder changed; reopen the dialog and try again.`);
			if (!current.associated) {
				if (!this.folderExists(current.parent)) {
					if (this.app.vault.getAbstractFileByPath(current.parent)) throw new Error(`${current.parent} is a file.`);
					await this.app.vault.createFolder(current.parent);
				}
				await this.claimFolder(projectId, OPERATIONAL_FOLDER_FIELD[kind], current.path);
			}
			path = current.path;
		}).then(() => { if (!path) throw new Error(`Saga is unloading; the ${kind} folder was not created.`); return path; });
	}

	/** Save the association to the free `path`, then create it; on failure the association is taken back. */
	private async claimFolder(projectId: string, field: 'planningFolderName' | 'snapshotFolderName' | 'trashFolderName', path: string): Promise<void> {
		const name = path.slice(path.lastIndexOf('/') + 1);
		if (this.app.vault.getAbstractFileByPath(path)) throw new Error(`${path} appeared meanwhile; Saga does not adopt it. Try again.`);
		await this.persistProjectConfiguration(associateProjectFolder(this.settings.projects, projectId, field, name), this.settings.activeProjectId);
		try { await this.app.vault.createFolder(path); }
		catch (error) {
			const projects = this.settings.projects.map(project => {
				if (project.id !== projectId || project[field] !== name) return project;
				const next = { ...project };
				delete next[field];
				return next;
			});
			try { await this.persistProjectConfiguration(projects, this.settings.activeProjectId); }
			catch (rollback) { console.error(`[Saga] Could not take back the ${path} association; check it in Settings.`, rollback); }
			throw error;
		}
	}

	/** A pending migration journal, or an unassociated project whose only folder is a retired `<name>--<id>` one. */
	private projectFolderNeedsMigration(projectId: string): boolean {
		const project = this.settings.projects.find(record => record.id === projectId);
		const root = effectivePlanningRootOf(this.settings, projectId);
		if (!project || !root) return false;
		if (project.legacyPlanningFolderName) return true;
		if (project.planningFolderName) return false;
		const resolution = this.projectFolderResolution(projectId, root);
		return resolution?.status === 'ready' && !!resolution.legacy;
	}

	/**
	 * Startup migration of retired `<name>--<id>` Planning project folders to clean names. Per project: the target
	 * association and the source name are saved first as a journal, the folder is renamed natively (links update as
	 * for any File Explorer rename), then the journal is cleared. An interrupted migration resumes on the next start;
	 * duplicates, both-names-present and anything ambiguous are left untouched and reported by the resolver.
	 */
	private async migrateLegacyProjectFolders(): Promise<void> {
		for (const { id } of [...this.settings.projects]) {
			if (this.unloading) return;
			if (!this.projectFolderNeedsMigration(id)) continue;
			try { await this.migrateLegacyProjectFolder(id); }
			catch (error) {
				const name = this.settings.projects.find(project => project.id === id)?.name ?? 'A project';
				console.error(`[Saga] Could not migrate ${name}'s project folder:`, error);
				new Notice(`Saga could not rename ${name}'s project folder: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	}

	private async migrateLegacyProjectFolder(projectId: string): Promise<void> {
		const project = this.settings.projects.find(record => record.id === projectId);
		const root = effectivePlanningRootOf(this.settings, projectId);
		if (!project || !root || !this.folderExists(root)) return;
		const child = (name: string) => root === '/' ? name : `${configuredPathKey(root)}/${name}`;
		const journal = project.legacyPlanningFolderName, associated = project.planningFolderName;
		if (journal && associated) {
			const legacyKind = this.vaultPathKind(child(journal)), targetKind = this.vaultPathKind(child(associated));
			if (legacyKind === 'folder' && targetKind === 'missing') await this.renameLegacyProjectFolder(projectId, child(journal), child(associated));
			else if (legacyKind === 'missing') await this.commitProjectFolderMigration(projectId, child(journal), child(associated));
			// Both present (or the source is a file): never merged; the resolver reports it until the owner resolves it.
			return;
		}
		const resolution = this.projectFolderResolution(projectId, root);
		if (associated || resolution?.status !== 'ready' || !resolution.legacy) return;
		const legacy = resolution.name;
		const taken = new Set([...planningFolderReservedNames(this.settings, projectId), ...this.childNames(root)].map(name => name.toLocaleLowerCase()));
		const target = uniqueProjectFolderName(legacyProjectFolderPrefix(legacy, projectId) ?? projectFolderBaseName(project.name),
			candidate => taken.has(candidate.toLocaleLowerCase()));
		await this.persistProjectConfiguration(this.settings.projects.map(record => record.id === projectId
			? { ...record, planningFolderName: target, legacyPlanningFolderName: legacy } : record), this.settings.activeProjectId);
		try { await this.renameLegacyProjectFolder(projectId, child(legacy), child(target)); }
		catch (error) {
			// Take the journal back only while nothing moved; otherwise the next start resumes it.
			if (this.vaultPathKind(child(legacy)) === 'folder' && this.vaultPathKind(child(target)) === 'missing') {
				const projects = this.settings.projects.map(record => {
					if (record.id !== projectId || record.legacyPlanningFolderName !== legacy) return record;
					const next = { ...record };
					delete next.planningFolderName; delete next.legacyPlanningFolderName;
					return next;
				});
				await this.persistProjectConfiguration(projects, this.settings.activeProjectId).catch(rollback =>
					console.error('[Saga] Could not take back the project folder migration journal:', rollback));
			}
			throw error;
		}
	}

	private async renameLegacyProjectFolder(projectId: string, from: string, to: string): Promise<void> {
		const folder = this.app.vault.getAbstractFileByPath(from);
		if (!(folder instanceof TFolder)) throw new Error(`${from} is no longer a folder.`);
		if (this.app.vault.getAbstractFileByPath(to)) throw new Error(`${to} already exists; Saga never merges project folders.`);
		await this.app.fileManager.renameFile(folder, to);
		await this.commitProjectFolderMigration(projectId, from, to);
	}

	/** Clears the journal; the project Timeline Base's retired ID-suffix filter and the cover path follow the folder. */
	private async commitProjectFolderMigration(projectId: string, from: string, to: string): Promise<void> {
		const base = this.app.vault.getAbstractFileByPath(`${to}/${PROJECT_TIMELINE_BASE_FILE}`);
		if (base instanceof TFile) {
			try {
				const migrated = migrateProjectTimelineBase(await this.app.vault.read(base), projectId);
				if (migrated !== null) await this.app.vault.modify(base, migrated);
			} catch (error) { console.error(`[Saga] Could not update ${base.path}; its table may need the new folder filter.`, error); }
		}
		const legacy = from.slice(from.lastIndexOf('/') + 1);
		const projects = this.settings.projects.map(record => {
			if (record.id !== projectId || record.legacyPlanningFolderName !== legacy) return record;
			const next = { ...record };
			delete next.legacyPlanningFolderName;
			const coverImage = movedCoverImagePath(record.coverImage, from, to);
			if (coverImage) next.coverImage = coverImage;
			return next;
		});
		await this.persistProjectConfiguration(projects, this.settings.activeProjectId);
	}

	/** Direct children (any kind) of a vault folder; the root is `''` or `/`. */
	private childNames(path: string): string[] {
		const normalized = normalizeConfiguredRoot(path);
		const folder = !normalized || normalized === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(normalized);
		return folder instanceof TFolder ? folder.children.map(child => child.name) : [];
	}
	private resolveActiveManuscriptRoot(): string | null {
		const root = activeManuscriptRoot(this.settings, path => this.folderExists(path));
		const project = this.getActiveProject();
		return root && project && !this.projectConfigurationIssues(this.settings.projects)
			.some(issue => issue.projectId === project.id && issue.kind === 'manuscriptRoot') ? root : null;
	}
	public getActiveSnapshotScope(): SnapshotScope | null {
		const project = this.getActiveProject();
		const manuscriptRoot = this.getActiveManuscriptRoot();
		if (!project || !manuscriptRoot) return null;
		const folder = resolveProjectOperationalFolder(this.settings.projects, project.id, 'Snapshots', parent => this.childNames(parent));
		const folderName = folder?.status === 'ready' ? folder.name : projectFolderBaseName(project.name);
		return {
			manuscriptRoot,
			projectId: project.id,
			projectName: project.name,
			folderName,
			ownedFolderNames: [...folder?.status === 'ready' && folder.associated ? [folder.name] : [], ...operationalFolderReservedNames(this.settings.projects, project.id, 'Snapshots')],
			projectIds: this.settings.projects.map(item => item.id),
			includeLegacyRootSnapshots: this.settings.legacyProjectId === project.id,
			...(folder?.status === 'invalid' ? { issue: folder.message } : {}),
			current: () => this.getActiveProject()?.id === project.id && this.getActiveManuscriptRoot() === manuscriptRoot,
		};
	}
	public isPathInActiveManuscript(path: string): boolean {
		const root = this.getActiveManuscriptRoot();
		if (!root || !configuredPathContains(root, path)) return false;
		return !configuredPathContains(operationalParentPath(root, 'Snapshots'), path)
			&& !configuredPathContains(operationalParentPath(root, 'Trash'), path);
	}

	private syncWorkspaceUi(): void {
		const nextFormattedSurface = this.analysis.enabled ? this.analysis.activeLeaf?.view.containerEl ?? null : null;
		if (this.formattedSurfaceEl !== nextFormattedSurface) {
			this.formattedSurfaceEl?.removeClass('saga-manuscript-formatting');
			this.formattedSurfaceEl = nextFormattedSurface;
			this.formattedSurfaceEl?.addClass('saga-manuscript-formatting');
		}

		const manuscriptActive = this.analysis.isManuscript && this.analysis.enabled;
		if (this.manuscriptStackActive !== manuscriptActive) {
			this.manuscriptStackActive = manuscriptActive;
			this.windowDocuments.each(doc => doc.body.toggleClass('has-active-manuscript-stack', manuscriptActive));
		}
		this.sharedWindow().scriveningsActiveView = manuscriptActive;
		this.statusBarItemEl?.toggleClass('is-active', manuscriptActive);
	}

	/** A window's share of the manuscript UI: the active-stack class and the presentation properties. */
	private applyWindowUi(doc: Document): void {
		doc.body.removeClass('has-manuscript-formatting');
		doc.body.toggleClass('has-active-manuscript-stack', this.manuscriptStackActive);
		this.applyManuscriptPresentation(doc);
	}

	private clearWorkspaceUi(): void {
		this.formattedSurfaceEl?.removeClass('saga-manuscript-formatting');
		this.formattedSurfaceEl = null;
		this.manuscriptStackActive = false;
		this.statusBarItemEl?.removeClass('is-active');
		this.statusBarItemEl = null;
		delete this.sharedWindow().scriveningsActiveView;
		delete this.sharedWindow().scriveningsStatusBarEl;
	}
	private sharedWindow(): Window & {
		scriveningsActiveView?: boolean;
		scriveningsStatusBarEl?: HTMLElement;
	} {
		return window;
	}

	private async initLeafView(type: string, side: 'left' | 'main') {
		const { workspace } = this.app;
		const existingLeaf = workspace.getLeavesOfType(type)[0];
		if (existingLeaf) { await workspace.revealLeaf(existingLeaf); return; }
		const leaf = side === 'left' ? workspace.getLeftLeaf(false) : workspace.getLeaf('tab');
		if (leaf) { await leaf.setViewState({ type, active: true }); await workspace.revealLeaf(leaf); }
	}

	async loadSettings() {
		const loaded = await this.loadData() as unknown;
		const stored = loaded && typeof loaded === 'object' ? loaded as Partial<SagaSettings> & Record<string, unknown> : {};
		this.settings = Object.assign({}, DEFAULT_SETTINGS, stored);
		if (stored.storyStructureLibrary !== undefined) this.settings.storyStructureLibrary = readLibrary(stored.storyStructureLibrary);
		this.settings.nameGeneratorCsvFolderPath = typeof stored.nameGeneratorCsvFolderPath === 'string' ? stored.nameGeneratorCsvFolderPath : '';
		this.settings.loreSettingsVersion = LORE_SETTINGS_VERSION;
		this.settings.loreTemplateAssignments = normalizeTemplateAssignments(stored.loreTemplateAssignments);
		this.settings.loreTemplateFolder = typeof stored.loreTemplateFolder === 'string' ? normalizeConfiguredRoot(stored.loreTemplateFolder) ?? null : null;
		this.settings.hemingwayMode = stored.hemingwayMode === true;
		this.settings.hemingwayAnchor = normalizeHemingwayAnchor(stored.hemingwayAnchor);
		this.settings.manuscriptWidth = this.normalizeManuscriptWidth(stored.manuscriptWidth);
		this.settings.paragraphIndents = typeof stored.paragraphIndents === 'boolean' ? stored.paragraphIndents : true;
		this.settings.writingGoals = normalizeWritingGoals(stored.writingGoals);
		this.settings.htmlExportFolder = normalizeExportFolder(stored.htmlExportFolder);
		this.settings.compile = normalizeCompileSettings(stored.compile);
		const migrated = migrateProjectSettings(stored, path => this.folderExists(path));
		this.settings.projectSchemaVersion = migrated.projectSchemaVersion;
		this.settings.legacyProjectMigrationVersion = migrated.legacyProjectMigrationVersion;
		this.settings.legacyProjectId = migrated.legacyProjectId;
		const refreshed = refreshConfigurationAttention(
			migrated.projects,
			migrated.series,
			path => this.folderExists(path),
			path => this.vaultPathKind(path),
		);
		// Interrupted moves may temporarily displace configured folders. Keep the durable
		// configuration participant exact until the owner reviews the journal.
		const pendingMove = [stored.knowledgePending, stored.relationshipPending].some(pending => Array.isArray(pending) && pending.some(p => p?.ownerTransition === true))
			&& Array.isArray(stored.projects) && Array.isArray(stored.series);
		this.settings.projects = pendingMove ? stored.projects! : refreshed.projects;
		this.settings.series = pendingMove ? stored.series! : refreshed.series;
		this.settings.activeProjectId = migrated.activeProjectId;
		delete this.settings.mySetting;
		let settingsChanged = migrated.changed || stored.loreSettingsVersion !== LORE_SETTINGS_VERSION || Object.prototype.hasOwnProperty.call(stored, 'mySetting')
			|| stored.manuscriptWidth !== this.settings.manuscriptWidth
			|| stored.paragraphIndents !== this.settings.paragraphIndents
			|| (stored.hemingwayAnchor !== undefined && stored.hemingwayAnchor !== this.settings.hemingwayAnchor)
			|| JSON.stringify(stored.projects ?? []) !== JSON.stringify(this.settings.projects)
			|| JSON.stringify(stored.series ?? []) !== JSON.stringify(this.settings.series)
			|| JSON.stringify(stored.loreTemplateAssignments ?? []) !== JSON.stringify(this.settings.loreTemplateAssignments);
		if (!stored.lookupDefaultsVersion) {
			if (stored.dictionaryUrlTemplate === LEGACY_DICTIONARY_URL_TEMPLATE) {
				this.settings.dictionaryUrlTemplate = DEFAULT_DICTIONARY_URL_TEMPLATE;
			}
			this.settings.lookupDefaultsVersion = 1;
			settingsChanged = true;
		}
		this.settings.folderWordGoals = folderGoals(stored.folderWordGoals);
		this.settings.itemStatuses ??= {};
		this.settings.excludedManuscriptPaths = normalizeManuscriptExclusions(stored.excludedManuscriptPaths);
		this.settings.cutChapterEvents = normalizeCutChapterEvents(stored.cutChapterEvents);
		this.settings.pendingEventChapters = normalizePendingEventChapters(stored.pendingEventChapters);
		this.settings.collapsedFolders = onlyCollapsedFolderPaths(this.settings.collapsedFolders ?? {});
		for (const [path, value] of Object.entries(this.settings.itemStatuses)) {
			this.settings.itemStatuses[path] = Array.isArray(value) ? value : value ? [value] : [];
		}
		for (const status of this.settings.statusDefinitions) status.color ||= '#94a3b8';
		this.settings.comments ??= [];
		if (!pendingMove && migrateCommentProjects(this.settings.comments, this.settings.projects)) settingsChanged = true;
		this.activeRoot = this.resolveActiveManuscriptRoot();
		this.applyManuscriptPresentationSettings();
		if (settingsChanged && !stored.knowledgePending?.length && !stored.relationshipPending?.length) await this.saveData(this.settings);
	}
	private normalizeManuscriptWidth(value: unknown): number {
		if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MANUSCRIPT_WIDTH;
		const clamped = Math.max(MANUSCRIPT_WIDTH_MIN, Math.min(MANUSCRIPT_WIDTH_MAX, value));
		return Math.round((clamped - MANUSCRIPT_WIDTH_MIN) / MANUSCRIPT_WIDTH_STEP) * MANUSCRIPT_WIDTH_STEP + MANUSCRIPT_WIDTH_MIN;
	}
	private applyManuscriptPresentationSettings(): void {
		this.windowDocuments.each(doc => this.applyManuscriptPresentation(doc));
	}
	private applyManuscriptPresentation(doc: Document): void {
		const root = doc.documentElement;
		root.style.setProperty('--saga-manuscript-width', `${this.settings.manuscriptWidth}px`);
		root.style.setProperty('--saga-manuscript-paragraph-indent', this.settings.paragraphIndents ? '1.5em' : '0');
	}
	async saveManuscriptPresentationSettings(): Promise<void> {
		this.settings.manuscriptWidth = this.normalizeManuscriptWidth(this.settings.manuscriptWidth);
		this.settings.paragraphIndents = typeof this.settings.paragraphIndents === 'boolean' ? this.settings.paragraphIndents : true;
		this.applyManuscriptPresentationSettings();
		await this.saveData(this.settings);
	}
	async saveNameGeneratorSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
	async saveSettings() {
		await this.saveData(this.settings);
		this.analysis.activate(this.analysis.activeLeaf);
		this.refreshEditor();
	}
	async saveHemingwaySettings(): Promise<void> {
		await this.saveData(this.settings);
		this.analysis.refreshHemingway();
	}
	async saveLoreTemplateSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
	/** Persist the Binder HTML export folder so the next export, reload or restart starts there. */
	async saveHtmlExportFolder(path: string): Promise<void> {
		const folder = normalizeExportFolder(path);
		if (folder === this.settings.htmlExportFolder) return;
		this.settings.htmlExportFolder = folder;
		await this.saveData(this.settings);
	}

	public activateProject(projectId: string | null): Promise<void> {
		if (this.settings.activeProjectId !== projectId) this.loreLinker?.invalidate();
		return this.queueProjectTransition(async () => {
			projectId = selectActiveProject(this.settings.projects, projectId);
			if (this.settings.activeProjectId === projectId) return;
			await this.transitionActiveProject(() => this.persistProjectConfiguration(this.settings.projects, projectId));
		});
	}

	public activateBinderSeriesProject(projectId: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const selectedProjectId = selectBinderSeriesProject(this.settings, projectId);
			if (this.settings.activeProjectId === selectedProjectId) return;
			this.loreLinker?.invalidate();
			await this.transitionActiveProject(() => this.persistProjectConfiguration(this.settings.projects, selectedProjectId));
		});
	}

	public addProject(): Promise<void> {
		return this.queueProjectTransition(async () => {
			const used = new Set([...this.settings.projects.map(project => project.id), ...this.retainedKnowledgeOwnerIds('project')]);
			let id = createStableProjectId();
			while (used.has(id)) id = createStableProjectId();
			let index = this.settings.projects.length + 1;
			let name = `Book project ${index}`;
			while (this.settings.projects.some(project => project.name === name)) name = `Book project ${++index}`;
			const projects = addProjectRecord(this.settings.projects, { id, name, seriesId: null,
				loreTypes: normalizeLoreTypes(undefined), needsAttention: true });
			await this.persistProjectConfiguration(projects, this.settings.activeProjectId);
		});
	}

	public updateProject(projectId: string, patch: Partial<Pick<SagaProject, 'name' | ProjectRootKind | 'automaticLoreLinking' | 'loreLinkPreferences'>>): Promise<void> {
		if (projectId === this.settings.activeProjectId && (patch.automaticLoreLinking !== undefined || 'manuscriptRoot' in patch || 'standaloneLoreRoot' in patch)) this.loreLinker?.invalidate();
		return this.queueProjectTransition(async () => {
			const current = this.settings.projects.find(project => project.id === projectId);
			if (!current) throw new Error('That project no longer exists.');
			const projects = editProjectRecord(this.settings.projects, projectId, patch);
			const nextProject = projects.find(project => project.id === projectId)!;
			const activeRootChanged = this.settings.activeProjectId === projectId
				&& current.manuscriptRoot !== nextProject.manuscriptRoot;
			if (activeRootChanged) await this.transitionActiveProject(() => this.persistPlannedConfiguration(projects));
			else await this.persistPlannedConfiguration(projects);
		});
	}

	public updateProjectSeriesOrder(projectId: string, position: number): Promise<void> {
		return this.queueProjectTransition(async () => {
			const projects = moveProjectInSeries(this.settings.projects, projectId, position);
			await this.persistProjectConfiguration(projects, this.settings.activeProjectId);
		});
	}

	public renameLoreType(owner: { kind: 'project' | 'series'; id: string }, from: string, to: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const records = owner.kind === 'project' ? this.settings.projects : this.settings.series;
			const record = records.find(item => item.id === owner.id);
			if (!record) throw new Error('That Lore owner no longer exists.');
			if (owner.kind === 'project' && this.settings.projects.find(item => item.id === owner.id)?.seriesId)
				throw new Error('Rename shared Lore types on the Series.');
			const renamed = renameCatalogType(record, from, to);
			const next = owner.kind === 'project' ? { ...this.settings, projects: this.settings.projects.map(item => item.id === owner.id ? { ...item, ...renamed } : item) }
				: { ...this.settings, series: this.settings.series.map(item => item.id === owner.id ? { ...item, ...renamed } : item) };
			await this.saveData(next); this.settings = next; this.loreScopeControl?.sync();
		});
	}

	public updateProjectLoreTypes(projectId: string, loreTypes: readonly string[]): Promise<void> {
		return this.queueProjectTransition(async () => {
			const project = this.settings.projects.find(record => record.id === projectId);
			if (!project) throw new Error('That project no longer exists.');
			if (project.seriesId) throw new Error('Lore types for a Series member are configured on the Series.');
			const projects = editProjectRecord(this.settings.projects, projectId, { loreTypes: normalizeLoreTypes(loreTypes, []) });
			const next = { ...this.settings, projects };
			await this.saveData(next);
			this.settings = next;
			if (this.settings.activeProjectId === projectId) this.loreScopeControl?.sync();
		});
	}

	public removeProject(projectId: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			if (!this.settings.projects.some(project => project.id === projectId)) return;
			const removingActive = this.settings.activeProjectId === projectId;
			const removed = removeProjectRecord(this.settings, projectId);
			const project = this.settings.projects.find(record => record.id === projectId)!;
			const archive = retainRemovedCalendarOwner(this.settings.calendarArchive, { kind: 'project', id: project.id, name: project.name }, project.calendarConfiguration);
			// The project's comments go with it in the same save, so a book reusing its folders never inherits them.
			const comments = this.settings.comments.filter(comment => comment.projectId !== projectId);
			// Its revision passes and progress go too: a book reusing its folders or scene IDs never inherits them.
			const revision = this.revision.withoutProject(projectId);
			if (removingActive) await this.transitionActiveProject(() => this.persistProjectConfiguration(removed.projects, removed.activeProjectId, this.settings.series, archive, comments, revision));
			else await this.persistProjectConfiguration(removed.projects, removed.activeProjectId, this.settings.series, archive, comments, revision);
			this.revision.notify();
			this.comments?.projectRemoved();
		});
	}

	public addSeries(): Promise<void> {
		return this.queueProjectTransition(async () => {
			const used = new Set([...this.settings.series.map(record => record.id), ...this.retainedKnowledgeOwnerIds('series')]);
			let id = createStableSeriesId();
			while (used.has(id)) id = createStableSeriesId();
			let index = this.settings.series.length + 1;
			let name = `Series ${index}`;
			while (this.settings.series.some(record => record.name === name)) name = `Series ${++index}`;
			const series = addSeriesRecord(this.settings.series, { id, name,
				loreTypes: normalizeLoreTypes(undefined), needsAttention: true });
			await this.persistProjectConfiguration(this.settings.projects, this.settings.activeProjectId, series);
		});
	}

	public createSeries(seriesName: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const name = seriesName.trim();
			if (!name) throw new Error('Series name cannot be empty.');
			let id = createStableSeriesId();
			const used = new Set([...this.settings.series.map(record => record.id), ...this.retainedKnowledgeOwnerIds('series')]);
			while (used.has(id)) id = createStableSeriesId();
			const series = addSeriesRecord(this.settings.series, { id, name,
				loreTypes: normalizeLoreTypes(undefined), needsAttention: true });
			await this.persistProjectConfiguration(this.settings.projects, this.settings.activeProjectId, series);
		});
	}

	public updateSeries(seriesId: string, patch: Partial<Pick<SagaSeries, 'name' | SeriesFolderKind>>): Promise<void> {
		return this.queueProjectTransition(async () => {
			const series = editSeriesRecord(this.settings.series, seriesId, patch);
			await this.persistPlannedConfiguration(this.settings.projects, series);
		});
	}

	public updateSeriesLoreTypes(seriesId: string, loreTypes: readonly string[]): Promise<void> {
		return this.queueProjectTransition(async () => {
			const series = editSeriesRecord(this.settings.series, seriesId, { loreTypes: normalizeLoreTypes(loreTypes, []) });
			const next = { ...this.settings, series };
			await this.saveData(next);
			this.settings = next;
			if (this.getActiveProject()?.seriesId === seriesId) this.loreScopeControl?.sync();
		});
	}

	/**
	 * Replaces one Lore type's associated properties on the catalog that owns it (standalone project or Series).
	 * New entries may carry an empty key; normalization assigns it once from the label and keeps it afterwards.
	 */
	public updateLoreAssociatedProperties(owner: { kind: 'project' | 'series'; id: string }, loreType: string,
		properties: readonly LoreAssociatedProperty[]): Promise<void> {
		return this.queueProjectTransition(async () => {
			let next: SagaSettings;
			if (owner.kind === 'project') {
				const project = this.settings.projects.find(record => record.id === owner.id);
				if (!project) throw new Error('That project no longer exists.');
				if (project.seriesId) throw new Error('Lore types for a Series member are configured on the Series.');
				next = { ...this.settings, projects: editProjectRecord(this.settings.projects, owner.id, {
					loreAssociatedProperties: withLoreAssociatedProperties(project.loreAssociatedProperties, loreType, properties) }) };
			} else {
				const record = this.settings.series.find(candidate => candidate.id === owner.id);
				if (!record) throw new Error('That Series no longer exists.');
				next = { ...this.settings, series: editSeriesRecord(this.settings.series, owner.id, {
					loreAssociatedProperties: withLoreAssociatedProperties(record.loreAssociatedProperties, loreType, properties) }) };
			}
			await this.saveData(next);
			this.settings = next;
			const active = this.getActiveProject();
			if (owner.kind === 'project' ? active?.id === owner.id : active?.seriesId === owner.id) this.loreScopeControl?.sync();
		});
	}

	/** The active project's effective Timeline categories (Series-owned for members). */
	public getActiveTimelineCategories(): TimelineCategory[] { return effectiveTimelineCategories(this.settings, this.settings.activeProjectId); }

	/** Adds a category to the catalog that owns it (standalone project or Series) and returns it with its stable ID. */
	public addTimelineCategory(owner: { kind: 'project' | 'series'; id: string }, input: TimelineCategoryInput): Promise<TimelineCategory> {
		let added: TimelineCategory | undefined;
		return this.updateTimelineCategories(owner, catalog => {
			const result = addTimelineCategory(catalog, input);
			added = result.category;
			return result.categories;
		}).then(() => added!);
	}

	/** Name/icon/color only; the stable ID and every event reference stay unchanged. */
	public editTimelineCategory(owner: { kind: 'project' | 'series'; id: string }, id: string, patch: Partial<TimelineCategoryInput>): Promise<void> {
		return this.updateTimelineCategories(owner, catalog => editTimelineCategory(catalog, id, patch));
	}

	/** Removes the catalog entry only; event notes keep the ID, which then reads as unresolved. */
	public removeTimelineCategory(owner: { kind: 'project' | 'series'; id: string }, id: string): Promise<void> {
		return this.updateTimelineCategories(owner, catalog => removeTimelineCategory(catalog, id));
	}

	/** Timeline events that reference a category, across every project using the owner's catalog. */
	/**
	 * Timeline events in the owner's projects (a Series: its current members) that pin a calendar revision. Used only
	 * as informational impact review: calendar edits never rewrite Events, whatever this count says.
	 */
	public calendarRevisionUsage(owner: { kind: 'project' | 'series'; id: string }, ref: CalendarRef): number {
		const projects = this.settings.projects.filter(project => owner.kind === 'project' ? project.id === owner.id : project.seriesId === owner.id);
		const folders = projects.flatMap(project => {
			const folder = this.getEffectiveTimelineScope(project.id).folder;
			return folder ? [`${configuredPathKey(folder)}/${TIMELINE_EVENTS_FOLDER}`] : [];
		});
		return countCalendarRevisionUsage(timelineEventsFrontmatter(this.app, folders), ref);
	}

	public timelineCategoryUsage(owner: { kind: 'project' | 'series'; id: string }, id: string): number {
		const projects = this.settings.projects.filter(project => {
			const effective = timelineCategoryOwner(this.settings, project.id);
			return effective?.kind === owner.kind && effective.id === owner.id;
		});
		const folders = projects.flatMap(project => {
			const folder = this.getEffectiveTimelineScope(project.id).folder;
			return folder ? [`${configuredPathKey(folder)}/${TIMELINE_EVENTS_FOLDER}`] : [];
		});
		return timelineCategoryUsage(this.app, folders, id);
	}

	private updateTimelineCategories(owner: { kind: 'project' | 'series'; id: string },
		edit: (catalog: TimelineCategory[]) => TimelineCategory[]): Promise<void> {
		return this.queueProjectTransition(async () => {
			let next: SagaSettings;
			if (owner.kind === 'project') {
				const project = this.settings.projects.find(record => record.id === owner.id);
				if (!project) throw new Error('That project no longer exists.');
				if (project.seriesId) throw new Error('Timeline categories for a Series member are configured on the Series.');
				next = { ...this.settings, projects: editProjectRecord(this.settings.projects, owner.id, {
					timelineCategories: edit(effectiveTimelineCategories(this.settings, owner.id)) }) };
			} else {
				const record = this.settings.series.find(candidate => candidate.id === owner.id);
				if (!record) throw new Error('That Series no longer exists.');
				next = { ...this.settings, series: editSeriesRecord(this.settings.series, owner.id, {
					timelineCategories: edit(normalizeTimelineCategories(record.timelineCategories)) }) };
			}
			await this.saveData(next);
			this.settings = next;
		});
	}

	/** The Knowledge owner's learner types (`knowledge-learners.ts`); refuses when they changed since `reviewed`. */
	public setKnowledgeLearnerTypes(owner: KnowledgeOwner, ids: readonly string[], reviewed: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const next: SagaSettings = { ...this.settings, ...withKnowledgeLearnerTypes(this.settings, owner, ids, reviewed) };
			await this.saveData(next);
			this.settings = next;
		});
	}

	public removeSeries(seriesId: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const removed = this.settings.series.find(record => record.id === seriesId);
			const series = removeSeriesRecord(this.settings.projects, this.settings.series, seriesId);
			const archive = removed ? retainRemovedCalendarOwner(this.settings.calendarArchive, { kind: 'series', id: removed.id, name: removed.name }, removed.calendarConfiguration) : this.settings.calendarArchive;
			await this.persistProjectConfiguration(this.settings.projects, this.settings.activeProjectId, series, archive);
		});
	}

	/**
	 * Custom calendar settings (not yet exposed in the UI). Each is one queued, snapshot-guarded settings save: no Event
	 * notes, IDs or History are touched, and a refused or failed save keeps the previous published settings.
	 */
	public updateCalendarConfiguration(owner: { kind: 'project' | 'series'; id: string }, configuration: unknown): Promise<void> {
		return this.queueProjectTransition(async () => {
			if (owner.kind === 'project') await this.persistProjectConfiguration(withProjectCalendarConfiguration(this.settings, owner.id, configuration), this.settings.activeProjectId);
			else await this.persistProjectConfiguration(this.settings.projects, this.settings.activeProjectId, withSeriesCalendarConfiguration(this.settings, owner.id, configuration));
		});
	}

	/**
	 * Removes every revision of an unused calendar. Use is checked inside the queued transition, at removal time:
	 * saved note properties anywhere in the vault (metadata cache only, no file reads — a deliberate one-off check
	 * for data safety), unsaved open notes and Series conversions. The removed definitions go to the inert calendar
	 * archive in the same settings save, so a reference the check could not see still stays readable.
	 */
	public removeCalendar(owner: { kind: 'project' | 'series'; id: string }, calendarId: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const record = owner.kind === 'project' ? this.settings.projects.find(item => item.id === owner.id) : this.settings.series.find(item => item.id === owner.id);
			if (!record) throw new Error(owner.kind === 'project' ? 'That project no longer exists.' : 'That Series no longer exists.');
			const plan = planCalendarRemoval(record.calendarConfiguration, calendarId);
			const blockers = calendarRemovalBlockers({ calendarId, name: plan.name,
				frontmatter: this.app.vault.getMarkdownFiles().map(file => this.app.metadataCache.getFileCache(file)?.frontmatter),
				openTexts: this.app.workspace.getLeavesOfType('markdown').map(leaf => leaf.view instanceof MarkdownView ? leaf.view.getViewData() : ''),
				owners: [...this.settings.series, ...this.settings.projects] });
			if (blockers.length) throw new Error(`${plan.name} cannot be removed: ${blockers.join(' ')}`);
			const removable = new Set([calendarId]);
			const archive = retainRemovedCalendarOwner(this.settings.calendarArchive, { kind: owner.kind, id: record.id, name: record.name }, { definitions: plan.removed });
			if (owner.kind === 'project') await this.persistProjectConfiguration(withProjectCalendarConfiguration(this.settings, owner.id, plan.configuration, { removable }), this.settings.activeProjectId, this.settings.series, archive);
			else await this.persistProjectConfiguration(this.settings.projects, this.settings.activeProjectId, withSeriesCalendarConfiguration(this.settings, owner.id, plan.configuration, { removable }), archive);
		});
	}

	/** A standalone project's own conversions between its calendars (settings only). */
	public updateProjectCalendarConversions(projectId: string, conversions: StoredCalendarConversions | undefined): Promise<void> {
		return this.queueProjectTransition(async () => {
			await this.persistProjectConfiguration(withProjectCalendarConversions(this.settings, projectId, conversions), this.settings.activeProjectId);
		});
	}

	public setProjectUsesSeriesCalendar(projectId: string, use: boolean): Promise<void> {
		return this.queueProjectTransition(async () => {
			await this.persistProjectConfiguration(withProjectUsesSeriesCalendar(this.settings, projectId, use), this.settings.activeProjectId);
		});
	}

	public updateSeriesCalendarConversions(seriesId: string, conversions: StoredCalendarConversions | undefined): Promise<void> {
		return this.queueProjectTransition(async () => {
			await this.persistProjectConfiguration(this.settings.projects, this.settings.activeProjectId, withSeriesCalendarConversions(this.settings, seriesId, conversions));
		});
	}

	public createSeriesFromProject(projectId: string, seriesName: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const name = seriesName.trim();
			if (!name) throw new Error('Series name cannot be empty.');
			let id = createStableSeriesId();
			const used = new Set([...this.settings.series.map(record => record.id), ...this.retainedKnowledgeOwnerIds('series')]);
			while (used.has(id)) id = createStableSeriesId();
			const current = this.settings.projects.find(project => project.id === projectId);
			if (!current) throw new Error('That project no longer exists.');
			const loreRoot = normalizeConfiguredRoot(current.standaloneLoreRoot);
			if (!loreRoot || !this.folderExists(loreRoot)) throw new Error('Select a valid standalone lore root before creating a Series.');
			const candidate = createSeriesFromStandaloneProject(
				this.settings.projects,
				this.settings.series,
				projectId,
				{ id, name, loreRoot, ...(current.standalonePlanningRoot ? { planningRoot: current.standalonePlanningRoot } : {}),
					loreTypes: [...current.loreTypes], needsAttention: false },
			);
			const conversionPlan = planPlanningConfigurationTransition(
				this.settings,
				candidate, path => this.vaultPathKind(path), root => this.planningChildFolderNames(root));
			for (const move of conversionPlan.knowledgeTransitions ?? []) await preflightKnowledgeMove(this.app.vault, move);
			for (const move of conversionPlan.relationshipTransitions ?? []) await preflightRelationshipMove(this.app.vault, move);
			this.assertKnowledgeConfigurationAvailable(candidate.projects, candidate.series);
			await preflightMapsTransitions(this.app.vault, conversionPlan.mapsTransitions ?? []);
			this.assertEffectiveLoreReady(candidate.projects, candidate.series, projectId);
			await this.lorePreparation.prepare(loreRoot, projectId, current.name);
			planPlanningConfigurationTransition(
				this.settings,
				candidate, path => this.vaultPathKind(path), root => this.planningChildFolderNames(root));
			this.assertEffectiveLoreReady(candidate.projects, candidate.series, projectId);
			await this.persistPlannedConfiguration(candidate.projects, candidate.series);
		});
	}

	public joinProjectSeries(projectId: string, seriesId: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const candidate = joinProjectToSeries(this.settings.projects, this.settings.series, projectId, seriesId);
			this.assertEffectiveLoreReady(candidate.projects, candidate.series, projectId);
			await this.persistPlannedConfiguration(candidate.projects, candidate.series);
		});
	}

	public leaveProjectSeries(projectId: string, standaloneLoreRoot: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const candidate = leaveSeriesForStandalone(this.settings.projects, this.settings.series, projectId, standaloneLoreRoot);
			this.assertEffectiveLoreReady(candidate.projects, candidate.series, projectId);
			await this.persistPlannedConfiguration(candidate.projects, candidate.series);
		});
	}

	public createStandaloneFolderAndLeaveSeries(projectId: string, parentPath: string, folderName: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const path = this.availableFolderPath(parentPath, folderName);
			const candidate = leaveSeriesForStandalone(this.settings.projects, this.settings.series, projectId, path);
			this.assertPlanningStructure(candidate.projects, candidate.series);
			await this.app.vault.createFolder(path);
			this.assertEffectiveLoreReady(candidate.projects, candidate.series, projectId);
			await this.persistPlannedConfiguration(candidate.projects, candidate.series);
		});
	}

	public registerPlanningCanvas(projectId: string, path: string | null): Promise<void> {
		return this.queueProjectTransition(async () => {
			if (path !== null && !(this.app.vault.getAbstractFileByPath(path) instanceof TFile))
				throw new Error('Select an existing native Canvas file.');
			const projects = editProjectRecord(this.settings.projects, projectId, { planningCanvas: path ?? undefined });
			this.assertValidConfiguration(projects, this.settings.series);
			await this.persistProjectConfiguration(projects, this.settings.activeProjectId);
		});
	}

	public createPlanningCanvas(projectId: string, name: string): Promise<void> {
		return this.queueProjectTransition(async () => {
			const scope = resolveEffectivePlanningScope(this.settings, projectId, path => this.vaultPathKind(path));
			if (!scope.root || !this.folderExists(scope.root))
				throw new Error('Choose an existing Planning root before creating a Canvas.');
			const stem = name.trim().replace(/\.canvas$/iu, '');
			if (!stem || stem === '.' || stem === '..' || stem.endsWith('.') || Array.from(stem).some(character =>
				character.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(character)))
				throw new Error('Enter a valid Canvas name without path separators.');
			const path = `${scope.root === '/' ? '' : `${scope.root}/`}${stem}.canvas`;
			if (this.app.vault.getAbstractFileByPath(path)) throw new Error(`${path} already exists.`);
			const projects = editProjectRecord(this.settings.projects, projectId, { planningCanvas: path });
			const issue = validateProjectRoots(projects, undefined, this.settings.series)[0];
			if (issue) throw new Error(issue.message);
			await this.app.vault.create(path, '{\n  "nodes": [],\n  "edges": []\n}\n');
			try { await this.persistProjectConfiguration(projects, this.settings.activeProjectId); }
			catch (error) {
				throw new Error(`Canvas ${path} was created but registration could not be saved. The file remains in the vault. ${error instanceof Error ? error.message : ''}`);
			}
		});
	}

	public async createProjectFolder(projectId: string, kind: ProjectRootKind, parentPath: string, folderName: string): Promise<void> {
		const path = this.availableFolderPath(parentPath, folderName);
		const project = this.settings.projects.find(item => item.id === projectId);
		if (!project) throw new Error('That project no longer exists.');
		const candidate = this.settings.projects.map(item => item.id === projectId ? { ...item, [kind]: path } : item);
		const issue = kind === 'standalonePlanningRoot'
			? this.plannedConfigurationIssue(candidate, this.settings.series)
			: this.projectConfigurationIssues(candidate, this.settings.series)[0];
		if (issue) throw new Error(issue.message);
		await this.app.vault.createFolder(path);
		await this.updateProject(projectId, { [kind]: path });
	}

	public async createSeriesFolder(seriesId: string, kind: SeriesFolderKind, parentPath: string, folderName: string): Promise<void> {
		const path = this.availableFolderPath(parentPath, folderName);
		const series = editSeriesRecord(this.settings.series, seriesId, { [kind]: path });
		const issue = kind === 'planningRoot'
			? this.plannedConfigurationIssue(this.settings.projects, series)
			: this.projectConfigurationIssues(this.settings.projects, series)[0];
		if (issue) throw new Error(issue.message);
		await this.app.vault.createFolder(path);
		await this.updateSeries(seriesId, { [kind]: path });
	}

	private availableFolderPath(parentPath: string, folderName: string): string {
		const name = folderName.trim();
		const invalidCharacter = Array.from(name).some(character => character.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(character));
		if (!name || name === '.' || name === '..' || invalidCharacter) throw new Error('Enter a valid single folder name.');
		const parent = normalizeConfiguredRoot(parentPath);
		if (!parent || !this.folderExists(parent)) throw new Error('The selected parent folder no longer exists.');
		const path = parent === '/' ? name : `${parent}/${name}`;
		if (this.app.vault.getAbstractFileByPath(path)) throw new Error(`${path} already exists. Choose another name or select the existing folder.`);
		return path;
	}

	private folderExists(path: string): boolean {
		const normalized = normalizeConfiguredRoot(path);
		return normalized === '/' ? this.app.vault.getRoot() instanceof TFolder
			: !!normalized && this.app.vault.getAbstractFileByPath(normalized) instanceof TFolder;
	}

	private vaultPathKind(path: string): VaultPathKind {
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFolder ? 'folder' : file instanceof TFile ? 'file' : 'missing';
	}

	/** Direct child folder names only; project-folder resolution never scans below the Planning root. */
	private planningChildFolderNames(root: string): string[] {
		const normalized = normalizeConfiguredRoot(root);
		const folder = normalized === '/' ? this.app.vault.getRoot() : normalized ? this.app.vault.getAbstractFileByPath(normalized) : null;
		return folder instanceof TFolder ? folder.children.filter(child => child instanceof TFolder).map(child => child.name) : [];
	}

	private projectConfigurationIssues(projects: SagaProject[], series: SagaSeries[] = this.settings.series) {
		return validateProjectRoots(projects, path => this.vaultPathKind(path), series);
	}

	private plannedConfigurationIssue(projects: SagaProject[], series: SagaSeries[]) {
		const plan = planPlanningConfigurationTransition(
			this.settings, { projects, series });
		return validateProjectRoots(plan.projects, undefined, plan.series)[0];
	}

	private assertPlanningStructure(projects: SagaProject[], series: SagaSeries[]): void {
		const issue = this.plannedConfigurationIssue(projects, series);
		if (issue) throw new Error(issue.message);
	}

	private async persistPlannedConfiguration(projects: SagaProject[], series: SagaSeries[] = this.settings.series): Promise<void> {
		// A missing old registration must not prevent saving a valid replacement root.
		projects = projects.map(project => project.planningCanvas && this.vaultPathKind(project.planningCanvas) === 'missing'
			? { ...project, planningCanvas: undefined } : project);
		const plan = planPlanningConfigurationTransition(
			this.settings,
			{ projects, series }, path => this.vaultPathKind(path), root => this.planningChildFolderNames(root));
		const issue = validateProjectRoots(plan.projects, undefined, plan.series)[0];
		if (issue) throw new Error(issue.message);
		this.assertKnowledgeConfigurationAvailable(projects, series);
		const beforeSettings = this.settings;
		const plannedKind = (path: string): VaultPathKind => {
			const move = plan.moves.find(item => configuredPathContains(item.to, path));
			return this.vaultPathKind(move ? move.from + configuredPathKey(path).slice(configuredPathKey(move.to).length) : path);
		};
		const refreshed = refreshConfigurationAttention(plan.projects, plan.series, path => plannedKind(path) === 'folder', plannedKind);
		// A claimed Knowledge ledger or relationship collection moving with its owner journals the settings move projection.
		const journalKnowledge = !!plan.knowledgeTransitions?.length || !!plan.relationshipTransitions?.length;
		const nextSettings = { ...this.settings, projects: refreshed.projects, series: refreshed.series, activeProjectId: this.settings.activeProjectId,
			...plan.knowledgeClaims ? {knowledgeClaims: plan.knowledgeClaims} : {}, ...plan.relationshipClaims ? {relationshipClaims: plan.relationshipClaims} : {} };
		const stored = await this.loadData() as SagaSettings;
		if (journalKnowledge) {
			nextSettings.comments = (stored.comments ?? []).map(comment => ({ ...comment }));
			migrateCommentProjects(nextSettings.comments, refreshed.projects);
		}
		const { before, after } = journalKnowledge ? planMoveSettings(stored, nextSettings)
			: { before: JSON.stringify(stored), after: JSON.stringify(nextSettings) };
		this.historyConfigurationMoving = true;
		this.historyConfigurationStale = false;
		for (const move of [...plan.moves, ...plan.historyTransitions ?? [], ...[...plan.knowledgeTransitions ?? [], ...plan.relationshipTransitions ?? []].map(t => ({from:t.before.folder, to:t.after.folder}))]) {
			this.historyConfigurationRenames.add(`${move.from}\0${move.to}`); this.historyConfigurationRenames.add(`${move.to}\0${move.from}`);
		}
		try {
			await this.loreHistory.configurationTransition(() => this.maps.configurationTransition(() => applyPlanningConfigurationTransition(this.app.vault, plan, async () => {
				this.assertValidConfiguration(plan.projects, plan.series);
				if (journalKnowledge) {
					this.loreHistory.changed();
					await this.knowledge.writeConfiguration(JSON.parse(after) as Record<string, unknown>, before);
					this.notifyProjectConfigurationSaved();
				} else await this.persistProjectConfiguration(plan.projects, this.settings.activeProjectId, plan.series, undefined, undefined, undefined, plan.knowledgeClaims, plan.relationshipClaims);
			}, { before, after, read: expected => journalKnowledge ? this.knowledge.readConfiguration(expected) : this.loadData(),
				write: (data, expected) => journalKnowledge ? this.knowledge.writeConfiguration(data as Record<string, unknown>, expected) : this.saveData(data),
				knowledgeJournal: (folder, journal, io, guard) => this.knowledge.recovery.execute(folder, journal, io, guard),
				relationshipJournal: (folder, journal, io, guard) => this.relationships.recovery.execute(folder, journal, io, guard), current: () => !this.unloading && !this.historyConfigurationStale }),
			mapsConfigurationPaths({ projects: this.settings.projects, series: this.settings.series }, plan, plan.mapsTransitions)));
		} catch (error) {
			// Runtime configuration follows a verified durable rollback only. A conflict
			// retains the durable journal and current files for explicit repair.
			if (journalKnowledge) this.notifyProjectConfigurationSaved();
			else if (JSON.stringify(await this.loadData()) === before) {
				const pending = this.settings.knowledgePending;
				this.settings = beforeSettings;
				if (pending) this.settings.knowledgePending = pending; else delete this.settings.knowledgePending;
				this.activeRoot = this.resolveActiveManuscriptRoot();
				if (this.loreIndexStarted) void this.loreIndex.configure(this.settings);
			}
			throw error;
		} finally { this.historyConfigurationMoving = false; this.historyConfigurationRenames.clear(); }
		await ensurePrimaryPlanningCanvases(this.app.vault, this.settings.projects, this.settings.series,
			updated => this.persistProjectConfiguration(updated, this.settings.activeProjectId));
	}

	private assertValidConfiguration(projects: SagaProject[], series: SagaSeries[]): void {
		const issue = this.projectConfigurationIssues(projects, series)[0];
		if (issue) throw new Error(issue.message);
	}

	private assertEffectiveLoreReady(projects: SagaProject[], series: SagaSeries[], projectId: string): void {
		const scope = resolveEffectiveLoreScope({ projects, series }, projectId, path => this.vaultPathKind(path));
		if (scope.status !== 'ready') throw new Error(scope.message ?? 'Choose a valid effective lore root before changing Series membership.');
	}

	private configuredRootAvailabilityMayChange(file: TAbstractFile): boolean {
		const path = configuredPathKey(file.path).toLocaleLowerCase();
		const projectPathMatches = this.settings.projects.some(project => {
			const roots = [project.manuscriptRoot, project.standaloneLoreRoot,
				project.standalonePlanningRoot, project.planningCanvas].filter((root): root is string => !!root);
			if (roots.some(root => configuredPathKey(root).toLocaleLowerCase() === path)) return true;
			if (file instanceof TFolder && roots.some(root => configuredPathsOverlap(root, file.path))) return true;
			const manuscript = normalizeConfiguredRoot(project.manuscriptRoot);
			return !!manuscript && (['Snapshots', 'Trash'] as const).some(name => {
				const folderName = project[OPERATIONAL_FOLDER_FIELD[name]];
				return [operationalParentPath(manuscript, name), ...folderName ? [projectOperationalPath(manuscript, name, folderName)] : []]
					.some(operational => configuredPathKey(operational).toLocaleLowerCase() === path);
			});
		});
		return projectPathMatches || this.settings.series.some(record => {
			const roots = [record.loreRoot, record.planningRoot].map(normalizeConfiguredRoot).filter((root): root is string => !!root);
			return roots.some(root => configuredPathKey(root).toLocaleLowerCase() === path
				|| (file instanceof TFolder && configuredPathsOverlap(root, file.path)));
		});
	}

	get isUnloading(): boolean { return this.unloading; }
	/**
	 * Manuscript restructuring runs behind queued project and configuration transitions and returns its result.
	 * Snapshot operations share the queue but change no settings, so they pass `notifySettings: false`.
	 */
	public runProjectBarrier<T>(action: () => Promise<T>, notifySettings = true): Promise<T> {
		const box: { done: boolean; value?: T } = { done: false };
		return this.queueProjectTransition(async () => { box.value = await action(); box.done = true; }, notifySettings).then(() => {
			if (!box.done) throw new Error('Saga is unloading.');
			return box.value as T;
		});
	}

	private queueProjectTransition(operation: () => Promise<void>, notifySettings = true): Promise<void> {
		const run = async () => {
			if (this.unloading) return;
			try { await operation(); }
			finally {
				if (notifySettings) {
					this.loreLinker?.configure();
					for (const listener of [...this.projectSettingsListeners]) {
						try { listener(); } catch (error) { console.error('[Saga] Project settings listener failed:', error); }
					}
				}
			}
		};
		const transition = this.projectTransition.then(run, run);
		this.projectTransition = transition.catch(() => {});
		return transition;
	}

	public async recoverKnowledgeConfiguration(journal: import('./lore/history/storage/lore-history-transaction').HistoryJournal,
		action: (guard: () => boolean) => Promise<void>) {
		const moves = journal.participants.filter(p => p.kind === 'rename');
		this.historyConfigurationMoving = true;
		this.historyConfigurationStale = false;
		try {
			for (const move of moves) {
				this.historyConfigurationRenames.add(move.path + '\0' + move.to);
				this.historyConfigurationRenames.add(move.to + '\0' + move.path);
			}
			const paths = journal.participants.flatMap(p => p.kind === 'rename' ? [p.path,p.to] : p.kind === 'file' ? [p.path] : []);
			await this.loreHistory.configurationTransition(() => this.maps.configurationTransition(() => action(() => !this.unloading && !this.historyConfigurationStale),paths));
		} finally { this.historyConfigurationMoving = false; this.historyConfigurationRenames.clear(); }
	}
	/** Owner IDs that a dormant Knowledge ledger or relationship collection still claims; a new owner never reuses them. */
	private retainedKnowledgeOwnerIds(kind: 'project' | 'series') {
		return [this.settings.knowledgeClaims, this.settings.relationshipClaims].flatMap(claims => Array.isArray(claims)
			? (claims as { owner?: { kind?: string; id: string } }[]).filter(c => c?.owner?.kind === kind).map(c => c.owner!.id) : []);
	}

	private assertKnowledgeConfigurationAvailable(projects: SagaProject[], series: SagaSeries[]) {
		for (const pending of [...this.settings.knowledgePending ?? [], ...this.settings.relationshipPending ?? []]) for (const owner of [pending.owner, pending.resultOwner]) {
			const before = owner.kind === 'series' ? this.settings.series.find(r => r.id === owner.id) : this.settings.projects.find(p => p.id === owner.id);
			const after = owner.kind === 'series' ? series.find(r => r.id === owner.id) : projects.find(p => p.id === owner.id);
			if (JSON.stringify(before) !== JSON.stringify(after) || owner.kind === 'series'
				&& JSON.stringify(this.settings.projects.filter(p => p.seriesId === owner.id)) !== JSON.stringify(projects.filter(p => p.seriesId === owner.id)))
				throw new Error('Review pending ' + (this.settings.knowledgePending?.includes(pending) ? 'Knowledge' : 'Relationships') + ' operation ' + pending.operationId + ' before changing its owner.');
		}
	}

	private async persistProjectConfiguration(projects: SagaProject[], activeProjectId: string | null, series: SagaSeries[] = this.settings.series,
		calendarArchive: unknown = this.settings.calendarArchive, comments: StoredComment[] = this.settings.comments,
		revision: RevisionStored = { passes: this.settings.revisionPasses, completion: this.settings.revisionCompletion },
		claims = this.settings.knowledgeClaims, relationshipClaims = this.settings.relationshipClaims): Promise<void> {
		if (!this.historyConfigurationMoving) {
			this.assertKnowledgeConfigurationAvailable(projects, series);
			if (claims === this.settings.knowledgeClaims && planKnowledgeTransitions(this.settings, {projects, series}).length)
				throw new Error('Move claimed Knowledge through the Planning configuration transition.');
			if (relationshipClaims === this.settings.relationshipClaims && planRelationshipTransitions(this.settings, {projects, series}).length)
				throw new Error('Move claimed Relationships through the Planning configuration transition.');
		}
		if (!this.historyConfigurationMoving && planHistoryTransitions(this.settings, { projects, series }, path => this.vaultPathKind(path), root => this.planningChildFolderNames(root)).length)
			throw new Error('History ownership must change through the journaled Planning configuration transition.');
		this.loreHistory?.changed();
		const refreshed = refreshConfigurationAttention(projects, series, path => this.folderExists(path), path => this.vaultPathKind(path));
		// Comments on notes inside a newly configured manuscript root attach to that book.
		const attached = [...comments];
		migrateCommentProjects(attached, refreshed.projects);
		const next: SagaSettings = { ...this.settings, projects: refreshed.projects, series: refreshed.series, activeProjectId, comments: attached, ...claims ? {knowledgeClaims: claims} : {},
			...relationshipClaims ? {relationshipClaims} : {} };
		if (revision.passes === undefined) delete next.revisionPasses; else next.revisionPasses = revision.passes;
		if (revision.completion === undefined) delete next.revisionCompletion; else next.revisionCompletion = revision.completion;
		if (calendarArchive === undefined) delete next.calendarArchive;
		else next.calendarArchive = calendarArchive;
		this.invalidateChangedLinkScope(next);
		await saveConfigurationSnapshot(next, () => this.loadData(), data => this.saveData(data));
		this.settings = next;
		this.notifyProjectConfigurationSaved();
	}

	invalidateChangedLinkScope(next: Pick<SagaSettings, 'projects' | 'series' | 'activeProjectId'>) {
		const linkScope = (state: Pick<SagaSettings, 'projects' | 'series' | 'activeProjectId'>) => JSON.stringify([state.activeProjectId,
			state.projects.map(project => [project.id, project.manuscriptRoot, project.standaloneLoreRoot, project.seriesId, project.automaticLoreLinking]),
			state.series.map(record => [record.id, record.loreRoot])]);
		if (linkScope(next) !== linkScope(this.settings)) this.loreLinker?.invalidate();
	}

	notifyProjectConfigurationSaved() {
		// Once settings are durable, a UI consumer must not make a Canvas move roll back.
		const notify = (name: string, action: () => void): void => {
			try { action(); }
			catch (error) { console.error(`[Saga] Could not refresh ${name} after saving project configuration:`, error); }
		};
		notify('active manuscript root', () => { this.activeRoot = this.resolveActiveManuscriptRoot(); });
		notify('lore index', () => {
			if (this.loreIndex && this.loreIndexStarted) void this.loreIndex.configure(this.settings)
				.catch(error => console.error('[Saga] Could not refresh lore index after saving project configuration:', error));
		});
		notify('lore linker', () => this.loreLinker?.configure());
		notify('Planning Canvas', () => this.planning?.refresh());
		notify('Settings views', () => window.dispatchEvent(new CustomEvent(PROJECT_CONFIGURATION_CHANGED_EVENT)));
	}

	private transitionActiveProject(commit: () => Promise<void>): Promise<void> {
		return transitionActiveProjectWorkingSet(this.getActiveManuscriptRoot(), commit, () => this.getActiveManuscriptRoot(), {
			flush: root => this.documents.flushWithin(root),
			cancelBinderDrag: () => window.dispatchEvent(new CustomEvent('saga-active-project-changing')),
			clearWorkingSet: () => clearActiveProjectWorkingSet(),
			clearTransientSelections: () => {
				this.comments.clearTransient();
				this.activeEchoHighlightWord = null;
			},
			setTarget: root => targetFolderPath.set(root),
			refreshConsumers: () => {
				this.analysis.activate(this.analysis.activeLeaf);
				this.analysis.refreshDecorations();
			},
		});
	}

	private queueConfiguredRootRename(newPath: string, oldPath: string): void {
		if (!oldPath || newPath === oldPath) return;
		const roots = [...this.settings.projects.flatMap(project => [project.manuscriptRoot, project.standaloneLoreRoot]),
			...this.settings.series.flatMap(record => [record.loreRoot])].filter((path): path is string => !!path);
		if (roots.some(root => configuredPathContains(oldPath, root))) this.loreLinker?.invalidate();
		this.pendingProjectRenames.push({ oldPath, newPath });
		window.clearTimeout(this.projectRenameTimer);
		this.projectRenameTimer = window.setTimeout(() => {
			this.projectRenameTimer = undefined;
			void this.queueProjectTransition(() => this.flushConfiguredRootRenames());
		}, 0);
	}

	private async flushConfiguredRootRenames(): Promise<void> {
		const renames = this.pendingProjectRenames.splice(0);
		if (!renames.length || this.unloading) return;
		const nativeKnowledge = this.pendingKnowledgeRenames.splice(0), previous = this.settings;
		const historyRenames = this.pendingHistoryRenames.splice(0);
		if (historyRenames.length) {
			const identity = JSON.stringify([this.settings.activeProjectId, this.settings.projects, this.settings.series]);
			try { await maintainHistoryReferenceBatch(this.app.vault, historyRenames, configuredHistoryOwners(this.settings), this.settings.projects, identity,
				() => !this.unloading && JSON.stringify([this.settings.activeProjectId, this.settings.projects, this.settings.series]) === identity); }
			catch (error) { new Notice(error instanceof Error ? error.message : 'History references need repair.'); }
		}
		const manuscripts = migrateConfiguredManuscriptRoots(this.settings.projects, renames);
		const migrated = migrateConfiguredPlanningPaths(manuscripts, this.settings.series, renames);
		const refreshed = refreshConfigurationAttention(migrated.projects, migrated.series, path => this.folderExists(path), path => this.vaultPathKind(path));
		let claims = this.settings.knowledgeClaims, relationshipClaims = this.settings.relationshipClaims;
		try { claims = await verifiedRenamedClaims(this.app.vault, claims, nativeKnowledge); }
		catch (error) { new Notice(error instanceof Error ? error.message : 'Knowledge locators need repair.'); }
		try { relationshipClaims = await verifiedRenamedRelationshipClaims(this.app.vault, relationshipClaims, nativeKnowledge); }
		catch (error) { new Notice(error instanceof Error ? error.message : 'Relationships locators need repair.'); }
		// Native renames can continue while History reads or the locator is being verified.
		// Resolve the full path chain together before publishing any Knowledge/configuration change.
		if (nativeKnowledge.length && this.pendingProjectRenames.length) {
			this.pendingProjectRenames.unshift(...renames);
			this.pendingKnowledgeRenames.unshift(...nativeKnowledge);
			return;
		}
		if (claims !== this.settings.knowledgeClaims || relationshipClaims !== this.settings.relationshipClaims || manuscripts !== this.settings.projects || migrated.projects !== manuscripts || migrated.series !== this.settings.series
			|| refreshed.projects.some((project, index) => project.needsAttention !== this.settings.projects[index]?.needsAttention)
			|| refreshed.series.some((record, index) => record.needsAttention !== this.settings.series[index]?.needsAttention)) {
			await this.persistProjectConfiguration(refreshed.projects, this.settings.activeProjectId, refreshed.series, undefined, undefined, undefined, claims, relationshipClaims);
		}
		try { await maintainKnowledgeReferences(this.app.vault, previous, this.settings, nativeKnowledge,
			owner => !this.unloading && !this.knowledge.pendingFor(owner), () => this.pendingKnowledgeRenames); }
		catch (error) { new Notice(error instanceof Error ? error.message : 'Knowledge references need repair.'); }
		try { await maintainRelationshipReferences(this.app.vault, previous, this.settings, nativeKnowledge,
			owner => !this.unloading && !this.relationships.pendingFor(owner), () => this.pendingKnowledgeRenames); }
		catch (error) { new Notice(error instanceof Error ? error.message : 'Relationship references need repair.'); }
		const afterRoot = this.getActiveManuscriptRoot();
		if (!afterRoot) clearActiveProjectWorkingSet();
		else targetFolderPath.set(afterRoot);
		this.analysis.refreshDecorations();
	}

	private async refreshProjectReadiness(): Promise<void> {
		if (this.unloading) return;
		const refreshed = refreshConfigurationAttention(this.settings.projects, this.settings.series, path => this.folderExists(path), path => this.vaultPathKind(path));
		const changed = refreshed.projects.some((project, index) => project.needsAttention !== this.settings.projects[index]?.needsAttention)
			|| refreshed.series.some((record, index) => record.needsAttention !== this.settings.series[index]?.needsAttention);
		if (changed) await this.persistProjectConfiguration(refreshed.projects, this.settings.activeProjectId, refreshed.series);
		else this.activeRoot = this.resolveActiveManuscriptRoot();
		const root = this.getActiveManuscriptRoot();
		if (!root && this.settings.activeProjectId) clearActiveProjectWorkingSet();
		else if (root) targetFolderPath.set(root);
	}
	/** Behind queued transitions, including one raised by an externally created root, re-derive root readiness once. */
	public settleProjectReadiness(): Promise<void> {
		return this.queueProjectTransition(() => this.refreshProjectReadiness());
	}
	async saveCommentData() { await this.saveData(this.settings); }
	async saveStatusData() { await this.saveData(this.settings); }
	public scheduleBinderStateSave(): void {
		window.clearTimeout(this.binderStateSaveTimer);
		this.binderStateSaveTimer = window.setTimeout(() => {
			this.binderStateSaveTimer = undefined;
			void this.saveData(this.settings);
		}, 150);
	}
	/** Opens (or reveals) the on-demand Scene overview of the active project; offered from the Binder's project card. */
	public openSceneOverview(editGoalFor?: string): Promise<void> { return openSceneOverview(this.app.workspace, editGoalFor); }
	/** Opens (or reveals) the on-demand Chapter overview of the active project. */
	public openChapterOverview(): Promise<void> { return openChapterOverview(this.app.workspace); }
	/** The Snapshots workspace of the active book, optionally pre-scoped to Binder items. */
	public openSnapshots(paths: string[] = []): Promise<void> { return openSnapshots(this, paths); }
	/** Opens (or reveals) the Knowledge workspace of the active project, optionally focused on an item or storyline. */
	public openKnowledge(focus?: KnowledgeFocus): Promise<void> { return openKnowledge(this.app.workspace, focus); }
	/** Opens (or reveals) the Relationships workspace, focused on a Lore note when one is given. */
	public openRelationships(focus?: string, point?: WorkspacePoint): Promise<void> { return openRelationships(this.app.workspace, focus, point); }
	private knowledgeTimelineHost() {
		return { plugin: this, links: this.knowledgeTimelineLinks, selectEvent: (path: string, scope: TimelineScope) => { void this.toggleTimelineEventPanel(path, scope); },
			selectedEvent: () => this.selectedTimelineEvent(),
			subscribeSelection: (listener: () => void) => { this.timelineSelectionListeners.add(listener); return () => { this.timelineSelectionListeners.delete(listener); }; } };
	}
	/** **Show on Timeline**: the item in the Knowledge view of the Series or the project Timeline Base. */
	public showKnowledgeOnTimeline(itemId: string, seriesScope: boolean): Promise<void> { return showKnowledgeOnTimeline(this.knowledgeTimelineHost(), itemId, seriesScope); }
	/** Opens (or reveals) the Beat Sheet of the active project, at a canonical card's beat when given. */
	public openBeatSheet(nodeId?: string, beat?: Parameters<typeof openBeatSheet>[2]): Promise<void> {
		return openBeatSheet(this.app.workspace, nodeId, beat);
	}
	public notifyStatusesChanged(paths?: string | string[]) { window.dispatchEvent(new CustomEvent('scene-statuses-changed', { detail: paths })); }
	private migrateBinderCollapsedPaths(newPath: string, oldPath: string): void {
		const migrated = migrateCollapsedFolderPaths(this.settings.collapsedFolders, oldPath, newPath);
		if (migrated === this.settings.collapsedFolders) return;
		this.settings.collapsedFolders = migrated;
		this.scheduleBinderStateSave();
	}
	private moveFolderGoals(from: string, to: string | null): void {
		void this.queueProjectTransition(async () => {
			const goals = migrateItemPaths(this.settings.folderWordGoals, from, to);
			if (goals === this.settings.folderWordGoals) return;
			this.settings.folderWordGoals = goals;
			window.dispatchEvent(new Event(MANUSCRIPT_GOALS_CHANGED));
			await this.saveData(this.settings);
		}, false).catch(error => new Notice(`Could not save folder goal paths: ${String(error)}`));
	}

	public setManuscriptGoal(projectId: string, root: string, folder: TFolder | null, path: string | null,
		expected: number | null, goal: number | null): Promise<void> {
		return this.queueProjectTransition(async () => {
			const project = this.getActiveProject();
			if (project?.id !== projectId || this.getActiveManuscriptRoot() !== root
				|| path !== null && (path === root || !folder || folder.path !== path
					|| this.app.vault.getAbstractFileByPath(path) !== folder || !this.isPathInActiveManuscript(path)))
				throw new Error('The manuscript or folder changed. Reopen the goal to edit it.');
			const current = path === null ? project.manuscriptWordGoal : this.settings.folderWordGoals[path];
			if (manuscriptGoal(current) !== expected) throw new Error('This goal changed. Reopen it to see the saved value.');
			if (goal !== null && manuscriptGoal(goal) === null) throw new Error('Invalid manuscript word goal.');
			if (path === null) {
				const projects = this.settings.projects.map(item => item.id === projectId ? { ...item, manuscriptWordGoal: goal ?? undefined } : item);
				await saveConfigurationSnapshot({ ...this.settings, projects }, () => this.loadData(), data => this.saveData(data));
				this.settings.projects = projects;
			} else {
				const goals = { ...this.settings.folderWordGoals, [path]: goal ?? 0 };
				if (goal === null) delete goals[path];
				await saveConfigurationSnapshot({ ...this.settings, folderWordGoals: goals }, () => this.loadData(), data => this.saveData(data));
				this.settings.folderWordGoals = goals;
			}
			window.dispatchEvent(new Event(MANUSCRIPT_GOALS_CHANGED));
		}, false);
	}

	/** Whether a Binder item is cut from the manuscript, directly or through a folder above it. */
	public isManuscriptCut(path: string): boolean {
		// Called for every scene while Chapters are numbered: with no marks (the usual case) answer without walking the path.
		const marks = this.settings.excludedManuscriptPaths;
		for (const _ in marks) return isCutPath(marks, path);
		return false;
	}
	/** A predicate over the current marks, for one derivation pass. */
	public manuscriptCutPredicate(): (path: string) => boolean { return cutPredicate(this.settings.excludedManuscriptPaths); }

	/** An explicit Chapter choice in Event Details replaces the Chapter remembered while it has no number, and a number still to be written. */
	public forgetCutChapterEvent(eventPath: string): Promise<void> {
		return this.runProjectBarrier(async () => {
			const record = this.settings.cutChapterEvents, pending = this.settings.pendingEventChapters;
			if (record[eventPath] === undefined && pending[eventPath] === undefined) return;
			const next = { ...record }, waiting = { ...pending };
			delete next[eventPath];
			delete waiting[eventPath];
			this.settings.cutChapterEvents = next;
			this.settings.pendingEventChapters = waiting;
			try { await this.saveData(this.settings); }
			catch (error) { this.settings.cutChapterEvents = record; this.settings.pendingEventChapters = pending; throw error; }
			this.notifyManuscriptExclusionChanged();
		}, false);
	}

	/**
	 * Cut markers for Timeline Events: a scene cut on its own, or a scene of a cut Chapter (a folder that is cut or
	 * whose scenes are all cut; a manuscript root is never a Chapter), plus Chapter-only Events remembered for a cut
	 * Chapter. Null while nothing is cut, so the Timeline does no extra work.
	 */
	public timelineCutContext(): TimelineCutContext | null {
		const marks = this.settings.excludedManuscriptPaths, record = this.settings.cutChapterEvents;
		if (!Object.keys(marks).length && !Object.keys(record).length) return null;
		const roots = new Set(this.settings.projects.flatMap(project => { const root = normalizeConfiguredRoot(project.manuscriptRoot); return root ? [configuredPathKey(root)] : []; }));
		const cut = cutPredicate(marks);
		return {
			scene: path => {
				if (!cut(path)) return null;
				const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
				if (!folder || roots.has(folder)) return { kind: 'scene', folder: null };
				const item = this.app.vault.getAbstractFileByPath(folder);
				const own = item instanceof TFolder ? item.children.flatMap(child => child instanceof TFile && child.extension.toLowerCase() === 'md' ? [child.path] : []) : [path];
				return isCutChapter(cut, folder, own) ? { kind: 'chapter', folder } : { kind: 'scene', folder: null };
			},
			// A remembered Chapter can also be empty or in Trash; only a cut one carries the marker.
			chapterOf: eventPath => { const folder = record[eventPath]; return folder && isCutChapter(cut, folder, this.ownScenePaths(folder)) ? folder : null; },
		};
	}
	private ownScenePaths(folder: string): string[] {
		const item = this.app.vault.getAbstractFileByPath(folder);
		return item instanceof TFolder ? item.children.flatMap(child => child instanceof TFile && child.extension.toLowerCase() === 'md' ? [child.path] : []) : [];
	}

	/** Why a Chapter-only Event has no Chapter although Saga remembers one that isn't cut, or null. */
	public eventChapterWaiting(eventPath: string, root: string | null): string | null {
		const folder = this.settings.cutChapterEvents[eventPath];
		if (!folder || root === null) return null;
		const title = binderCoreTitle(folder.slice(folder.lastIndexOf('/') + 1), true);
		if (!inManuscriptFolder(root, folder) || !(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) return `Was in ${title}, which isn't in the manuscript now.`;
		return this.ownScenePaths(folder).length ? null : `Was in ${title}, which has no scenes now.`;
	}

	/**
	 * Cut Binder items from the active manuscript (`cut: true`) or return them. The manuscript root and paths
	 * outside it are never marked. When the list of active Chapters changes, stored Event Chapters are remapped in a
	 * journaled, recoverable plan that never replaces the restructuring Undo (Events whose Chapter is cut are
	 * confirmed first); otherwise the marks are one settings save. Consumers refresh on `MANUSCRIPT_EXCLUSION_CHANGED`.
	 */
	public async setManuscriptCut(paths: readonly string[], cut: boolean): Promise<void> {
		// The remapping below reads stored Chapters as they are numbered now.
		const owner = this.getActiveProject();
		if (owner) await this.eventChapters?.requireSettled(owner.id);
		const prepare = async () => {
			const project = this.getActiveProject(), root = this.getActiveManuscriptRoot();
			if (!project || root === null) throw new Error('Choose a project with a manuscript folder first.');
			const eligible = paths.filter(path => path && configuredPathKey(path) !== configuredPathKey(root) && this.isPathInActiveManuscript(path));
			const before = this.settings.excludedManuscriptPaths;
			const after = withManuscriptCut(before, eligible, cut, root);
			if (after === before) return null;
			const scenes = manuscriptScenePaths(this.app, root), record = this.settings.cutChapterEvents;
			const chaptersBefore = activeChapterFolders(root, scenes, before), chaptersAfter = activeChapterFolders(root, scenes, after);
			// Event notes are read only when a stored Chapter could change: a remembered Chapter returning changes the list too.
			const events = JSON.stringify(chaptersBefore) !== JSON.stringify(chaptersAfter) ? await this.cutEventNotes(project.id) : [];
			const manuscript = timelineManuscript(root, scenes, cutPredicate(after));
			const resolve = (target: string, source: string) => this.app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null;
			const plan = planCutChapterEvents({ root, scenes, before, after, record, events: events.map(event => ({ path: event.path, raw: event.raw })),
				sceneChapter: (values, event) => eventSceneChapter(values, event, manuscript, resolve) });
			return { project, root, eligible, before, after, plan, unsaved: new Set(events.filter(event => event.unsaved).map(event => event.path)) };
		};
		const first = await prepare();
		if (!first) return;
		if (first.plan.detached.length) {
			const count = first.plan.detached.length, events = count === 1 ? 'Timeline Event belongs' : 'Timeline Events belong';
			const confirmed = await confirmAction(this.app, cut ? 'Cut from manuscript?' : 'Return to manuscript?',
				`${count} ${events} to a Chapter that will have no number while it is cut. Their Chapter property is left empty, `
				+ 'and Saga remembers the Chapter and writes its number back when it returns.', cut ? 'Cut' : 'Return');
			if (!confirmed) return;
		}
		const unresolved = await this.runProjectBarrier(async () => {
			const current = await prepare();
			if (!current) return [];
			const { project, root, eligible, before, after, plan } = current;
			if (JSON.stringify(plan.detached) !== JSON.stringify(first.plan.detached))
				throw new Error('The manuscript or its Timeline Events changed. Try again.');
			const changedEvents = plan.documents.find(document => current.unsaved.has(document.path));
			if (changedEvents) throw new Error(`${changedEvents.path} has unsaved changes. Let it save, then try again.`);
			const record = this.settings.cutChapterEvents;
			if (!plan.documents.length) {
				this.settings.excludedManuscriptPaths = after;
				this.settings.cutChapterEvents = plan.record;
				try { await this.saveData(this.settings); }
				catch (error) { this.settings.excludedManuscriptPaths = before; this.settings.cutChapterEvents = record; throw error; }
				this.notifyManuscriptExclusionChanged(eligible);
				return plan.unresolved;
			}
			const count = eligible.length === 1 ? 'one item' : `${eligible.length} items`;
			await this.restructuring.runSupporting({ version: 1, token: crypto.randomUUID(), projectId: project.id, root, seriesId: project.seriesId ?? null,
				operation: 'manuscript-cut', description: cut ? `Cut ${count} from the manuscript` : `Return ${count} to the manuscript`, undoable: false,
				steps: [...plan.documents.map(document => ({ kind: 'document' as const, path: document.path, before: document.before, after: document.after })),
					{ kind: 'records', path: SETTINGS_RECORD, before: JSON.stringify({ excludedManuscriptPaths: before, cutChapterEvents: record }),
						after: JSON.stringify({ excludedManuscriptPaths: after, cutChapterEvents: plan.record }) }] });
			return plan.unresolved;
		}, false);
		if (unresolved.length) new Notice(`Their Chapter returned, but ${unresolved.length === 1 ? 'this Timeline Event was' : 'these Timeline Events were'} given another Chapter meanwhile, `
			+ `so ${unresolved.length === 1 ? 'it was' : 'they were'} left as ${unresolved.length === 1 ? 'it is' : 'they are'}:\n${unresolved.join('\n')}`, 15000);
	}

	/** The project's Timeline Event notes as stored, and whether an editor holds unsaved text for one. */
	private async cutEventNotes(projectId: string): Promise<{ path: string; raw: string; unsaved: boolean }[]> {
		const scope = this.getEffectiveTimelineScope(projectId);
		if (scope.status !== 'ready' || !scope.folder) return [];
		const folder = this.app.vault.getAbstractFileByPath(`${scope.folder}/${TIMELINE_EVENTS_FOLDER}`);
		if (!(folder instanceof TFolder)) return [];
		const notes = [];
		for (const file of folder.children) {
			if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') continue;
			const snapshot = await this.loreLinker.documents.snapshot(file);
			notes.push({ path: file.path, raw: snapshot.stored, unsaved: snapshot.content.replace(/\r\n?/gu, '\n') !== snapshot.stored.replace(/\r\n?/gu, '\n') });
		}
		return notes;
	}
	public notifyManuscriptExclusionChanged(paths?: readonly string[]): void {
		window.dispatchEvent(new CustomEvent(MANUSCRIPT_EXCLUSION_CHANGED, { detail: paths }));
	}
	/** Marks and the cut Chapter record follow renames and moves (into and out of Saga Trash included), like statuses. */
	private migrateExclusionPaths(oldPath: string, newPath: string | null): boolean {
		const next = migrateItemPaths(this.settings.excludedManuscriptPaths, oldPath, newPath);
		const events = migrateCutChapterEvents(this.settings.cutChapterEvents, oldPath, newPath);
		const pending = migrateItemPaths(this.settings.pendingEventChapters, oldPath, newPath);
		const pendingChanged = pending !== this.settings.pendingEventChapters;
		this.settings.pendingEventChapters = pending;
		if (next === this.settings.excludedManuscriptPaths && events === this.settings.cutChapterEvents) return pendingChanged;
		this.settings.excludedManuscriptPaths = next;
		this.settings.cutChapterEvents = events;
		this.notifyManuscriptExclusionChanged(newPath === null ? [oldPath] : [oldPath, newPath]);
		return true;
	}

	private migrateStatusPaths(file: TAbstractFile, oldPath: string): void {
		if (!oldPath || oldPath === file.path) return;
		if (file instanceof TFolder) this.moveFolderGoals(oldPath, file.path);
		if (this.migrateExclusionPaths(oldPath, file.path)) this.scheduleStatusMigrationSave();
		const moved = itemPathsUnder(this.settings.itemStatuses, oldPath);
		if (moved.length) {
			const changedPaths: string[] = [];
			for (const [path, statuses] of moved) {
				const newPath = file.path + path.slice(oldPath.length);
				delete this.settings.itemStatuses[path];
				this.settings.itemStatuses[newPath] = statuses;
				changedPaths.push(path, newPath);
			}
			this.scheduleStatusMigrationSave();
			this.notifyStatusesChanged(changedPaths);
		}
	}
	private scheduleStatusMigrationSave(): void {
		window.clearTimeout(this.statusMigrationSaveTimer);
		this.statusMigrationSaveTimer = window.setTimeout(() => {
			this.statusMigrationSaveTimer = undefined;
			void this.saveStatusData();
		}, 200);
	}
	onunload() {
		sessionDrafts.clear();
		this.scrivenerImport.dispose();
		// Before editors and scene sessions go: open observation windows are recorded and appended.
		this.writingHistory?.dispose();
		void this.writingHistory?.store.dispose();
		this.historyUI?.dispose();
		this.harperCompatibility?.dispose();
		this.mapsJourneys?.dispose();
		this.mapsFollow?.dispose();
		this.maps?.dispose();
		this.planning?.dispose();
		this.internalLinks?.dispose();
		this.linkWording?.dispose();
		this.loreLinker?.dispose();
		this.unloading = true;
		this.loreImageMigrations?.dispose();
		this.loreScopeControl?.dispose();
		this.manuscriptOrder?.dispose();
		this.manuscriptFrontmatter?.dispose();
		this.loreFileExplorer?.dispose();
		this.loreIndex?.dispose();
		this.lookupSessionQueries = {};
		window.clearTimeout(this.projectRenameTimer);
		this.projectRenameTimer = undefined;
		this.pendingProjectRenames = []; this.pendingKnowledgeRenames = [];
		this.pendingHistoryRenames = [];
		this.historyConfigurationRenames.clear();
		if (this.statusMigrationSaveTimer !== undefined) {
			window.clearTimeout(this.statusMigrationSaveTimer);
			this.statusMigrationSaveTimer = undefined;
			void this.saveStatusData();
		}
		if (this.binderStateSaveTimer !== undefined) {
			window.clearTimeout(this.binderStateSaveTimer);
			this.binderStateSaveTimer = undefined;
			void this.saveData(this.settings);
		}
		this.unsubscribeSurface?.();
		this.unsubscribeSurface = undefined;
		this.clearWorkspaceUi();
		this.setActivePanel(null);
		// Leaves are not detached here (Obsidian guideline): the host has already closed
		// every Saga view before onunload, detaches them itself when the user disables the
		// plugin, and keeps them in place across an update or reload.
		cancelAtlasDownloads(); reopenAtlasLocalStore();
		releaseAtlasRenderer();
        this.analysis.dispose();
		this.comments.dispose();
        this.documents.dispose();
        this.snapshots.dispose();
        this.writingRails?.dispose();
		// Last: undoes every window's body classes, presentation properties and lore-interaction listeners.
		this.windowDocuments?.dispose();
    }
	public refreshEditor() { this.analysis.refreshDecorations(); }
}
