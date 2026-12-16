import { setIcon } from 'obsidian';

/** Timeline's filter-box pattern for Maps: the box shows only the current choice (so it sizes to it), while the
 *  native select lies invisibly over it and keeps clicks, keyboard, focus restoration and the option list. */
export function mapsSelect(parent: HTMLElement, options: readonly (readonly [string, string])[], value: string, attr: Record<string, string>,
	listen: (select: HTMLSelectElement, run: () => void) => void, icon?: string): HTMLSelectElement {
	const box = parent.createDiv('saga-maps-select');
	if (icon) setIcon(box.createSpan({ cls: 'saga-maps-icon', attr: { 'aria-hidden': 'true' } }), icon);
	const shown = box.createSpan({ cls: 'saga-maps-select-label', attr: { 'aria-hidden': 'true' } });
	setIcon(box.createSpan({ cls: 'saga-maps-select-chevron', attr: { 'aria-hidden': 'true' } }), 'chevrons-up-down');
	const select = box.createEl('select', { cls: 'saga-maps-select-native', attr });
	for (const [option, text] of options) select.createEl('option', { value: option, text });
	select.value = value;
	const sync = () => {
		const text = Array.from(select.querySelectorAll('option')).find(option => option.value === select.value)?.text ?? '';
		shown.setText(text); box.setAttribute('title', attr['aria-label'] ? `${attr['aria-label']}: ${text}` : text);
	};
	sync(); listen(select, sync); return select;
}
