import { formatTimelineDate, parseTimelineDate, timelineCivilDate } from '../timeline-view-model';
import { calendarDateTokens, calendarDivisionChoices, calendarInterval, calendarPartsAt, formatCalendarDate, parseCalendarDateTokens, type CalendarPart } from './calendar-arithmetic';
import type { CalendarScale } from './calendar-conversion';
import type { CompiledCalendar } from './calendar-model';

/** A date as its divisions' values, largest first: `[1200]`, `[1200, 1]` or `[1200, 1, 5]`. Empty states nothing. */
export type DateParts = readonly number[];

/** One calendar as a date picker walks it, Standard and custom alike. Spans are half-open, in the calendar's ticks. */
export interface CalendarUnits {
	/** Each division's name, largest first. */
	readonly names: readonly string[];
	/** Whether the smallest division is laid out in weeks (Standard only: custom calendars define none). */
	readonly weeks: boolean;
	/** The top division's bounds and whether it has no 0. */
	readonly top: { min: number; max: number; skipZero: boolean };
	/** The divisions inside a date, in order; empty once it is complete. Never asked for the open top division. */
	children(parts: DateParts): { value: number; label: string }[];
	span(parts: DateParts): readonly [number, number] | null;
	at(ticks: number): DateParts | null;
	label(parts: DateParts): string;
	/** The stored tokens a date is written as, and back. */
	tokens(parts: DateParts): string[];
	parse(tokens: readonly string[]): DateParts;
	/** A date as a writer types it: the calendar's own format, numbers or names in either order. Null when it isn't one. */
	read(text: string): DateParts | null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY = 1440;
const pad = (value: number) => String(value).padStart(2, '0');
const standardText = ([year, month, day]: DateParts) => [year, ...month === undefined ? [] : [pad(month)], ...day === undefined ? [] : [pad(day)]].join('-');

const STANDARD: CalendarUnits = {
	names: ['Year', 'Month', 'Day'], weeks: true, top: { min: -999999, max: 999999, skipZero: false },
	children([year, month, day]) {
		if (year === undefined || day !== undefined) return [];
		if (month === undefined) return MONTHS.map((label, index) => ({ value: index + 1, label }));
		const date = parseTimelineDate(standardText([year, month]))!;
		return Array.from({ length: date.end - date.start }, (_, index) => ({ value: index + 1, label: String(index + 1) }));
	},
	span(parts) {
		const date = parts.length ? parseTimelineDate(standardText(parts)) : null;
		return date && [date.start * DAY, date.end * DAY];
	},
	at(ticks) { const { year, month, day } = timelineCivilDate(Math.floor(ticks / DAY)); return [year, month, day]; },
	label(parts) { const date = parts.length ? parseTimelineDate(standardText(parts)) : null; return date ? formatTimelineDate(date) : ''; },
	tokens: parts => parts.length ? [standardText(parts)] : [],
	parse(tokens) {
		const date = tokens.length === 1 ? parseTimelineDate(tokens[0]) : null;
		return date ? [date.year, ...date.month === null ? [] : [date.month], ...date.day === null ? [] : [date.day]] : [];
	},
	read(text) {
		const typed = text.trim(), exact = /^(-?\d{1,6})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/u.exec(typed);
		// `5 Jan 1200`, `Jan 5, 1200`, `January 1200`. A date of numbers alone is read only year first: `3/4/1200` is ambiguous.
		const named = exact ? null : /^(?:(\d{1,2})(?:st|nd|rd|th)?\s+)?(\p{L}{3,})\.?(?:\s+(\d{1,2})(?:st|nd|rd|th)?(?=[\s,]))?[\s,]+(-?\d{1,6})$/iu.exec(typed);
		const month = named ? MONTHS.findIndex(name => name.toLocaleLowerCase().startsWith(named[2]!.toLocaleLowerCase())) + 1 : 0;
		if (!exact && !month || named?.[1] && named[3]) return null;
		const day = named?.[1] ?? named?.[3];
		const parts = (exact ? exact.slice(1).filter(part => part !== undefined) : [named![4]!, String(month), ...day ? [day] : []]).map(Number);
		return parseTimelineDate(standardText(parts)) ? parts : null;
	},
};

function custom(calendar: CompiledCalendar): CalendarUnits {
	const partsOf = (parts: DateParts): CalendarPart[] => parts.map((value, level) => ({ level, value }));
	const interval = (parts: DateParts) => { const read = parts.length ? calendarInterval(calendar, partsOf(parts)) : null; return read?.ok ? read.interval : null; };
	const children = (parts: DateParts): { value: number; label: string }[] => {
		const choices = calendarDivisionChoices(calendar, partsOf(parts));
		return !choices || choices.kind === 'open' ? [] : choices.kind === 'periods' ? choices.periods.map(period => ({ value: period.value, label: period.name }))
			: Array.from({ length: choices.last - choices.first + 1 }, (_, index) => ({ value: choices.first + index, label: String(choices.first + index) }));
	};
	/** One division as typed: its number (with or without its name), or a period's name or an unmistakable start of it. */
	const readPart = (parents: DateParts, piece: string): number | null => {
		const level = calendar.levels[parents.length], text = piece.trim().toLocaleLowerCase();
		if (!level || !text) return null;
		const bare = text.startsWith(level.name.toLocaleLowerCase()) ? text.slice(level.name.length).trim() : text;
		const number = /^-?\d{1,10}$/u.test(bare) ? Number(bare) : null;
		if (!parents.length) return number;
		const options = children(parents);
		if (level.kind === 'numbered') return number !== null && options.some(option => option.value === number) ? number : null;
		const exact = options.find(option => option.label.toLocaleLowerCase() === text), starts = options.filter(option => option.label.toLocaleLowerCase().startsWith(text));
		return exact?.value ?? (text.length > 1 && starts.length === 1 ? starts[0]!.value : number !== null ? options[number - 1]?.value ?? null : null);
	};
	return {
		names: calendar.levels.map(level => level.name), weeks: false, top: { min: calendar.topMin, max: calendar.topMax, skipZero: calendar.skipZero },
		children,
		span(parts) { const read = interval(parts); return read && [read.startTicks, read.endTicks]; },
		at: ticks => calendarPartsAt(calendar, Math.floor(ticks))?.parts.map(part => part.value) ?? null,
		label: parts => parts.length ? formatCalendarDate(calendar, partsOf(parts)) : '',
		tokens: parts => calendarDateTokens(calendar, partsOf(parts)),
		parse(tokens) { const read = tokens.length ? parseCalendarDateTokens(calendar, tokens) : null; return read?.ok && read.interval ? read.interval.parts.map(part => part.value) : []; },
		read(text) {
			const splits = [calendar.separator.trim() || calendar.separator, /\s*[,/·]\s*/u, /\s+/u, /\s*-\s*(?=\S)/u].map(by => text.trim().split(by).map(piece => piece.trim()).filter(Boolean));
			for (const pieces of splits) for (const ordered of [pieces, [...pieces].reverse()]) {
				if (!ordered.length || ordered.length > calendar.levels.length) continue;
				const parts: number[] = [];
				for (const piece of ordered) { const value = readPart(parts, piece); if (value === null) break; parts.push(value); }
				if (parts.length === ordered.length && interval(parts)) return parts;
			}
			return null;
		},
	};
}

export const calendarUnits = (scale: CalendarScale): CalendarUnits => scale.calendar ? custom(scale.calendar) : STANDARD;
