import { Modal, Notice, type App } from 'obsidian';
import { calendarRefKey } from './calendar-model';
import { buildCalendarConversions, convertCalendarSpan, parseCalendarRatio, type CalendarAnchorPoint, type CalendarConversionAssignment, type CalendarScale } from './calendar-conversion';
import { anchorLabel, calendarScaleLabel, createConversionId, fixedConversionUnits } from './calendar-draft';
import { renderCalendarDateFields } from './calendar-date-fields';
import { dialogBody, fieldRow, keepPlace, modalButtons, rowCard, sectionCard } from './calendar-dialog-ui';

interface EndpointDraft { key: string; unit: string; date: string[]; mode: 'start' | 'end' | 'time'; time: string; }

export interface CalendarConversionOptions {
	title: string;
	scales: readonly CalendarScale[];
	/** The Series's other stored assignments, checked together with this one. */
	others: readonly unknown[];
	existing?: CalendarConversionAssignment;
	save: (assignment: CalendarConversionAssignment) => Promise<void>;
}

/**
 * One Series conversion: "1 <source unit> = <ratio> <target units>", plus the moment where both calendars meet.
 * Laid out like the Settings cards and validated live with the same exact conversion code used for display,
 * together with the Series's other assignments, so a conflicting path cannot be saved. No formulas; nothing
 * touches Event notes.
 */
export class CalendarConversionModal extends Modal {
	private id: string;
	private source: EndpointDraft;
	private target: EndpointDraft;
	private ratio: string;
	private busy = false;
	private statusEl!: HTMLElement;
	private saveButton: HTMLButtonElement | null = null;

	constructor(app: App, private options: CalendarConversionOptions) {
		super(app);
		const existing = options.existing, first = options.scales.find(scale => scale.calendar) ?? options.scales[0];
		const endpoint = (side?: CalendarConversionAssignment['source'], fallback?: CalendarScale): EndpointDraft => {
			const scale = side ? options.scales.find(item => calendarRefKey(item.ref) === calendarRefKey(side.calendar)) : fallback;
			return { key: scale?.key ?? '', unit: side?.unit ?? (scale ? fixedConversionUnits(scale).at(-1)?.id ?? '' : ''), date: [...side?.point.date ?? []],
				mode: side?.point.time !== undefined ? 'time' : side?.point.edge ?? 'start', time: side?.point.time ?? '' };
		};
		this.id = existing?.id ?? createConversionId();
		this.source = endpoint(existing?.source, first);
		this.target = endpoint(existing?.target, options.scales.find(scale => scale.key !== first?.key));
		this.ratio = existing?.ratio ?? '1';
	}

	onOpen(): void {
		this.modalEl.addClass('saga-calendar-modal');
		this.titleEl.setText(this.options.title);
		const { contentEl } = this;
		const body = dialogBody(contentEl);
		const sourceEl = body.createDiv('saga-calendar-plain'), ratioEl = body.createDiv('saga-calendar-plain'), targetEl = body.createDiv('saga-calendar-plain');
		this.renderEndpoint(sourceEl, this.source, 'source', 'From calendar', 'log-out');
		rowCard(ratioEl, 'Ratio', 'How many target units one source unit equals, such as 1.5 or 3/2.', 'divide')
			.addText(text => text.setValue(this.ratio).onChange(value => { this.ratio = value.trim(); this.refresh(); }));
		this.renderEndpoint(targetEl, this.target, 'target', 'To calendar', 'log-in');
		this.statusEl = sectionCard(body, 'Check', 'The meeting point in both calendars, and where one unit later falls.', 'eye', 'saga-calendar-preview');
		const buttons = modalButtons(contentEl);
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
		this.saveButton = buttons.createEl('button', { cls: 'mod-cta', text: 'Save' });
		this.saveButton.addEventListener('click', () => { void this.submit(); });
		this.refresh();
	}

	onClose(): void { this.contentEl.empty(); }

	private scale(endpoint: EndpointDraft): CalendarScale | undefined { return this.options.scales.find(scale => scale.key === endpoint.key); }

