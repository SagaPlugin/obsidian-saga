import { stripBinderOrderPrefix } from '../binder/binder-items';
import { orderBinderPaths } from '../binder/binder-selection';
import type { SceneTextMetrics } from '../manuscript/manuscript-metrics';
import { DEFAULT_TIMELINE_CATEGORY_ICON } from '../timeline/timeline-categories';
import { timelineChapterFolder, timelineChapterFolders } from '../timeline/events/timeline-event';
import { timelineCivilDate, type TimelineEventItem, type TimelineRef } from '../timeline/timeline-view-model';
import { calendarTopStart, calendarUnitAt, formatCalendarDate } from '../timeline/calendar/calendar-arithmetic';
import { topIndex, topNumber, type CompiledCalendar } from '../timeline/calendar/calendar-model';

/**
 * Project statistics: pure derivations over Saga's existing authorities (tracked scenes and their metadata,
 * Planning's Plotlines/Threads/Canvas, the Lore index, Timeline event notes, Geography fields and the Maps
 * summary catalog). Nothing here is persisted; the view derives it on demand and writes nothing.
 */

export const PROJECT_STATISTICS_BASE_FILE = 'Project statistics.base';
/** Saga's registered Bases view type; with Saga disabled, the file's native table view still works. */
export const PROJECT_STATISTICS_VIEW = 'saga-project-statistics';
/** Reading-time and page estimates are stated assumptions, not measurements. */
export const READING_WORDS_PER_MINUTE = 250;
export const WORDS_PER_PAGE = 250;

export type { SceneTextMetrics };

const quoted = (value: string) => JSON.stringify(value);

/**
 * Derived only: the project's tracked scenes (`saga-scene-id`). The view intersects the query result with the
 * active project's tracked scenes, so a user-added filter narrows every scene-based statistic. The native
 * "Scenes" table is the fallback when Saga is disabled. `projectKey` is the shared `sagaProject` view key.
 */
export function buildProjectStatisticsBase(projectId: string, projectKey: string): string {
	return [
		'filters:',
		'  and:',
		`    - ${quoted('file.hasProperty("saga-scene-id")')}`,
		'views:',
		`  - type: ${PROJECT_STATISTICS_VIEW}`,
		'    name: Project statistics',
		`    ${projectKey}: ${quoted(projectId)}`,
		'  - type: table',
		'    name: Scenes',
		'    order:',
		'      - file.name',
		'      - saga-pov',
		'      - saga-summary',
		'      - saga-scene-tension',
		'    sort:',
		'      - property: file.path',
		'        direction: ASC',
		'',
	].join('\n');
}

/** Any direct child of that name, in any case and of any kind, blocks creation. */
export function projectStatisticsBaseTaken(childNames: readonly string[]): boolean {
	const key = PROJECT_STATISTICS_BASE_FILE.toLocaleLowerCase();
	return childNames.some(name => name.toLocaleLowerCase() === key);
}

// ── Shared helpers ──────────────────────────────────────────────────────────

export const noteName = (path: string): string => (path.split('/').pop() ?? path).replace(/\.md$/iu, '');
/** A manuscript folder or scene as Saga shows it: without the Binder's `01_` ordering prefix. */
export const manuscriptName = (path: string): string => stripBinderOrderPrefix(noteName(path)) || noteName(path);

