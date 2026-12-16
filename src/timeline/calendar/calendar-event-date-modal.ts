import { Modal, Notice, type App } from 'obsidian';
import { calendarRefKey, type CalendarRef, type CompiledCalendar } from './calendar-model';
import { formatCalendarDate, parseCalendarDateTokens } from './calendar-arithmetic';
import { customCalendarScale, STANDARD_GREGORIAN_REF, STANDARD_GREGORIAN_SCALE, type CalendarScale, type CalendarTransformResult } from './calendar-conversion';
import { calendarRangeIssue, convertEventDate, describeCalendarTime } from './calendar-event-facts';
import { renderCalendarDateFields } from './calendar-date-fields';
import { dialogBody, fieldRow, keepPlace, modalButtons, sectionCard } from './calendar-dialog-ui';
import { formatTimelineDate, parseTimelineDate, timelineRangeLabel } from '../timeline-view-model';

/** `endDate` / `endTokens`: a duration's End date in the target ('' / [] for a moment). */
export type EventCalendarTarget = { kind: 'standard'; date: string; endDate: string } | { kind: 'custom'; calendar: CompiledCalendar; tokens: string[]; endTokens: string[] };

export interface EventCalendarChangeOptions {
	eventTitle: string;
	/** What the note says now: its calendar (null = Standard dates or unreadable) and exact span when dated. */
	current: { ref: CalendarRef | null; calendarName: string; label: string; span: { start: number; end: number } | null;
		/** A duration's stated End date (its own label and exact span), converted like the date; absent for a moment. */
		end?: { label: string; span: { start: number; end: number } | null } };
	/** Custom calendars this project's Events can use (Standard dates are always offered). */
	targets: readonly CompiledCalendar[];
	time: string;
	transform(from: CalendarRef, to: CalendarRef): CalendarTransformResult;
	/** One guarded note edit; throws when the note or calendar changed since the dialog opened. */
	save(target: EventCalendarTarget): Promise<void>;
}

const STANDARD_DATE = /^-?\d{1,6}(?:-\d{1,2}(?:-\d{1,2})?)?$/u;

/**
 * Explicit change of one Event's calendar or revision (also the repair for malformed or conflicting dates). When a
 * conversion connects the two calendars it shows the exact converted date and prefills it only when it is exactly
 * one whole unit there; otherwise the author enters the date. Time is kept as written and reinterpreted in the new
 * calendar. Saving is one guarded note edit that leaves a single date authority; nothing else is rewritten.
 */
export class CalendarEventDateModal extends Modal {
	private targetKey: string;
	private standardDate = '';
	private tokens: string[] = [];
	private standardEnd = '';
	private endTokens: string[] = [];
	private busy = false;
	private targetEl!: HTMLElement;
	private reviewEl!: HTMLElement;
	private saveButton: HTMLButtonElement | null = null;

	constructor(app: App, private options: EventCalendarChangeOptions) {
		super(app);
		const other = options.targets.find(calendar => !options.current.ref || calendarRefKey(calendar.ref) !== calendarRefKey(options.current.ref));
		this.targetKey = other ? calendarRefKey(other.ref) : 'standard';
	}

	onOpen(): void {
		this.modalEl.addClass('saga-calendar-modal');
		this.titleEl.setText(`Change calendar: ${this.options.eventTitle}`);
		const body = dialogBody(this.contentEl);
		const now = sectionCard(body, 'Now', '', 'calendar');
		now.createEl('p', { cls: 'saga-calendar-note', text: `${this.currentLabel()} (${this.options.current.calendarName})` });
		this.targetEl = body.createDiv('saga-calendar-plain');
		this.reviewEl = sectionCard(body, 'Review', 'Only this event note changes; it keeps one date.', 'shield-check', 'saga-calendar-preview');
		const buttons = modalButtons(this.contentEl);
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
		this.saveButton = buttons.createEl('button', { cls: 'mod-cta', text: 'Save change' });
		this.saveButton.addEventListener('click', () => { void this.submit(); });
		this.prefill();
		this.renderTarget();
	}

