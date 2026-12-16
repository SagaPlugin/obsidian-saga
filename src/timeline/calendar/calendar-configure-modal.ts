import { Modal, Notice, type App } from 'obsidian';
import { CALENDAR_LIMITS, type CalendarDefinition, type CalendarDivisionDefinition, type CalendarRef } from './calendar-model';
import { CALENDAR_STARTS, calendarSaveReview, calendarStartDefinition, previewCalendarDefinition, type CalendarSavePlan, type CalendarStartId } from './calendar-draft';
import { addButtonRow, dialogBody, fieldRow, itemButton, itemInput, itemList, keepPlace, listItem, modalButtons, rowCard, sectionCard } from './calendar-dialog-ui';

export interface CalendarConfigureOptions {
	title: string;
	/** Draft to edit; the dialog works on its own copy. */
	definition: CalendarDefinition;
	/** Revision being edited, or null for a new calendar (which offers starting structures). */
	base: CalendarRef | null;
	/** Plans the save against the current stored settings (throws when it cannot be saved). */
	plan: (draft: CalendarDefinition) => CalendarSavePlan;
	/** Timeline events pinning a revision (informational impact review). */
	usage: (ref: CalendarRef) => number;
	save: (plan: CalendarSavePlan) => Promise<void>;
}

const integer = (text: string): number => /^-?\d{1,10}$/u.test(text.trim()) ? Number(text.trim()) : Number.NaN;
const shown = (value: number | undefined): string => value === undefined || Number.isNaN(value) ? '' : String(value);

/**
 * The compact Configure calendar dialog, laid out like Saga's Settings cards: name; one card per division with its
 * numbering or named periods; a collapsed Advanced card for leap rule, clock, phases and format; a live preview
 * through the real compiler; Cancel/Save. A semantic edit of a used revision asks for review first. Nothing is
 * saved until Save succeeds. Rebuilding part of the dialog keeps its scroll position and focus.
 */
export class CalendarConfigureModal extends Modal {
	private draft: CalendarDefinition;
	private busy = false;
	private structureEl!: HTMLElement;
	private advancedBody!: HTMLElement;
	private previewEl!: HTMLElement;
	private saveButton: HTMLButtonElement | null = null;

	constructor(app: App, private options: CalendarConfigureOptions) {
		super(app);
		this.draft = structuredClone(options.definition);
	}

	onOpen(): void {
		this.modalEl.addClass('saga-calendar-modal');
		this.titleEl.setText(this.options.title);
		this.renderEditor();
	}

	onClose(): void { this.contentEl.empty(); }

	private get roots(): HTMLElement[] { return [this.modalEl, this.contentEl]; }

	private renderEditor(): void {
		const { contentEl } = this;
		contentEl.empty();
		const body = dialogBody(contentEl);
		if (!this.options.base) {
			const start = rowCard(body, 'Start from', 'Replaces the divisions below with a starting structure.', 'layout-template');
			start.addDropdown(dropdown => {
				dropdown.addOption('', 'Keep current draft');
				for (const option of CALENDAR_STARTS) dropdown.addOption(option.id, option.name);
				dropdown.onChange(value => {
					if (!value) return;
					start.setDesc(CALENDAR_STARTS.find(option => option.id === value)?.description ?? '');
					this.draft = calendarStartDefinition(value as CalendarStartId, this.draft.id, this.draft.name);
					this.structural(() => undefined);
					dropdown.setValue('');
				});
			});
		}
		rowCard(body, 'Name', 'Shown in Settings and next to dates.', 'pencil').addText(text => {
			text.setPlaceholder('Calendar name').setValue(this.draft.name).onChange(value => { this.draft.name = value.trim(); this.refreshPreview(); });
			text.inputEl.setAttribute('data-calendar-focus', 'name');
		});
		this.structureEl = body.createDiv('saga-calendar-structure');
		const advanced = body.createEl('details', { cls: 'saga-project-settings-card saga-calendar-advanced' });
		const summary = advanced.createEl('summary', { cls: 'saga-project-settings-summary' });
		summary.createSpan({ cls: 'saga-project-settings-name', text: 'Advanced' });
		summary.createSpan({ cls: 'saga-calendar-summary-note', text: 'Leap rule, clock, phases and format' });
		this.advancedBody = advanced.createDiv('saga-project-settings-body');
		this.previewEl = sectionCard(body, 'Preview', 'Checked with the same rules as saved calendars.', 'eye', 'saga-calendar-preview');
		const buttons = modalButtons(contentEl);
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
		this.saveButton = buttons.createEl('button', { cls: 'mod-cta', text: 'Save' });
		this.saveButton.addEventListener('click', () => { void this.submit(); });
		this.renderStructure();
		this.renderAdvanced();
		this.refreshPreview();
	}

