import { MANUSCRIPT_GOAL_MAX, manuscriptGoal } from '../core/manuscript-goals';
import { Modal, Notice, setIcon, type App } from 'obsidian';
import { bindSearchDropdown, type SearchDropdownBinding, type SearchDropdownIcon } from '../shared/search-dropdown';
import type { NarrativeLensChoice } from '../binder/narrative-lens-controller';
import { SCENE_TENSION_MAX, SCENE_WORD_GOAL_MAX, sceneTension, sceneWordGoal } from '../planning/scenes/planning-scene-fields';
import { sceneCount, type SceneOverviewListMode, type SceneOverviewPovMode, type SceneOverviewSceneValues, type SceneOverviewStatusMode } from './scene-overview';
import type { SceneOverviewEdit, SceneOverviewLoreField, SceneOverviewResult, SceneOverviewSource } from './scene-overview-source';
import { confirmAction } from '../shared/confirm-action';
import { missingSuggestedPasses, revisionMarkRefusal, type EffectivePass, type ResolvedScene, type RevisionOwnerKind, type RevisionState } from './revision';
import type { RevisionService } from './revision-service';

/** Which toolbar dialog: POV, a lore assignment field (Characters, Locations, Lore), Plotlines or Binder status. */
export type SceneOverviewDialogKind = 'pov' | 'characters' | 'locations' | 'lore' | 'plotlines' | 'status';

type Mode = SceneOverviewPovMode | SceneOverviewListMode | SceneOverviewStatusMode;

const MODES: Record<'pov' | 'list' | 'status', readonly { value: Mode; label: string }[]> = {
	pov: [{ value: 'fill', label: 'Fill missing' }, { value: 'set', label: 'Set' }, { value: 'clear', label: 'Clear' }],
	list: [{ value: 'add', label: 'Add' }, { value: 'remove', label: 'Remove' }, { value: 'replace', label: 'Replace' }],
	status: [{ value: 'apply', label: 'Apply' }, { value: 'remove', label: 'Remove' }],
};

const TITLES: Record<SceneOverviewDialogKind, string> = {
	pov: 'Edit POV character', characters: 'Edit characters', locations: 'Edit locations', lore: 'Edit lore',
	plotlines: 'Edit plotlines', status: 'Edit Binder statuses',
};

/**
 * One focused editing dialog for the selected scenes. It edits a draft (mode and values), shows the selected and
 * affected scene counts and the consequence before anything is written, then applies through the source and
 * reports partial failures in place. `done` runs after any write, so the view can refresh.
 */
export class SceneOverviewEditModal extends Modal {
	private mode: Mode;
	private values: string[] = [];
	private field: SceneOverviewLoreField | null;
	private readonly loreFields: SceneOverviewLoreField[];
	private busy = false;
	private finished = false;
	private dropdown: SearchDropdownBinding | null = null;
	private body!: HTMLElement;
	private summary!: HTMLElement;
	private applyButton!: HTMLButtonElement;
	private cancelButton!: HTMLButtonElement;

	constructor(app: App, private readonly source: SceneOverviewSource, private readonly kind: SceneOverviewDialogKind,
		private readonly scenes: readonly string[], private readonly done: (result: SceneOverviewResult) => void) {
		super(app);
		// POV opens on Fill missing while any selected scene lacks one, otherwise on Set.
		this.mode = kind === 'pov' && scenes.length > 0 && scenes.every(path => source.values(path).pov !== null) ? 'set' : this.modes()[0]!.value;
		this.loreFields = kind === 'lore' ? source.loreTypeFields() : [];
		this.field = kind === 'characters' ? source.characterField() : kind === 'locations' ? source.locationField() : this.loreFields[0] ?? null;
	}

	onOpen(): void {
		this.modalEl.addClass('saga-scene-overview-modal');
		this.titleEl.setText(TITLES[this.kind]);
		const { contentEl } = this;
		contentEl.createEl('p', { cls: 'saga-so-modal-scope', text: `${sceneCount(this.scenes.length)} selected` });
		if (this.kind === 'lore') this.loreTypeControl(contentEl);
		this.modeControl(contentEl);
		this.body = contentEl.createDiv('saga-so-modal-body');
		this.summary = contentEl.createDiv({ cls: 'saga-so-modal-summary', attr: { 'aria-live': 'polite' } });
		const footer = contentEl.createDiv('modal-button-container');
		this.cancelButton = footer.createEl('button', { text: 'Cancel', attr: { type: 'button' } });
		this.cancelButton.addEventListener('click', () => this.close());
		this.applyButton = footer.createEl('button', { cls: 'mod-cta', text: 'Apply', attr: { type: 'button' } });
		this.applyButton.addEventListener('click', () => { void this.apply(); });
		this.renderBody();
		// Focus the dialog, not a field, so no list opens until the writer acts.
		this.modalEl.setAttribute('tabindex', '-1');
		this.modalEl.focus();
	}

	onClose(): void {
		this.dropdown?.dispose();
		this.dropdown = null;
		this.contentEl.empty();
	}

	private modes(): readonly { value: Mode; label: string }[] {
		return this.kind === 'pov' ? MODES.pov : this.kind === 'status' ? MODES.status : MODES.list;
	}

	private loreTypeControl(parent: HTMLElement): void {
		const row = parent.createDiv('saga-so-modal-row');
		row.createSpan({ cls: 'saga-so-modal-label', text: 'Lore type' });
		if (!this.loreFields.length) { row.createSpan({ cls: 'saga-so-muted', text: 'No lore types' }); return; }
		const select = row.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Lore type' } });
		for (const field of this.loreFields) select.createEl('option', { text: field.label, attr: { value: field.property } });
		select.addEventListener('change', () => {
			this.field = this.loreFields.find(field => field.property === select.value) ?? null;
			this.values = [];
			this.renderBody();
		});
	}

