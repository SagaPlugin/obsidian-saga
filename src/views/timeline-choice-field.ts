import { setIcon } from 'obsidian';
import { bindSearchDropdown, type SearchDropdownBinding } from '../shared/search-dropdown';

/** `path` tells same-named choices apart and is searched besides the label; absent, the label alone identifies it. */
export interface TimelineChoice { value: string; label: string; path?: string }

export interface TimelineChoiceFieldOptions {
	/** Distinguishes the list's element ID within the view. */
	key: string;
	/** The field's name, e.g. `Chapter`. */
	name: string;
	/** The choice that clears it, e.g. `All chapters`; the empty field shows it as its placeholder. */
	all: string;
	change: (value: string) => void;
}

/**
 * A toolbar filter of the Timeline and the Knowledge timeline (Chapter, Learner): Saga's search field, the same control as
 * the Plot and filter dialog pickers. The field holds the choice itself, with `×` while one is set and a chevron that
 * opens every choice; the list opens directly below it. Closed until a click, typing or an arrow key.
 */
export class TimelineChoiceField {
	readonly field: HTMLElement;
	private readonly input: HTMLInputElement;
	private readonly clear: HTMLButtonElement;
	private readonly open: HTMLButtonElement;
	private readonly binding: SearchDropdownBinding;
	private choices: readonly TimelineChoice[] = [];
	private value = '';

	constructor(parent: HTMLElement, private readonly options: TimelineChoiceFieldOptions) {
		const { key, name, all } = options, noun = name.toLocaleLowerCase();
		this.field = parent.createDiv({ cls: 'saga-et-choice saga-plot-pov-values' });
		const control = this.field.createDiv({ cls: 'saga-plot-pov-control' });
		this.input = control.createEl('input', { type: 'search', cls: 'saga-plot-control', attr: { placeholder: all, 'aria-label': name, autocomplete: 'off', spellcheck: 'false' } });
		const button = (icon: string, label: string) => {
			const element = control.createEl('button', { cls: 'saga-plot-icon-button saga-plot-quiet-icon', attr: { type: 'button', 'aria-label': label, title: label } });
			setIcon(element, icon);
			return element;
		};
		this.clear = button('x', `Clear ${noun}`);
		this.open = button('chevron-down', `Choose ${noun}`);
		this.clear.addEventListener('click', () => { this.options.change(''); this.input.focus(); });
		this.binding = bindSearchDropdown(this.field, this.input, `timeline-${key}`, () => [{ value: '', label: all }, ...this.choices].map(choice => ({
			title: choice.label, path: choice.path ?? choice.label, value: choice.value,
		})), choice => {
			if (this.value === choice.value) this.restore(); else this.options.change(choice.value);
			this.input.focus();
		}, undefined, { anchor: control }, false, undefined, (shown, total) => `Showing ${shown} of ${total}. Type to narrow.`);
		this.open.addEventListener('click', () => this.binding());
		// Typing replaces the shown choice; leaving without choosing puts it back.
		this.input.addEventListener('click', () => this.input.select());
		this.field.addEventListener('focusout', event => { if (!this.field.contains(event.relatedTarget as Node | null)) this.restore(); });
		this.set([], '');
	}

	/** The present choices and the applied one. Never overwrites what is being typed. */
	set(choices: readonly TimelineChoice[], value: string): void {
		const changed = value !== this.value;
		this.choices = choices; this.value = value;
		this.field.toggleClass('is-active', !!value);
		this.field.setAttribute('title', this.shown || this.options.all);
		this.clear.hidden = !value;
		this.input.disabled = this.open.disabled = !choices.length && !value;
		if (changed || this.input.getAttribute('aria-expanded') !== 'true') this.restore();
		this.binding.refresh();
	}

	dispose(): void { this.binding.dispose(); }

	private get shown(): string { return this.value ? this.choices.find(choice => choice.value === this.value)?.label ?? '' : ''; }
	private restore(): void { this.input.value = this.shown; }
}
