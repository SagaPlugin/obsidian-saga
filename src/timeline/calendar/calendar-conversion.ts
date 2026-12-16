import { calendarRefKey, calendarRevisionsCompatible, type CalendarIssue, type CalendarRef, type CompiledCalendar } from './calendar-model';
import { type CalendarInterval, calendarInstant, calendarPartsAt, calendarUnitAt, formatCalendarClock, formatCalendarDate, parseCalendarDateTokens, parseCalendarTime } from './calendar-arithmetic';
import { formatTimelineDate, parseTimelineDate, timelineCivilDate, timelineDayNumber } from '../timeline-view-model';

/**
 * Series calendar conversions: one chosen source unit equals a positive exact ratio of target units, and one exact
 * source point equals one exact target point. Each calendar is first normalized to its own tick coordinate; a
 * conversion is the affine map  target = targetPoint + (source − sourcePoint) × scale  in exact rationals. Several
 * assignments compose only when every path agrees; otherwise the connected calendars are unavailable with a
 * correction message. This converts calendars, never Events, and stores nothing.
 */

export const CALENDAR_CONVERSION_LIMITS = {
	/** Assignments considered in one Series. */
	assignments: 64,
	/** Significant digits on either side of a ratio (decimal or fraction). */
	ratioDigits: 12,
} as const;

export const STANDARD_GREGORIAN_REF: CalendarRef = Object.freeze({ id: 'standard-gregorian', revision: 1 });
export const CONVERSION_ID_PATTERN = /^conv-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

// ── Exact rationals ─────────────────────────────────────────────────────────

export interface Rational { readonly n: bigint; readonly d: bigint; }
const gcd = (a: bigint, b: bigint): bigint => { a = a < 0n ? -a : a; b = b < 0n ? -b : b; while (b) [a, b] = [b, a % b]; return a; };
export function rational(n: bigint, d = 1n): Rational {
	if (d === 0n) throw new RangeError('Zero denominator');
	if (d < 0n) { n = -n; d = -d; }
	const g = gcd(n, d) || 1n;
	return { n: n / g, d: d / g };
}
export const ratInt = (value: number): Rational => rational(BigInt(value));
export const ratAdd = (a: Rational, b: Rational): Rational => rational(a.n * b.d + b.n * a.d, a.d * b.d);
export const ratSub = (a: Rational, b: Rational): Rational => rational(a.n * b.d - b.n * a.d, a.d * b.d);
export const ratMul = (a: Rational, b: Rational): Rational => rational(a.n * b.n, a.d * b.d);
export const ratDiv = (a: Rational, b: Rational): Rational => rational(a.n * b.d, a.d * b.n);
export const ratCmp = (a: Rational, b: Rational): number => { const x = a.n * b.d, y = b.n * a.d; return x < y ? -1 : x > y ? 1 : 0; };
export const ratEq = (a: Rational, b: Rational): boolean => a.n === b.n && a.d === b.d;
const floorDiv = (n: bigint, d: bigint) => { const q = n / d; return q * d > n ? q - 1n : q; };
export const ratFloor = (a: Rational): bigint => floorDiv(a.n, a.d);
export const ratCeil = (a: Rational): bigint => -floorDiv(-a.n, a.d);
/** Nearest double of an exact value (rendering only). */
export function ratToNumber(a: Rational): number {
	const whole = floorDiv(a.n, a.d);
	return Number(whole) + Number(a.n - whole * a.d) / Number(a.d);
}
const ratString = (a: Rational) => a.d === 1n ? String(a.n) : `${a.n}/${a.d}`;

/**
 * Exact positive ratio from `1.5`, `3/2` or `2` (at most 12 digits per side). A number is accepted only when its
 * decimal text is plain (no exponent). Zero, negative, empty or imprecise values are refused, never rounded.
 */
export function parseCalendarRatio(value: unknown): { ok: true; ratio: Rational } | { ok: false; issue: CalendarIssue } {
	const bad = (message: string) => ({ ok: false as const, issue: { path: 'ratio', code: 'invalid-ratio', message } });
	const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
	const digits = CALENDAR_CONVERSION_LIMITS.ratioDigits;
	const decimal = new RegExp(`^(\\d{1,${digits}})(?:\\.(\\d{1,${digits}}))?$`, 'u').exec(text);
	const fraction = new RegExp(`^(\\d{1,${digits}})\\s*/\\s*(\\d{1,${digits}})$`, 'u').exec(text);
	let ratio: Rational;
	if (decimal) ratio = rational(BigInt(decimal[1]! + (decimal[2] ?? '')), 10n ** BigInt((decimal[2] ?? '').length));
	else if (fraction) { if (BigInt(fraction[2]!) === 0n) return bad('A ratio cannot divide by zero.'); ratio = rational(BigInt(fraction[1]!), BigInt(fraction[2]!)); }
	else return bad('Write the ratio as a positive number such as 1.5 or a fraction such as 3/2.');
	return ratio.n > 0n ? { ok: true, ratio } : bad('A ratio must be greater than zero.');
}

