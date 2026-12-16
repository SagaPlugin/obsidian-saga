import { isLeapTopUnit, topIndex, topLeapAwareSpan, topNumber, type CalendarIssue, type CalendarRef, type CompiledCalendar } from './calendar-model';
import type { TimelineTick } from '../timeline-view-model';

/**
 * Exact measured arithmetic over a compiled custom calendar. Coordinates are integer ticks (the smallest unit times
 * its clock positions) relative to the start of the top division's starting unit; `start`/`end` in smallest units
 * are derived for rendering. Never uses JavaScript Date and never guesses a missing length.
 */

/** One stated division: a number (numbered) or a period index (named). */
export interface CalendarPart { level: number; value: number; }

export interface CalendarInterval {
	ref: CalendarRef;
	parts: readonly CalendarPart[];
	/** Divisions stated; fewer than the calendar's divisions is a coarse date covering its whole period. */
	precision: number;
	division: string;
	/** Exact half-open tick span. */
	startTicks: number; endTicks: number;
	/** The same span in smallest units (rendering coordinate). */
	start: number; end: number;
	/** Stable scope identity: two Events share a local scope only with the same key. */
	key: string;
}

export type CalendarDateParse = { ok: true; interval: CalendarInterval | null } | { ok: false; issue: CalendarIssue };

const fail = (path: string, code: string, message: string): { ok: false; issue: CalendarIssue } => ({ ok: false, issue: { path, code, message } });
const leapIndex = (calendar: CompiledCalendar, top: number) => isLeapTopUnit(calendar, top) ? 1 : 0;

/** Ticks from the coordinate origin to the start of top unit `top` (negative before the starting number). */
export function calendarTopStart(calendar: CompiledCalendar, top: number): number {
	const origin = calendar.levels[0]!.start;
	return top >= origin ? topLeapAwareSpan(calendar, origin, top) : -topLeapAwareSpan(calendar, top, origin);
}

/** Number of `level` units inside the parent unit described by `parents` (null for the unbounded top). */
function childCount(calendar: CompiledCalendar, level: number, parents: readonly CalendarPart[], leap: 0 | 1): number | null {
	const current = calendar.levels[level]!, parent = calendar.levels[level - 1];
	if (!parent) return null;
	if (current.kind === 'named') return current.active[leap].length;
	if (parent.kind === 'named') return parent.periods[parents[level - 1]!.value]!.childCount![leap];
	return current.count;
}

/** Exact bounds of the unit named by a (validated) prefix of parts. */
function bounds(calendar: CompiledCalendar, parts: readonly CalendarPart[]): { startTicks: number; endTicks: number } {
	const top = parts[0]!.value, leap = leapIndex(calendar, top);
	let start = calendarTopStart(calendar, top), length = calendar.topTicks[leap];
	for (let i = 1; i < parts.length; i++) {
		const level = calendar.levels[i]!, value = parts[i]!.value;
		if (level.kind === 'numbered') { length = level.unitTicks[leap]; start += (value - level.start) * length; }
		else { start += level.offsets[leap][level.active[leap].indexOf(value)]!; length = level.periods[value]!.ticks[leap]; }
	}
	return { startTicks: start, endTicks: start + length };
}

function interval(calendar: CompiledCalendar, parts: readonly CalendarPart[]): CalendarInterval {
	const { startTicks, endTicks } = bounds(calendar, parts), level = calendar.levels[parts.length - 1]!;
	return { ref: calendar.ref, parts, precision: parts.length, division: level.id, startTicks, endTicks,
		start: startTicks / calendar.ticksPerBase, end: endTicks / calendar.ticksPerBase,
		key: `${calendar.ref.id}@${calendar.ref.revision}:${parts.length}:${startTicks}:${endTicks}` };
}

/**
 * Checks parts (a contiguous prefix from the top) against the calendar and returns their measured interval.
 * Each value must exist in its actual parent (variable lengths and leap-only periods included); nothing is clamped.
 */
