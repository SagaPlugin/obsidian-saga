import { Modal, Notice, Setting, type App, type ButtonComponent } from 'obsidian';
import { PLOTLINE_TYPE_SUGGESTIONS, type PlotlineRecord } from './planning-plotlines';
import type { PlotlineCreateInput, PlotlineEditInput } from '../planning-service';

/** Create plotline as a Series continuation: Name, Type and Color prefilled; Summary and Status stay local. */
export interface PlotlineContinuation { name: string; type: string; color: string | null; from: string }

/** Collects Plotline fields only; PlanningService owns validation and the note write. */
export function openPlotlineCreateModal(app: App, create: (input: PlotlineCreateInput) => Promise<unknown>,
	continuation: PlotlineContinuation | null = null): void {
	const values: Required<PlotlineCreateInput> = { name: continuation?.name ?? '', summary: '', type: continuation?.type ?? '',
		color: continuation?.color ?? null };
	const modal = new Modal(app);
	const content = modal.contentEl;
	let busy = false;
	let submitButton: ButtonComponent | null = null;
	const submit = async (): Promise<void> => {
		if (busy || !submitButton) return;
		const button = submitButton;
		busy = true; button.setDisabled(true);
		try { await create({ ...values }); modal.close(); }
		catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
		finally { busy = false; button.setDisabled(false); }
	};
	modal.titleEl.setText(continuation ? 'Continue plotline' : 'Create plotline');
	if (continuation) content.createEl('p', { cls: 'setting-item-description', text: `Continues ${continuation.from} in this project.` });
	let nameInput: HTMLInputElement | null = null;
	new Setting(content).setName('Name').addText(text => {
		text.setPlaceholder('Plotline name').setValue(values.name).onChange(value => { values.name = value; });
		nameInput = text.inputEl;
		text.inputEl.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void submit(); } });
	});
	new Setting(content).setName('Summary').addTextArea(text => text.onChange(value => { values.summary = value; }));
	const listId = `saga-plotline-types-${Date.now()}`;
	const suggestions = content.createEl('datalist', { attr: { id: listId } });
	for (const value of PLOTLINE_TYPE_SUGGESTIONS) suggestions.createEl('option', { attr: { value } });
	new Setting(content).setName('Type').setDesc('Choose a suggestion or enter your own.')
		.addText(text => { text.setValue(values.type).onChange(value => { values.type = value; }); text.inputEl.setAttr('list', listId); });
	const color = new Setting(content).setName('Color').setDesc(values.color ?? 'None');
	color.addColorPicker(picker => { if (values.color) picker.setValue(values.color);
		picker.onChange(value => { values.color = value; color.setDesc(value); }); });
	color.addExtraButton(button => button.setIcon('x').setTooltip('Clear color').onClick(() => {
		values.color = null; color.setDesc('None');
	}));
	new Setting(content)
		.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton(button => { submitButton = button; button.setCta().setButtonText('Create').onClick(() => { void submit(); }); });
	modal.onClose = () => content.empty();
	modal.open();
	(nameInput as HTMLInputElement | null)?.focus();
}

/** Edit plotline: every Plotline value, prefilled; PlanningService validates, writes changes, then renames. */
export function openPlotlineEditModal(app: App, plotline: PlotlineRecord, save: (values: PlotlineEditInput) => Promise<unknown>,
	knowledge?: (parent: HTMLElement) => (() => void)): void {
	const values: PlotlineEditInput = { name: plotline.name, type: plotline.type, summary: plotline.summary, status: plotline.status, color: plotline.color };
	const modal = new Modal(app);
	const content = modal.contentEl;
	let busy = false;
	let submitButton: ButtonComponent | null = null;
	const submit = async (): Promise<void> => {
		if (busy || !submitButton) return;
		const button = submitButton;
		busy = true; button.setDisabled(true);
		try { await save({ ...values }); modal.close(); }
		catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
		finally { busy = false; button.setDisabled(false); }
	};
	modal.titleEl.setText('Edit plotline');
	let nameInput: HTMLInputElement | null = null;
	new Setting(content).setName('Name').setDesc('Renames the note; scene links follow it.').addText(text => {
		text.setValue(values.name).onChange(value => { values.name = value; });
		nameInput = text.inputEl;
		text.inputEl.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void submit(); } });
	});
	new Setting(content).setName('Summary').addTextArea(text => text.setValue(values.summary).onChange(value => { values.summary = value; }));
	const listId = `saga-plotline-types-${Date.now()}`;
	const suggestions = content.createEl('datalist', { attr: { id: listId } });
	for (const value of PLOTLINE_TYPE_SUGGESTIONS) suggestions.createEl('option', { attr: { value } });
	new Setting(content).setName('Type').setDesc('Choose a suggestion or enter your own.')
		.addText(text => { text.setValue(values.type).onChange(value => { values.type = value; }); text.inputEl.setAttr('list', listId); });
	new Setting(content).setName('Status').addText(text => text.setValue(values.status).onChange(value => { values.status = value; }));
	// Optional Related knowledge row; its attach search is released with the dialog.
	const releaseKnowledge = knowledge?.(content);
	const color = new Setting(content).setName('Color').setDesc(values.color ?? 'None');
	color.addColorPicker(picker => { if (values.color) picker.setValue(values.color);
		picker.onChange(value => { values.color = value; color.setDesc(value); }); });
	color.addExtraButton(button => button.setIcon('x').setTooltip('Clear color').onClick(() => {
		values.color = null; color.setDesc('None');
	}));
	new Setting(content)
		.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton(button => { submitButton = button; button.setCta().setButtonText('Save').onClick(() => { void submit(); }); });
	modal.onClose = () => { releaseKnowledge?.(); content.empty(); };
	modal.open();
	(nameInput as HTMLInputElement | null)?.select();
}

/** Confirms moving a Plotline note to trash; scenes keep their links, which then show as unresolved. */
export function openPlotlineDeleteModal(app: App, name: string, sceneCount: number, remove: () => Promise<unknown>): void {
	const modal = new Modal(app);
	modal.titleEl.setText('Delete plotline');
	modal.titleEl.addClass('mod-warning');
	modal.contentEl.createEl('p', { text: `Move ${name} to trash?` });
	if (sceneCount) modal.contentEl.createEl('p', { text: `${sceneCount} scene${sceneCount === 1 ? '' : 's'} will keep a link to it. `
		+ 'Those links are not removed; Plot shows them as unresolved so you can relink or remove each one.' });
	let busy = false;
	new Setting(modal.contentEl)
		.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton(button => button.setWarning().setButtonText('Delete plotline').onClick(() => {
			if (busy) return;
			busy = true; button.setDisabled(true);
			remove().then(() => modal.close(), error => {
				new Notice(error instanceof Error ? error.message : String(error));
				busy = false; button.setDisabled(false);
			});
		}));
	modal.onClose = () => modal.contentEl.empty();
	modal.open();
}
