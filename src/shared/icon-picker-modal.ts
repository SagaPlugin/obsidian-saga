import { getIconIds, Modal, setIcon, type App } from 'obsidian';

export interface IconPickerOptions {
	title: string;
	/** Offer only Lucide icons and report them without the `lucide-` prefix. */
	lucideOnly?: boolean;
}

/** Searchable icon grid shared by Binder status icons and Timeline categories. */
export class IconPickerModal extends Modal {
	private search = '';
	constructor(app: App, private selectedIcon: string, private onPick: (icon: string) => Promise<void> | void,
		private options: IconPickerOptions = { title: 'Choose status icon' }) { super(app); }
	onOpen(): void {
		this.titleEl.setText(this.options.title);
		const search = this.contentEl.createEl('input', { cls: 'scene-icon-search', attr: { type: 'search', placeholder: 'Filter icons', 'aria-label': 'Filter icons' } });
		const grid = this.contentEl.createDiv('scene-icon-picker-grid');
		const ids = this.options.lucideOnly
			? getIconIds().filter(id => id.startsWith('lucide-')).map(id => id.slice('lucide-'.length))
			: getIconIds();
		const render = () => {
			grid.empty();
			for (const icon of ids.filter(id => id.includes(this.search.toLowerCase()))) {
				const button = grid.createEl('button', { cls: `scene-icon-picker-option${icon === this.selectedIcon ? ' is-selected' : ''}`, attr: { title: icon, 'aria-label': icon } });
				setIcon(button, icon);
				button.addEventListener('click', () => { void Promise.resolve(this.onPick(icon)).then(() => this.close()); });
			}
		};
		search.addEventListener('input', () => { this.search = search.value; render(); });
		render();
		search.focus();
	}
	onClose(): void { this.contentEl.empty(); }
}
