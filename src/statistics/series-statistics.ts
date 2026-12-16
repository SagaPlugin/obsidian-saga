import {
	manuscriptCore,
	median,
	UNCLASSIFIED,
	type LoreNoteInput,
	type ManuscriptCore,
	type PresenceMode,
	type PromiseSummary,
	type StatisticsSceneInput,
} from './project-statistics';
import type { PromiseCardProblem, PromiseRow } from '../planning/promises/planning-promises';
import type { TimelineRef } from '../timeline/timeline-view-model';
import { orderBinderPaths } from '../binder/binder-selection';

/**
 * Series statistics: pure derivations over every current Series member in authoritative Series order. Each book
 * reuses the Project statistics manuscript core; shared Lore is one inventory with per-book applicability and
 * per-book appearances; storylines are Planning's Series storyline entries (connected chains and unconnected local
 * Plotlines/Threads). Nothing here is persisted; the view derives it on demand and writes nothing.
 */

export const SERIES_STATISTICS_BASE_FILE = 'Series statistics.base';
/** Saga's registered Bases view type; with Saga disabled, the file's native table view still works. */
export const SERIES_STATISTICS_VIEW = 'saga-series-statistics';
/** View-config key binding the view to its Series (the key the other Series Bases use). */
export const SERIES_STATISTICS_SERIES_KEY = 'sagaSeries';

const quoted = (value: string) => JSON.stringify(value);

/**
 * Derived only: every tracked scene (`saga-scene-id`), with no folder clause because member manuscripts live
 * anywhere. The view keeps only the scenes inside each current member's manuscript, so a user-added filter
 * narrows every scene-based statistic. The native "Scenes" table (with each scene's folder to tell books apart)
 * is the fallback when Saga is disabled.
 */
export function buildSeriesStatisticsBase(seriesId: string): string {
	return [
		'filters:',
		'  and:',
		`    - ${quoted('file.hasProperty("saga-scene-id")')}`,
		'views:',
		`  - type: ${SERIES_STATISTICS_VIEW}`,
		'    name: Series statistics',
		`    ${SERIES_STATISTICS_SERIES_KEY}: ${quoted(seriesId)}`,
		'  - type: table',
		'    name: Scenes',
		'    order:',
		'      - file.folder',
		'      - file.name',
		'      - saga-pov',
		'      - saga-summary',
		'    sort:',
		'      - property: file.path',
		'        direction: ASC',
		'',
	].join('\n');
}

const byName = (left: string, right: string) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });

// ── Books ───────────────────────────────────────────────────────────────────

/** One current Series member as collected: its tracked manuscript scenes (`plotlines`/`threads` hold Series storyline keys). */
export interface SeriesBookInput {
	wordGoal?: number;
	id: string;
	name: string;
	/** Manuscript root, or null when the project has no ready manuscript folder. */
	manuscriptRoot: string | null;
	scenes: readonly StatisticsSceneInput[];
	/** Markdown notes in the manuscript without `saga-scene-id` (never activated with Planning); not counted. */
	untracked: number;
	/** Latest saved-file modification among the shown scenes (ms), or null. */
	lastEdited: number | null;
}

export interface SeriesBook {
	wordGoal?: number;
	id: string;
	name: string;
	/** 0-based Series position. */
	position: number;
	manuscriptRoot: string | null;
	core: ManuscriptCore;
	/** Every tracked scene path in manuscript order (unfiltered), for Chapter numbering of Timeline events. */
	allScenes: readonly string[];
	untracked: number;
	lastEdited: number | null;
}

/** Each member's manuscript core (the Project statistics rules), in Series order. `shown` is the Base query result. */
export function seriesBooks(inputs: readonly SeriesBookInput[], shown: ReadonlySet<string> | null): SeriesBook[] {
	return inputs.map((input, position) => ({ id: input.id, name: input.name, position, ...(input.wordGoal && { wordGoal: input.wordGoal }), manuscriptRoot: input.manuscriptRoot,
		core: manuscriptCore(input.manuscriptRoot ?? '', input.manuscriptRoot ? input.scenes : [], shown),
		allScenes: input.manuscriptRoot ? orderBinderPaths(input.scenes.map(scene => scene.path)) : [],
		untracked: input.untracked, lastEdited: input.lastEdited }));
}

