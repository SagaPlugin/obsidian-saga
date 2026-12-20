import { resolveTimelineCategory, timelineEventCategoryValue, type TimelineCategory, type TimelineCategoryResolution } from './timeline-categories';
import { timelineChapterFolder, timelineChapterFolders } from './events/timeline-event';
import { narrativeLensConditionComplete, type NarrativeLensCondition, type NarrativeLensQuery } from '../binder/narrative-lens';

/**
 * The project Timeline Bases view's model: pure derivation from event-note frontmatter, the effective category
 * catalog and the manuscript's scene order. Nothing here is persisted; the event notes stay authoritative.
 */

export type TimelineMode = 'world' | 'manuscript';
/** Which Timeline shows an event: its project's own, or its Series' combined one. */
export type TimelineScope = 'project' | 'series';
/** `period`: a duration (an event with an End date), read everywhere but the Timeline view as some point inside it. */
export type TimelineDatePrecision = 'year' | 'month' | 'day' | 'period';

export interface TimelineWorldDate {
	year: number;
	month: number | null;
	day: number | null;
	precision: TimelineDatePrecision;
	/** First day of the stated period (day number, proleptic Gregorian). */
	start: number;
	/** Day after the stated period, so an imprecise date keeps its whole span instead of an invented day. */
	end: number;
	/**
	 * Only on a date placed through a custom calendar context (`TimelineModelContext.calendar`): `start`/`end` are
	 * then in the selected display calendar's smallest units, `precision` is `day` exactly when the span is one such
	 * unit (else `year`, a whole coarse span), and `year`/`month`/`day` carry no meaning. Absent on Standard dates.
	 */
	calendar?: TimelineCalendarDate;
	/**
	 * Only on a duration (`precision: 'period'`): `start` is its Date's start and `end` its End date's end, and
	 * `year`/`month`/`day` are the Date's (Standard). Absent on every moment.
	 */
	period?: TimelinePeriod;
}

export interface TimelinePeriod {
	/** The stated start and end, each as its own date label (Standard `4 Oct 2026`; custom, its calendar's label). */
	from: string;
	to: string;
	/** End of the start's own stated period, in the same units as `start`: where the duration begins. */
	startEnd: number;
}

export interface TimelineCalendarDate {
	/** The span on the selected calendar: exact unit names, or a truthful "Within …" range. */
	label: string;
	/** The date as its note states it, with its calendar. */
	original: string;
	/** The original local scope: Time and Event order refine order only between Events sharing it. */
	key: string;
}

/** How a calendar context places one Event (see docs/custom-calendars.md#timeline-and-event-details). */
export type TimelineCalendarPlacement =
	/** Standard facts on the Standard scale: the unchanged Standard reading. */
	| { kind: 'native' }
	| { kind: 'placed'; date: TimelineWorldDate; dateText: string; timeText: string; dayPart: number | null; timeKind?: 'exact' | 'phase'; endText?: string }
	/** Undated in its calendar, or facts needing repair: the existing unpositioned case. */
	| { kind: 'unplaced'; dateText: string; timeText: string; endText?: string }
	/** Dated, but no valid conversion reaches the selected calendar: left off the World axis, with the reason. */
	| { kind: 'excluded'; dateText: string; timeText: string; reason: string; endText?: string };

export interface TimelineCalendarPlacer {
	place(frontmatter: Record<string, unknown> | null | undefined): TimelineCalendarPlacement;
}

// Days from 1970-01-01 in the proleptic Gregorian calendar, for any integer year (no JS Date two-digit-year quirks).
export function timelineDayNumber(year: number, month: number, day: number): number {
	const y = year - (month <= 2 ? 1 : 0);
	const era = Math.floor(y / 400);
	const yoe = y - era * 400;
	const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
	return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}

export function timelineCivilDate(dayNumber: number): { year: number; month: number; day: number } {
	const z = Math.floor(dayNumber) + 719468;
	const era = Math.floor(z / 146097);
	const doe = z - era * 146097;
	const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
	const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
	const mp = Math.floor((5 * doy + 2) / 153);
	const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
	const month = mp < 10 ? mp + 3 : mp - 9;
	return { year: yoe + era * 400 + (month <= 2 ? 1 : 0), month, day };
}

const nextMonth = (year: number, month: number) => month === 12 ? timelineDayNumber(year + 1, 1, 1) : timelineDayNumber(year, month + 1, 1);

function worldDate(year: number, month: number | null, day: number | null): TimelineWorldDate | null {
	if (!Number.isSafeInteger(year)) return null;
	if (month === null) return { year, month, day: null, precision: 'year', start: timelineDayNumber(year, 1, 1), end: timelineDayNumber(year + 1, 1, 1) };
	if (month < 1 || month > 12) return null;
	if (day === null) return { year, month, day, precision: 'month', start: timelineDayNumber(year, month, 1), end: nextMonth(year, month) };
	const start = timelineDayNumber(year, month, day);
	if (day < 1 || start >= nextMonth(year, month)) return null;
	return { year, month, day, precision: 'day', start, end: start + 1 };
}

/**
 * Reads an event Date at the precision it states: `YYYY`, `YYYY-MM` or `YYYY-MM-DD` (a leading `-` for years
 * before year 0; a trailing time part is ignored here). Missing precision is kept, never filled in.
 */
export function parseTimelineDate(value: unknown): TimelineWorldDate | null {
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? null : worldDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
	}
	if (typeof value === 'number') return Number.isInteger(value) ? worldDate(value, null, null) : null;
	if (typeof value !== 'string') return null;
	const match = /^(-?\d{1,6})(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:[T ].*)?$/u.exec(value.trim());
	if (!match) return null;
	return worldDate(Number(match[1]), match[2] === undefined ? null : Number(match[2]), match[3] === undefined ? null : Number(match[3]));
}

/**
 * Times of day Time is written in, as a fraction of the day. Checked in order, so `afternoon` wins over `noon`
 * and `midnight` over `night`. Midnight closes the day it belongs to.
 */
const DAY_PART_WORDS: readonly (readonly [RegExp, number])[] = [
	[/\bmidnight\b/u, 0.97],
	[/\b(?:small hours|before dawn|predawn|pre-dawn)\b/u, 0.12],
	[/\bafternoon\b/u, 0.62],
	[/\b(?:midday|mid-day|noon|noontime)\b/u, 0.5],
	[/\bforenoon\b/u, 0.42],
	[/\bmorning\b/u, 0.32],
	[/\b(?:dawn|daybreak|sunrise)\b/u, 0.22],
	[/\b(?:dusk|sunset|twilight|sundown)\b/u, 0.74],
	[/\bevening\b/u, 0.8],
	[/\b(?:night|nighttime|night-time)\b/u, 0.9],
];

/** Labelled parts of the day for the axis when zoomed in to days (positions match DAY_PART_WORDS). */
export const TIMELINE_DAY_PARTS: readonly { label: string; at: number }[] = [
	{ label: 'Dawn', at: 0.22 }, { label: 'Morning', at: 0.32 }, { label: 'Noon', at: 0.5 },
	{ label: 'Afternoon', at: 0.62 }, { label: 'Evening', at: 0.8 }, { label: 'Night', at: 0.9 },
];

const DAY_PART_PRIORITY = ['Noon', 'Morning', 'Evening', 'Night', 'Afternoon', 'Dawn']
	.map(label => TIMELINE_DAY_PARTS.find(part => part.label === label)!);

/**
 * Time names a part of the day (Morning, Noon, Afternoon, Evening, Night, Dawn, Dusk…, with an optional `early`
 * or `late`); it becomes a fraction of the day used for ordering and spacing within that day. A clock time
 * (`14:05`, `2 pm`) is understood too. Anything else is shown but not ordered by.
 */
