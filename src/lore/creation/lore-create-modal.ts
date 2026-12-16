import { Modal, Notice, Setting, TFile, TFolder, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import { configuredPathContains, configuredPathKey, effectiveLoreAssociatedProperties } from '../../core/projects';
import { bindSearchDropdown } from '../../shared/search-dropdown';
import { bindLorePropertyLinks, retargetDraftLinks } from '../details/lore-property-links';
import { exactTemplates } from './lore-template-assignments';
import { LoreTemplateAccess } from './lore-template-access';
import { applyObsidianPropertyTypes, readObsidianPropertyTypes } from '../types/lore-property-types';
import { readHistoryTemplate } from '../history/templates/lore-history-template';
import { resolveHistoryOwner } from '../history/storage/lore-history-owner';
import type { LoreCreationContext, LoreCreateInput } from './lore-create';
import {
	chooseAssignedTemplate,
	fieldKey,
	parseLoreTemplate,
	retainMatchingTemplateFields,
	validateTemplateFieldValues,
	type LoreTypePropertyValue,
	type ParsedLoreTemplate,
	type TemplateField,
	type TemplateFieldValues,
} from './lore-template';
import { loreAssociatedPropertiesFor, type LoreAssociatedProperty } from '../types/lore-associated-properties';
import { resolveLoreType } from '../types/lore-type-identity';
import { LORE_ACTIVE_IMAGE_PROPERTY, LORE_IMAGES_PROPERTY } from '../images/lore-images';
import { GEOGRAPHY_KEYS, LOCATION_KINDS } from '../../maps/locations/geography';
import {
	createAndLinkLoreNote,
	currentLoreSelection,
	loreCollisions,
	normalizeLoreAliases,
	validLoreTitle,
	type LoreInvocation,
} from './lore-create';

export class LoreCreateModal extends Modal {
	private destination: TFolder;
	private destinationPath: string;
	/** Text in the destination search field; creation needs it to name the chosen folder. */
	private destinationQuery: string;
	/** Property links inserted from suggestions, kept pointing at their notes across destination/title changes. */
	private chosenLinks = new Map<string, TFile>();
	/**
	 * Drafts of the chosen Lore type's Saga properties (those Lore Details shows), by YAML key. A key
	 * absent here keeps whatever the template provides; switching type keeps drafts but only the
	 * current type's properties are shown and written.
	 */
	private typeDrafts = new Map<string, string | null>();
	/** Location Parent: undefined = template value, null = cleared, TFile = chosen; `parentText` is the field. */
	private parentDraft: TFile | null | undefined;
	private parentText: string | undefined;
	private populationDraft: string | undefined;
	private suggestedTitle: string;
	private title: string;
	private aliases = '';
	private includeOriginalAlias = false;
	private seriesWide = false;
	private selectedIds = new Set<string>();
	private loreType: string | null = null;
	private templatePath: string | null = null;
	private templateContent: string | null = null;
	private parsed: ParsedLoreTemplate | null = null;
	private fields: TemplateFieldValues = {};
	private templateGeneration = 0;
	private creating = false;
	private message = '';
	private access: LoreTemplateAccess;
	private choiceSnapshot = '';
	private propertyTypeSnapshot = '';
	private withoutHistoryDefaults = false;
	private creationRepair: LoreCreationContext['history'];

	constructor(app: App, private plugin: SagaPlugin, private invocation: LoreInvocation) {
		super(app);
		const root = invocation.loreRoot === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(invocation.loreRoot);
		if (!(root instanceof TFolder)) throw new Error('The active lore root is unavailable.');
		this.destination = root;
		this.destinationPath = root.path || '/';
		this.destinationQuery = '';
		this.suggestedTitle = invocation.selection.trim().replace(/\s+/gu, ' ');
		this.title = this.suggestedTitle;
		this.access = new LoreTemplateAccess(app, () => plugin.settings.loreTemplateFolder, plugin.lorePreparation);
	}

	onOpen(): void {
		this.modalEl.addClass('saga-add-lore-modal');
		this.titleEl.setText('Add lore');
		this.render();
		void this.refreshTemplate();
	}
	onClose(): void { ++this.templateGeneration; this.contentEl.empty(); }

	private folders(): TFolder[] {
		const root = this.invocation.loreRoot === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(this.invocation.loreRoot);
		if (!(root instanceof TFolder)) return [];
		const result: TFolder[] = [];
		const visit = (folder: TFolder) => {
			result.push(folder);
			for (const child of folder.children) if (child instanceof TFolder) visit(child);
		};
		visit(root);
		return result.sort((a, b) => (a.path || '/').localeCompare(b.path || '/', undefined, { numeric: true, sensitivity: 'base' }));
	}

	/** Where the new note will be created; links in property drafts resolve from here. */
	private provisionalPath(): string {
		const folder = configuredPathKey(this.destination.path || '/');
		return `${folder ? `${folder}/` : ''}${this.title.trim() || 'Untitled'}.md`;
	}

	/** The Lore root's vault path prefix; destinations are entered relative to it. */
	private rootKey(): string { return configuredPathKey(this.invocation.loreRoot); }

	/** A folder's path below the Lore root ('' for the root itself). */
	private relativePath(folder: TFolder): string {
		const root = this.rootKey(), path = configuredPathKey(folder.path || '/');
		return !root ? path : path === root ? '' : path.slice(root.length + 1);
	}

	/** Only the active project's effective Lore root and its descendants are destinations. */
	private chooseDestination(relative: string): void {
		const root = this.rootKey(), trimmed = configuredPathKey(relative), path = [root, trimmed].filter(Boolean).join('/');
		const folder = path ? this.app.vault.getAbstractFileByPath(path) : this.app.vault.getRoot();
		if (!(folder instanceof TFolder) || !configuredPathContains(this.invocation.loreRoot, folder.path || '/')) return;
		this.destinationQuery = this.relativePath(folder);
		if (folder === this.destination) { this.render(); return; }
		const previousSource = this.provisionalPath();
		this.destination = folder;
		this.destinationPath = folder.path || '/';
		this.retargetLinks(previousSource);
		this.templatePath = null;
		void this.refreshTemplate();
	}

	private destinationConfirmed(): boolean { return this.destinationQuery === this.relativePath(this.destination); }

	/** Edited text/list property drafts keep their links' notes from the new location; template values stay verbatim. */
	private retargetLinks(previousSource: string): void {
		const context = { previousSource, source: this.provisionalPath(), title: this.title, chosen: this.chosenLinks,
			resolve: (linkpath: string, sourcePath: string) => this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath),
			linktext: (file: TFile, sourcePath: string) => this.app.metadataCache.fileToLinktext(file, sourcePath, true) };
		for (const field of this.parsed?.fields ?? []) {
			if (field.kind !== 'frontmatter' || !field.editable || (field.propertyType !== 'text' && field.propertyType !== 'list')) continue;
			const value = this.fields[field.key];
			if (value === undefined || JSON.stringify(value) === JSON.stringify(field.initialValue)) continue;
			if (typeof value === 'string') this.fields[field.key] = retargetDraftLinks(value, context);
			else if (Array.isArray(value)) this.fields[field.key] = value.map(item => retargetDraftLinks(item, context));
		}
	}

	private choices(): string[] {
		return exactTemplates(this.plugin.settings.loreTemplateAssignments, this.destination.path || '/')
			.filter(path => !!this.access.valid(path));
	}

	private async refreshTemplate(): Promise<void> {
		const generation = ++this.templateGeneration;
		const choices = this.choices();
		const previousParsed = this.parsed;
		this.choiceSnapshot = JSON.stringify(choices);
		const availability = this.access.availability();
		if (!availability.folder) this.message = availability.message ?? '';
		else if (exactTemplates(this.plugin.settings.loreTemplateAssignments, this.destination.path || '/').length > choices.length)
			this.message = 'An assigned template is unavailable. The note can be created without it.';
		else this.message = '';
		this.templatePath = chooseAssignedTemplate(choices, this.templatePath);
		this.parsed = null;
		this.templateContent = null;
		this.propertyTypeSnapshot = '';
		this.withoutHistoryDefaults = false;
		this.render();
		if (this.templatePath) {
			try {
				const [content, propertyTypes] = await Promise.all([
					this.access.read(this.templatePath),
					readObsidianPropertyTypes(this.app),
				]);
				if (generation !== this.templateGeneration) return;
				this.templateContent = content;
				this.parsed = applyObsidianPropertyTypes(parseLoreTemplate(content), propertyTypes);
				this.propertyTypeSnapshot = this.propertyTypeSignature(this.parsed);
			} catch (error) {
				if (generation !== this.templateGeneration) return;
				this.templatePath = null;
				this.message = error instanceof Error ? error.message : 'The template could not be read. Create without a template.';
			}
		}
		this.fields = retainMatchingTemplateFields(this.parsed, this.fields, previousParsed);
		this.render();
	}

	private propertyTypeSignature(parsed: ParsedLoreTemplate): string {
		return JSON.stringify(parsed.fields
			.filter(field => field.kind === 'frontmatter')
			.map(field => [field.key, field.propertyType]));
	}

	private section(name: string, description?: string): HTMLElement {
		const section = this.contentEl.createDiv('saga-add-lore-section');
		section.createEl('h3', { text: name });
		if (description) section.createEl('p', { text: description, cls: 'saga-add-lore-section-description' });
		return section;
	}

	private render(): void {
		const content = this.contentEl;
		content.empty();
		content.createEl('p', { text: `Create lore from “${this.invocation.selection}”`, cls: 'saga-add-lore-source' });

		const identity = this.section('Note identity');
		new Setting(identity).setName('Title').addText(text => {
			text.setValue(this.title).onChange(value => {
				this.title = value;
				this.includeOriginalAlias = value.trim() !== this.suggestedTitle;
				const hint = this.contentEl.querySelector<HTMLElement>('.saga-original-alias-hint');
				if (hint) hint.setText(this.includeOriginalAlias ? `Original wording will be saved as an alias: ${this.invocation.selection}` : '');
				this.renderCollisions();
			});
			text.inputEl.autocomplete = 'off';
		});
		new Setting(identity).setName('Other aliases').setDesc('One alias per line.').addTextArea(text => text.setValue(this.aliases)
			.onChange(value => { this.aliases = value; this.renderCollisions(); }));
		identity.createEl('p', { text: this.includeOriginalAlias ? `Original wording will be saved as an alias: ${this.invocation.selection}` : '',
			cls: 'saga-original-alias-hint' });
		new Setting(identity).setName('Lore type').setDesc('Optional classification for this lore note.').addDropdown(dropdown => {
			dropdown.addOption('', 'Unclassified');
			for (const loreType of this.plugin.getActiveLoreTypes()) dropdown.addOption(loreType, loreType);
			// The type decides which Saga properties (and which template fields) are shown.
			dropdown.setValue(this.loreType ?? '').onChange(value => { this.loreType = value || null; this.render(); });
		});
		this.renderTypeProperties(identity);

		const destination = this.section('Destination');
		const folderSetting = new Setting(destination).setName('Lore folder').addText(text => {
			// The effective Lore root is a fixed prefix; the field searches and names folders below it only.
			const input = text.inputEl, field = input.parentElement!.createDiv('saga-add-lore-folder-field');
			const rootLabel = this.rootKey() ? `${this.rootKey()}/` : '/';
			field.createSpan({ cls: 'saga-add-lore-folder-root', text: rootLabel, attr: { title: `Lore root: ${this.invocation.loreRoot}` } });
			const host = field.createDiv(); host.appendChild(input);
			input.type = 'search'; input.placeholder = 'Lore root'; input.setAttribute('aria-label', `Lore folder within ${rootLabel}`); input.autocomplete = 'off';
			text.setValue(this.destinationQuery);
			// Escape dismisses suggestions before it closes the dialog.
			input.addEventListener('keydown', event => { if (event.key === 'Escape' && input.getAttribute('aria-expanded') === 'true') event.stopPropagation(); });
			input.addEventListener('input', () => {
				this.destinationQuery = input.value;
				folderSetting.setDesc(this.destinationConfirmed() ? '' : 'Choose a folder from the list.');
			});
			// An exact typed path (empty for the root itself) counts as choosing it.
			input.addEventListener('change', () => {
				const typed = configuredPathKey(input.value);
				if (this.folders().some(folder => this.relativePath(folder) === typed)) this.chooseDestination(typed);
			});
			bindSearchDropdown(host, input, 'add-lore-destination',
				() => this.folders().map(folder => {
					const relative = this.relativePath(folder);
					return relative ? { title: relative, path: relative } : { title: folder.name || '/', path: '', detail: 'Lore root' };
				}),
				choice => this.chooseDestination(choice.path), undefined, false, false);
		});
		if (!this.destinationConfirmed()) folderSetting.setDesc('Choose a folder from the list.');

		this.renderApplicability();
		this.renderTemplate();

		const collisions = content.createDiv({ cls: 'saga-lore-collisions', attr: { 'aria-live': 'polite' } });
		this.renderCollisions(collisions);
		if (this.message) content.createEl('p', { text: this.message, cls: 'saga-add-lore-message mod-warning', attr: { role: 'status' } });
		if (this.creationRepair) new Setting(content).setName('Unfinished lore creation').addButton(button => button.setButtonText('Review recovery').onClick(() => this.plugin.historyUI.repairCreation(this.creationRepair!.owner)));

		const actions = content.createDiv('saga-add-lore-actions');
		new Setting(actions)
			.addButton(button => button.setButtonText('Cancel').setDisabled(this.creating).onClick(() => this.close()))
			.addButton(button => button.setButtonText(this.creating ? 'Creating…' : 'Create lore note')
				.setCta().setDisabled(this.creating).onClick(() => { void this.submit(); }));
	}

	private renderApplicability(): void {
		const scope = this.plugin.loreIndex.effectiveScope;
		if (scope.source !== 'series') return;
		const section = this.section('Applicability', 'Choose Series-wide or one or more books.');
		const choices = section.createDiv('saga-add-lore-book-choices');
		const bookButtons = new Map<string, HTMLButtonElement>();
		let wideButton: HTMLButtonElement;
		const sync = () => {
			wideButton.setAttr('aria-pressed', String(this.seriesWide));
			for (const [id, button] of bookButtons) button.setAttr('aria-pressed', String(!this.seriesWide && this.selectedIds.has(id)));
		};
		const addChoice = (label: string, pressed: boolean, onClick: () => void): HTMLButtonElement => {
			const button = choices.createEl('button', { text: label, cls: 'saga-add-lore-choice',
				attr: { type: 'button', 'aria-pressed': String(pressed) } });
			button.addEventListener('click', onClick);
			return button;
		};
		wideButton = addChoice('Series-wide', this.seriesWide, () => { this.seriesWide = true; sync(); });
		for (const project of this.plugin.settings.projects.filter(item => item.seriesId === scope.seriesId)) {
			const button = addChoice(project.name, !this.seriesWide && this.selectedIds.has(project.id), () => {
				this.seriesWide = false;
				if (this.selectedIds.has(project.id)) this.selectedIds.delete(project.id); else this.selectedIds.add(project.id);
				sync();
			});
			bookButtons.set(project.id, button);
		}
	}

	/** The chosen type's Saga properties exactly as Lore Details shows them: associated choices, and Geography for Location. */
	private typeDefinition(): { associated: readonly LoreAssociatedProperty[]; location: boolean } {
		const associated = loreAssociatedPropertiesFor(effectiveLoreAssociatedProperties(this.plugin.settings, this.invocation.projectId), this.loreType)
			.filter(property => !!property.key && ![LORE_IMAGES_PROPERTY, LORE_ACTIVE_IMAGE_PROPERTY].includes(property.key));
		const location = !!this.loreType && resolveLoreType(this.plugin.getActiveLoreCatalog(), this.loreType).status === 'eligible';
		return { associated, location };
	}

	/** Normalized keys of the shown type properties; the template section hides its own fields for them. */
	private typeKeys(): Set<string> {
		const { associated, location } = this.typeDefinition();
		return new Set([...associated.map(property => property.key), ...(location ? Object.values(GEOGRAPHY_KEYS) : [])].map(fieldKey));
	}

	private templateScalar(key: string): string | null {
		const value = this.parsed?.fields.find(field => field.kind === 'frontmatter' && fieldKey(field.label) === fieldKey(key))?.initialValue;
		return typeof value === 'string' && value ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
	}

	/** Expanded directly under Lore type; absent for types without visible Saga properties. Drafts only. */
	private renderTypeProperties(parent: HTMLElement): void {
		const { associated, location } = this.typeDefinition();
		if (!associated.length && !location) return;
		const section = parent.createDiv({ cls: 'saga-add-lore-type-properties', attr: { role: 'group', 'aria-label': `${this.loreType} properties` } });
		const choice = (label: string, key: string, choices: readonly string[]) => {
			const current = this.typeDrafts.has(key) ? this.typeDrafts.get(key)! : this.templateScalar(key);
			new Setting(section).setName(label).addDropdown(dropdown => {
				dropdown.addOption('', 'Not set');
				for (const value of choices) dropdown.addOption(value, value);
				// A template value outside the configured choices stays visible, as in Lore Details.
				if (current && !choices.includes(current)) dropdown.addOption(current, `${current} (needs correction)`);
				dropdown.setValue(current ?? '').onChange(value => { this.typeDrafts.set(key, value || null); });
			});
		};
		for (const property of associated) choice(property.label, property.key, property.choices);
		if (!location) return;
		choice('Kind', GEOGRAPHY_KEYS.kind, LOCATION_KINDS);
		const parentSetting = new Setting(section).setName('Parent').addText(text => {
			const input = text.inputEl, field = input.parentElement!.createDiv('saga-add-lore-parent-field'); field.appendChild(input);
			input.type = 'search'; input.placeholder = 'Choose location'; input.autocomplete = 'off'; input.setAttribute('aria-label', 'Parent location');
			const template = this.templateScalar(GEOGRAPHY_KEYS.parent);
			const templateFile = template?.startsWith('[[') ? this.app.metadataCache.getFirstLinkpathDest(template.slice(2, -2), this.provisionalPath()) : null;
			text.setValue(this.parentText ?? (this.parentDraft === undefined ? templateFile?.basename ?? template ?? '' : this.parentDraft?.basename ?? ''));
			input.addEventListener('keydown', event => { if (event.key === 'Escape' && input.getAttribute('aria-expanded') === 'true') event.stopPropagation(); });
			input.addEventListener('input', () => {
				this.parentText = input.value;
				if (!input.value.trim()) this.parentDraft = null;
				parentSetting.setDesc(this.parentConfirmed() ? '' : 'Choose a location from the list.');
			});
			bindSearchDropdown(field, input, 'add-lore-parent', () => {
				const resolve = (type: string | null | undefined) => resolveLoreType(this.plugin.getActiveLoreCatalog(), type).status === 'eligible';
				return this.plugin.loreIndex.all().filter(candidate => resolve(candidate.loreType)).map(candidate => ({ title: candidate.title, path: candidate.path }));
			}, candidate => {
				const file = this.app.vault.getAbstractFileByPath(candidate.path);
				if (!(file instanceof TFile)) return;
				this.parentDraft = file; this.parentText = file.basename; input.value = file.basename; parentSetting.setDesc('');
			}, undefined, false, false);
		});
		if (!this.parentConfirmed()) parentSetting.setDesc('Choose a location from the list.');
		new Setting(section).setName('Population').addText(text => {
			text.inputEl.setAttribute('inputmode', 'numeric'); text.inputEl.autocomplete = 'off';
			text.setPlaceholder('Not set').setValue(this.populationDraft ?? this.templateScalar(GEOGRAPHY_KEYS.population) ?? '')
				.onChange(value => { this.populationDraft = value; });
		});
	}

	/** Typed Parent text must name the chosen location (or be empty, or untouched). */
	private parentConfirmed(): boolean {
		return this.parentText === undefined || !this.parentText.trim() || (this.parentDraft instanceof TFile && this.parentText === this.parentDraft.basename);
	}

	/** Chosen values for the current type, validated against the current configuration. Throws a reviewable message. */
	private typePropertyValues(): LoreTypePropertyValue[] {
		const { associated, location } = this.typeDefinition(), values: LoreTypePropertyValue[] = [];
		const choice = (label: string, key: string, choices: readonly string[]) => {
			if (!this.typeDrafts.has(key)) return;
			const value = this.typeDrafts.get(key)!;
			if (value !== null && !choices.includes(value) && value !== this.templateScalar(key)) throw new Error(`${label} choices changed. Review ${label} and try again.`);
			values.push({ key, value });
		};
		for (const property of associated) choice(property.label, property.key, property.choices);
		if (!location) return values;
		choice('Kind', GEOGRAPHY_KEYS.kind, LOCATION_KINDS);
		if (!this.parentConfirmed()) throw new Error('Choose a parent location from the list.');
		if (this.parentDraft === null) values.push({ key: GEOGRAPHY_KEYS.parent, value: null });
		else if (this.parentDraft) {
			const parent = this.parentDraft, candidate = this.plugin.loreIndex.get(parent.path);
			if (this.app.vault.getAbstractFileByPath(parent.path) !== parent || !candidate
				|| resolveLoreType(this.plugin.getActiveLoreCatalog(), candidate.loreType).status !== 'eligible') throw new Error('The chosen parent is no longer Location Lore. Choose it again.');
			let link = this.app.metadataCache.fileToLinktext(parent, this.provisionalPath(), true);
			// A bare name equal to the new note's title would resolve to the new note itself.
			if (!link.includes('/') && link.toLocaleLowerCase() === this.title.trim().toLocaleLowerCase()) link = parent.path.replace(/\.md$/iu, '');
			values.push({ key: GEOGRAPHY_KEYS.parent, value: `[[${link}]]` });
		}
		if (this.populationDraft !== undefined) {
			const text = this.populationDraft.trim();
			if (!text) values.push({ key: GEOGRAPHY_KEYS.population, value: null });
			else if (!/^\d+$/u.test(text) || !Number.isSafeInteger(Number(text))) throw new Error('Population must be a nonnegative whole number.');
			else values.push({ key: GEOGRAPHY_KEYS.population, value: Number(text) });
		}
		return values;
	}

	private renderTemplate(): void {
		const choices = this.choices();
		const section = this.section('Template');
		if (choices.length > 1) new Setting(section).setName('Assigned template').addDropdown(dropdown => {
			dropdown.addOption('', 'No template');
			for (const path of choices) dropdown.addOption(path, path);
			dropdown.setValue(this.templatePath ?? '').onChange(value => { this.templatePath = value || null; void this.refreshTemplate(); });
		});
		else section.createEl('p', { text: this.templatePath ?? 'No template is assigned to this exact lore folder.', cls: 'saga-add-lore-template-summary' });
		if (!this.parsed) return;
		try {
			const history = readHistoryTemplate(this.parsed.content, this.plugin.getActiveLoreCatalog() ?? { loreTypes: [] }, new Map(this.parsed.fields.filter(field => field.kind === 'frontmatter').map(field => [fieldKey(field.label), field.propertyType])));
			const selected = history.rows.filter(row => row.historical);
			section.createEl('p', { text: selected.length ? `Historical defaults: ${selected.map(row => row.label).join(', ')}. Other fields stay Persistent.` : 'History defaults: all fields stay Persistent.', cls: 'saga-add-lore-template-summary' });
			if (selected.length) new Setting(section).setName('Create this note without history defaults').addToggle(toggle => toggle.setValue(this.withoutHistoryDefaults).onChange(value => { this.withoutHistoryDefaults = value; }));
		} catch (error) {
			section.createEl('p', { text: error instanceof Error ? error.message : 'Repair template history defaults before creating Lore.', cls: 'mod-warning' });
			if (this.parsed.content.includes('saga-lore-history-template')) new Setting(section).setName('Create this note without history defaults').addToggle(toggle => toggle.setValue(this.withoutHistoryDefaults).onChange(value => { this.withoutHistoryDefaults = value; }));
		}
		for (const warning of this.parsed.warnings) section.createEl('p', { text: warning, cls: 'mod-warning' });
		if (this.parsed.preamble.trim()) {
			const preview = section.createEl('details', { cls: 'saga-add-lore-preview' });
			preview.createEl('summary', { text: 'Template preamble preview' });
			preview.createEl('pre', { text: this.parsed.preamble });
		}
		// A template property the chosen type owns is edited in the type section instead of twice.
		const typeKeys = this.typeKeys();
		const frontmatter = this.parsed.fields.filter(field => field.kind === 'frontmatter' && !typeKeys.has(fieldKey(field.label)));
		const headings = this.parsed.fields.filter(field => field.kind === 'heading');
		if (frontmatter.length) {
			section.createEl('h4', { text: 'Properties' });
			section.createEl('p', {
				text: 'Property types follow the vault-wide types assigned in Obsidian.',
				cls: 'saga-add-lore-section-description',
			});
			const fields = section.createDiv('saga-add-lore-fields');
			for (const field of frontmatter) this.renderTemplateField(fields, field);
		}
		if (headings.length) {
			section.createEl('h4', { text: 'Heading content' });
			const fields = section.createDiv('saga-add-lore-fields');
			for (const field of headings) this.renderTemplateField(fields, field);
		}
	}

	private renderTemplateField(container: HTMLElement, field: TemplateField): void {
		const label = field.label;
		if (!field.editable) {
			new Setting(container).setName(label)
				.setDesc(`This ${field.unsupportedDescription ?? 'unsupported value'} is preserved from the template and cannot be edited here.`);
			return;
		}
		const setting = new Setting(container).setName(label);
		if (field.kind === 'heading') {
			setting.addTextArea(text => text.setValue(String(this.fields[field.key] ?? ''))
				.onChange(value => { this.fields[field.key] = value; }));
			return;
		}
		const propertyType = field.propertyType;
		const typeLabel = {
			text: 'Text', list: 'List', number: 'Number', checkbox: 'Checkbox', date: 'Date', datetime: 'Date & time', tags: 'Tags',
			unsupported: 'Unsupported',
		}[propertyType];
		if (propertyType === 'list' || propertyType === 'tags') {
			setting.setDesc(`${typeLabel} property. One item per line.`).addTextArea(text => {
				text.setValue((this.fields[field.key] as string[] ?? []).join('\n'))
					.onChange(value => { this.fields[field.key] = value.split(/\r?\n/u).map(item => item.trim()).filter(Boolean); });
				// Tags stay plain, as in Lore Details.
				if (propertyType === 'list') this.bindPropertyLinks(text.inputEl, field);
			});
		} else if (propertyType === 'checkbox') {
			setting.setDesc(`${typeLabel} property.`).addToggle(toggle => toggle.setValue(this.fields[field.key] === true)
				.onChange(value => { this.fields[field.key] = value; }));
		} else {
			setting.setDesc(`${typeLabel} property.`);
			setting.addText(text => {
				const value = this.fields[field.key] ?? field.initialValue;
				const display = typeof value === 'number' && !Number.isFinite(value) ? ''
					: propertyType === 'datetime' && typeof value === 'string' ? value.replace(/Z$/u, '').slice(0, 19) : String(value);
				text.setValue(display);
				if (propertyType === 'date') text.inputEl.type = 'date';
				if (propertyType === 'datetime') text.inputEl.type = 'datetime-local';
				if (propertyType === 'number') {
					text.inputEl.type = 'number';
					text.inputEl.step = 'any';
				}
				text.onChange(next => {
					this.fields[field.key] = propertyType === 'number'
						? (next.trim() ? Number(next) : Number.NaN) : next;
				});
				if (propertyType === 'text') this.bindPropertyLinks(text.inputEl, field);
			});
		}
	}

	/**
	 * Lore Details' link-aware editing over a dialog draft: links resolve from the new note's provisional
	 * path, and following one opens it in a background tab so the dialog and its source stay in place.
	 * Nothing is written before creation succeeds; an unresolved link opens the field editor, never a new note.
	 */
	private bindPropertyLinks(input: HTMLInputElement | HTMLTextAreaElement, field: TemplateField): void {
		input.dataset.property = field.key;
		input.setAttribute('aria-label', field.label);
		const notice = (error: unknown) => new Notice(error instanceof Error ? error.message : 'The linked note could not be opened.');
		bindLorePropertyLinks(this.app, {
			sourcePath: () => this.provisionalPath(),
			chosen: (linktext, file) => { this.chosenLinks.set(linktext, file); },
			open: linkpath => {
				const file = this.app.metadataCache.getFirstLinkpathDest(linkpath, this.provisionalPath());
				if (!file) return 'edit';
				void this.app.workspace.getLeaf('tab').openFile(file, { active: false }).catch(notice);
				return undefined;
			},
		}, input, () => !this.creating && input.isConnected, notice);
	}

	private renderCollisions(target = this.contentEl.querySelector<HTMLElement>('.saga-lore-collisions')): void {
		if (!target) return;
		target.empty();
		const aliases = normalizeLoreAliases([
			...(this.includeOriginalAlias ? [this.invocation.selection.trim()] : []), ...this.aliases.split(/\r?\n/u),
		], this.title);
		const matches = loreCollisions(this.plugin.loreIndex, this.destination.path || '/', this.title, aliases);
		if (matches.local.length) {
			target.createEl('p', { text: 'A title or alias is already used here. Confirm the existing note or revise the name.' });
			for (const candidate of matches.local) new Setting(target).setName(candidate.path)
				.addButton(button => button.setButtonText('Open note').onClick(() => {
					const file = this.app.vault.getAbstractFileByPath(candidate.path);
					if (file instanceof TFile) void this.app.workspace.getLeaf(true).openFile(file);
				}))
				.addButton(button => button.setButtonText('Use existing note').onClick(() => { this.close(); }));
		}
		if (matches.elsewhere.length) target.createEl('p', { text: `Matches elsewhere in this lore root: ${matches.elsewhere.map(item => item.path).join(', ')}` });
	}

	private async submit(): Promise<void> {
		if (this.creating) return;
		if (!validLoreTitle(this.title)) { new Notice('Choose a valid filename.'); return; }
		if (!this.destinationConfirmed()) { this.message = 'Choose a lore folder from the list.'; new Notice(this.message); this.render(); return; }
		// Property links resolve from the final note path, including after title/destination changes.
		this.retargetLinks(this.provisionalPath());
		let typeProperties: LoreTypePropertyValue[];
		try { typeProperties = this.typePropertyValues(); }
		catch (error) { this.message = error instanceof Error ? error.message : 'Review the Lore type properties.'; new Notice(this.message); this.render(); return; }
		// Hidden template fields of type-owned keys keep their template value; the type section decides.
		const typeKeys = this.typeKeys();
		for (const field of this.parsed?.fields ?? []) if (field.kind === 'frontmatter' && field.editable && typeKeys.has(fieldKey(field.label)))
			this.fields[field.key] = Array.isArray(field.initialValue) ? [...field.initialValue] : field.initialValue;
		const fieldErrors = validateTemplateFieldValues(this.parsed, this.fields);
		if (fieldErrors.length) { this.message = fieldErrors[0]!; new Notice(this.message); this.render(); return; }
		try { currentLoreSelection(this.invocation); }
		catch (error) { this.message = error instanceof Error ? error.message : 'The source selection changed.'; new Notice(this.message); this.render(); return; }
		this.creating = true;
		this.render();
		let created: TFile | null = null;
		try {
			let templateAuthority: LoreCreateInput['templateAuthority'];
			const registry = await readObsidianPropertyTypes(this.app);
			const templatePath = this.templatePath, generation = this.templateGeneration, folder = this.plugin.settings.loreTemplateFolder;
			const templateCurrent = () => generation === this.templateGeneration && this.templatePath === templatePath && folder === this.plugin.settings.loreTemplateFolder && JSON.stringify(this.choices()) === this.choiceSnapshot;
			if (JSON.stringify(this.choices()) !== this.choiceSnapshot) throw new Error('Template assignments changed. Review the destination and template again.');
			if (this.templatePath) {
				const [latest, propertyTypes] = await Promise.all([
					this.access.read(this.templatePath),
					readObsidianPropertyTypes(this.app),
				]);
				if (latest !== this.templateContent) {
					await this.refreshTemplate();
					throw new Error('The template changed while Add lore was open. Review the fields and try again.');
				}
				const latestTypes = this.propertyTypeSignature(applyObsidianPropertyTypes(parseLoreTemplate(latest), propertyTypes));
				if (latestTypes !== this.propertyTypeSnapshot) {
					await this.refreshTemplate();
					throw new Error('Property types changed while Add lore was open. Review the fields and try again.');
				}
				const capture = await this.access.capture(this.templatePath, templateCurrent);
				if (capture.content !== this.templateContent) throw new Error('The authoritative template changed. Review it and reopen Add lore.');
				templateAuthority = { sourcePath: this.templatePath, valid: () => templateCurrent() && capture.valid(), revalidate: async () => {
					const currentRegistry = await readObsidianPropertyTypes(this.app);
					if (!templateCurrent() || !capture.valid() || await this.app.vault.read(capture.file) !== capture.content || JSON.stringify([...currentRegistry]) !== JSON.stringify([...registry])) throw new Error('Template, assignments or property types changed during creation. Review and try again.');
				} };
			}
			let history: LoreCreationContext['history'];
			try { history = { owner: resolveHistoryOwner(this.plugin.settings, this.invocation.projectId, path => { const entry = path === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(path); return entry instanceof TFolder ? 'folder' : entry instanceof TFile ? 'file' : 'missing'; }), storage: this.plugin.loreHistory, registry }; }
			catch { /* Ordinary/all-Persistent creation needs no Planning owner. Selected defaults refuse in the core. */ }
			this.creationRepair = undefined;
			const pathQualified = this.plugin.loreIndex.resolve(this.title).candidates.length > 0;
			const result = await createAndLinkLoreNote(this.app, this.plugin.loreIndex, {
				invocation: this.invocation, destination: this.destination, destinationPath: this.destinationPath, title: this.title,
				aliases: [...(this.includeOriginalAlias ? [this.invocation.selection.trim()] : []), ...this.aliases.split(/\r?\n/u)],
				bookIds: [...this.selectedIds], seriesWide: this.seriesWide,
				loreType: this.loreType, typeProperties,
				parsedTemplate: this.parsed, fields: this.fields,
				templateAuthority, withoutHistoryDefaults: this.withoutHistoryDefaults,
			}, () => ({ project: this.plugin.getActiveProject(), scope: this.plugin.loreIndex.effectiveScope,
				manuscriptRoot: this.plugin.getActiveManuscriptRoot(), projects: this.plugin.settings.projects,
				loreTypes: this.plugin.getActiveLoreTypes(), catalog: this.plugin.getActiveLoreCatalog(), history }), pathQualified);
			created = result.file;
			if (result.linkError) {
				new Notice(`Lore note created, but the source selection could not be linked: ${result.linkError.message}`);
				this.close();
				return;
			}
			new Notice(`Lore note created and linked: ${created.path}`);
			this.close();
		} catch (error) {
			if (created) {
				new Notice(`Lore note created at ${created.path}, but Add lore did not finish.`);
				this.close();
				return;
			}
			new Notice(error instanceof Error ? error.message : 'Lore note creation failed.');
			this.message = error instanceof Error ? error.message : 'Lore note creation failed.';
			try {
				const owner = resolveHistoryOwner(this.plugin.settings, this.invocation.projectId, path => { const entry = path === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(path); return entry instanceof TFolder ? 'folder' : entry instanceof TFile ? 'file' : 'missing'; });
				if ((await this.plugin.loreHistory.transactions.records(owner.folder, owner)).some(entry => 'participants' in entry.record)) this.creationRepair = { owner, storage: this.plugin.loreHistory, registry: new Map() };
			} catch { /* Preserve the original failure and its durable journal path. */ }
		} finally {
			this.creating = false;
			if (this.contentEl.isConnected) this.render();
		}
	}
}