	private renderEndpoint(el: HTMLElement, endpoint: EndpointDraft, side: 'source' | 'target', heading: string, icon: string): void {
		const rerender = (focus: string) => keepPlace([this.modalEl, this.contentEl], () => { this.renderEndpoint(el, endpoint, side, heading, icon); this.refresh(); }, focus);
		el.empty();
		const scale = this.scale(endpoint);
		const card = sectionCard(el, heading, '', icon);
		fieldRow(card, 'Calendar').addDropdown(dropdown => {
			for (const option of this.options.scales) dropdown.addOption(option.key, calendarScaleLabel(option, this.options.scales));
			dropdown.selectEl.setAttribute('data-calendar-focus', `${side}-calendar`);
			dropdown.setValue(endpoint.key).onChange(value => {
				const next = this.options.scales.find(option => option.key === value);
				Object.assign(endpoint, { key: value, unit: next ? fixedConversionUnits(next).at(-1)?.id ?? '' : '', date: [], mode: 'start', time: '' });
				rerender(`${side}-calendar`);
			});
		});
		if (!scale) return;
		fieldRow(card, 'Unit', 'Only units whose length never varies can carry a ratio.').addDropdown(dropdown => {
			for (const unit of fixedConversionUnits(scale)) dropdown.addOption(unit.id, unit.name);
			dropdown.setValue(endpoint.unit).onChange(value => { endpoint.unit = value; this.refresh(); });
		});
		fieldRow(card, 'Meeting point', 'The same moment in both calendars.').addDropdown(dropdown => {
			dropdown.addOption('start', 'Start of').addOption('end', 'End of').addOption('time', 'Exact time').setValue(endpoint.mode)
				.onChange(value => { endpoint.mode = value === 'end' ? 'end' : value === 'time' ? 'time' : 'start'; rerender(`${side}-mode`); });
			dropdown.selectEl.setAttribute('data-calendar-focus', `${side}-mode`);
		});
		const date = fieldRow(card, 'Date', scale.calendar ? 'Leave smaller divisions empty to use a whole period.' : 'YYYY, YYYY-MM or YYYY-MM-DD.');
		renderCalendarDateFields(date.controlEl, scale, endpoint.date, value => { endpoint.date = value; this.refresh(); });
		if (endpoint.mode === 'time') fieldRow(card, 'Time', scale.calendar ? 'A complete date and an exact clock time.' : 'A complete date and a 24-hour HH:MM time.')
			.addText(text => text.setValue(endpoint.time).onChange(value => { endpoint.time = value.trim(); this.refresh(); }));
	}

	private assignment(): CalendarConversionAssignment | null {
		const side = (endpoint: EndpointDraft) => {
			const scale = this.scale(endpoint);
			if (!scale) return null;
			const point: CalendarAnchorPoint = endpoint.mode === 'time' ? { date: endpoint.date, time: endpoint.time } : { date: endpoint.date, edge: endpoint.mode };
			return { calendar: { ...scale.ref }, unit: endpoint.unit, point };
		};
		const source = side(this.source), target = side(this.target);
		return source && target ? { id: this.id, ratio: this.ratio, source, target } : null;
	}

	private refresh(): void {
		const card = this.statusEl;
		if (!card) return;
		card.querySelector('.saga-calendar-preview-content')?.remove();
		const el = card.createDiv('saga-calendar-preview-content');
		const assignment = this.assignment();
		let problem: string | null = assignment ? null : 'Choose both calendars.';
		const check: string[] = [];
		if (assignment) {
			const built = buildCalendarConversions(this.options.scales, [...this.options.others, assignment]);
			const status = built.assignments[built.assignments.length - 1]!;
			if (!status.ok) problem = status.issues[0]?.message ?? 'This conversion is invalid.';
			else if (built.conflicts.length) problem = built.conflicts[0]!.message;
			else {
				const source = this.scale(this.source)!, target = this.scale(this.target)!;
				const transform = built.transform(source.ref, target.ref);
				const at = source.point(assignment.source.point), ratio = parseCalendarRatio(this.ratio);
				const unitTicks = source.unitTicks(assignment.source.unit);
				check.push(`${anchorLabel(source, assignment.source.point)} = ${anchorLabel(target, assignment.target.point)}.`);
				if (transform.ok && at.ok && ratio.ok && unitTicks !== null) {
					const later = convertCalendarSpan(transform.transform, target, at.ticks + unitTicks, at.ticks + unitTicks);
					const unit = fixedConversionUnits(source).find(item => item.id === assignment.source.unit)?.name ?? assignment.source.unit;
					if (later.ok) check.push(`1 ${unit} later: ${later.description.label}.`);
				}
			}
		}
		if (this.saveButton) this.saveButton.disabled = problem !== null || this.busy;
		if (problem) el.createEl('ul', { cls: 'saga-calendar-problems' }).createEl('li', { text: problem });
		else for (const line of check) el.createEl('p', { cls: 'saga-calendar-note', text: line });
	}

	private async submit(): Promise<void> {
		const assignment = this.assignment();
		if (this.busy || !assignment) return;
		this.busy = true;
		try { await this.options.save(assignment); this.close(); }
		catch (error) { new Notice(error instanceof Error ? error.message : 'Could not save the conversion.'); }
		finally { this.busy = false; this.refresh(); }
	}
}