/** Numbered Chapters with shown scenes ("No chapter" excluded), as Project statistics counts them. */
export const bookChapters = (core: ManuscriptCore) => core.chapters.filter(chapter => chapter.number !== null && chapter.scenes.length);

export interface BookStructure {
	words: number;
	chapters: number;
	scenes: number;
	averageChapter: number;
	averageScene: number;
	medianScene: number;
	shortest: { path: string; words: number } | null;
	longest: { path: string; words: number } | null;
}

export function bookStructure(core: ManuscriptCore): BookStructure {
	const chapters = bookChapters(core);
	return { words: core.totals.words, chapters: chapters.length, scenes: core.scenes.length,
		averageChapter: chapters.length ? chapters.reduce((sum, chapter) => sum + chapter.words, 0) / chapters.length : 0,
		averageScene: core.lengths.mean, medianScene: median(core.scenes.map(scene => scene.metrics.words)),
		shortest: core.lengths.shortest, longest: core.lengths.longest };
}

// ── Characters ──────────────────────────────────────────────────────────────

export interface SeriesCharacterRow {
	ref: TimelineRef;
	/** Per book: share of the book's shown scenes with the character present (0–1). */
	cells: readonly number[];
	/** Per book: present scenes. */
	counts: readonly number[];
	/** Per book: POV scenes and POV words. */
	pov: readonly number[];
	povWords: readonly number[];
	scenes: number;
	povScenes: number;
	/** Book positions of the first/last appearance. */
	first: number | null;
	last: number | null;
	/** Books with an appearance. */
	books: number;
	/** Books without the character between its first and last appearance. */
	gaps: number;
}

/**
 * Character presence per book. `assigned` is explicit participation (POV or `saga-characters`); `mentioned`
 * is resolved body links (automatic or manual), never merged. `cast` is the Series cast: every assigned
 * character plus Character-typed Lore notes; a character is one row however many books it appears in.
 */
export function seriesCharacters(books: readonly SeriesBook[], cast: readonly TimelineRef[], mode: PresenceMode): SeriesCharacterRow[] {
	const columns = books.length;
	const rows = new Map<string, { ref: TimelineRef; counts: number[]; pov: number[]; povWords: number[] }>();
	for (const ref of cast) rows.set(ref.key, { ref, counts: new Array<number>(columns).fill(0), pov: new Array<number>(columns).fill(0), povWords: new Array<number>(columns).fill(0) });
	books.forEach((book, column) => {
		for (const scene of book.core.scenes) {
			const present = new Set<string>();
			if (mode === 'assigned') {
				if (scene.pov) present.add(scene.pov.key);
				for (const ref of scene.characters) present.add(ref.key);
			} else for (const path of scene.mentions) present.add(path);
			for (const key of present) { const row = rows.get(key); if (row) row.counts[column]!++; }
			const pov = scene.pov ? rows.get(scene.pov.key) : undefined;
			if (pov) { pov.pov[column]!++; pov.povWords[column]! += scene.metrics.words; }
		}
	});
	return [...rows.values()].filter(row => row.counts.some(Boolean)).map(row => {
		const present = row.counts.flatMap((count, index) => count ? [index] : []);
		const first = present[0] ?? null, last = present.at(-1) ?? null;
		return { ref: row.ref, counts: row.counts, pov: row.pov, povWords: row.povWords,
			cells: row.counts.map((count, index) => count / Math.max(1, books[index]!.core.scenes.length)),
			scenes: row.counts.reduce((a, b) => a + b, 0), povScenes: row.pov.reduce((a, b) => a + b, 0), first, last,
			books: present.length, gaps: first === null || last === null ? 0 : last - first + 1 - present.length };
	}).sort((left, right) => right.scenes - left.scenes || byName(left.ref.name, right.ref.name));
}

export interface CastChange {
	/** First appearance in the Series. */
	introduced: readonly TimelineRef[];
	/** Appeared in an earlier book and appears here. */
	returning: readonly TimelineRef[];
	/** Appeared in an earlier book, not in this one. */
	absent: readonly TimelineRef[];
}