// ── Scales: custom calendars and the unchanged Standard Gregorian ───────────

/** An exact anchor: a unit boundary chosen explicitly, or a full date with an exact clock time. */
export interface CalendarAnchorPoint { date: readonly string[]; time?: string; edge?: 'start' | 'end'; }

export interface CalendarSpanDescription {
	label: string;
	/** True when the span (or instant) is exactly what the label names; false means "lies within". */
	exact: boolean;
}

export interface CalendarScale {
	ref: CalendarRef;
	key: string;
	name: string;
	ticksPerBase: number;
	/** Representable half-open tick range. */
	minTicks: number; maxTicks: number;
	/** Tick length of a unit with one fixed length, else null (variable or unknown units cannot carry a ratio). */
	unitTicks(unit: string): number | null;
	point(point: CalendarAnchorPoint): { ok: true; ticks: number } | { ok: false; issue: CalendarIssue };
	/** Truthful label for an exact span [start, end) or an instant (start = end); never rounds into a false exact date. */
	describe(start: Rational, end: Rational): CalendarSpanDescription;
	calendar: CompiledCalendar | null;
}

const issue = (path: string, code: string, message: string) => ({ ok: false as const, issue: { path, code, message } });
const safeTicks = (value: Rational): number | null => value.d === 1n && value.n >= BigInt(Number.MIN_SAFE_INTEGER) && value.n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value.n) : null;

export function customCalendarScale(calendar: CompiledCalendar): CalendarScale {
	const base = calendar.levels.length - 1;
	const label = (ticks: number, level: number) => formatCalendarDate(calendar, calendarUnitAt(calendar, ticks, level)!.parts);
	return {
		ref: calendar.ref, key: calendarRefKey(calendar.ref), name: calendar.name, ticksPerBase: calendar.ticksPerBase,
		minTicks: calendar.minTicks, maxTicks: calendar.maxTicks, calendar,
		unitTicks(unit) {
			const level = calendar.levels.find(candidate => candidate.id === unit);
			if (level) return level.fixedTicks;
			return calendar.clock.find(candidate => candidate.id === unit)?.ticks ?? null;
		},
		point(point) {
			const parsed = parseCalendarDateTokens(calendar, point.date);
			if (!parsed.ok) return { ok: false, issue: parsed.issue };
			if (!parsed.interval) return issue('date', 'missing-anchor', 'Choose the date where both calendars meet.');
			if (point.time !== undefined) {
				if (point.edge !== undefined) return issue('edge', 'ambiguous-anchor', 'Use either an exact time or a unit boundary, not both.');
				const time = parseCalendarTime(calendar, point.time), instant = calendarInstant(calendar, parsed.interval, time);
				return instant === null ? issue('time', 'inexact-anchor', 'An anchor time needs a complete date and an exact clock time.') : { ok: true, ticks: instant };
			}
			if (point.edge === 'start') return { ok: true, ticks: parsed.interval.startTicks };
			if (point.edge === 'end') return { ok: true, ticks: parsed.interval.endTicks };
			return issue('edge', 'inexact-anchor', 'A date covers a period; choose its start or its end as the meeting point.');
		},
		describe(start, end) {
			const within = (ticks: number) => ticks >= calendar.minTicks && ticks < calendar.maxTicks;
			const s = safeTicks(start), e = safeTicks(end);
			if (ratEq(start, end)) {
				if (s !== null && within(s)) {
					const at = calendarPartsAt(calendar, s)!, date = formatCalendarDate(calendar, at.parts);
					if (calendar.clock.length) return { label: `${date} ${formatCalendarClock(calendar, at.within)}`, exact: true };
					if (at.within === 0) return { label: `Start of ${date}`, exact: true };
				}
				const floor = Number(ratFloor(start));
				return within(floor) ? { label: `Within ${label(floor, base)}`, exact: false } : { label: 'Outside this calendar', exact: false };
			}
			if (s !== null && e !== null && within(s) && within(e - 1)) {
				for (let level = 0; level <= base; level++) {
					const first: CalendarInterval = calendarUnitAt(calendar, s, level)!, last: CalendarInterval = calendarUnitAt(calendar, e - 1, level)!;
					if (first.startTicks !== s || last.endTicks !== e) continue;
					const a = formatCalendarDate(calendar, first.parts), b = formatCalendarDate(calendar, last.parts);
					return { label: a === b ? a : `${a} – ${b}`, exact: true };
				}
				// Exact clock boundaries inside smallest units.
				const a = calendarPartsAt(calendar, s)!, b = calendarPartsAt(calendar, e)!;
				return { label: `${formatCalendarDate(calendar, a.parts)} ${formatCalendarClock(calendar, a.within)} – ${formatCalendarDate(calendar, b.parts)} ${formatCalendarClock(calendar, b.within)}`, exact: true };
			}
			const lo = Number(ratFloor(start)), hi = Number(ratCeil(end)) - 1;
			if (!within(lo) || !within(hi)) return { label: 'Outside this calendar', exact: false };
			const a = label(lo, base), b = label(hi, base);
			return { label: a === b ? `Within ${a}` : `Within ${a} – ${b}`, exact: false };
		},
	};
}

