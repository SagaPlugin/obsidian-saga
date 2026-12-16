import { Modal, Notice, Setting, type App, type ButtonComponent, type ToggleComponent } from 'obsidian';
import { THREAD_ROLES, type ThreadRecord } from './planning-threads';
import type { ThreadEditInput } from '../planning-service';

export interface ThreadDialogValues { name: string; threadId: string; role: string; customRole: string; attach: boolean; color: string | null;
	/** Also connect the event named by the switch; false whenever the switch is hidden. */
	connectPrevious: boolean }

/** The event of the chosen Thread that Add thread event offers to connect to. */
export interface ThreadLineChoice {
	/** `<Role> in <scene>`. */
	readonly event: string;
	/** The event comes after the new one: there is no earlier event of the Thread. */
	readonly next: boolean;
	/** The switch's default: off when the line would run across more than two cards. */
	readonly on: boolean;
}

/** Create thread as a Series continuation: the earlier segment's name and color, both editable. */
export interface ThreadContinuation { name: string; color: string | null; from: string }

/**
 * Create Thread and Add Thread Event share one form: Name (create) or Thread (event), Role, a Custom role
 * field shown only for Custom, and Attach to the selected scene when there is one. Add Thread Event then
 * offers Connect to the previous event while the chosen Thread has an event to connect to and the card is
 * attached. PlanningService owns validation, the note, the card and the edges.
 */
function openThreadModal(app: App, options: { title: string; submitText: string; defaultRole: string; sceneName: string | null;
	threads?: readonly ThreadRecord[]; threadId?: string | null; continuation?: ThreadContinuation | null;
	lineChoice?: ((threadId: string) => ThreadLineChoice | null) | undefined },
	submit: (values: ThreadDialogValues) => Promise<unknown>): void {
	const continuation = options.continuation ?? null;
	const values: ThreadDialogValues = { name: continuation?.name ?? '', threadId: options.threadId ?? options.threads?.[0]?.id ?? '', role: options.defaultRole,
		customRole: '', attach: !!options.sceneName, color: continuation?.color ?? null, connectPrevious: false };
	// Recomputed whenever the Thread or Attach changes: either changes which event there is to connect to.
	let lineRow: Setting | null = null, lineToggle: ToggleComponent | null = null;
	const refreshLine = (): void => {
		const choice = values.attach && options.sceneName ? options.lineChoice?.(values.threadId) ?? null : null;
		values.connectPrevious = !!choice?.on;
		if (!lineRow) return;
		lineRow.settingEl.toggle(!!choice);
		if (!choice) return;
		lineRow.setName(choice.next ? 'Connect to the next event' : 'Connect to the previous event').setDesc(choice.event);
		lineToggle?.setValue(values.connectPrevious);
	};
	const modal = new Modal(app);
	const content = modal.contentEl;
	let busy = false;
	let submitButton: ButtonComponent | null = null;
	const run = async (): Promise<void> => {
		if (busy || !submitButton) return;
		const button = submitButton;
		busy = true; button.setDisabled(true);
		try { await submit({ ...values }); modal.close(); }
		catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
		finally { busy = false; button.setDisabled(false); }
	};
	const enter = (input: HTMLInputElement): void => {
		input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void run(); } });
	};
	modal.titleEl.setText(options.title);
	if (continuation) content.createEl('p', { cls: 'setting-item-description', text: `Continues ${continuation.from} in this project.` });
	let first: HTMLElement | null = null;
	if (options.threads) new Setting(content).setName('Thread').addDropdown(dropdown => {
		for (const thread of options.threads!) dropdown.addOption(thread.id, thread.name);
		dropdown.setValue(values.threadId).onChange(value => { values.threadId = value; refreshLine(); });
		first = dropdown.selectEl;
	});
	else new Setting(content).setName('Name').addText(text => {
		text.setPlaceholder('Thread name').setValue(values.name).onChange(value => { values.name = value; });
		first = text.inputEl; enter(text.inputEl);
	});
	// Only a continuation shows Color: it carries the earlier segment's color, which stays editable here.
	if (continuation) {
		const color = new Setting(content).setName('Color').setDesc(values.color ?? 'Default');
		color.addColorPicker(picker => { if (values.color) picker.setValue(values.color);
			picker.onChange(value => { values.color = value; color.setDesc(value); }); });
		color.addExtraButton(button => button.setIcon('x').setTooltip('Use the default thread color').onClick(() => {
			values.color = null; color.setDesc('Default');
		}));
	}
	const custom = new Setting(content).setName('Custom role').addText(text => {
		text.setPlaceholder('Role name').onChange(value => { values.customRole = value; });
		enter(text.inputEl);
	});
	new Setting(content).setName(options.threads ? 'Role' : 'Initial event').addDropdown(dropdown => {
		for (const item of THREAD_ROLES) dropdown.addOption(item.role, item.label);
		dropdown.setValue(values.role).onChange(value => { values.role = value; custom.settingEl.toggle(value === 'custom'); });
	});
	// Keep the Custom role field directly below the role picker.
	content.appendChild(custom.settingEl);
	custom.settingEl.toggle(values.role === 'custom');
	if (options.sceneName) new Setting(content).setName(`Attach to ${options.sceneName}`)
		.addToggle(toggle => toggle.setValue(values.attach).onChange(value => { values.attach = value; refreshLine(); }));
	if (options.sceneName && options.lineChoice) lineRow = new Setting(content)
		.addToggle(toggle => { lineToggle = toggle; toggle.onChange(value => { values.connectPrevious = value; }); });
	refreshLine();
	new Setting(content)
		.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton(button => { submitButton = button; button.setCta().setButtonText(options.submitText).onClick(() => { void run(); }); });
	modal.onClose = () => content.empty();
	modal.open();
	(first as HTMLElement | null)?.focus();
}

