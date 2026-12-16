import { TFile, TFolder, type App, type CachedMetadata } from 'obsidian';
import type { EffectiveLoreIndex, LoreCandidate } from '../lore/lore-index';
import type { LoreHistoryStorage } from '../lore/history/storage/lore-history-storage';
import type { HistoryOwnerScope } from '../lore/history/storage/lore-history-owner';
import { HISTORY_EVENT_PROPERTY, HISTORY_PROPERTY } from '../lore/history/lore-history-model';
import { LORE_IMAGES_PROPERTY } from '../lore/images/lore-images';
import { loreAssociatedPropertiesFor } from '../lore/types/lore-associated-properties';
import { LOCATION_TYPE_ID, loreTypeResolver } from '../lore/types/lore-type-identity';
import { measureText } from '../manuscript/manuscript-metrics';
import type { MapsOwnerScope } from '../maps/storage/maps-owner';
import type { MapsStorage } from '../maps/storage/maps-storage';
import type { JourneyDistanceSummary } from '../maps/timeline/maps-journey-summary';
import type { PromiseCardProblem, PromiseRow } from '../planning/promises/planning-promises';
import type { BeatInventoryCounts } from '../planning/structure/beat-inventory';
import { validChapterFolderPath } from '../planning/planning-model';
import type { PlanningService } from '../planning/planning-service';
import { SCENE_FIELDS, sceneTension } from '../planning/scenes/planning-scene-fields';
import {
	configuredPathContains,
	effectiveLoreAssociatedProperties,
	effectiveLoreCatalog,
	effectiveLoreTypeProperties,
	effectiveTimelineCategories,
	type ProjectSettingsState,
} from '../core/projects';
import {
	chronologyStatistics,
	geographyStatistics,
	historyStatistics,
	loreStatistics,
	manuscriptCore,
	type ChronologyCalendarInput,
	type ChronologyStatistics,
	type GeographyStatistics,
	type HistoryNoteInput,
	type HistoryStatistics,
	type LocationInput,
	type LoreNoteInput,
	type LoreStatistics,
	type ManuscriptCore,
	type MapCoverageInput,
	type MapsCoverage,
	type PlotPointInput,
	type StatisticsSceneInput,
	type StorylineInput,
	type ThreadCardInput,
} from './project-statistics';
import { TIMELINE_EVENTS_FOLDER } from '../timeline/timeline-base';
import { timelineEventItems, timelineManuscript, timelineRef, type TimelineEventItem, type TimelineMode, type TimelineRef } from '../timeline/timeline-view-model';
import { get } from 'svelte/store';
import { folderCache, targetFolderPath } from '../core/store';
import { SceneWordCounter } from '../binder/binder-project-stats';
import { folderMeasuresScene } from '../manuscript/manuscript-exclusion';
import { manuscriptScenePaths } from '../timeline/events/timeline-event';
import { orderBinderPaths } from '../binder/binder-selection';
import { chronologyCalendar, chronologyCalendarView, type ChronologyCalendar, type ChronologyCalendarRequest, type TimelineCalendarOwner } from '../timeline/calendar/calendar-chronology';
import type { WritingHistoryStatisticsHost } from '../writing-history/writing-history-statistics';
import { SAGA_SCENE_ID_PROPERTY, validSceneId } from '../planning/scenes/planning-scene-identity';
import { revisionBookStatistics, type EffectivePasses, type RevisionBookStatistics, type RevisionScope, type SceneIdState, type StoredBook } from '../scene-overview/revision';