export function timelineDayPhase(text: string): boolean {
	return DAY_PART_WORDS.some(([pattern]) => pattern.test(text.toLocaleLowerCase()));
}
export function parseTimelineTime(value: unknown): { text: string; dayPart: number | null } {
	const text = typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
	const lower = text.toLocaleLowerCase();
	const word = DAY_PART_WORDS.find(([pattern]) => pattern.test(lower));
	if (word) {
		const shift = /\bearly\b/u.test(lower) ? -0.05 : /\blate\b/u.test(lower) ? 0.05 : 0;
		return { text, dayPart: Math.min(0.99, Math.max(0.01, word[1] + shift)) };
	}
	const match = /^(\d{1,2})(?:[:.](\d{2}))?\s*([ap])?\.?\s*(?:m\.?)?$/iu.exec(text);
	if (!match || (match[2] === undefined && !match[3])) return { text, dayPart: null };
	let hours = Number(match[1]);
	const minutes = match[2] === undefined ? 0 : Number(match[2]);
	if (minutes > 59) return { text, dayPart: null };
	if (match[3]) {
		if (hours < 1 || hours > 12) return { text, dayPart: null };
		hours = hours % 12 + (match[3].toLowerCase() === 'p' ? 12 : 0);
	} else if (hours > 23) return { text, dayPart: null };
	return { text, dayPart: (hours * 60 + minutes) / 1440 };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const monthName = (month: number) => MONTHS[month - 1] ?? String(month);

/** The date as stated: `1020`, `Mar 1020` or `12 Mar 1020`; a duration `4 Oct 1020 – 14 Oct 1020`. */
export function formatTimelineDate(date: TimelineWorldDate): string {
	if (date.calendar) return date.calendar.label;
	if (date.period) return timelineRangeLabel(date.period.from, date.period.to);
	if (date.precision === 'year') return String(date.year);
	if (date.precision === 'month') return `${monthName(date.month!)} ${date.year}`;
	return `${date.day} ${monthName(date.month!)} ${date.year}`;
}

/** A duration's range as written everywhere: `start – end`. */
export const timelineRangeLabel = (from: string, to: string): string => `${from} – ${to}`;

/** Why an event whose End date can't form a range with its Date stays unplaced (never swapped, clamped or dropped). */
export const TIMELINE_RANGE_REPAIR = 'Date range needs repair';

/** The Standard End date property: a duration's end, read by `parseTimelineDate` like Date. Empty or absent = a moment. */
export const TIMELINE_END_DATE_PROPERTY = 'End date';

/**
 * A duration from its stated start and end: the end may not begin before the start begins, and the interval is
 * `[start.start, end.end)`, so an End date equal to the Date is that whole period. null for an invalid range.
 */
export function timelinePeriodDate(start: TimelineWorldDate, end: TimelineWorldDate): TimelineWorldDate | null {
	if (end.start < start.start) return null;
	return { year: start.year, month: start.month, day: start.day, precision: 'period', start: start.start, end: end.end,
		period: { from: formatTimelineDate(start), to: formatTimelineDate(end), startEnd: start.end } };
}

// ── Links ───────────────────────────────────────────────────────────────────

/** A wikilink value (`[[target|alias]]`) or plain text naming a note. */
export function parseTimelineLink(value: unknown): { target: string; alias: string | null; link: boolean } | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	const match = /^!?\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/u.exec(trimmed);
	if (!match) return { target: trimmed, alias: null, link: false };
	const target = match[1]!.split('#')[0]!.trim();
	return target ? { target, alias: match[2]?.trim() || null, link: true } : null;
}

export interface TimelineRef {
	/** Resolved note path, else `text:<lowercased name>` so unresolved values still group and filter. */
	key: string;
	name: string;
	path: string | null;
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/iu, '');

export function timelineRef(value: unknown, sourcePath: string, resolve: (target: string, sourcePath: string) => string | null): TimelineRef | null {
	const link = parseTimelineLink(value);
	if (!link) return null;
	const path = resolve(link.target, sourcePath);
	const name = link.alias ?? (path ? baseName(path) : baseName(link.target));
	return { key: path ?? `text:${name.toLocaleLowerCase()}`, name, path };
}

// ── Manuscript ──────────────────────────────────────────────────────────────

export interface TimelineChapter {
	number: number;
	folder: string;
	name: string;
	/** Index of the chapter's first scene on the manuscript axis. */
	firstScene: number;
}

export interface TimelineManuscript {
	scenes: readonly string[];
	sceneIndex: ReadonlyMap<string, number>;
	chapters: readonly TimelineChapter[];
	/** Chapter number of each scene that has one. */
	sceneChapter: ReadonlyMap<string, number>;
	/** Series scope only: each member's block of scene slots, in Series order (see `timelineSeriesManuscript`). */
	projects?: readonly TimelineManuscriptProject[];
}

/** A Series member's block on the Series manuscript axis. */
export interface TimelineManuscriptProject {
	id: string;
	name: string;
	/** Axis index of the project's first slot. */
	firstScene: number;
	sceneCount: number;
}

/** A Series member as its events carry it: identity only, never styling. */
export interface TimelineProjectRef {
	id: string;
	name: string;
	/** Position in the Series' project order (0-based). */
	order: number;
}

/** Scene positions and Chapters (Planning's Folder ↔ Chapter rule) from the manuscript's ordered scene paths. */
export function timelineManuscript(manuscriptRoot: string | null, scenePaths: readonly string[], cut?: (path: string) => boolean): TimelineManuscript {
	const sceneIndex = new Map(scenePaths.map((path, index) => [path, index] as const));
	if (manuscriptRoot === null) return { scenes: scenePaths, sceneIndex, chapters: [], sceneChapter: new Map() };
	// Scenes cut from the manuscript keep their order; only active Chapters are numbered (see `timelineChapterFolders`).
	const folders = cut ? timelineChapterFolders(manuscriptRoot, scenePaths, cut) : timelineChapterFolders(manuscriptRoot, scenePaths);
	const number = new Map(folders.map((folder, index) => [folder, index + 1] as const));
	const sceneChapter = new Map<string, number>();
	const first = new Map<number, number>();
	scenePaths.forEach((path, index) => {
		const folder = timelineChapterFolder(manuscriptRoot, path);
		const chapter = folder === null ? undefined : number.get(folder);
		if (chapter === undefined) return;
		sceneChapter.set(path, chapter);
		if (!first.has(chapter)) first.set(chapter, index);
	});
	const chapters = folders.map((folder, index) => ({ number: index + 1, folder, name: baseName(folder), firstScene: first.get(index + 1) ?? 0 }));
	return { scenes: scenePaths, sceneIndex, chapters, sceneChapter };
}

// ── Events ──────────────────────────────────────────────────────────────────

export interface TimelineEventInput {
	path: string;
	/** The note name: what happened. */
	title: string;
	frontmatter: Record<string, unknown> | null | undefined;
}

export interface TimelineEventItem {
	path: string;
	title: string;
	/** Date as written (shown even when it can't be positioned). */
	dateText: string;
	date: TimelineWorldDate | null;
	timeText: string;
	/** Time as a fraction of the day (Morning ≈ 0.32…); null when Time is empty or not a time of day. */
	dayPart: number | null;
	groupOrder: number | null;
	category: TimelineCategoryResolution;
	scene: TimelineRef | null;
	chapter: number | null;
	chapterName: string | null;
	characters: TimelineRef[];
	location: TimelineRef | null;
	/**
	 * Plotline / Thread filter values of the event's Scene (empty without a Scene, or without storyline data): local
	 * IDs in a project Timeline, Series storyline entry keys in the Series Timeline.
	 */
	plotlines: readonly string[];
	threads: readonly string[];
	/** Manuscript slot: the Scene's index + 0.5, or a Chapter-only event's Chapter start; null when neither places it. */
	manuscript: number | null;
	/**
	 * Axis positions (days / scene slots). Events sharing a day or a scene are spread across it one after another
	 * in their sort order, following Time where it is known, so none sit on the same spot (`timelineEventItems`).
	 */
	worldX: number | null;
	manuscriptX: number | null;
	/** Series scope only: the member project owning the event note. */
	project?: TimelineProjectRef;
	/** Calendar context only: what kind of Time `dayPart` comes from; a phase and a clock time never order each other. */
	timeKind?: 'exact' | 'phase';
	/** Calendar context only: why the event is not on the selected display calendar (World time leaves it out). */
	calendarExclusion?: string;
	/** Only when the note states an End date: that date as written (searchable; the range itself is `date`). */
	endText?: string;
	/**
	 * Manuscript content exclusion: the Event's Scene is cut from the manuscript on its own (`scene`), or it belongs
	 * to a cut Chapter (`chapter`, with that Chapter's title, which has no number while it is cut). Absent when active.
	 */
	cut?: { kind: 'scene' | 'chapter'; chapter: string | null };
}

/** What the model needs to mark Events connected to cut material (manuscript content exclusion). */
export interface TimelineCutContext {
	/** A cut scene: `chapter` with its folder when it is cut with its Chapter, `scene` when cut on its own; null when active. */
	scene(path: string): { kind: 'scene' | 'chapter'; folder: string | null } | null;
	/** The cut Chapter folder a Chapter-only Event belongs to while that Chapter has no number, or null. */
	chapterOf(eventPath: string): string | null;
}

export interface TimelineModelContext {
	categories: readonly TimelineCategory[];
	/** Resolves a link target (from the event note) to a note path. */
	resolveLink: (target: string, sourcePath: string) => string | null;
	manuscript: TimelineManuscript;
	/** The scene → Plotline/Thread membership (Planning's), or null when it isn't available. */
	storylines?: TimelineSceneStorylines | null;
	/** Custom calendar placement on one selected display calendar; absent = the Standard reading, unchanged. */
	calendar?: TimelineCalendarPlacer | null;
	/** Marks Events connected to cut material; absent = no markers. */
	cut?: TimelineCutContext | null;
}