	private modeControl(parent: HTMLElement): void {
		const row = parent.createDiv('saga-so-modal-row');
		row.createSpan({ cls: 'saga-so-modal-label', text: 'Change' });
		const group = row.createDiv({ cls: 'saga-so-segmented', attr: { role: 'radiogroup', 'aria-label': 'Change' } });
		const buttons = this.modes().map(mode => {
			const button = group.createEl('button', { text: mode.label, attr: { type: 'button', role: 'radio' } });
			button.addEventListener('click', () => {
				if (this.busy || this.mode === mode.value) return;
				const fromRemove = this.mode === 'remove', toRemove = mode.value === 'remove';
				this.mode = mode.value;
				// Remove offers only present values, so a choice made for another mode may not apply.
				if (fromRemove !== toRemove) this.values = [];
				sync();
				this.renderBody();
			});
			return { button, mode };
		});
		const sync = () => { for (const { button, mode } of buttons) { const active = mode.value === this.mode; button.toggleClass('is-active', active); button.setAttribute('aria-checked', String(active)); } };
		sync();
	}

	/** The value choices for the current mode: present values for Remove, otherwise everything the field accepts. */
	private choices(): NarrativeLensChoice[] {
		if (this.mode === 'remove') {
			const kind = this.kind === 'pov' || this.kind === 'plotlines' || this.kind === 'status' ? this.kind : 'assignments';
			return this.source.presentValues(kind, this.field, this.scenes)
				.map(choice => ({ ...choice, detail: `In ${sceneCount(choice.count)}` }));
		}
		switch (this.kind) {
			case 'pov': return this.source.povChoices();
			case 'plotlines': return this.source.plotlineChoices();
			case 'status': return this.source.statusChoices();
			default: return this.field ? this.source.loreChoices(this.field) : [];
		}
	}

	private renderBody(): void {
		this.dropdown?.dispose();
		this.dropdown = null;
		this.body.empty();
		if (this.kind === 'pov' && this.mode === 'clear') { this.updateSummary(); return; }
		if (this.kind === 'lore' && !this.field) { this.updateSummary(); return; }
		const choices = this.choices();
		const single = this.kind === 'pov';
		const label = this.body.createDiv({ cls: 'saga-so-modal-label', text: this.valueLabel() });
		label.id = `saga-so-values-${Date.now()}`;
		if (this.kind === 'status') { this.statusChoices(choices); this.updateSummary(); return; }
		const chips = this.body.createDiv('saga-so-modal-chips');
		const renderChips = () => {
			chips.empty();
			for (const value of this.values) {
				const choice = choices.find(entry => entry.value === value);
				const chip = chips.createDiv('saga-so-chip is-removable');
				marker(chip, choice?.icon);
				chip.createSpan({ cls: 'saga-so-chip-label', text: choice?.label ?? value });
				const remove = chip.createEl('button', { cls: 'saga-so-chip-remove clickable-icon', attr: { type: 'button', 'aria-label': `Remove ${choice?.label ?? value}` } });
				setIcon(remove, 'x');
				remove.addEventListener('click', () => { if (this.busy) return; this.values = this.values.filter(entry => entry !== value); renderChips(); this.updateSummary(); });
			}
			chips.toggleClass('is-empty', this.values.length === 0);
		};
		if (!choices.length) {
			this.body.createDiv({ cls: 'saga-so-muted', text: this.mode === 'remove' ? 'The selected scenes have nothing to remove here.' : this.emptyChoices() });
			renderChips(); this.updateSummary(); return;
		}
		const host = this.body.createDiv('saga-so-modal-picker');
		const input = host.createEl('input', { cls: 'saga-plot-control', type: 'search', attr: {
			placeholder: single ? 'Choose a character' : 'Search to add', 'aria-labelledby': label.id, autocomplete: 'off',
		} });
		// Saga's searchable picker; in a dialog it waits for a click, typing or an arrow key (it never opens on focus).
		// The list floats in the top layer under the field, so the dialog's edge never clips it.
		this.dropdown = bindSearchDropdown(host, input, `scene-overview-${this.kind}`,
			() => choices.filter(choice => !this.values.includes(choice.value)).map(choice => ({ title: choice.label, path: choice.value,
				...(choice.detail ? { detail: choice.detail } : {}), ...(choice.icon ? { icon: choice.icon } : {}) })),
			candidate => {
				if (this.busy) return;
				this.values = single ? [candidate.path] : [...this.values, candidate.path];
				input.value = '';
				renderChips();
				this.updateSummary();
			}, undefined, { anchor: input }, false);
		renderChips();
		this.updateSummary();
	}

	private statusChoices(choices: readonly NarrativeLensChoice[]): void {
		if (!choices.length) { this.body.createDiv({ cls: 'saga-so-muted', text: this.mode === 'remove' ? 'The selected scenes carry no status.' : 'No Binder statuses are defined.' }); return; }
		const list = this.body.createDiv({ cls: 'saga-so-modal-statuses', attr: { role: 'group' } });
		for (const choice of choices) {
			const item = list.createEl('label', { cls: 'saga-so-modal-status' });
			const box = item.createEl('input', { type: 'checkbox' });
			box.checked = this.values.includes(choice.value);
			marker(item, choice.icon);
			item.createSpan({ text: choice.label });
			if (choice.detail) item.createSpan({ cls: 'saga-so-muted', text: choice.detail });
			box.addEventListener('change', () => {
				if (this.busy) { box.checked = !box.checked; return; }
				this.values = box.checked ? [...this.values, choice.value] : this.values.filter(value => value !== choice.value);
				this.updateSummary();
			});
		}
	}