export function calendarInterval(calendar: CompiledCalendar, parts: readonly CalendarPart[]): CalendarDateParse {
	if (!parts.length) return { ok: true, interval: null };
	if (parts.length > calendar.levels.length) return fail('date', 'too-precise', 'The date has more parts than the calendar has divisions.');
	const top = parts[0]!.value;
	if (!Number.isSafeInteger(top) || top < calendar.topMin || top > calendar.topMax)
		return fail('date.0', 'out-of-range', `${calendar.levels[0]!.name} must be from ${calendar.topMin} to ${calendar.topMax}.`);
	if (calendar.skipZero && top === 0)
		return fail('date.0', 'no-zero', `There is no ${calendar.levels[0]!.name} 0: ${calendar.levels[0]!.name} -1 comes right before ${calendar.levels[0]!.name} 1.`);
	const leap = leapIndex(calendar, top);
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i]!, level = calendar.levels[i]!;
		if (part.level !== i || !Number.isSafeInteger(part.value)) return fail(`date.${i}`, 'invalid-date', 'Date parts must follow the divisions in order.');
		if (i === 0) continue;
		if (level.kind === 'named') {
			if (!level.active[leap].includes(part.value)) return fail(`date.${i}`, 'not-in-unit', `${level.periods[part.value]?.name ?? 'That period'} does not occur in this ${calendar.levels[i - 1]!.name}.`);
		} else {
			const count = childCount(calendar, i, parts, leap)!, index = part.value - level.start;
			if (index < 0 || index >= count) return fail(`date.${i}`, 'not-in-unit', `${level.name} must be from ${level.start} to ${level.start + count - 1} here.`);
		}
	}
	return { ok: true, interval: interval(calendar, parts) };
}

/** Reads stored `division=value` tokens. An empty list is undated, never unit zero. */
export function parseCalendarDateTokens(calendar: CompiledCalendar, tokens: readonly unknown[]): CalendarDateParse {
	const parts: CalendarPart[] = [];
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i], level = calendar.levels[i];
		if (!level) return fail('date', 'too-precise', 'The date has more parts than the calendar has divisions.');
		const match = typeof token === 'string' ? /^([a-z0-9][a-z0-9-]*)=(.+)$/u.exec(token) : null;
		if (!match || match[1] !== level.id) return fail(`date.${i}`, 'invalid-date', `Expected "${level.id}=…" here.`);
		const raw = match[2]!;
		if (level.kind === 'numbered') {
			if (!/^-?\d{1,10}$/u.test(raw)) return fail(`date.${i}`, 'invalid-date', `${level.name} must be a whole number.`);
			parts.push({ level: i, value: Number(raw) });
		} else {
			const period = level.periods.find(candidate => candidate.id === raw);
			if (!period) return fail(`date.${i}`, 'unknown-period', `"${raw}" is not a ${level.name} of this calendar revision.`);
			parts.push({ level: i, value: period.index });
		}
	}
	return calendarInterval(calendar, parts);
}

export function calendarDateTokens(calendar: CompiledCalendar, parts: readonly CalendarPart[]): string[] {
	return parts.map(part => {
		const level = calendar.levels[part.level]!;
		return `${level.id}=${level.kind === 'named' ? level.periods[part.value]!.id : part.value}`;
	});
}

/** Parts of the smallest unit containing `ticks`, or null outside the representable range. */
export function calendarPartsAt(calendar: CompiledCalendar, ticks: number): { parts: CalendarPart[]; within: number } | null {
	if (!Number.isSafeInteger(ticks) || ticks < calendar.minTicks || ticks >= calendar.maxTicks) return null;
	const origin = calendar.levels[0]!.start, cycle = calendar.leap
		? topLeapAwareSpan(calendar, 0, calendar.leap.every) / calendar.leap.every : calendar.topTicks[0];
	// Estimated and corrected on the continuous index, so a numbering without 0 never lands on it.
	const lowest = topIndex(calendar, calendar.topMin), highest = topIndex(calendar, calendar.topMax);
	let at = Math.max(lowest, Math.min(highest, topIndex(calendar, origin) + Math.floor(ticks / cycle)));
	for (let guard = 0; guard < 8 && at > lowest && calendarTopStart(calendar, topNumber(calendar, at)) > ticks; guard++) at--;
	for (let guard = 0; guard < 8 && at < highest && calendarTopStart(calendar, topNumber(calendar, at + 1)) <= ticks; guard++) at++;
	const top = topNumber(calendar, at);
	const leap = leapIndex(calendar, top), parts: CalendarPart[] = [{ level: 0, value: top }];
	let rest = ticks - calendarTopStart(calendar, top);
	for (let i = 1; i < calendar.levels.length; i++) {
		const level = calendar.levels[i]!;
		if (level.kind === 'numbered') {
			const index = Math.floor(rest / level.unitTicks[leap]);
			parts.push({ level: i, value: level.start + index }); rest -= index * level.unitTicks[leap];
		} else {
			const offsets = level.offsets[leap], active = level.active[leap];
			let k = offsets.length - 1;
			while (k > 0 && offsets[k]! > rest) k--;
			parts.push({ level: i, value: active[k]! }); rest -= offsets[k]!;
		}
	}
	return { parts, within: rest };
}

