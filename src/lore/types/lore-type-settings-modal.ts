import { Modal, Notice, Setting, setIcon, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import { associatedPropertyText, loreAssociatedPropertiesFor, type LoreAssociatedProperty } from './lore-associated-properties';

export interface LoreTypeSettingsOwner { kind: 'project' | 'series'; id: string; }

/**
 * Per-Lore-type settings (Settings → Lore types → gear). V1 configures the type's associated single-choice
 * properties. Every change is persisted immediately on the catalog that owns the type; YAML keys are shown
 * read-only because they are assigned once and never change with the label.
 */
export class LoreTypeSettingsModal extends Modal {
	private busy = false;
	private focusTarget: string | null = null;

	constructor(app: App, private plugin: SagaPlugin, private owner: LoreTypeSettingsOwner, private loreType: string) { super(app); }

	onOpen(): void {
		this.modalEl.addClass('saga-lore-type-settings-modal');
		this.titleEl.setText(`${this.loreType} settings`);
		this.render();
	}

	onClose(): void { this.contentEl.empty(); }

	private properties(): readonly LoreAssociatedProperty[] | null {
		const record = this.owner.kind === 'project'
			? this.plugin.settings.projects.find(item => item.id === this.owner.id)
			: this.plugin.settings.series.find(item => item.id === this.owner.id);
		return record ? loreAssociatedPropertiesFor(record.loreAssociatedProperties, this.loreType) : null;
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const properties = this.properties();
		if (!properties) { contentEl.createEl('p', { text: 'This lore type’s owner no longer exists.' }); return; }
		contentEl.createEl('p', { cls: 'setting-item-description', text: `Associated properties appear in the Lore header of ${this.loreType} notes. `
			+ 'Renaming, removing a property, or removing a choice never changes existing notes.' });
		let name = this.loreType;
		new Setting(contentEl).setName('Type name').setDesc('Rename retains semantic identity, former note labels and properties.')
			.addText(text => text.setValue(name).onChange(value => { name = value; }))
			.addButton(button => button.setButtonText('Rename').setDisabled(this.busy).onClick(async () => {
				try { await this.plugin.renameLoreType(this.owner, this.loreType, name); this.loreType = name.normalize('NFKC').trim().replace(/\s+/gu, ' '); this.titleEl.setText(`${this.loreType} settings`); this.render(); }
				catch (error) { new Notice(error instanceof Error ? error.message : 'Rename failed.'); }
			}));
		const list = contentEl.createDiv('saga-lore-associated-list');
		properties.forEach((property, index) => this.renderProperty(list, properties, property, index));
		if (!properties.length) list.createEl('p', { cls: 'setting-item-description', text: 'No associated properties.' });
		let entered = '';
		const add = new Setting(contentEl).setName('Add property').setDesc('Single choice. Its YAML key is created from this label.');
		add.settingEl.addClass('saga-lore-associated-add');
		const submit = async () => {
			const label = associatedPropertyText(entered);
			if (!label) { new Notice('Property label cannot be empty.'); return; }
			if (properties.some(item => item.label.toLocaleLowerCase() === label.toLocaleLowerCase())) {
				new Notice('That property is already configured.'); return;
			}
			// Continue with the new property's choices.
			this.focusTarget = 'add-choice:';
			await this.save([...properties, { key: '', label, choices: [] }], 'Could not add property.');
		};
		add.addText(text => {
			text.inputEl.autocomplete = 'off';
			text.inputEl.dataset.sagaFocus = 'add-property';
			text.setPlaceholder('Property label').onChange(value => { entered = value; });
			text.inputEl.addEventListener('keydown', event => {
				if (event.key !== 'Enter') return;
				event.preventDefault(); void submit();
			});
		}).addButton(button => button.setButtonText('').setIcon('plus').setTooltip('Add property').onClick(submit));
		this.restoreFocus();
	}

	private renderProperty(parent: HTMLElement, properties: readonly LoreAssociatedProperty[],
		property: LoreAssociatedProperty, index: number): void {
		const card = parent.createDiv('saga-lore-type-settings saga-lore-associated-card');
		const replace = (next: LoreAssociatedProperty | null) => {
			const list = [...properties];
			if (next) list[index] = next; else list.splice(index, 1);
			return list;
		};
		const heading = new Setting(card).setName('Label').setDesc(`YAML key: ${property.key}`);
		heading.settingEl.addClass('saga-lore-associated-heading');
		heading.addText(text => {
			text.setValue(property.label);
			text.inputEl.setAttribute('aria-label', 'Property label');
			text.inputEl.addEventListener('change', () => {
				const label = associatedPropertyText(text.getValue());
				if (!label || label === property.label) { text.setValue(property.label); return; }
				if (properties.some((item, other) => other !== index && item.label.toLocaleLowerCase() === label.toLocaleLowerCase())) {
					new Notice('That property is already configured.'); text.setValue(property.label); return;
				}
				// The key is carried over unchanged: relabelling never migrates YAML.
				void this.save(replace({ ...property, label }), 'Could not rename property.');
			});
		});
		const remove = heading.controlEl.createEl('button', { cls: 'saga-lore-type-remove clickable-icon',
			attr: { type: 'button', title: `Remove ${property.label}`, 'aria-label': `Remove property ${property.label}` } });
		setIcon(remove, 'x');
		remove.addEventListener('click', () => { void this.save(replace(null), 'Could not remove property.'); });

		const choices = card.createDiv('saga-lore-type-list');
		for (const choice of property.choices) {
			const item = choices.createDiv('saga-lore-type-item');
			item.createSpan({ text: choice, attr: { title: choice } });
			const removeChoice = item.createEl('button', { cls: 'saga-lore-type-remove clickable-icon',
				attr: { type: 'button', title: `Remove ${choice}`, 'aria-label': `Remove choice ${choice}` } });
			setIcon(removeChoice, 'x');
			removeChoice.addEventListener('click', () => {
				void this.save(replace({ ...property, choices: property.choices.filter(value => value !== choice) }), 'Could not remove choice.');
			});
		}
		let entered = '';
		const focusKey = `add-choice:${property.key}`;
		const add = new Setting(card).setName('Add choice');
		add.settingEl.addClass('saga-lore-type-add');
		const submit = async () => {
			const choice = associatedPropertyText(entered);
			if (!choice) { new Notice('Choice cannot be empty.'); return; }
			if (property.choices.some(value => value.toLocaleLowerCase() === choice.toLocaleLowerCase())) {
				new Notice('That choice is already configured.'); return;
			}
			this.focusTarget = focusKey;
			await this.save(replace({ ...property, choices: [...property.choices, choice] }), 'Could not add choice.');
		};
		add.addText(text => {
			text.inputEl.autocomplete = 'off';
			text.inputEl.dataset.sagaFocus = focusKey;
			text.setPlaceholder('Choice').onChange(value => { entered = value; });
			text.inputEl.addEventListener('keydown', event => {
				if (event.key !== 'Enter') return;
				event.preventDefault(); void submit();
			});
		}).addButton(button => button.setButtonText('').setIcon('plus').setTooltip('Add choice').onClick(submit));
	}

	private async save(properties: LoreAssociatedProperty[], failure: string): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try { await this.plugin.updateLoreAssociatedProperties(this.owner, this.loreType, properties); }
		catch (error) { new Notice(error instanceof Error ? error.message : failure); }
		finally { this.busy = false; }
		this.render();
	}

	private restoreFocus(): void {
		const target = this.focusTarget;
		this.focusTarget = null;
		if (!target) return;
		const inputs = Array.from(this.contentEl.querySelectorAll<HTMLInputElement>('input[data-saga-focus]'));
		const match = target === 'add-choice:' ? inputs.filter(input => input.dataset.sagaFocus?.startsWith(target)).pop()
			: inputs.find(input => input.dataset.sagaFocus === target);
		match?.focus();
	}
}