const MINUTES = 1440;
const GREGORIAN_MIN = timelineDayNumber(-999999, 1, 1) * MINUTES, GREGORIAN_MAX = timelineDayNumber(1000000, 1, 1) * MINUTES;
const civilLabel = (day: number) => { const c = timelineCivilDate(day); return formatTimelineDate({ year: c.year, month: c.month, day: c.day, precision: 'day', start: day, end: day + 1 }); };
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * The Standard Gregorian calendar as a conversion endpoint, built on the existing Timeline date functions and left
 * unchanged by them: ticks are minutes from 1970-01-01, units are day, hour and minute, anchors are `YYYY`,
 * `YYYY-MM` or `YYYY-MM-DD` with an explicit edge, or a full date with a strict 24-hour `HH:MM` time.
 */
export const STANDARD_GREGORIAN_SCALE: CalendarScale = Object.freeze({
	ref: STANDARD_GREGORIAN_REF, key: calendarRefKey(STANDARD_GREGORIAN_REF), name: 'Standard Gregorian', ticksPerBase: MINUTES,
	minTicks: GREGORIAN_MIN, maxTicks: GREGORIAN_MAX, calendar: null,
	unitTicks: (unit: string) => unit === 'day' ? MINUTES : unit === 'hour' ? 60 : unit === 'minute' ? 1 : null,
	point(point: CalendarAnchorPoint) {
		const text = point.date.length === 1 ? point.date[0]! : '';
		if (!/^-?\d{1,6}(?:-\d{1,2}(?:-\d{1,2})?)?$/u.test(text)) return issue('date', 'invalid-date', 'Use YYYY, YYYY-MM or YYYY-MM-DD.');
		const date = parseTimelineDate(text);
		if (!date) return issue('date', 'invalid-date', 'That date does not exist.');
		if (point.time !== undefined) {
			const match = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(point.time.trim());
			if (point.edge !== undefined) return issue('edge', 'ambiguous-anchor', 'Use either an exact time or a unit boundary, not both.');
			if (!match || date.precision !== 'day') return issue('time', 'inexact-anchor', 'An anchor time needs a complete date and a 24-hour HH:MM time.');
			return { ok: true as const, ticks: date.start * MINUTES + Number(match[1]) * 60 + Number(match[2]) };
		}
		if (point.edge === 'start') return { ok: true as const, ticks: date.start * MINUTES };
		if (point.edge === 'end') return { ok: true as const, ticks: date.end * MINUTES };
		return issue('edge', 'inexact-anchor', 'A date covers a period; choose its start or its end as the meeting point.');
	},
	describe(start: Rational, end: Rational): CalendarSpanDescription {
		const inRange = (m: number) => m >= GREGORIAN_MIN && m < GREGORIAN_MAX;
		const s = safeTicks(start), e = safeTicks(end);
		if (ratEq(start, end)) {
			if (s !== null && inRange(s)) return { label: `${civilLabel(Math.floor(s / MINUTES))} ${hhmm(((s % MINUTES) + MINUTES) % MINUTES)}`, exact: true };
			const floor = Number(ratFloor(start));
			return inRange(floor) ? { label: `Within ${civilLabel(Math.floor(floor / MINUTES))}`, exact: false } : { label: 'Outside this calendar', exact: false };
		}
		if (s !== null && e !== null && inRange(s) && inRange(e - 1) && s % MINUTES === 0 && e % MINUTES === 0) {
			const a = timelineCivilDate(s / MINUTES), b = timelineCivilDate(e / MINUTES), lastDay = e / MINUTES - 1, last = timelineCivilDate(lastDay);
			const years = a.month === 1 && a.day === 1 && b.month === 1 && b.day === 1, months = a.day === 1 && b.day === 1;
			const fmt = (year: number, month: number | null) => formatTimelineDate({ year, month, day: null, precision: month === null ? 'year' : 'month', start: 0, end: 0 });
			const [x, y] = years ? [fmt(a.year, null), fmt(last.year, null)] : months ? [fmt(a.year, a.month), fmt(last.year, last.month)] : [civilLabel(s / MINUTES), civilLabel(lastDay)];
			return { label: x === y ? x : `${x} – ${y}`, exact: true };
		}
		if (s !== null && e !== null && inRange(s) && inRange(e)) {
			const at = (m: number) => `${civilLabel(Math.floor(m / MINUTES))} ${hhmm(((m % MINUTES) + MINUTES) % MINUTES)}`;
			return { label: `${at(s)} – ${at(e)}`, exact: true };
		}
		const lo = Number(ratFloor(start)), hi = Number(ratCeil(end)) - 1;
		if (!inRange(lo) || !inRange(hi)) return { label: 'Outside this calendar', exact: false };
		const a = Math.floor(lo / MINUTES), b = Math.floor(hi / MINUTES);
		return { label: a === b ? `Within ${civilLabel(a)}` : `Within ${civilLabel(a)} – ${civilLabel(b)}`, exact: false };
	},
});