/** What Project statistics reads besides the vault: Saga's existing services and settings. */
export interface ProjectStatisticsHost {
	planning: PlanningService;
	loreIndex: EffectiveLoreIndex;
	maps: MapsStorage;
	loreHistory: LoreHistoryStorage;
	activeProjectId: () => string | null;
	settings: () => Pick<ProjectSettingsState, 'projects' | 'series' | 'activeProjectId'> & { folderWordGoals?: Readonly<Record<string, number>> };
	/** Project/Series settings transitions. */
	subscribe: (listener: () => void) => () => void;
	/** The active project's `<project folder>/Timeline`, or null. */
	timelineFolder: () => string | null;
	mapsOwner: () => MapsOwnerScope | null;
	/** Maps-owned journey distances for an owner's maps and Atlas; statistics never load map geometry themselves. */
	journeys?: (owner: MapsOwnerScope, projectId: string, mode: TimelineMode) => Promise<JourneyDistanceSummary>;
	historyOwner: () => HistoryOwnerScope | null;
	/** Shows a Chapter folder in the manuscript view, as the Binder does. */
	openChapter: (folder: string) => void;
	/** Writing History's records and goals (the Manuscript and Books pages' Writing activity panel). */
	writingHistory: WritingHistoryStatisticsHost;
	/** Whether a Binder item is cut from the manuscript: statistics describe the book, so they leave cut scenes out. */
	isCut?: (path: string) => boolean;
	/** Custom calendars: the owner's display-calendar request and choice changes. */
	calendar?: { request: (owner: TimelineCalendarOwner) => ChronologyCalendarRequest | null; subscribe: (listener: () => void) => () => void;
		/** Sets the owner's session display-calendar choice, as the Timeline's own choice does. */
		choose?: (owner: TimelineCalendarOwner, scaleKey: string) => void };
	/** Revision passes and completion records (the Manuscript and Books pages' Revision panels). */
	revision?: RevisionStatisticsHost;
}

export interface RevisionStatisticsHost {
	scope(projectId: string): RevisionScope | null;
	passes(scope: RevisionScope | null): EffectivePasses;
	book(projectId: string): StoredBook;
	subscribe(listener: () => void): () => void;
}

/** The scene-based statistics shared by every page. */
export interface StatisticsBase {
	projectId: string;
	manuscriptRoot: string;
	core: ManuscriptCore;
	wordGoals: { folder: string | null; goal: number; words: number }[];
	/** Every tracked scene path in manuscript order (unfiltered), for Chapter numbering of Timeline events. */
	allScenes: readonly string[];
	/** The known cast: explicitly assigned characters plus Character-typed Lore notes. */
	cast: readonly TimelineRef[];
	plotlines: readonly StorylineInput[];
	threads: readonly (StorylineInput & { resolved: boolean })[];
	lore: LoreStatistics;
	/** Catalog labels of the Character type (owner of `saga-characters`) and the Location identity, when configured. */
	characterType: string | null;
	locationType: string | null;
	/** Lore notes in the Lore root that don't apply to this book (neutral context, never "unused"). */
	otherLore: number;
	loreReady: boolean;
}

export interface StatisticsPlanning {
	beatCounts: BeatInventoryCounts | null;
	threadEvents: readonly ThreadCardInput[];
	plotPoints: readonly PlotPointInput[];
	plotPointConflicts: readonly string[];
	promises: readonly PromiseRow[];
	promiseProblems: readonly PromiseCardProblem[];
	resolved: ReadonlySet<string>;
	structure: string | null;
}

const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];

/**
 * Collects Project statistics inputs from existing authorities: Planning's tracked scenes and their shared
 * metrics cache, the metadata cache, the Lore index's captured content, Timeline event notes, Lore history
 * companions and the Maps summary catalog. Its own caches are disposable and validated (Lore word counts by
 * index revision, history by companion stat); nothing is written.
 */
export class ProjectStatisticsSource {
	private readonly extraGoalWords = new SceneWordCounter();
	private loreWords = new Map<string, { revision: number; words: number }>();
	private history = new Map<string, { mtime: number; size: number; note: HistoryNoteInput }>();

	constructor(private app: App, readonly host: ProjectStatisticsHost) {}

	dispose(): void { this.extraGoalWords.clear(); this.loreWords.clear(); this.history.clear(); }

