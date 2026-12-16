// Editorial → Style sheet: a read-only presentation of the active project's effective style (conventions, terminology and
// exceptions, with inherited, overridden, allowed and reference-only rules marked). All configuration happens in the
// Manage style sheet dialog, for the chosen owner; a project-scoped edit never changes the Series record, and editing a
// rule changes analysis only, never prose. Nothing is pre-filled when the feature is first opened.
import { Modal, Notice, Setting, TFile } from 'obsidian';
import type SagaPlugin from '../main';
import {
	CONVENTIONS, VOICE_CONVENTIONS, conventionDefinition, isEmptyStyle, type CharacterException, type CharacterTerm, type ConventionDefinition,
	type ConventionEntry, type ConventionStatus, type EffectiveConvention, type EffectiveStyle, type StyleAvoid, type StyleChange, type StyleException,
	type StyleExceptionBody, type StyleOwnerKind, type StyleSheetRecord, type StyleTerm, type StyleTermBody, type TermStatus, type VoiceScope,
} from '../analysis/style-sheet';
import { confirmAction } from '../shared/confirm-action';
import { createInfoIcon, setSettingInfo } from '../shared/setting-info';
import { fold, quietIcon, segmentedControl } from './editorial-view';
import { CharacterStyleSheetModal, CharacterPickerModal } from './editorial-character-sheet';

const STATUS_LABELS: Record<EffectiveConvention['status'], string> = {
	unset: 'Not set', local: 'Checked', inherited: 'Inherited', override: 'Override', allowed: 'Allowed',
};
const OWNER_HELP = 'A book in a Series inherits the Series style sheet. A project rule overrides the Series rule for this book only; clearing the override restores the inherited rule. Allowed switches an inherited convention off for this book.';

export const CHARACTER_HELP = 'A character style sheet applies in that character’s voice: the narration of scenes whose POV is the character, and dialogue Saga attributes to them from a dialogue tag (“Mara said”, or “I said” in their POV scenes). '
	+ 'A rule can be limited to the narration or to the dialogue. In that voice the sheet decides first, before the general rules and exceptions. Attribution is a guess from tags only: dialogue without a tag is never a character’s voice.';

export const conventionLabel = (definition: ConventionDefinition, value: string | number | null | undefined): string =>
	value === null || value === undefined ? '—' : definition.options?.find(option => option.id === value)?.label ?? String(value);

/** The tag a rule limited to narration or dialogue shows. */
export const scopeTag = (scope: VoiceScope | undefined): string | null => scope === 'narration' ? 'Narration' : scope === 'dialogue' ? 'Dialogue' : null;

/** Where a character rule comes from, for a member book. */
function characterStatusTags(status: ConventionStatus | TermStatus, member: boolean): (string | null)[] {
	return [member && status === 'inherited' ? 'Inherited' : null, status === 'override' ? 'Override' : null];
}

/** The status a convention shows: checked, reference only, or how a member project relates to its Series. */
function conventionStatus(convention: EffectiveConvention): string {
	if (convention.reference) return convention.value === null && convention.status === 'unset' ? 'Not set' : 'Reference only';
	return STATUS_LABELS[convention.status];
}

const splitForms = (text: string): string[] => text.split(/[,\n]/u).map(form => form.trim()).filter(Boolean);

async function run(plugin: SagaPlugin, change: StyleChange, done?: () => void): Promise<boolean> {
	try { await plugin.editorialStyle.change(change); done?.(); return true; }
	catch (error) { new Notice(error instanceof Error ? error.message : String(error), 8000); return false; }
}

// ---------------------------------------------------------------------------------------------------------
// Tab

/** A read-only presentation of the effective style sheet. Every edit goes through Manage style sheet. */
export class StyleSheetTab {
	readonly folds = new Map<string, boolean>();

	constructor(private readonly plugin: SagaPlugin) {}

