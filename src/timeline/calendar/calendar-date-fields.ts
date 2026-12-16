import { bindSearchDropdown } from '../../shared/search-dropdown';
import { parseTimelineDate, parseTimelineTime, timelineDayNumber } from '../timeline-view-model';
import type { CalendarScale } from './calendar-conversion';
import type { CompiledCalendar } from './calendar-model';
import { calendarDateTokens, calendarDivisionChoices, formatCalendarClock, parseCalendarDateTokens, parseCalendarTime, type CalendarPart } from './calendar-arithmetic';
import { describeCalendarTime, normalizeCalendarTime } from './calendar-event-facts';

/**
 * Date and Time inputs shared by Add timeline event, Event Details and the calendar dialogs. Each division gets
 * the control that fits it: a whole-number field for the unbounded top division, a list of exactly the values
 * that exist in the chosen parent for bounded ones (a long range falls back to a bounded number field), and the
 * named periods that occur there. The next division appears once the one above is set, so a date is always a
 * valid prefix; leaving one empty states the whole period.
 */

/** Ranges longer than this use a bounded number field instead of a list. */
const LIST_LIMIT = 400;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

interface Choice { value: number; label: string; }
type Slot = { kind: 'open'; min: number; max: number; noZero?: boolean } | { kind: 'list'; choices: readonly Choice[] };

/** `compact`: one row of small fields without captions above them; each field names its division inside it instead. */
export interface CalendarDateFieldOptions { compact?: boolean }

/**
 * One captioned field of the date row. Returns its element; `set` receives a valid value or null (empty).
 */
function dateField(row: HTMLElement, caption: string, focusKey: string, slot: Slot, current: number | null, set: (value: number | null) => void, compact = false): HTMLElement {
	const field = row.createDiv('saga-calendar-date-field');
	if (compact) field.setAttribute('title', caption);
	else field.createDiv({ cls: 'saga-calendar-date-caption', text: caption });
	if (slot.kind === 'list') {
		const select = field.createEl('select', { cls: 'dropdown', attr: { 'aria-label': caption, 'data-calendar-focus': focusKey } });
		select.createEl('option', { value: '', text: compact ? caption : '—' });
		for (const choice of slot.choices) select.createEl('option', { value: String(choice.value), text: choice.label });
		select.value = current === null ? '' : String(current);
		select.addEventListener('change', () => set(select.value === '' ? null : Number(select.value)));
		return field;
	}
	const input = field.createEl('input', { type: 'number', attr: { 'aria-label': caption, placeholder: caption, step: '1', min: String(slot.min), max: String(slot.max), inputmode: 'numeric', 'data-calendar-focus': focusKey } });
	input.value = current === null ? '' : String(current);
	const read = () => {
		const text = input.value.trim(), value = /^-?\d{1,10}$/u.test(text) ? Number(text) : null;
		const valid = value !== null && value >= slot.min && value <= slot.max && !(slot.noZero && value === 0);
		input.toggleClass('is-invalid', !!text && !valid);
		input.title = slot.noZero && value === 0 ? `There is no ${caption} 0: ${caption} -1 comes right before ${caption} 1.` : '';
		set(valid ? value : null);
	};
	input.addEventListener('input', read);
	return field;
}

const numberSlot = (first: number, last: number): Slot => last - first + 1 <= LIST_LIMIT
	? { kind: 'list', choices: Array.from({ length: last - first + 1 }, (_, i) => ({ value: first + i, label: String(first + i) })) }
	: { kind: 'open', min: first, max: last };

/**
 * Renders the date row for a calendar (or Standard Gregorian) and reports the stored form on every change: custom
 * tokens, or the Gregorian text `YYYY`, `YYYY-MM` or `YYYY-MM-DD` as a one-item list. An empty list is undated.
 */
