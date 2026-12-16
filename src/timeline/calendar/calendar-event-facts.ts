import { buildFrontmatterPropertyEdit } from '../../planning/scenes/planning-scene-fields';
import { formatTimelineDate, parseTimelineDate, timelineCivilDate, timelineDayNumber } from '../timeline-view-model';
import { CALENDAR_EVENT_PROPERTIES, CALENDAR_SCHEMA, calendarRefKey, parseCalendarEventFacts, type CalendarRef, type CompiledCalendar } from './calendar-model';
import { calendarUnitAt, formatCalendarDate, parseCalendarDateTokens, parseCalendarTime, type CalendarInterval } from './calendar-arithmetic';
import { STANDARD_GREGORIAN_SCALE, convertCalendarSpan, customCalendarScale, type CalendarScale, type CalendarTransform, type Rational } from './calendar-conversion';
import type { CalendarDefinitionIndex } from './calendar-settings';

/**
 * A Timeline Event's custom date facts in its note: the four reserved properties, written and read exactly. The
 * note stays the only authority: no computed date or Gregorian mirror is stored, and a note with both a native
 * Date and custom facts is a conflict to repair, never resolved by precedence. Pure; callers write through the
 * existing guarded Event edit. See docs/custom-calendars.md#event-dates.
 */

/** `endTokens`: a duration's End date on the same calendar and revision; absent or empty = a moment. */
export interface CustomDateFacts { ref: CalendarRef; tokens: readonly string[]; endTokens?: readonly string[]; }

const P = CALENDAR_EVENT_PROPERTIES;
const KEYS = [P.schema, P.calendar, P.revision, P.date, P.endDate] as const;

const tokenLines = (key: string, tokens: readonly string[]) => tokens.length ? [`${key}:`, ...tokens.map(token => `  - ${JSON.stringify(token)}`)] : [`${key}: []`];

/**
 * The property blocks, in note order, written the same way by creation and by edits. The end date is written only
 * when set (null: no such property).
 */
export function calendarFactLines(facts: CustomDateFacts): Record<(typeof KEYS)[number], string[] | null> {
	return {
		[P.schema]: [`${P.schema}: ${CALENDAR_SCHEMA}`],
		[P.calendar]: [`${P.calendar}: ${JSON.stringify(facts.ref.id)}`],
		[P.revision]: [`${P.revision}: ${facts.ref.revision}`],
		[P.date]: tokenLines(P.date, facts.tokens),
		[P.endDate]: facts.endTokens?.length ? tokenLines(P.endDate, facts.endTokens) : null,
	};
}

export const calendarFactBlock = (facts: CustomDateFacts): string[] => Object.values(calendarFactLines(facts)).flatMap(lines => lines ?? []);

/**
 * Sets (or with null removes) the custom date properties in a full note document; every other property and the
 * body stay byte-identical. An end date is written only when set (a missing key lands right after the date) and
 * removed when cleared. Returns null when nothing changes. Unsupported stored YAML refuses.
 */
export function buildCalendarFactsEdit(content: string, facts: CustomDateFacts | null): string | null {
	let next = content;
	const lines = facts ? calendarFactLines(facts) : null;
	for (const key of KEYS) {
		const edit = buildFrontmatterPropertyEdit(next, key, lines ? lines[key] : null, 'Event', key === P.endDate ? P.date : undefined);
		if (edit) next = edit.content;
	}
	return next === content ? null : next;
}

// ── Reading an Event's date authority ──────────────────────────────────────

export type EventCalendarState =
	/** No custom markers: native Date/Time keep their Gregorian meaning. */
	| { kind: 'standard' }
	/**
	 * A complete, readable custom date (interval null = undated in that calendar). A duration also has `end` and
	 * `endLabel`; `rangeIssue` says why its stated end can't form a range (then the Event is unplaced for repair).
	 */
	| { kind: 'custom'; facts: CustomDateFacts; calendar: CompiledCalendar; interval: CalendarInterval | null; label: string; archived: boolean;
		end?: CalendarInterval | null; endLabel?: string; rangeIssue?: string }
	/** Partial, malformed, unknown, ambiguous or conflicting facts: shown for explicit repair, never reinterpreted. */
	| { kind: 'invalid'; messages: string[]; conflict: boolean; facts: CustomDateFacts | null; calendar: CompiledCalendar | null };

