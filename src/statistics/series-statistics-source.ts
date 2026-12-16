import { TFile, TFolder, type App } from 'obsidian';
import type { LoreCandidate } from '../lore/lore-index';
import { LOCATION_TYPE_ID, loreTypeResolver } from '../lore/types/lore-type-identity';
import { SCENE_FIELDS } from '../planning/scenes/planning-scene-fields';
import { PlanningCanvasFile } from '../planning/canvas/planning-canvas-file';
import type { PlanningCanvasSnapshot } from '../planning/canvas/planning-canvas-adapter';
import { PlanningGraph } from '../planning/promises/planning-graph';
import { promiseTracking } from '../planning/promises/planning-promises';
import type { SeriesStorylineEntry } from '../planning/storylines/planning-series-storylines';
import {
	configuredPathContains,
	effectiveLoreCatalog,
	effectiveLoreTypeProperties,
	effectiveTimelineCategories,
	normalizeConfiguredRoot,
	orderedSeriesProjects,
} from '../core/projects';
import { geographyStatistics, manuscriptCore, promiseSummary, type GeographyStatistics, type HistoryStatistics, type StatisticsSceneInput } from './project-statistics';
import { ProjectStatisticsSource, type ProjectStatisticsHost } from './project-statistics-source';
import type { JourneyDistanceSummary } from '../maps/timeline/maps-journey-summary';
import {
	seriesBooks,
	seriesLore,
	seriesStorylines,
	type SeriesBook,
	type SeriesBookInput,
	type SeriesLoreNoteInput,
	type SeriesLoreStatistics,
	type SeriesPromiseBook,
	type SeriesStorylineInput,
	type SeriesStorylineRow,
} from './series-statistics';
import { SAGA_SCENE_ID_PROPERTY } from '../planning/scenes/planning-scene-identity';
import type { RevisionBookStatistics } from '../scene-overview/revision';
import { TIMELINE_EVENTS_FOLDER } from '../timeline/timeline-base';
import { manuscriptScenePaths } from '../timeline/events/timeline-event';
import { timelineEventItems, timelineManuscript, type TimelineEventItem, type TimelineMode, type TimelineRef } from '../timeline/timeline-view-model';
import { chronologyCalendar, chronologyCalendarView, type ChronologyCalendar } from '../timeline/calendar/calendar-chronology';

/** What Series statistics reads besides Project statistics' inputs: per-member folders and manuscript navigation. */
export interface SeriesStatisticsHost extends ProjectStatisticsHost {
	/** A member's `<project folder>/Timeline` when its Timeline scope is ready, else null. */
	memberTimelineFolder: (projectId: string) => string | null;
	/** A member's `<Planning root>/<project folder>` (where its `Project statistics.base` lives), else null. */
	projectFolder: (projectId: string) => string | null;
	/** Whether a folder is inside the active project's manuscript (only then can the manuscript view show it). */
	inActiveManuscript: (path: string) => boolean;
}

export interface SeriesStatisticsBase {
	series: { id: string; name: string };
	activeProjectId: string;
	books: readonly SeriesBook[];
	/** Tracked scenes of every member before the Base filter, and those shown. */
	trackedScenes: number;
	shownScenes: number;
	/** The Series cast: assigned characters plus Character-typed shared Lore notes, one per identity. */
	cast: readonly TimelineRef[];
	storylines: readonly SeriesStorylineRow[];
	lore: SeriesLoreStatistics;
	loreReady: boolean;
	characterType: string | null;
	locationType: string | null;
	/** Notes in the Series Lore root that apply to no member (unclassified, malformed or stale only); never "unused". */
	otherLore: number;
	/** Storyline continuity problems Planning surfaced (malformed IDs, conflicts, ambiguous project folders). */
	storylineIssues: number;
}

export interface SeriesChronology {
	/** Each book's Timeline events, in Series order (empty when a member has no ready Timeline). */
	events: readonly (readonly TimelineEventItem[])[];
	/** Custom calendars only: the Series display calendar the events were placed on, with its exclusions. */
	calendar?: ChronologyCalendar;
	history: HistoryStatistics | null;
}

/** A shared Lore note of this Series: Series-wide (`saga-books: []`) or applying to at least one current member. */
const seriesApplicable = (candidate: LoreCandidate) => candidate.applicability.kind === 'series-wide' || candidate.applicability.validIds.length > 0;

