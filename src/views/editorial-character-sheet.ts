// Character style sheets in Manage style sheet: a picker for the character to add, and the dialog that edits one owner's
// sheet for one character (CS-01–CS-09). The dialog is scoped to that character and that owner: it never edits the
// general rules or another character's sheet. For a member book it also shows the Series sheet for the character, with
// Override, Disable and Clear override as the general rules have them. Editing changes analysis only, never prose.
import { FuzzySuggestModal, Modal, Notice, Setting, type App } from 'obsidian';
import type SagaPlugin from '../main';
import {
	VOICE_CONVENTIONS, conventionDefinition, type CharacterException, type CharacterExceptionBody, type CharacterOverride, type CharacterStyleSheet,
	type CharacterTerm, type CharacterTermBody, type ConventionDefinition, type EffectiveCharacterSheet, type StyleAvoid, type StyleAvoidBody,
	type StyleChange, type StyleOwnerKind, type VoiceConventionEntry, type VoiceConventionKey, type VoiceScope,
} from '../analysis/style-sheet';
import { confirmAction } from '../shared/confirm-action';
import { setSettingInfo } from '../shared/setting-info';
import { segmentedControl } from './editorial-view';

const SCOPES: readonly { id: '' | VoiceScope; label: string }[] = [
	{ id: '', label: 'Whole voice' }, { id: 'narration', label: 'Narration only' }, { id: 'dialogue', label: 'Dialogue only' },
];
const SCOPE_HELP = 'Whole voice: the narration of this character’s POV scenes and dialogue attributed to them. Narration only or Dialogue only limits the rule to one of the two (for example, a narrator who writes “Eleanor” while the character says “Mum” aloud).';

const splitForms = (text: string): string[] => text.split(/[,\n]/u).map(form => form.trim()).filter(Boolean);
const scopeText = (scope: VoiceScope | undefined): string => scope === 'narration' ? 'Narration only.' : scope === 'dialogue' ? 'Dialogue only.' : 'Whole voice.';
const ownerText = (owner: StyleOwnerKind): string => owner === 'project' ? 'this project' : 'this Series';

async function run(plugin: SagaPlugin, change: StyleChange, done?: () => void): Promise<boolean> {
	try { await plugin.editorialStyle.change(change); done?.(); return true; }
	catch (error) { new Notice(error instanceof Error ? error.message : String(error), 8000); return false; }
}

/** The characters a sheet can be added for: the Plot POV picker's characters, POV characters of this book first. */
export class CharacterPickerModal extends FuzzySuggestModal<{ path: string; label: string; pov: boolean }> {
	private readonly items: { path: string; label: string; pov: boolean }[];

	constructor(app: App, plugin: SagaPlugin, exclude: ReadonlySet<string>, title: string, private readonly choose: (path: string) => void) {
		super(app);
		const povs = plugin.editorialStyle.povCounts();
		this.items = plugin.narrativeLens.characterChoices().filter(choice => !exclude.has(choice.value))
			.map(choice => ({ path: choice.value, label: choice.label, pov: povs.has(choice.value) }))
			.sort((left, right) => Number(right.pov) - Number(left.pov) || left.label.localeCompare(right.label));
		this.setTitle(title);
		this.setPlaceholder(this.items.length ? 'Search characters…' : 'No characters found in the active Lore');
		this.emptyStateText = 'No matching character.';
	}

	getItems(): { path: string; label: string; pov: boolean }[] { return this.items; }
	getItemText(item: { label: string; pov: boolean }): string { return item.pov ? `${item.label} (POV)` : item.label; }
	onChooseItem(item: { path: string }): void { this.choose(item.path); }
}

type Section = 'conventions' | 'terminology' | 'avoid' | 'exceptions' | 'note';
const SECTIONS: readonly { id: Section; label: string }[] = [
	{ id: 'conventions', label: 'Conventions' }, { id: 'terminology', label: 'Terminology' }, { id: 'avoid', label: 'Avoid' },
	{ id: 'exceptions', label: 'Exceptions' }, { id: 'note', label: 'Note' },
];