/** Reads an Event's date authority against every definition current settings and the archive hold. */
export function eventCalendarState(values: Readonly<Record<string, unknown>>, index: CalendarDefinitionIndex): EventCalendarState {
	const parsed = parseCalendarEventFacts(values);
	if (parsed.kind === 'none') return { kind: 'standard' };
	if (parsed.kind === 'invalid') {
		const conflict = parsed.issues.some(issue => issue.code === 'conflicting-date');
		// A conflict between a complete custom date and a native Date (or End date) can still show both sides for the choice.
		const facts = conflict && parsed.issues.every(issue => issue.code === 'conflicting-date') ? customFactsIgnoringDate(values) : null;
		const resolved = facts ? index.resolve(facts.ref) : null;
		return { kind: 'invalid', conflict, facts, calendar: resolved?.ok ? resolved.entry.calendar : null,
			messages: parsed.issues.map(issue => issue.message) };
	}
	const facts: CustomDateFacts = { ref: parsed.ref, tokens: parsed.tokens, ...parsed.endTokens ? { endTokens: parsed.endTokens } : {} };
	const resolved = index.resolve(parsed.ref);
	if (!resolved.ok) return { kind: 'invalid', conflict: false, facts, calendar: null, messages: [resolved.message] };
	const calendar = resolved.entry.calendar, date = parseCalendarDateTokens(calendar, parsed.tokens);
	if (!date.ok) return { kind: 'invalid', conflict: false, facts, calendar, messages: [`${date.issue.message} (${calendar.name}, revision ${calendar.ref.revision})`] };
	const state = { kind: 'custom' as const, facts, calendar, interval: date.interval, archived: resolved.entry.owner.archived,
		label: date.interval ? formatCalendarDate(calendar, date.interval.parts) : 'No date' };
	if (!parsed.endTokens) return state;
	// A duration: the stated end must read on the same revision and not begin before the start. Never swapped or clamped.
	const end = parseCalendarDateTokens(calendar, parsed.endTokens);
	const endLabel = end.ok && end.interval ? formatCalendarDate(calendar, end.interval.parts) : parsed.endTokens.join(', ');
	const rangeIssue = end.ok ? calendarRangeIssue(date.interval, end.interval) : `End date: ${end.issue.message}`;
	return { ...state, end: end.ok ? end.interval : null, endLabel, ...rangeIssue ? { rangeIssue } : {} };
}

/** Why a stated start and end can't form a duration, or null when they can (`end` null = no End date). */
export function calendarRangeIssue(start: { startTicks: number } | null, end: { startTicks: number } | null): string | null {
	if (!end) return null;
	if (!start) return 'A duration needs a Date as well as an End date.';
	return end.startTicks < start.startTicks ? 'The End date begins before the Date.' : null;
}

function customFactsIgnoringDate(values: Readonly<Record<string, unknown>>): CustomDateFacts | null {
	const parsed = parseCalendarEventFacts({ ...values, Date: undefined, date: undefined, 'End date': undefined });
	return parsed.kind === 'custom' ? { ref: parsed.ref, tokens: parsed.tokens, ...parsed.endTokens ? { endTokens: parsed.endTokens } : {} } : null;
}

// ── Time against the originating calendar ───────────────────────────────────

/** Stores a typed phase name as its stable token (`phase:<id>`), so renaming a phase never orphans the value. */
export function normalizeCalendarTime(calendar: CompiledCalendar, text: string): string {
	const time = parseCalendarTime(calendar, text);
	return time.kind === 'phase' ? `phase:${calendar.phases[time.phase]!.id}` : text.trim();
}

export function describeCalendarTime(calendar: CompiledCalendar, text: string): string {
	const time = parseCalendarTime(calendar, text);
	switch (time.kind) {
		case 'none': return '';
		case 'clock': return `Exact time ${time.text}.`;
		case 'phase': return `${calendar.phases[time.phase]!.name}: orders events within the ${calendar.levels.at(-1)!.name}, without a duration.`;
		case 'text': return `Not a time ${calendar.name} recognizes; kept as written and not ordered by.`;
	}
}