export function openThreadCreateModal(app: App, sceneName: string | null,
	create: (values: ThreadDialogValues) => Promise<unknown>, continuation: ThreadContinuation | null = null): void {
	openThreadModal(app, { title: continuation ? 'Continue thread' : 'Create thread', submitText: 'Create', defaultRole: 'introduction',
		sceneName, continuation }, create);
}

/** `lineChoice` names the event a new event of a Thread would also be connected to; without it there is no switch. */
export function openThreadEventModal(app: App, threads: readonly ThreadRecord[], threadId: string | null, sceneName: string | null,
	add: (values: ThreadDialogValues) => Promise<unknown>, lineChoice?: (threadId: string) => ThreadLineChoice | null): void {
	openThreadModal(app, { title: 'Add thread event', submitText: 'Add event', defaultRole: 'clue', sceneName, threads, threadId, lineChoice }, add);
}

/**
 * Edit thread: Name (the note name), Summary, Resolved and Color. PlanningService validates and writes the note.
 * `resolvedBy` explains a Resolved that cannot be unchecked here (a Resolution card on the Canvas).
 */
export function openThreadEditModal(app: App, thread: ThreadRecord, save: (values: ThreadEditInput) => Promise<unknown>,
	resolvedBy: string | null = null, knowledge?: (parent: HTMLElement) => (() => void)): void {
	const values: ThreadEditInput = { name: thread.name, summary: thread.summary, resolved: thread.resolved || !!resolvedBy, color: thread.color };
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
	modal.titleEl.setText('Edit thread');
	let nameInput: HTMLInputElement | null = null;
	new Setting(content).setName('Name').setDesc('Renames the note and updates its cards.').addText(text => {
		text.setValue(values.name).onChange(value => { values.name = value; });
		nameInput = text.inputEl;
		text.inputEl.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void submit(); } });
	});
	new Setting(content).setName('Summary').addTextArea(text => text.setValue(values.summary).onChange(value => { values.summary = value; }));
	new Setting(content).setName('Resolved').setDesc(resolvedBy ?? 'Also set automatically when a Resolution card is connected to a scene or chapter.')
		.addToggle(toggle => toggle.setValue(values.resolved).setDisabled(!!resolvedBy).onChange(value => { values.resolved = value; }));
	// Optional Related knowledge row; its attach search is released with the dialog.
	const releaseKnowledge = knowledge?.(content);
	const color = new Setting(content).setName('Color').setDesc(values.color ?? 'Default');
	color.addColorPicker(picker => { if (values.color) picker.setValue(values.color);
		picker.onChange(value => { values.color = value; color.setDesc(value); }); });
	color.addExtraButton(button => button.setIcon('x').setTooltip('Use the default thread color').onClick(() => {
		values.color = null; color.setDesc('Default');
	}));
	new Setting(content)
		.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton(button => { submitButton = button; button.setCta().setButtonText('Save').onClick(() => { void submit(); }); });
	modal.onClose = () => { releaseKnowledge?.(); content.empty(); };
	modal.open();
	(nameInput as HTMLInputElement | null)?.select();
}

/** Confirms Delete thread: its cards leave the Canvas, its note goes to trash, and its scenes lose their links to it. */
export function openThreadDeleteModal(app: App, name: string, cardCount: number, sceneCount: number, remove: () => Promise<unknown>): void {
	const modal = new Modal(app);
	modal.titleEl.setText('Delete thread');
	modal.titleEl.addClass('mod-warning');
	const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
	modal.contentEl.createEl('p', { text: `Move ${name} to trash?` });
	if (cardCount) modal.contentEl.createEl('p', { text: `Its ${plural(cardCount, 'card')} and their connections are removed from the Planning Canvas`
		+ `${sceneCount ? `, and ${plural(sceneCount, 'scene')} lose ${sceneCount === 1 ? 'its' : 'their'} link to it in saga-scene-threads` : ''}.` });
	let busy = false;
	new Setting(modal.contentEl)
		.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton(button => button.setWarning().setButtonText('Delete thread').onClick(() => {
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
