import { Modal, Notice, Setting, type App, type ButtonComponent } from 'obsidian';

/** One earlier entity the user can continue from or connect to. */
export interface SeriesStorylineChoice {
	key: string;
	name: string;
	/** Plotline type or Thread status; may be empty. */
	detail: string;
	color: string | null;
	/** The chain it already belongs to (`Book One → Book Two`), or empty for an unconnected entity. */
	chain: string;
}

export interface SeriesStorylineChooserOptions {
	title: string;
	description: string;
	submitText: string;
	/** Earlier Series projects in Series order, each with its eligible entities. */
	groups: readonly { project: string; choices: readonly SeriesStorylineChoice[] }[];
	/** Connect existing: the local entity to connect, chosen first. */
	local?: { label: string; options: readonly { key: string; name: string }[] };
	/** Dot color for an uncolored entity (Threads use their palette color; Plotlines show a hollow dot). */
	fallbackColor: string | null;
}

/**
 * Continue from earlier project / Connect existing: earlier Series entities grouped by project, one selectable
 * row each (color, name, type or status, existing chain). The service revalidates everything on submit.
 */
export function openSeriesStorylineChooser(app: App, options: SeriesStorylineChooserOptions,
	submit: (choiceKey: string, localKey: string | null) => Promise<unknown> | void): void {
	const modal = new Modal(app);
	const content = modal.contentEl;
	content.addClass('saga-series-storyline-chooser');
	let choice: string | null = null;
	let local: string | null = options.local?.options[0]?.key ?? null;
	let busy = false;
	let submitButton: ButtonComponent | null = null;
	const sync = () => submitButton?.setDisabled(busy || !choice || !!options.local && !local);
	const run = async (): Promise<void> => {
		if (busy || !choice || options.local && !local) return;
		busy = true; sync();
		try { await submit(choice, local); modal.close(); }
		catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
		finally { busy = false; sync(); }
	};
	modal.titleEl.setText(options.title);
	content.createEl('p', { cls: 'setting-item-description', text: options.description });
	if (options.local) new Setting(content).setName(options.local.label).addDropdown(dropdown => {
		for (const option of options.local!.options) dropdown.addOption(option.key, option.name);
		if (local) dropdown.setValue(local);
		dropdown.onChange(value => { local = value; sync(); });
	});
	const list = content.createDiv({ cls: 'saga-series-storyline-list', attr: { role: 'listbox', 'aria-label': options.title } });
	const rows: HTMLElement[] = [];
	for (const group of options.groups) {
		list.createDiv({ cls: 'saga-series-storyline-project', text: group.project });
		for (const item of group.choices) {
			const row = list.createEl('button', { cls: 'saga-series-storyline-choice', attr: { type: 'button', role: 'option', 'aria-selected': 'false',
				title: item.chain ? `${item.name} · ${item.chain}` : item.name } });
			const color = item.color ?? options.fallbackColor;
			const dot = row.createSpan({ cls: `saga-series-storyline-dot${color ? '' : ' is-uncolored'}`, attr: { 'aria-hidden': 'true' } });
			if (color) dot.setCssProps({ '--saga-storyline-color': color });
			row.createSpan({ cls: 'saga-series-storyline-name', text: item.name });
			if (item.detail.trim()) row.createSpan({ cls: 'saga-series-storyline-detail', text: item.detail.trim() });
			if (item.chain) row.createSpan({ cls: 'saga-series-storyline-chain', text: item.chain });
			row.addEventListener('click', () => {
				choice = item.key;
				for (const other of rows) { other.toggleClass('is-selected', other === row); other.setAttr('aria-selected', String(other === row)); }
				sync();
			});
			row.addEventListener('dblclick', () => { void run(); });
			rows.push(row);
		}
	}
	new Setting(content)
		.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton(button => { submitButton = button; button.setCta().setButtonText(options.submitText).onClick(() => { void run(); }); });
	sync();
	modal.onClose = () => content.empty();
	modal.open();
	rows[0]?.focus();
}

/** Confirms Disconnect from Series storyline: only this note's continuity ID is removed. */
export function openSeriesStorylineDisconnectModal(app: App, name: string, noun: string, disconnect: () => Promise<unknown>): void {
	const modal = new Modal(app);
	modal.titleEl.setText('Disconnect storyline');
	modal.contentEl.createEl('p', { text: `Disconnect ${name} from its Series storyline?` });
	modal.contentEl.createEl('p', { cls: 'setting-item-description', text: `The ${noun} stays in this project with its scenes${noun === 'thread' ? ', cards' : ''} `
		+ 'and properties; the other books keep their segments. You can connect it again later.' });
	let busy = false;
	new Setting(modal.contentEl)
		.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton(button => button.setCta().setButtonText('Disconnect').onClick(() => {
			if (busy) return;
			busy = true; button.setDisabled(true);
			disconnect().then(() => modal.close(), error => {
				new Notice(error instanceof Error ? error.message : String(error));
				busy = false; button.setDisabled(false);
			});
		}));
	modal.onClose = () => modal.contentEl.empty();
	modal.open();
}