	private resolve = (target: string, source: string): string | null => this.app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null;
	private cache(path: string): CachedMetadata | null {
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? this.app.metadataCache.getFileCache(file) : null;
	}
	private refs(value: unknown, source: string): TimelineRef[] {
		const refs = list(value).flatMap(item => timelineRef(item, source, this.resolve) ?? []);
		return refs.filter((ref, index) => refs.findIndex(other => other.key === ref.key) === index);
	}

	/** Scene keys that hold explicit Lore participation: POV, `saga-lore` and each Lore type's scene property. */
	assignmentKeys(projectId: string): string[] {
		return [SCENE_FIELDS.pov, SCENE_FIELDS.lore, ...effectiveLoreTypeProperties(this.host.settings(), projectId).map(entry => entry.property)];
	}

	/** One scene's metadata from the metadata cache; `storylines` are its Plotline/Thread identities. */
	sceneInput(path: string, metrics: StatisticsSceneInput['metrics'], assignmentKeys: readonly string[],
		storylines: { plotlines: readonly string[]; threads: readonly string[] }): StatisticsSceneInput {
		const cache = this.cache(path), frontmatter = cache?.frontmatter ?? {};
		const pov = this.refs(frontmatter[SCENE_FIELDS.pov], path)[0] ?? null;
		const assigned = this.refs(assignmentKeys.flatMap(key => list(frontmatter[key])), path);
		const mentionCounts: Record<string, number> = {};
		for (const link of cache?.links ?? []) {
			const target = this.resolve(link.link.split('#')[0] ?? '', path);
			if (target) mentionCounts[target] = (mentionCounts[target] ?? 0) + 1;
		}
		return { path, metrics, pov, characters: this.refs(frontmatter[SCENE_FIELDS.characters], path), assigned, mentions: Object.keys(mentionCounts), mentionCounts,
			plotlines: storylines.plotlines, threads: storylines.threads,
			summary: text(frontmatter[SCENE_FIELDS.summary]), goal: text(frontmatter[SCENE_FIELDS.goal]),
			conflict: text(frontmatter[SCENE_FIELDS.conflict]), outcome: text(frontmatter[SCENE_FIELDS.outcome]),
			tension: sceneTension(frontmatter[SCENE_FIELDS.tension]) };
	}

	/**
	 * The active Lore index's notes passing `include`, with resolved catalog types, word counts (cached by index
	 * content revision), images, history and associated properties. Empty unless the index is ready for `projectId`.
	 */
	loreNotes(projectId: string, include: (candidate: LoreCandidate) => boolean): { notes: LoreNoteInput[]; candidates: LoreCandidate[]; all: number; ready: boolean } {
		const { loreIndex } = this.host;
		const resolveType = loreTypeResolver(effectiveLoreCatalog(this.host.settings(), projectId));
		const ready = loreIndex.effectiveScope.status === 'ready' && loreIndex.effectiveScope.projectId === projectId;
		const all = ready ? loreIndex.all() : [];
		const notes: LoreNoteInput[] = [], candidates: LoreCandidate[] = [];
		for (const candidate of all) {
			if (!include(candidate)) continue;
			const resolved = resolveType(candidate.loreType);
			const revision = loreIndex.contentRevision(candidate.path) ?? -1;
			let words = this.loreWords.get(candidate.path);
			if (!words || words.revision !== revision) {
				words = { revision, words: measureText(loreIndex.content(candidate.path) ?? '').words };
				this.loreWords.set(candidate.path, words);
			}
			const frontmatter = this.cache(candidate.path)?.frontmatter ?? {};
			const properties: Record<string, string | null> = {};
			for (const [key, reading] of Object.entries(candidate.sagaProperties)) properties[key] = reading.value;
			notes.push({ path: candidate.path, title: candidate.title, type: resolved.label ?? candidate.loreType,
				words: words.words, images: list(frontmatter[LORE_IMAGES_PROPERTY]).filter(text).length,
				history: text(frontmatter[HISTORY_PROPERTY]), properties });
			candidates.push(candidate);
		}
		const live = new Set(all.map(candidate => candidate.path));
		for (const path of this.loreWords.keys()) if (!live.has(path)) this.loreWords.delete(path);
		return { notes, candidates, all: all.length, ready };
	}