	render(body: HTMLElement): void {
		const service = this.plugin.editorialStyle, scope = service.scope();
		if (!scope) { body.createEl('p', { cls: 'wa-panel-empty', text: 'Choose an active project to see its style sheet.' }); return; }
		const style = service.style();
		const head = body.createDiv('saga-editorial-controls saga-style-head');
		const owner = head.createDiv('saga-style-owner');
		owner.createSpan({ cls: 'saga-editorial-pill', text: 'This project' });
		if (scope.seriesId) {
			const series = this.plugin.settings.series.find(record => record.id === scope.seriesId);
			owner.createSpan({ cls: 'saga-editorial-pill', text: `Series: ${series?.name ?? 'Series'}` });
			createInfoIcon(owner, OWNER_HELP);
		}
		const manage = head.createEl('button', { cls: 'mod-cta', text: 'Manage style sheet…', attr: { type: 'button' } });
		manage.addEventListener('click', () => new StyleSheetModal(this.plugin).open());
		for (const problem of style.stored.problems) body.createDiv({ cls: 'saga-replace-warning', text: problem.message });
		if (style.dormantOverrides) body.createDiv({ cls: 'saga-editorial-muted', text: `${style.dormantOverrides} override${style.dormantOverrides === 1 ? '' : 's'} of Series rules ${style.dormantOverrides === 1 ? 'does' : 'do'} not apply now (kept unchanged).` });
		if (isEmptyStyle(style)) {
			body.createEl('p', { cls: 'wa-panel-empty', text: 'This style sheet is empty. Conventions, terminology and exceptions set in Manage style sheet, or with Set as preferred, Allow and Different names in Consistency, appear here.' });
			return;
		}

		for (const [section, title] of [['general', 'General'], ['punctuation', 'Punctuation']] as const) {
			const definitions = CONVENTIONS.filter(entry => entry.section === section);
			const shown = definitions.filter(definition => style.conventions[definition.key].status !== 'unset');
			const list = fold(body, title, this.folds.get(section) ?? true, open => { this.folds.set(section, open); }, { count: `${shown.length} of ${definitions.length}` });
			if (shown.length) {
				// The fit wrapper is the rows' query container: label and value stay paired while their budgets fit (D-01).
				const rows = list.createDiv('saga-style-reference-fit').createDiv('saga-style-reference');
				for (const definition of shown) this.renderConvention(rows, definition, style.conventions[definition.key], !!scope.seriesId);
			}
			const unset = definitions.filter(definition => !shown.includes(definition));
			if (unset.length) list.createDiv({ cls: 'saga-editorial-muted', text: `Not set: ${unset.map(definition => definition.label).join(', ')}` });
		}

		const terms = fold(body, 'Terminology', this.folds.get('terms') ?? true, open => { this.folds.set('terms', open); }, { count: String(style.terms.length) });
		if (!style.terms.length) terms.createDiv({ cls: 'saga-editorial-muted', text: 'No terminology rules.' });
		for (const term of style.terms.slice(0, 60)) {
			const entry = this.entry(terms, term.preferred, [term.matchCase && 'Match case', term.status === 'inherited' ? 'Inherited' : term.status === 'override' ? 'Override' : null]);
			entry.createDiv({ cls: 'saga-style-entry-detail', text: term.variants.length ? `instead of ${term.variants.join(', ')}` : 'capitalization checked' });
			if (term.note) entry.createDiv({ cls: 'saga-style-entry-detail', text: term.note });
		}
		if (style.terms.length > 60) terms.createDiv({ cls: 'saga-editorial-muted', text: `First 60 of ${style.terms.length}; search them in Manage style sheet.` });
		for (const shadowed of style.shadowed.filter(entry => entry.kind === 'term')) {
			const rule = shadowed.rule as StyleTerm;
			terms.createDiv({ cls: 'saga-editorial-muted', text: `Series “${rule.preferred}”: ${shadowed.reason === 'disabled' ? 'disabled for this book' : `overridden by “${shadowed.by}”`}` });
		}

		const exceptions = fold(body, 'Exceptions', this.folds.get('exceptions') ?? true, open => { this.folds.set('exceptions', open); }, { count: String(style.exceptions.length) });
		if (!style.exceptions.length) exceptions.createDiv({ cls: 'saga-editorial-muted', text: 'No exceptions.' });
		for (const exception of style.exceptions.slice(0, 60)) {
			const title = exception.distinctFrom ? `${exception.forms.join(', ')} ≠ ${exception.distinctFrom}` : exception.forms.join(', ');
			const entry = this.entry(exceptions, title, [exception.matchCase && 'Match case', exception.owner === 'series' ? 'Inherited' : null]);
			entry.createDiv({ cls: 'saga-style-entry-detail', text: exception.distinctFrom ? 'different names, not a misspelling'
				: exception.context ? `permitted in sentences with “${exception.context}”` : 'permitted' });
			if (exception.note) entry.createDiv({ cls: 'saga-style-entry-detail', text: exception.note });
		}
		if (style.exceptions.length > 60) exceptions.createDiv({ cls: 'saga-editorial-muted', text: `First 60 of ${style.exceptions.length}; search them in Manage style sheet.` });
		this.renderCharacters(body, style, !!scope.seriesId);
	}