	private valueLabel(): string {
		if (this.kind === 'pov') return 'POV character';
		if (this.kind === 'status') return this.mode === 'apply' ? 'Statuses to apply' : 'Statuses to remove';
		const noun = this.kind === 'plotlines' ? 'Plotlines' : this.field?.label ?? 'Lore';
		return this.mode === 'add' ? `${noun} to add` : this.mode === 'remove' ? `${noun} to remove` : `Replace with`;
	}

	private emptyChoices(): string {
		switch (this.kind) {
			case 'pov': return 'No character lore in this project.';
			case 'plotlines': return 'No plotlines in this project.';
			default: return `No ${(this.field?.label ?? 'lore').toLocaleLowerCase()} in this project.`;
		}
	}

	private edit(): SceneOverviewEdit | null {
		switch (this.kind) {
			case 'pov': {
				const mode = this.mode as SceneOverviewPovMode;
				if (mode !== 'clear' && !this.values[0]) return null;
				return { kind: 'pov', mode, target: mode === 'clear' ? '' : this.values[0]! };
			}
			case 'status': return this.values.length ? { kind: 'status', mode: this.mode as SceneOverviewStatusMode, targets: [...this.values] } : null;
			case 'plotlines': return this.values.length || this.mode === 'replace' ? { kind: 'plotlines', mode: this.mode as SceneOverviewListMode, targets: [...this.values] } : null;
			default: return this.field && (this.values.length || this.mode === 'replace')
				? { kind: 'assignments', field: this.field, mode: this.mode as SceneOverviewListMode, targets: [...this.values] } : null;
		}
	}

	private names(): string {
		const choices = this.kind === 'status' ? this.source.statusChoices() : this.choices();
		const labels = this.values.map(value => choices.find(choice => choice.value === value)?.label ?? value);
		return labels.length > 3 ? `${labels.slice(0, 3).join(', ')} and ${labels.length - 3} more` : labels.join(', ');
	}

	/** Counts and the plain consequence of the drafted edit, from the same transforms the write uses. */
	private updateSummary(): void {
		if (this.finished) return;
		this.summary.empty();
		const edit = this.edit();
		// Nothing chosen yet: the field already says what to do, so no summary is shown.
		this.summary.toggle(edit !== null);
		if (!edit) {
			this.applyButton.disabled = true;
			this.applyButton.setText('Apply');
			return;
		}
		const preview = this.source.preview(edit, this.scenes);
		const total = this.scenes.length;
		const names = this.names();
		let text: string;
		const field = this.kind === 'plotlines' ? 'plotlines' : (this.field?.label ?? '').toLocaleLowerCase();
		switch (this.mode) {
			case 'fill': text = `Sets the POV character to ${names} in ${sceneCount(preview.changed)} without one. Scenes with a POV character keep it.`; break;
			case 'set': text = `Sets the POV character to ${names} in ${sceneCount(preview.changed)}, replacing any other.`; break;
			case 'clear': text = `Clears the POV character in ${sceneCount(preview.changed)}.`; break;
			case 'add': text = `Adds ${names} to ${sceneCount(preview.changed)} where missing. Existing ${field} are kept.`; break;
			case 'remove': text = this.kind === 'status' ? `Removes ${names} from ${sceneCount(preview.changed)}. Other statuses are kept.`
				: `Removes ${names} from ${sceneCount(preview.changed)}. Other ${field} are kept.`; break;
			case 'replace': text = this.values.length
				? `Replaces the ${field} of ${sceneCount(preview.changed)} with ${names}. Unresolved links are kept.`
				: `Removes every resolved entry of ${field} from ${sceneCount(preview.changed)}. Unresolved links are kept.`; break;
			case 'apply': text = `Applies ${names} to ${sceneCount(preview.changed)}. Other statuses are kept; folder statuses are unchanged.`; break;
			default: text = '';
		}
		this.summary.createDiv({ cls: 'saga-so-modal-consequence', text });
		const counts = this.summary.createDiv({ cls: 'saga-so-modal-counts' });
		counts.createSpan({ text: `${preview.changed} of ${total} change` });
		if (preview.unchanged) counts.createSpan({ text: `${preview.unchanged} unchanged` });
		if (preview.refused.length) {
			counts.createSpan({ cls: 'mod-warning', text: `${preview.refused.length} can't be edited` });
			const list = this.summary.createEl('ul', { cls: 'saga-so-modal-issues' });
			for (const issue of preview.refused.slice(0, 5)) list.createEl('li', { text: `${sceneTitle(issue.path)}: ${issue.reason}` });
			if (preview.refused.length > 5) list.createEl('li', { text: `and ${preview.refused.length - 5} more` });
		}
		this.applyButton.disabled = this.busy || preview.changed === 0;
		this.applyButton.setText(preview.changed ? `Apply to ${sceneCount(preview.changed)}` : 'Apply');
	}

	private async apply(): Promise<void> {
		const edit = this.edit();
		if (!edit || this.busy) return;
		this.busy = true;
		this.applyButton.disabled = true;
		this.cancelButton.disabled = true;
		this.dropdown?.close();
		this.modalEl.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('.saga-so-modal-body input, .saga-so-modal-body button, select, .saga-so-segmented button')
			.forEach(control => { control.disabled = true; });
		let result: SceneOverviewResult;
		try {
			result = await this.source.apply(edit, this.scenes, (done, total) => this.applyButton.setText(`Applying ${Math.min(done + 1, total)} of ${total}…`));
		} catch (error) {
			this.busy = false;
			this.cancelButton.disabled = false;
			new Notice(error instanceof Error ? error.message : String(error));
			this.close();
			return;
		}
		this.busy = false;
		this.finished = true;
		this.done(result);
		if (!result.failed.length && !result.stopped) {
			new Notice(result.changed.length ? `Updated ${sceneCount(result.changed.length)}.` : 'No scene needed a change.');
			this.close();
			return;
		}
		this.report(result);
	}