/** New, returning and absent characters per book, from the presence rows (same mode). */
export function castChanges(rows: readonly SeriesCharacterRow[], books: number): CastChange[] {
	return Array.from({ length: books }, (_, book) => ({
		introduced: rows.filter(row => row.first === book).map(row => row.ref),
		returning: rows.filter(row => row.first !== null && row.first < book && row.counts[book]).map(row => row.ref),
		absent: rows.filter(row => row.first !== null && row.first < book && !row.counts[book]).map(row => row.ref),
	}));
}

export interface SeriesPovRow { ref: TimelineRef | null; scenes: readonly number[]; words: readonly number[]; totalWords: number; totalScenes: number }

/** Scenes and words per POV character in each book; scenes without a POV form their own row (null), last. */
export function seriesPov(books: readonly SeriesBook[]): SeriesPovRow[] {
	const rows = new Map<string, { ref: TimelineRef | null; scenes: number[]; words: number[] }>();
	books.forEach((book, column) => {
		for (const scene of book.core.scenes) {
			const key = scene.pov?.key ?? '';
			const row = rows.get(key) ?? { ref: scene.pov, scenes: new Array<number>(books.length).fill(0), words: new Array<number>(books.length).fill(0) };
			row.scenes[column]!++; row.words[column]! += scene.metrics.words; rows.set(key, row);
		}
	});
	return [...rows.values()].map(row => ({ ...row, totalWords: row.words.reduce((a, b) => a + b, 0), totalScenes: row.scenes.reduce((a, b) => a + b, 0) }))
		.sort((left, right) => (left.ref ? 0 : 1) - (right.ref ? 0 : 1) || right.totalWords - left.totalWords);
}

export interface SeriesPairRow { a: TimelineRef; b: TimelineRef; scenes: number; perBook: readonly number[]; firstScene: string }

/** Character pairs explicitly assigned to the same scene (POV or `saga-characters`), per book. */
export function seriesIntersections(books: readonly SeriesBook[], limit = 15): SeriesPairRow[] {
	const pairs = new Map<string, { a: TimelineRef; b: TimelineRef; perBook: number[]; firstScene: string }>();
	books.forEach((book, column) => {
		for (const scene of book.core.scenes) {
			const cast = new Map<string, TimelineRef>();
			for (const ref of [...(scene.pov ? [scene.pov] : []), ...scene.characters]) cast.set(ref.key, ref);
			const refs = [...cast.values()].sort((left, right) => left.key.localeCompare(right.key));
			for (let i = 0; i < refs.length; i++) for (let j = i + 1; j < refs.length; j++) {
				const key = `${refs[i]!.key}\0${refs[j]!.key}`;
				const pair = pairs.get(key) ?? { a: refs[i]!, b: refs[j]!, perBook: new Array<number>(books.length).fill(0), firstScene: scene.path };
				pair.perBook[column]!++; pairs.set(key, pair);
			}
		}
	});
	return [...pairs.values()].map(pair => ({ ...pair, scenes: pair.perBook.reduce((a, b) => a + b, 0) }))
		.sort((left, right) => right.scenes - left.scenes || byName(left.a.name, right.a.name) || byName(left.b.name, right.b.name)).slice(0, limit);
}

// ── Storylines ──────────────────────────────────────────────────────────────

/** A Series storyline entry as the view needs it (from Planning's `SeriesStorylineView`). */
export interface SeriesStorylineInput {
	key: string;
	kind: 'plotline' | 'thread';
	name: string;
	color: string | null;
	/** Connected through `saga-series-storyline-id` (a chain), or an unconnected local Plotline/Thread. */
	connected: boolean;
	/** More than one segment in one book: surfaced, never resolved. */
	conflict: boolean;
	/** Segments in Series order. */
	segments: readonly { projectId: string; path: string; name: string; resolved: boolean; status: string }[];
}

export type StorylineState = 'resolved' | 'ongoing' | 'unresolved';

