import { Modal, Notice, Setting, setIcon, type App } from 'obsidian';
import type { CalendarRef } from './calendar-model';
import type { CalendarConversionAssignment } from './calendar-conversion';
import {
	activeCalendar, inspectCalendarConfiguration, inspectProjectConversions, inspectSeriesConversions, projectCalendarScales,
	projectConversionsApplicable, resolveCalendarAuthoring, seriesCalendarScales,
	type CalendarSettingsState, type StoredCalendarConversions,
} from './calendar-settings';
import {
	calendarListEntries, calendarStartDefinition, conversionSummary, createCalendarId, duplicateCalendarDefinition, planCalendarSave,
	storedConversionAssignments, withCalendarEnabled, withConversionAssignment, withDefaultCalendar, withoutConversionAssignment,
} from './calendar-draft';
import { CalendarConfigureModal } from './calendar-configure-modal';
import { CalendarConversionModal } from './calendar-conversion-modal';
import { setSettingInfo } from '../../shared/setting-info';
import type { SagaProject, SagaSeries } from '../../core/projects';

export type CalendarOwnerRef = { kind: 'project' | 'series'; id: string };

/** What the Settings tab provides; every save goes through the plugin's queued, snapshot-guarded methods. */
export interface CalendarSettingsHost {
	app: App;
	state(): CalendarSettingsState & { projects: readonly SagaProject[]; series: readonly SagaSeries[] };
	updateCalendarConfiguration(owner: CalendarOwnerRef, configuration: unknown): Promise<void>;
	removeCalendar(owner: CalendarOwnerRef, calendarId: string): Promise<void>;
	setProjectUsesSeriesCalendar(projectId: string, use: boolean): Promise<void>;
	updateCalendarConversions(owner: CalendarOwnerRef, conversions: StoredCalendarConversions | undefined): Promise<void>;
	calendarRevisionUsage(owner: CalendarOwnerRef, ref: CalendarRef): number;
	rowIcon(setting: Setting, icon: string): void;
	/** Re-renders every calendar section in place (no Settings rebuild, scroll kept). */
	refresh(): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const fail = (error: unknown, fallback: string) => new Notice(error instanceof Error ? error.message : fallback);
const focusKey = (element: HTMLElement, key: string) => element.setAttribute('data-calendar-focus', key);

function ownerRecord(host: CalendarSettingsHost, owner: CalendarOwnerRef): SagaProject | SagaSeries | undefined {
	const state = host.state();
	return owner.kind === 'project' ? state.projects.find(record => record.id === owner.id) : state.series.find(record => record.id === owner.id);
}

/** Confirms removing an unused calendar; use is checked again when the removal runs. */
function confirmCalendarRemoval(app: App, name: string, remove: () => Promise<unknown>): void {
	const modal = new Modal(app);
	modal.titleEl.setText('Remove calendar');
	modal.titleEl.addClass('mod-warning');
	modal.contentEl.createEl('p', { text: `Remove ${name} and all its revisions?` });
	modal.contentEl.createEl('p', { cls: 'setting-item-description', text: 'Only calendars that no note, open note or conversion uses can be removed; this is checked now. Nothing in your notes changes.' });
	const buttons = modal.contentEl.createDiv('modal-button-container');
	buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => modal.close());
	const confirm = buttons.createEl('button', { cls: 'mod-warning', text: 'Remove calendar' });
	confirm.addEventListener('click', () => {
		confirm.disabled = true;
		remove().then(() => modal.close(), error => { fail(error, 'Could not remove the calendar.'); confirm.disabled = false; });
	});
	modal.onClose = () => modal.contentEl.empty();
	modal.open();
}