	private report(result: SceneOverviewResult): void {
		reportFailures(this.summary, result);
		this.applyButton.hide();
		this.cancelButton.disabled = false;
		this.cancelButton.setText('Close');
	}
}

/** Partial failure: what changed and each failed scene with its reason; nothing is retried silently. */
function reportFailures(summary: HTMLElement, result: SceneOverviewResult): void {
	summary.empty();
	summary.show();
	summary.addClass('is-result');
	summary.createDiv({ cls: 'saga-so-modal-consequence', text: `Updated ${sceneCount(result.changed.length)}; ${result.failed.length} could not be changed.`
		+ (result.stopped ? ' The active project changed, so the remaining scenes were not edited.' : '') });
	const list = summary.createEl('ul', { cls: 'saga-so-modal-issues' });
	for (const failure of result.failed) list.createEl('li', { text: `${failure.title}: ${failure.reason}` });
}

/**
 * Narrative tab: sets, changes or clears the word-count goal of one scene or of the selected scenes. It edits only
 * `saga-scene-word-goal`, through the same guarded, per-scene apply and failure report as the Metadata dialogs.
 */
/** The number a dialog sets on scenes: how it reads, its range, and the edit it makes. */
interface SceneNumberEdit {
	title: string; field: string; noun: string; max: number; placeholder: string; unit: string;
	valid: (value: number) => number | null;
	current: (values: SceneOverviewSceneValues) => number | null;
	edit: (value: number | null) => SceneOverviewEdit;
}
const WORD_GOAL: SceneNumberEdit = { title: 'Word goal', field: 'Goal (words)', noun: 'goal', max: SCENE_WORD_GOAL_MAX, placeholder: 'e.g. 1500', unit: ' words', valid: sceneWordGoal,
	current: values => values.goal ?? null, edit: goal => ({ kind: 'goal', goal }) };
export const SCENE_TENSION_EDIT: SceneNumberEdit = { title: 'Tension', field: 'Tension (1–10)', noun: 'tension', max: SCENE_TENSION_MAX, placeholder: '1–10', unit: '', valid: sceneTension,
	current: values => values.tension ?? null, edit: tension => ({ kind: 'tension', tension }) };

/** Sets or clears one number on scenes (word goal by default, or Tension), or a folder's or the project's word goal. */
export class SceneOverviewGoalModal extends Modal {
	private busy = false;
	private readonly projectId: string | null;
	private readonly root: string;
	private input!: HTMLInputElement;
	private summary!: HTMLElement;
	private setButton!: HTMLButtonElement;
	private clearButton!: HTMLButtonElement;
	private cancelButton!: HTMLButtonElement;

	constructor(app: App, private readonly source: SceneOverviewSource, private readonly scenes: readonly string[],
		private readonly done: (result: SceneOverviewResult) => void,
		private readonly goalScope?: { label: 'Project' | 'Folder'; name: string; current: number | null; save: (goal: number | null) => Promise<void> },
		private readonly number: SceneNumberEdit = WORD_GOAL) {
		super(app);
		this.projectId = source.projectId;
		this.root = source.root;
	}