export interface TimelineSceneStorylines {
	scenePlotlines: (scenePath: string) => readonly string[];
	sceneThreads: (scenePath: string) => readonly string[];
}

/** A Plotline or Thread as the filter shows it (a Series storyline entry in the Series Timeline). */
export interface TimelineStoryline {
	id: string;
	name: string;
	color: string | null;
	/** Tooltip detail, e.g. the Series books a storyline runs through. */
	detail?: string;
}

function property(frontmatter: Record<string, unknown> | null | undefined, name: string): unknown {
	if (!frontmatter) return undefined;
	if (name in frontmatter) return frontmatter[name];
	const wanted = name.toLocaleLowerCase();
	const key = Object.keys(frontmatter).find(candidate => candidate.trim().toLocaleLowerCase() === wanted);
	return key === undefined ? undefined : frontmatter[key];
}

function finiteNumber(value: unknown): number | null {
	const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
	return Number.isFinite(parsed) ? parsed : null;
}

const displayText = (value: unknown): string => value instanceof Date ? value.toISOString().slice(0, 10)
	: typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';

/** Whether a stored value states anything: an empty or absent End date is a moment. */
const statedValue = (value: unknown): boolean => value !== undefined && value !== null && !(typeof value === 'string' && !value.trim());

/**
 * The Standard reading of an event's Date and, when stated, its End date. A moment reads exactly as Date alone. A
 * duration needs both readable, the end not beginning before the start: `dateText` is then `Date – End date` as
 * written. Anything else is unplaced with `TIMELINE_RANGE_REPAIR`. `endText` is the End date as written, if any.
 */
export function timelineStandardDate(frontmatter: Record<string, unknown> | null | undefined): { date: TimelineWorldDate | null; dateText: string; endText: string | null } {
	const rawDate = property(frontmatter, 'Date'), rawEnd = property(frontmatter, TIMELINE_END_DATE_PROPERTY);
	if (!statedValue(rawEnd)) return { date: parseTimelineDate(rawDate), dateText: displayText(rawDate), endText: null };
	const start = parseTimelineDate(rawDate), end = parseTimelineDate(rawEnd), endText = displayText(rawEnd);
	const date = start && end ? timelinePeriodDate(start, end) : null;
	return date ? { date, dateText: timelineRangeLabel(displayText(rawDate), endText), endText } : { date: null, dateText: TIMELINE_RANGE_REPAIR, endText };
}

export function timelineEventItem(input: TimelineEventInput, context: TimelineModelContext): TimelineEventItem {
	const frontmatter = input.frontmatter;
	const placement = context.calendar?.place(frontmatter);
	const custom = placement && placement.kind !== 'native' ? placement : null;
	const standard = custom ? null : timelineStandardDate(frontmatter);
	const date = custom ? custom.kind === 'placed' ? custom.date : null : standard!.date;
	const parsedTime = custom ? { text: custom.timeText, dayPart: custom.kind === 'placed' ? custom.dayPart : null } : parseTimelineTime(property(frontmatter, 'Time'));
	// A duration spans whole periods, so it has no Time: a stored one stays in the note (Event Details offers to clear
	// it) but is never shown, searched, positioned or ordered by.
	const time = date?.precision === 'period' ? { text: '', dayPart: null } : parsedTime;
	const scene = timelineRef(property(frontmatter, 'Scene'), input.path, context.resolveLink);
	const { manuscript } = context;
	const sceneIndex = scene?.path ? manuscript.sceneIndex.get(scene.path) : undefined;
	const stored = finiteNumber(property(frontmatter, 'Chapter'));
	// An event with a Scene is in that Scene's Chapter, whatever number its note stores (owner decision): none when the
	// Scene is missing, outside this manuscript, directly in its root or in a cut Chapter. The stored one counts without a Scene.
	const chapter = scene ? scene.path ? manuscript.sceneChapter.get(scene.path) ?? null : null
		: stored !== null && Number.isInteger(stored) && stored > 0 ? stored : null;
	const chapterRecord = chapter === null ? undefined : manuscript.chapters[chapter - 1];
	// An Event in a cut scene, or in a cut Chapter (by its Scene, or remembered for a Chapter-only Event), is marked.
	const cutScene = scene?.path ? context.cut?.scene(scene.path) ?? null : null;
	const cutFolder = cutScene ? cutScene.folder : !scene && chapter === null ? context.cut?.chapterOf(input.path) ?? null : null;
	const cut = cutScene || cutFolder ? { kind: cutScene?.kind ?? 'chapter', chapter: cutFolder ? baseName(cutFolder).replace(/^\d+_+/u, '') : null } as const : null;
	// An explicit but unresolved/out-of-manuscript Scene is not a Chapter-only
	// assertion. Keep it unpositioned instead of displaying a different Scene.
	const chapterPosition = !scene ? chapterRecord?.firstScene ?? null : null;
	const rawCharacters = property(frontmatter, 'Characters');
	const characters = (Array.isArray(rawCharacters) ? rawCharacters : [rawCharacters])
		.flatMap(value => timelineRef(value, input.path, context.resolveLink) ?? []);
	return {
		path: input.path,
		title: input.title,
		dateText: custom ? custom.dateText : standard!.dateText,
		date,
		timeText: time.text,
		dayPart: time.dayPart,
		groupOrder: finiteNumber(property(frontmatter, 'Group order')),
		category: resolveTimelineCategory(context.categories, timelineEventCategoryValue(frontmatter ?? undefined)),
		scene,
		chapter,
		chapterName: chapterRecord?.name ?? null,
		characters: characters.filter((ref, index) => characters.findIndex(other => other.key === ref.key) === index),
		location: timelineRef(property(frontmatter, 'Location'), input.path, context.resolveLink),
		plotlines: scene?.path && context.storylines ? [...context.storylines.scenePlotlines(scene.path)] : [],
		threads: scene?.path && context.storylines ? [...context.storylines.sceneThreads(scene.path)] : [],
		// A scene sits in the middle of its slot; a Chapter-only event at the Chapter's start.
		manuscript: sceneIndex !== undefined ? sceneIndex + 0.5 : chapterPosition,
		// Unspread defaults; `timelineEventItems` spreads events that share a day or scene.
		// A duration sits exactly at its start: it is drawn as its own extent and never spread among the moments of its day.
		worldX: date ? date.start + (date.precision === 'day' ? time.dayPart ?? 0.1 : date.precision === 'period' ? 0 : 0.05) : null,
		manuscriptX: sceneIndex !== undefined ? sceneIndex + 0.5 : chapterPosition !== null ? chapterPosition + 0.5 : null,
		...custom?.kind === 'placed' && custom.timeKind ? { timeKind: custom.timeKind } : {},
		...custom?.kind === 'excluded' ? { calendarExclusion: custom.reason } : {},
		...cut ? { cut } : {},
		...standard?.endText != null ? { endText: standard.endText } : custom?.endText != null ? { endText: custom.endText } : {},
	};
}

/**
 * Strictly increasing positions within [lo, hi] for items already in their final order, at least one gap apart,
 * each as close to its wanted position as that allows (least squares): a run that can't all sit where it wants is
 * centred on its wishes instead of being pushed along after its first item, so a crowded Noon stays around noon
 * rather than drifting into the afternoon. Order never changes. `weights` (default 1) say how much each wish
 * counts; a weak one (an event without a time of day) yields to anchored neighbours. Too many items fall back to
 * even spacing.
 */
export function spreadTimelinePositions(wanted: readonly number[], lo: number, hi: number, weights?: readonly number[]): number[] {
	const count = wanted.length;
	if (!count) return [];
	const gap = count > 1 ? Math.min(0.15, (hi - lo) / count) : 0;
	// With p[i] = q[i] + i·gap, the gap constraint is q non-decreasing: weighted isotonic regression of
	// wanted[i] − i·gap (pool adjacent violators), then clamped so every position stays inside [lo, hi].
	const blocks: { value: number; weight: number; size: number }[] = [];
	for (let index = 0; index < count; index++) {
		let block = { value: wanted[index]! - index * gap, weight: Math.max(1e-6, weights?.[index] ?? 1), size: 1 };
		while (blocks.length && blocks[blocks.length - 1]!.value >= block.value) {
			const last = blocks.pop()!;
			const weight = last.weight + block.weight;
			block = { value: (last.value * last.weight + block.value * block.weight) / weight, weight, size: last.size + block.size };
		}
		blocks.push(block);
	}
	const top = hi - (count - 1) * gap;
	if (top < lo - 1e-9) return wanted.map((_, index) => count === 1 ? (lo + hi) / 2 : lo + index * (hi - lo) / (count - 1));
	const positions: number[] = [];
	for (const block of blocks) {
		const value = Math.min(top, Math.max(lo, block.value));
		for (let index = 0; index < block.size; index++) positions.push(value + positions.length * gap);
	}
	return positions;
}