// ── Assignments and consistent composition ──────────────────────────────────

export interface CalendarConversionEndpoint { calendar: CalendarRef; unit: string; point: CalendarAnchorPoint; }
export interface CalendarConversionAssignment {
	id: string;
	/** One `source.unit` equals `ratio` × `target.unit`; `source.point` is the same moment as `target.point`. */
	source: CalendarConversionEndpoint;
	target: CalendarConversionEndpoint;
	ratio: string;
}

/** Exact affine map on ticks: to = scale × from + offset. */
export interface CalendarTransform { scale: Rational; offset: Rational; }
const identity: CalendarTransform = { scale: rational(1n), offset: rational(0n) };
export const applyTransform = (t: CalendarTransform, x: Rational): Rational => ratAdd(ratMul(t.scale, x), t.offset);
/** Apply `first`, then `second`. */
export const composeTransforms = (first: CalendarTransform, second: CalendarTransform): CalendarTransform =>
	({ scale: ratMul(second.scale, first.scale), offset: ratAdd(ratMul(second.scale, first.offset), second.offset) });
export const invertTransform = (t: CalendarTransform): CalendarTransform =>
	({ scale: ratDiv(rational(1n), t.scale), offset: ratDiv(rational(-t.offset.n, t.offset.d), t.scale) });
const sameTransform = (a: CalendarTransform, b: CalendarTransform) => ratEq(a.scale, b.scale) && ratEq(a.offset, b.offset);

export interface CalendarAssignmentStatus { id: string; ok: boolean; issues: CalendarIssue[]; }
export type CalendarTransformResult =
	| { ok: true; transform: CalendarTransform }
	| { ok: false; reason: 'unknown-calendar' | 'no-conversion' | 'conflict'; message: string };