export interface SeriesStorylineRow extends SeriesStorylineInput {
	/** Per book: whether a segment (the note) exists there. */
	segment: readonly boolean[];
	/** Per book: shown scenes linked to the storyline, and their words. */
	scenes: readonly (readonly string[])[];
	words: readonly number[];
	/** Per book: share of the book's shown scenes. */
	cells: readonly number[];
	totalScenes: number;
	totalWords: number;
	/** Book positions where it begins and last appears (segment or linked scene). */
	first: number | null;
	last: number | null;
	books: number;
	/** Books inside its span without a segment or linked scene. */
	gaps: readonly number[];
	/** Books inside its span whose segment links no shown scene. */
	silent: readonly number[];
	/** Threads: resolved somewhere (a segment's `saga-thread-resolved`), still carried by the latest book, or neither. */
	state: StorylineState | null;
	/** Threads: the first book whose segment is resolved. */
	resolvedIn: number | null;
	/** Plotlines: the latest non-empty status and its book. */
	latestStatus: { status: string; book: number } | null;
}

/**
 * Storyline continuity across books. A storyline is present in a book through its segment (explicit identity)
 * and covers the scenes linked to it there; a same-named entity in another book never joins it. A Thread is
 * resolved when any segment's note says so; otherwise it is *ongoing* when the latest book still has a segment,
 * else *unresolved*. Nothing is inferred from names or missing data.
 */
export function seriesStorylines(books: readonly SeriesBook[], entries: readonly SeriesStorylineInput[]): SeriesStorylineRow[] {
	const position = new Map(books.map(book => [book.id, book.position] as const));
	const last = books.length - 1;
	return entries.map(entry => {
		const segment = books.map(book => entry.segments.some(item => item.projectId === book.id));
		const scenes = books.map(book => book.core.scenes.filter(scene => (entry.kind === 'plotline' ? scene.plotlines : scene.threads).includes(entry.key)).map(scene => scene.path));
		const words = books.map((book, index) => book.core.scenes.filter(scene => scenes[index]!.includes(scene.path)).reduce((sum, scene) => sum + scene.metrics.words, 0));
		const present = books.flatMap((_, index) => segment[index] || scenes[index]!.length ? [index] : []);
		const first = present[0] ?? null, end = present.at(-1) ?? null;
		const gaps: number[] = [], silent: number[] = [];
		if (first !== null && end !== null) for (let index = first; index <= end; index++) {
			if (!segment[index] && !scenes[index]!.length) gaps.push(index);
			else if (segment[index] && !scenes[index]!.length && books[index]!.core.scenes.length) silent.push(index);
		}
		const resolvedSegments = entry.segments.filter(item => item.resolved).map(item => position.get(item.projectId)).filter((value): value is number => value !== undefined);
		const resolvedIn = entry.kind === 'thread' && resolvedSegments.length ? Math.min(...resolvedSegments) : null;
		const state: StorylineState | null = entry.kind !== 'thread' ? null : resolvedIn !== null ? 'resolved' : segment[last] ? 'ongoing' : 'unresolved';
		let latestStatus: SeriesStorylineRow['latestStatus'] = null;
		if (entry.kind === 'plotline') for (const item of entry.segments) {
			const book = position.get(item.projectId);
			if (book !== undefined && item.status.trim() && (!latestStatus || book >= latestStatus.book)) latestStatus = { status: item.status.trim(), book };
		}
		return { ...entry, segment, scenes, words,
			cells: scenes.map((list, index) => list.length / Math.max(1, books[index]!.core.scenes.length)),
			totalScenes: scenes.reduce((sum, list) => sum + list.length, 0), totalWords: words.reduce((a, b) => a + b, 0),
			first, last: end, books: present.length, gaps, silent, state, resolvedIn, latestStatus };
	});
}

export interface StorylineMovement { begins: readonly SeriesStorylineRow[]; continues: readonly SeriesStorylineRow[]; ends: readonly SeriesStorylineRow[]; resolved: readonly SeriesStorylineRow[] }

/**
 * Per book: storylines that begin there, continue from an earlier book, last appear there before the latest
 * book (Plotlines and unresolved Threads), and Threads resolved there.
 */
export function storylineMovement(rows: readonly SeriesStorylineRow[], books: number): StorylineMovement[] {
	return Array.from({ length: books }, (_, book) => ({
		begins: rows.filter(row => row.first === book),
		continues: rows.filter(row => row.first !== null && row.first < book && row.last !== null && row.last >= book && !row.gaps.includes(book)),
		ends: rows.filter(row => row.last === book && book < books - 1 && row.state !== 'resolved'),
		resolved: rows.filter(row => row.resolvedIn === book),
	}));
}