	/** Character style sheets: each character's effective rules, where they apply, and a lens on their POV scenes. */
	private renderCharacters(body: HTMLElement, style: EffectiveStyle, member: boolean): void {
		const service = this.plugin.editorialStyle;
		const list = fold(body, 'Characters', this.folds.get('characters') ?? true, open => { this.folds.set('characters', open); },
			{ count: String(style.characters.length), info: CHARACTER_HELP });
		if (!style.characters.length) { list.createDiv({ cls: 'saga-editorial-muted', text: 'No character style sheets.' }); return; }
		// POV counts walk the manuscript's scene properties: once per render, and only when a character's section opens.
		let counts: Map<string, number> | null = null;
		const povCounts = () => counts ??= service.povCounts();
		for (const sheet of style.characters) {
			const name = service.characterName(sheet.character);
			const missing = !(this.plugin.app.vault.getAbstractFileByPath(sheet.character) instanceof TFile);
			const foldKey = `character:${sheet.character}`;
			const set = VOICE_CONVENTIONS.filter(key => sheet.conventions[key].status !== 'unset');
			const section = fold(list, name, this.folds.get(foldKey) ?? false, open => { this.folds.set(foldKey, open); },
				{ count: String(set.length + sheet.terms.length + sheet.avoid.length + sheet.exceptions.length) });
			const tags = [missing ? 'Character note missing' : null, member && sheet.owners.includes('series') ? sheet.owners.includes('project') ? 'Series, with this book’s changes' : 'Inherited' : null];
			if (tags.some(Boolean)) { const line = section.createDiv('saga-style-entry-top'); for (const tag of tags) if (tag) line.createSpan({ cls: 'saga-style-tag', text: tag }); }
			// Where the sheet applies (CS-01); the POV count reads only scene properties, once the section is opened (CS-09).
			const where = section.createDiv('saga-editorial-muted');
			// `fold` returns the body of the <details> it creates.
			const details = section.parentElement as HTMLDetailsElement | null;
			let filled = false;
			const fill = () => { if (filled) return; filled = true; this.renderWhere(where, sheet.character, name, missing, povCounts); };
			if (details && !details.open) details.addEventListener('toggle', () => { if (details.open) fill(); });
			else fill();
			for (const key of set) {
				const convention = sheet.conventions[key], definition = conventionDefinition(key);
				const value = convention.allowed ? 'Any (not checked)' : definition.range ? `Below ${convention.value}` : conventionLabel(definition, convention.value);
				this.entry(section, `${definition.label}: ${value}`, [scopeTag(convention.scope), ...characterStatusTags(convention.status, member)]);
			}
			for (const term of sheet.terms) {
				const entry = this.entry(section, term.preferred, [term.matchCase && 'Match case', scopeTag(term.scope), ...characterStatusTags(term.status, member)]);
				entry.createDiv({ cls: 'saga-style-entry-detail', text: term.variants.length ? `instead of ${term.variants.join(', ')}` : 'capitalization checked' });
				if (term.note) entry.createDiv({ cls: 'saga-style-entry-detail', text: term.note });
			}
			for (const rule of sheet.avoid) {
				const entry = this.entry(section, `Avoids ${rule.forms.join(', ')}`, [rule.matchCase && 'Match case', scopeTag(rule.scope), ...characterStatusTags(rule.status, member)]);
				if (rule.note) entry.createDiv({ cls: 'saga-style-entry-detail', text: rule.note });
			}
			for (const exception of sheet.exceptions) {
				const entry = this.entry(section, exceptionName(exception), [exception.matchCase && 'Match case', scopeTag(exception.scope), exception.owner === 'series' && member ? 'Inherited' : null]);
				entry.createDiv({ cls: 'saga-style-entry-detail', text: exception.distinctFrom ? 'different names, not a misspelling'
					: exception.context ? `permitted in sentences with “${exception.context}”` : 'permitted' });
			}
			for (const shadowed of sheet.shadowed) {
				const label = shadowed.kind === 'term' ? `“${(shadowed.rule as CharacterTerm).preferred}”` : shadowed.kind === 'avoid' ? `Avoid ${(shadowed.rule as StyleAvoid).forms.join(', ')}` : exceptionName(shadowed.rule as CharacterException);
				section.createDiv({ cls: 'saga-editorial-muted', text: `Series ${label}: ${shadowed.reason === 'disabled' ? 'disabled for this book' : `overridden by this book’s ${shadowed.by ?? 'rule'}`}` });
			}
			for (const { term, by } of sheet.shadowsGeneral) section.createDiv({ cls: 'saga-editorial-muted', text: `In ${name}’s voice, ${by.label} replaces the general rule for “${term.preferred}”.` });
			if (sheet.dormantOverrides) section.createDiv({ cls: 'saga-editorial-muted', text: `${sheet.dormantOverrides} override${sheet.dormantOverrides === 1 ? '' : 's'} of Series rules ${sheet.dormantOverrides === 1 ? 'does' : 'do'} not apply now (kept unchanged).` });
			for (const note of sheet.notes) section.createDiv({ cls: 'saga-style-entry-detail', text: note.text });
		}
	}

	/** Where a character sheet applies in this book: their POV narration (with a lens on those scenes), and their dialogue. */
	private renderWhere(parent: HTMLElement, character: string, name: string, missing: boolean, povCounts: () => Map<string, number>): void {
		const plugin = this.plugin;
		const count = missing ? 0 : povCounts().get(character) ?? 0;
		const line = parent.createDiv('saga-style-character-where');
		line.createSpan({ text: count
			? `POV in ${count.toLocaleString()} ${count === 1 ? 'scene' : 'scenes'} of this book: rules without a scope, and Narration rules, apply to that narration. Dialogue rules apply where ${name} is the attributed speaker.`
			: `Not a POV character in this book: the rules apply only to dialogue attributed to ${name}.` });
		if (count) quietIcon(line, 'filter', `Show ${name}’s POV scenes (Narrative lens)`, () => {
			plugin.narrativeLens.apply({ match: 'all', conditions: [{ kind: 'pov', path: character }] })
				.catch(error => new Notice(error instanceof Error ? error.message : String(error), 8000));
		});
	}