	/** Keeps counts/lengths consistent with the division kinds after a structural change (editor convenience only). */
	private normalizeStructure(): void {
		const divisions = this.draft.divisions;
		divisions.forEach((division, i) => {
			const parent = divisions[i - 1], child = divisions[i + 1];
			if (division.kind === 'numbered') {
				delete division.periods;
				if (i === 0 || parent?.kind === 'named') delete division.count;
				else if (division.count === undefined) division.count = 10;
			} else {
				delete division.start; delete division.count; delete division.label;
				division.periods ??= [{ id: '', name: `${division.name} 1` }, { id: '', name: `${division.name} 2` }];
				for (const period of division.periods) {
					if (child?.kind === 'numbered') period.length ??= 10;
					else { delete period.length; delete period.leapLength; }
				}
			}
		});
		if (divisions[0]) divisions[0].kind = 'numbered';
	}

	/** Applies a structural change and rebuilds the structure and Advanced cards in place. */
	private structural(change: () => void, focusKey?: string): void {
		keepPlace(this.roots, () => {
			change();
			this.normalizeStructure();
			this.renderStructure();
			this.renderAdvanced();
			this.refreshPreview();
		}, focusKey);
	}

	private renderStructure(): void {
		const el = this.structureEl, divisions = this.draft.divisions;
		el.empty();
		divisions.forEach((division, i) => this.renderDivision(el, division, i));
		if (divisions.length < CALENDAR_LIMITS.divisions) addButtonRow(el, 'Add smaller division', 'add-division', () => this.structural(() => {
			divisions.push({ id: '', name: `Division ${divisions.length + 1}`, kind: 'numbered', start: 1 });
		}, `division-${divisions.length}-name`));
	}

