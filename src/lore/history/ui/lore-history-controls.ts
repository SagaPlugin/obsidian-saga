import { setIcon } from 'obsidian';
import { historyKeys, requireHistory, validateItemValue, type HistoryItem, type ItemValue } from '../lore-history-model';

export function historyButton(parent: HTMLElement, text: string, action: () => void | Promise<void>, error: (error: unknown) => void): HTMLButtonElement {
	const button = parent.createEl('button', { text });
	button.addClass('saga-maps-button'); button.setAttribute('aria-label', text);
	button.addEventListener('click', () => { if (button.disabled) return; button.disabled = true; void Promise.resolve().then(action).catch(error).finally(() => { button.disabled = false; }); });
	return button;
}
export function historyIconButton(parent: HTMLElement, icon: string, label: string, action: () => void | Promise<void>, error: (error: unknown) => void): HTMLButtonElement {
	const button = historyButton(parent, label, action, error); button.empty(); button.removeClass('saga-maps-button'); button.addClass('clickable-icon', 'saga-plot-icon-button', 'saga-plot-quiet-icon'); button.title = label; setIcon(button, icon); return button;
}
export function historySelect<T>(parent: HTMLElement, label: string, choices: { label: string; value: T }[]): { element: HTMLSelectElement; value(): T } {
	const row = parent.createEl('label', { cls: 'saga-history-control' }); row.createSpan({ text: label });
	const element = row.createEl('select', { attr: { 'aria-label': label } });
	choices.forEach((choice, index) => element.createEl('option', { text: choice.label, value: String(index) })); element.value = '0';
	return { element, value: () => { const choice = choices[Number(element.value)]; requireHistory(choice, `Choose ${label}.`); return choice.value; } };
}
export interface HistoryValueDraft { presence: 'present' | 'absent' | 'null'; text: string; checked: boolean; entries: string[]; }
export function validateHistoryValueDraft(value: unknown): asserts value is HistoryValueDraft {
	historyKeys(value, ['presence', 'text', 'checked', 'entries']);
	requireHistory(['present', 'absent', 'null'].includes(String(value.presence)) && typeof value.text === 'string' && typeof value.checked === 'boolean'
		&& Array.isArray(value.entries) && value.entries.every(entry => typeof entry === 'string'), 'Malformed retained value editor.');
}
export function historyValueDraft(value: ItemValue): HistoryValueDraft {
	return { presence: value.presence === 'absent' ? 'absent' : value.value === null ? 'null' : 'present', text: value.presence === 'present' && value.value !== null && !Array.isArray(value.value) ? String(value.value) : '', checked: value.presence === 'present' && value.value === true, entries: value.presence === 'present' && Array.isArray(value.value) ? [...value.value] : [] };
}
export function historyDraftValue(item: HistoryItem, draft: HistoryValueDraft): ItemValue {
	const type = item.kind === 'section' ? 'markdown' : item.valueType;
	if (type === 'number' && draft.presence === 'present') requireHistory(draft.text.trim() !== '', 'Enter a number, or explicitly choose Null / Absent.');
	const value: ItemValue = draft.presence === 'absent' ? { presence: 'absent' } : { presence: 'present', type, value: draft.presence === 'null' ? null : type === 'number' ? Number(draft.text) : type === 'checkbox' ? draft.checked : type === 'list' || type === 'tags' ? [...draft.entries] : draft.text };
	validateItemValue(value, type); return value;
}
export function historyValueControl(parent: HTMLElement, item: HistoryItem, draft: HistoryValueDraft, changed: () => void, showPresence = true): void {
	const type = item.kind === 'section' ? 'markdown' : item.valueType;
	const edited = () => { if (!showPresence) draft.presence = type === 'number' && !draft.text.trim() ? 'null' : 'present'; changed(); };
	const fields = parent.createDiv('saga-history-value-fields'); fields.hidden = showPresence && draft.presence !== 'present';
	if (showPresence) {
		const presence = historySelect(parent, 'Value presence', [{ label: 'Present', value: 'present' as const }, { label: 'Absent', value: 'absent' as const }, ...(type === 'markdown' ? [] : [{ label: 'Null', value: 'null' as const }])]);
		presence.element.value = draft.presence === 'absent' ? '1' : draft.presence === 'null' ? '2' : '0';
		presence.element.addEventListener('change', () => { draft.presence = presence.value(); fields.hidden = draft.presence !== 'present'; changed(); });
		parent.appendChild(fields);
	}
	if (type === 'checkbox') {
		const label = fields.createEl('label'); const input = label.createEl('input', { type: 'checkbox' }); label.createSpan({ text: 'Checked' }); input.checked = draft.checked;
		input.addEventListener('change', () => { draft.checked = input.checked; edited(); });
	} else if (type === 'list' || type === 'tags') {
		const entries = fields.createDiv();
		const draw = () => {
			entries.empty(); draft.entries.forEach((value, index) => {
				const row = entries.createDiv('saga-history-list-row'), input = row.createEl('input', { type: 'text', attr: { 'aria-label': `Item ${index + 1}` } }); input.value = value;
				input.addEventListener('input', () => { draft.entries[index] = input.value; edited(); });
				const remove = row.createEl('button', { text: 'Remove', attr: { 'aria-label': `Remove item ${index + 1}` } }); remove.addEventListener('click', () => { draft.entries.splice(index, 1); edited(); draw(); });
			});
		}; draw(); const add = fields.createEl('button', { text: 'Add item' }); add.addEventListener('click', () => { draft.entries.push(''); edited(); draw(); entries.querySelectorAll('input').item(draft.entries.length - 1)?.focus(); });
	} else {
		const input = type === 'number' || type === 'date' ? fields.createEl('input', { type: type === 'number' ? 'number' : 'date', attr: { 'aria-label': 'Historical value', ...(type === 'number' ? { step: 'any' } : {}) } })
			: fields.createEl('textarea', { attr: { rows: type === 'markdown' ? '12' : '3', 'aria-label': type === 'markdown' ? 'Historical Markdown' : `Historical ${type}` } });
		input.value = draft.text; input.addEventListener('input', () => { draft.text = input.value; edited(); });
		if (type === 'datetime') fields.createEl('p', { cls: 'setting-item-description', text: 'Keep the original precision and timezone.' });
	}
}