/** The unit at `level` containing `ticks`. */
export function calendarUnitAt(calendar: CompiledCalendar, ticks: number, level: number): CalendarInterval | null {
	const located = calendarPartsAt(calendar, ticks);
	return located ? interval(calendar, located.parts.slice(0, level + 1)) : null;
}

// ── Labels ──────────────────────────────────────────────────────────────────

export function calendarPartLabel(calendar: CompiledCalendar, part: CalendarPart): string {
	const level = calendar.levels[part.level]!;
	if (level.kind === 'named') return level.periods[part.value]!.name;
	return level.label === 'number' ? String(part.value) : `${level.name} ${part.value}`;
}

/** The date as stated (coarse dates name only their stated divisions), in the calendar's format order. */
export function formatCalendarDate(calendar: CompiledCalendar, parts: readonly CalendarPart[]): string {
	const labels = parts.map(part => calendarPartLabel(calendar, part));
	return (calendar.order === 'largest-first' ? labels : labels.reverse()).join(calendar.separator);
}

// ── Time ────────────────────────────────────────────────────────────────────

export type CalendarTime =
	| { kind: 'none'; text: '' }
	/** Exact clock position: `ticks` within the smallest unit; `fraction` = ticks / ticksPerBase. */
	| { kind: 'clock'; text: string; ticks: number; fraction: number; exact: true }
	/** A named part of the smallest unit: local order/spacing only, no elapsed duration. */
	| { kind: 'phase'; text: string; phase: number; fraction: number; exact: false }
	/** Kept and shown, never ordered by. */
	| { kind: 'text'; text: string };

/**
 * Reads Time against the originating calendar: `phase:<id>` or a phase name, or a full clock position written with
 * `:` between units (a single-unit clock also accepts a bare number). Anything else stays unrecognized text.
 */
export function parseCalendarTime(calendar: CompiledCalendar, value: unknown): CalendarTime {
	const text = typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
	if (!text) return { kind: 'none', text: '' };
	const lower = text.toLocaleLowerCase();
	const tokenMatch = /^phase:([a-z0-9-]+)$/u.exec(text);
	const phase = calendar.phases.findIndex(candidate => tokenMatch ? candidate.id === tokenMatch[1] : candidate.name.toLocaleLowerCase() === lower);
	if (phase >= 0) return { kind: 'phase', text, phase, fraction: (phase + 0.5) / calendar.phases.length, exact: false };
	if (calendar.clock.length) {
		const values = text.split(':');
		if (values.length === calendar.clock.length && values.every(part => /^\d{1,4}$/u.test(part))) {
			let ticks = 0;
			for (let i = 0; i < values.length; i++) {
				const unit = calendar.clock[i]!, n = Number(values[i]);
				if (n >= unit.count) return { kind: 'text', text };
				ticks += n * unit.ticks;
			}
			return { kind: 'clock', text, ticks, fraction: ticks / calendar.ticksPerBase, exact: true };
		}
	}
	return { kind: 'text', text };
}

/** Clock text for an exact position within the smallest unit (`7:05`). */
export function formatCalendarClock(calendar: CompiledCalendar, ticks: number): string {
	let rest = ticks;
	return calendar.clock.map((unit, i) => {
		const n = Math.floor(rest / unit.ticks); rest -= n * unit.ticks;
		return i === 0 ? String(n) : String(n).padStart(String(unit.count - 1).length, '0');
	}).join(':');
}

/** An exact instant only for a full-precision date with an exact clock time; otherwise null (no invented position). */
export function calendarInstant(calendar: CompiledCalendar, date: CalendarInterval, time: CalendarTime): number | null {
	return time.kind === 'clock' && date.precision === calendar.levels.length ? date.startTicks + time.ticks : null;
}

