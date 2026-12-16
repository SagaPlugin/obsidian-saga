import { validDateKey, ZERO_COUNTS, type WritingCounts, type WritingHistoryAggregate } from './writing-history';

/**
 * Read-only derivations over Writing History's authoritative `live` aggregate: scope filtering, calendar ranges and
 * groupings, totals, averages, comparisons, streaks, records and goal progress. The Writing History view and the
 * Project/Series statistics panels compute everything here, so every number has one definition. Nothing here reads
 * the vault or the clock: callers pass today's local date key.
 */

// ---- Scopes -------------------------------------------------------------------------------------------------

/** `all`, one project (`project:<id>`) or one Series (`series:<id>`, the Series a project belonged to when the writing happened). */
export type WritingScopeKey = 'all' | `project:${string}` | `series:${string}`;
export const ALL_WRITING: WritingScopeKey = 'all';

export function isWritingScopeKey(value: unknown): value is WritingScopeKey {
	return value === 'all' || typeof value === 'string' && /^(?:project|series):.{1,200}$/su.test(value);
}
export function projectScope(id: string): WritingScopeKey { return `project:${id}`; }
export function seriesScope(id: string): WritingScopeKey { return `series:${id}`; }
export function writingScope(key: WritingScopeKey): { kind: 'all' } | { kind: 'project' | 'series'; id: string } {
	if (key === 'all') return { kind: 'all' };
	const colon = key.indexOf(':');
	return { kind: key.slice(0, colon) as 'project' | 'series', id: key.slice(colon + 1) };
}

// ---- Calendar days ------------------------------------------------------------------------------------------