/** Order inside one manuscript slot: Chapter-only events first, then Group/Event order, then world order. */
function compareWithinSlot(left: TimelineEventItem, right: TimelineEventItem): number {
	const chapterOnly = (event: TimelineEventItem) => event.manuscript !== null && Number.isInteger(event.manuscript) ? 0 : 1;
	return chapterOnly(left) - chapterOnly(right) || nullsLast(left.groupOrder, right.groupOrder) || compareTimelineWorld(left, right);
}

function groupBy<T>(items: readonly T[], key: (item: T) => number | null): Map<number, T[]> {
	const groups = new Map<number, T[]>();
	for (const item of items) {
		const value = key(item);
		if (value === null) continue;
		const group = groups.get(value);
		if (group) group.push(item);
		else groups.set(value, [item]);
	}
	return groups;
}

export function timelineEventItems(inputs: readonly TimelineEventInput[], context: TimelineModelContext): TimelineEventItem[] {
	return spreadTimelineEvents(inputs.map(input => timelineEventItem(input, context)));
}

/** Gives events that share a day, or a manuscript slot, distinct positions in their order. */
function spreadTimelineEvents(events: TimelineEventItem[]): TimelineEventItem[] {
	// World: every event anchored to one day (a year/month event to its period's first day) shares that day,
	// in world order; a known time of day is kept where the spacing allows.
	// Durations stay out: moments sharing a duration's first day spread exactly as they would without it.
	for (const [day, group] of groupBy(events, event => event.date && event.date.precision !== 'period' ? event.date.start : null)) {
		group.sort(compareTimelineWorld);
		const wanted = group.map(event => event.date!.precision !== 'day' ? 0.02 : event.dayPart ?? 0.08);
		// Only a time of day is a real anchor; the rest just keep their place in the order.
		const weights = group.map(event => event.date!.precision === 'day' && event.dayPart !== null ? 1 : 0.05);
		spreadTimelinePositions(wanted, 0.04, 0.96, weights).forEach((position, index) => { group[index]!.worldX = day + position; });
	}
	// Manuscript: events of one scene (and Chapter-only events at its Chapter's first scene) share its slot.
	for (const [slot, group] of groupBy(events, event => event.manuscript === null ? null : Math.floor(event.manuscript))) {
		group.sort(compareWithinSlot);
		group.forEach((event, index) => { event.manuscriptX = slot + (index + 1) / (group.length + 1); });
	}
	return events;
}

// ── Series scope ────────────────────────────────────────────────────────────

/** One free slot between two members' blocks, so books never read as one continuous manuscript. */
const SERIES_PROJECT_GAP = 1;

/**
 * The Series manuscript axis: each member's own scene order as one block, blocks in Series order with a gap
 * between them. A project without scenes still gets one slot, so its boundary shows. Chapters keep their
 * project-local numbers; only their axis positions move.
 */
export function timelineSeriesManuscript(parts: readonly { project: TimelineProjectRef; manuscript: TimelineManuscript }[]):
	{ manuscript: TimelineManuscript; offsets: ReadonlyMap<string, number> } {
	const scenes: string[] = [];
	const sceneIndex = new Map<string, number>();
	const chapters: TimelineChapter[] = [];
	const sceneChapter = new Map<string, number>();
	const projects: TimelineManuscriptProject[] = [];
	const offsets = new Map<string, number>();
	for (const { project, manuscript } of parts) {
		if (scenes.length) for (let gap = 0; gap < SERIES_PROJECT_GAP; gap++) scenes.push('');
		const offset = scenes.length;
		offsets.set(project.id, offset);
		manuscript.scenes.forEach((path, index) => { scenes.push(path); sceneIndex.set(path, offset + index); });
		if (!manuscript.scenes.length) scenes.push('');
		for (const chapter of manuscript.chapters) chapters.push({ ...chapter, firstScene: chapter.firstScene + offset });
		for (const [path, chapter] of manuscript.sceneChapter) sceneChapter.set(path, chapter);
		projects.push({ id: project.id, name: project.name, firstScene: offset, sceneCount: manuscript.scenes.length });
	}
	return { manuscript: { scenes, sceneIndex, chapters, sceneChapter, projects }, offsets };
}

/**
 * Events of every Series member on one axis. Each project's events resolve against its own manuscript (Scene,
 * Chapter), then move into its block of the Series manuscript; World time is shared, and events of different
 * projects on the same day are spread together, so none share a spot. Every event keeps its project.
 */
export function timelineSeriesEventItems(parts: readonly {
	project: TimelineProjectRef; inputs: readonly TimelineEventInput[]; manuscript: TimelineManuscript;
	/** The member's scene → Series storyline keys, or absent when the Series has no storyline data. */
	storylines?: TimelineSceneStorylines | null;
}[], context: Omit<TimelineModelContext, 'manuscript' | 'storylines'>): { events: TimelineEventItem[]; manuscript: TimelineManuscript } {
	const { manuscript, offsets } = timelineSeriesManuscript(parts);
	const events = parts.flatMap(part => {
		const offset = offsets.get(part.project.id) ?? 0;
		return part.inputs.map(input => {
			const event = timelineEventItem(input, { ...context, manuscript: part.manuscript, storylines: part.storylines ?? null });
			event.project = part.project;
			if (event.manuscript !== null) event.manuscript += offset;
			if (event.manuscriptX !== null) event.manuscriptX += offset;
			return event;
		});
	});
	return { events: spreadTimelineEvents(events), manuscript };
}

// ── Ordering ────────────────────────────────────────────────────────────────

/** Standard moments only: a duration is ranked by its measured span (`compareTimelineWorld`). */
const PRECISION_RANK: Record<Exclude<TimelineDatePrecision, 'period'>, number> = { year: 0, month: 1, day: 2 };
const precisionRank = (precision: TimelineDatePrecision): number => precision === 'period' ? 0 : PRECISION_RANK[precision];
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const nullsLast = (left: number | null, right: number | null) =>
	left === right ? 0 : left === null ? 1 : right === null ? -1 : left - right;

/**
 * World order: Date → Time → Group/Event order → manuscript position → title → path. Undated events last. A
 * coarser date (the year as a whole) precedes days starting at the same point; an empty or unrecognized Time
 * sorts before that day's times of day, since it can't be placed within it.
 */