	/** One set convention: name, effective value and, when it matters, where it comes from. */
	private renderConvention(rows: HTMLElement, definition: ConventionDefinition, convention: EffectiveConvention, member: boolean): void {
		const label = rows.createDiv({ cls: 'saga-style-reference-label' });
		label.createSpan({ text: definition.label });
		createInfoIcon(label, definition.help);
		const value = rows.createDiv('saga-style-reference-value');
		const shown = convention.status === 'allowed' ? 'Any (not checked)'
			: definition.range ? `Below ${convention.value}` : conventionLabel(definition, convention.value);
		value.createSpan({ cls: 'saga-style-reference-text', text: shown });
		const tags = [convention.reference ? 'Reference only' : null,
			member && convention.status === 'inherited' ? 'Inherited' : null, convention.status === 'override' ? 'Override' : null,
			convention.status === 'allowed' ? 'Allowed here' : null].filter((tag): tag is string => !!tag);
		for (const tag of tags) value.createSpan({ cls: 'saga-style-tag', text: tag });
	}

	/** A rule or exception: its forms in semibold with small tags, and detail lines below. */
	private entry(parent: HTMLElement, title: string, tags: (string | false | null)[]): HTMLElement {
		const entry = parent.createDiv('saga-style-entry');
		const top = entry.createDiv('saga-style-entry-top');
		top.createSpan({ cls: 'saga-style-entry-title', text: title });
		for (const tag of tags) if (tag) top.createSpan({ cls: 'saga-style-tag', text: tag });
		return entry;
	}
}

/**
 * A dropdown (and, for numbers, a field) editing one owner's convention entry. For a member project it offers
 * Inherit (no override), the values (an override) and Allow (switch the inherited convention off).
 */
function conventionControl(parent: HTMLElement, definition: ConventionDefinition, entry: ConventionEntry | undefined, effective: EffectiveConvention | null,
	member: boolean, commit: (entry: ConventionEntry | null) => void): void {
	const line = parent.createDiv('saga-style-convention-control');
	const select = line.createEl('select', { cls: 'dropdown', attr: { 'aria-label': definition.label } });
	const inherit = member && effective ? `Inherit (Series: ${conventionLabel(definition, effective.seriesValue)})` : 'Not set';
	select.createEl('option', { value: '', text: inherit });
	if (definition.options) for (const option of definition.options) select.createEl('option', { value: option.id, text: option.label });
	else select.createEl('option', { value: 'number', text: 'Spell out below…' });
	if (member) select.createEl('option', { value: 'allow', text: 'Allow any (not checked)' });
	const current = !entry ? '' : 'allow' in entry ? 'allow' : definition.options ? String(entry.value) : 'number';
	select.value = current;
	let input: HTMLInputElement | null = null;
	if (!definition.options) {
		input = line.createEl('input', { type: 'number', cls: 'saga-style-number', attr: { min: String(definition.range!.min), max: String(definition.range!.max), 'aria-label': `${definition.label} value`, placeholder: String(effective?.value ?? 10) } });
		input.value = entry && 'value' in entry ? String(entry.value) : '';
		input.disabled = current !== 'number';
		input.addEventListener('change', () => {
			const value = Number(input!.value);
			if (!input!.value || !Number.isInteger(value) || value < definition.range!.min || value > definition.range!.max) {
				new Notice(`Enter a whole number from ${definition.range!.min} to ${definition.range!.max}.`); return;
			}
			commit({ value });
		});
	}
	select.addEventListener('change', () => {
		const value = select.value;
		if (value === '') commit(null);
		else if (value === 'allow') commit({ allow: true });
		else if (value === 'number' && input) { input.disabled = false; input.focus(); if (input.value) input.dispatchEvent(new Event('change')); }
		else commit({ value });
	});
}

// ---------------------------------------------------------------------------------------------------------
// Manage style sheet

type ModalSection = 'general' | 'punctuation' | 'terminology' | 'exceptions' | 'characters';
const SECTIONS: readonly { id: ModalSection; label: string }[] = [
	{ id: 'general', label: 'General' }, { id: 'punctuation', label: 'Punctuation' }, { id: 'terminology', label: 'Terminology' }, { id: 'exceptions', label: 'Exceptions' },
	{ id: 'characters', label: 'Characters' },
];

interface TermDraft { previous: StyleTerm | null; overrideOf: string | null; preferred: string; variants: string; matchCase: boolean; note: string }
interface ExceptionDraft { previous: StyleException | null; forms: string; matchCase: boolean; context: string; distinctFrom: string; note: string }