	/**
	 * Revision progress of one book over the given scenes (its shown tracked scenes): completion records verified by
	 * scene ID and locator, compared with the saved prose fingerprint from Planning's shared metrics. Null without the
	 * Revision host. Reads nothing beyond the metadata cache.
	 */
	revision(projectId: string, name: string, scenes: readonly { path: string; metrics: { fingerprint?: string } }[]): RevisionBookStatistics | null {
		const revision = this.host.revision;
		if (!revision) return null;
		const identities = scenes.map(scene => {
			const frontmatter = this.cache(scene.path)?.frontmatter ?? {};
			const keys = Object.keys(frontmatter).filter(key => key.toLocaleLowerCase() === SAGA_SCENE_ID_PROPERTY);
			const value: unknown = keys.length === 1 ? frontmatter[keys[0]!] : undefined;
			const idState: SceneIdState = !keys.length ? 'missing' : validSceneId(value) ? 'valid' : 'malformed';
			return { path: scene.path, idState, id: idState === 'valid' ? value as string : null, fingerprint: scene.metrics.fingerprint ?? null };
		});
		return revisionBookStatistics({ projectId, name, scenes: identities, passes: revision.passes(revision.scope(projectId)), book: revision.book(projectId) },
			path => this.app.vault.getAbstractFileByPath(path) !== null);
	}

	/** The host's cut predicate for one derivation; without one nothing is cut. */
	cutPredicate(): (path: string) => boolean {
		const isCut = this.host.isCut;
		return isCut ? path => isCut(path) : () => false;
	}

