import { Modal, Notice, setIcon, Setting, type App } from 'obsidian';
import { IconPickerModal } from '../shared/icon-picker-modal';
import {
	DEFAULT_TIMELINE_CATEGORY_ICON,
	normalizeTimelineCategoryColor,
	timelineCategoryName,
	type TimelineCategory,
	type TimelineCategoryInput,
} from './timeline-categories';

/** Swatch color shown in the color field while no category color is set (the field itself stays "unset"). */
const UNSET_SWATCH = '#808080';

/** Category icon, tinted with the category color when it has one; otherwise it keeps the theme's muted color. */
export function renderTimelineCategoryIcon(parent: HTMLElement, category: Pick<TimelineCategory, 'icon' | 'color'>): HTMLElement {
	const icon = parent.createSpan({ cls: 'saga-timeline-category-icon', attr: { 'aria-hidden': 'true' } });
	setIcon(icon, category.icon || DEFAULT_TIMELINE_CATEGORY_ICON);
	if (category.color) {
		icon.addClass('has-color');
		icon.style.setProperty('--saga-timeline-category-color', category.color);
	}
	return icon;
}

/**
 * Compact Name / Icon / Color dialog for creating or editing a Timeline category. `save` persists the change;
 * the dialog closes only after it succeeds. Color is optional; clearing it restores neutral theme styling.
 */
export class TimelineCategoryModal extends Modal {
	private name: string;
	private icon: string;
	private color: string | null;
	private busy = false;

	constructor(app: App, private mode: 'create' | 'edit', initial: Partial<TimelineCategoryInput>,
		private save: (input: TimelineCategoryInput) => Promise<unknown>) {
		super(app);
		this.name = initial.name ?? '';
		this.icon = initial.icon || DEFAULT_TIMELINE_CATEGORY_ICON;
		this.color = normalizeTimelineCategoryColor(initial.color) ?? null;
	}

	onOpen(): void {
		this.modalEl.addClass('saga-timeline-category-modal');
		this.titleEl.setText(this.mode === 'create' ? 'New timeline category' : 'Edit timeline category');
		const { contentEl } = this;
		let nameInput: HTMLInputElement | null = null;
		new Setting(contentEl).setName('Name').addText(text => {
			nameInput = text.inputEl;
			text.inputEl.autocomplete = 'off';
			text.setPlaceholder('Category name').setValue(this.name).onChange(value => { this.name = value; });
			text.inputEl.addEventListener('keydown', event => {
				if (event.key === 'Enter') { event.preventDefault(); void this.submit(); }
			});
		});
		const iconSetting = new Setting(contentEl).setName('Icon').setDesc('Lucide icon.');
		const iconButton = iconSetting.controlEl.createEl('button', { cls: 'saga-timeline-category-icon-button',
			attr: { type: 'button', 'aria-label': 'Choose icon', title: 'Choose icon' } });
		const renderIcon = () => {
			iconButton.empty();
			const glyph = iconButton.createSpan({ cls: 'saga-timeline-category-icon-glyph', attr: { 'aria-hidden': 'true' } });
			setIcon(glyph, this.icon);
			iconButton.createSpan({ cls: 'saga-timeline-category-icon-name', text: this.icon });
		};
		renderIcon();
		iconButton.addEventListener('click', () => new IconPickerModal(this.app, this.icon, icon => { this.icon = icon; renderIcon(); },
			{ title: 'Choose category icon', lucideOnly: true }).open());
		const colorSetting = new Setting(contentEl).setName('Color');
		const describeColor = () => colorSetting.setDesc(this.color ? `Identity color ${this.color}.` : 'Optional. Unset uses neutral theme styling.');
		describeColor();
		let clear: { setDisabled(disabled: boolean): unknown } | null = null;
		colorSetting.addColorPicker(picker => {
			picker.setValue(this.color ?? UNSET_SWATCH).onChange(value => {
				this.color = normalizeTimelineCategoryColor(value) ?? null;
				colorSetting.settingEl.toggleClass('is-unset', !this.color);
				clear?.setDisabled(!this.color);
				describeColor();
			});
		});
		colorSetting.settingEl.addClass('saga-timeline-category-color');
		colorSetting.settingEl.toggleClass('is-unset', !this.color);
		colorSetting.addExtraButton(button => {
			clear = button;
			button.setIcon('x').setTooltip('Clear color').setDisabled(!this.color).onClick(() => {
				this.color = null;
				colorSetting.settingEl.addClass('is-unset');
				button.setDisabled(true);
				describeColor();
			});
		});
		new Setting(contentEl)
			.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(button => button.setCta().setButtonText(this.mode === 'create' ? 'Create category' : 'Save').onClick(() => { void this.submit(); }));
		window.setTimeout(() => nameInput?.focus(), 0);
	}

	onClose(): void { this.contentEl.empty(); }

	private async submit(): Promise<void> {
		if (this.busy) return;
		const name = timelineCategoryName(this.name);
		if (!name) { new Notice('Category name cannot be empty.'); return; }
		this.busy = true;
		try {
			await this.save({ name, icon: this.icon, color: this.color });
			this.close();
		} catch (error) {
			new Notice(error instanceof Error ? error.message : 'Could not save the Timeline category.');
		} finally {
			this.busy = false;
		}
	}
}

/**
 * Confirms deleting a category that events use. Event notes are never rewritten: they keep the category ID,
 * which then reads as an unresolved category until the user picks another.
 */
export function openTimelineCategoryDeleteModal(app: App, name: string, eventCount: number, remove: () => Promise<unknown>): void {
	const modal = new Modal(app);
	modal.titleEl.setText('Delete timeline category');
	modal.titleEl.addClass('mod-warning');
	modal.contentEl.createEl('p', { text: `${eventCount} timeline event${eventCount === 1 ? ' uses' : 's use'} ${name}.` });
	modal.contentEl.createEl('p', { text: 'Those events are not changed: they keep the category reference, which shows as an '
		+ 'unknown category until you choose another.' });
	let busy = false;
	new Setting(modal.contentEl)
		.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton(button => button.setWarning().setButtonText('Delete category').onClick(() => {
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