/**
 * Collects Series statistics inputs from the same authorities as Project statistics, for every current member in
 * Series order: member manuscripts (tracked scenes, metrics from Planning's shared cache), Planning's Series
 * storyline derivation (member Canvases are read only for the Storylines page's Promises), the active Lore index over the shared Series root, member Timeline
 * folders, the Series History archive and the Series Maps summary catalog. Only the active project's Series has
 * these indexes; another Series gets a message. Its caches are disposable and validated; nothing is written.
 */
export class SeriesStatisticsSource {
	private readonly project: ProjectStatisticsSource;
	/** Manuscript scene paths per root; a root is dropped on any create/delete/rename inside it. */
	private readonly scenePaths = new Map<string, string[]>();
	private roots: readonly string[] = [];
	private timelines: readonly string[] = [];
	/** Each member's registered Canvas, read for Promises only while the Storylines page shows them. */
	private canvases: readonly string[] = [];
	/** A closed member Canvas's Promise state, re-read only when its mtime/size changed. */
	private readonly promiseBooks = new Map<string, { path: string; mtime: number; size: number; book: SeriesPromiseBook }>();
	/** The active book's live Canvas: the graph recomputes only what a semantic change affects. */
	private readonly liveGraph = new PlanningGraph();

	constructor(private app: App, readonly host: SeriesStatisticsHost) { this.project = new ProjectStatisticsSource(app, host); }

	dispose(): void { this.project.dispose(); this.scenePaths.clear(); this.promiseBooks.clear(); this.host.planning.releaseSeriesSceneMetrics(this); }

	/** Each member's revision progress over its shown tracked scenes, in Series order (empty without the Revision host). */
	revision(base: SeriesStatisticsBase): RevisionBookStatistics[] {
		return base.books.flatMap(book => this.project.revision(book.id, book.name, book.core.scenes) ?? []);
	}

	/** Whether a path is a member's registered Canvas read by `promises`. */
	isMemberCanvas(path: string): boolean { return this.canvases.includes(path); }