	/** Explicit goals use all saved manuscript notes, including notes outside the Base query. */
	private async goalProgress(projectId: string, root: string, scenes: readonly StatisticsSceneInput[]): Promise<StatisticsBase['wordGoals'] | null> {
		const settings = this.host.settings();
		const goal = settings.projects.find(project => project.id === projectId)?.manuscriptWordGoal;
		const folders = new Map(Object.entries(settings.folderWordGoals ?? {}).filter(([path]) =>
			validChapterFolderPath(root, path) && this.app.vault.getFolderByPath(path))
			.map(([folder, target]) => [folder, { folder, goal: target, words: 0 }]));
		if (!goal && !folders.size) return [];
		const isCut = this.cutPredicate();
		const counts = new Map(scenes.map(scene => [scene.path, scene.metrics.words]));
		// A book can contain manuscript notes before Planning tracks them. Reuse every measured scene.
		const paths = get(targetFolderPath) === root
			? get(folderCache).filter(node => !node.isFolder).map(node => node.path)
			: manuscriptScenePaths(this.app, root);
		const missing = paths.filter(path => !counts.has(path)).map(path => {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) throw new Error(`Manuscript note unavailable: ${path}`);
			return { path, ...file.stat, read: () => this.app.vault.cachedRead(file) };
		});
		const extra = await this.extraGoalWords.counts(missing, () => this.host.activeProjectId() === projectId);
		if (!extra || this.host.activeProjectId() !== projectId) return null;
		for (const [path, value] of extra) counts.set(path, value);
		// The project goal counts active scenes; a folder measures its active scenes, a cut folder its own content.
		let words = 0;
		for (const [path, value] of counts) {
			if (!isCut(path)) words += value;
			if (!folders.size) continue;
			for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
				const folder = folders.get(path.slice(0, end));
				if (folder && folderMeasuresScene(isCut, folder.folder, path)) folder.words += value;
			}
		}
		const wordGoals: StatisticsBase['wordGoals'] = [];
		if (goal) wordGoals.push({ folder: null, goal, words });
		wordGoals.push(...[...folders.values()].sort((a, b) => a.folder.localeCompare(b.folder, undefined, { numeric: true })));
		return wordGoals;
	}

	/** Scene inputs, the cast and Lore utilization; null when the project isn't the active one. */
	async base(projectId: string, shown: ReadonlySet<string> | null, includeGoals = false): Promise<StatisticsBase | null> {
		const { planning } = this.host;
		const input = await planning.statisticsScenes(projectId);
		if (!input) return null;
		const settings = this.host.settings();
		const typeProperties = effectiveLoreTypeProperties(settings, projectId);
		const assignmentKeys = this.assignmentKeys(projectId);
		// Statistics describe the book: scenes cut from the manuscript are left out of every page.
		const isCut = this.cutPredicate();
		const scenes: StatisticsSceneInput[] = input.scenes.filter(({ path }) => !isCut(path)).map(({ path, metrics }) => this.sceneInput(path, metrics, assignmentKeys,
			{ plotlines: planning.scenePlotlineIds(path), threads: planning.sceneThreadIds(path) }));
		const wordGoals = includeGoals ? await this.goalProgress(projectId, input.manuscriptRoot, scenes) : [];
		if (!wordGoals) return null;
		const core = manuscriptCore(input.manuscriptRoot, scenes, shown);
		// Lore that applies to this book: the active index's notes with applicable `saga-books`.
		const catalog = effectiveLoreCatalog(settings, projectId), resolveType = loreTypeResolver(catalog);
		const characterType = typeProperties.find(entry => entry.property === SCENE_FIELDS.characters)?.type ?? null;
		const associatedMap = effectiveLoreAssociatedProperties(settings, projectId);
		const { notes, all, ready: loreReady } = this.loreNotes(projectId, candidate => candidate.applicability.applicable);
		const associated = (catalog?.loreTypes ?? []).map(type => ({ type, properties: loreAssociatedPropertiesFor(associatedMap, type) }))
			.filter(entry => entry.properties.length);
		const lore = loreStatistics(notes, core, catalog?.loreTypes ?? [], associated);
		// The cast: anyone assigned as POV or character, plus every Character-typed Lore note of this book.
		const cast = new Map<string, TimelineRef>();
		for (const scene of scenes) for (const ref of [...(scene.pov ? [scene.pov] : []), ...scene.characters]) if (!cast.has(ref.key)) cast.set(ref.key, ref);
		if (characterType) for (const note of notes) if (note.type === characterType && !cast.has(note.path))
			cast.set(note.path, { key: note.path, name: note.title, path: note.path });
		const thread = (record: { id: string; name: string; path: string; color: string | null }) => ({ id: record.id, name: record.name, path: record.path, color: record.color });
		return {
			projectId, manuscriptRoot: input.manuscriptRoot, core, wordGoals, allScenes: orderBinderPaths(scenes.map(scene => scene.path)),
			cast: [...cast.values()], plotlines: planning.plotlines.map(thread),
			threads: planning.threads.map(record => ({ ...thread(record), resolved: record.resolved })),
			lore, otherLore: all - notes.length, loreReady, characterType,
			locationType: catalog?.loreTypes.find(type => resolveType(type).id === LOCATION_TYPE_ID) ?? null,
		};
	}

	/** Canvas-derived narrative input (Thread events, Plot points, Promise/Payoff); read lazily for the Narrative page. */
	planning(projectId: string, includeBeatCounts = false): Promise<StatisticsPlanning | null> { return this.host.planning.statisticsPlanning(projectId, includeBeatCounts); }

	/** The project's Timeline event notes, read from the metadata cache as the Timeline view reads them. */
	events(base: StatisticsBase): TimelineEventItem[] { return this.placedEvents(base).events; }

	/**
	 * The same events, placed on the project's display calendar when custom calendars are in use (as its Timeline
	 * shows them), with that calendar for the Chronology page; without a request the Standard reading is unchanged.
	 */
	placedEvents(base: StatisticsBase): { events: TimelineEventItem[]; calendar?: ChronologyCalendarInput; choice?: { owner: TimelineCalendarOwner; calendar: ChronologyCalendar } } {
		const folderPath = this.host.timelineFolder();
		const folder = folderPath ? this.app.vault.getAbstractFileByPath(`${folderPath}/${TIMELINE_EVENTS_FOLDER}`) : null;
		if (!(folder instanceof TFolder)) return { events: [] };
		const files = folder.children.filter((child): child is TFile => child instanceof TFile && child.extension.toLocaleLowerCase() === 'md');
		const inputs = files.map(file => ({ path: file.path, title: file.basename, frontmatter: this.app.metadataCache.getFileCache(file)?.frontmatter }));
		const owner = { kind: 'project' as const, id: base.projectId };
		const view = chronologyCalendarView(this.host.calendar?.request(owner), owner, inputs.map(input => input.frontmatter));
		const events = timelineEventItems(inputs, {
			categories: effectiveTimelineCategories(this.host.settings(), base.projectId), resolveLink: this.resolve,
			manuscript: timelineManuscript(base.manuscriptRoot, base.allScenes),
			storylines: { scenePlotlines: path => this.host.planning.scenePlotlineIds(path), sceneThreads: path => this.host.planning.sceneThreadIds(path) },
			...view ? { calendar: view.placer } : {},
		});
		if (!view) return { events };
		// The same placement also offers the owner's display-calendar choices, for the page's own control.
		const shown = chronologyCalendar(view, events);
		return { events, calendar: { name: view.selected.name, calendar: view.selected.calendar, excluded: shown.excluded }, choice: { owner, calendar: shown } };
	}

	chronology(base: StatisticsBase, events: readonly TimelineEventItem[], calendar?: ChronologyCalendarInput): ChronologyStatistics {
		return chronologyStatistics(events, base.core, calendar);
	}

	/**
	 * Recorded Lore history of this book's Lore notes, through the existing validated History storage. Lazy:
	 * read only for the Lore and Chronology pages, and re-read only when a companion's stat changed. An
	 * unreadable companion is counted (and retried next time), never estimated.
	 */
	async historyStatistics(events: readonly TimelineEventItem[],
		include: (candidate: LoreCandidate) => boolean = candidate => candidate.applicability.applicable): Promise<HistoryStatistics | null> {
		const owner = this.host.historyOwner();
		if (!owner) return null;
		const ids = new Map<string, { path: string; title: string }>();
		for (const candidate of this.host.loreIndex.all()) {
			if (!include(candidate)) continue;
			const id: unknown = this.cache(candidate.path)?.frontmatter?.[HISTORY_PROPERTY];
			if (typeof id === 'string' && id.trim()) ids.set(id.trim(), { path: candidate.path, title: candidate.title });
		}
		const notes: HistoryNoteInput[] = [];
		let unreadable = 0;
		for (const [id, note] of ids) {
			const companion = this.app.vault.getAbstractFileByPath(`${owner.folder}/${id}.json`);
			if (!(companion instanceof TFile)) { unreadable++; continue; }
			const cached = this.history.get(id);
			if (cached && cached.mtime === companion.stat.mtime && cached.size === companion.stat.size) {
				notes.push({ ...cached.note, path: note.path, title: note.title });
				continue;
			}
			const stat = { mtime: companion.stat.mtime, size: companion.stat.size };
			try {
				const snapshot = await this.host.loreHistory.read(owner, id);
				const entry: HistoryNoteInput = { path: note.path, title: note.title, states: snapshot.document.states.map(state => ({ kind: state.kind,
					anchor: state.anchor.kind, eventId: state.anchor.kind === 'event' ? state.anchor.eventId : null })) };
				this.history.set(id, { ...stat, note: entry }); notes.push(entry);
			} catch { this.history.delete(id); unreadable++; }
		}
		for (const id of this.history.keys()) if (!ids.has(id)) this.history.delete(id);
		const byEventId = new Map<string, { path: string; title: string }>();
		for (const event of events) {
			const id: unknown = this.cache(event.path)?.frontmatter?.[HISTORY_EVENT_PROPERTY];
			if (typeof id === 'string') byEventId.set(id, { path: event.path, title: event.title });
		}
		return historyStatistics(notes, unreadable, id => byEventId.get(id) ?? null);
	}

	/** This book's Location Lore with its Geography fields (from the Lore index's captured content). */
	locations(projectId: string, include: (candidate: LoreCandidate) => boolean = candidate => candidate.applicability.applicable): LocationInput[] {
		const { loreIndex } = this.host;
		const resolveType = loreTypeResolver(effectiveLoreCatalog(this.host.settings(), projectId));
		const locations: LocationInput[] = [];
		for (const candidate of loreIndex.all()) {
			if (!include(candidate) || resolveType(candidate.loreType).status !== 'eligible') continue;
			let readings;
			try { readings = loreIndex.geographyReadings(candidate.path); } catch { readings = undefined; }
			if (!readings) {
				locations.push({ path: candidate.path, title: candidate.title, kind: null, kindState: 'invalid', parent: null, parentState: 'invalid', population: null, populationState: 'invalid' });
				continue;
			}
			const parentLink = readings.parent.state === 'valid' && typeof readings.parent.value === 'string' ? readings.parent.value.slice(2, -2) : null;
			const parent = parentLink ? this.resolve(parentLink, candidate.path) : null;
			locations.push({ path: candidate.path, title: candidate.title,
				kind: typeof readings.kind.value === 'string' ? readings.kind.value : null, kindState: readings.kind.state,
				parent, parentState: readings.parent.state === 'valid' ? parent ? 'valid' : 'unresolved' : readings.parent.state,
				population: typeof readings.population.value === 'number' ? readings.population.value : null, populationState: readings.population.state });
		}
		return locations.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
	}

	/**
	 * The Maps owner's summary catalog (validated, cached by the store; no geometry), limited to maps of these
	 * Locations and to their places on the owner's Atlas. Read lazily for the Geography page only. Null without a Maps owner.
	 */
	async mapCoverage(locations: readonly LocationInput[]): Promise<MapsCoverage | null> {
		const owner = this.host.mapsOwner();
		if (!owner) return null;
		const inventory = await this.host.maps.summaryInventory(owner);
		const paths = new Set(locations.map(location => location.path));
		const atlas = inventory.atlas, onAtlas = atlas ? atlas.locations.filter(item => paths.has(item.lorePath)) : [];
		return {
			maps: inventory.maps.filter(map => paths.has(map.locationPath)).map((map): MapCoverageInput => ({ mapId: map.mapId, scale: map.scale,
				settlement: map.spatial.settlement === 'village', locationPath: map.locationPath,
				placed: [...new Set(map.placements.map(placement => placement.lorePath))] })),
			atlas: atlas && onAtlas.length ? { mapId: atlas.mapId, placed: [...new Set(atlas.placed.filter(path => paths.has(path)))] } : null,
			issues: inventory.issues.length,
		};
	}

	/**
	 * Journey distances from the Maps-owned summary: this book's journeys (`projectId`), or every member's in a Series
	 * (`''`), over the owner's maps and Atlas. Null without a Maps owner. Read lazily for the pages that show it.
	 */
	async journeys(projectId: string, mode: TimelineMode): Promise<JourneyDistanceSummary | null> {
		const owner = this.host.mapsOwner();
		if (!owner || !this.host.journeys) return null;
		return this.host.journeys(owner, projectId, mode);
	}

	geography(base: StatisticsBase, locations: readonly LocationInput[], maps: MapsCoverage | null,
		events: readonly TimelineEventItem[]): GeographyStatistics {
		return geographyStatistics(locations, maps, base.core, events);
	}

	/** Paths whose metadata changes can alter the statistics: the manuscript, Lore root and Timeline folder. */
	relevant(path: string, manuscriptRoot: string | null): boolean {
		const lore = this.host.loreIndex.effectiveScope.root, timeline = this.host.timelineFolder();
		return !!manuscriptRoot && configuredPathContains(manuscriptRoot, path) || !!lore && configuredPathContains(lore, path)
			|| !!timeline && configuredPathContains(timeline, path);
	}
}
