import { Setting, setIcon } from 'obsidian';
import { isDomInstance } from '../../shared/dom-instance';

/**
 * Building blocks that give the calendar dialogs the same look as Saga's Settings cards: icon row cards
 * (`saga-project-row-card`), bounded list cards (`saga-lore-type-settings`) with bordered field rows and list items,
 * and a native button row. Also keeps scroll position and focus when a part of a dialog is rebuilt.
 */

export function addRowIcon(setting: Setting, icon: string): void {
	setting.settingEl.addClass('saga-settings-icon-row');
	const holder = setting.settingEl.createDiv({ cls: 'saga-settings-row-icon' });
	holder.setAttribute('aria-hidden', 'true');
	setIcon(holder, icon);
	setting.settingEl.prepend(holder);
}

/** A Settings-style card body; rows and section cards are its direct children. */
export function dialogBody(parent: HTMLElement): HTMLElement {
	return parent.createDiv('saga-project-settings-body saga-calendar-dialog-body');
}

/** One Settings row card: icon, name and description, then its controls. */
export function rowCard(body: HTMLElement, name: string, description: string, icon: string): Setting {
	const setting = new Setting(body).setName(name);
	if (description) setting.setDesc(description);
	setting.settingEl.addClass('saga-project-row-card');
	addRowIcon(setting, icon);
	return setting;
}

/** A bounded section card with an icon heading (headings carry no controls). */
export function sectionCard(parent: HTMLElement, title: string, description: string, icon: string, extraClass = ''): HTMLElement {
	const card = parent.createDiv(`saga-lore-type-settings saga-calendar-section ${extraClass}`.trim());
	const heading = new Setting(card).setName(title);
	if (description) heading.setDesc(description);
	heading.settingEl.addClass('saga-lore-type-heading');
	addRowIcon(heading, icon);
	return card;
}

/** A bordered row inside a section card: label (and description) on the left, controls on the right. */
export function fieldRow(card: HTMLElement, name: string, description = ''): Setting {
	const setting = new Setting(card).setName(name);
	if (description) setting.setDesc(description);
	setting.settingEl.addClass('saga-calendar-field');
	return setting;
}

/** A list of bordered items, as in the Lore-type and category lists. */
export function itemList(card: HTMLElement): HTMLElement {
	return card.createDiv('saga-lore-type-list saga-calendar-list');
}

export function listItem(list: HTMLElement): HTMLElement {
	return list.createDiv('saga-lore-type-item saga-calendar-entry');
}

export function itemInput(item: HTMLElement, value: string, placeholder: string, label: string, focusKey: string, onInput: (value: string) => void, narrow = false): HTMLInputElement {
	const input = item.createEl('input', { type: 'text', cls: narrow ? 'saga-calendar-number' : 'saga-calendar-text', attr: { placeholder, 'aria-label': label, 'data-calendar-focus': focusKey } });
	input.value = value;
	input.addEventListener('input', () => onInput(input.value));
	return input;
}

export function itemButton(item: HTMLElement, icon: string, label: string, focusKey: string, onClick: () => void, remove = false): HTMLButtonElement {
	const button = item.createEl('button', { cls: `${remove ? 'saga-lore-type-remove' : 'saga-lore-type-configure'} clickable-icon`,
		attr: { type: 'button', title: label, 'aria-label': label, 'data-calendar-focus': focusKey } });
	setIcon(button, icon);
	button.addEventListener('click', onClick);
	return button;
}

/** A right-aligned add button under a list, like the Settings add rows. */
export function addButtonRow(card: HTMLElement, text: string, focusKey: string, onClick: () => void): void {
	const setting = new Setting(card);
	setting.settingEl.addClass('saga-calendar-add');
	setting.addButton(button => {
		button.setButtonText(text).setIcon('plus').onClick(onClick);
		button.buttonEl.setAttribute('data-calendar-focus', focusKey);
	});
}

/** Native modal button row (Cancel, primary action). */
export function modalButtons(parent: HTMLElement): HTMLElement {
	return parent.createDiv('modal-button-container');
}

/**
 * Runs a rebuild without moving the view: restores the scroll position of the dialog's scrolling elements and puts
 * focus back on the same control (by its `data-calendar-focus` key), or on `focusKey` when given.
 */
export function keepPlace(roots: readonly HTMLElement[], rebuild: () => void, focusKey?: string): void {
	const scrolled = roots.map(element => [element, element.scrollTop] as const);
	const active = isDomInstance(activeDocument.activeElement, HTMLElement) ? activeDocument.activeElement.getAttribute('data-calendar-focus') : null;
	rebuild();
	for (const [element, top] of scrolled) element.scrollTop = top;
	const key = focusKey ?? active;
	if (!key) return;
	const target = roots.map(root => root.querySelector<HTMLElement>(`[data-calendar-focus="${CSS.escape(key)}"]`)).find(Boolean);
	target?.focus({ preventScroll: true });
}