	onOpen(): void {
		this.modalEl.addClass('saga-scene-overview-modal');
		this.titleEl.setText(this.goalScope ? `${this.goalScope.label} word goal` : this.number.title);
		const { contentEl } = this;
		const goals = this.goalScope ? [this.goalScope.current] : this.scenes.map(path => this.number.current(this.source.values(path)));
		const set = goals.filter((goal): goal is number => goal !== null);
		const shared = set.length === goals.length && set.every(goal => goal === set[0]) ? set[0] ?? null : null;
		contentEl.createEl('p', { cls: 'saga-so-modal-scope', text: this.goalScope?.name ?? (this.scenes.length === 1 ? sceneTitle(this.scenes[0]!) : `${sceneCount(this.scenes.length)} selected`) });
		const { noun, unit } = this.number, name = this.number === WORD_GOAL ? 'word goal' : noun;
		const current = !set.length ? `No ${name} set.` : shared !== null ? `Current ${noun}: ${shared.toLocaleString()}${unit}.`
			: `${set.length} of ${sceneCount(goals.length)} have a ${noun} (${Math.min(...set).toLocaleString()}–${Math.max(...set).toLocaleString()}${unit}).`;
		contentEl.createDiv({ cls: 'saga-so-muted saga-so-modal-current', text: current });
		const row = contentEl.createDiv('saga-so-modal-row');
		const label = row.createEl('label', { cls: 'saga-so-modal-label', text: this.number.field });
		this.input = row.createEl('input', { type: 'number', attr: { min: '1', max: String(this.goalScope ? MANUSCRIPT_GOAL_MAX : this.number.max), step: '1', placeholder: this.number.placeholder, id: `saga-so-goal-${Date.now()}` } });
		label.htmlFor = this.input.id;
		if (shared !== null) this.input.value = String(shared);
		this.input.addEventListener('input', () => this.update());
		this.input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void this.apply(this.goal()); } });
		this.summary = contentEl.createDiv({ cls: 'saga-so-modal-summary', attr: { 'aria-live': 'polite' } });
		const footer = contentEl.createDiv('modal-button-container');
		this.clearButton = footer.createEl('button', { cls: 'mod-warning', attr: { type: 'button' } });
		this.clearButton.addEventListener('click', () => { void this.apply(null); });
		this.clearButton.toggle(set.length > 0);
		this.cancelButton = footer.createEl('button', { text: 'Cancel', attr: { type: 'button' } });
		this.cancelButton.addEventListener('click', () => this.close());
		this.setButton = footer.createEl('button', { cls: 'mod-cta', text: `Set ${noun}`, attr: { type: 'button' } });
		this.setButton.addEventListener('click', () => { void this.apply(this.goal()); });
		this.clearButton.setText(this.goalScope || set.length === 1 && this.scenes.length === 1 ? `Clear ${noun}` : `Clear ${noun} from ${sceneCount(set.length)}`);
		this.update();
		this.input.focus();
		this.input.select();
	}

	onClose(): void { this.contentEl.empty(); }

	/** The typed goal when valid (a positive whole number up to the maximum), else undefined. */
	private goal(): number | undefined {
		const text = this.input.value.trim();
		return /^\d+$/u.test(text) ? (this.goalScope ? manuscriptGoal : this.number.valid)(Number(text)) ?? undefined : undefined;
	}

	private update(): void {
		const goal = this.goal();
		this.summary.empty();
		this.summary.toggle(goal !== undefined || this.input.value.trim() !== '');
		if (goal === undefined) {
			if (this.input.value.trim()) this.summary.createDiv({ cls: 'saga-so-modal-consequence', text: `Enter a whole number from 1 to ${(this.goalScope ? MANUSCRIPT_GOAL_MAX : this.number.max).toLocaleString()}.` });
			this.setButton.disabled = true;
			return;
		}
		if (this.goalScope) {
			this.summary.createDiv({ cls: 'saga-so-modal-consequence', text: `Sets the ${this.goalScope.label.toLowerCase()} goal to ${goal.toLocaleString()} words.` });
			this.setButton.disabled = this.busy || goal === this.goalScope.current;
			return;
		}
		const preview = this.source.preview(this.number.edit(goal), this.scenes);
		this.summary.createDiv({ cls: 'saga-so-modal-consequence', text: `Sets ${this.number === WORD_GOAL ? 'the word goal' : this.number.noun} to ${goal.toLocaleString()} in ${sceneCount(preview.changed)}.` });
		const counts = this.summary.createDiv({ cls: 'saga-so-modal-counts' });
		counts.createSpan({ text: `${preview.changed} of ${this.scenes.length} change` });
		if (preview.unchanged) counts.createSpan({ text: `${preview.unchanged} unchanged` });
		this.setButton.disabled = this.busy || preview.changed === 0;
	}

	private async apply(goal: number | null | undefined): Promise<void> {
		if (goal === undefined || this.busy) return;
		this.busy = true;
		for (const control of [this.input, this.setButton, this.clearButton, this.cancelButton]) control.disabled = true;
		let result: SceneOverviewResult;
		try {
			if (this.source.projectId !== this.projectId || this.source.root !== this.root)
				throw new Error('The active manuscript changed. Reopen the goal to edit it.');
			if (this.goalScope) {
				await this.goalScope.save(goal);
				this.close();
				return;
			}
			result = await this.source.apply(this.number.edit(goal), this.scenes,
				(done, total) => (goal === null ? this.clearButton : this.setButton).setText(`Applying ${Math.min(done + 1, total)} of ${total}…`));
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
			this.busy = false;
			this.close();
			return;
		}
		this.busy = false;
		this.done(result);
		if (!result.failed.length && !result.stopped) {
			new Notice(result.changed.length ? `Updated ${sceneCount(result.changed.length)}.` : 'No scene needed a change.');
			this.close();
			return;
		}
		reportFailures(this.summary, result);
		this.setButton.hide();
		this.clearButton.hide();
		this.cancelButton.disabled = false;
		this.cancelButton.setText('Close');
	}
}

function sceneTitle(path: string): string {
	return (path.split('/').pop() ?? path).replace(/\.md$/iu, '').replace(/^\d+_+/u, '');
}

/** A choice's identity marker: a status icon in its colour, or a Plotline colour dot (hollow when uncoloured). */
export function marker(parent: HTMLElement, icon: SearchDropdownIcon | undefined): void {
	if (!icon) return;
	const element = parent.createSpan({ cls: 'saga-so-marker', attr: { 'aria-hidden': 'true' } });
	if ('dot' in icon) element.addClass('is-dot', ...(icon.color ? [] : ['is-uncolored']));
	else setIcon(element, icon.icon);
	if (icon.color) element.setCssProps({ '--saga-so-marker-color': icon.color });
}

// ---------------------------------------------------------------------------------------------------------------
// Revision

/** One scope a Revision bulk change can act on, named exactly (D15), e.g. "12 selected scenes" or "Whole manuscript: all 40 scenes". */
export interface RevisionBulkScope { key: string; label: string; detail: string; scenes: readonly string[] }

/** What the Revision dialogs read from the view: applicable passes and each scene/pass state over verified records. */
export interface RevisionDialogContext {
	passes: readonly EffectivePass[];
	stateOf(path: string, passId: string): RevisionState;
	sceneOf(path: string): ResolvedScene | undefined;
}

type RevisionAction = 'mark' | 'reset';

/**
 * Marks passes complete or not reviewed for an exact scope: the selection (only scenes the filter shows), the
 * scenes the filter shows, the whole manuscript, or a folder's scenes (those the filter shows, collapsed ones included).
 * The summary names the scope, the scenes that change, those already in that state and those that can't be marked
 * before anything is written; Mark not reviewed is a warning action. Applying reports failures in place.
 */
export class SceneOverviewRevisionModal extends Modal {
	private target: RevisionBulkScope;
	private pass: string;
	private action: RevisionAction = 'mark';
	private busy = false;
	private finished = false;
	private summary!: HTMLElement;
	private scopeText!: HTMLElement;
	private applyButton!: HTMLButtonElement;
	private cancelButton!: HTMLButtonElement;