export class StyleSheetModal extends Modal {
	private owner: StyleOwnerKind = 'project';
	private section: ModalSection = 'general';
	private search = '';
	private termDraft: TermDraft | null = null;
	private exceptionDraft: ExceptionDraft | null = null;
	private unsubscribe: (() => void) | null = null;
	private projectId: string | null = null;

	constructor(private readonly plugin: SagaPlugin) { super(plugin.app); }

	onOpen(): void {
		this.modalEl.addClass('saga-style-modal');
		this.contentEl.addClass('saga-editorial-panel', 'saga-style-manage');
		this.titleEl.setText('Style sheet');
		this.projectId = this.plugin.editorialStyle.scope()?.projectId ?? null;
		this.unsubscribe = this.plugin.editorialStyle.subscribe(() => {
			// A project switch makes this dialog's owner obsolete.
			if ((this.plugin.editorialStyle.scope()?.projectId ?? null) !== this.projectId) { this.close(); return; }
			this.render();
		});
		this.render();
	}

	onClose(): void {
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.contentEl.empty();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const service = this.plugin.editorialStyle, scope = service.scope();
		if (!scope) { contentEl.createEl('p', { cls: 'wa-panel-empty', text: 'Choose an active project first.' }); return; }
		if (!scope.seriesId) this.owner = 'project';
		const style = service.style();
		if (scope.seriesId) {
			const row = contentEl.createDiv('saga-editorial-controls');
			const series = this.plugin.settings.series.find(record => record.id === scope.seriesId);
			segmentedControl(row, 'Style sheet owner', [{ id: 'project', label: 'This project' }, { id: 'series', label: `Series: ${series?.name ?? 'Series'}` }],
				this.owner, owner => { this.owner = owner; this.termDraft = null; this.exceptionDraft = null; this.render(); });
			createInfoIcon(row, OWNER_HELP);
		}
		segmentedControl(contentEl, 'Style sheet sections', SECTIONS, this.section, section => { this.section = section; this.render(); }, { tabs: true });
		const problem = style.stored.problems.find(entry => entry.owner === this.owner);
		if (problem) { contentEl.createDiv({ cls: 'saga-replace-warning', text: problem.message }); return; }
		const record = this.owner === 'project' ? style.stored.project : style.stored.series;
		const body = contentEl.createDiv('saga-style-manage-body');
		if (this.section === 'general' || this.section === 'punctuation') this.renderConventions(body, style, record);
		else if (this.section === 'terminology') this.renderTerms(body, style, record);
		else if (this.section === 'characters') this.renderCharacters(body, style, record);
		else this.renderExceptions(body, style, record);
	}

	/** This owner's character sheets; a member book also sees the Series sheets it can add its own changes to. */
	private renderCharacters(body: HTMLElement, style: EffectiveStyle, record: StyleSheetRecord | null): void {
		const service = this.plugin.editorialStyle, owner = this.owner;
		body.createDiv({ cls: 'saga-editorial-muted', text: CHARACTER_HELP });
		const own = record?.characters ?? [];
		const top = body.createDiv('saga-editorial-controls');
		const add = top.createEl('button', { text: 'Add character…', attr: { type: 'button' } });
		add.addEventListener('click', () => new CharacterPickerModal(this.app, this.plugin, new Set(own.map(sheet => sheet.character)), 'Add a character style sheet', character => {
			void run(this.plugin, { kind: 'character-add', owner, character }, () => new CharacterStyleSheetModal(this.plugin, owner, character).open());
		}).open());
		const list = body.createDiv('saga-style-list');
		if (!own.length) list.createDiv({ cls: 'saga-editorial-muted', text: 'No character style sheets here.' });
		for (const sheet of own) {
			const missing = !(this.app.vault.getAbstractFileByPath(sheet.character) instanceof TFile);
			const rules = Object.keys(sheet.conventions).length + sheet.terms.length + sheet.avoid.length + sheet.exceptions.length;
			const setting = new Setting(list).setName(service.characterName(sheet.character))
				.setDesc(`${missing ? 'Character note missing. ' : ''}${rules.toLocaleString()} ${rules === 1 ? 'rule' : 'rules'}${sheet.overrides.length ? `, ${sheet.overrides.length} ${sheet.overrides.length === 1 ? 'override' : 'overrides'} of the Series sheet` : ''}.`);
			setting.addExtraButton(button => button.setIcon('pencil').setTooltip('Edit').onClick(() => new CharacterStyleSheetModal(this.plugin, owner, sheet.character).open()));
			if (missing) setting.addExtraButton(button => button.setIcon('user').setTooltip('Choose character…').onClick(() => {
				new CharacterPickerModal(this.app, this.plugin, new Set(own.map(entry => entry.character)), 'Choose the character for this style sheet', character => {
					void run(this.plugin, { kind: 'character-reassign', owner, character: sheet.character, to: character });
				}).open();
			}));
			setting.addExtraButton(button => button.setIcon('x').setTooltip('Remove').onClick(() => { void this.removeCharacter(sheet.character); }));
		}
		if (owner !== 'project' || !style.scope?.seriesId) return;
		const series = (style.stored.series?.characters ?? []).filter(sheet => !own.some(entry => entry.character === sheet.character));
		if (!series.length) return;
		list.createEl('h4', { cls: 'saga-style-list-heading', text: 'From the Series' });
		for (const sheet of series) {
			const setting = new Setting(list).setName(service.characterName(sheet.character)).setDesc('Inherited. Change it for this book only, or edit it in the Series style sheet.');
			setting.addButton(button => button.setButtonText('Change for this book').onClick(() => new CharacterStyleSheetModal(this.plugin, 'project', sheet.character).open()));
		}
	}