	private renderDivision(parentEl: HTMLElement, division: CalendarDivisionDefinition, i: number): void {
		const divisions = this.draft.divisions, parent = divisions[i - 1], child = divisions[i + 1];
		const card = sectionCard(parentEl, i === 0 ? 'Largest division' : `Within each ${parent?.name || 'parent'}`,
			i === 0 ? 'Continues without end in both directions.' : '', i === 0 ? 'calendar-range' : 'corner-down-right');
		const name = fieldRow(card, 'Name and kind').addText(text => {
			text.setPlaceholder('Division name').setValue(division.name).onChange(value => { division.name = value.trim(); this.refreshPreview(); });
			text.inputEl.setAttribute('data-calendar-focus', `division-${i}-name`);
		}).addDropdown(dropdown => dropdown.addOption('numbered', 'Numbered').addOption('named', 'Named').setValue(division.kind).setDisabled(i === 0)
			.onChange(value => this.structural(() => { division.kind = value === 'named' ? 'named' : 'numbered'; if (division.kind === 'numbered') division.start = 1; }, `division-${i}-name`)));
		if (divisions.length > 1) name.addExtraButton(button => {
			button.setIcon('x').setTooltip(`Remove ${division.name || 'division'}`).onClick(() => this.structural(() => { divisions.splice(i, 1); }));
			button.extraSettingsEl.addClass('saga-calendar-remove');
		});
		if (division.kind === 'numbered') {
			fieldRow(card, 'First number', i === 0 ? 'The first unit; earlier units count down from it.' : '').addText(text => {
				text.setValue(shown(division.start ?? 1)).onChange(value => { division.start = integer(value); this.refreshPreview(); });
				text.inputEl.addClass('saga-calendar-number');
			});
			if (i > 0 && parent?.kind !== 'named') fieldRow(card, `How many in each ${parent?.name || 'parent'}`).addText(text => {
				text.setValue(shown(division.count)).onChange(value => { division.count = integer(value); this.refreshPreview(); });
				text.inputEl.addClass('saga-calendar-number');
			});
			else if (i > 0) card.createEl('p', { cls: 'setting-item-description saga-calendar-note', text: `How many depends on each ${parent?.name || 'parent'}; set it there.` });
			return;
		}
		const periods = division.periods ?? [];
		const lengthName = child?.kind === 'numbered' ? child.name || 'Length' : null;
		card.createEl('p', { cls: 'setting-item-description saga-calendar-note', text: lengthName
			? `In order. The number beside each is how many ${lengthName} it has.` : 'In order.' });
		const list = itemList(card);
		periods.forEach((period, j) => {
			const item = listItem(list);
			itemInput(item, period.name, 'Name', `${division.name || 'Period'} ${j + 1} name`, `period-${i}-${j}-name`, value => { period.name = value.trim(); this.refreshPreview(); });
			if (lengthName) itemInput(item, shown(period.length), lengthName, `${lengthName} in ${period.name || 'this period'}`, `period-${i}-${j}-length`,
				value => { period.length = integer(value); this.refreshPreview(); }, true);
			if (periods.length > 1) itemButton(item, 'x', `Remove ${period.name || 'period'}`, `period-${i}-${j}-remove`,
				() => this.structural(() => { periods.splice(j, 1); }, `period-${i}-${Math.max(0, j - 1)}-name`), true);
		});
		if (periods.length < CALENDAR_LIMITS.periods) addButtonRow(card, `Add ${division.name || 'period'}`, `add-period-${i}`, () => this.structural(() => {
			periods.push({ id: '', name: `${division.name} ${periods.length + 1}`, ...child?.kind === 'numbered' ? { length: 10 } : {} });
		}, `period-${i}-${periods.length}-name`));
	}