// ── Axis ticks ──────────────────────────────────────────────────────────────

const TOP_STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000, 100000, 250000, 500000, 1000000];
const CLOCK_STEPS = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 25, 30, 50, 100, 200, 250, 500];
const MAX_TICKS = 400, MAX_VISITS = 20_000;
/**
 * A lower division's columns are kept down to this share of `minSpacing` (owner review): the next coarser columns are
 * whole parent units, often dozens of units wide, so switching late left large empty columns. Its own short label
 * still fits; the long parent sublabel is clipped to the column with the full text in a tooltip.
 */
const LOWER_SPACING = 0.6;

/**
 * Division-aligned axis ticks over [from, to] smallest units, the finest step at least `minSpacing` px apart (same
 * contract as the Standard `timelineWorldTicks`). Lower divisions step by their number within each parent; zoomed
 * in past one smallest unit, clock units or phases appear as minor ticks. Bounded in ticks and visited units.
 */
export function calendarTicks(calendar: CompiledCalendar, from: number, to: number, pxPerBase: number, minSpacing = 90): TimelineTick[] {
	if (!(to > from) || !(pxPerBase > 0) || !Number.isFinite(from) || !Number.isFinite(to)) return [];
	const pxPerTick = pxPerBase / calendar.ticksPerBase;
	// Below the top, every unit gets its own column (a step of 1): skipping units would put an Event under a
	// neighbour's label. When they no longer fit, the parent division's units take over.
	const candidates = calendar.levels.flatMap((level, i) => (i === 0 ? TOP_STEPS : [1])
		.map(step => ({ level: i, step, ticks: (i === 0 ? (calendar.leap ? topLeapAwareSpan(calendar, 0, calendar.leap.every) / calendar.leap.every : calendar.topTicks[0]) : level.averageTicks) * step })))
		.sort((a, b) => a.ticks - b.ticks || b.level - a.level);
	const chosen = candidates.find(candidate => candidate.ticks * pxPerTick >= (candidate.level === 0 ? minSpacing : minSpacing * LOWER_SPACING))
		?? candidates[candidates.length - 1]!;
	const lo = Math.max(calendar.minTicks, Math.ceil(from * calendar.ticksPerBase)), hi = Math.min(calendar.maxTicks - 1, Math.floor(to * calendar.ticksPerBase));
	if (hi < lo) return [];
	const ticks: TimelineTick[] = [];
	const first = calendarPartsAt(calendar, lo)!.parts[0]!.value, last = calendarPartsAt(calendar, hi)!.parts[0]!.value;
	if (chosen.level === 0) {
		for (let step = Math.floor(first / chosen.step) * chosen.step; step <= last && ticks.length < MAX_TICKS; step += chosen.step) {
			// Without a 0, its step mark goes to 1, the first number (a step of 1 already reaches 1 next).
			const top = calendar.skipZero && step === 0 ? chosen.step === 1 ? null : 1 : step;
			if (top === null) continue;
			const at = calendarTopStart(calendar, top);
			if (at >= lo && at <= hi) ticks.push({ value: at / calendar.ticksPerBase, label: calendarPartLabel(calendar, { level: 0, value: top }) });
		}
		return ticks;
	}
	let visits = 0;
	const descend = (parts: CalendarPart[]): void => {
		const depth = parts.length, level = calendar.levels[depth]!, leap = leapIndex(calendar, parts[0]!.value);
		const count = childCount(calendar, depth, parts, leap)!;
		for (let index = 0; index < count && ticks.length < MAX_TICKS && visits < MAX_VISITS; index++) {
			visits++;
			const value = level.kind === 'named' ? level.active[leap][index]! : level.start + index, own = [...parts, { level: depth, value }];
			const span = bounds(calendar, own);
			if (span.endTicks <= lo) continue;
			if (span.startTicks > hi) return;
			if (depth < chosen.level) { descend(own); continue; }
			if (span.startTicks >= lo)
				ticks.push({ value: span.startTicks / calendar.ticksPerBase, label: calendarPartLabel(calendar, own[depth]!), sublabel: formatCalendarDate(calendar, parts) });
			if (depth === calendar.levels.length - 1) minorTicks(calendar, span.startTicks, lo, hi, pxPerBase, minSpacing, ticks);
		}
	};
	for (let top = first; top <= last && ticks.length < MAX_TICKS && visits < MAX_VISITS; top++) if (!(calendar.skipZero && top === 0)) descend([{ level: 0, value: top }]);
	return ticks.sort((a, b) => a.value - b.value);
}

