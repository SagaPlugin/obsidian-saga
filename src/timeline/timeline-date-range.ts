import { STANDARD_GREGORIAN_SCALE, type CalendarScale } from './calendar/calendar-conversion';
import type { CalendarRef } from './calendar/calendar-model';
import { formatTimelineDate, parseTimelineDate } from './timeline-view-model';
import type { NarrativeLensCondition } from '../binder/narrative-lens';

/** The filter dialog's date condition: bounds as date tokens on the calendar they were written in (null: Standard). */
export type TimelineDateCondition = Extract<NarrativeLensCondition, { kind: 'worldDate' }>;

/** One stated date, read on its own calendar and, when a conversion reaches it, on the Timeline's display calendar. */
export interface TimelineDateReading {
	/** The date as its own calendar names it; empty when unreadable. */
	label: string;
	/** Its whole stated period in its own calendar's ticks, for comparing two dates of one calendar. */
	own: readonly [number, number] | null;
	/** The same period in the display calendar's units, or null with the reason. */
	span: readonly [number, number] | null;
	message: string | null;
}

/** How a Timeline reads dates of any calendar on its display calendar (`timelineCalendarView` with custom calendars). */
export interface TimelineDateSource {
	/** The display calendar: what a new range is written in. */
	current: CalendarRef | null;
	/** The calendar's fields; null when its definition no longer exists. */
	scale(calendar: CalendarRef | null): CalendarScale | null;
	read(calendar: CalendarRef | null, tokens: readonly string[]): TimelineDateReading;
}

export const UNREADABLE_TIMELINE_DATE = 'This date can’t be read.';
const unread = (message: string): TimelineDateReading => ({ label: '', own: null, span: null, message });

/** A Timeline where custom calendars play no part: Standard dates in days. */
export const STANDARD_TIMELINE_DATES: TimelineDateSource = {
	current: null,
	scale: calendar => calendar ? null : STANDARD_GREGORIAN_SCALE,
	read(calendar, tokens) {
		if (calendar) return unread('This timeline doesn’t use the calendar this range is written in.');
		const date = tokens.length === 1 ? parseTimelineDate(tokens[0]) : null;
		return date ? { label: formatTimelineDate(date), own: [date.start, date.end], span: [date.start, date.end], message: null } : unread(UNREADABLE_TIMELINE_DATE);
	},
};

export interface TimelineDateRange { from: number; to: number }
export interface TimelineDateRangeReading {
	/** `1 Mar 1024 – 1025`, `Mar 1024` when both ends state it, `from 1024` or `until 1025`. */
	label: string;
	/** Half-open on the display calendar, unbounded on an empty side; null when it can't be applied. */
	range: TimelineDateRange | null;
	message: string | null;
	/** To lies wholly before From: a draft can't be applied or saved like this. */
	reversed: boolean;
}

/** From the beginning of the first stated date to the end of the last one. Never swapped, completed or rounded. */
export function timelineDateRange(condition: TimelineDateCondition, dates: TimelineDateSource): TimelineDateRangeReading {
	const from = condition.from.length ? dates.read(condition.calendar, condition.from) : null;
	const to = condition.to.length ? dates.read(condition.calendar, condition.to) : null;
	const label = from && to ? from.label && from.label === to.label ? from.label : `${from.label || '?'} – ${to.label || '?'}` : from ? `from ${from.label || '?'}` : to ? `until ${to.label || '?'}` : '';
	const reversed = !!from?.own && !!to?.own && to.own[1] <= from.own[0];
	const message = reversed ? 'The end lies before the start.' : from?.message ?? to?.message ?? null;
	return { label, message, reversed, range: message || !from && !to ? null : { from: from?.span?.[0] ?? -Infinity, to: to?.span?.[1] ?? Infinity } };
}