	onClose(): void { this.contentEl.empty(); }

	private target(): CompiledCalendar | null { return this.options.targets.find(calendar => calendarRefKey(calendar.ref) === this.targetKey) ?? null; }
	private targetScale(): CalendarScale { const calendar = this.target(); return calendar ? customCalendarScale(calendar) : STANDARD_GREGORIAN_SCALE; }

	/** The note's current date, or its range for a duration. */
	private currentLabel(): string {
		const { current } = this.options;
		return current.end ? timelineRangeLabel(current.label, current.end.label) : current.label;
	}

	/**
	 * The converted date (or, with `end`, End date) for the chosen target, as guidance and (when exactly one target
	 * unit) as the starting value. Each end is converted on its own; nothing is rounded.
	 */
	private conversion(end = false): { text: string; prefill: string[] | null } {
		const { current } = this.options;
		const span = end ? current.end?.span ?? null : current.span, noun = end ? 'End date' : 'date';
		if (!span) return { text: end ? 'Enter the End date in the new calendar, or leave it empty for a moment.' : 'The event has no date now; enter one if you like.', prefill: null };
		const to = this.target()?.ref ?? STANDARD_GREGORIAN_REF, from = current.ref ?? STANDARD_GREGORIAN_REF;
		const transform = this.options.transform(from, to);
		if (!transform.ok) return { text: `${transform.message} Enter the ${noun} yourself.`, prefill: null };
		const converted = convertEventDate(transform.transform, this.targetScale(), span.start, span.end);
		if (!converted.ok) return { text: converted.message, prefill: null };
		return { text: converted.prefill ? `${end ? 'End date converts' : 'Converts'} exactly to ${converted.description}.` : `${end ? 'End date converts' : 'Converts'} to ${converted.description}; enter the ${noun} to store.`, prefill: converted.prefill };
	}

	private prefill(): void {
		const prefill = this.conversion().prefill, endPrefill = this.options.current.end ? this.conversion(true).prefill : null;
		if (this.target()) { this.tokens = prefill ?? []; this.standardDate = ''; this.endTokens = endPrefill ?? []; this.standardEnd = ''; }
		else { this.standardDate = prefill?.[0] ?? ''; this.tokens = []; this.standardEnd = endPrefill?.[0] ?? ''; this.endTokens = []; }
	}

	private renderTarget(): void {
		const el = this.targetEl;
		el.empty();
		const card = sectionCard(el, 'Change to', '', 'arrow-right-left');
		fieldRow(card, 'Calendar').addDropdown(dropdown => {
			for (const calendar of this.options.targets) {
				const isCurrent = this.options.current.ref && calendarRefKey(calendar.ref) === calendarRefKey(this.options.current.ref);
				dropdown.addOption(calendarRefKey(calendar.ref), `${calendar.name}${isCurrent ? ' (current)' : ''} · revision ${calendar.ref.revision}`);
			}
			dropdown.addOption('standard', 'Standard dates');
			dropdown.setValue(this.targetKey).onChange(value => {
				this.targetKey = value;
				keepPlace([this.modalEl, this.contentEl], () => { this.prefill(); this.renderTarget(); }, 'event-calendar-target');
			});
			dropdown.selectEl.setAttribute('data-calendar-focus', 'event-calendar-target');
		});
		card.createEl('p', { cls: 'saga-calendar-note', text: this.conversion().text });
		const date = fieldRow(card, 'Date', this.target() ? 'Leave smaller divisions empty for a whole period.' : 'YYYY, YYYY-MM or YYYY-MM-DD.');
		renderCalendarDateFields(date.controlEl, this.targetScale(), this.target() ? this.tokens : this.standardDate ? [this.standardDate] : [], value => {
			if (this.target()) this.tokens = value; else this.standardDate = value[0] ?? '';
			this.renderReview();
		});
		// A duration converts both ends; a moment's dialog is unchanged.
		if (this.options.current.end) {
			card.createEl('p', { cls: 'saga-calendar-note', text: this.conversion(true).text });
			const end = fieldRow(card, 'End date', 'Empty for a moment.');
			renderCalendarDateFields(end.controlEl, this.targetScale(), this.target() ? this.endTokens : this.standardEnd ? [this.standardEnd] : [], value => {
				if (this.target()) this.endTokens = value; else this.standardEnd = value[0] ?? '';
				this.renderReview();
			});
		}
		const calendar = this.target();
		// A duration has no Time, so its dialog says nothing about one.
		const time = this.options.current.end ? '' : this.options.time.trim();
		if (time) card.createEl('p', { cls: 'saga-calendar-note', text: `Time stays “${time}”. ${calendar ? describeCalendarTime(calendar, time) : 'In Standard dates it is read as a time of day when it names one.'}` });
		this.renderReview();
	}