	private async removeCharacter(character: string): Promise<void> {
		const name = this.plugin.editorialStyle.characterName(character);
		const confirmed = await confirmAction(this.app, 'Remove character style sheet', `Remove ${name}’s style sheet from ${this.owner === 'project' ? 'this project' : 'this Series'}? The text is not changed.`, 'Remove');
		if (confirmed) await run(this.plugin, { kind: 'character-remove', owner: this.owner, character });
	}

	private renderConventions(body: HTMLElement, style: EffectiveStyle, record: StyleSheetRecord | null): void {
		const member = this.owner === 'project' && !!style.scope?.seriesId;
		for (const definition of CONVENTIONS.filter(entry => entry.section === this.section)) {
			const setting = new Setting(body).setName(definition.label);
			setSettingInfo(setting, definition.help);
			const effective = style.conventions[definition.key];
			const entry = record?.conventions[definition.key];
			const status = definition.checked ? 'Checked automatically when set.' : 'Reference only: recorded, never checked.';
			setting.setDesc(this.owner === 'project'
				? `${status} Effective: ${conventionLabel(definition, effective.value)}${effective.status !== 'unset' ? ` (${conventionStatus(effective).toLowerCase()})` : ''}.`
				: status);
			conventionControl(setting.controlEl, definition, entry, member ? effective : null, member, next => {
				void run(this.plugin, { kind: 'convention', owner: this.owner, key: definition.key, entry: next });
			});
		}
	}

	private renderTerms(body: HTMLElement, style: EffectiveStyle, record: StyleSheetRecord | null): void {
		const top = body.createDiv('saga-editorial-controls');
		const search = top.createEl('input', { type: 'search', cls: 'saga-style-search', attr: { placeholder: 'Search rules…', 'aria-label': 'Search rules' } });
		search.value = this.search;
		search.addEventListener('input', () => { this.search = search.value; this.renderTermList(list, style, record); });
		const add = top.createEl('button', { text: 'Add rule', attr: { type: 'button' } });
		add.addEventListener('click', () => { this.termDraft = { previous: null, overrideOf: null, preferred: '', variants: '', matchCase: false, note: '' }; this.render(); });
		if (this.termDraft) this.renderTermEditor(body, this.termDraft);
		const list = body.createDiv('saga-style-list');
		this.renderTermList(list, style, record);
	}

	private renderTermList(list: HTMLElement, style: EffectiveStyle, record: StyleSheetRecord | null): void {
		list.empty();
		const query = this.search.trim().toLocaleLowerCase();
		const matches = (term: StyleTermBody) => !query || [term.preferred, ...term.variants, term.note ?? ''].some(text => text.toLocaleLowerCase().includes(query));
		const own = (record?.terms ?? []).filter(matches);
		if (!own.length) list.createDiv({ cls: 'saga-editorial-muted', text: query ? 'No rules match.' : 'No terminology rules here.' });
		for (const term of own) {
			const setting = new Setting(list).setName(term.preferred).setDesc(termDescription(term));
			setting.addExtraButton(button => button.setIcon('pencil').setTooltip('Edit').onClick(() => {
				this.termDraft = { previous: term, overrideOf: null, preferred: term.preferred, variants: term.variants.join(', '), matchCase: term.matchCase, note: term.note ?? '' };
				this.render();
			}));
			setting.addExtraButton(button => button.setIcon('x').setTooltip('Remove').onClick(() => { void this.removeTerm(term); }));
		}
		// A member project sees the Series rules it inherits, with their overrides.
		if (this.owner !== 'project' || !style.scope?.seriesId) return;
		const series = (style.stored.series?.terms ?? []).filter(matches);
		if (!series.length) return;
		list.createEl('h4', { cls: 'saga-style-list-heading', text: 'From the Series' });
		const overrides = new Map((record?.overrides ?? []).map(override => [override.ruleId, override]));
		for (const term of series) {
			const override = overrides.get(term.id), shadowed = style.shadowed.find(entry => entry.rule.id === term.id);
			const state = override?.action === 'disable' ? 'Disabled for this book.' : override?.action === 'replace' ? `Overridden here: prefer “${override.term.preferred}”.`
				: shadowed?.reason === 'conflict' ? `Overridden by this project’s rule “${shadowed.by}”.` : 'Inherited.';
			const setting = new Setting(list).setName(term.preferred).setDesc(`${termDescription(term)} ${state}`);
			if (override) {
				setting.addButton(button => button.setButtonText('Clear override').onClick(() => { void run(this.plugin, { kind: 'override', ruleId: term.id, override: null }); }));
			} else {
				setting.addButton(button => button.setButtonText('Override').onClick(() => {
					this.termDraft = { previous: null, overrideOf: term.id, preferred: term.preferred, variants: term.variants.join(', '), matchCase: term.matchCase, note: term.note ?? '' };
					this.render();
				}));
				setting.addButton(button => button.setButtonText('Disable').onClick(() => { void run(this.plugin, { kind: 'override', ruleId: term.id, override: { ruleId: term.id, action: 'disable' } }); }));
			}
		}
	}