/** Project "Custom calendar" or Series "Shared calendar": status, on/off, member opt-in, calendar list and Add calendar. */
export function renderCalendarSettings(panel: HTMLElement, host: CalendarSettingsHost, owner: CalendarOwnerRef): void {
	panel.empty();
	const record = ownerRecord(host, owner);
	if (!record) return;
	const state = host.state(), raw = record.calendarConfiguration, inspected = inspectCalendarConfiguration(raw);
	const { entries, invalid } = calendarListEntries(raw);
	const prefix = `${owner.kind}-${owner.id}`;
	const run = (action: () => Promise<void>, fallback: string) => { action().then(() => host.refresh(), error => { fail(error, fallback); host.refresh(); }); };
	const defaultEntry = entries.find(entry => entry.isDefault);

	let description: string, warning = false;
	if (owner.kind === 'project') {
		const authoring = resolveCalendarAuthoring(state, owner.id);
		if (authoring.status === 'custom') description = authoring.source.kind === 'series'
			? `New events use the shared ${authoring.source.name} calendar, ${authoring.calendar.name}. This project's own calendars are kept.`
			: `New events use ${authoring.calendar.name}. Existing dates keep their own calendar.`;
		else if (authoring.status === 'unavailable') { description = authoring.message; warning = true; }
		else description = entries.length ? 'New events use Standard dates. Saved calendars and existing custom dates are kept.' : 'New events use Standard dates.';
	} else {
		const calendar = activeCalendar(inspected);
		description = calendar ? `Shared with members: those that choose it use ${calendar.name} for new events.`
			: entries.length ? 'Not shared yet. Turn on “Share with members” so member projects can choose it.' : 'Members use their own calendars.';
	}
	const heading = new Setting(panel).setName(owner.kind === 'project' ? 'Custom calendar' : 'Shared calendar');
	heading.settingEl.addClass('saga-lore-type-heading');
	// A calendar that cannot be used needs action and stays visible; the status explanation is behind the info icon.
	if (warning) { heading.setDesc(description); heading.descEl.addClass('mod-warning'); }
	else setSettingInfo(heading, description);
	host.rowIcon(heading, 'calendar-days');

	// A member using the shared Series calendar: only one calendar applies to new events, so the project's own
	// switch is disabled (shown off) until sharing is turned off; its stored setting is kept unchanged meanwhile.
	const sharing = owner.kind === 'project' && 'seriesId' in record && !!record.seriesId && record.useSeriesCalendar === true;
	if (owner.kind === 'project') {
		const own = new Setting(panel).setName('Use for new events')
			.then(row => setSettingInfo(row, sharing ? 'Not used while this project uses the shared Series calendar; turn that off to use this project\'s own calendar again.'
				: !entries.length ? 'Add a calendar first.' : !defaultEntry ? 'Choose a calendar with the star first.'
				: 'Off keeps every calendar; new events then use Standard dates.'));
		own.settingEl.addClass('saga-calendar-field');
		own.addToggle(toggle => {
			toggle.setValue(inspected.enabled && !sharing).setDisabled(sharing || (!inspected.enabled && (!entries.length || !defaultEntry)))
				.onChange(value => run(() => host.updateCalendarConfiguration(owner, withCalendarEnabled(raw, value)), 'Could not change the calendar setting.'));
			focusKey(toggle.toggleEl, `${prefix}-enabled`);
		});
		const series = 'seriesId' in record && record.seriesId ? state.series.find(item => item.id === record.seriesId) : undefined;
		if ('seriesId' in record && record.seriesId) {
			const seriesInspected = inspectCalendarConfiguration(series?.calendarConfiguration);
			const usable = !!activeCalendar(seriesInspected);
			const share = new Setting(panel).setName('Use shared Series calendar');
			if (!series) share.setDesc('The Series is missing.');
			else setSettingInfo(share, usable || sharing ? `New events use ${series.name}'s shared calendar instead of this project's. Existing dates keep their calendar.`
					: seriesInspected.calendars.size ? `${series.name} has a calendar but does not share it yet: turn on “Share with members” in the ${series.name} Series settings.`
					: `${series.name} has no shared calendar yet. Add one in the ${series.name} Series settings.`);
			share.settingEl.addClass('saga-calendar-field');
			share.addToggle(toggle => {
				toggle.setValue(sharing).setDisabled(!usable && !sharing)
					.onChange(value => run(() => host.setProjectUsesSeriesCalendar(record.id, value), 'Could not change the shared calendar setting.'));
				focusKey(toggle.toggleEl, `${prefix}-shared`);
			});
		}
	} else {
		const toggleRow = new Setting(panel).setName('Share with members')
			.then(row => setSettingInfo(row, !entries.length ? 'Add a calendar first.' : !defaultEntry ? 'Choose a calendar with the star first.'
				: 'Members still choose it themselves under “Use shared Series calendar”.'));
		toggleRow.settingEl.addClass('saga-calendar-field');
		toggleRow.addToggle(toggle => {
			toggle.setValue(inspected.enabled).setDisabled(!inspected.enabled && (!entries.length || !defaultEntry))
				.onChange(value => run(() => host.updateCalendarConfiguration(owner, withCalendarEnabled(raw, value)), 'Could not change the calendar setting.'));
			focusKey(toggle.toggleEl, `${prefix}-enabled`);
		});
	}

	const list = panel.createDiv('saga-lore-type-list');
	const openConfigure = (title: string, definition: Parameters<typeof planCalendarSave>[1], base: CalendarRef | null) => new CalendarConfigureModal(host.app, {
		title, definition, base,
		plan: draft => planCalendarSave(ownerRecord(host, owner)?.calendarConfiguration, draft, base),
		usage: ref => host.calendarRevisionUsage(owner, ref),
		save: async plan => { await host.updateCalendarConfiguration(owner, plan.configuration); host.refresh(); },
	}).open();
	for (const entry of entries) {
		const { calendar } = entry, item = list.createDiv('saga-lore-type-item saga-calendar-item');
		const label = item.createDiv('saga-calendar-label');
		label.createSpan({ cls: 'saga-calendar-name', text: calendar.name });
		if (entry.isDefault) label.createSpan({ cls: 'saga-calendar-badge', text: inspected.enabled && !sharing ? 'In use' : 'Default' });
		label.createSpan({ cls: 'saga-calendar-meta', text: `${calendar.levels.map(level => level.name).join(' › ')} · revision ${calendar.ref.revision}` });
		const button = (icon: string, title: string, key: string, action: () => void, remove = false) => {
			const element = item.createEl('button', { cls: `${remove ? 'saga-lore-type-remove' : 'saga-lore-type-configure'} clickable-icon`, attr: { type: 'button', title, 'aria-label': title } });
			setIcon(element, icon);
			focusKey(element, `${prefix}-${calendar.ref.id}-${key}`);
			element.addEventListener('click', action);
		};
		if (!entry.isDefault) button('star', owner.kind === 'series' ? `Share ${calendar.name} with members` : `Use ${calendar.name} for new events`, 'default', () => run(() => host.updateCalendarConfiguration(owner, withDefaultCalendar(raw, calendar.ref)), 'Could not change the default calendar.'));
		button('pencil', `Configure ${calendar.name}`, 'configure', () => openConfigure(`Configure ${calendar.name}`, structuredClone(calendar.definition), calendar.ref));
		button('copy', `Duplicate ${calendar.name}`, 'duplicate', () => openConfigure('Duplicate calendar', duplicateCalendarDefinition(calendar.definition, createCalendarId()), null));
		// Removing a calendar deletes its definition and revisions: a danger trash, not a detach × (R-10).
		button('trash', `Remove ${calendar.name}`, 'remove', () => confirmCalendarRemoval(host.app, calendar.name, async () => {
			await host.removeCalendar(owner, calendar.ref.id); host.refresh();
		}), true);
	}
	if (!entries.length) list.createEl('p', { cls: 'setting-item-description', text: 'No calendars.' });
	if (invalid) list.createEl('p', { cls: 'setting-item-description mod-warning', text: `${invalid} saved calendar definition${invalid === 1 ? ' needs' : 's need'} repair in data.json; ${invalid === 1 ? 'it is' : 'they are'} kept unchanged.` });
	const add = new Setting(panel).setName('Add calendar');
	add.settingEl.addClass('saga-lore-type-add');
	add.addButton(button => {
		button.setButtonText('').setIcon('plus').setTooltip('Add calendar').onClick(() =>
			openConfigure('New calendar', calendarStartDefinition('years-months-days', createCalendarId()), null));
		focusKey(button.buttonEl, `${prefix}-add`);
	});
}