export interface CalendarConversions {
	assignments: readonly CalendarAssignmentStatus[];
	/** Conflicting groups: every calendar in one is unavailable for conversion until corrected. */
	conflicts: readonly { calendars: readonly string[]; assignments: readonly string[]; message: string }[];
	transform(from: CalendarRef, to: CalendarRef): CalendarTransformResult;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function endpoint(raw: unknown, path: string, scales: ReadonlyMap<string, CalendarScale>, issues: CalendarIssue[]):
	{ scale: CalendarScale; unitTicks: number; point: number } | null {
	if (!isRecord(raw)) { issues.push({ path, code: 'invalid-endpoint', message: 'Choose a calendar, a unit and a meeting point.' }); return null; }
	for (const key of Object.keys(raw)) if (!['calendar', 'unit', 'point'].includes(key)) issues.push({ path: `${path}.${key}`, code: 'unsupported-field', message: `"${key}" is not a supported conversion setting.` });
	const ref = raw.calendar, point = raw.point;
	if (!isRecord(ref) || typeof ref.id !== 'string' || typeof ref.revision !== 'number') { issues.push({ path: `${path}.calendar`, code: 'invalid-reference', message: 'Missing calendar reference.' }); return null; }
	const scale = scales.get(calendarRefKey(ref as unknown as CalendarRef));
	if (!scale) { issues.push({ path: `${path}.calendar`, code: 'unknown-calendar', message: 'That calendar revision is not available.' }); return null; }
	const unitTicks = typeof raw.unit === 'string' ? scale.unitTicks(raw.unit) : null;
	if (unitTicks === null) issues.push({ path: `${path}.unit`, code: 'variable-unit', message: 'Choose a unit whose length never varies (for example the smallest division).' });
	if (!isRecord(point) || !Array.isArray(point.date) || !point.date.every(token => typeof token === 'string')
		|| (point.time !== undefined && typeof point.time !== 'string') || (point.edge !== undefined && point.edge !== 'start' && point.edge !== 'end')
		|| Object.keys(point).some(key => !['date', 'time', 'edge'].includes(key))) {
		issues.push({ path: `${path}.point`, code: 'invalid-anchor', message: 'Choose the date (and optional exact time) where both calendars meet.' });
		return null;
	}
	const at = scale.point(point as unknown as CalendarAnchorPoint);
	if (!at.ok) { issues.push({ ...at.issue, path: `${path}.point.${at.issue.path}` }); return null; }
	return unitTicks === null ? null : { scale, unitTicks, point: at.ticks };
}

/**
 * Validates assignments against the available scales and builds every consistent conversion. Revisions of one
 * calendar with identical arithmetic are joined without an assignment; any other pair needs an explicit path.
 * Bounded: at most 64 assignments; work is linear in calendars plus assignments.
 */
export function buildCalendarConversions(scaleList: readonly CalendarScale[], rawAssignments: readonly unknown[]): CalendarConversions {
	const scales = new Map(scaleList.map(scale => [scale.key, scale] as const));
	const statuses: CalendarAssignmentStatus[] = [], edges: { from: string; to: string; transform: CalendarTransform; id: string | null }[] = [];
	const seen = new Set<string>();
	rawAssignments.forEach((raw, index) => {
		const issues: CalendarIssue[] = [], id = isRecord(raw) && typeof raw.id === 'string' ? raw.id : `#${index}`;
		statuses.push({ id, ok: false, issues });
		if (index >= CALENDAR_CONVERSION_LIMITS.assignments) { issues.push({ path: '', code: 'too-many', message: `A Series can use at most ${CALENDAR_CONVERSION_LIMITS.assignments} conversions.` }); return; }
		if (!isRecord(raw)) { issues.push({ path: '', code: 'invalid-assignment', message: 'A conversion must be an object.' }); return; }
		for (const key of Object.keys(raw)) if (!['id', 'source', 'target', 'ratio'].includes(key)) issues.push({ path: key, code: 'unsupported-field', message: `"${key}" is not a supported conversion setting.` });
		if (!CONVERSION_ID_PATTERN.test(id)) issues.push({ path: 'id', code: 'invalid-id', message: 'A conversion ID is "conv-" followed by a lowercase UUID.' });
		else if (seen.has(id)) issues.push({ path: 'id', code: 'duplicate-id', message: 'Two conversions share this ID.' });
		seen.add(id);
		const ratio = parseCalendarRatio(raw.ratio);
		if (!ratio.ok) issues.push(ratio.issue);
		const source = endpoint(raw.source, 'source', scales, issues), target = endpoint(raw.target, 'target', scales, issues);
		if (source && target && source.scale.ref.id === target.scale.ref.id) issues.push({ path: 'target', code: 'same-calendar', message: 'A conversion connects two different calendars.' });
		if (issues.length || !source || !target || !ratio.ok) return;
		// Per tick: one source tick = ratio × targetUnit / sourceUnit target ticks.
		const scale = ratDiv(ratMul(ratio.ratio, ratInt(target.unitTicks)), ratInt(source.unitTicks));
		const transform = { scale, offset: ratSub(ratInt(target.point), ratMul(scale, ratInt(source.point))) };
		edges.push({ from: source.scale.key, to: target.scale.key, transform, id });
		statuses[index] = { id, ok: true, issues };
	});
	// Proven-equivalent revisions of the same calendar share one scale.
	const customs = scaleList.filter(scale => scale.calendar);
	for (let i = 0; i < customs.length; i++) for (let j = i + 1; j < customs.length; j++)
		if (calendarRevisionsCompatible(customs[i]!.calendar!, customs[j]!.calendar!)) edges.push({ from: customs[i]!.key, to: customs[j]!.key, transform: identity, id: null });

	// Spanning assignment: transform from each component root to every member; any disagreeing edge marks a conflict.
	const adjacency = new Map<string, { to: string; transform: CalendarTransform; id: string | null }[]>();
	for (const edge of edges) {
		adjacency.set(edge.from, [...adjacency.get(edge.from) ?? [], { to: edge.to, transform: edge.transform, id: edge.id }]);
		adjacency.set(edge.to, [...adjacency.get(edge.to) ?? [], { to: edge.from, transform: invertTransform(edge.transform), id: edge.id }]);
	}
	const rootOf = new Map<string, string>(), fromRoot = new Map<string, CalendarTransform>(), conflicted = new Map<string, Set<string>>();
	for (const key of scales.keys()) {
		if (rootOf.has(key)) continue;
		rootOf.set(key, key); fromRoot.set(key, identity);
		const queue = [key];
		for (let head = 0; head < queue.length; head++) {
			const at = queue[head]!, mine = fromRoot.get(at)!;
			for (const edge of adjacency.get(at) ?? []) {
				const wanted = composeTransforms(mine, edge.transform);
				if (!rootOf.has(edge.to)) { rootOf.set(edge.to, key); fromRoot.set(edge.to, wanted); queue.push(edge.to); }
				else if (!sameTransform(fromRoot.get(edge.to)!, wanted)) {
					const set = conflicted.get(key) ?? new Set<string>(); if (edge.id) set.add(edge.id); conflicted.set(key, set);
				}
			}
		}
	}
	const conflicts = [...conflicted].map(([root, ids]) => {
		const calendars = [...rootOf].filter(([, r]) => r === root).map(([key]) => key);
		return { calendars, assignments: [...ids].sort(), message: `These conversions disagree about how ${calendars.map(key => scales.get(key)!.name).join(', ')} line up; correct or remove one so every path gives the same result.` };
	});
	return {
		assignments: statuses, conflicts,
		transform(from, to) {
			const a = calendarRefKey(from), b = calendarRefKey(to);
			if (!scales.has(a) || !scales.has(b)) return { ok: false, reason: 'unknown-calendar', message: 'That calendar revision is not available.' };
			const root = rootOf.get(a)!;
			if (root !== rootOf.get(b)) return { ok: false, reason: 'no-conversion', message: `No conversion connects ${scales.get(a)!.name} and ${scales.get(b)!.name}.` };
			if (conflicted.has(root)) return { ok: false, reason: 'conflict', message: conflicts.find(conflict => conflict.calendars.includes(a))!.message };
			return { ok: true, transform: composeTransforms(invertTransform(fromRoot.get(a)!), fromRoot.get(b)!) };
		},
	};
}

export type CalendarConvertedSpan =
	| { ok: true; startTicks: Rational; endTicks: Rational; start: number; end: number; description: CalendarSpanDescription }
	| { ok: false; reason: 'out-of-range'; message: string };

/**
 * Converts an exact source span (or instant, start = end) onto a target scale, keeping both endpoints: a coarse
 * source period stays a period, and a target boundary inside a unit is described as "within", never rounded.
 */
export function convertCalendarSpan(transform: CalendarTransform, target: CalendarScale, startTicks: number, endTicks: number): CalendarConvertedSpan {
	const start = applyTransform(transform, ratInt(startTicks)), end = applyTransform(transform, ratInt(endTicks));
	if (ratCmp(start, ratInt(target.minTicks)) < 0 || ratCmp(end, ratInt(target.maxTicks)) > 0)
		return { ok: false, reason: 'out-of-range', message: `This date is outside the range ${target.name} can represent.` };
	const base = ratInt(target.ticksPerBase);
	return { ok: true, startTicks: start, endTicks: end, start: ratToNumber(ratDiv(start, base)), end: ratToNumber(ratDiv(end, base)), description: target.describe(start, end) };
}

/** Readable exact transform (diagnostics and review text). */
export const describeTransform = (t: CalendarTransform): string => `× ${ratString(t.scale)} + ${ratString(t.offset)}`;