	private renderTermEditor(body: HTMLElement, draft: TermDraft): void {
		const box = body.createDiv('saga-style-editor');
		box.createEl('h4', { text: draft.overrideOf ? 'Override the Series rule for this book' : draft.previous ? 'Edit rule' : 'New rule' });
		new Setting(box).setName('Preferred form').addText(text => text.setValue(draft.preferred).onChange(value => { draft.preferred = value; }));
		const variants = new Setting(box).setName('Variants to flag').addText(text => text.setPlaceholder('Comma-separated').setValue(draft.variants).onChange(value => { draft.variants = value; }));
		setSettingInfo(variants, 'Forms reported as deviations from the preferred form, matched as whole words. Leave empty with Match case on to check only capitalization.');
		const matchCase = new Setting(box).setName('Match case').addToggle(toggle => toggle.setValue(draft.matchCase).onChange(value => { draft.matchCase = value; }));
		setSettingInfo(matchCase, 'Also report other capitalizations of the preferred form (not at the start of a sentence or in all caps), and replace with the exact preferred form.');
		new Setting(box).setName('Note').addText(text => text.setPlaceholder('Optional').setValue(draft.note).onChange(value => { draft.note = value; }));
		new Setting(box)
			.addButton(button => button.setButtonText('Cancel').onClick(() => { this.termDraft = null; this.render(); }))
			.addButton(button => button.setCta().setButtonText('Save').onClick(() => {
				const term: StyleTermBody = { preferred: draft.preferred, variants: splitForms(draft.variants), matchCase: draft.matchCase, ...(draft.note.trim() ? { note: draft.note } : {}) };
				const change: StyleChange = draft.overrideOf ? { kind: 'override', ruleId: draft.overrideOf, override: { ruleId: draft.overrideOf, action: 'replace', term } }
					: { kind: 'term', owner: this.owner, previous: draft.previous, term };
				void run(this.plugin, change, () => { this.termDraft = null; this.render(); });
			}));
	}

	private async removeTerm(term: StyleTerm): Promise<void> {
		const confirmed = await confirmAction(this.app, 'Remove rule', `Remove the rule for “${term.preferred}” from ${this.owner === 'project' ? 'this project' : 'this Series'}? The text is not changed.`, 'Remove');
		if (confirmed) await run(this.plugin, { kind: 'remove-term', owner: this.owner, previous: term });
	}

	private renderExceptions(body: HTMLElement, style: EffectiveStyle, record: StyleSheetRecord | null): void {
		body.createDiv({ cls: 'saga-editorial-muted', text: 'An exception always outranks a rule: its forms are never reported.' });
		const top = body.createDiv('saga-editorial-controls');
		const search = top.createEl('input', { type: 'search', cls: 'saga-style-search', attr: { placeholder: 'Search exceptions…', 'aria-label': 'Search exceptions' } });
		search.value = this.search;
		search.addEventListener('input', () => { this.search = search.value; this.renderExceptionList(list, style, record); });
		const add = top.createEl('button', { text: 'Add exception', attr: { type: 'button' } });
		add.addEventListener('click', () => { this.exceptionDraft = { previous: null, forms: '', matchCase: false, context: '', distinctFrom: '', note: '' }; this.render(); });
		if (this.exceptionDraft) this.renderExceptionEditor(body, this.exceptionDraft);
		const list = body.createDiv('saga-style-list');
		this.renderExceptionList(list, style, record);
	}