/**
 * "Calendar conversions": ratio-and-meeting-point assignments, each editable and removable. A Series always shows
 * them; a project only while it is standalone with at least two calendars, Standard counting as one (or already
 * stores conversions), and
 * the section is hidden otherwise.
 */
export function renderCalendarConversions(panel: HTMLElement, host: CalendarSettingsHost, owner: CalendarOwnerRef): void {
	panel.empty();
	const state = host.state(), record = ownerRecord(host, owner);
	const applicable = !!record && (owner.kind === 'series' || projectConversionsApplicable(state, owner.id));
	panel.toggleClass('is-hidden', !applicable);
	if (!record || !applicable) return;
	const scales = owner.kind === 'series' ? seriesCalendarScales(state, owner.id) : projectCalendarScales(state, owner.id), raw = record.calendarConversions;
	const { readable, conversions } = owner.kind === 'series' ? inspectSeriesConversions(state, owner.id) : inspectProjectConversions(state, owner.id);
	const heading = new Setting(panel).setName('Calendar conversions')
		.then(row => setSettingInfo(row, owner.kind === 'series'
			? 'Line up calendars used in this Series so joint views can show their events together. Projects sharing one calendar need none.'
			: 'Line up this project\'s calendars so its views can show all its events on one chosen calendar.'));
	heading.settingEl.addClass('saga-lore-type-heading');
	host.rowIcon(heading, 'arrow-left-right');
	const list = panel.createDiv('saga-lore-type-list');
	const save = (next: StoredCalendarConversions | undefined) => host.updateCalendarConversions(owner, next).then(() => host.refresh());
	const stored = readable ? storedConversionAssignments(raw) : [];
	if (!readable) list.createEl('p', { cls: 'setting-item-description mod-warning', text: 'Saved conversions are unreadable and are kept unchanged; repair data.json to edit them.' });
	stored.forEach((assignment, index) => {
		const status = conversions.assignments[index];
		const shaped = isRecord(assignment) && isRecord(assignment.source) && isRecord(assignment.target) && isRecord(assignment.source.point) && isRecord(assignment.target.point)
			&& isRecord(assignment.source.calendar) && isRecord(assignment.target.calendar);
		const item = list.createDiv('saga-lore-type-item saga-calendar-item');
		const label = item.createDiv('saga-calendar-label');
		label.createSpan({ cls: 'saga-calendar-name', text: shaped ? conversionSummary(assignment as unknown as CalendarConversionAssignment, scales) : 'Malformed conversion (kept for repair)' });
		const issue = !status?.ok ? status?.issues[0]?.message : conversions.conflicts.find(conflict => conflict.assignments.includes(status.id))?.message;
		if (issue) label.createSpan({ cls: 'saga-calendar-meta mod-warning', text: issue });
		const id = isRecord(assignment) && typeof assignment.id === 'string' ? assignment.id : null;
		if (shaped && id) {
			const edit = item.createEl('button', { cls: 'saga-lore-type-configure clickable-icon', attr: { type: 'button', title: 'Edit conversion', 'aria-label': 'Edit conversion' } });
			setIcon(edit, 'pencil');
			focusKey(edit, `conversion-${id}-edit`);
			edit.addEventListener('click', () => new CalendarConversionModal(host.app, { title: 'Edit conversion', scales,
				others: stored.filter(other => other !== assignment), existing: assignment as unknown as CalendarConversionAssignment,
				save: next => save(withConversionAssignment(raw, next)) }).open());
		}
		if (id) {
			const remove = item.createEl('button', { cls: 'saga-lore-type-remove clickable-icon', attr: { type: 'button', title: 'Remove conversion', 'aria-label': 'Remove conversion' } });
			setIcon(remove, 'x');
			remove.addEventListener('click', () => { save(withoutConversionAssignment(raw, id)).catch(error => { fail(error, 'Could not remove the conversion.'); host.refresh(); }); });
		}
	});
	if (!stored.length && readable) list.createEl('p', { cls: 'setting-item-description', text: 'No conversions.' });
	const custom = scales.filter(scale => scale.calendar);
	const add = new Setting(panel).setName('Add conversion')
		.then(row => setSettingInfo(row, custom.length ? '' : 'Add a calendar to a member project or to this Series first.'));
	const ownerKey = `${owner.kind}-${owner.id}`;
	add.settingEl.addClass('saga-lore-type-add');
	add.addButton(button => {
		button.setButtonText('').setIcon('plus').setTooltip('Add conversion').setDisabled(!readable || !custom.length || scales.length < 2)
			.onClick(() => new CalendarConversionModal(host.app, { title: 'New conversion', scales, others: stored,
				save: next => save(withConversionAssignment(raw, next)) }).open());
		focusKey(button.buttonEl, `conversions-${ownerKey}-add`);
	});
}