export function compareTimelineWorld(left: TimelineEventItem, right: TimelineEventItem): number {
	if (left.date && right.date) {
		// Calendar-context dates and durations rank coarser first by their measured span (Standard: year > month > day,
		// the same order).
		const coarser = left.date.calendar || right.date.calendar || left.date.precision === 'period' || right.date.precision === 'period'
			? (right.date.end - right.date.start) - (left.date.end - left.date.start)
			: precisionRank(left.date.precision) - precisionRank(right.date.precision);
		const byDate = left.date.start - right.date.start || coarser;
		if (byDate) return byDate;
		if (left.date.precision === 'day') {
			const byTime = (left.dayPart ?? -1) - (right.dayPart ?? -1);
			if (byTime) return byTime;
		}
	} else if (left.date || right.date) return left.date ? -1 : 1;
	return nullsLast(left.groupOrder, right.groupOrder) || nullsLast(left.manuscript, right.manuscript)
		|| collator.compare(left.title, right.title) || (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

/** Reader order: slot, then Chapter-only first, Group/Event order and world order within it. Outside the manuscript last. */
export function compareTimelineManuscript(left: TimelineEventItem, right: TimelineEventItem): number {
	const slot = (event: TimelineEventItem) => event.manuscript === null ? null : Math.floor(event.manuscript);
	return nullsLast(slot(left), slot(right)) || compareWithinSlot(left, right);
}

export function sortTimelineEvents(events: readonly TimelineEventItem[], mode: TimelineMode): TimelineEventItem[] {
	return [...events].sort(mode === 'world' ? compareTimelineWorld : compareTimelineManuscript);
}

/**
 * The events immediately before and after `path` in World order (`compareTimelineWorld`, the order the World axis
 * places them in). Only dated events have a World position: undated events are never stepped to, and an undated
 * (or absent) `path` has no neighbours at all (null) rather than an invented place at the end.
 */
export function timelineWorldNeighbors(events: readonly TimelineEventItem[], path: string):
	{ previous: TimelineEventItem | null; next: TimelineEventItem | null } | null {
	const dated = events.filter(event => event.date !== null).sort(compareTimelineWorld);
	const index = dated.findIndex(event => event.path === path);
	return index < 0 ? null : { previous: dated[index - 1] ?? null, next: dated[index + 1] ?? null };
}

export const timelinePosition = (event: TimelineEventItem, mode: TimelineMode): number | null =>
	mode === 'world' ? event.worldX : event.manuscriptX;

/** Strictly earlier: its stated period ends before the other begins, or both have times of day on the same day. */
function earlierInWorld(event: TimelineEventItem, other: TimelineEventItem): boolean {
	const date = event.date!, otherDate = other.date!;
	if (date.end <= otherDate.start) return true;
	// Calendar dates: Time orders only inside one original scope, and a phase never orders against a clock time.
	if ((date.calendar || otherDate.calendar) && (date.calendar?.key !== otherDate.calendar?.key || event.timeKind !== other.timeKind)) return false;
	return date.precision === 'day' && otherDate.precision === 'day' && date.start === otherDate.start
		&& event.dayPart !== null && other.dayPart !== null && event.dayPart < other.dayPart;
}

/**
 * Manuscript-order cues: each dated event's 1-based chronological rank, and whether it happens earlier in world
 * time than the dated event read just before it (a jump back, e.g. a flashback).
 */
export function timelineReadingCues(events: readonly TimelineEventItem[]): Map<string, { rank: number; earlier: boolean }> {
	const cues = new Map<string, { rank: number; earlier: boolean }>();
	sortTimelineEvents(events.filter(event => event.date), 'world').forEach((event, index) => cues.set(event.path, { rank: index + 1, earlier: false }));
	let previous: TimelineEventItem | null = null;
	for (const event of sortTimelineEvents(events.filter(item => item.manuscript !== null && item.date), 'manuscript')) {
		if (previous && previous.manuscript !== event.manuscript && earlierInWorld(event, previous)) cues.get(event.path)!.earlier = true;
		previous = event;
	}
	return cues;
}

// ── Filters and search ──────────────────────────────────────────────────────

/** Filter value selecting events without that property. */
export const TIMELINE_FILTER_NONE = '__none__';

export interface TimelineFilters {
	/** '' = all, a category ID (also unresolved IDs), or TIMELINE_FILTER_NONE. */
	category: string;
	/** '' = all, a Chapter number, or TIMELINE_FILTER_NONE. */
	chapter: string;
	/** '' = all, a Plotline / Thread ID (of the event's Scene), or TIMELINE_FILTER_NONE. */
	plotline: string;
	thread: string;
	/** Series scope: '' = all, or a member project ID. */
	project: string;
	/** '' = all, else one `TimelineEventType`. */
	type: string;
}

export const EMPTY_TIMELINE_FILTERS: TimelineFilters = { category: '', chapter: '', plotline: '', thread: '', project: '', type: '' };

/** What an event is: a moment, or a duration (an event that states an End date, including one whose range needs repair). */
export type TimelineEventType = 'moment' | 'duration';
export function timelineEventType(event: TimelineEventItem): TimelineEventType {
	return event.date?.precision === 'period' || event.endText !== undefined ? 'duration' : 'moment';
}
export const timelineIsDuration = (event: TimelineEventItem): boolean => event.date?.precision === 'period';

/** The Type filter's choices, offered only once some event is a duration (a moment-only Timeline has no Type group). */
export function timelineTypeOptions(events: readonly TimelineEventItem[]): TimelineFilterOption[] {
	return events.some(event => timelineEventType(event) === 'duration')
		? [{ value: 'moment', label: 'Moment', icon: 'dot' }, { value: 'duration', label: 'Duration', icon: 'move-horizontal' }] : [];
}

/** The Chapter filter value of an event: its number, qualified by its project in Series scope (each book numbers its own). */
export function timelineChapterValue(event: TimelineEventItem): string {
	return event.chapter === null ? TIMELINE_FILTER_NONE : event.project ? `${event.project.id}:${event.chapter}` : String(event.chapter);
}

export function timelineCategoryId(event: TimelineEventItem): string | null {
	return event.category.status === 'resolved' ? event.category.category.id : event.category.status === 'unresolved' ? event.category.id : null;
}

const hasStoryline = (ids: readonly string[], value: string): boolean => value === TIMELINE_FILTER_NONE ? !ids.length : ids.includes(value);

export function timelineEventPassesFilters(event: TimelineEventItem, filters: TimelineFilters): boolean {
	if (filters.category && (timelineCategoryId(event) ?? TIMELINE_FILTER_NONE) !== filters.category) return false;
	if (filters.project && event.project?.id !== filters.project) return false;
	if (filters.type && timelineEventType(event) !== filters.type) return false;
	if (filters.chapter && timelineChapterValue(event) !== filters.chapter) return false;
	for (const [value, ids] of [[filters.plotline, event.plotlines], [filters.thread, event.threads]] as const) {
		if (value && !hasStoryline(ids, value)) return false;
	}
	return true;
}

/**
 * The filter dialog's query over one event: Match all (AND) or Match any (OR) of its complete conditions. `rangeOf` gives
 * a date condition's half-open range on the display calendar, or null when it can't be read there. An event is inside
 * when any part of its stated period is, so "1024" may lie in March 1024; one without a placed date never is.
 * Without storyline data (`storylines` false) no storyline condition matches, "No plotline" included: none is known.
 */
export function timelineEventMatches(event: TimelineEventItem, query: NarrativeLensQuery,
	rangeOf: (condition: NarrativeLensCondition) => { from: number; to: number } | null = () => null, storylines = true): boolean {
	const conditions = query.conditions.filter(narrativeLensConditionComplete);
	if (!conditions.length) return false;
	const test = (condition: NarrativeLensCondition): boolean => {
		switch (condition.kind) {
			case 'character': return event.characters.some(ref => ref.key === condition.id);
			case 'location': return event.location?.key === condition.id;
			case 'eventPlotline': case 'seriesPlotline': return storylines && hasStoryline(event.plotlines, condition.id);
			case 'eventThread': case 'seriesThread': return storylines && hasStoryline(event.threads, condition.id);
			case 'worldDate': {
				const range = rangeOf(condition), date = event.date;
				return !!range && !!date && date.start < range.to && date.end > range.from;
			}
			default: return false;
		}
	};
	return query.match === 'any' ? conditions.some(test) : conditions.every(test);
}

/**
 * Plotline or Thread filter choices: every one given (the project's in Storylines order, or the Series storyline
 * entries), then "No plotline"/"No thread" when some event's Scene has none, or always (`none`) for the filter dialog,
 * whose applied or saved condition keeps its name.
 */
export function timelineStorylineOptions(records: readonly TimelineStoryline[], events: readonly TimelineEventItem[],
	kind: 'plotlines' | 'threads', none = false): TimelineFilterOption[] {
	const options: TimelineFilterOption[] = records.map(record => ({ value: record.id, label: record.name,
		...(record.color ? { color: record.color } : {}), ...(record.detail ? { detail: record.detail } : {}) }));
	if (records.length && (none || events.some(event => !event[kind].length))) {
		options.push({ value: TIMELINE_FILTER_NONE, label: kind === 'plotlines' ? 'No plotline' : 'No thread' });
	}
	return options;
}

export interface TimelineFilterOption {
	value: string;
	label: string;
	icon?: string;
	color?: string;
	/** Chip tooltip (Series storyline continuity); otherwise the label is the tooltip when a chip shortens it. */
	detail?: string;
}

/**
 * Filter choices: every catalog category (plus missing IDs and "No category" when events use them), and the
 * Chapters, Characters and Locations the events actually reference.
 */
export function timelineFilterOptions(events: readonly TimelineEventItem[], categories: readonly TimelineCategory[]): {
	categories: TimelineFilterOption[]; chapters: TimelineFilterOption[]; characters: TimelineFilterOption[]; locations: TimelineFilterOption[];
} {
	const categoryOptions: TimelineFilterOption[] = categories.map(category =>
		({ value: category.id, label: category.name, icon: category.icon, ...(category.color ? { color: category.color } : {}) }));
	const missing = new Set<string>();
	let uncategorized = false;
	const chapters = new Map<string, { label: string; order: number; number: number }>();
	let noChapter = false;
	const characters = new Map<string, string>(), locations = new Map<string, string>();
	for (const event of events) {
		if (event.category.status === 'unresolved') missing.add(event.category.id);
		else if (event.category.status === 'none') uncategorized = true;
		if (event.chapter === null) noChapter = true;
		else {
			const value = timelineChapterValue(event);
			const label = `${event.project ? `${event.project.name} · ` : ''}Chapter ${event.chapter}${event.chapterName ? ` · ${event.chapterName}` : ''}`;
			// A named label wins over an unnamed one for the same Chapter.
			if (!chapters.has(value) || (event.chapterName && !chapters.get(value)!.label.endsWith(event.chapterName)))
				chapters.set(value, { label, order: event.project?.order ?? 0, number: event.chapter });
		}
		for (const ref of event.characters) if (!characters.has(ref.key)) characters.set(ref.key, ref.name);
		if (event.location && !locations.has(event.location.key)) locations.set(event.location.key, event.location.name);
	}
	for (const id of [...missing].sort()) categoryOptions.push({ value: id, label: `Missing category (${id})`, icon: 'circle-help' });
	if (uncategorized) categoryOptions.push({ value: TIMELINE_FILTER_NONE, label: 'No category', icon: 'circle-dashed' });
	const byName = (left: TimelineFilterOption, right: TimelineFilterOption) => collator.compare(left.label, right.label);
	const refs = (map: Map<string, string>) => [...map].map(([value, label]) => ({ value, label })).sort(byName);
	return {
		categories: categoryOptions,
		chapters: [...[...chapters].sort(([, left], [, right]) => left.order - right.order || left.number - right.number)
			.map(([value, { label }]) => ({ value, label })),
		...noChapter ? [{ value: TIMELINE_FILTER_NONE, label: 'No chapter' }] : []],
		characters: refs(characters),
		locations: refs(locations),
	};
}

export function timelineCategoryLabel(event: TimelineEventItem): string {
	return event.category.status === 'resolved' ? event.category.category.name
		: event.category.status === 'unresolved' ? `Missing category (${event.category.id})` : '';
}

/** Lowercased searchable text: title first, then Date/Time, category, Chapter, Scene, Location, Characters, body. */
export function timelineSearchText(event: TimelineEventItem, body = ''): string {
	return [event.title, event.dateText, event.date ? formatTimelineDate(event.date) : '', ...event.endText !== undefined ? [event.endText] : [], event.timeText, timelineCategoryLabel(event),
		event.chapter === null ? '' : `chapter ${event.chapter} ch. ${event.chapter}`, event.chapterName ?? '', event.scene?.name ?? '',
		event.location?.name ?? '', ...event.characters.map(ref => ref.name), event.project?.name ?? '', body].join('\n').toLocaleLowerCase();
}

export function timelineSearchTokens(query: string): string[] {
	return query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
}

/** Every token must appear somewhere in the event's text. */
export function matchesTimelineSearch(text: string, tokens: readonly string[]): boolean {
	return tokens.every(token => text.includes(token));
}

// ── Axis ────────────────────────────────────────────────────────────────────

export interface TimelineTick {
	value: number;
	label: string;
	sublabel?: string;
	/** A subdivision (part of the day, a scene) drawn lighter than the main ticks. */
	minor?: boolean;
	/** A Series project boundary (Manuscript order), drawn stronger than Chapter ticks. */
	major?: boolean;
}

type TickUnit = 'day' | 'month' | 'year';
const YEAR_DAYS = 365.2425;
const TICK_STEPS: readonly (readonly [TickUnit, number])[] = [
	['day', 1], ['day', 2], ['day', 5], ['day', 10],
	['month', 1], ['month', 2], ['month', 3], ['month', 6],
	...[1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000, 100000, 250000, 500000, 1000000]
		.map(years => ['year', years] as const),
];
const approximateDays = (unit: TickUnit, count: number) =>
	unit === 'day' ? count : unit === 'month' ? count * YEAR_DAYS / 12 : count * YEAR_DAYS;
const MAX_TICKS = 400;

/**
 * Calendar-aligned world ticks over [from, to] days, the finest step at least `minSpacing` px apart. Zoomed in
 * past single days, each day is subdivided into its parts (Dawn, Morning, Noon, Afternoon, Evening, Night) —
 * Time names a part of the day, never an hour.
 */
export function timelineWorldTicks(from: number, to: number, pxPerDay: number, minSpacing = 90): TimelineTick[] {
	if (!(to > from) || !(pxPerDay > 0)) return [];
	const [unit, count] = TICK_STEPS.find(([candidate, n]) => approximateDays(candidate, n) * pxPerDay >= minSpacing) ?? TICK_STEPS[TICK_STEPS.length - 1]!;
	const ticks: TimelineTick[] = [];
	if (unit === 'year') {
		for (let year = Math.floor(timelineCivilDate(from).year / count) * count; ticks.length < MAX_TICKS; year += count) {
			const value = timelineDayNumber(year, 1, 1);
			if (value > to) break;
			if (value >= from) ticks.push({ value, label: String(year) });
		}
	} else if (unit === 'month') {
		const start = timelineCivilDate(from);
		let year = start.year, month = Math.floor((start.month - 1) / count) * count + 1;
		while (ticks.length < MAX_TICKS) {
			const value = timelineDayNumber(year, month, 1);
			if (value > to) break;
			if (value >= from) ticks.push({ value, label: month === 1 ? String(year) : monthName(month), ...month === 1 ? {} : { sublabel: String(year) } });
			month += count;
			if (month > 12) { month -= 12; year++; }
		}
	} else {
		const parts = count === 1 && pxPerDay >= minSpacing * 2;
		for (let value = Math.floor(from / count) * count; value <= to && ticks.length < MAX_TICKS; value += count) {
			const civil = timelineCivilDate(value);
			if (value >= from) ticks.push({ value, label: `${civil.day} ${monthName(civil.month)}`, sublabel: String(civil.year) });
			if (!parts) continue;
			// Most useful parts first (Noon, Morning, Evening…), each only where it keeps its distance.
			const taken = [0, 1];
			for (const part of DAY_PART_PRIORITY) {
				const at = value + part.at;
				if (at < from || at > to || taken.some(other => Math.abs(part.at - other) * pxPerDay < minSpacing * 0.8)) continue;
				taken.push(part.at);
				ticks.push({ value: at, label: part.label, minor: true });
			}
		}
	}
	return ticks.sort((left, right) => left.value - right.value);
}

/** Manuscript ticks: Chapter starts (thinned to `minSpacing` px), else every few scenes when there are no Chapters. */
export function timelineManuscriptTicks(manuscript: TimelineManuscript, from: number, to: number, pxPerScene: number, minSpacing = 90): TimelineTick[] {
	if (manuscript.projects?.length) return seriesManuscriptTicks(manuscript, manuscript.projects, from, to, pxPerScene, minSpacing);
	const ticks: TimelineTick[] = [];
	if (manuscript.chapters.length) {
		let last = -Infinity;
		const starts = new Set<number>();
		for (const chapter of manuscript.chapters) {
			starts.add(chapter.firstScene);
			if (chapter.firstScene < from || chapter.firstScene > to) continue;
			const px = chapter.firstScene * pxPerScene;
			if (px - last < minSpacing) continue;
			last = px;
			ticks.push({ value: chapter.firstScene, label: `Ch. ${chapter.number}`, sublabel: chapter.name });
		}
		// Zoomed in far enough, every scene gets its own lighter tick, named after its note.
		if (pxPerScene >= minSpacing * 1.2) {
			for (let index = Math.max(0, Math.floor(from)); index <= to && index < manuscript.scenes.length; index++) {
				if (!starts.has(index) && index >= from) ticks.push({ value: index, label: baseName(manuscript.scenes[index]!), minor: true });
			}
			ticks.sort((left, right) => left.value - right.value);
		}
		return ticks;
	}
	const step = Math.max(1, Math.ceil(minSpacing / Math.max(pxPerScene, 1e-6)));
	for (let index = Math.max(0, Math.ceil(from / step) * step); index <= to && index < manuscript.scenes.length && ticks.length < MAX_TICKS; index += step) {
		ticks.push({ value: index, label: `Scene ${index + 1}` });
	}
	return ticks;
}

/**
 * Series Manuscript order: every project boundary first (named after the project, thinned only against each
 * other), then Chapter starts where they keep their distance from every tick already placed, then (zoomed in)
 * scene ticks. Gap slots between projects carry no tick.
 */
function seriesManuscriptTicks(manuscript: TimelineManuscript, projects: readonly TimelineManuscriptProject[], from: number, to: number,
	pxPerScene: number, minSpacing: number): TimelineTick[] {
	const ticks: TimelineTick[] = [];
	const clear = (value: number) => ticks.every(tick => Math.abs(tick.value - value) * pxPerScene >= minSpacing);
	const starts = new Set<number>();
	for (const project of projects) {
		starts.add(project.firstScene);
		if (project.firstScene >= from && project.firstScene <= to && clear(project.firstScene))
			ticks.push({ value: project.firstScene, label: project.name, major: true });
	}
	for (const chapter of manuscript.chapters) {
		if (starts.has(chapter.firstScene)) continue;
		starts.add(chapter.firstScene);
		if (chapter.firstScene >= from && chapter.firstScene <= to && clear(chapter.firstScene))
			ticks.push({ value: chapter.firstScene, label: `Ch. ${chapter.number}`, sublabel: chapter.name });
	}
	if (pxPerScene >= minSpacing * 1.2) {
		for (let index = Math.max(0, Math.ceil(from)); index <= to && index < manuscript.scenes.length && ticks.length < MAX_TICKS; index++) {
			const path = manuscript.scenes[index]!;
			if (path && !starts.has(index)) ticks.push({ value: index, label: baseName(path), minor: true });
		}
	}
	return ticks.sort((left, right) => left.value - right.value);
}

/**
 * Px each tick's label may take: up to the next tick less a small margin, so a label never runs into its
 * neighbour's (both rows count, as a scene name sits on the same line as a Chapter's name). The last tick is
 * unbounded (`null`).
 */
export function timelineTickLabelRoom(ticks: readonly TimelineTick[], pxPerUnit: number, margin = 12): (number | null)[] {
	return ticks.map((tick, index) => {
		const next = ticks[index + 1];
		return next ? Math.max(0, (next.value - tick.value) * pxPerUnit - margin) : null;
	});
}

// ── Semantic zoom layout ────────────────────────────────────────────────────

/** Representations, most detailed first: full card, compact card, icon + short title, icon only. */
export type TimelineLevel = 'card' | 'compact' | 'short' | 'icon';
export const TIMELINE_LEVELS: readonly TimelineLevel[] = ['card', 'compact', 'short', 'icon'];

export interface TimelineLevelSize {
	width: number;
	height: number;
	/** Horizontal offset of the item's stem from its left edge. */
	anchor: number;
}

export const TIMELINE_LEVEL_SIZE: Record<TimelineLevel, TimelineLevelSize> = {
	card: { width: 300, height: 128, anchor: 20 },
	compact: { width: 224, height: 64, anchor: 16 },
	short: { width: 156, height: 28, anchor: 14 },
	icon: { width: 26, height: 26, anchor: 13 },
};

export interface TimelineLayoutInput {
	key: string;
	/** Position in px. */
	x: number;
	/** Category key for cluster composition. */
	group: string;
}

export interface TimelinePlacedItem {
	key: string;
	x: number;
	/** Left edge in px (kept inside the layout bounds). */
	left: number;
	level: TimelineLevel;
	/** 0, 1, 2 … alternate above/below the axis, nearest first: even = above, odd = below. */
	row: number;
}

export interface TimelineCluster {
	keys: string[];
	/** Pixel extent of the member events. */
	from: number;
	to: number;
	/** Category composition, largest first. */
	groups: { group: string; count: number }[];
	/** 0 = above the axis, 1 = below. */
	lane: 0 | 1;
	/** Chip extent in px. */
	left: number;
	width: number;
}

export interface TimelineLayout {
	placed: TimelinePlacedItem[];
	clusters: TimelineCluster[];
}

const ITEM_GAP = 8;
const CLUSTER_GAP = 10;
/** Widest pixel range one cluster summarizes, so a dense stretch splits into several clusters. */
const MAX_CLUSTER_RANGE = 160;

/**
 * Cluster chip width in px, from what it shows: up to three icon + count parts (tabular digits), `·` between
 * them, then `+n`. Sized so the counts never clip; the chip's height is the view's.
 */
export function timelineClusterWidth(groups: readonly { count: number }[]): number {
	const digits = (count: number) => String(count).length;
	const shown = groups.slice(0, 3);
	const rest = groups.slice(3).reduce((sum, group) => sum + group.count, 0);
	return Math.max(64, 28 + shown.reduce((sum, group) => sum + 24 + 8 * digits(group.count), 0) + 14 * Math.max(0, shown.length - 1)
		+ (rest ? 10 + 8 * (digits(rest) + 1) : 0));
}

function composition(items: readonly TimelineLayoutInput[]): { group: string; count: number }[] {
	const counts = new Map<string, number>();
	for (const item of items) counts.set(item.group, (counts.get(item.group) ?? 0) + 1);
	return [...counts].map(([group, count]) => ({ group, count })).sort((left, right) => right.count - left.count || (left.group < right.group ? -1 : 1));
}

/**
 * Semantic zoom over the whole timeline (positions relative to the timeline's start, never the viewport, so
 * panning changes nothing). Events are split into neighbourhoods: runs whose items would overlap at the tried
 * representation. Each neighbourhood takes the most detailed representation whose overlap depth fits the rows
 * available, stacked by greedy interval partitioning (optimal for equal widths) alternately above and below the
 * axis; one that doesn't fit is split again at the next smaller representation. Zooming in only spreads events,
 * which only lowers overlap, so each event's representation grows monotonically with zoom. Only where even
 * icons can't fit do events form category-aware clusters. `bounds` keeps boxes inside the timeline's ends; `levels` limits the representations tried (Series lanes: icons only).
 */
export function layoutTimeline(items: readonly TimelineLayoutInput[], rowsFor: (level: TimelineLevel) => number,
	bounds?: { min: number; max: number }, levels: readonly TimelineLevel[] = TIMELINE_LEVELS): TimelineLayout {
	const placed: TimelinePlacedItem[] = [];
	const runs: TimelineLayoutInput[][] = [];
	const leftOf = (x: number, size: TimelineLevelSize) => {
		const left = x - size.anchor;
		return bounds ? Math.max(bounds.min, Math.min(bounds.max - size.width, left)) : left;
	};
	const visit = (set: readonly TimelineLayoutInput[], index: number) => {
		const level = levels[index]!;
		const size = TIMELINE_LEVEL_SIZE[level];
		const span = size.width + ITEM_GAP;
		const rows = Math.max(1, rowsFor(level));
		let group: { item: TimelineLayoutInput; left: number }[] = [];
		const settle = () => {
			if (!group.length) return;
			let depth = 0;
			for (let head = 0, tail = 0; head < group.length; head++) {
				while (group[head]!.left - group[tail]!.left >= span) tail++;
				depth = Math.max(depth, head - tail + 1);
			}
			if (depth <= rows) {
				const rights = new Array<number>(depth).fill(-Infinity);
				for (const { item, left } of group) {
					const row = rights.findIndex(right => right <= left);
					rights[row] = left + span;
					placed.push({ key: item.key, x: item.x, left, level, row });
				}
			} else if (index < levels.length - 1) visit(group.map(entry => entry.item), index + 1);
			else clusterIcons(group.map(entry => entry.item), rows);
			group = [];
		};
		for (const item of set) {
			const left = leftOf(item.x, size);
			if (group.length && left - group[group.length - 1]!.left >= span) settle();
			group.push({ item, left });
		}
		settle();
	};
	/** Icons that still overlap too deeply: stack what fits, and turn runs that don't into clusters. */
	const clusterIcons = (set: readonly TimelineLayoutInput[], rows: number) => {
		const size = TIMELINE_LEVEL_SIZE.icon;
		const span = size.width + ITEM_GAP;
		const rights = new Array<number>(rows).fill(-Infinity);
		for (let index = 0; index < set.length;) {
			const start = set[index]!.x;
			let end = start + span, next = index + 1;
			while (next < set.length && set[next]!.x < end && set[next]!.x - start <= MAX_CLUSTER_RANGE) end = Math.max(end, set[next++]!.x + span);
			const run = set.slice(index, next);
			index = next;
			const trial = rights.slice();
			const assigned: { left: number; row: number }[] = [];
			for (const item of run) {
				const left = leftOf(item.x, size);
				const row = trial.findIndex(right => right <= left);
				if (row < 0) break;
				trial[row] = left + span;
				assigned.push({ left, row });
			}
			if (assigned.length === run.length) {
				trial.forEach((right, row) => { rights[row] = right; });
				run.forEach((item, position) => placed.push({ key: item.key, x: item.x, level: 'icon', ...assigned[position]! }));
			} else runs.push(run);
		}
	};
	visit(items, 0);

	const clusters: TimelineCluster[] = [];
	const members = new Map<TimelineCluster, TimelineLayoutInput[]>();
	const lanes: (TimelineCluster | null)[] = [null, null];
	for (const run of runs) {
		const groups = composition(run);
		const from = run[0]!.x, to = run[run.length - 1]!.x;
		const width = timelineClusterWidth(groups);
		let left = (from + to) / 2 - width / 2;
		if (bounds) left = Math.max(bounds.min, Math.min(bounds.max - width, left));
		const lane = ([0, 1] as const).find(candidate => !lanes[candidate] || lanes[candidate].left + lanes[candidate].width + CLUSTER_GAP <= left);
		if (lane !== undefined) {
			const cluster: TimelineCluster = { keys: run.map(item => item.key), from, to, groups, lane, left, width };
			clusters.push(cluster);
			members.set(cluster, [...run]);
			lanes[lane] = cluster;
			continue;
		}
		// Both lanes are taken here: fold into the lane whose chip ends first.
		const target = lanes[0]!.left + lanes[0]!.width <= lanes[1]!.left + lanes[1]!.width ? lanes[0]! : lanes[1]!;
		const all = [...members.get(target)!, ...run];
		members.set(target, all);
		target.keys = all.map(item => item.key);
		target.to = Math.max(target.to, to);
		target.groups = composition(all);
		target.width = timelineClusterWidth(target.groups);
		target.left = Math.min(target.left, (target.from + target.to) / 2 - target.width / 2);
	}
	return { placed, clusters };
}

// ── Durations in World time ─────────────────────────────────────────────────

/** A duration as its rows see it: its time interval (axis units), never its px size. */
export interface TimelineDurationInput {
	key: string;
	start: number;
	end: number;
}

/** Duration card and slim-bar heights, and the gap between duration rows (px). */
export const TIMELINE_DURATION_CARD = 44;
export const TIMELINE_DURATION_BAR = 10;
export const TIMELINE_DURATION_GAP = 6;
/** The share of each half of the stage durations may take, so moments always keep room (tuned at native review). */
export const TIMELINE_DURATION_BUDGET = 0.4;

/**
 * Duration rows by greedy interval partitioning over the time intervals, sorted by start (then end, then key): each
 * takes the first row whose last duration has ended. Rows alternate above and below the axis (even above), and a
 * row's slot counts from the stage's outer edge inward, so the first rows are outermost. A row therefore depends only
 * on the chronology and which durations are shown, never on zoom or pan.
 */
export function timelineDurationRows(items: readonly TimelineDurationInput[]): Map<string, number> {
	const sorted = [...items].sort((left, right) => left.start - right.start || left.end - right.end || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
	const ends: number[] = [], rows = new Map<string, number>();
	for (const item of sorted) {
		let row = ends.findIndex(end => end <= item.start);
		if (row < 0) { row = ends.length; ends.push(item.end); } else ends[row] = item.end;
		rows.set(item.key, row);
	}
	return rows;
}

export interface TimelineDurationPlacement {
	key: string;
	row: number;
	/** 0 = above the axis, 1 = below. */
	side: 0 | 1;
	/** Rows from the stage's outer edge on that side (0 = outermost). */
	slot: number;
}

export interface TimelineDurationLayout {
	/** Whether duration rows have card height; otherwise every duration row is a slim bar. */
	cards: boolean;
	rowHeight: number;
	placed: TimelineDurationPlacement[];
	/** Durations whose row is beyond the budget even at slim-bar height: listed apart, never hidden silently. */
	overflow: string[];
	/** Px the duration rows take on each side (0 without durations), so moments get the rest. */
	band: [number, number];
}

/**
 * Fits the duration rows into `TIMELINE_DURATION_BUDGET` of each half of the stage (`half`: px between the axis
 * area and the stage's edge on one side). Card rows when every row fits at card height, else slim-bar rows; rows
 * beyond even that overflow to the tray. Depends on the stage height and the rows only, never on zoom or pan.
 */
export function layoutTimelineDurations(items: readonly TimelineDurationInput[], half: number): TimelineDurationLayout {
	const rows = timelineDurationRows(items);
	if (!rows.size) return { cards: true, rowHeight: TIMELINE_DURATION_CARD, placed: [], overflow: [], band: [0, 0] };
	const budget = Math.max(0, half) * TIMELINE_DURATION_BUDGET;
	const capacity = (height: number) => Math.max(0, Math.floor((budget + TIMELINE_DURATION_GAP) / (height + TIMELINE_DURATION_GAP)));
	const count = Math.max(...rows.values()) + 1;
	const needed: [number, number] = [Math.ceil(count / 2), Math.floor(count / 2)];
	const cards = needed[0] <= capacity(TIMELINE_DURATION_CARD);
	const rowHeight = cards ? TIMELINE_DURATION_CARD : TIMELINE_DURATION_BAR, room = capacity(rowHeight);
	const placed: TimelineDurationPlacement[] = [], overflow: string[] = [];
	for (const item of items) {
		const row = rows.get(item.key)!, side = (row % 2) as 0 | 1, slot = Math.floor(row / 2);
		if (slot < room) placed.push({ key: item.key, row, side, slot }); else overflow.push(item.key);
	}
	const band = needed.map(rowsOnSide => Math.min(rowsOnSide, room) * (rowHeight + TIMELINE_DURATION_GAP)) as [number, number];
	return { cards, rowHeight, placed, overflow, band };
}

/**
 * How a placed duration is drawn. In card rows it always has card height: a card (title and range) once its span is a
 * compact card wide, else a tile (icon and title, the rest in its tooltip), so a short duration beside moment cards
 * never shrinks to a line. Slim rows draw slim bars. Only the span (which only grows with zoom) and the rows decide.
 */
export type TimelineDurationBox = 'card' | 'tile' | 'bar';
export function timelineDurationBox(layout: Pick<TimelineDurationLayout, 'cards'>, spanPx: number): TimelineDurationBox {
	return !layout.cards ? 'bar' : spanPx >= TIMELINE_LEVEL_SIZE.compact.width ? 'card' : 'tile';
}

/** Axis dot diameter (px). */
export const TIMELINE_AXIS_DOT = 9;
/** Dots nearer than this (centre to centre) would overdraw each other and their separating rings. */
const AXIS_MERGE = TIMELINE_AXIS_DOT + 3;
/** Widest x-range one merged axis mark covers, so a dense stretch reads as a row of marks, not one bar. */
const MAX_AXIS_MARK = 28;

export interface TimelineAxisMarkInput {
	key: string;
	/** Position in px. */
	x: number;
	/** Category color; null when uncolored. */
	color: string | null;
}

export interface TimelineAxisMark {
	keys: string[];
	/** Pixel extent of the member events' centres. */
	from: number;
	to: number;
	/** Distinct colors in axis order (first appearance) with their counts; null is uncolored. Never blended. */
	colors: { color: string | null; count: number }[];
}

/**
 * Axis marks for every positioned event. Dots that would overlap merge into one mark (a capsule over their
 * extent, drawn by the view with one hard-edged segment per color and the member count), so a dense range never
 * collapses into a few half-hidden dots. A mark never covers more than `MAX_AXIS_MARK` px.
 */
export function timelineAxisMarks(items: readonly TimelineAxisMarkInput[]): TimelineAxisMark[] {
	const sorted = [...items].sort((left, right) => left.x - right.x);
	const marks: TimelineAxisMark[] = [];
	let run: TimelineAxisMarkInput[] = [];
	const flush = () => {
		if (!run.length) return;
		const colors: { color: string | null; count: number }[] = [];
		for (const item of run) {
			const known = colors.find(entry => entry.color === item.color);
			if (known) known.count++;
			else colors.push({ color: item.color, count: 1 });
		}
		marks.push({ keys: run.map(item => item.key), from: run[0]!.x, to: run[run.length - 1]!.x, colors });
		run = [];
	};
	for (const item of sorted) {
		const last = run[run.length - 1];
		if (last && (item.x - last.x >= AXIS_MERGE || item.x - run[0]!.x > MAX_AXIS_MARK)) flush();
		run.push(item);
	}
	flush();
	return marks;
}

/**
 * Hard-edged color segments across a mark `width` px wide: each color gets at least `min` px (or an equal share
 * when that doesn't fit), the rest in proportion to its count, so no color present ever disappears.
 */
export function timelineAxisSegments(colors: readonly { color: string | null; count: number }[], width: number, min = 3):
	{ color: string | null; start: number; end: number }[] {
	if (!colors.length || width <= 0) return [];
	const floor = Math.min(min, width / colors.length);
	const total = colors.reduce((sum, entry) => sum + entry.count, 0);
	const spare = width - floor * colors.length;
	let start = 0;
	return colors.map((entry, index) => {
		const end = index === colors.length - 1 ? width : start + floor + spare * entry.count / total;
		const segment = { color: entry.color, start, end };
		start = end;
		return segment;
	});
}

// ── Series lanes ────────────────────────────────────────────────────────────

export interface TimelineLaneViewportInput {
	/** The lane's own range (its project's events, plus margin). */
	from: number;
	to: number;
	/** Lane track width in px. */
	width: number;
	/** The combined Timeline's viewport. */
	mainStart: number;
	mainScale: number;
	mainWidth: number;
	/** Largest zoom the mode allows (px per unit). */
	maxScale: number;
}

/**
 * A project lane's own viewport, a continuous function of the combined Timeline's viewport so it never jumps while
 * panning: the combined view's span fitted to the lane's (narrower) width, so the zoom matches up to that width
 * ratio, but never zoomed out beyond the lane's whole range, and clamped to the lane's own ends so it never shows
 * empty timeline beyond its events. Whatever part of the lane's range the combined Timeline shows is therefore
 * always in view in the lane. (Centring on the events in view instead made the lane jump each time one entered.)
 */
export function timelineLaneViewport(input: TimelineLaneViewportInput): { start: number; scale: number } {
	const span = Math.max(input.to - input.from, 1e-9);
	const fit = input.width / span;
	const scale = Math.min(Math.max(input.mainScale * input.width / Math.max(input.mainWidth, 1), fit), Math.max(fit, input.maxScale));
	const visible = input.width / scale;
	const center = input.mainStart + input.mainWidth / input.mainScale / 2;
	const start = visible >= span ? input.from : Math.min(input.to - visible, Math.max(input.from, center - visible / 2));
	return { start, scale };
}