	private renderExceptionList(list: HTMLElement, style: EffectiveStyle, record: StyleSheetRecord | null): void {
		list.empty();
		const query = this.search.trim().toLocaleLowerCase();
		const matches = (exception: StyleExceptionBody) => !query || [...exception.forms, exception.context ?? '', exception.distinctFrom ?? '', exception.note ?? ''].some(text => text.toLocaleLowerCase().includes(query));
		const own = (record?.exceptions ?? []).filter(matches);
		if (!own.length) list.createDiv({ cls: 'saga-editorial-muted', text: query ? 'No exceptions match.' : 'No exceptions here.' });
		for (const exception of own) {
			const setting = new Setting(list).setName(exceptionName(exception)).setDesc(exceptionDescription(exception));
			setting.addExtraButton(button => button.setIcon('pencil').setTooltip('Edit').onClick(() => {
				this.exceptionDraft = { previous: exception, forms: exception.forms.join(', '), matchCase: exception.matchCase, context: exception.context ?? '', distinctFrom: exception.distinctFrom ?? '', note: exception.note ?? '' };
				this.render();
			}));
			setting.addExtraButton(button => button.setIcon('x').setTooltip('Remove').onClick(() => { void this.removeException(exception); }));
		}
		if (this.owner !== 'project' || !style.scope?.seriesId) return;
		const series = (style.stored.series?.exceptions ?? []).filter(matches);
		if (!series.length) return;
		list.createEl('h4', { cls: 'saga-style-list-heading', text: 'From the Series' });
		const disabled = new Set((record?.overrides ?? []).filter(override => override.action === 'disable').map(override => override.ruleId));
		for (const exception of series) {
			const setting = new Setting(list).setName(exceptionName(exception)).setDesc(`${exceptionDescription(exception)} ${disabled.has(exception.id) ? 'Disabled for this book.' : 'Inherited.'}`);
			setting.addButton(button => disabled.has(exception.id)
				? button.setButtonText('Clear override').onClick(() => { void run(this.plugin, { kind: 'override', ruleId: exception.id, override: null }); })
				: button.setButtonText('Disable').onClick(() => { void run(this.plugin, { kind: 'override', ruleId: exception.id, override: { ruleId: exception.id, action: 'disable' } }); }));
		}
	}

	private renderExceptionEditor(body: HTMLElement, draft: ExceptionDraft): void {
		const box = body.createDiv('saga-style-editor');
		box.createEl('h4', { text: draft.previous ? 'Edit exception' : 'New exception' });
		new Setting(box).setName('Permitted forms').addText(text => text.setPlaceholder('Comma-separated').setValue(draft.forms).onChange(value => { draft.forms = value; }));
		new Setting(box).setName('Match case').addToggle(toggle => toggle.setValue(draft.matchCase).onChange(value => { draft.matchCase = value; }));
		const context = new Setting(box).setName('Only in sentences with').addText(text => text.setPlaceholder('Optional').setValue(draft.context).onChange(value => { draft.context = value; }));
		setSettingInfo(context, 'Limit the exception to occurrences whose sentence contains this text (case-insensitive).');
		const distinct = new Setting(box).setName('Different name from').addText(text => text.setPlaceholder('Optional').setValue(draft.distinctFrom).onChange(value => { draft.distinctFrom = value; }));
		setSettingInfo(distinct, 'For two different names that look alike (Billy and Milly): the forms are not a misspelling of this name. Only that pairing stops being reported; every other check still applies to them.');
		new Setting(box).setName('Note').addText(text => text.setPlaceholder('Optional').setValue(draft.note).onChange(value => { draft.note = value; }));
		new Setting(box)
			.addButton(button => button.setButtonText('Cancel').onClick(() => { this.exceptionDraft = null; this.render(); }))
			.addButton(button => button.setCta().setButtonText('Save').onClick(() => {
				const exception: StyleExceptionBody = { forms: splitForms(draft.forms), matchCase: draft.matchCase,
					...(draft.context.trim() ? { context: draft.context } : {}), ...(draft.distinctFrom.trim() ? { distinctFrom: draft.distinctFrom } : {}),
					...(draft.note.trim() ? { note: draft.note } : {}) };
				void run(this.plugin, { kind: 'exception', owner: this.owner, previous: draft.previous, exception }, () => { this.exceptionDraft = null; this.render(); });
			}));
	}

	private async removeException(exception: StyleException): Promise<void> {
		const confirmed = await confirmAction(this.app, 'Remove exception', `Remove the exception for ${exception.forms.map(form => `“${form}”`).join(', ')}? The text is not changed.`, 'Remove');
		if (confirmed) await run(this.plugin, { kind: 'remove-exception', owner: this.owner, previous: exception });
	}
}

function termDescription(term: StyleTermBody): string {
	const parts = [term.variants.length ? `Flags ${term.variants.map(form => `“${form}”`).join(', ')}.` : 'Checks capitalization.'];
	if (term.matchCase) parts.push('Match case.');
	if (term.note) parts.push(term.note);
	return parts.join(' ');
}

const exceptionName = (exception: StyleExceptionBody): string =>
	exception.distinctFrom ? `${exception.forms.join(', ')} ≠ ${exception.distinctFrom}` : exception.forms.join(', ');

function exceptionDescription(exception: StyleExceptionBody): string {
	const parts = [exception.matchCase ? 'Match case.' : 'Any case.'];
	if (exception.distinctFrom) parts.push(`A different name from “${exception.distinctFrom}”, not a misspelling of it.`);
	if (exception.context) parts.push(`Only in sentences with “${exception.context}”.`);
	if (exception.note) parts.push(exception.note);
	return parts.join(' ');
}