interface TermDraft { previous: CharacterTerm | null; overrideOf: string | null; preferred: string; variants: string; matchCase: boolean; scope: '' | VoiceScope; note: string }
interface AvoidDraft { previous: StyleAvoid | null; overrideOf: string | null; forms: string; matchCase: boolean; scope: '' | VoiceScope; note: string }
interface ExceptionDraft { previous: CharacterException | null; forms: string; matchCase: boolean; context: string; distinctFrom: string; scope: '' | VoiceScope; note: string }

/** One owner's sheet for one character. */
export class CharacterStyleSheetModal extends Modal {
	private section: Section = 'conventions';
	private termDraft: TermDraft | null = null;
	private avoidDraft: AvoidDraft | null = null;
	private exceptionDraft: ExceptionDraft | null = null;
	private unsubscribe: (() => void) | null = null;
	private projectId: string | null = null;

	/** The sheets this dialog edits or shows, by stable ID: renames, moves and reassignment change their character path. */
	private sheetId: string | null = null;
	private seriesSheetId: string | null = null;

	constructor(private readonly plugin: SagaPlugin, private readonly owner: StyleOwnerKind, private character: string) { super(plugin.app); }

	onOpen(): void {
		this.modalEl.addClass('saga-style-modal');
		this.contentEl.addClass('saga-editorial-panel', 'saga-style-manage');
		this.projectId = this.plugin.editorialStyle.scope()?.projectId ?? null;
		this.unsubscribe = this.plugin.editorialStyle.subscribe(() => {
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

	private get member(): boolean { return this.owner === 'project' && !!this.plugin.editorialStyle.scope()?.seriesId; }

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		const service = this.plugin.editorialStyle, style = service.style();
		const problem = style.stored.problems.find(entry => entry.owner === this.owner);
		if (problem) { contentEl.createDiv({ cls: 'saga-replace-warning', text: problem.message }); return; }
		const record = this.owner === 'project' ? style.stored.project : style.stored.series;
		const seriesSheets = this.member ? style.stored.series?.characters ?? [] : [];
		// Follow the sheets by ID, so an edit after a rename or reassignment never creates a second sheet at the old path.
		const followed = (this.sheetId ? record?.characters?.find(entry => entry.id === this.sheetId) : undefined)
			?? (this.seriesSheetId ? seriesSheets.find(entry => entry.id === this.seriesSheetId) : undefined);
		if (followed) this.character = followed.character;
		else if (this.sheetId) { new Notice('This character style sheet was removed.'); this.close(); return; }
		const sheet = record?.characters?.find(entry => entry.character === this.character) ?? null;
		const series = seriesSheets.find(entry => entry.character === this.character) ?? null;
		this.sheetId = sheet?.id ?? null;
		this.seriesSheetId = series?.id ?? null;
		const name = service.characterName(this.character);
		this.titleEl.setText(`${name}: ${this.owner === 'project' ? 'this project' : 'Series'} style sheet`);
		const effective = style.characters.find(entry => entry.character === this.character) ?? null;
		contentEl.createDiv({ cls: 'saga-editorial-muted', text: `Rules for ${name}’s voice in ${ownerText(this.owner)}. In that voice they decide first, before the general rules and exceptions.` });
		segmentedControl(contentEl, 'Character style sheet sections', SECTIONS, this.section, section => { this.section = section; this.render(); }, { tabs: true });
		const body = contentEl.createDiv('saga-style-manage-body');
		switch (this.section) {
			case 'conventions': this.renderConventions(body, sheet, effective); break;
			case 'terminology': this.renderTerms(body, sheet, series); break;
			case 'avoid': this.renderAvoid(body, sheet, series); break;
			case 'exceptions': this.renderExceptions(body, sheet, series); break;
			case 'note': this.renderNote(body, sheet); break;
		}
	}

	private change(change: StyleChange, done?: () => void): void { void run(this.plugin, change, done); }

	private renderConventions(body: HTMLElement, sheet: CharacterStyleSheet | null, effective: EffectiveCharacterSheet | null): void {
		body.createDiv({ cls: 'saga-editorial-muted', text: 'Only these conventions can differ for a character; punctuation stays the book’s house style.' });
		for (const key of VOICE_CONVENTIONS) {
			const definition = conventionDefinition(key);
			const setting = new Setting(body).setName(definition.label);
			setSettingInfo(setting, definition.help);
			const entry = sheet?.conventions[key];
			const inherited = this.member ? effective?.conventions[key].seriesValue ?? null : null;
			setting.setDesc(entry ? scopeText(entry.scope) : 'Same as the book unless set.');
			this.conventionControl(setting.controlEl, key, definition, entry, inherited);
		}
	}

	/** Same as the book (or, for a member, the Series sheet), a value, or Any (not checked); and the scope it applies in. */
	private conventionControl(parent: HTMLElement, key: VoiceConventionKey, definition: ConventionDefinition, entry: VoiceConventionEntry | undefined, inherited: string | number | null): void {
		const line = parent.createDiv('saga-style-convention-control');
		const select = line.createEl('select', { cls: 'dropdown', attr: { 'aria-label': definition.label } });
		select.createEl('option', { value: '', text: this.member ? `Inherit${inherited !== null ? ` (Series: ${definition.options?.find(option => option.id === inherited)?.label ?? `below ${inherited}`})` : ''}` : 'Same as the book' });
		if (definition.options) for (const option of definition.options) select.createEl('option', { value: option.id, text: option.label });
		else select.createEl('option', { value: 'number', text: 'Spell out below…' });
		select.createEl('option', { value: 'allow', text: 'Any (not checked)' });
		select.value = !entry ? '' : 'allow' in entry ? 'allow' : definition.options ? String(entry.value) : 'number';
		const scope = line.createEl('select', { cls: 'dropdown', attr: { 'aria-label': `${definition.label} applies in` } });
		for (const option of SCOPES) scope.createEl('option', { value: option.id, text: option.label });
		scope.value = entry?.scope ?? '';
		scope.disabled = !entry;
		let input: HTMLInputElement | null = null;
		const commit = (next: VoiceConventionEntry | null) => this.change({ kind: 'character-convention', owner: this.owner, character: this.character, key, entry: next });
		const withScope = (next: VoiceConventionEntry): VoiceConventionEntry => scope.value ? { ...next, scope: scope.value as VoiceScope } : next;
		if (!definition.options) {
			input = line.createEl('input', { type: 'number', cls: 'saga-style-number', attr: { min: String(definition.range!.min), max: String(definition.range!.max), 'aria-label': `${definition.label} value`, placeholder: '10' } });
			input.value = entry && 'value' in entry ? String(entry.value) : '';
			input.disabled = select.value !== 'number';
			input.addEventListener('change', () => {
				const value = Number(input!.value);
				if (!input!.value || !Number.isInteger(value) || value < definition.range!.min || value > definition.range!.max) {
					new Notice(`Enter a whole number from ${definition.range!.min} to ${definition.range!.max}.`); return;
				}
				commit(withScope({ value }));
			});
		}
		select.addEventListener('change', () => {
			const value = select.value;
			if (value === '') commit(null);
			else if (value === 'allow') commit(withScope({ allow: true }));
			else if (value === 'number' && input) { input.disabled = false; input.focus(); if (input.value) input.dispatchEvent(new Event('change')); }
			else commit(withScope({ value }));
		});
		scope.addEventListener('change', () => {
			if (!entry) return;
			const next: VoiceConventionEntry = 'allow' in entry ? { allow: true } : { value: entry.value };
			commit(withScope(next));
		});
	}

	private scopeSetting(box: HTMLElement, draft: { scope: '' | VoiceScope }): void {
		const setting = new Setting(box).setName('Applies in').addDropdown(dropdown => {
			for (const option of SCOPES) dropdown.addOption(option.id, option.label);
			dropdown.setValue(draft.scope).onChange(value => { draft.scope = value as '' | VoiceScope; });
		});
		setSettingInfo(setting, SCOPE_HELP);
	}

	// ----- Terminology -----

	private renderTerms(body: HTMLElement, sheet: CharacterStyleSheet | null, series: CharacterStyleSheet | null): void {
		const add = body.createDiv('saga-editorial-controls').createEl('button', { text: 'Add rule', attr: { type: 'button' } });
		add.addEventListener('click', () => { this.termDraft = { previous: null, overrideOf: null, preferred: '', variants: '', matchCase: false, scope: '', note: '' }; this.render(); });
		if (this.termDraft) this.renderTermEditor(body, this.termDraft);
		const list = body.createDiv('saga-style-list');
		if (!sheet?.terms.length) list.createDiv({ cls: 'saga-editorial-muted', text: 'No terminology rules here.' });
		for (const term of sheet?.terms ?? []) {
			const setting = new Setting(list).setName(term.preferred).setDesc(termDescription(term));
			setting.addExtraButton(button => button.setIcon('pencil').setTooltip('Edit').onClick(() => {
				this.termDraft = { previous: term, overrideOf: null, preferred: term.preferred, variants: term.variants.join(', '), matchCase: term.matchCase, scope: term.scope ?? '', note: term.note ?? '' };
				this.render();
			}));
			setting.addExtraButton(button => button.setIcon('x').setTooltip('Remove').onClick(() => {
				void this.confirmRemove(`Remove the rule for “${term.preferred}”?`, { kind: 'character-remove-term', owner: this.owner, character: this.character, previous: term });
			}));
		}
		if (!series?.terms.length) return;
		list.createEl('h4', { cls: 'saga-style-list-heading', text: 'From the Series' });
		const overrides = new Map((sheet?.overrides ?? []).map(override => [override.ruleId, override]));
		for (const term of series.terms) {
			const override = overrides.get(term.id);
			const state = override?.action === 'disable' ? 'Disabled for this book.' : override && 'term' in override ? `Overridden here: prefer “${override.term.preferred}”.` : 'Inherited.';
			const setting = new Setting(list).setName(term.preferred).setDesc(`${termDescription(term)} ${state}`);
			this.overrideButtons(setting, term.id, override, () => {
				this.termDraft = { previous: null, overrideOf: term.id, preferred: term.preferred, variants: term.variants.join(', '), matchCase: term.matchCase, scope: term.scope ?? '', note: term.note ?? '' };
				this.render();
			});
		}
	}

	private renderTermEditor(body: HTMLElement, draft: TermDraft): void {
		const box = body.createDiv('saga-style-editor');
		box.createEl('h4', { text: draft.overrideOf ? 'Override the Series rule for this book' : draft.previous ? 'Edit rule' : 'New rule' });
		new Setting(box).setName('Preferred form').addText(text => text.setValue(draft.preferred).onChange(value => { draft.preferred = value; }));
		const variants = new Setting(box).setName('Variants to flag').addText(text => text.setPlaceholder('Comma-separated').setValue(draft.variants).onChange(value => { draft.variants = value; }));
		setSettingInfo(variants, 'Forms reported as deviations in this character’s voice, matched as whole words. Leave empty with Match case on to check only capitalization.');
		new Setting(box).setName('Match case').addToggle(toggle => toggle.setValue(draft.matchCase).onChange(value => { draft.matchCase = value; }));
		this.scopeSetting(box, draft);
		new Setting(box).setName('Note').addText(text => text.setPlaceholder('Optional').setValue(draft.note).onChange(value => { draft.note = value; }));
		new Setting(box)
			.addButton(button => button.setButtonText('Cancel').onClick(() => { this.termDraft = null; this.render(); }))
			.addButton(button => button.setCta().setButtonText('Save').onClick(() => {
				const term: CharacterTermBody = { preferred: draft.preferred, variants: splitForms(draft.variants), matchCase: draft.matchCase,
					...(draft.scope ? { scope: draft.scope } : {}), ...(draft.note.trim() ? { note: draft.note } : {}) };
				const change: StyleChange = draft.overrideOf
					? { kind: 'character-override', character: this.character, ruleId: draft.overrideOf, override: { ruleId: draft.overrideOf, action: 'replace', term } }
					: { kind: 'character-term', owner: this.owner, character: this.character, previous: draft.previous, term };
				this.change(change, () => { this.termDraft = null; this.render(); });
			}));
	}

	// ----- Avoid -----

	private renderAvoid(body: HTMLElement, sheet: CharacterStyleSheet | null, series: CharacterStyleSheet | null): void {
		body.createDiv({ cls: 'saga-editorial-muted', text: 'Words this character never uses. They are reported in the character’s voice, with no replacement.' });
		const add = body.createDiv('saga-editorial-controls').createEl('button', { text: 'Add avoided words', attr: { type: 'button' } });
		add.addEventListener('click', () => { this.avoidDraft = { previous: null, overrideOf: null, forms: '', matchCase: false, scope: '', note: '' }; this.render(); });
		if (this.avoidDraft) this.renderAvoidEditor(body, this.avoidDraft);
		const list = body.createDiv('saga-style-list');
		if (!sheet?.avoid.length) list.createDiv({ cls: 'saga-editorial-muted', text: 'No avoided words here.' });
		for (const rule of sheet?.avoid ?? []) {
			const setting = new Setting(list).setName(rule.forms.join(', ')).setDesc(avoidDescription(rule));
			setting.addExtraButton(button => button.setIcon('pencil').setTooltip('Edit').onClick(() => {
				this.avoidDraft = { previous: rule, overrideOf: null, forms: rule.forms.join(', '), matchCase: rule.matchCase, scope: rule.scope ?? '', note: rule.note ?? '' };
				this.render();
			}));
			setting.addExtraButton(button => button.setIcon('x').setTooltip('Remove').onClick(() => {
				void this.confirmRemove(`Stop avoiding ${rule.forms.map(form => `“${form}”`).join(', ')}?`, { kind: 'character-remove-avoid', owner: this.owner, character: this.character, previous: rule });
			}));
		}
		if (!series?.avoid.length) return;
		list.createEl('h4', { cls: 'saga-style-list-heading', text: 'From the Series' });
		const overrides = new Map((sheet?.overrides ?? []).map(override => [override.ruleId, override]));
		for (const rule of series.avoid) {
			const override = overrides.get(rule.id);
			const state = override?.action === 'disable' ? 'Disabled for this book.' : override && 'avoid' in override ? `Overridden here: avoid ${override.avoid.forms.join(', ')}.` : 'Inherited.';
			const setting = new Setting(list).setName(rule.forms.join(', ')).setDesc(`${avoidDescription(rule)} ${state}`);
			this.overrideButtons(setting, rule.id, override, () => {
				this.avoidDraft = { previous: null, overrideOf: rule.id, forms: rule.forms.join(', '), matchCase: rule.matchCase, scope: rule.scope ?? '', note: rule.note ?? '' };
				this.render();
			});
		}
	}

	private renderAvoidEditor(body: HTMLElement, draft: AvoidDraft): void {
		const box = body.createDiv('saga-style-editor');
		box.createEl('h4', { text: draft.overrideOf ? 'Override the Series rule for this book' : draft.previous ? 'Edit avoided words' : 'New avoided words' });
		new Setting(box).setName('Forms to avoid').addText(text => text.setPlaceholder('Comma-separated').setValue(draft.forms).onChange(value => { draft.forms = value; }));
		new Setting(box).setName('Match case').addToggle(toggle => toggle.setValue(draft.matchCase).onChange(value => { draft.matchCase = value; }));
		this.scopeSetting(box, draft);
		new Setting(box).setName('Note').addText(text => text.setPlaceholder('Optional').setValue(draft.note).onChange(value => { draft.note = value; }));
		new Setting(box)
			.addButton(button => button.setButtonText('Cancel').onClick(() => { this.avoidDraft = null; this.render(); }))
			.addButton(button => button.setCta().setButtonText('Save').onClick(() => {
				const avoid: StyleAvoidBody = { forms: splitForms(draft.forms), matchCase: draft.matchCase, ...(draft.scope ? { scope: draft.scope } : {}), ...(draft.note.trim() ? { note: draft.note } : {}) };
				const change: StyleChange = draft.overrideOf
					? { kind: 'character-override', character: this.character, ruleId: draft.overrideOf, override: { ruleId: draft.overrideOf, action: 'replace', avoid } }
					: { kind: 'character-avoid', owner: this.owner, character: this.character, previous: draft.previous, avoid };
				this.change(change, () => { this.avoidDraft = null; this.render(); });
			}));
	}

	// ----- Exceptions -----

	private renderExceptions(body: HTMLElement, sheet: CharacterStyleSheet | null, series: CharacterStyleSheet | null): void {
		body.createDiv({ cls: 'saga-editorial-muted', text: 'Forms permitted in this character’s voice: never reported there, whatever the general rules say.' });
		const add = body.createDiv('saga-editorial-controls').createEl('button', { text: 'Add exception', attr: { type: 'button' } });
		add.addEventListener('click', () => { this.exceptionDraft = { previous: null, forms: '', matchCase: false, context: '', distinctFrom: '', scope: '', note: '' }; this.render(); });
		if (this.exceptionDraft) this.renderExceptionEditor(body, this.exceptionDraft);
		const list = body.createDiv('saga-style-list');
		if (!sheet?.exceptions.length) list.createDiv({ cls: 'saga-editorial-muted', text: 'No exceptions here.' });
		for (const exception of sheet?.exceptions ?? []) {
			const setting = new Setting(list).setName(exceptionTitle(exception)).setDesc(exceptionDescription(exception));
			setting.addExtraButton(button => button.setIcon('pencil').setTooltip('Edit').onClick(() => {
				this.exceptionDraft = { previous: exception, forms: exception.forms.join(', '), matchCase: exception.matchCase, context: exception.context ?? '',
					distinctFrom: exception.distinctFrom ?? '', scope: exception.scope ?? '', note: exception.note ?? '' };
				this.render();
			}));
			setting.addExtraButton(button => button.setIcon('x').setTooltip('Remove').onClick(() => {
				void this.confirmRemove(`Remove the exception for ${exception.forms.map(form => `“${form}”`).join(', ')}?`, { kind: 'character-remove-exception', owner: this.owner, character: this.character, previous: exception });
			}));
		}
		if (!series?.exceptions.length) return;
		list.createEl('h4', { cls: 'saga-style-list-heading', text: 'From the Series' });
		const disabled = new Set((sheet?.overrides ?? []).filter(override => override.action === 'disable').map(override => override.ruleId));
		for (const exception of series.exceptions) {
			const setting = new Setting(list).setName(exceptionTitle(exception)).setDesc(`${exceptionDescription(exception)} ${disabled.has(exception.id) ? 'Disabled for this book.' : 'Inherited.'}`);
			setting.addButton(button => disabled.has(exception.id)
				? button.setButtonText('Clear override').onClick(() => this.change({ kind: 'character-override', character: this.character, ruleId: exception.id, override: null }))
				: button.setButtonText('Disable').onClick(() => this.change({ kind: 'character-override', character: this.character, ruleId: exception.id, override: { ruleId: exception.id, action: 'disable' } })));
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
		setSettingInfo(distinct, 'For a name this character uses that looks like a Lore name (a nickname): only that pairing stops being reported, in this voice.');
		this.scopeSetting(box, draft);
		new Setting(box).setName('Note').addText(text => text.setPlaceholder('Optional').setValue(draft.note).onChange(value => { draft.note = value; }));
		new Setting(box)
			.addButton(button => button.setButtonText('Cancel').onClick(() => { this.exceptionDraft = null; this.render(); }))
			.addButton(button => button.setCta().setButtonText('Save').onClick(() => {
				const exception: CharacterExceptionBody = { forms: splitForms(draft.forms), matchCase: draft.matchCase,
					...(draft.context.trim() ? { context: draft.context } : {}), ...(draft.distinctFrom.trim() ? { distinctFrom: draft.distinctFrom } : {}),
					...(draft.scope ? { scope: draft.scope } : {}), ...(draft.note.trim() ? { note: draft.note } : {}) };
				this.change({ kind: 'character-exception', owner: this.owner, character: this.character, previous: draft.previous, exception }, () => { this.exceptionDraft = null; this.render(); });
			}));
	}

	// ----- Note -----

	private renderNote(body: HTMLElement, sheet: CharacterStyleSheet | null): void {
		body.createDiv({ cls: 'saga-editorial-muted', text: 'For reference only: shown in the Style sheet tab, never checked.' });
		let note = sheet?.note ?? '';
		new Setting(body).setName('Voice note').addTextArea(area => {
			area.setPlaceholder('For example: clipped, sensory, never abstract.').setValue(note).onChange(value => { note = value; });
			area.inputEl.rows = 4;
		});
		new Setting(body).addButton(button => button.setCta().setButtonText('Save note').onClick(() => {
			this.change({ kind: 'character-note', owner: this.owner, character: this.character, note }, () => new Notice('Note saved.'));
		}));
	}

	// ----- Shared -----

	private overrideButtons(setting: Setting, ruleId: string, override: CharacterOverride | undefined, edit: () => void): void {
		if (override) {
			setting.addButton(button => button.setButtonText('Clear override').onClick(() => this.change({ kind: 'character-override', character: this.character, ruleId, override: null })));
			return;
		}
		setting.addButton(button => button.setButtonText('Override').onClick(edit));
		setting.addButton(button => button.setButtonText('Disable').onClick(() => this.change({ kind: 'character-override', character: this.character, ruleId, override: { ruleId, action: 'disable' } })));
	}

	private async confirmRemove(question: string, change: StyleChange): Promise<void> {
		if (await confirmAction(this.app, 'Remove', `${question} The text is not changed.`, 'Remove')) this.change(change);
	}
}

function termDescription(term: CharacterTerm): string {
	const parts = [term.variants.length ? `Flags ${term.variants.map(form => `“${form}”`).join(', ')}.` : 'Checks capitalization.'];
	if (term.matchCase) parts.push('Match case.');
	parts.push(scopeText(term.scope));
	if (term.note) parts.push(term.note);
	return parts.join(' ');
}

function avoidDescription(rule: StyleAvoid): string {
	return [rule.matchCase ? 'Match case.' : 'Any case.', scopeText(rule.scope), rule.note ?? ''].filter(Boolean).join(' ');
}

const exceptionTitle = (exception: CharacterException): string =>
	exception.distinctFrom ? `${exception.forms.join(', ')} ≠ ${exception.distinctFrom}` : exception.forms.join(', ');

function exceptionDescription(exception: CharacterException): string {
	const parts = [exception.matchCase ? 'Match case.' : 'Any case.'];
	if (exception.distinctFrom) parts.push(`A different name from “${exception.distinctFrom}”, not a misspelling of it.`);
	if (exception.context) parts.push(`Only in sentences with “${exception.context}”.`);
	parts.push(scopeText(exception.scope));
	if (exception.note) parts.push(exception.note);
	return parts.join(' ');
}