	private renderAdvanced(): void {
		const el = this.advancedBody, draft = this.draft;
		el.empty();
		const top = draft.divisions[0], base = draft.divisions[draft.divisions.length - 1];

		const leapCard = sectionCard(el, 'Leap rule', `A leap ${top?.name || 'unit'} can use other lengths and extra periods.`, 'calendar-plus');
		fieldRow(leapCard, 'Use a leap rule').addToggle(toggle => {
			toggle.setValue(!!draft.leap).onChange(value => this.structural(() => {
				if (value) draft.leap = { every: 4, at: 0 };
				else { delete draft.leap; for (const division of draft.divisions) for (const period of division.periods ?? []) { delete period.leapLength; delete period.leapOnly; } }
			}, 'leap-toggle'));
			toggle.toggleEl.setAttribute('data-calendar-focus', 'leap-toggle');
		});
		if (draft.leap) {
			const leap = draft.leap;
			fieldRow(leapCard, 'Leap every', `${top?.name || 'Unit'}s whose number, counted from the starting point, divides evenly.`)
				.addText(text => { text.setPlaceholder('Every').setValue(shown(leap.every)).onChange(value => { leap.every = integer(value); this.refreshPreview(); }); text.inputEl.addClass('saga-calendar-number'); })
				.addText(text => { text.setPlaceholder('Starting point').setValue(shown(leap.at)).onChange(value => { leap.at = integer(value); this.refreshPreview(); }); text.inputEl.addClass('saga-calendar-number'); });
			draft.divisions.forEach((division, i) => {
				if (division.kind !== 'named') return;
				const child = draft.divisions[i + 1];
				for (const period of division.periods ?? []) {
					const row = fieldRow(leapCard, `${division.name}: ${period.name}`, child?.kind === 'numbered' ? 'Leap only, and its length in leap units.' : 'Leap only.');
					row.addToggle(toggle => toggle.setValue(period.leapOnly === true).onChange(value => { if (value) period.leapOnly = true; else delete period.leapOnly; this.refreshPreview(); }));
					if (child?.kind === 'numbered') row.addText(text => {
						text.setPlaceholder('Same').setValue(shown(period.leapLength)).onChange(value => {
							if (value.trim()) period.leapLength = integer(value); else delete period.leapLength;
							this.refreshPreview();
						});
						text.inputEl.addClass('saga-calendar-number');
					});
				}
			});
		}

		const clockCard = sectionCard(el, 'Clock', `Exact times within one ${base?.name || 'smallest unit'}, largest unit first.`, 'clock');
		const clock = draft.time?.clock ?? [];
		if (clock.length) {
			const list = itemList(clockCard);
			clock.forEach((unit, i) => {
				const item = listItem(list);
				itemInput(item, unit.name, 'Unit name', `Clock unit ${i + 1} name`, `clock-${i}-name`, value => { unit.name = value.trim(); this.refreshPreview(); });
				itemInput(item, shown(unit.count), 'Count', `${unit.name || 'Clock unit'} count`, `clock-${i}-count`, value => { unit.count = integer(value); this.refreshPreview(); }, true);
				itemButton(item, 'x', `Remove ${unit.name || 'clock unit'}`, `clock-${i}-remove`, () => this.structural(() => { clock.splice(i, 1); this.setTime('clock', clock); }), true);
			});
		}
		if (clock.length < CALENDAR_LIMITS.clockUnits) addButtonRow(clockCard, 'Add clock unit', 'add-clock', () => this.structural(() => {
			this.setTime('clock', [...clock, { id: '', name: clock.length ? 'Minute' : 'Hour', count: clock.length ? 60 : 24 }]);
		}, `clock-${clock.length}-name`));

		const phaseCard = sectionCard(el, 'Phases', `Named parts of a ${base?.name || 'smallest unit'} that order events without a duration.`, 'sunrise');
		const phases = draft.time?.phases ?? [];
		if (phases.length) {
			const list = itemList(phaseCard);
			phases.forEach((phase, i) => {
				const item = listItem(list);
				itemInput(item, phase.name, 'Phase name', `Phase ${i + 1} name`, `phase-${i}-name`, value => { phase.name = value.trim(); this.refreshPreview(); });
				itemButton(item, 'x', `Remove ${phase.name || 'phase'}`, `phase-${i}-remove`, () => this.structural(() => { phases.splice(i, 1); this.setTime('phases', phases); }), true);
			});
		}
		if (phases.length < CALENDAR_LIMITS.phases) addButtonRow(phaseCard, 'Add phase', 'add-phase', () => this.structural(() => {
			this.setTime('phases', [...phases, { id: '', name: `Phase ${phases.length + 1}` }]);
		}, `phase-${phases.length}-name`));

		const formatCard = sectionCard(el, 'Date format', 'How dates are written.', 'type');
		fieldRow(formatCard, 'Order and separator').addDropdown(dropdown => dropdown.addOption('largest-first', 'Largest first').addOption('smallest-first', 'Smallest first')
			.setValue(draft.format?.order ?? 'largest-first').onChange(value => {
				draft.format = { ...draft.format, order: value === 'smallest-first' ? 'smallest-first' : 'largest-first' }; this.refreshPreview();
			}))
			.addText(text => { text.setPlaceholder('Separator').setValue(draft.format?.separator ?? ', ').onChange(value => { draft.format = { ...draft.format, separator: value }; this.refreshPreview(); }); text.inputEl.addClass('saga-calendar-number'); });
		for (const division of draft.divisions) {
			if (division.kind !== 'numbered') continue;
			fieldRow(formatCard, `${division.name || 'Division'} label`).addDropdown(dropdown => dropdown
				.addOption('name-number', `${division.name || 'Name'} 3`).addOption('number', '3').setValue(division.label ?? 'name-number')
				.onChange(value => { if (value === 'number') division.label = 'number'; else delete division.label; this.refreshPreview(); }));
		}
	}