	/**
	 * Each member's Promise/Payoff state in Series order, from its own registered Canvas through its own graph: the
	 * live view for the active book, else the file. A missing or unreadable Canvas is reported, never counted as zero.
	 */
	async promises(base: SeriesStatisticsBase): Promise<SeriesPromiseBook[]> {
		const members = new Map(this.host.settings().projects.map(project => [project.id, project] as const));
		const canvases: string[] = [];
		const books = await Promise.all(base.books.map(async (book): Promise<SeriesPromiseBook> => {
			const empty = (unavailable: string): SeriesPromiseBook => ({ projectId: book.id, summary: null, promises: [], problems: [], unavailable });
			const path = normalizeConfiguredRoot(members.get(book.id)?.planningCanvas);
			if (!path) return empty('no Planning Canvas is registered');
			canvases.push(path);
			const live = book.id === base.activeProjectId ? this.host.planning.snapshot() : null;
			if (live?.projectId === book.id && live.canvasPath === path) { this.liveGraph.update(live); return this.promiseBook(book.id, live, this.liveGraph); }
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) return empty('its Planning Canvas is missing');
			const cached = this.promiseBooks.get(book.id);
			if (cached?.path === path && cached.mtime === file.stat.mtime && cached.size === file.stat.size) return cached.book;
			const stat = { path, mtime: file.stat.mtime, size: file.stat.size };
			let result: SeriesPromiseBook;
			try {
				const snapshot = await new PlanningCanvasFile(this.app, path, book.id).snapshot(), graph = new PlanningGraph();
				graph.update(snapshot);
				result = this.promiseBook(book.id, snapshot, graph);
			} catch { result = empty('its Planning Canvas could not be read'); }
			this.promiseBooks.set(book.id, { ...stat, book: result });
			return result;
		}));
		this.canvases = canvases;
		return books;
	}

	private promiseBook(projectId: string, snapshot: PlanningCanvasSnapshot, graph: PlanningGraph): SeriesPromiseBook {
		const { promises, problems } = promiseTracking(snapshot, graph.all());
		return { projectId, summary: promiseSummary(promises), promises, problems, unavailable: null };
	}

	/** A created/deleted/renamed path invalidates the scene list of the manuscript holding it. */
	invalidate(path: string): boolean {
		let changed = false;
		for (const root of [...this.scenePaths.keys()]) if (configuredPathContains(root, path) || configuredPathContains(path, root)) { this.scenePaths.delete(root); changed = true; }
		return changed;
	}

	/** Paths whose metadata can alter the statistics: member manuscripts, the Lore root and member Timeline folders. */
	relevant(path: string): boolean {
		const lore = this.host.loreIndex.effectiveScope.root;
		return this.roots.some(root => configuredPathContains(root, path)) || !!lore && configuredPathContains(lore, path)
			|| this.timelines.some(folder => configuredPathContains(folder, path));
	}

	private paths(root: string): string[] {
		let paths = this.scenePaths.get(root);
		if (!paths) { paths = manuscriptScenePaths(this.app, root); this.scenePaths.set(root, paths); }
		return paths;
	}

	/** The Series statistics base, or a message when the Series has no data here. */
	async base(seriesId: string, shown: ReadonlySet<string> | null): Promise<SeriesStatisticsBase | { message: string }> {
		const { planning, loreIndex } = this.host;
		const settings = this.host.settings();
		const series = settings.series.find(record => record.id === seriesId);
		if (!series) return { message: 'This Base belongs to a Saga Series that no longer exists.' };
		const members = orderedSeriesProjects(settings.projects, series.id);
		if (!members.length) return { message: `${series.name} has no projects yet.` };
		const activeProjectId = this.host.activeProjectId();
		const view = planning.seriesStorylineView(series.id);
		if (!view || !activeProjectId || !members.some(member => member.id === activeProjectId))
			return { message: `Switch to a project in ${series.name} to see its Series statistics.` };
		// Member manuscripts: tracked scenes (`saga-scene-id`) under each member's own root, in manuscript order.
		const roots: string[] = [], tracked = new Map<string, string[]>(), untracked = new Map<string, number>();
		// Statistics describe the books: scenes cut from a member manuscript are left out.
		const isCut = this.project.cutPredicate();
		for (const member of members) {
			const root = normalizeConfiguredRoot(member.manuscriptRoot);
			const folder = root ? root === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(root) : null;
			if (!root || !(folder instanceof TFolder)) continue;
			roots.push(root);
			const all = this.paths(root).filter(path => !isCut(path));
			const own = all.filter(path => {
				const file = this.app.vault.getAbstractFileByPath(path);
				return file instanceof TFile && this.app.metadataCache.getFileCache(file)?.frontmatter?.[SAGA_SCENE_ID_PROPERTY] !== undefined;
			});
			tracked.set(member.id, own); untracked.set(member.id, all.length - own.length);
		}
		this.roots = roots;
		this.timelines = members.flatMap(member => { const folder = this.host.memberTimelineFolder(member.id); return folder ? [folder] : []; });
		const metrics = await planning.seriesSceneMetrics(this, [...tracked.values()].flat());
		const inputs: SeriesBookInput[] = members.map(member => {
			const own = tracked.get(member.id);
			const keys = this.project.assignmentKeys(member.id);
			const scenes: StatisticsSceneInput[] = (own ?? []).map(path => this.project.sceneInput(path, metrics.get(path)!, keys, view.sceneStorylines(member.id, path)));
			let lastEdited: number | null = null;
			for (const path of own ?? []) {
				if (shown && !shown.has(path)) continue;
				const file = this.app.vault.getAbstractFileByPath(path);
				if (file instanceof TFile && (lastEdited === null || file.stat.mtime > lastEdited)) lastEdited = file.stat.mtime;
			}
			return { id: member.id, name: member.name, wordGoal: member.manuscriptWordGoal, manuscriptRoot: own ? normalizeConfiguredRoot(member.manuscriptRoot) ?? null : null,
				scenes, untracked: untracked.get(member.id) ?? 0, lastEdited };
		});
		const books = seriesBooks(inputs, shown);
		// Shared Lore: the active index covers the Series Lore root; each note counted once, with its member books.
		const ids = members.map(member => member.id);
		const scope = loreIndex.effectiveScope;
		const ready = scope.seriesId === series.id;
		const { notes, candidates, all } = ready ? this.project.loreNotes(activeProjectId, seriesApplicable) : { notes: [], candidates: [], all: 0 };
		const loreNotes: SeriesLoreNoteInput[] = notes.map((note, index) => {
			const applicability = candidates[index]!.applicability, seriesWide = applicability.kind === 'series-wide';
			return { ...note, seriesWide, books: seriesWide ? ids : applicability.validIds.filter(id => ids.includes(id)) };
		});
		const catalog = effectiveLoreCatalog(settings, activeProjectId), resolveType = loreTypeResolver(catalog);
		const lore = seriesLore(loreNotes, books, catalog?.loreTypes ?? []);
		const characterType = effectiveLoreTypeProperties(settings, activeProjectId).find(entry => entry.property === SCENE_FIELDS.characters)?.type ?? null;
		const cast = new Map<string, TimelineRef>();
		for (const book of books) for (const scene of book.core.scenes) for (const ref of [...(scene.pov ? [scene.pov] : []), ...scene.characters]) if (!cast.has(ref.key)) cast.set(ref.key, ref);
		if (characterType) for (const note of loreNotes) if (note.type === characterType && !cast.has(note.path)) cast.set(note.path, { key: note.path, name: note.title, path: note.path });
		const entry = (item: SeriesStorylineEntry): SeriesStorylineInput => ({ key: item.key, kind: item.kind, name: item.name, color: item.color,
			connected: !!item.chain, conflict: !!item.chain?.conflictProjectIds.length,
			segments: item.segments.map(segment => ({ projectId: segment.projectId, path: segment.record.path, name: segment.record.name,
				resolved: !!segment.record.resolved, status: segment.record.status })) });
		return {
			series: { id: series.id, name: series.name }, activeProjectId, books,
			trackedScenes: books.reduce((sum, book) => sum + book.core.trackedScenes, 0), shownScenes: books.reduce((sum, book) => sum + book.core.scenes.length, 0),
			cast: [...cast.values()], storylines: seriesStorylines(books, [...view.plotlines, ...view.threads].map(entry)),
			lore, loreReady: ready && scope.status === 'ready', characterType,
			locationType: catalog?.loreTypes.find(type => resolveType(type).id === LOCATION_TYPE_ID) ?? null,
			otherLore: all - notes.length, storylineIssues: view.storylines.issues.length,
		};
	}

	/** Each member's Timeline events (read from the metadata cache, as the Timeline view reads them) and the Series History archive. */
	async chronology(base: SeriesStatisticsBase, history: boolean): Promise<SeriesChronology> {
		const settings = this.host.settings();
		const members = new Map(settings.projects.map(project => [project.id, project] as const));
		const resolveLink = (target: string, source: string) => this.app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null;
		const inputs = base.books.map(book => {
			const folderPath = this.host.memberTimelineFolder(book.id);
			const folder = folderPath ? this.app.vault.getAbstractFileByPath(`${folderPath}/${TIMELINE_EVENTS_FOLDER}`) : null;
			if (!(folder instanceof TFolder) || !members.has(book.id)) return [];
			const files = folder.children.filter((child): child is TFile => child instanceof TFile && child.extension.toLocaleLowerCase() === 'md');
			return files.map(file => ({ path: file.path, title: file.basename, frontmatter: this.app.metadataCache.getFileCache(file)?.frontmatter }));
		});
		// Custom calendars: one Series display calendar over every member's events, as the Series Timeline shows them.
		const owner = { kind: 'series' as const, id: base.series.id };
		const view = chronologyCalendarView(this.host.calendar?.request(owner), owner, inputs.flat().map(input => input.frontmatter));
		const events = base.books.map((book, index) => timelineEventItems(inputs[index]!, {
			categories: effectiveTimelineCategories(settings, book.id), resolveLink, manuscript: timelineManuscript(book.manuscriptRoot, book.allScenes),
			...view ? { calendar: view.placer } : {},
		}));
		return { events, ...view ? { calendar: chronologyCalendar(view, events.flat()) } : {},
			history: history ? await this.project.historyStatistics(events.flat(), seriesApplicable) : null };
	}

	/** Every current member's journeys over the Series maps and Atlas, from the Maps-owned summary; null without a Maps owner. */
	journeys(mode: TimelineMode): Promise<JourneyDistanceSummary | null> { return this.project.journeys('', mode); }

	/** Series geography: shared Location Lore and the Series Maps summary catalog (counted per Location note). */
	async geography(base: SeriesStatisticsBase, events: readonly TimelineEventItem[]): Promise<{ geography: GeographyStatistics; mapsError?: string }> {
		const locations = this.project.locations(base.activeProjectId, seriesApplicable);
		let maps = null, mapsError: string | undefined;
		try { maps = await this.project.mapCoverage(locations); }
		catch (error) { mapsError = error instanceof Error ? error.message : String(error); }
		return { geography: geographyStatistics(locations, maps, manuscriptCore('', [], null), events), ...(mapsError ? { mapsError } : {}) };
	}
}