function minorTicks(calendar: CompiledCalendar, unitStart: number, lo: number, hi: number, pxPerBase: number, minSpacing: number, out: TimelineTick[]): void {
	if (pxPerBase < minSpacing * 2) return;
	const clock = calendar.clock[0];
	if (clock) {
		const step = CLOCK_STEPS.find(candidate => candidate < clock.count && candidate / clock.count * pxPerBase >= minSpacing);
		if (step === undefined) return;
		for (let n = step; n < clock.count && out.length < MAX_TICKS; n += step) {
			const at = unitStart + n * clock.ticks;
			if (at >= lo && at <= hi) out.push({ value: at / calendar.ticksPerBase, label: formatCalendarClock(calendar, n * clock.ticks), minor: true });
		}
		return;
	}
	const taken: number[] = [0, 1], count = calendar.phases.length;
	calendar.phases.forEach((phase, i) => {
		const fraction = (i + 0.5) / count, at = unitStart / calendar.ticksPerBase + fraction;
		if (at * calendar.ticksPerBase < lo || at * calendar.ticksPerBase > hi || taken.some(other => Math.abs(fraction - other) * pxPerBase < minSpacing * 0.8)) return;
		taken.push(fraction);
		if (out.length < MAX_TICKS) out.push({ value: at, label: phase.name, minor: true });
	});
}

// ── Valid values for date input ─────────────────────────────────────────────

/** What a date control may offer for the next division, given the divisions already chosen above it. */
export type CalendarDivisionChoices =
	/** The unbounded top division: any whole number in the representable range. */
	| { kind: 'open'; level: number; min: number; max: number }
	/** Numbers that exist in this parent (variable lengths and leap units included). */
	| { kind: 'numbers'; level: number; first: number; last: number }
	/** The named periods that occur in this parent (leap-only periods only in leap units). */
	| { kind: 'periods'; level: number; periods: readonly { value: number; name: string }[] };

/** Choices for the division after `parents` (a valid prefix), or null when the date is already complete. */
export function calendarDivisionChoices(calendar: CompiledCalendar, parents: readonly CalendarPart[]): CalendarDivisionChoices | null {
	const level = parents.length, division = calendar.levels[level];
	if (!division) return null;
	if (level === 0) return { kind: 'open', level, min: calendar.topMin, max: calendar.topMax };
	const leap = leapIndex(calendar, parents[0]!.value);
	if (division.kind === 'named') return { kind: 'periods', level, periods: division.active[leap].map(index => ({ value: index, name: division.periods[index]!.name })) };
	const count = childCount(calendar, level, parents, leap)!;
	return { kind: 'numbers', level, first: division.start, last: division.start + count - 1 };
}

// ── Durations ───────────────────────────────────────────────────────────────

/** Average ticks of each division over one leap cycle, from the definition's counts alone (no unit is walked). */
export function calendarAverageTicks(calendar: CompiledCalendar): number[] {
	const countsIn = (leap: 0 | 1): number[] => {
		const counts: number[] = [];
		calendar.levels.forEach((level, i) => {
			const parent = calendar.levels[i - 1];
			counts[i] = !parent ? 1
				: level.kind === 'named' ? counts[i - 1]! * level.active[leap].length
					: parent.kind === 'named' ? counts[i - 2]! * parent.active[leap].reduce((sum, period) => sum + parent.periods[period]!.childCount![leap], 0)
						: counts[i - 1]! * level.count!;
		});
		return counts;
	};
	const leapYears = calendar.leap ? 1 : 0, normalYears = (calendar.leap?.every ?? 1) - leapYears;
	const normal = countsIn(0), leap = countsIn(1);
	const total = normalYears * calendar.topTicks[0] + leapYears * calendar.topTicks[1];
	return calendar.levels.map((_, i) => total / (normalYears * normal[i]! + leapYears * leap[i]!));
}