/** One book's own Promise/Payoff state; `summary` is null when its Canvas can't be read, which is never a zero. */
export interface SeriesPromiseBook {
	projectId: string;
	summary: PromiseSummary | null;
	/** This book's Promises, in its own manuscript order; shown only under that book. */
	promises: readonly PromiseRow[];
	/** Promise/Payoff cards outside the graph's relationships (a Payoff no Promise reaches, unreadable metadata). */
	problems: readonly PromiseCardProblem[];
	unavailable: string | null;
}

export interface SeriesPromiseTotals { promises: number; paidOff: number; unresolved: number; withIssues: number; cardProblems: number; readable: number; completion: number | null }

/** Sums only the books whose Canvas was read. Promises stay in their own book: nothing here relates two Canvases. */
export function seriesPromiseTotals(books: readonly SeriesPromiseBook[]): SeriesPromiseTotals {
	const totals = { promises: 0, paidOff: 0, unresolved: 0, withIssues: 0, cardProblems: 0, readable: 0 };
	for (const { summary, problems } of books) {
		if (!summary) continue;
		totals.readable++; totals.promises += summary.promises; totals.paidOff += summary.paidOff; totals.unresolved += summary.unresolved;
		totals.withIssues += summary.withIssues; totals.cardProblems += problems.length;
	}
	return { ...totals, completion: totals.promises ? totals.paidOff / totals.promises : null };
}

export interface ConvergenceScene { path: string; book: number; keys: readonly string[] }

/** Scenes linked to two or more Series storylines (Plotlines and Threads together), most first. */
export function storylineConvergence(books: readonly SeriesBook[]): { perBook: readonly { scenes: number; converging: number }[]; top: readonly ConvergenceScene[] } {
	const top: ConvergenceScene[] = [];
	const perBook = books.map((book, index) => {
		let converging = 0;
		for (const scene of book.core.scenes) {
			const keys = [...new Set([...scene.plotlines, ...scene.threads])];
			if (keys.length < 2) continue;
			converging++; top.push({ path: scene.path, book: index, keys });
		}
		return { scenes: book.core.scenes.length, converging };
	});
	top.sort((left, right) => right.keys.length - left.keys.length || left.book - right.book);
	return { perBook, top: top.slice(0, 15) };
}

// ── Worldbuilding ───────────────────────────────────────────────────────────

/** A shared Lore note with its applicability: Series-wide (`saga-books: []`) or the member books it lists. */
export interface SeriesLoreNoteInput extends LoreNoteInput {
	seriesWide: boolean;
	/** Member project IDs it applies to (every member when Series-wide). */
	books: readonly string[];
}

export interface SeriesLoreRow {
	path: string;
	title: string;
	type: string;
	/** Per book: shown scenes assigning it, and scenes only mentioning it. */
	assigned: readonly number[];
	mentioned: readonly number[];
	/** Book positions where it appears (assigned or mentioned). */
	appearances: readonly number[];
	first: number | null;
}

export interface SeriesLoreStatistics {
	/** Unique shared Lore notes (each counted once). */
	total: number;
	seriesWide: number;
	bookSpecific: number;
	types: readonly { type: string; notes: number; seriesWide: number; bookSpecific: number; used: number; recurring: number }[];
	/** Per book: the notes applying to it and their narrative use there; references to notes not marked for it. */
	perBook: readonly { applicable: number; assigned: number; mentioned: number; unreferenced: number; outside: number }[];
	/** Per book: notes appearing in the narrative for the first time there, by type. */
	introduced: readonly { paths: readonly string[]; byType: Readonly<Record<string, number>> }[];
	/** Notes appearing in two or more books, most books first. */
	recurring: readonly SeriesLoreRow[];
	rows: readonly SeriesLoreRow[];
	/** Catalog type order followed by unknown labels and Unclassified. */
	typeOrder: readonly string[];
}

/**
 * Shared Lore across the Series: the inventory counts each note once; appearances (explicit assignment or a
 * resolved body link in a shown scene) are counted per book. A book's utilization covers the notes that apply
 * to it; links to notes not marked for that book are counted separately, never as use.
 */