	private setTime(key: 'clock' | 'phases', value: { id: string; name: string; count?: number }[]): void {
		const time: NonNullable<CalendarDefinition['time']> = { ...this.draft.time };
		if (!value.length) delete time[key];
		else if (key === 'clock') time.clock = value.map(unit => ({ id: unit.id, name: unit.name, count: unit.count ?? Number.NaN }));
		else time.phases = value.map(phase => ({ id: phase.id, name: phase.name }));
		if (time.clock || time.phases) this.draft.time = time; else delete this.draft.time;
	}

	private refreshPreview(): void {
		const card = this.previewEl;
		if (!card) return;
		card.querySelector('.saga-calendar-preview-content')?.remove();
		const el = card.createDiv('saga-calendar-preview-content');
		const preview = previewCalendarDefinition(this.draft);
		if (this.saveButton) this.saveButton.disabled = !preview.ok || this.busy;
		if (!preview.ok) {
			const list = el.createEl('ul', { cls: 'saga-calendar-problems' });
			for (const problem of preview.problems.slice(0, 6)) list.createEl('li', { text: problem });
			if (preview.problems.length > 6) list.createEl('li', { text: `${preview.problems.length - 6} more problems.` });
			return;
		}
		const list = el.createEl('ul');
		for (const line of preview.summary) list.createEl('li', { text: line });
		el.createEl('p', { cls: 'setting-item-description', text: `Examples: ${preview.examples.join(' · ')}` });
	}

	private async submit(): Promise<void> {
		if (this.busy) return;
		let plan: CalendarSavePlan;
		try { plan = this.options.plan(this.draft); }
		catch (error) { new Notice(error instanceof Error ? error.message : 'This calendar cannot be saved.'); return; }
		const review = calendarSaveReview(plan, plan.base ? this.options.usage(plan.base) : 0);
		if (plan.kind === 'unchanged') { this.close(); return; }
		if (review.needsConfirmation) { this.renderReview(plan, review.lines); return; }
		await this.commit(plan, review.lines);
	}

	private renderReview(plan: CalendarSavePlan, lines: string[]): void {
		const { contentEl } = this;
		contentEl.empty();
		this.titleEl.setText(`Review changes to ${plan.calendarName}`);
		const card = sectionCard(dialogBody(contentEl), 'Existing events are not changed', '', 'shield-check');
		for (const line of lines) card.createEl('p', { cls: 'saga-calendar-note', text: line });
		const buttons = modalButtons(contentEl);
		buttons.createEl('button', { text: 'Back' }).addEventListener('click', () => { this.titleEl.setText(this.options.title); this.renderEditor(); });
		const save = buttons.createEl('button', { cls: 'mod-cta', text: `Save revision ${plan.ref.revision}` });
		save.addEventListener('click', () => { void this.commit(plan, []); });
	}

	private async commit(plan: CalendarSavePlan, lines: string[]): Promise<void> {
		this.busy = true;
		try {
			await this.options.save(plan);
			if (lines.length) new Notice(lines.join(' '));
			this.close();
		} catch (error) {
			new Notice(error instanceof Error ? error.message : 'Could not save the calendar.');
		} finally {
			this.busy = false;
			if (this.saveButton) this.saveButton.disabled = false;
		}
	}
}
