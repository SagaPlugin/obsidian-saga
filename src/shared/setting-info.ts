import { setIcon, setTooltip, type Setting } from 'obsidian';

/** Hover delay before an info tooltip opens, so moving the pointer across Settings does not flash tooltips. */
export const SETTING_INFO_DELAY_MS = 400;

/**
 * Shows a Settings row's explanatory text behind a small "i" icon after its name instead of as a description.
 * Hovering the icon opens Obsidian's tooltip with the text after a short delay; the text is also the icon's
 * accessible label, and the icon is keyboard-focusable. Text that reports the row's current value or a problem
 * to fix stays a visible description instead. Call after `setName()`, which replaces the name's contents.
 * Calling again updates the text; empty text removes the icon.
 */
export function setSettingInfo(setting: Setting, text: string): Setting {
	let icon = setting.nameEl.querySelector<HTMLElement>('.saga-setting-info');
	if (!text) {
		icon?.remove();
		return setting;
	}
	if (!icon) {
		// The icon shares a no-wrap span with the name's last word, so a narrow row wraps the name with the icon
		// instead of leaving the icon alone on a new line.
		const name = setting.nameEl.textContent ?? '';
		const split = Math.max(0, name.search(/\S+\s*$/u));
		setting.nameEl.empty();
		if (split) setting.nameEl.appendText(name.slice(0, split));
		const tail = setting.nameEl.createSpan({ cls: 'saga-setting-info-tail', text: name.slice(split).trimEnd() });
		icon = tail.createSpan({ cls: 'saga-setting-info', attr: { tabindex: '0', role: 'img' } });
		setIcon(icon, 'info');
	}
	setTooltip(icon, text, { delay: SETTING_INFO_DELAY_MS, placement: 'top' });
	return setting;
}

/** The same "i" icon for explanatory text in a panel: keyboard-focusable, labelled and shown after the same delay. */
export function createInfoIcon(parent: HTMLElement, text: string): HTMLElement {
	const icon = parent.createSpan({ cls: 'saga-setting-info', attr: { tabindex: '0', role: 'img', 'aria-label': text } });
	setIcon(icon, 'info');
	setTooltip(icon, text, { delay: SETTING_INFO_DELAY_MS, placement: 'top' });
	// Inside a disclosure summary or a clickable card, reading the help never toggles or navigates.
	icon.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
	return icon;
}