	constructor(app: App, private readonly source: SceneOverviewSource, private readonly context: RevisionDialogContext,
		private readonly scopes: readonly RevisionBulkScope[], initialScope: string, initialPass: string | null,
		private readonly done: (result: SceneOverviewResult) => void) {
		super(app);
		this.target = scopes.find(scope => scope.key === initialScope) ?? scopes[0]!;
		this.pass = initialPass && context.passes.some(pass => pass.id === initialPass) ? initialPass : '*';
	}

	onOpen(): void {
		this.modalEl.addClass('saga-scene-overview-modal');
		this.titleEl.setText('Mark revision passes');
		const { contentEl } = this;
		if (this.scopes.length > 1) {
			const row = contentEl.createDiv('saga-so-modal-row');
			row.createSpan({ cls: 'saga-so-modal-label', text: 'Scenes' });
			segmented(row, 'Scenes', this.scopes.map(scope => ({ value: scope.key, label: scope.label })), this.target.key, value => {
				this.target = this.scopes.find(scope => scope.key === value) ?? this.target;
				this.update();
			}, () => this.busy);
		}
		this.scopeText = contentEl.createEl('p', { cls: 'saga-so-modal-scope' });
		const passRow = contentEl.createDiv('saga-so-modal-row');
		passRow.createSpan({ cls: 'saga-so-modal-label', text: 'Pass' });
		const select = passRow.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Pass' } });
		select.createEl('option', { text: 'All passes', attr: { value: '*' } });
		for (const pass of this.context.passes) select.createEl('option', { text: pass.name, attr: { value: pass.id } });
		select.value = this.pass;
		select.addEventListener('change', () => { this.pass = select.value; this.update(); });
		const actionRow = contentEl.createDiv('saga-so-modal-row');
		actionRow.createSpan({ cls: 'saga-so-modal-label', text: 'Change' });
		segmented(actionRow, 'Change', [{ value: 'mark', label: 'Mark complete' }, { value: 'reset', label: 'Mark not reviewed' }], this.action,
			value => { this.action = value as RevisionAction; this.update(); }, () => this.busy);
		this.summary = contentEl.createDiv({ cls: 'saga-so-modal-summary', attr: { 'aria-live': 'polite' } });
		const footer = contentEl.createDiv('modal-button-container');
		this.cancelButton = footer.createEl('button', { text: 'Cancel', attr: { type: 'button' } });
		this.cancelButton.addEventListener('click', () => this.close());
		this.applyButton = footer.createEl('button', { cls: 'mod-cta', text: 'Apply', attr: { type: 'button' } });
		this.applyButton.addEventListener('click', () => { void this.apply(); });
		this.update();
		this.modalEl.setAttribute('tabindex', '-1');
		this.modalEl.focus();
	}

	onClose(): void { this.contentEl.empty(); }

	private passIds(): string[] { return this.pass === '*' ? this.context.passes.map(pass => pass.id) : [this.pass]; }

	/** Per scene, the passes that would change; refused scenes with their reason. Same rules as the write. */
	private plan(): { entries: { path: string; passIds: string[] }[]; unchanged: number; refused: { path: string; reason: string }[]; modified: number; newIds: number } {
		const passIds = this.passIds();
		const plan = { entries: [] as { path: string; passIds: string[] }[], unchanged: 0, refused: [] as { path: string; reason: string }[], modified: 0, newIds: 0 };
		for (const path of this.target.scenes) {
			const states = passIds.map(pass => [pass, this.context.stateOf(path, pass)] as const);
			const changing = states.filter(([, state]) => this.action === 'mark' ? state !== 'complete' : state !== 'none').map(([pass]) => pass);
			if (!changing.length) { plan.unchanged++; continue; }
			const scene = this.context.sceneOf(path);
			const refusal = this.action === 'mark' && scene ? revisionMarkRefusal(scene) : null;
			if (refusal) { plan.refused.push({ path, reason: refusal }); continue; }
			if (this.action === 'mark') {
				plan.modified += states.filter(([, state]) => state === 'modified' || state === 'unavailable').length;
				if (scene?.idState === 'missing') plan.newIds++;
			}
			plan.entries.push({ path, passIds: changing });
		}
		return plan;
	}

	private update(): void {
		if (this.finished) return;
		this.scopeText.setText(this.target.detail);
		const plan = this.plan();
		const total = this.target.scenes.length;
		const name = this.pass === '*' ? (this.context.passes.length === 1 ? this.context.passes[0]!.name : 'every pass') : this.context.passes.find(pass => pass.id === this.pass)?.name ?? '';
		this.summary.empty();
		const changed = plan.entries.length;
		let text = this.action === 'mark'
			? `Marks ${name} complete in ${sceneCount(changed)} with their current text.`
			: `Marks ${name} not reviewed in ${sceneCount(changed)}, clearing their recorded reviews.`;
		if (plan.modified) text += ` ${plan.modified === 1 ? 'One review' : `${plan.modified} reviews`} modified since review or not comparable ${plan.modified === 1 ? 'is' : 'are'} recorded again.`;
		if (plan.newIds) text += ` ${plan.newIds === 1 ? 'One scene gets' : `${plan.newIds} scenes get`} a scene ID (a property only; prose is unchanged).`;
		this.summary.createDiv({ cls: 'saga-so-modal-consequence', text });
		const counts = this.summary.createDiv({ cls: 'saga-so-modal-counts' });
		counts.createSpan({ text: `${changed} of ${total} change` });
		if (plan.unchanged) counts.createSpan({ text: `${plan.unchanged} already ${this.action === 'mark' ? 'complete' : 'not reviewed'}` });
		if (plan.refused.length) {
			counts.createSpan({ cls: 'mod-warning', text: `${plan.refused.length} can't be marked` });
			const list = this.summary.createEl('ul', { cls: 'saga-so-modal-issues' });
			for (const issue of plan.refused.slice(0, 5)) list.createEl('li', { text: `${sceneTitle(issue.path)}: ${issue.reason}` });
			if (plan.refused.length > 5) list.createEl('li', { text: `and ${plan.refused.length - 5} more` });
		}
		this.applyButton.toggleClass('mod-cta', this.action === 'mark');
		this.applyButton.toggleClass('mod-warning', this.action === 'reset');
		this.applyButton.disabled = this.busy || changed === 0;
		this.applyButton.setText(changed ? `Apply to ${sceneCount(changed)}` : 'Apply');
	}

