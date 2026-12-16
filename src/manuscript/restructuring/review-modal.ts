import { Modal, type App } from 'obsidian';
import { bindSearchDropdown, type SearchDropdownBinding } from '../../shared/search-dropdown';
import type { ManuscriptImpact, ManuscriptImpactOption } from './impact';

/**
 * The one conditional review of a restructuring proposal. Read-only until the author confirms:
 * Cancel and Escape resolve null and nothing is written. Choices start at their documented default;
 * an item without a default must be chosen before the named confirm button is enabled.
 */
class RestructuringReviewModal extends Modal {
	private answers = new Map<string, string>();
	private bindings: SearchDropdownBinding[] = [];
	private result: Map<string, string> | null = null;
	constructor(app: App, private heading: string, private intro: string, private impacts: readonly ManuscriptImpact[],
		private confirm: string, previous: ReadonlyMap<string, string>, private changed: boolean, private resolve: (answers: Map<string, string> | null) => void) {
		super(app);
		for (const impact of impacts) {
			const value = previous.get(impact.key) ?? impact.defaultValue;
			if (impact.options && value !== undefined && impact.options.some(option => option.value === value)) this.answers.set(impact.key, value);
		}
	}

	onOpen(): void {
		this.modalEl.addClass('saga-restructuring-review');
		this.titleEl.setText(this.heading);
		const { contentEl } = this;
		if (this.changed) contentEl.createEl('p', { cls: 'saga-restructuring-review-changed', text: 'The manuscript changed since the last review. Check the consequences again.' });
		contentEl.createEl('p', { text: this.intro });
		const groups = new Map<string, ManuscriptImpact[]>();
		for (const impact of this.impacts) groups.set(impact.group, [...groups.get(impact.group) ?? [], impact]);
		let button: HTMLButtonElement | null = null;
		const update = () => { if (button) button.disabled = this.impacts.some(impact => impact.options && !this.answers.has(impact.key)); };
		for (const [group, items] of groups) {
			const section = contentEl.createDiv({ cls: 'saga-restructuring-review-group' });
			const container = items.length > 6
				? (() => { const details = section.createEl('details'); details.createEl('summary', { text: `${group} (${items.length})` }); return details; })()
				: (section.createEl('h4', { text: `${group} (${items.length})` }), section);
			const list = container.createEl('ul');
			for (const impact of items) {
				const row = list.createEl('li');
				row.createEl('strong', { text: impact.subject });
				row.createDiv({ cls: 'saga-restructuring-review-consequence', text: impact.consequence });
				if (!impact.options) continue;
				// Saga's single-choice search field (as Add timeline event's Location): closed until used, titles with
				// their Chapter as a second line, the full path as tooltip. Only the item's own valid choices are listed.
				const options = impact.options;
				const control = row.createDiv('saga-timeline-event-lore-control saga-timeline-event-single saga-restructuring-choice');
				const field = control.createDiv('saga-timeline-event-single-field');
				const input = field.createEl('input', { cls: 'saga-timeline-event-search', type: 'search',
					attr: { placeholder: 'Choose…', 'aria-label': `Choice for ${impact.subject}`, autocomplete: 'off' } });
				const show = (option: ManuscriptImpactOption | undefined) => {
					input.value = option?.label ?? '';
					input.title = option ? option.path ?? option.label : '';
				};
				show(options.find(option => option.value === this.answers.get(impact.key)));
				input.addEventListener('keydown', event => { if (event.key === 'Escape' && input.getAttribute('aria-expanded') === 'true') event.stopPropagation(); });
				input.addEventListener('input', () => {
					const chosen = options.find(option => option.value === this.answers.get(impact.key));
					if (chosen && input.value !== chosen.label) { this.answers.delete(impact.key); update(); }
				});
				this.bindings.push(bindSearchDropdown(control, input, `restructuring-${this.bindings.length}`,
					options.map(option => ({ title: option.label, path: option.path ?? option.label, detail: option.detail, option })),
					candidate => { this.answers.set(impact.key, candidate.option.value); show(candidate.option); update(); }, undefined, true, false));
			}
		}
		const footer = contentEl.createDiv({ cls: 'modal-button-container' });
		footer.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
		button = footer.createEl('button', { cls: 'mod-cta', text: this.confirm });
		button.addEventListener('click', () => { this.result = new Map(this.answers); this.close(); });
		update();
	}

	onClose(): void {
		for (const binding of this.bindings) binding.dispose();
		this.bindings = [];
		this.contentEl.empty();
		this.resolve(this.result);
	}
}

export function reviewRestructuring(app: App, heading: string, intro: string, impacts: readonly ManuscriptImpact[], confirm: string,
	previous: ReadonlyMap<string, string>, changed: boolean): Promise<Map<string, string> | null> {
	return new Promise(resolve => new RestructuringReviewModal(app, heading, intro, impacts, confirm, previous, changed, resolve).open());
}

class RecoveryModal extends Modal {
	private choice: 'complete' | 'rollback' | null = null;
	constructor(app: App, private description: string, private reversing: boolean, private resolve: (choice: 'complete' | 'rollback' | null) => void) { super(app); }
	onOpen(): void {
		this.modalEl.addClass('saga-restructuring-review');
		this.titleEl.setText('Interrupted manuscript restructuring');
		this.contentEl.createEl('p', { text: `“${this.description}” did not finish. Its journal records every change made so far.` });
		this.contentEl.createEl('p', { text: this.reversing
			? 'A rollback had started. Finish the rollback to restore the original manuscript.'
			: 'Roll back to restore the manuscript as it was, or complete the reviewed change. Both check every file first and stop at a conflicting edit.' });
		const footer = this.contentEl.createDiv({ cls: 'modal-button-container' });
		footer.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
		if (!this.reversing) footer.createEl('button', { text: 'Complete restructuring' }).addEventListener('click', () => { this.choice = 'complete'; this.close(); });
		footer.createEl('button', { cls: 'mod-cta', text: 'Roll back' }).addEventListener('click', () => { this.choice = 'rollback'; this.close(); });
	}
	onClose(): void { this.contentEl.empty(); this.resolve(this.choice); }
}

export function chooseRecovery(app: App, description: string, reversing: boolean): Promise<'complete' | 'rollback' | null> {
	return new Promise(resolve => new RecoveryModal(app, description, reversing, resolve).open());
}