export function median(values: readonly number[]): number {
	if (!values.length) return 0;
	const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
	return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A readable bin width so a histogram has at most about `bins` bars. */
export function niceStep(max: number, bins = 8): number {
	const raw = Math.max(1, max / bins), power = 10 ** Math.floor(Math.log10(raw));
	for (const factor of [1, 2, 2.5, 5, 10]) if (raw <= factor * power) return factor * power;
	return 10 * power;
}

const byCount = <T extends { count: number; name: string }>(left: T, right: T) =>
	right.count - left.count || left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' });

// ── Manuscript ──────────────────────────────────────────────────────────────

/** One tracked scene's metadata, read from the metadata cache and Planning's indexes. */
export interface StatisticsSceneInput {
	path: string;
	metrics: SceneTextMetrics;
	pov: TimelineRef | null;
	/** `saga-characters` entries. */
	characters: readonly TimelineRef[];
	/** Every explicit Lore assignment (POV, each Lore type's property, `saga-lore`), deduplicated by key. */
	assigned: readonly TimelineRef[];
	/** Resolved body links (automatic or manual), deduplicated; mentions, never explicit participation. */
	mentions: readonly string[];
	/** Body link occurrences per resolved path (every link, not deduplicated). */
	mentionCounts: Readonly<Record<string, number>>;
	plotlines: readonly string[];
	threads: readonly string[];
	summary: boolean;
	goal: boolean;
	conflict: boolean;
	outcome: boolean;
	tension: number | null;
}

export interface StatisticsScene extends StatisticsSceneInput {
	name: string;
	/** Index into `chapters`. Scenes outside any Chapter folder belong to the trailing "No chapter" entry. */
	chapter: number;
	/** Position among the shown scenes (manuscript order). */
	index: number;
	/** Word offset of the scene's start among the shown scenes. */
	start: number;
}

export interface StatisticsChapter {
	/** Chapter folder, or null for scenes directly in the manuscript root. */
	folder: string | null;
	/** 1-based Chapter number (Planning's Folder ↔ Chapter rule over all tracked scenes); null for "No chapter". */
	number: number | null;
	name: string;
	act: string | null;
	words: number;
	scenes: readonly string[];
}

export interface StatisticsAct { folder: string; name: string; words: number; chapters: number; scenes: number }

export interface SceneLengths {
	mean: number;
	median: number;
	shortest: { path: string; words: number } | null;
	longest: { path: string; words: number } | null;
	bins: readonly { from: number; to: number; scenes: readonly string[] }[];
}

export interface ManuscriptCore {
	/** Every tracked scene of the project, before the Base filter. */
	trackedScenes: number;
	scenes: readonly StatisticsScene[];
	chapters: readonly StatisticsChapter[];
	/** Folders holding Chapter folders; empty when Chapters sit directly in the manuscript root. */
	acts: readonly StatisticsAct[];
	totals: SceneTextMetrics;
	lengths: SceneLengths;
}

/**
 * Scenes in manuscript order (numeric-aware, case-insensitive full path), Chapters by Planning's Folder ↔
 * Chapter rule (the folder directly holding a scene; numbered over every tracked scene so a filter never
 * renumbers them), Acts as the folder holding a Chapter folder. `shown` is the Base query result.
 */
export function manuscriptCore(manuscriptRoot: string, inputs: readonly StatisticsSceneInput[], shown: ReadonlySet<string> | null): ManuscriptCore {
	const ordered = orderBinderPaths(inputs.map(input => input.path));
	const byPath = new Map(inputs.map(input => [input.path, input] as const));
	const folders = timelineChapterFolders(manuscriptRoot, ordered);
	const numbers = new Map(folders.map((folder, index) => [folder, index + 1] as const));
	const rootKey = manuscriptRoot.replace(/^\/+|\/+$/gu, '').toLocaleLowerCase();
	const actOf = (folder: string): string | null => {
		const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';
		return parent && parent.toLocaleLowerCase() !== rootKey ? parent : null;
	};
	const chapters: { folder: string | null; number: number | null; name: string; act: string | null; words: number; scenes: string[] }[] =
		folders.map((folder, index) => ({ folder, number: index + 1, name: manuscriptName(folder), act: actOf(folder), words: 0, scenes: [] }));
	const loose = { folder: null, number: null, name: 'No chapter', act: null, words: 0, scenes: [] as string[] };
	const scenes: StatisticsScene[] = [];
	let offset = 0;
	for (const path of ordered) {
		if (shown && !shown.has(path)) continue;
		const input = byPath.get(path)!;
		const folder = timelineChapterFolder(manuscriptRoot, path);
		const number = folder === null ? undefined : numbers.get(folder);
		const chapter = number === undefined ? chapters.length : number - 1;
		const target = chapter === chapters.length ? loose : chapters[chapter]!;
		target.words += input.metrics.words; target.scenes.push(path);
		scenes.push({ ...input, name: manuscriptName(path), chapter, index: scenes.length, start: offset });
		offset += input.metrics.words;
	}
	if (loose.scenes.length) chapters.push(loose);
	const acts = new Map<string, StatisticsAct>();
	for (const chapter of chapters) {
		if (!chapter.act || !chapter.scenes.length) continue;
		const act = acts.get(chapter.act) ?? { folder: chapter.act, name: manuscriptName(chapter.act), words: 0, chapters: 0, scenes: 0 };
		act.words += chapter.words; act.chapters++; act.scenes += chapter.scenes.length;
		acts.set(chapter.act, act);
	}
	const totals = scenes.reduce((sum, scene) => ({ words: sum.words + scene.metrics.words, characters: sum.characters + scene.metrics.characters,
		sentences: sum.sentences + scene.metrics.sentences, paragraphs: sum.paragraphs + scene.metrics.paragraphs }),
	{ words: 0, characters: 0, sentences: 0, paragraphs: 0 });
	return { trackedScenes: inputs.length, scenes, chapters, acts: orderBinderPaths([...acts.keys()]).map(key => acts.get(key)!), totals, lengths: sceneLengths(scenes) };
}

export function sceneLengths(scenes: readonly Pick<StatisticsScene, 'path' | 'metrics'>[]): SceneLengths {
	if (!scenes.length) return { mean: 0, median: 0, shortest: null, longest: null, bins: [] };
	const words = scenes.map(scene => scene.metrics.words);
	let shortest = scenes[0]!, longest = scenes[0]!;
	for (const scene of scenes) {
		if (scene.metrics.words < shortest.metrics.words) shortest = scene;
		if (scene.metrics.words > longest.metrics.words) longest = scene;
	}
	const step = niceStep(longest.metrics.words);
	const count = Math.floor(longest.metrics.words / step) + 1;
	const bins = Array.from({ length: count }, (_, index) => ({ from: index * step, to: (index + 1) * step, scenes: [] as string[] }));
	for (const scene of scenes) bins[Math.min(count - 1, Math.floor(scene.metrics.words / step))]!.scenes.push(scene.path);
	return { mean: words.reduce((a, b) => a + b, 0) / words.length, median: median(words),
		shortest: { path: shortest.path, words: shortest.metrics.words }, longest: { path: longest.path, words: longest.metrics.words }, bins };
}

// ── Narrative ───────────────────────────────────────────────────────────────

export type PresenceMode = 'assigned' | 'mentioned';

export interface PresenceRow {
	ref: TimelineRef;
	/** Per Chapter: share of that Chapter's shown scenes in which the entity is present (0–1). */
	cells: readonly number[];
	/** Per Chapter: present scene count. */
	counts: readonly number[];
	scenes: number;
	/** Chapter indices of the first/last appearance, or null. */
	first: number | null;
	last: number | null;
	/** Longest run of Chapters without the entity between its first and last appearance. */
	longestAbsence: number;
	pov: number;
}

/**
 * Character presence per Chapter. `assigned` counts explicit participation (POV or `saga-characters`);
 * `mentioned` counts resolved body links to those characters (automatic linking or manual links).
 * `characters` is the known cast: assigned characters plus Character-typed Lore notes.
 */
export function characterPresence(core: ManuscriptCore, characters: readonly TimelineRef[], mode: PresenceMode): PresenceRow[] {
	const columns = core.chapters.length;
	const rows = new Map<string, { ref: TimelineRef; counts: number[]; scenes: number; pov: number }>();
	for (const ref of characters) rows.set(ref.key, { ref, counts: new Array<number>(columns).fill(0), scenes: 0, pov: 0 });
	for (const scene of core.scenes) {
		const present = new Set<string>();
		if (mode === 'assigned') {
			if (scene.pov) present.add(scene.pov.key);
			for (const ref of scene.characters) present.add(ref.key);
		} else for (const path of scene.mentions) present.add(path);
		for (const key of present) {
			const row = rows.get(key);
			if (!row) continue;
			row.counts[scene.chapter]!++; row.scenes++;
		}
		if (scene.pov) { const row = rows.get(scene.pov.key); if (row) row.pov++; }
	}
	return [...rows.values()].filter(row => row.scenes > 0).map(row => {
		const cells = row.counts.map((count, index) => count / Math.max(1, core.chapters[index]!.scenes.length));
		const present = row.counts.flatMap((count, index) => count ? [index] : []);
		let longestAbsence = 0;
		for (let index = 1; index < present.length; index++) longestAbsence = Math.max(longestAbsence, present[index]! - present[index - 1]! - 1);
		return { ref: row.ref, cells, counts: row.counts, scenes: row.scenes, first: present[0] ?? null, last: present.at(-1) ?? null, longestAbsence, pov: row.pov };
	}).sort((left, right) => right.scenes - left.scenes || left.ref.name.localeCompare(right.ref.name, undefined, { sensitivity: 'base' }));
}

export interface PovRow { ref: TimelineRef | null; scenes: readonly string[]; words: number }

/** Scenes and words per POV character; scenes without a POV form their own row (null). */
export function povDistribution(core: ManuscriptCore): PovRow[] {
	const rows = new Map<string, { ref: TimelineRef | null; scenes: string[]; words: number }>();
	for (const scene of core.scenes) {
		const key = scene.pov?.key ?? '';
		const row = rows.get(key) ?? { ref: scene.pov, scenes: [], words: 0 };
		row.scenes.push(scene.path); row.words += scene.metrics.words; rows.set(key, row);
	}
	return [...rows.values()].sort((left, right) => (left.ref ? 0 : 1) - (right.ref ? 0 : 1) || right.words - left.words);
}

export interface IntersectionRow { a: TimelineRef; b: TimelineRef; scenes: readonly string[] }

/** Character pairs explicitly assigned together (POV or `saga-characters`) in the same scene. */
export function characterIntersections(core: ManuscriptCore, limit = 15): IntersectionRow[] {
	const pairs = new Map<string, { a: TimelineRef; b: TimelineRef; scenes: string[] }>();
	for (const scene of core.scenes) {
		const cast = new Map<string, TimelineRef>();
		for (const ref of [...(scene.pov ? [scene.pov] : []), ...scene.characters]) cast.set(ref.key, ref);
		const refs = [...cast.values()].sort((left, right) => left.key.localeCompare(right.key));
		for (let i = 0; i < refs.length; i++) for (let j = i + 1; j < refs.length; j++) {
			const key = `${refs[i]!.key}\0${refs[j]!.key}`;
			const pair = pairs.get(key) ?? { a: refs[i]!, b: refs[j]!, scenes: [] };
			pair.scenes.push(scene.path); pairs.set(key, pair);
		}
	}
	return [...pairs.values()].sort((left, right) => right.scenes.length - left.scenes.length
		|| left.a.name.localeCompare(right.a.name) || left.b.name.localeCompare(right.b.name)).slice(0, limit);
}

export interface StorylineInput { id: string; name: string; path: string; color: string | null }

export interface PlotlineCoverageRow extends StorylineInput {
	scenes: readonly string[];
	words: number;
	/** Share of the shown manuscript's words. */
	share: number;
	/** Per Chapter: share of the Chapter's scenes in the Plotline. */
	cells: readonly number[];
	/** Scenes from the first to the last member scene (inclusive), in manuscript order. */
	span: number;
	/** Member scenes / span. */
	density: number;
	/** Longest run of non-member scenes inside the span, with the scenes bordering it. */
	gap: { scenes: number; after: string; before: string } | null;
}

export function plotlineCoverage(core: ManuscriptCore, plotlines: readonly StorylineInput[]): PlotlineCoverageRow[] {
	const total = Math.max(1, core.totals.words);
	return plotlines.map(plotline => {
		const members = core.scenes.filter(scene => scene.plotlines.includes(plotline.id));
		const counts = new Array<number>(core.chapters.length).fill(0);
		for (const scene of members) counts[scene.chapter]!++;
		const words = members.reduce((sum, scene) => sum + scene.metrics.words, 0);
		let gap: PlotlineCoverageRow['gap'] = null;
		for (let index = 1; index < members.length; index++) {
			const length = members[index]!.index - members[index - 1]!.index - 1;
			if (length > 0 && (!gap || length > gap.scenes)) gap = { scenes: length, after: members[index - 1]!.path, before: members[index]!.path };
		}
		const span = members.length ? members.at(-1)!.index - members[0]!.index + 1 : 0;
		return { ...plotline, scenes: members.map(scene => scene.path), words, share: words / total,
			cells: counts.map((count, index) => count / Math.max(1, core.chapters[index]!.scenes.length)),
			span, density: span ? members.length / span : 0, gap };
	});
}

/** Thread card roles grouped for the narrative summary (labels in `THREAD_ROLES`). */
export type ThreadStage = 'introduced' | 'developed' | 'paidOff' | 'resolved';
export function threadStage(role: string): ThreadStage {
	return role === 'introduction' ? 'introduced' : role === 'payoff' ? 'paidOff' : role === 'resolution' ? 'resolved' : 'developed';
}

export interface ThreadCardInput { nodeId: string; threadId: string; role: string; scenes: readonly string[]; chapterFolders: readonly string[] }

export interface ThreadRow extends StorylineInput {
	resolved: boolean;
	events: number;
	stages: Readonly<Record<ThreadStage, number>>;
	/** Shown scenes the Thread's cards attach to, in manuscript order. */
	scenes: readonly string[];
	firstChapter: number | null;
	lastChapter: number | null;
	firstNodeId: string | null;
}

/**
 * Per Thread: its Canvas events by stage, the scenes (and Chapter groups) they attach to, and its derived
 * resolution (note checkbox, Resolution card, or a resolved Series segment). Unattached cards still count as
 * events; nothing is inferred from a missing card.
 */
export function threadRows(core: ManuscriptCore, threads: readonly (StorylineInput & { resolved: boolean })[], events: readonly ThreadCardInput[]): ThreadRow[] {
	const sceneByPath = new Map(core.scenes.map(scene => [scene.path, scene] as const));
	const chapterByFolder = new Map(core.chapters.flatMap((chapter, index) => chapter.folder ? [[chapter.folder.toLocaleLowerCase(), index] as const] : []));
	return threads.map(thread => {
		const own = events.filter(event => event.threadId === thread.id);
		const stages: Record<ThreadStage, number> = { introduced: 0, developed: 0, paidOff: 0, resolved: 0 };
		const scenes = new Set<string>(), chapters: number[] = [];
		for (const event of own) {
			stages[threadStage(event.role)]++;
			for (const path of event.scenes) { const scene = sceneByPath.get(path); if (scene) { scenes.add(path); chapters.push(scene.chapter); } }
			for (const folder of event.chapterFolders) { const index = chapterByFolder.get(folder.toLocaleLowerCase()); if (index !== undefined) chapters.push(index); }
		}
		const ordered = [...scenes].sort((left, right) => sceneByPath.get(left)!.index - sceneByPath.get(right)!.index);
		return { ...thread, events: own.length, stages, scenes: ordered,
			firstChapter: chapters.length ? Math.min(...chapters) : null, lastChapter: chapters.length ? Math.max(...chapters) : null,
			firstNodeId: own[0]?.nodeId ?? null };
	});
}

export type PromiseStatus = 'resolved' | 'unresolved' | 'attention';

/** Resolved only through a valid graph path; a broken, cyclic or ambiguous relationship is neither resolved nor plainly unresolved. */
export function promiseStatus(relationship: { payoffIds: readonly string[]; issues: readonly string[] }): PromiseStatus {
	if (relationship.issues.some(issue => issue !== 'unresolved')) return 'attention';
	return relationship.payoffIds.length ? 'resolved' : 'unresolved';
}

/** Every relationship has one status, so `paidOff + unresolved + withIssues = promises`. */
export interface PromiseSummary { promises: number; paidOff: number; unresolved: number; withIssues: number; firstUnresolved: string | null }

export function promiseSummary(relationships: readonly { promiseId: string; payoffIds: readonly string[]; issues: readonly string[] }[]): PromiseSummary {
	const unresolved = relationships.filter(item => promiseStatus(item) === 'unresolved');
	return { promises: relationships.length, paidOff: relationships.filter(item => promiseStatus(item) === 'resolved').length,
		unresolved: unresolved.length, withIssues: relationships.filter(item => promiseStatus(item) === 'attention').length,
		firstUnresolved: unresolved[0]?.promiseId ?? null };
}

/** Chapters from a resolved Promise's first introducing scene to its first payoff scene; both must sit in numbered Chapters. */
export interface PromiseSpans { measured: number; average: number; shortest: number; longest: number; backward: number }

/** A payoff placed before its introduction is counted apart: it has no time to payoff. Null when nothing can be measured. */
export function promiseSpans(manuscriptRoot: string, chapters: readonly { folder: string | null; number: number | null }[],
	rows: readonly { status: PromiseStatus; introductions: readonly { path: string | null }[]; payoffScenes: readonly { path: string | null }[] }[]): PromiseSpans | null {
	const numbers = new Map(chapters.flatMap(chapter => chapter.folder !== null && chapter.number !== null ? [[chapter.folder, chapter.number] as const] : []));
	const chapter = (path: string | null | undefined) => { const folder = path ? timelineChapterFolder(manuscriptRoot, path) : null; return folder === null ? undefined : numbers.get(folder); };
	const spans: number[] = [];
	let backward = 0;
	for (const row of rows) {
		if (row.status !== 'resolved') continue;
		const start = chapter(row.introductions[0]?.path), end = chapter(row.payoffScenes[0]?.path);
		if (start === undefined || end === undefined) continue;
		if (end < start) backward++; else spans.push(end - start);
	}
	if (!spans.length && !backward) return null;
	return { measured: spans.length, average: spans.length ? spans.reduce((sum, span) => sum + span, 0) / spans.length : 0,
		shortest: spans.length ? Math.min(...spans) : 0, longest: spans.length ? Math.max(...spans) : 0, backward };
}

export type CoverageField = 'summary' | 'goal' | 'conflict' | 'outcome' | 'tension';
export const COVERAGE_FIELDS: readonly { field: CoverageField; label: string }[] = [
	{ field: 'summary', label: 'Summary' }, { field: 'goal', label: 'Goal' }, { field: 'conflict', label: 'Conflict' },
	{ field: 'outcome', label: 'Outcome' }, { field: 'tension', label: 'Tension' },
];

export interface CoverageRow { field: CoverageField; label: string; present: number; total: number; missing: readonly string[] }

export function narrativeCoverage(core: ManuscriptCore): CoverageRow[] {
	return COVERAGE_FIELDS.map(({ field, label }) => {
		const has = (scene: StatisticsScene) => field === 'tension' ? scene.tension !== null : scene[field];
		const missing = core.scenes.filter(scene => !has(scene)).map(scene => scene.path);
		return { field, label, present: core.scenes.length - missing.length, total: core.scenes.length, missing };
	});
}

export interface PlotPointInput { nodeId: string; label: string; index: number; count: number;
	targets: readonly ({ kind: 'scene'; path: string } | { kind: 'chapter'; nodeId: string; folderPath: string; name: string })[] }

export interface StructureRow {
	nodeId: string; label: string; index: number; count: number;
	/** Each connected, shown target with its Chapter number and manuscript position (0–1 by words). */
	targets: readonly { kind: 'scene' | 'chapter'; name: string; path: string | null; nodeId: string | null; chapter: number | null; position: number | null }[];
}

/** Canonical Plot points with their Scene/Chapter targets placed in the shown manuscript; unplaced ones keep empty targets. */
export function structureRows(core: ManuscriptCore, points: readonly PlotPointInput[]): StructureRow[] {
	const total = core.totals.words, sceneByPath = new Map(core.scenes.map(scene => [scene.path, scene] as const));
	return points.map(point => ({ nodeId: point.nodeId, label: point.label, index: point.index, count: point.count,
		targets: point.targets.flatMap((target): StructureRow['targets'][number][] => {
			if (target.kind === 'scene') {
				const scene = sceneByPath.get(target.path);
				if (!scene) return [];
				return [{ kind: 'scene' as const, name: scene.name, path: scene.path, nodeId: null, chapter: core.chapters[scene.chapter]?.number ?? null,
					position: total ? (scene.start + scene.metrics.words / 2) / total : null }];
			}
			const index = core.chapters.findIndex(chapter => chapter.folder?.toLocaleLowerCase() === target.folderPath.toLocaleLowerCase());
			const chapter = core.chapters[index];
			if (!chapter) return [];
			const first = sceneByPath.get(chapter.scenes[0] ?? '');
			return [{ kind: 'chapter' as const, name: stripBinderOrderPrefix(target.name) || target.name, path: chapter.folder, nodeId: target.nodeId, chapter: chapter.number,
				position: total && first ? (first.start + chapter.words / 2) / total : null }];
		}) })).sort((left, right) => left.index - right.index);
}

// ── Lore ────────────────────────────────────────────────────────────────────

/** One Lore note that applies to the project (`saga-books`), with its resolved catalog type. */
export interface LoreNoteInput {
	path: string;
	title: string;
	/** The catalog's current type label (former labels resolved), the raw label when it isn't in the catalog, or null. */
	type: string | null;
	words: number;
	images: number;
	history: boolean;
	/** Associated property readings, keyed by property key. */
	properties: Readonly<Record<string, string | null>>;
}

export const UNCLASSIFIED = 'Unclassified';

export interface LoreTypeRow {
	type: string;
	notes: number;
	words: number;
	withImages: number;
	withHistory: number;
	assigned: number;
	/** Referenced only through body links, never explicitly assigned. */
	mentioned: number;
	unreferenced: number;
}

export interface LoreProminence { path: string; title: string; type: string; assigned: number; mentioned: number; scenes: number }

export interface LoreStatistics {
	total: number;
	types: readonly LoreTypeRow[];
	used: number;
	prominence: readonly LoreProminence[];
	/** Notes with no explicit assignment or mention in the shown scenes, by type. */
	unreferenced: Readonly<Record<string, readonly string[]>>;
	/** Explicit assignments that aren't Lore notes applying to this book (unresolved text, or notes elsewhere). */
	undocumented: readonly { ref: TimelineRef; scenes: number }[];
	properties: readonly { type: string; label: string; key: string; values: readonly { name: string; count: number }[]; unset: number }[];
}

/**
 * Lore inventory and narrative utilization. "Assigned" is explicit scene participation (POV, a Lore type's
 * scene property or `saga-lore`); "mentioned" is a resolved body link without such an assignment. Lore that
 * isn't referenced is reported neutrally. `types` is the catalog order; unknown labels follow it.
 */
export function loreStatistics(notes: readonly LoreNoteInput[], core: ManuscriptCore, catalogTypes: readonly string[],
	associated: readonly { type: string; properties: readonly { key: string; label: string }[] }[]): LoreStatistics {
	const assignedScenes = new Map<string, Set<string>>(), mentionedScenes = new Map<string, Set<string>>();
	const add = (map: Map<string, Set<string>>, key: string, scene: string) => { const set = map.get(key) ?? new Set<string>(); set.add(scene); map.set(key, set); };
	const notePaths = new Set(notes.map(note => note.path));
	const undocumented = new Map<string, { ref: TimelineRef; scenes: Set<string> }>();
	for (const scene of core.scenes) {
		for (const ref of scene.assigned) {
			if (ref.path && notePaths.has(ref.path)) { add(assignedScenes, ref.path, scene.path); continue; }
			const entry = undocumented.get(ref.key) ?? { ref, scenes: new Set<string>() };
			entry.scenes.add(scene.path); undocumented.set(ref.key, entry);
		}
		for (const path of scene.mentions) if (notePaths.has(path)) add(mentionedScenes, path, scene.path);
	}
	const typeOf = (note: LoreNoteInput) => note.type ?? UNCLASSIFIED;
	const order = [...catalogTypes];
	for (const note of notes) if (!order.includes(typeOf(note))) order.push(typeOf(note));
	const rows = new Map<string, LoreTypeRow>(order.map(type =>
		[type, { type, notes: 0, words: 0, withImages: 0, withHistory: 0, assigned: 0, mentioned: 0, unreferenced: 0 }]));
	const unreferenced: Record<string, string[]> = {};
	const prominence: LoreProminence[] = [];
	for (const note of notes) {
		const row = rows.get(typeOf(note))!;
		row.notes++; row.words += note.words;
		if (note.images) row.withImages++;
		if (note.history) row.withHistory++;
		const assigned = assignedScenes.get(note.path)?.size ?? 0;
		const mentionedOnly = [...mentionedScenes.get(note.path) ?? []].filter(scene => !assignedScenes.get(note.path)?.has(scene)).length;
		if (assigned) row.assigned++;
		else if (mentionedOnly) row.mentioned++;
		else { row.unreferenced++; (unreferenced[row.type] ??= []).push(note.path); }
		if (assigned || mentionedOnly) prominence.push({ path: note.path, title: note.title, type: row.type, assigned, mentioned: mentionedOnly, scenes: assigned + mentionedOnly });
	}
	const properties = associated.flatMap(({ type, properties }) => {
		const own = notes.filter(note => typeOf(note) === type);
		if (!own.length) return [];
		return properties.map(property => {
			const counts = new Map<string, number>();
			let unset = 0;
			for (const note of own) {
				const value = note.properties[property.key];
				if (value) counts.set(value, (counts.get(value) ?? 0) + 1); else unset++;
			}
			return { type, label: property.label, key: property.key, values: [...counts].map(([name, count]) => ({ name, count })).sort(byCount), unset };
		});
	});
	return {
		total: notes.length,
		types: [...rows.values()].filter(row => row.notes || catalogTypes.includes(row.type)),
		used: notes.length - Object.values(unreferenced).reduce((sum, list) => sum + list.length, 0),
		prominence: prominence.sort((left, right) => right.scenes - left.scenes || right.assigned - left.assigned
			|| left.title.localeCompare(right.title, undefined, { sensitivity: 'base' })),
		unreferenced,
		undocumented: [...undocumented.values()].map(entry => ({ ref: entry.ref, scenes: entry.scenes.size }))
			.sort((left, right) => right.scenes - left.scenes || left.ref.name.localeCompare(right.ref.name)),
		properties,
	};
}

// ── Chronology ──────────────────────────────────────────────────────────────

export interface HistoryNoteInput {
	path: string;
	title: string;
	/** Recorded states (the unanchored baseline included). */
	states: readonly { kind: 'baseline' | 'transition' | 'checkpoint'; anchor: 'unanchored' | 'event' | 'scene' | 'chapter'; eventId: string | null }[];
}

export interface HistoryStatistics {
	notes: number;
	unreadable: number;
	states: number;
	byKind: Readonly<Record<'baseline' | 'transition' | 'checkpoint', number>>;
	byAnchor: Readonly<Record<'unanchored' | 'event' | 'scene' | 'chapter', number>>;
	perNote: readonly { path: string; title: string; states: number }[];
	/** Timeline events anchoring changes in more than one Lore note, or several changes in one. */
	busyEvents: readonly { eventId: string; path: string | null; title: string; changes: number; notes: number }[];
}

export function historyStatistics(notes: readonly HistoryNoteInput[], unreadable: number,
	eventById: (id: string) => { path: string; title: string } | null): HistoryStatistics {
	const byKind = { baseline: 0, transition: 0, checkpoint: 0 }, byAnchor = { unanchored: 0, event: 0, scene: 0, chapter: 0 };
	const events = new Map<string, { changes: number; notes: Set<string> }>();
	for (const note of notes) for (const state of note.states) {
		byKind[state.kind]++; byAnchor[state.anchor]++;
		if (state.eventId) {
			const entry = events.get(state.eventId) ?? { changes: 0, notes: new Set<string>() };
			entry.changes++; entry.notes.add(note.path); events.set(state.eventId, entry);
		}
	}
	return {
		notes: notes.length, unreadable, states: notes.reduce((sum, note) => sum + note.states.length, 0), byKind, byAnchor,
		perNote: notes.map(note => ({ path: note.path, title: note.title, states: note.states.length })).sort((a, b) => b.states - a.states || a.title.localeCompare(b.title)),
		busyEvents: [...events].filter(([, entry]) => entry.changes > 1).map(([eventId, entry]) => {
			const event = eventById(eventId);
			return { eventId, path: event?.path ?? null, title: event?.title ?? 'Unknown event', changes: entry.changes, notes: entry.notes.size };
		}).sort((a, b) => b.changes - a.changes || a.title.localeCompare(b.title)),
	};
}

export interface ChronologyBucket { label: string; events: readonly string[] }

export interface ChronologyStatistics {
	total: number;
	dated: number;
	/** No Date at all. */
	undated: number;
	/** A Date Saga can't read (not `YYYY`, `YYYY-MM` or `YYYY-MM-DD`); never estimated. */
	unrecognized: readonly string[];
	/**
	 * Standard moments by stated precision, plus `period`: durations (events with an End date) on any calendar,
	 * present only when there are some, so moment-only counts are exactly as before.
	 */
	precision: Readonly<Record<'year' | 'month' | 'day', number> & { period?: number }>;
	categories: readonly { name: string; icon: string; color: string | null; count: number }[];
	unit: 'year' | 'month' | 'decade' | null;
	buckets: readonly ChronologyBucket[];
	/** Events with both a manuscript position and a date, in manuscript order. */
	order: readonly { path: string; title: string; manuscript: number; start: number; end: number; relation: 'first' | 'later' | 'earlier' | 'overlapping' }[];
	characters: readonly { ref: TimelineRef; count: number }[];
	locations: readonly { ref: TimelineRef; count: number }[];
	/** Per Chapter with events: words against the fictional time its dated events span. `units` counts, per entry of
	 * `spanUnits`, how many consecutive calendar units that span touches (empty without dated events). */
	narrativeTime: readonly { chapter: number; name: string; words: number; events: number; dated: number; from: number | null; to: number | null;
		units: Readonly<Record<string, number>>;
		/** The measured length in each unit by its average length (Gregorian: 400-year averages; custom: over a leap cycle). */
		lengths: Readonly<Record<string, number>> }[];
	/** The calendar units a Fictional span can be stated in, smallest first: days/months/years, or a custom calendar's divisions. */
	spanUnits: readonly SpanUnitOption[];
	/** Custom calendars only: the display calendar the dated Events were placed on. */
	calendar?: ChronologyCalendarStatistics;
}

/** A unit a Fictional span can be counted in: `label` names the choice, `one`/`many` the counted unit. */
export interface SpanUnitOption { id: string; label: string; one: string; many: string }

const STANDARD_SPAN_UNITS: readonly SpanUnitOption[] = [
	{ id: 'day', label: 'Days', one: 'day', many: 'days' }, { id: 'month', label: 'Months', one: 'month', many: 'months' },
	{ id: 'year', label: 'Years', one: 'year', many: 'years' },
];
const plural = (name: string) => /s$/iu.test(name) ? name : `${name}s`;
/** A custom calendar's divisions as span units, smallest first (`level:<index>`). */
function calendarSpanUnitOptions(calendar: CompiledCalendar): SpanUnitOption[] {
	return calendar.levels.map((level, index) => ({ id: `level:${index}`, label: plural(level.name), one: level.name, many: plural(level.name) })).reverse();
}

/** Average unit lengths in days: the Gregorian 400-year cycle (365.2425 days a year). */
const STANDARD_UNIT_DAYS: Readonly<Record<string, number>> = { day: 1, month: 365.2425 / 12, year: 365.2425 };

/** Average length of each division in smallest units, over one full leap cycle of top units (one top unit without leap). */
function calendarUnitLengths(calendar: CompiledCalendar): Record<string, number> {
	const tops = calendar.leap?.every ?? 1, first = topIndex(calendar, calendar.levels[0]!.start);
	const start = calendarTopStart(calendar, topNumber(calendar, first)), end = calendarTopStart(calendar, topNumber(calendar, first + tops));
	const result: Record<string, number> = {}, units = (end - start) / calendar.ticksPerBase, last = calendar.levels.length - 1;
	for (let level = 0; level <= last; level++) {
		let count = 0;
		if (level === 0) count = tops;
		else if (level === last) count = units;
		else for (let at = start; at < end; count++) at = calendarUnitAt(calendar, at, level)!.endTicks;
		result[`level:${level}`] = units / count;
	}
	return result;
}

/** Standard positions are day numbers: the days, civil months and years a span [from, to) touches. Exact, never averaged. */
function standardSpanUnits(from: number, to: number): Record<string, number> {
	const first = Math.floor(from), last = Math.max(first, Math.ceil(to) - 1), a = timelineCivilDate(first), b = timelineCivilDate(last);
	return { day: last - first + 1, month: (b.year - a.year) * 12 + b.month - a.month + 1, year: b.year - a.year + 1 };
}

/**
 * How many consecutive units of each division a span [from, to) (smallest units) touches on a custom calendar. Exact for
 * variable-length divisions: units are walked within a top unit and whole top units are counted by their structure.
 */
function calendarSpanUnits(calendar: CompiledCalendar, from: number, to: number): Record<string, number> {
	const per = calendar.ticksPerBase, clamp = (ticks: number) => Math.min(calendar.maxTicks - 1, Math.max(calendar.minTicks, ticks));
	const low = clamp(Math.floor(from * per)), high = clamp(Math.max(Math.floor(from * per), Math.ceil(to * per) - 1));
	const last = calendar.levels.length - 1, result: Record<string, number> = {};
	const topOf = (ticks: number) => calendarUnitAt(calendar, ticks, 0)!;
	const topEnd = (top: number) => top >= calendar.topMax ? calendar.maxTicks : calendarTopStart(calendar, topNumber(calendar, topIndex(calendar, top) + 1));
	const walk = (start: number, end: number, level: number) => { let count = 0; for (let at = start; at < end; count++) at = calendarUnitAt(calendar, at, level)!.endTicks; return count; };
	result[`level:${last}`] = Math.max(1, Math.ceil(to) - Math.floor(from));
	const first = topOf(low), final = topOf(high);
	result['level:0'] = topIndex(calendar, final.parts[0]!.value) - topIndex(calendar, first.parts[0]!.value) + 1;
	for (let level = 1; level < last; level++) {
		const a = calendarUnitAt(calendar, low, level)!, b = calendarUnitAt(calendar, high, level)!;
		if (first.startTicks === final.startTicks) { result[`level:${level}`] = walk(a.startTicks, b.endTicks, level); continue; }
		// Whole top units in between have the same count for the same length (normal or leap), so each length is walked once.
		const perLength = new Map<number, number>();
		let count = walk(a.startTicks, first.endTicks, level) + walk(final.startTicks, b.endTicks, level);
		for (let index = topIndex(calendar, first.parts[0]!.value) + 1; index < topIndex(calendar, final.parts[0]!.value); index++) {
			const top = topNumber(calendar, index), start = calendarTopStart(calendar, top), length = topEnd(top) - start;
			let units = perLength.get(length);
			if (units === undefined) { units = walk(start, start + length, level); perLength.set(length, units); }
			count += units;
		}
		result[`level:${level}`] = count;
	}
	return result;
}

/** The owner's display calendar, as the shared acquisition placed the Events (custom calendars only). */
export interface ChronologyCalendarInput {
	name: string;
	/** The selected custom calendar; null when it is Standard Gregorian (positions are then days, as before). */
	calendar: CompiledCalendar | null;
	excluded: readonly { path: string; title: string; reason: string }[];
}

export interface ChronologyCalendarStatistics {
	name: string;
	/** Dated Events placed through a calendar (converted, or custom): exactly one smallest unit, or a whole span. */
	units: number;
	spans: number;
	/** Dated Events no conversion brings onto the display calendar; neither dated nor undated. */
	excluded: readonly { path: string; title: string; reason: string }[];
	/** The bucket division of a custom display calendar (`Turn`, `10 Cycles`); null keeps the Standard months/years/decades. */
	division: string | null;
	/** The smallest unit positions are counted in (`Mark`); null means days. */
	unit: string | null;
}

/**
 * Buckets on a custom display calendar, chosen like the Standard ones: the coarsest division in which the dated Events
 * fall into more than one unit (ten-fold groups of the top division beyond 40). An Event belongs to a bucket only when
 * its whole span lies inside it; a longer one is counted in a final "Longer than one …" bucket, never split or rounded.
 */
function calendarBuckets(calendar: CompiledCalendar, dated: readonly TimelineEventItem[]): { division: string; buckets: ChronologyBucket[] } {
	const perUnit = calendar.ticksPerBase;
	const clamp = (ticks: number) => Math.min(calendar.maxTicks - 1, Math.max(calendar.minTicks, ticks));
	// A duration is bucketed where it starts (its Date's own period), like the Standard distribution.
	const spans = dated.map(event => ({ path: event.path, from: clamp(Math.floor(event.date!.start * perUnit)), to: Math.ceil((event.date!.period?.startEnd ?? event.date!.end) * perUnit) }));
	const low = Math.min(...spans.map(span => span.from)), high = clamp(Math.max(...spans.map(span => span.to)) - 1);
	let level = 0;
	for (; level < calendar.levels.length - 1; level++) {
		const unit = calendarUnitAt(calendar, low, level);
		if (!unit || high >= unit.endTicks) break;
	}
	const ranges: { label: string; start: number; end: number }[] = [];
	let width = 1;
	if (level === 0) {
		const first = topIndex(calendar, calendarUnitAt(calendar, low, 0)!.parts[0]!.value), last = topIndex(calendar, calendarUnitAt(calendar, high, 0)!.parts[0]!.value);
		while ((last - first + 1) / width > 40) width *= 10;
		const label = (index: number) => formatCalendarDate(calendar, [{ level: 0, value: topNumber(calendar, index) }]);
		for (let index = Math.floor(first / width) * width; index <= last; index += width) {
			const end = Math.min(index + width - 1, topIndex(calendar, calendar.topMax));
			ranges.push({ label: width === 1 ? label(index) : `${label(index)} – ${label(end)}`, start: calendarTopStart(calendar, topNumber(calendar, index)),
				end: end >= topIndex(calendar, calendar.topMax) ? calendar.maxTicks : calendarTopStart(calendar, topNumber(calendar, end + 1)) });
		}
	} else {
		for (let at = low; at <= high && ranges.length < 1000;) {
			const unit = calendarUnitAt(calendar, at, level)!;
			ranges.push({ label: formatCalendarDate(calendar, unit.parts), start: unit.startTicks, end: unit.endTicks });
			at = unit.endTicks;
		}
	}
	const name = calendar.levels[level]!.name, division = width === 1 ? name : `${width} ${name}s`;
	const buckets = ranges.map(range => ({ label: range.label, events: [] as string[] })), longer: string[] = [];
	for (const span of spans) {
		const index = ranges.findIndex(range => range.start <= span.from && span.from < range.end);
		if (index >= 0 && span.to <= ranges[index]!.end) buckets[index]!.events.push(span.path);
		else longer.push(span.path);
	}
	if (longer.length) buckets.push({ label: `Longer than one ${division === name ? name : `group of ${division}`}`, events: longer });
	return { division, buckets };
}

const YEAR_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Timeline statistics over the project's event notes, as the Timeline view reads them. Dates are only what
 * the notes state: an imprecise date keeps its whole period, and an unrecognized one stays listed as such.
 */
export function chronologyStatistics(events: readonly TimelineEventItem[], core: ManuscriptCore, calendar?: ChronologyCalendarInput): ChronologyStatistics {
	const dated = events.filter(event => event.date);
	const precision: { year: number; month: number; day: number; period?: number } = { year: 0, month: 0, day: 0 };
	let units = 0, spans = 0;
	// A calendar-placed date's `precision` only says whether it is one smallest unit; it is never a civil year/month/day.
	// A duration counts as one on any calendar.
	for (const event of dated) {
		const stated = event.date!.precision;
		if (stated === 'period') precision.period = (precision.period ?? 0) + 1;
		else if (event.date!.calendar) { if (stated === 'day') units++; else spans++; } else precision[stated]++;
	}
	const categories = new Map<string, { name: string; icon: string; color: string | null; count: number }>();
	for (const event of events) {
		const category = event.category;
		const key = category.status === 'resolved' ? category.category.id : category.status === 'unresolved' ? `missing:${category.id}` : '';
		const name = category.status === 'resolved' ? category.category.name : category.status === 'unresolved' ? 'Missing category' : 'No category';
		// The Timeline view's icons: the category's own, Missing (circle-help) or None (circle-dashed).
		const icon = category.status === 'resolved' ? category.category.icon || DEFAULT_TIMELINE_CATEGORY_ICON : category.status === 'unresolved' ? 'circle-help' : 'circle-dashed';
		const entry = categories.get(key) ?? { name, icon, color: category.status === 'resolved' ? category.category.color ?? null : null, count: 0 };
		entry.count++; categories.set(key, entry);
	}
	// Distribution: by month within one year, by year, or by decade over long spans.
	// A date converted onto Standard days carries no civil fields: its civil year/month come from its exact span.
	// A duration is counted where it starts: its Date's own period (`period.startEnd`), never its whole range.
	const civil = (event: TimelineEventItem) => {
		const date = event.date!;
		if (!date.calendar) return { year: date.year, month: date.month, last: date.year };
		const from = timelineCivilDate(Math.floor(date.start)), to = timelineCivilDate(Math.ceil(date.period?.startEnd ?? date.end) - 1);
		return { year: from.year, month: from.year === to.year && from.month === to.month ? from.month : null, last: to.year };
	};
	const custom = calendar?.calendar && dated.length ? calendarBuckets(calendar.calendar, dated) : null;
	const years = custom ? [] : dated.flatMap(event => { const { year, last } = civil(event); return year === last ? [year] : [year, last]; });
	const minYear = years.length ? Math.min(...years) : 0, maxYear = years.length ? Math.max(...years) : 0;
	const unit: ChronologyStatistics['unit'] = !years.length ? null : minYear === maxYear ? 'month' : maxYear - minYear > 40 ? 'decade' : 'year';
	const buckets = new Map<number, { label: string; events: string[] }>();
	if (unit === 'month') {
		for (let month = 0; month <= 12; month++) buckets.set(month, { label: month === 12 ? `${minYear} (no month)` : `${YEAR_MONTHS[month]} ${minYear}`, events: [] });
		for (const event of dated) { const month = civil(event).month; buckets.get(month === null ? 12 : month - 1)!.events.push(event.path); }
		if (!buckets.get(12)!.events.length) buckets.delete(12);
	} else if (unit) {
		const width = unit === 'decade' ? 10 : 1, first = Math.floor(minYear / width) * width;
		for (let year = first; year <= maxYear; year += width) buckets.set(year, { label: unit === 'decade' ? `${year}s` : String(year), events: [] });
		// Only a converted span can reach past its bucket; it is counted apart, never split.
		const longer: string[] = [];
		for (const event of dated) {
			const { year, last } = civil(event), key = Math.floor(year / width) * width;
			if (key === Math.floor(last / width) * width) buckets.get(key)!.events.push(event.path); else longer.push(event.path);
		}
		if (longer.length) buckets.set(Number.MAX_SAFE_INTEGER, { label: `Longer than one ${unit}`, events: longer });
	}
	// Narrative vs chronological order: each placed, dated event against the latest one before it in manuscript order.
	const placed = dated.filter(event => event.manuscriptX !== null).sort((left, right) => left.manuscriptX! - right.manuscriptX!);
	let latest: { start: number; end: number } | null = null;
	const order = placed.map(event => {
		const { start, end } = event.date!;
		const relation: 'first' | 'later' | 'earlier' | 'overlapping' = !latest ? 'first' : start >= latest.end ? 'later' : end <= latest.start ? 'earlier' : 'overlapping';
		if (!latest || start >= latest.start) latest = { start, end };
		return { path: event.path, title: event.title, manuscript: event.manuscriptX!, start, end, relation };
	});
	const tally = (refs: (event: TimelineEventItem) => readonly TimelineRef[]) => {
		const counts = new Map<string, { ref: TimelineRef; count: number }>();
		for (const event of events) for (const ref of refs(event)) {
			const entry = counts.get(ref.key) ?? { ref, count: 0 }; entry.count++; counts.set(ref.key, entry);
		}
		return [...counts.values()].sort((left, right) => right.count - left.count || left.ref.name.localeCompare(right.ref.name));
	};
	let averages: Record<string, number> | null = null;
	const unitLengths = () => averages ??= calendar?.calendar ? calendarUnitLengths(calendar.calendar) : { ...STANDARD_UNIT_DAYS };
	const narrativeTime = core.chapters.flatMap(chapter => {
		if (chapter.number === null) return [];
		const own = events.filter(event => event.chapter === chapter.number);
		if (!own.length) return [];
		const withDates = own.filter(event => event.date);
		const from = withDates.length ? Math.min(...withDates.map(event => event.date!.start)) : null;
		const to = withDates.length ? Math.max(...withDates.map(event => event.date!.end)) : null;
		const units = from === null || to === null ? {} : calendar?.calendar ? calendarSpanUnits(calendar.calendar, from, to) : standardSpanUnits(from, to);
		const lengths = from === null || to === null ? {} : Object.fromEntries(Object.entries(unitLengths()).map(([id, size]) => [id, (to - from) / size]));
		return [{ chapter: chapter.number, name: chapter.name, words: chapter.words, events: own.length, dated: withDates.length, from, to, units, lengths }];
	});
	return {
		total: events.length, dated: dated.length,
		undated: events.filter(event => !event.date && !event.dateText).length,
		unrecognized: events.filter(event => !event.date && !!event.dateText && !event.calendarExclusion).map(event => event.path),
		precision, categories: [...categories.values()].sort(byCount), unit: custom ? null : unit,
		buckets: custom ? custom.buckets : [...buckets.entries()].sort(([a], [b]) => a - b).map(([, bucket]) => bucket),
		order, characters: tally(event => event.characters), locations: tally(event => event.location ? [event.location] : []), narrativeTime,
		spanUnits: calendar?.calendar ? calendarSpanUnitOptions(calendar.calendar) : STANDARD_SPAN_UNITS,
		...calendar ? { calendar: { name: calendar.name, units, spans, excluded: calendar.excluded, division: custom?.division ?? null,
			unit: calendar.calendar ? calendar.calendar.levels.at(-1)!.name : null } } : {},
	};
}

// ── Geography ───────────────────────────────────────────────────────────────

export interface LocationInput {
	path: string;
	title: string;
	kind: string | null;
	/** `invalid` covers a Geography field Saga can't read; never guessed. */
	kindState: 'unset' | 'valid' | 'invalid';
	/** Resolved parent Location path; null when unset. `parentState` says whether a set parent resolved. */
	parent: string | null;
	parentState: 'unset' | 'valid' | 'invalid' | 'unresolved';
	population: number | null;
	populationState: 'unset' | 'valid' | 'invalid';
}

/** The Maps summary catalog entries the statistics need (no geometry). */
export interface MapCoverageInput { mapId: string; scale: string; settlement: boolean; locationPath: string; placed: readonly string[] }
/** The Maps owner's catalog, limited to this scope: its maps of these Locations, and the Atlas when it holds any of them. */
export interface MapsCoverage {
	maps: readonly MapCoverageInput[];
	/** `placed`: these Locations with a position on the Atlas (an association without one is not a placement). */
	atlas?: { mapId: string; placed: readonly string[] } | null;
	issues: number;
}

export interface GeographyStatistics {
	total: number;
	kinds: readonly { name: string; count: number }[];
	hierarchy: { roots: number; withParent: number; unresolvedParents: number; links: readonly { name: string; count: number }[]; largest: readonly { path: string; title: string; children: number }[] };
	population: {
		known: number; unset: number; invalid: number;
		byKind: readonly { name: string; total: number; count: number }[];
		largest: readonly { path: string; title: string; kind: string; population: number }[];
		bins: readonly { from: number; to: number; count: number }[];
	};
	settlements: { cities: number; villages: number; withPopulation: number; withMap: number };
	maps: null | {
		total: number; issues: number;
		scales: readonly { name: string; count: number }[];
		ownMap: number; placedOnly: number; unmapped: number;
		unmappedList: readonly string[];
	};
	/** `mentioned` counts scenes that link without assigning; `mentions` counts every link occurrence in the shown scenes. */
	narrative: readonly { path: string; title: string; assigned: number; mentioned: number; mentions: number; events: number }[];
}

const KIND_ORDER = ['World', 'Continent', 'Country', 'Region', 'City', 'Village', 'Natural feature', 'Site'];

/**
 * Geography over the project's Location Lore. Populations are the authored Lore values only (no generated
 * estimate is presented as one); totals are per Location kind, never summed across nested kinds. Maps are
 * counted per Location note, so a settlement drawn on a Region map, on its own City map and on the Atlas counts once.
 */
export function geographyStatistics(locations: readonly LocationInput[], maps: MapsCoverage | null,
	core: ManuscriptCore, events: readonly TimelineEventItem[]): GeographyStatistics {
	const kindName = (location: LocationInput) => location.kindState === 'valid' && location.kind ? location.kind : location.kindState === 'invalid' ? 'Needs repair' : 'No kind';
	const counts = new Map<string, number>();
	for (const location of locations) counts.set(kindName(location), (counts.get(kindName(location)) ?? 0) + 1);
	const rank = (name: string) => { const index = KIND_ORDER.indexOf(name); return index < 0 ? KIND_ORDER.length + (name === 'No kind' ? 1 : 2) : index; };
	const kinds = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => rank(a.name) - rank(b.name));
	const byPath = new Map(locations.map(location => [location.path, location] as const));
	const children = new Map<string, number>(), links = new Map<string, number>();
	for (const location of locations) if (location.parent) {
		children.set(location.parent, (children.get(location.parent) ?? 0) + 1);
		const parent = byPath.get(location.parent);
		const link = `${parent ? kindName(parent) : 'Other note'} → ${kindName(location)}`;
		links.set(link, (links.get(link) ?? 0) + 1);
	}
	const valid = locations.filter(location => location.populationState === 'valid' && location.population !== null);
	const byKind = new Map<string, { total: number; count: number }>();
	for (const location of valid) { const entry = byKind.get(kindName(location)) ?? { total: 0, count: 0 }; entry.total += location.population!; entry.count++; byKind.set(kindName(location), entry); }
	const maxPopulation = Math.max(0, ...valid.map(location => location.population!));
	// Logarithmic decades: settlement populations span orders of magnitude.
	const bins: { from: number; to: number; count: number }[] = [];
	if (valid.length) for (let from = 0, to = 10; from <= maxPopulation; from = to, to *= 10)
		bins.push({ from, to, count: valid.filter(location => location.population! >= from && location.population! < to).length });
	const settlements = locations.filter(location => location.kindState === 'valid' && (location.kind === 'City' || location.kind === 'Village'));
	const mapped = new Set(maps?.maps.map(map => map.locationPath) ?? []);
	const placed = new Set([...maps?.maps.flatMap(map => map.placed) ?? [], ...maps?.atlas?.placed ?? []]);
	const scales = new Map<string, number>();
	for (const map of maps?.maps ?? []) { const name = map.settlement ? 'Village' : map.scale.charAt(0).toUpperCase() + map.scale.slice(1); scales.set(name, (scales.get(name) ?? 0) + 1); }
	if (maps?.atlas) scales.set('Atlas', 1);
	const paths = new Set(locations.map(location => location.path));
	const narrative = new Map<string, { assigned: Set<string>; mentioned: Set<string>; mentions: number; events: number }>();
	const entry = (path: string) => { let value = narrative.get(path); if (!value) { value = { assigned: new Set(), mentioned: new Set(), mentions: 0, events: 0 }; narrative.set(path, value); } return value; };
	for (const scene of core.scenes) {
		for (const ref of scene.assigned) if (ref.path && paths.has(ref.path)) entry(ref.path).assigned.add(scene.path);
		for (const path of scene.mentions) if (paths.has(path)) entry(path).mentioned.add(scene.path);
		for (const [path, count] of Object.entries(scene.mentionCounts)) if (paths.has(path)) entry(path).mentions += count;
	}
	for (const event of events) if (event.location?.path && paths.has(event.location.path)) entry(event.location.path).events++;
	return {
		total: locations.length, kinds,
		hierarchy: { roots: locations.filter(location => location.parentState === 'unset').length,
			withParent: locations.filter(location => location.parentState === 'valid').length,
			unresolvedParents: locations.filter(location => location.parentState === 'invalid' || location.parentState === 'unresolved').length,
			links: [...links].map(([name, count]) => ({ name, count })).sort(byCount),
			largest: [...children].filter(([path]) => byPath.has(path)).map(([path, count]) => ({ path, title: byPath.get(path)!.title, children: count }))
				.sort((a, b) => b.children - a.children || a.title.localeCompare(b.title)).slice(0, 8) },
		population: { known: valid.length, unset: locations.filter(location => location.populationState === 'unset').length,
			invalid: locations.filter(location => location.populationState === 'invalid').length,
			byKind: [...byKind].map(([name, value]) => ({ name, ...value })).sort((a, b) => rank(a.name) - rank(b.name)),
			largest: valid.filter(location => location.kindState === 'valid' && (location.kind === 'City' || location.kind === 'Village'))
				.map(location => ({ path: location.path, title: location.title, kind: location.kind!, population: location.population! }))
				.sort((a, b) => b.population - a.population).slice(0, 8),
			bins },
		settlements: { cities: settlements.filter(location => location.kind === 'City').length, villages: settlements.filter(location => location.kind === 'Village').length,
			withPopulation: settlements.filter(location => location.populationState === 'valid').length,
			withMap: settlements.filter(location => mapped.has(location.path)).length },
		maps: maps && {
			total: maps.maps.length + (maps.atlas ? 1 : 0), issues: maps.issues, scales: [...scales].map(([name, count]) => ({ name, count })).sort((a, b) => rank(a.name) - rank(b.name)),
			ownMap: locations.filter(location => mapped.has(location.path)).length,
			placedOnly: locations.filter(location => !mapped.has(location.path) && placed.has(location.path)).length,
			unmapped: locations.filter(location => !mapped.has(location.path) && !placed.has(location.path)).length,
			unmappedList: locations.filter(location => !mapped.has(location.path) && !placed.has(location.path)).map(location => location.path),
		},
		narrative: [...narrative].map(([path, value]) => ({ path, title: byPath.get(path)!.title, assigned: value.assigned.size,
			mentioned: [...value.mentioned].filter(scene => !value.assigned.has(scene)).length, mentions: value.mentions, events: value.events }))
			.sort((a, b) => b.assigned + b.mentioned + b.events - (a.assigned + a.mentioned + a.events) || b.assigned - a.assigned || a.title.localeCompare(b.title)),
	};
}