// ── Explicit per-Event calendar changes ─────────────────────────────────────

/** An Event's current date as an exact span on its scale (ticks), or null when undated or unreadable. */
export function eventDateSpan(state: EventCalendarState, nativeDate: unknown): { scale: CalendarScale; start: number; end: number; label: string } | null {
	if (state.kind === 'custom') return state.interval ? { scale: customCalendarScale(state.calendar), start: state.interval.startTicks, end: state.interval.endTicks, label: state.label } : null;
	if (state.kind !== 'standard') return null;
	const date = parseTimelineDate(nativeDate);
	return date ? { scale: STANDARD_GREGORIAN_SCALE, start: date.start * 1440, end: date.end * 1440, label: formatTimelineDate(date) } : null;
}

/** A duration's stated End date as its own exact span (ticks), like `eventDateSpan`; null for a moment or an unreadable end. */
export function eventEndDateSpan(state: EventCalendarState, nativeEnd: unknown): { scale: CalendarScale; start: number; end: number; label: string } | null {
	if (state.kind === 'custom') return state.end ? { scale: customCalendarScale(state.calendar), start: state.end.startTicks, end: state.end.endTicks, label: state.endLabel ?? '' } : null;
	if (state.kind !== 'standard') return null;
	const date = parseTimelineDate(nativeEnd);
	return date ? { scale: STANDARD_GREGORIAN_SCALE, start: date.start * 1440, end: date.end * 1440, label: formatTimelineDate(date) } : null;
}

/**
 * Converts a span onto a target and, when the result is exactly one whole unit there, returns that date to prefill
 * (custom tokens, or Standard `YYYY`/`YYYY-MM`/`YYYY-MM-DD`). Otherwise only the truthful description: the user
 * enters the target date, nothing is rounded.
 */
export function convertEventDate(transform: CalendarTransform, target: CalendarScale, start: number, end: number):
	{ ok: true; description: string; exact: boolean; prefill: string[] | null } | { ok: false; message: string } {
	const converted = convertCalendarSpan(transform, target, start, end);
	if (!converted.ok) return { ok: false, message: converted.message };
	return { ok: true, description: converted.description.label, exact: converted.description.exact,
		prefill: exactTargetDate(target, converted.startTicks, converted.endTicks) };
}

const integer = (value: Rational): number | null => value.d === 1n && value.n >= BigInt(Number.MIN_SAFE_INTEGER) && value.n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value.n) : null;

function exactTargetDate(target: CalendarScale, startTicks: Rational, endTicks: Rational): string[] | null {
	const start = integer(startTicks), end = integer(endTicks);
	if (start === null || end === null || end <= start) return null;
	if (target.calendar) {
		const calendar = target.calendar;
		if (start < calendar.minTicks || end > calendar.maxTicks) return null;
		for (let level = 0; level < calendar.levels.length; level++) {
			const unit = calendarUnitAt(calendar, start, level);
			if (unit && unit.startTicks === start && unit.endTicks === end)
				return unit.parts.map(part => `${calendar.levels[part.level]!.id}=${calendar.levels[part.level]!.kind === 'named' ? calendar.levels[part.level]!.periods[part.value]!.id : part.value}`);
		}
		return null;
	}
	if (start % 1440 !== 0 || end % 1440 !== 0) return null;
	const first = start / 1440, last = end / 1440, civil = timelineCivilDate(first);
	const pad = (n: number) => String(n).padStart(2, '0');
	if (civil.month === 1 && civil.day === 1 && last === timelineDayNumber(civil.year + 1, 1, 1)) return [String(civil.year)];
	if (civil.day === 1 && last === (civil.month === 12 ? timelineDayNumber(civil.year + 1, 1, 1) : timelineDayNumber(civil.year, civil.month + 1, 1))) return [`${civil.year}-${pad(civil.month)}`];
	if (last === first + 1) return [`${civil.year}-${pad(civil.month)}-${pad(civil.day)}`];
	return null;
}

/** Identity of a resolved definition for stale-write checks (names may change; arithmetic may not). */
export const calendarIdentity = (calendar: CompiledCalendar): string => `${calendarRefKey(calendar.ref)}:${calendar.signature}`;