/** Local calendar days are compared as UTC day numbers of their keys, so daylight-saving changes never shift a day. */
const DAY_MS = 86_400_000;
export function dayNumber(key: string): number {
	return Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))) / DAY_MS;
}
export function dayKey(day: number): string {
	const date = new Date(day * DAY_MS), pad = (value: number) => String(value).padStart(2, '0');
	return `${String(date.getUTCFullYear()).padStart(4, '0')}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}
export function addDays(key: string, days: number): string { return dayKey(dayNumber(key) + days); }
/** Monday 0 … Sunday 6; weeks start on Monday. */
export function weekdayIndex(key: string): number { return ((dayNumber(key) + 3) % 7 + 7) % 7; }

export type WritingGrouping = 'day' | 'week' | 'month' | 'year';
export type WritingPeriod = WritingGrouping | 'custom';
/** Inclusive local date range. */
export interface DateRange { from: string; to: string }

export function periodStart(key: string, grouping: WritingGrouping): string {
	if (grouping === 'day') return key;
	if (grouping === 'week') return addDays(key, -weekdayIndex(key));
	return grouping === 'month' ? `${key.slice(0, 7)}-01` : `${key.slice(0, 4)}-01-01`;
}
/** The start of the period `steps` periods away from the one containing `key`. */
export function shiftPeriod(key: string, grouping: WritingGrouping, steps: number): string {
	const start = periodStart(key, grouping);
	if (grouping === 'day') return addDays(start, steps);
	if (grouping === 'week') return addDays(start, steps * 7);
	const year = Number(start.slice(0, 4));
	if (grouping === 'year') return `${String(year + steps).padStart(4, '0')}-01-01`;
	const month = year * 12 + Number(start.slice(5, 7)) - 1 + steps;
	return `${String(Math.floor(month / 12)).padStart(4, '0')}-${String(month % 12 + 1).padStart(2, '0')}-01`;
}
export function periodRange(grouping: WritingGrouping, key: string): DateRange {
	const from = periodStart(key, grouping);
	return { from, to: addDays(shiftPeriod(from, grouping, 1), -1) };
}
export function rangeLength(range: DateRange): number { return dayNumber(range.to) - dayNumber(range.from) + 1; }
export function intersectRanges(a: DateRange, b: DateRange): DateRange | null {
	const from = a.from > b.from ? a.from : b.from, to = a.to < b.to ? a.to : b.to;
	return from <= to ? { from, to } : null;
}
export function validRange(range: DateRange): boolean { return validDateKey(range.from) && validDateKey(range.to) && range.from <= range.to; }

/** Bars beyond this many per chart or table would no longer be readable or cheap; finer groupings are offered only below it. */
export const MAX_BUCKETS = 400;
export function bucketCount(range: DateRange, grouping: WritingGrouping): number {
	let count = 0;
	for (let start = periodStart(range.from, grouping); start <= range.to; start = shiftPeriod(start, grouping, 1)) if (++count > MAX_BUCKETS) break;
	return count;
}
/** Groupings that give more than one bucket (a day range: only days) and no more than `MAX_BUCKETS`. */
export function groupingOptions(range: DateRange): WritingGrouping[] {
	const options = (['day', 'week', 'month', 'year'] as const).filter(grouping => {
		const count = bucketCount(range, grouping);
		return count <= MAX_BUCKETS && (grouping === 'day' || count > 1);
	});
	return options.length ? options : ['year'];
}
export function autoGrouping(range: DateRange): WritingGrouping {
	const days = rangeLength(range);
	const preferred: WritingGrouping = days <= 62 ? 'day' : days <= 200 ? 'week' : days <= 1500 ? 'month' : 'year';
	const options = groupingOptions(range);
	return options.includes(preferred) ? preferred : options[options.length - 1]!;
}

/**
 * The range a period is compared with: the previous calendar period (custom: the same number of days just before).
 * While the shown period is still running, only its elapsed part is comparable, so the previous period is cut to
 * the same number of days ("same point last month").
 */
export function comparisonRange(period: WritingPeriod, range: DateRange, today: string): DateRange {
	const previous = period === 'custom' ? { from: addDays(range.from, -rangeLength(range)), to: addDays(range.from, -1) }
		: periodRange(period, shiftPeriod(range.from, period, -1));
	if (range.from <= today && today < range.to) {
		const to = addDays(previous.from, dayNumber(today) - dayNumber(range.from));
		if (to < previous.to) return { from: previous.from, to };
	}
	return previous;
}

/** Monday-first weeks covering `range`; days outside it are null. */
export function calendarWeeks(range: DateRange): (string | null)[][] {
	const weeks: (string | null)[][] = [];
	for (let start = periodStart(range.from, 'week'); start <= range.to; start = addDays(start, 7))
		weeks.push(Array.from({ length: 7 }, (_, index) => { const key = addDays(start, index); return key >= range.from && key <= range.to ? key : null; }));
	return weeks;
}

// ---- Scoped history ---------------------------------------------------------------------------------------------

/** One scope's per-day totals, with its active dates sorted. */
export interface ScopedHistory { days: ReadonlyMap<string, WritingCounts>; dates: readonly string[] }

function addCounts(target: WritingCounts, counts: Readonly<WritingCounts>): void {
	target.wordsAdded += counts.wordsAdded; target.wordsRemoved += counts.wordsRemoved;
	target.charactersAdded += counts.charactersAdded; target.charactersRemoved += counts.charactersRemoved;
}
const zero = (): WritingCounts => ({ ...ZERO_COUNTS });

function inScope(scope: ReturnType<typeof writingScope>, row: { projectId: string; seriesId: string | null }): boolean {
	return scope.kind === 'all' || (scope.kind === 'project' ? row.projectId === scope.id : row.seriesId === scope.id);
}

/** Every recorded day of one scope: one pass over the stored rows. */
export function scopedHistory(aggregate: WritingHistoryAggregate, scope: WritingScopeKey): ScopedHistory {
	const parsed = writingScope(scope), days = new Map<string, WritingCounts>();
	aggregate.forEachRow((date, row) => {
		if (!inScope(parsed, row)) return;
		let day = days.get(date);
		if (!day) days.set(date, day = zero());
		addCounts(day, row);
	});
	return { days, dates: [...days.keys()].sort() };
}

/** Caches scoped views of one aggregate by its revision, so re-renders without new writing derive nothing again. */
export class WritingHistoryReader {
	private cache = new Map<WritingScopeKey, { revision: number; history: ScopedHistory }>();
	constructor(readonly aggregate: WritingHistoryAggregate) {}
	history(scope: WritingScopeKey): ScopedHistory {
		const cached = this.cache.get(scope);
		if (cached?.revision === this.aggregate.revision) return cached.history;
		const history = scopedHistory(this.aggregate, scope);
		this.cache.delete(scope);
		this.cache.set(scope, { revision: this.aggregate.revision, history });
		if (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value!);
		return history;
	}
	clear(): void { this.cache.clear(); }
}

function lowerBound(dates: readonly string[], key: string): number {
	let low = 0, high = dates.length;
	while (low < high) { const middle = (low + high) >> 1; if (dates[middle]! < key) low = middle + 1; else high = middle; }
	return low;
}
/** The active dates inside a range, sorted. */
export function datesIn(history: ScopedHistory, range: DateRange): readonly string[] {
	return history.dates.slice(lowerBound(history.dates, range.from), lowerBound(history.dates, addDays(range.to, 1)));
}
export interface RangeTotals { counts: WritingCounts; activeDays: number }
export function rangeTotals(history: ScopedHistory, range: DateRange): RangeTotals {
	const counts = zero(), dates = datesIn(history, range);
	for (const date of dates) addCounts(counts, history.days.get(date)!);
	return { counts, activeDays: dates.length };
}

export type WritingUnit = 'words' | 'characters';
export type WritingMeasure = 'added' | 'removed' | 'net';
export function measure(counts: Readonly<WritingCounts>, unit: WritingUnit, kind: WritingMeasure): number {
	const added = unit === 'words' ? counts.wordsAdded : counts.charactersAdded, removed = unit === 'words' ? counts.wordsRemoved : counts.charactersRemoved;
	return kind === 'added' ? added : kind === 'removed' ? removed : added - removed;
}
export function scaleCounts(counts: Readonly<WritingCounts>, factor: number): WritingCounts {
	return { wordsAdded: counts.wordsAdded * factor, wordsRemoved: counts.wordsRemoved * factor, charactersAdded: counts.charactersAdded * factor, charactersRemoved: counts.charactersRemoved * factor };
}
/** Relative change, or null when there is nothing to compare with. */
export function change(current: number, previous: number): number | null {
	return previous ? (current - previous) / Math.abs(previous) : null;
}

/**
 * The days Saga could have observed: from tracking start (or the first recorded day, if a restored backup holds
 * earlier writing) through today. Averages and goals count only these days, so time before tracking began is
 * never presented as days without writing.
 */
export function observedRange(history: ScopedHistory, trackingStart: string | null, today: string): DateRange {
	const first = history.dates[0];
	let from = trackingStart ?? first ?? today;
	if (first && first < from) from = first;
	return { from: from < today ? from : today, to: today };
}

export interface WritingBucket extends RangeTotals { from: string; to: string; observedDays: number }
/** The range split by calendar day, week, month or year; the first and last bucket are cut to the range. */
export function writingBuckets(history: ScopedHistory, range: DateRange, grouping: WritingGrouping, observed: DateRange): WritingBucket[] {
	const buckets: WritingBucket[] = [];
	for (let start = periodStart(range.from, grouping); start <= range.to && buckets.length < MAX_BUCKETS; start = shiftPeriod(start, grouping, 1)) {
		const bucket = intersectRanges(periodRange(grouping, start), range)!;
		const seen = intersectRanges(bucket, observed);
		buckets.push({ ...bucket, ...rangeTotals(history, bucket), observedDays: seen ? rangeLength(seen) : 0 });
	}
	return buckets;
}

export interface RangeSummary extends RangeTotals {
	range: DateRange;
	/** The part of the range Saga could observe, or null when the whole range lies before tracking began or after today. */
	observed: DateRange | null;
	observedDays: number;
	/** Averages per observed calendar day and per active writing day; per week/month/year are the daily rate scaled. */
	perDay: WritingCounts;
	perActiveDay: WritingCounts;
	comparison: (RangeTotals & { range: DateRange }) | null;
}
export function summarizeRange(history: ScopedHistory, range: DateRange, observed: DateRange, compareWith: DateRange | null): RangeSummary {
	const totals = rangeTotals(history, range), seen = intersectRanges(range, observed), observedDays = seen ? rangeLength(seen) : 0;
	// Only a fully observed previous range is a fair comparison; a partly unobserved one would read as a slump.
	const comparison = compareWith && compareWith.from >= observed.from && compareWith.to <= observed.to ? { range: compareWith, ...rangeTotals(history, compareWith) } : null;
	return { ...totals, range, observed: seen, observedDays,
		perDay: scaleCounts(totals.counts, observedDays ? 1 / observedDays : 0), perActiveDay: scaleCounts(totals.counts, totals.activeDays ? 1 / totals.activeDays : 0), comparison };
}

// ---- Streaks and records ------------------------------------------------------------------------------------

export interface WritingStreaks { current: number; longest: number; longestFrom: string | null; longestTo: string | null }
/**
 * A streak is consecutive days with recorded writing (any words or characters added or removed). Today without
 * writing yet does not end the current streak: it then counts through yesterday.
 */
export function writingStreaks(history: ScopedHistory, today: string): WritingStreaks {
	let longest = 0, longestFrom: string | null = null, longestTo: string | null = null, run = 0, runFrom = '', previous = Number.NaN;
	for (const date of history.dates) {
		if (date > today) break;
		const day = dayNumber(date);
		if (day === previous + 1) run++; else { run = 1; runFrom = date; }
		previous = day;
		if (run > longest) { longest = run; longestFrom = runFrom; longestTo = date; }
	}
	let current = 0;
	for (let day = history.days.has(today) ? today : addDays(today, -1); history.days.has(day); day = addDays(day, -1)) current++;
	return { current, longest, longestFrom, longestTo };
}

export const WORD_MILESTONES = [1_000, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000] as const;

export interface WritingRecord { from: string; to: string; value: number }
export interface WritingRecords {
	bestDay: WritingRecord | null;
	bestWeek: WritingRecord | null;
	bestMonth: WritingRecord | null;
	streaks: WritingStreaks;
	total: WritingCounts;
	activeDays: number;
	/** Lifetime added totals reached (words; characters use five times the word thresholds), with the day each was reached. */
	milestones: { value: number; date: string }[];
}
/** Lifetime records of one scope, by the amount added in `unit` (the productive measure; net is shown beside it elsewhere). */
export function writingRecords(history: ScopedHistory, unit: WritingUnit, today: string): WritingRecords {
	const total = zero(), weeks = new Map<string, number>(), months = new Map<string, number>(), milestones: { value: number; date: string }[] = [];
	const thresholds = WORD_MILESTONES.map(value => unit === 'words' ? value : value * 5);
	let bestDay: WritingRecord | null = null, cumulative = 0;
	for (const date of history.dates) {
		const counts = history.days.get(date)!, added = measure(counts, unit, 'added');
		addCounts(total, counts);
		if (added > 0 && (!bestDay || added > bestDay.value)) bestDay = { from: date, to: date, value: added };
		for (const [map, grouping] of [[weeks, 'week'], [months, 'month']] as const) {
			const start = periodStart(date, grouping);
			map.set(start, (map.get(start) ?? 0) + added);
		}
		const before = cumulative;
		cumulative += added;
		for (const value of thresholds) if (before < value && cumulative >= value) milestones.push({ value, date });
	}
	const best = (map: Map<string, number>, grouping: WritingGrouping): WritingRecord | null => {
		let record: WritingRecord | null = null;
		for (const [start, value] of map) if (value > 0 && (!record || value > record.value)) record = { ...periodRange(grouping, start), value };
		return record;
	};
	return { bestDay, bestWeek: best(weeks, 'week'), bestMonth: best(months, 'month'), streaks: writingStreaks(history, today), total, activeDays: history.dates.length, milestones };
}

// ---- Breakdown by project ---------------------------------------------------------------------------------------

export interface WritingProjectRow extends RangeTotals { projectId: string; seriesIds: string[] }
/** Per-project totals of one scope inside a range, largest added first. */
export function projectBreakdown(aggregate: WritingHistoryAggregate, scope: WritingScopeKey, range: DateRange): WritingProjectRow[] {
	const parsed = writingScope(scope), rows = new Map<string, { counts: WritingCounts; dates: Set<string>; series: Set<string> }>();
	aggregate.forEachRow((date, row) => {
		if (date < range.from || date > range.to || !inScope(parsed, row)) return;
		let entry = rows.get(row.projectId);
		if (!entry) rows.set(row.projectId, entry = { counts: zero(), dates: new Set(), series: new Set() });
		addCounts(entry.counts, row);
		entry.dates.add(date);
		if (row.seriesId) entry.series.add(row.seriesId);
	});
	return [...rows].map(([projectId, entry]) => ({ projectId, seriesIds: [...entry.series].sort(), counts: entry.counts, activeDays: entry.dates.size }))
		.sort((a, b) => b.counts.wordsAdded - a.counts.wordsAdded || a.projectId.localeCompare(b.projectId));
}

// ---- Goals ----------------------------------------------------------------------------------------------------

export type WritingGoalPeriod = 'day' | 'week' | 'month';
/** Net words (added minus removed) or words added. */
export type WritingGoalMetric = 'net' | 'added';
export interface WritingGoal { scope: WritingScopeKey; period: WritingGoalPeriod; target: number; metric: WritingGoalMetric }
export const WRITING_GOAL_PERIODS: readonly WritingGoalPeriod[] = ['day', 'week', 'month'];
export const WRITING_GOAL_MAX = 10_000_000;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function validGoal(value: unknown): WritingGoal | null {
	if (!isRecord(value) || !isWritingScopeKey(value.scope) || !WRITING_GOAL_PERIODS.includes(value.period as WritingGoalPeriod)
		|| (value.metric !== 'net' && value.metric !== 'added') || !Number.isSafeInteger(value.target) || (value.target as number) < 1 || (value.target as number) > WRITING_GOAL_MAX) return null;
	return { scope: value.scope, period: value.period as WritingGoalPeriod, target: value.target as number, metric: value.metric };
}
/** Persisted goals: malformed entries are dropped and each scope has at most one goal per period (the first kept). */
export function normalizeWritingGoals(value: unknown): WritingGoal[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>(), goals: WritingGoal[] = [];
	for (const item of value) {
		const goal = validGoal(item), key = goal ? `${goal.scope}\u0000${goal.period}` : '';
		if (!goal || seen.has(key)) continue;
		seen.add(key);
		goals.push(goal);
	}
	return goals;
}
/** One scope's goals in period order (daily, weekly, monthly). */
export function goalsFor(goals: readonly WritingGoal[], scope: WritingScopeKey): WritingGoal[] {
	return goals.filter(goal => goal.scope === scope).sort((a, b) => WRITING_GOAL_PERIODS.indexOf(a.period) - WRITING_GOAL_PERIODS.indexOf(b.period));
}
/** Replaces one scope's goals; other scopes' goals are kept unchanged and in place. */
export function replaceScopeGoals(goals: readonly WritingGoal[], scope: WritingScopeKey, next: readonly Omit<WritingGoal, 'scope'>[]): WritingGoal[] {
	return normalizeWritingGoals([...goals.filter(goal => goal.scope !== scope), ...next.map(goal => ({ ...goal, scope }))]);
}
export function goalValue(counts: Readonly<WritingCounts>, metric: WritingGoalMetric): number {
	return metric === 'added' ? counts.wordsAdded : counts.wordsAdded - counts.wordsRemoved;
}

export interface WritingGoalProgress {
	goal: WritingGoal;
	/** The calendar period containing today. */
	current: DateRange & { value: number };
	/** Periods of the shown range (none before tracking or after today) and how many met the target; the running period counts only once met. */
	met: number;
	periods: number;
	/** Consecutive met periods up to now: the running period counts once met, otherwise the streak runs through the previous one. */
	streak: number;
	longestStreak: number;
}
export function goalProgress(history: ScopedHistory, goal: WritingGoal, today: string, observed: DateRange, range: DateRange | null): WritingGoalProgress {
	const current = periodRange(goal.period, today);
	const periods: { range: DateRange; met: boolean }[] = [];
	for (let start = periodStart(observed.from, goal.period); start <= today; start = shiftPeriod(start, goal.period, 1)) {
		const period = periodRange(goal.period, start);
		periods.push({ range: period, met: goalValue(rangeTotals(history, period).counts, goal.metric) >= goal.target });
	}
	let longestStreak = 0, run = 0;
	for (const period of periods) { run = period.met ? run + 1 : 0; longestStreak = Math.max(longestStreak, run); }
	let streak = 0;
	for (let index = periods.length - 1 - (periods.at(-1)?.met ? 0 : 1); index >= 0 && periods[index]!.met; index--) streak++;
	const shown = range ? periods.filter(period => intersectRanges(period.range, range) && (period.met || period.range.from !== current.from)) : [];
	return { goal, current: { ...current, value: goalValue(rangeTotals(history, current).counts, goal.metric) },
		met: shown.filter(period => period.met).length, periods: shown.length, streak, longestStreak };
}

/** Settings-backed goals with change notification; the Writing History view and Statistics panels subscribe. */
export class WritingGoalSettings {
	private readonly listeners = new Set<() => void>();
	constructor(private readonly read: () => readonly WritingGoal[], private readonly write: (goals: WritingGoal[]) => Promise<void>) {}
	get goals(): readonly WritingGoal[] { return this.read(); }
	async replace(scope: WritingScopeKey, goals: readonly Omit<WritingGoal, 'scope'>[]): Promise<void> {
		await this.write(replaceScopeGoals(this.read(), scope, goals));
		for (const listener of [...this.listeners]) listener();
	}
	subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
	dispose(): void { this.listeners.clear(); }
}

// ---- Statistics summary -----------------------------------------------------------------------------------------

/** Read-only access Project and Series statistics get to Writing History; they never keep their own counts. */
export interface WritingHistoryStatisticsHost {
	/** The authoritative aggregate, or null until the store has loaded. */
	aggregate: () => WritingHistoryAggregate | null;
	/** Local date tracking began, or null when unknown. */
	trackingStart: () => string | null;
	today: () => string;
	goals: () => readonly WritingGoal[];
	/** Recorded writing, restores and goal changes. */
	subscribe: (listener: () => void) => () => void;
	/** Opens the Writing History view on a scope. */
	open: (scope: WritingScopeKey) => void;
}

export const RECENT_ACTIVITY_DAYS = 30;
export interface WritingActivitySummary {
	today: string;
	observed: DateRange;
	/** The last 30 days, oldest first; days before tracking began are marked unobserved. */
	recent: { date: string; counts: WritingCounts; observed: boolean }[];
	last30: RangeSummary;
	week: WritingCounts;
	month: WritingCounts;
	total: WritingCounts;
	activeDays: number;
	lastActive: string | null;
	streaks: WritingStreaks;
	goals: WritingGoalProgress[];
}
/** The compact productivity summary Project and Series statistics show for one scope. */
export function writingActivitySummary(history: ScopedHistory, scope: WritingScopeKey, goals: readonly WritingGoal[], today: string, trackingStart: string | null): WritingActivitySummary {
	const observed = observedRange(history, trackingStart, today);
	const last30 = { from: addDays(today, 1 - RECENT_ACTIVITY_DAYS), to: today };
	const recent = Array.from({ length: RECENT_ACTIVITY_DAYS }, (_, index) => {
		const date = addDays(last30.from, index);
		return { date, counts: { ...history.days.get(date) ?? ZERO_COUNTS }, observed: date >= observed.from && date <= observed.to };
	});
	const total = zero();
	for (const date of history.dates) addCounts(total, history.days.get(date)!);
	return {
		today, observed, recent,
		last30: summarizeRange(history, last30, observed, null),
		week: rangeTotals(history, periodRange('week', today)).counts,
		month: rangeTotals(history, periodRange('month', today)).counts,
		total, activeDays: history.dates.length, lastActive: history.dates.filter(date => date <= today).at(-1) ?? null,
		streaks: writingStreaks(history, today),
		goals: goalsFor(goals, scope).map(goal => goalProgress(history, goal, today, observed, null)),
	};
}
