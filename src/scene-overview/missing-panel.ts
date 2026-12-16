import { setIcon } from 'obsidian';
import { isDomInstance } from '../shared/dom-instance';

export interface MissingPanelOptions {
	/** "Show only scenes missing" */
	title: string;
	items: readonly { key: string; label: string; icon: string }[];
	checked(key: string): boolean;
	toggle(key: string, missing: boolean): void;
	clear(): void;
	/** Whether anything is checked, for **Clear**. */
	active(): boolean;
	closed(): void;
}

/**
 * The overviews' **Missing** panel under its button: one checkbox per column; a checked one shows only rows with no value
 * there. It applies at once and closes on an outside press, Escape or a second press. Returns its close function.
 */
export function openMissingPanel(host: HTMLElement, button: HTMLElement, options: MissingPanelOptions): () => void {
	const panel = host.createDiv({ cls: 'saga-so-filter-panel', attr: { role: 'dialog', 'aria-label': 'Missing values', tabindex: '-1' } });
	button.setAttribute('aria-expanded', 'true');
	const doc = panel.ownerDocument;
	const outside = (event: MouseEvent) => { if (isDomInstance(event.target, Node) && !host.contains(event.target)) close(); };
	const close = () => {
		doc.removeEventListener('mousedown', outside, true);
		panel.remove();
		button.setAttribute('aria-expanded', 'false');
		options.closed();
	};
	doc.addEventListener('mousedown', outside, true);
	panel.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); button.focus(); } });
	const render = () => {
		panel.empty();
		panel.createDiv({ cls: 'saga-so-filter-title', text: options.title });
		const list = panel.createDiv({ cls: 'saga-so-missing-list' });
		for (const entry of options.items) {
			const item = list.createEl('label', { cls: 'saga-so-missing-item' });
			const box = item.createEl('input', { type: 'checkbox' });
			box.checked = options.checked(entry.key);
			setIcon(item.createSpan({ cls: 'saga-so-missing-icon', attr: { 'aria-hidden': 'true' } }), entry.icon);
			item.createSpan({ text: entry.label });
			box.addEventListener('change', () => { options.toggle(entry.key, box.checked); clear.disabled = !options.active(); });
		}
		const clear = panel.createDiv({ cls: 'saga-so-filter-footer' }).createEl('button', { text: 'Clear', attr: { type: 'button' } });
		clear.disabled = !options.active();
		clear.addEventListener('click', () => { options.clear(); render(); });
	};
	render();
	panel.focus();
	return close;
}