export function seriesLore(notes: readonly SeriesLoreNoteInput[], books: readonly SeriesBook[], catalogTypes: readonly string[]): SeriesLoreStatistics {
	const typeOf = (note: LoreNoteInput) => note.type ?? UNCLASSIFIED;
	const typeOrder = [...catalogTypes];
	for (const note of notes) if (!typeOrder.includes(typeOf(note))) typeOrder.push(typeOf(note));
	const byPath = new Map(notes.map(note => [note.path, note] as const));
	const assigned = new Map<string, number[]>(), mentioned = new Map<string, number[]>();
	const counter = (map: Map<string, number[]>, path: string) => { let value = map.get(path); if (!value) { value = new Array<number>(books.length).fill(0); map.set(path, value); } return value; };
	books.forEach((book, column) => {
		for (const scene of book.core.scenes) {
			const own = new Set<string>();
			for (const ref of scene.assigned) if (ref.path && byPath.has(ref.path) && !own.has(ref.path)) { own.add(ref.path); counter(assigned, ref.path)[column]!++; }
			for (const path of scene.mentions) if (byPath.has(path) && !own.has(path)) counter(mentioned, path)[column]!++;
		}
	});
	const rows: SeriesLoreRow[] = notes.map(note => {
		const a = assigned.get(note.path) ?? new Array<number>(books.length).fill(0), m = mentioned.get(note.path) ?? new Array<number>(books.length).fill(0);
		const appearances = books.flatMap((_, index) => a[index] || m[index] ? [index] : []);
		return { path: note.path, title: note.title, type: typeOf(note), assigned: a, mentioned: m, appearances, first: appearances[0] ?? null };
	});
	const types = typeOrder.map(type => {
		const own = rows.filter(row => row.type === type), ownNotes = notes.filter(note => typeOf(note) === type);
		return { type, notes: ownNotes.length, seriesWide: ownNotes.filter(note => note.seriesWide).length, bookSpecific: ownNotes.filter(note => !note.seriesWide).length,
			used: own.filter(row => row.appearances.length).length, recurring: own.filter(row => row.appearances.length > 1).length };
	}).filter(row => row.notes || catalogTypes.includes(row.type));
	const perBook = books.map((book, column) => {
		let applicable = 0, usedAssigned = 0, usedMentioned = 0, unreferenced = 0, outside = 0;
		for (const row of rows) {
			const note = byPath.get(row.path)!, applies = note.seriesWide || note.books.includes(book.id);
			const isAssigned = !!row.assigned[column], isMentioned = !isAssigned && !!row.mentioned[column];
			if (!applies) { if (isAssigned || isMentioned) outside++; continue; }
			applicable++;
			if (isAssigned) usedAssigned++; else if (isMentioned) usedMentioned++; else unreferenced++;
		}
		return { applicable, assigned: usedAssigned, mentioned: usedMentioned, unreferenced, outside };
	});
	const introduced = books.map((_, column) => {
		const paths = rows.filter(row => row.first === column).sort((left, right) => byName(left.title, right.title));
		const byType: Record<string, number> = {};
		for (const row of paths) byType[row.type] = (byType[row.type] ?? 0) + 1;
		return { paths: paths.map(row => row.path), byType };
	});
	const total = (row: SeriesLoreRow) => row.assigned.reduce((a, b) => a + b, 0) + row.mentioned.reduce((a, b) => a + b, 0);
	return {
		total: notes.length, seriesWide: notes.filter(note => note.seriesWide).length, bookSpecific: notes.filter(note => !note.seriesWide).length,
		types, perBook, introduced, rows, typeOrder,
		recurring: rows.filter(row => row.appearances.length > 1)
			.sort((left, right) => right.appearances.length - left.appearances.length || total(right) - total(left) || byName(left.title, right.title)),
	};
}

/** Scenes in a book linking to, or assigning, a note: assigned first, then mentioned-only (for prominence lists). */
export function loreReferences(row: SeriesLoreRow): number { return row.assigned.reduce((a, b) => a + b, 0) + row.mentioned.reduce((a, b) => a + b, 0); }