	/** The chosen target and its label, or a problem that blocks saving. */
	private chosen(): { target: EventCalendarTarget; label: string } | { problem: string } {
		const calendar = this.target();
		if (calendar) {
			const parsed = parseCalendarDateTokens(calendar, this.tokens);
			if (!parsed.ok) return { problem: parsed.issue.message };
			const end = parseCalendarDateTokens(calendar, this.endTokens);
			if (!end.ok) return { problem: `End date: ${end.issue.message}` };
			const range = calendarRangeIssue(parsed.interval, end.interval);
			if (range) return { problem: range };
			const label = parsed.interval ? formatCalendarDate(calendar, parsed.interval.parts) : 'No date';
			return { target: { kind: 'custom', calendar, tokens: [...this.tokens], endTokens: [...this.endTokens] },
				label: end.interval ? timelineRangeLabel(label, formatCalendarDate(calendar, end.interval.parts)) : label };
		}
		const text = this.standardDate.trim(), endText = this.standardEnd.trim();
		const invalid = 'Date must be a year, year-month or full date (YYYY, YYYY-MM or YYYY-MM-DD).';
		const date = text && STANDARD_DATE.test(text) ? parseTimelineDate(text) : null, end = endText && STANDARD_DATE.test(endText) ? parseTimelineDate(endText) : null;
		if (text && !date) return { problem: invalid };
		if (endText && !end) return { problem: `End ${invalid.charAt(0).toLowerCase()}${invalid.slice(1)}` };
		const range = calendarRangeIssue(date ? { startTicks: date.start } : null, end ? { startTicks: end.start } : null);
		if (range) return { problem: range };
		const label = date ? formatTimelineDate(date) : 'No date';
		return { target: { kind: 'standard', date: text, endDate: endText }, label: end ? timelineRangeLabel(label, formatTimelineDate(end)) : label };
	}

	private renderReview(): void {
		const card = this.reviewEl;
		card.querySelector('.saga-calendar-preview-content')?.remove();
		const el = card.createDiv('saga-calendar-preview-content');
		const chosen = this.chosen();
		if (this.saveButton) this.saveButton.disabled = 'problem' in chosen || this.busy;
		if ('problem' in chosen) { el.createEl('ul', { cls: 'saga-calendar-problems' }).createEl('li', { text: chosen.problem }); return; }
		const calendarName = chosen.target.kind === 'custom' ? `${chosen.target.calendar.name}, revision ${chosen.target.calendar.ref.revision}` : 'Standard dates';
		el.createEl('p', { text: `Old: ${this.currentLabel()} (${this.options.current.calendarName})` });
		el.createEl('p', { text: `New: ${chosen.label} (${calendarName})` });
	}

	private async submit(): Promise<void> {
		const chosen = this.chosen();
		if (this.busy || 'problem' in chosen) return;
		this.busy = true;
		try { await this.options.save(chosen.target); this.close(); }
		catch (error) { new Notice(error instanceof Error ? error.message : 'Could not change the calendar.'); }
		finally { this.busy = false; this.renderReview(); }
	}
}