	private async apply(): Promise<void> {
		if (this.busy) return;
		const plan = this.plan();
		if (!plan.entries.length) return;
		this.busy = true;
		this.applyButton.disabled = this.cancelButton.disabled = true;
		this.modalEl.querySelectorAll<HTMLSelectElement | HTMLButtonElement>('select, .saga-so-segmented button').forEach(control => { control.disabled = true; });
		let result: SceneOverviewResult;
		try {
			result = this.action === 'mark'
				? await this.source.markRevision(plan.entries, (done, total) => this.applyButton.setText(`Marking ${Math.min(done + 1, total)} of ${total}…`))
				: await this.source.resetRevisionMarks(plan.entries);
		} catch (error) {
			this.busy = false;
			new Notice(error instanceof Error ? error.message : String(error));
			this.close();
			return;
		}
		this.busy = false;
		this.finished = true;
		this.done(result);
		if (!result.failed.length && !result.stopped) {
			new Notice(result.changed.length ? `Updated ${sceneCount(result.changed.length)}.` : 'No scene needed a change.');
			this.close();
			return;
		}
		reportFailures(this.summary, result);
		this.applyButton.hide();
		this.cancelButton.disabled = false;
		this.cancelButton.setText('Close');
	}
}

/** A bordered segmented control (the dialogs' Change control); `locked` ignores clicks while a write runs. */
function segmented(parent: HTMLElement, label: string, options: readonly { value: string; label: string }[], current: string,
	choose: (value: string) => void, locked: () => boolean): void {
	const group = parent.createDiv({ cls: 'saga-so-segmented', attr: { role: 'radiogroup', 'aria-label': label } });
	let active = current;
	const buttons = options.map(option => {
		const button = group.createEl('button', { text: option.label, attr: { type: 'button', role: 'radio' } });
		button.addEventListener('click', () => {
			if (locked() || active === option.value) return;
			active = option.value;
			sync();
			choose(option.value);
		});
		return { button, option };
	});
	const sync = () => { for (const { button, option } of buttons) { button.toggleClass('is-active', option.value === active); button.setAttribute('aria-checked', String(option.value === active)); } };
	sync();
}

/**
 * Manage passes: add (or add the suggested set), rename, reorder, monitoring and remove, for the book or, for a member
 * book, its Series; a member book can hide inherited Series passes. Every change is saved at once through the guarded
 * settings write; removing a pass that has recorded reviews names how many are deleted and asks first.
 */
export class RevisionPassesModal extends Modal {
	private owner: RevisionOwnerKind = 'project';
	private busy = false;
	private list!: HTMLElement;
	private unsubscribe: (() => void) | null = null;