export function renderCalendarDateFields(container: HTMLElement, scale: CalendarScale, initial: readonly string[], onChange: (date: string[]) => void,
	options: CalendarDateFieldOptions = {}): void {
	const compact = options.compact === true;
	const row = container.createDiv(compact ? 'saga-calendar-date-fields is-compact' : 'saga-calendar-date-fields');
	if (!scale.calendar) { gregorianFields(row, initial[0] ?? '', text => onChange(text ? [text] : []), compact); return; }
	const calendar = scale.calendar;
	// The longest valid prefix of the stored tokens.
	const parts: CalendarPart[] = [];
	for (let length = 1; length <= Math.min(initial.length, calendar.levels.length); length++) {
		const parsed = parseCalendarDateTokens(calendar, initial.slice(0, length));
		if (!parsed.ok || !parsed.interval) break;
		parts.splice(0, parts.length, ...parsed.interval.parts);
	}
	const slots: HTMLElement[] = [];
	const report = () => onChange(calendarDateTokens(calendar, parts));
	const slotFor = (level: number): Slot => {
		const choices = calendarDivisionChoices(calendar, parts.slice(0, level))!;
		if (choices.kind === 'open') return { kind: 'open', min: choices.min, max: choices.max, noZero: calendar.skipZero };
		if (choices.kind === 'periods') return { kind: 'list', choices: choices.periods.map(period => ({ value: period.value, label: period.name })) };
		return numberSlot(choices.first, choices.last);
	};
	const renderFrom = (level: number) => {
		for (const slot of slots.splice(level)) slot.remove();
		for (let current = level; current < calendar.levels.length && current <= parts.length; current++) {
			slots.push(dateField(row, calendar.levels[current]!.name, `date-level-${current}`, slotFor(current), parts[current]?.value ?? null, value => {
				// Keep the smaller divisions that still exist under the new choice; drop the rest.
				const kept = parts.slice(current + 1);
				parts.length = current;
				if (value !== null) {
					parts.push({ level: current, value });
					for (const part of kept) {
						const next = calendarDivisionChoices(calendar, parts);
						const fits = next && (next.kind === 'numbers' ? part.value >= next.first && part.value <= next.last
							: next.kind === 'periods' ? next.periods.some(period => period.value === part.value) : true);
						if (!fits) break;
						parts.push(part);
					}
				}
				renderFrom(current + 1);
				report();
			}, compact));
		}
	};
	renderFrom(0);
}

/** Standard dates: a whole-number year, then a month list, then the days that exist in that month. */
function gregorianFields(row: HTMLElement, initial: string, onChange: (text: string) => void, compact = false): void {
	const parsed = /^-?\d{1,6}(?:-\d{1,2}(?:-\d{1,2})?)?$/u.test(initial.trim()) ? parseTimelineDate(initial.trim()) : null;
	let year: number | null = parsed?.year ?? null, month: number | null = parsed?.month ?? null, day: number | null = parsed?.day ?? null;
	const pad = (n: number) => String(n).padStart(2, '0');
	const report = () => onChange(year === null ? '' : month === null ? String(year) : day === null ? `${year}-${pad(month)}` : `${year}-${pad(month)}-${pad(day)}`);
	const slots: HTMLElement[] = [];
	const daysIn = (y: number, m: number) => (m === 12 ? timelineDayNumber(y + 1, 1, 1) : timelineDayNumber(y, m + 1, 1)) - timelineDayNumber(y, m, 1);
	const renderFrom = (level: number) => {
		for (const slot of slots.splice(level)) slot.remove();
		if (level <= 0) slots.push(dateField(row, 'Year', 'date-level-0', { kind: 'open', min: -999999, max: 999999 }, year, value => {
			year = value; if (year === null) { month = null; day = null; } else if (month !== null && day !== null && day > daysIn(year, month)) day = null;
			renderFrom(1); report();
		}, compact));
		if (level <= 1 && year !== null) slots.push(dateField(row, 'Month', 'date-level-1', { kind: 'list', choices: MONTHS.map((name, i) => ({ value: i + 1, label: name })) }, month, value => {
			month = value; if (month === null || (day !== null && year !== null && day > daysIn(year, month))) day = null;
			renderFrom(2); report();
		}, compact));
		if (level <= 2 && year !== null && month !== null) slots.push(dateField(row, 'Day', 'date-level-2', numberSlot(1, daysIn(year, month)), day, value => {
			day = value; report();
		}, compact));
	};
	renderFrom(0);
}

// ── Time ────────────────────────────────────────────────────────────────────

/** Times of day Standard dates recognize (`parseTimelineTime`), in day order. */
export const STANDARD_TIME_CHOICES: readonly string[] = ['Small hours', 'Dawn', 'Early morning', 'Morning', 'Late morning', 'Noon', 'Afternoon',
	'Late afternoon', 'Dusk', 'Evening', 'Night', 'Midnight'];

/** Time options for a calendar (null = Standard): named times first, then whole hours of the clock. */
export function timeChoices(calendar: CompiledCalendar | null): { title: string; path: string }[] {
	if (!calendar) return [...STANDARD_TIME_CHOICES.map(name => ({ title: name, path: name })),
		...Array.from({ length: 24 }, (_, hour) => { const text = `${String(hour).padStart(2, '0')}:00`; return { title: text, path: text }; })];
	const phases = calendar.phases.map(phase => ({ title: phase.name, path: `phase:${phase.id}` }));
	const top = calendar.clock[0];
	const hours = top && top.count <= LIST_LIMIT ? Array.from({ length: top.count }, (_, n) => { const text = formatCalendarClock(calendar, n * top.ticks); return { title: text, path: text }; }) : [];
	return [...phases, ...hours];
}

/** Whether a calendar defines any time (phases or a clock); without one, custom dates have no Time field. */
export const calendarHasTime = (calendar: CompiledCalendar): boolean => calendar.phases.length > 0 || calendar.clock.length > 0;

/** How a Time value is read, for the note under the field. */
export function describeTimeChoice(calendar: CompiledCalendar | null, value: string): string {
	if (calendar) return describeCalendarTime(calendar, value);
	if (!value.trim()) return '';
	return parseTimelineTime(value).dayPart === null ? 'Not a time of day; kept as written and not ordered by.' : 'Orders the event within its date.';
}

/**
 * Time as a searchable list of the defined times. Standard dates list the times of day and hours, and **Use what you
 * typed** keeps any other text (as before). A custom calendar lists its phases and clock hours and accepts only a
 * time it recognizes (a phase, or an exact clock time such as 7:05 typed in full); other text is refused with a hint,
 * never stored. Clearing the field clears Time. Reports the stored value (phases by their stable token).
 */
export function renderTimeField(container: HTMLElement, calendar: CompiledCalendar | null, value: string, onChange: (value: string) => void, key: string): HTMLInputElement {
	const host = container.createDiv('saga-calendar-time-field');
	const options = timeChoices(calendar);
	const labelOf = (stored: string) => options.find(option => option.path === stored)?.title ?? stored;
	const input = host.createEl('input', { cls: 'saga-timeline-event-search', type: 'search', attr: { placeholder: calendar ? 'Choose a time' : 'Choose or type a time', 'aria-label': 'Time', autocomplete: 'off', 'data-calendar-focus': `${key}-time` } });
	input.value = labelOf(value);
	const note = container.createDiv('saga-calendar-date-label');
	let current = value;
	const commit = (stored: string) => {
		// A custom calendar stores only times it recognizes; anything else keeps the previous value.
		if (calendar && stored && parseCalendarTime(calendar, stored).kind === 'text') {
			input.value = labelOf(current);
			note.setText(`Choose ${[calendar.phases.length ? 'a phase' : '', calendar.clock.length ? `an exact time such as ${formatCalendarClock(calendar, calendar.clock[0]!.ticks * Math.min(7, calendar.clock[0]!.count - 1))}` : ''].filter(Boolean).join(' or ')} of ${calendar.name}.`);
			note.addClass('mod-warning');
			return;
		}
		note.removeClass('mod-warning');
		current = stored;
		input.value = labelOf(stored);
		note.setText(describeTimeChoice(calendar, stored));
		onChange(stored);
	};
	const typed = () => {
		const text = input.value.trim(), match = options.find(option => option.title.toLocaleLowerCase() === text.toLocaleLowerCase());
		return match ? match.path : calendar ? normalizeCalendarTime(calendar, text) : text;
	};
	input.addEventListener('change', () => commit(typed()));
	input.addEventListener('keydown', event => { if (event.key === 'Escape' && input.getAttribute('aria-expanded') === 'true') event.stopPropagation(); });
	const footer = !calendar ? { label: 'Use what you typed', action: () => commit(typed()) }
		: calendar.clock.length ? { label: 'Use the exact time typed', action: () => commit(typed()) } : undefined;
	bindSearchDropdown(host, input, `${key}-time`, () => options, option => commit(option.path), footer, false, false);
	note.setText(describeTimeChoice(calendar, value));
	return input;
}