	constructor(app: App, private readonly service: RevisionService, private readonly names: { project: string; series: string | null }) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass('saga-scene-overview-modal', 'saga-so-passes-modal');
		this.titleEl.setText('Revision passes');
		const { contentEl } = this;
		contentEl.createEl('p', { cls: 'saga-so-modal-scope', text: 'Independent editing passes, separate from Binder statuses. Each scene starts not reviewed; renaming or reordering a pass keeps its recorded reviews.' });
		if (this.service.scope()?.seriesId && this.names.series) {
			const row = contentEl.createDiv('saga-so-modal-row');
			row.createSpan({ cls: 'saga-so-modal-label', text: 'Passes of' });
			segmented(row, 'Passes of', [{ value: 'project', label: 'Active project' }, { value: 'series', label: `Series: ${this.names.series}` }], this.owner,
				value => { this.owner = value as RevisionOwnerKind; this.render(); }, () => this.busy);
		}
		this.list = contentEl.createDiv('saga-so-passes');
		const footer = contentEl.createDiv('modal-button-container');
		footer.createEl('button', { text: 'Done', attr: { type: 'button' } }).addEventListener('click', () => this.close());
		this.unsubscribe = this.service.subscribe(() => { if (!this.busy) this.render(); });
		this.render();
	}

	onClose(): void { this.unsubscribe?.(); this.unsubscribe = null; this.contentEl.empty(); }

	private async run(change: Parameters<RevisionService['changePasses']>[0]): Promise<boolean> {
		if (this.busy) return false;
		this.busy = true;
		try { await this.service.changePasses(change); return true; }
		catch (error) { new Notice(error instanceof Error ? error.message : String(error)); return false; }
		finally { this.busy = false; this.render(); }
	}

	private render(): void {
		const list = this.list;
		if (!list) return;
		list.empty();
		const scope = this.service.scope();
		if (!scope) { list.createDiv({ cls: 'saga-so-muted', text: 'Choose an active project first.' }); return; }
		const effective = this.service.passes(scope);
		const series = this.owner === 'series';
		const problem = effective.problems.find(entry => entry.owner === this.owner);
		if (problem) { list.createDiv({ cls: 'saga-so-modal-consequence mod-warning', text: problem.message }); return; }
		if (series) list.createDiv({ cls: 'saga-so-muted', text: 'These passes apply to every book in the Series. Each book keeps its own reviews and can hide a pass it does not use.' });
		else if (scope.seriesId) {
			const inherited = [...effective.passes.filter(pass => pass.owner === 'series'), ...effective.hidden];
			if (inherited.length) {
				list.createDiv({ cls: 'saga-so-filter-title', text: 'From the Series' });
				const order = new Map((effective.series?.passes ?? []).map((pass, index) => [pass.id, index]));
				for (const pass of inherited.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))) this.inheritedRow(list, pass, effective.hidden.some(hidden => hidden.id === pass.id));
				list.createDiv({ cls: 'saga-so-filter-title', text: 'Active project' });
			}
		}
		const own = (series ? effective.series?.passes : effective.project?.passes) ?? [];
		if (!own.length) list.createDiv({ cls: 'saga-so-muted', text: series ? 'The Series has no passes yet.' : 'This book has no passes of its own yet.' });
		own.forEach((pass, index) => this.passRow(list, pass, index, own.length));
		const add = list.createDiv('saga-so-pass-add');
		const input = add.createEl('input', { type: 'text', attr: { placeholder: 'New pass name', 'aria-label': 'New pass name', maxlength: '60' } });
		const button = add.createEl('button', { text: 'Add pass', attr: { type: 'button' } });
		const create = async () => {
			if (await this.run({ kind: 'add', owner: this.owner, passes: [{ name: input.value, monitored: false }] })) input.value = '';
		};
		button.addEventListener('click', () => { void create(); });
		input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void create(); } });
		const taken = [...own.map(pass => pass.name), ...(series ? [] : (effective.series?.passes ?? []).map(pass => pass.name))];
		const suggested = missingSuggestedPasses(taken);
		if (suggested.length) {
			const suggest = list.createEl('button', { cls: 'saga-so-pass-suggest', text: 'Add suggested passes', attr: { type: 'button',
				title: `Adds ${suggested.map(pass => pass.name).join(', ')}. Modified since review is on for Line edit and Proofread.` } });
			suggest.addEventListener('click', () => { void this.run({ kind: 'add', owner: this.owner, passes: suggested }); });
		}
	}

	private inheritedRow(parent: HTMLElement, pass: EffectivePass, hidden: boolean): void {
		const row = parent.createDiv({ cls: `saga-so-pass is-inherited${hidden ? ' is-hidden' : ''}` });
		row.createSpan({ cls: 'saga-so-pass-name', text: pass.name });
		if (pass.monitored) row.createSpan({ cls: 'saga-so-muted', text: 'Modified since review' });
		const toggle = row.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': hidden ? `Show ${pass.name} in this book` : `Hide ${pass.name} in this book` } });
		toggle.setAttribute('title', hidden ? 'Hidden in this book; its reviews here are kept' : 'Hide in this book (its reviews here are kept)');
		setIcon(toggle, hidden ? 'eye-off' : 'eye');
		toggle.addEventListener('click', () => { void this.run({ kind: 'hide', passId: pass.id, hidden: !hidden }); });
	}

	private passRow(parent: HTMLElement, pass: { id: string; name: string; monitored: boolean }, index: number, count: number): void {
		const row = parent.createDiv('saga-so-pass');
		const name = row.createEl('input', { cls: 'saga-so-pass-name', type: 'text', attr: { 'aria-label': `Name of ${pass.name}`, maxlength: '60' } });
		name.value = pass.name;
		const rename = () => {
			if (name.value.trim() === pass.name) { name.value = pass.name; return; }
			void this.run({ kind: 'rename', owner: this.owner, passId: pass.id, name: name.value });
		};
		name.addEventListener('change', rename);
		name.addEventListener('keydown', event => {
			if (event.key === 'Enter') { event.preventDefault(); name.blur(); }
			else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); name.value = pass.name; name.blur(); }
		});
		const monitor = row.createEl('label', { cls: 'saga-so-pass-monitor', attr: { title: 'Show completed reviews whose visible prose has changed since the pass was marked complete. Hidden YAML, link markup and formatting never count as a change.' } });
		const box = monitor.createEl('input', { type: 'checkbox' });
		box.checked = pass.monitored;
		monitor.createSpan({ text: 'Modified since review' });
		box.addEventListener('change', () => { void this.run({ kind: 'monitor', owner: this.owner, passId: pass.id, monitored: box.checked }); });
		const move = (icon: string, label: string, offset: -1 | 1, disabled: boolean) => {
			const button = row.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': `${label} ${pass.name}` } });
			setIcon(button, icon);
			button.disabled = disabled;
			button.addEventListener('click', () => { void this.run({ kind: 'move', owner: this.owner, passId: pass.id, offset }); });
		};
		move('arrow-up', 'Move up', -1, index === 0);
		move('arrow-down', 'Move down', 1, index === count - 1);
		const remove = row.createEl('button', { cls: 'clickable-icon mod-warning', attr: { type: 'button', 'aria-label': `Remove ${pass.name}` } });
		setIcon(remove, 'trash-2');
		remove.addEventListener('click', () => { void this.remove(pass); });
	}

	private async remove(pass: { id: string; name: string }): Promise<void> {
		if (this.busy) return;
		const series = this.owner === 'series';
		const scope = this.service.scope();
		const count = this.service.passUseCount(pass.id, series ? undefined : scope?.projectId);
		if (count && !await confirmAction(this.app, 'Remove pass', `Remove “${pass.name}”?`, 'Remove pass', { destructive: true,
			detail: `${count === 1 ? 'One recorded scene review' : `${count.toLocaleString()} recorded scene reviews`} of this pass ${series ? 'across the Series’ books ' : ''}${count === 1 ? 'is' : 'are'} deleted with it. Other passes, Binder statuses and notes are unchanged. This cannot be undone.` })) return;
		await this.run({ kind: 'remove', owner: this.owner, passId: pass.id });
	}
}
