import { mapsChangeAffectsOwner } from '../maps/storage/maps-storage';
import { locationMapInformation, showLocationMapInformation } from '../maps/locations/maps-location-ui';
import { FuzzySuggestModal, getFrontMatterInfo, ItemView, Notice, setIcon, TFile, type App, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import type SagaPlugin from '../main';
import { sessionDrafts } from '../core/store';
import { DRAFT_DISCARD_LABEL, DRAFT_SAVE_LABEL, DRAFT_USE_SAVED_LABEL, type DraftTarget } from '../core/session-drafts';
import { actionButton } from '../shared/action-button';
import { bindHeaderActions, createHeaderActions } from '../shared/header-actions';
import { LoreTypeAssignment, loreTypeFromFrontmatter } from '../lore/types/lore-type';
import { configuredPathContains, effectiveLoreAssociatedProperties, effectiveLoreTypes } from '../core/projects';
import { associatedReading, loreAssociatedPropertiesFor, readSagaScalarProperties } from '../lore/types/lore-associated-properties';
import { resolveLoreType } from '../lore/types/lore-type-identity';
import { loreDetailProperties, buildAddLoreDetailProperty, buildLoreDetailPropertyEdit, compatiblePropertyValue, type LoreDetailProperty } from '../lore/details/lore-details-properties';
import { readObsidianPropertyChoices, readObsidianPropertyTypes, type ObsidianPropertyChoice } from '../lore/types/lore-property-types';
import { fieldKey, type TemplatePropertyType } from '../lore/creation/lore-template';
import { LORE_ACTIVE_IMAGE_PROPERTY, LORE_IMAGES_PROPERTY, readLoreImages } from '../lore/images/lore-images';
import { LoreImageGallery } from '../lore/images/lore-image-gallery';
import { locateOnAtlas, openPrimaryLocationMap, removeFromAtlas, setAtlasPrimary, showOnAtlas } from '../maps/locations/maps-location-actions';
import { renderGeographyFields } from '../maps/locations/geography-controls';
import { readGeographyField, type GeographyField } from '../maps/locations/geography';
import type { SafeLoreEdit } from '../lore/lore-preparation';
import { bindLorePropertyLinks } from '../lore/details/lore-property-links';
import { LoreRelationshipsSection } from '../lore/relationships/relationship-section';

export const VIEW_TYPE_LORE_DETAILS = 'saga-lore-details';

export class LoreDetailsView extends ItemView {
	private file: TFile | null = null;
	private pinned = false;
	private scopeKey = '';
	private targetVersion = 0;
	private generation = 0;
	private renderedKey = '';
	private renderedRegistryKey = '';
	private types: ReturnType<typeof readObsidianPropertyTypes> | undefined;
	private closed = false;
	private frame: number | undefined;
	private deferred = false;
	private writeQueue: Promise<void> = Promise.resolve();
	private releaseHeaderActions?: () => void;
	private unsubscribe?: () => void;
	private unsubscribeSettings?: () => void;
	private unsubscribeMaps?: () => void;
	private imageGallery: LoreImageGallery;
	/** Retained across renders and refreshed on its own; see `relationship-section.ts`. Created with the first note shown. */
	private relationshipSection?: LoreRelationshipsSection;
	private get relationships(): LoreRelationshipsSection {
		return this.relationshipSection ??= new LoreRelationshipsSection(this.plugin, this.contentEl.ownerDocument);
	}
	constructor(leaf: WorkspaceLeaf, private plugin: SagaPlugin) {
		super(leaf);
		this.imageGallery = new LoreImageGallery(this.app, plugin, {
			scope: () => plugin.getActiveEffectiveLoreScope(), guard: (file, writing) => this.guard(file, writing),
			enqueue: action => { const operation = this.writeQueue.then(action); this.writeQueue = operation.catch(() => {}); return operation; },
			refresh: () => this.schedule(), notice: error => this.notice(error),
		});
	}
	getViewType(): string { return VIEW_TYPE_LORE_DETAILS; }
	getDisplayText(): string { return 'Lore details'; }
	getIcon(): string { return 'book-open'; }
	// Like Scene Details, a pin is view memory only; reload returns to the active note.
	getState(): Record<string, unknown> { return {}; }
	async setState(_state: unknown, _result: ViewStateResult): Promise<void> { this.plugin.refreshLoreDetailsPanel(); }
	get lorePath(): string | null { return this.file?.path ?? null; }
	get isPinned(): boolean { return this.pinned; }
	private scopeIdentity(): string { return JSON.stringify(this.plugin.getActiveEffectiveLoreScope()); }
	/** Coordinator retargets the same leaf. File identity follows renames without an obsolete path cache. */
	follow(file: TFile | null): void | Promise<void> {
		const scope = this.scopeIdentity();
		if (file && !this.eligible(file)) file = null;
		if (this.scopeKey !== scope) { this.pinned = false; this.scopeKey = scope; this.clearTarget(); }
		if (this.file && !this.eligible(this.file)) { this.pinned = false; this.clearTarget(); }
		if (this.pinned) return;
		if (this.file !== file && this.imageGallery.selection.path) {
			const version = this.targetVersion;
			return this.imageGallery.selection.flush().then(() => { if (version === this.targetVersion && scope === this.scopeIdentity()) return this.follow(file); });
		}
		// A native leaf changes its file before its new buffer finishes loading.
		// The later file-open notification must refresh even when identity is unchanged.
		if (this.file === file) { if (file) this.schedule(); return; }
		this.clearTarget(); this.file = file; this.schedule();
	}
	private eligible(file: TFile): boolean {
		const scope = this.plugin.getActiveEffectiveLoreScope();
		return scope.status === 'ready' && !!scope.root && configuredPathContains(scope.root, file.path) && file.extension === 'md'
			&& this.app.vault.getAbstractFileByPath(file.path) === file;
	}
	private clearTarget(): void {
		this.targetVersion++; this.generation++; this.imageGallery.clear(); this.relationshipSection?.show(null);
		this.releaseHeaderActions?.(); this.releaseHeaderActions = undefined;
		this.file = null; this.renderedKey = ''; this.contentEl.empty();
	}
	async onOpen(): Promise<void> {
		this.closed = false; this.plugin.participatingPanelOpened('loreDetails', this.leaf);
		this.contentEl.addClass('wa-sidebar-panel-container', 'saga-lore-details-panel');
		this.unsubscribe = this.plugin.loreIndex.subscribe(paths => {
			if (!paths || this.file && paths.some(path => path === this.file?.path || this.file?.path.startsWith(path + '/'))) {
				this.plugin.refreshLoreDetailsPanel(); this.types = undefined; this.schedule();
			}
		});
		this.unsubscribeMaps = this.plugin.maps?.subscribe(change => { const owner = this.plugin.getMapsOwner(); if (owner.status === 'ready' && !mapsChangeAffectsOwner(change, owner.owner)) return; this.renderedKey = ''; this.schedule(); });
		this.unsubscribeSettings = this.plugin.subscribeProjectSettings(() => { if (this.scopeKey !== this.scopeIdentity()) void this.follow(null); this.plugin.refreshLoreDetailsPanel(); this.schedule(); });
		this.registerEvent(this.app.workspace.on('editor-change', (_editor, view) => { if (view.file === this.file) this.schedule(); }));
		this.registerEvent(this.app.workspace.on('file-open', () => { this.plugin.refreshLoreDetailsPanel(); this.schedule(); }));
		this.registerEvent(this.app.workspace.on('quick-preview', file => { if (file === this.file) this.schedule(); }));
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
			if (file === this.file || this.imageGallery.images?.paths.some(path => path === oldPath || path.startsWith(oldPath + '/'))) {
				this.renderedKey = ''; this.plugin.refreshLoreDetailsPanel(); this.schedule();
			}
		}));
		const assetChanged = (file: import('obsidian').TAbstractFile) => {
			if (file === this.file || this.imageGallery.images?.paths.some(path => path === file.path || path.startsWith(file.path + '/'))) {
				this.renderedKey = ''; this.plugin.refreshLoreDetailsPanel(); this.schedule();
			}
		};
		this.registerEvent(this.app.vault.on('create', assetChanged));
		this.registerEvent(this.app.vault.on('delete', assetChanged));
		this.registerEvent(this.app.vault.on('modify', assetChanged));
		this.registerDomEvent(this.contentEl, 'focusout', () => {
			if (this.deferred) queueMicrotask(() => this.schedule());
		});
		this.plugin.refreshLoreDetailsPanel();
	}
	async onClose(): Promise<void> {
		await this.imageGallery.selection.flush();
		this.closed = true; this.clearTarget(); this.relationshipSection?.close(); this.relationshipSection = undefined; this.unsubscribe?.(); this.unsubscribeSettings?.(); this.unsubscribeMaps?.(); this.atlasRow = null;
		if (this.frame !== undefined) window.cancelAnimationFrame(this.frame); this.frame = undefined;
		this.plugin.participatingPanelClosed('loreDetails');
	}
	private schedule(): void {
		if (this.closed) return; this.generation++;
		if (this.frame !== undefined) return;
		this.frame = window.requestAnimationFrame(() => { this.frame = undefined; void this.render(); });
	}
	private notice(error: unknown): void { new Notice(error instanceof Error ? error.message : 'Lore edit failed.'); }
	private guard(file: TFile, writingSelection = false): () => boolean {
		const targetVersion = this.targetVersion, scope = this.scopeIdentity(), path = file.path;
		return () => !this.closed && targetVersion === this.targetVersion && this.file === file && file.path === path
			&& this.scopeIdentity() === scope && this.eligible(file)
			&& (writingSelection || this.pinned || (this.plugin.analysis.activeLeaf?.view as { file?: TFile } | undefined)?.file === file);
	}
	/** Queues one guarded write. `skipped` runs when the target changed before the write could start (nothing is written). */
	private save(action: (current: () => boolean) => Promise<unknown>, file = this.file, skipped?: () => void): void {
		if (!file || file !== this.file) { skipped?.(); return; } const current = this.guard(file);
		this.writeQueue = this.writeQueue.then(async () => {
			if (!current()) { skipped?.(); return; }
			try { await action(current); }
			catch (error) { if (current()) this.notice(error); }
			finally { if (current()) { this.plugin.loreIndex.modified(file); this.schedule(); } }
		});
	}
	private propertyEdit(file: TFile, build: (content: string) => SafeLoreEdit | null): void {
		this.save(current => this.plugin.lorePreparation.editFile(file, build, current), file);
	}
	private atlasRow: { host: HTMLElement; file: TFile } | null = null;
	private atlasRowToken = 0;
	/** Only a Location on the Atlas has this row. It follows saves from any Atlas tab without re-rendering the note's fields. */
	private async renderAtlasRow(): Promise<void> {
		const held = this.atlasRow, owner = this.plugin.getMapsOwner(), token = ++this.atlasRowToken;
		if (!held || owner.status !== 'ready') return;
		const info = await this.plugin.maps.atlasInfo?.(owner.owner, held.file.path).catch(() => null) ?? null;
		if (token !== this.atlasRowToken || this.closed) return;
		const { host, file } = held; host.empty(); if (!info) return;
		const field = this.row(host, 'Atlas').createDiv('saga-geography-control');
		field.createSpan({ cls: 'saga-geography-status', text: info.primary ? info.focus ? 'Primary map' : 'Primary map, not placed' : info.focus ? 'Placed' : 'Not placed' });
		if (info.focus && !info.primary) this.iconButton(field, 'map', 'Show in atlas', () => showOnAtlas(this.plugin, file));
		this.iconButton(field, 'locate-fixed', info.focus ? 'Move on atlas' : 'Locate on atlas', () => locateOnAtlas(this.plugin, file));
		this.iconButton(field, info.primary ? 'star-off' : 'star', info.primary ? 'Stop using the atlas as primary map' : 'Use the atlas as primary map', () => setAtlasPrimary(this.plugin, file, !info.primary));
		this.iconButton(field, 'x', 'Remove from atlas', () => removeFromAtlas(this.plugin, file.path));
	}
	private row(parent: HTMLElement, label: string): HTMLElement {
		const row = parent.createDiv({ cls: 'saga-plot-row saga-geography-row', attr: { role: 'group', 'aria-label': label } });
		row.createDiv({ cls: 'saga-plot-row-label', text: label }); return row.createDiv('saga-geography-value');
	}
	private hint(parent: HTMLElement, text?: string, warning = false): void {
		if (text) parent.createDiv({ cls: `saga-geography-hint${warning ? ' is-warning' : ''}`, text });
	}
	private iconButton(parent: HTMLElement, icon: string, label: string, action: () => void | Promise<unknown>): HTMLButtonElement {
		const file = this.file, current = file ? this.guard(file) : () => true;
		const button = parent.createEl('button', { cls: 'clickable-icon saga-plot-icon-button saga-plot-quiet-icon',
			attr: { type: 'button', title: label, 'aria-label': label } }); setIcon(button, icon);
		button.addEventListener('click', () => { void Promise.resolve().then(() => { if (current()) return action(); }).catch(error => this.notice(error)); }); return button;
	}
	private async openNote(file: TFile): Promise<void> {
		const leaf = this.app.workspace.getLeavesOfType('markdown').find(leaf => (leaf.view as { file?: TFile }).file === file);
		if (leaf) await this.app.workspace.revealLeaf(leaf); else await this.app.workspace.getLeaf('tab').openFile(file);
	}
	private select(parent: HTMLElement, label: string, choices: readonly string[], value: string | null, editable: boolean, change: (value: string | null) => void, unset = 'Not set'): void {
		const file = this.file, current = file ? this.guard(file) : () => true;
		const select = this.row(parent, label).createEl('select', { cls: 'saga-plot-control', attr: { 'aria-label': label, 'data-property': label } });
		select.createEl('option', { value: '', text: unset });
		for (const choice of value && !choices.includes(value) ? [value, ...choices] : choices) select.createEl('option', { value: choice, text: choice });
		select.value = value ?? ''; select.disabled = !editable;
		select.title = !editable ? 'Edit unsupported values in native Properties/YAML.' : value && !choices.includes(value) ? 'Not a configured choice' : label;
		select.addEventListener('change', () => { if (current()) change(select.value || null); });
	}
	/**
	 * Writes one property value against the token it was edited from. A refused text value, or one whose write never ran
	 * because the panel's target changed first, is kept in the session draft registry (D-10); `attempt` is the draft
	 * revision a **Save my text** retry writes. A refused checkbox keeps its existing hint.
	 */
	private savePropertyInput(file: TFile, property: LoreDetailProperty, next: unknown, input: HTMLElement, saved = '', attempt?: number): void {
		const control = input as HTMLInputElement | HTMLTextAreaElement;
		const submittedValue = control.value, submittedChecked = 'checked' in control ? control.checked : undefined;
		const expectedToken = property.token;
		const target = control.type === 'checkbox' ? null : this.draftTarget(file, input);
		const keep = (message: string, current: boolean) => {
			if (!target) return;
			sessionDrafts.refuse(target, submittedValue, saved, message, { attempt, file });
			input.dataset.dirty = 'false'; this.renderedKey = '';
			if (!current) new Notice(`${property.key} in ${file.basename} was not saved. Your text is kept for when you return to the note.`);
		};
		this.save(async current => {
			try {
				let acknowledged: LoreDetailProperty | undefined;
				await this.plugin.lorePreparation.editFile(file, source => {
					const edit = buildLoreDetailPropertyEdit(source, property.key, next, expectedToken, property.type);
					if (property.type !== 'list' && property.type !== 'tags') acknowledged = loreDetailProperties(edit?.content ?? source,
						new Map([[fieldKey(property.key), property.type]])).find(item => item.key === property.key);
					return edit;
				}, current);
				if (current()) {
					// Only acknowledge our own applied scalar, not a later native value.
					if (acknowledged) { property.token = acknowledged.token; property.value = acknowledged.value; }
					if (control.value === submittedValue && (!('checked' in control) || control.checked === submittedChecked)) input.dataset.dirty = 'false';
					this.renderedKey = '';
				}
				if (target && attempt !== undefined) sessionDrafts.resolve(target, attempt);
			} catch (error) {
				if (target) keep(error instanceof Error ? error.message : 'Lore edit failed.', current());
				else if (current()) {
					input.dataset.dirty = 'true';
					this.hint(input.parentElement ?? input, 'This draft was not saved. Press Escape to discard, or review the note and retry.', true);
				}
				throw error;
			}
		}, file, () => keep('The note or the panel’s target changed before your text was saved.', false));
	}
	/** A text field's session draft target (D-10): the active project, this note and the field's `data-property`. */
	private draftTarget(file: TFile, input: HTMLElement): DraftTarget | null {
		const projectId = this.plugin.getActiveEffectiveLoreScope().projectId, field = input.dataset.property;
		return projectId && field ? { projectId, kind: 'lore', id: file.path, field } : null;
	}
	/** Whether a kept draft holds this field: leaving it then writes nothing. */
	private kept(file: TFile, input: HTMLElement): boolean {
		const target = this.draftTarget(file, input);
		return !!target && !!sessionDrafts.get(target);
	}
	/**
	 * Restores a kept draft into a text field, with the saved value and **Save my text** / **Use saved text** below it.
	 * Edits update the draft; Escape discards it, like any unsaved edit here. A draft written for an earlier note at this
	 * path is read-only with **Discard**, and the field waits until it is gone.
	 */
	private restoreDraft(input: HTMLInputElement | HTMLTextAreaElement, parent: HTMLElement, file: TFile, saved: string, retry: (attempt: number | undefined) => void): void {
		const target = this.draftTarget(file, input);
		if (!target) return;
		input.addEventListener('input', () => { if (sessionDrafts.edit(target, input.value) !== null) input.dataset.dirty = 'false'; });
		input.addEventListener('keydown', event => { if ((event as KeyboardEvent).key === 'Escape' && !(event as KeyboardEvent).isComposing) sessionDrafts.discard(target); });
		const kept = sessionDrafts.get(target);
		if (!kept) return;
		const recovery = parent.createDiv('saga-lore-draft-recovery');
		const discard = () => { sessionDrafts.discard(target); this.renderedKey = ''; this.schedule(); };
		if (kept.file !== undefined && kept.file !== file) {
			input.disabled = true;
			this.hint(recovery, 'Your unsaved text was written for an earlier note at this path, so it cannot be saved here. Discard it to edit this field.', true);
			const text = recovery.createEl('textarea', { cls: 'saga-plot-control', attr: { rows: '2', readonly: '', 'aria-label': 'Unsaved text' } });
			text.value = kept.value;
			actionButton(recovery.createDiv('saga-lore-draft-actions'), { text: DRAFT_DISCARD_LABEL, icon: 'x' }).addEventListener('click', discard);
			return;
		}
		input.value = kept.value;
		this.hint(recovery, `Not saved: ${kept.message}`, true);
		this.hint(recovery, `Saved value: ${saved || '(empty)'}`);
		const actions = recovery.createDiv('saga-lore-draft-actions');
		actionButton(actions, { text: DRAFT_SAVE_LABEL, icon: 'save', accent: true }).addEventListener('click', () => retry(sessionDrafts.edit(target, input.value) ?? undefined));
		actionButton(actions, { text: DRAFT_USE_SAVED_LABEL, icon: 'rotate-ccw' }).addEventListener('click', discard);
	}
	private listProperty(parent: HTMLElement, file: TFile, property: LoreDetailProperty): void {
		const items = property.value as string[] | null, values = items ?? [];
		const host = parent.createDiv('saga-lore-property-list');
		for (const [index, value] of values.entries()) {
			const row = host.createDiv('saga-lore-property-item');
			const input = row.createEl('textarea', { cls: 'saga-plot-control', attr: { rows: value.includes('\n') ? '2' : '1', 'aria-label': `${property.key} item ${index + 1}` } });
			input.value = value; input.dataset.property = `${property.key}:${index}`;
			input.addEventListener('input', () => { input.dataset.dirty = 'true'; });
			const items = () => values.map((item, position) => position === index ? input.value : item);
			input.addEventListener('change', () => { if (!this.kept(file, input)) this.savePropertyInput(file, property, items(), input, value); });
			input.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.isComposing) { input.value = value; input.dataset.dirty = 'false'; this.renderedKey = ''; input.blur(); this.schedule(); } });
			this.restoreDraft(input, host, file, value, attempt => this.savePropertyInput(file, property, items(), input, value, attempt));
			this.iconButton(row, 'x', `Remove ${property.key} item ${index + 1}`, () => this.propertyEdit(file, source => buildLoreDetailPropertyEdit(source, property.key, values.filter((_value, position) => position !== index), property.token, property.type)));
			if (property.type !== 'tags') bindLorePropertyLinks(this.app, file, input, this.guard(file), error => this.notice(error));
		}
		this.iconButton(host, 'plus', `Add ${property.key} item`, () => this.propertyEdit(file, source => buildLoreDetailPropertyEdit(source, property.key, [...values, ''], property.token, property.type)));
	}
	/** Only editable (boolean or empty) values reach here; other values stay raw for native repair. */
	private checkboxProperty(parent: HTMLElement, file: TFile, property: LoreDetailProperty): void {
		const input = parent.createEl('input', { cls: 'saga-lore-checkbox', type: 'checkbox', attr: { 'aria-label': property.key } });
		input.dataset.property = property.key;
		// An empty property is not false; show it as unset until the author chooses.
		const reset = () => { input.checked = property.value === true; input.indeterminate = property.value === null || property.value === undefined; };
		reset(); if (input.indeterminate) input.title = 'Not set';
		input.addEventListener('input', () => { input.dataset.dirty = 'true'; });
		input.addEventListener('change', () => this.savePropertyInput(file, property, input.checked, input));
		input.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.isComposing) { reset(); input.dataset.dirty = 'false'; this.renderedKey = ''; input.blur(); this.schedule(); } });
	}
	private properties(parent: HTMLElement, file: TFile, properties: LoreDetailProperty[]): void {
		const section = parent.createDiv('saga-plot-section saga-lore-other-properties'); section.createEl('h4', { text: 'Other properties' });
		for (const property of properties.filter(property => !fieldKey(property.key).startsWith('saga-'))) {
			const value = this.row(section, property.key), type = property.type;
			if (!property.editable) { value.createDiv({ cls: 'saga-lore-raw-property', text: property.raw }); this.hint(value, 'Edit this value in native Properties/YAML.'); continue; }
			const list = type === 'list' || type === 'tags';
			if (list) { this.listProperty(value, file, property); continue; }
			if (type === 'checkbox') { this.checkboxProperty(value, file, property); continue; }
			const multiline = typeof property.value === 'string' && property.value.includes('\n');
			const input = multiline ? value.createEl('textarea', { cls: 'saga-plot-control', attr: { rows: '2', 'aria-label': property.key } })
				: value.createEl('input', { cls: 'saga-plot-control', type: this.inputType(type), attr: { 'aria-label': property.key } });
			input.dataset.property = property.key;
			input.value = typeof property.value === 'string' || typeof property.value === 'number' ? String(property.value) : '';
			const initial = input.value;
			input.addEventListener('input', () => { input.dataset.dirty = 'true'; });
			const submit = (attempt?: number) => {
				let next: unknown;
				if (type === 'number') next = input.value === '' ? null : Number(input.value);
				else next = input.value === '' && (type === 'date' || type === 'datetime') ? null : input.value;
				if (!compatiblePropertyValue(type, next)) { this.notice(new Error(`Enter a valid ${type} value.`)); return; }
				this.savePropertyInput(file, property, next, input, initial, attempt);
			};
			input.addEventListener('change', () => { if (!this.kept(file, input)) submit(); });
			input.addEventListener('keydown', event => { const keyboard = event as KeyboardEvent; if (keyboard.key === 'Escape' && !keyboard.isComposing) { input.value = initial; input.dataset.dirty = 'false'; this.renderedKey = ''; input.blur(); this.schedule(); } });
			this.restoreDraft(input, value, file, initial, submit);
			if (type === 'text') bindLorePropertyLinks(this.app, file, input, this.guard(file), error => this.notice(error));
		}
		const add = this.iconButton(section, 'plus', 'Add property', () => this.addProperty(file));
		add.addClass('saga-lore-add-property'); add.createSpan({ text: 'Add property' });
	}
	private async addProperty(file: TFile): Promise<void> {
		const current = this.guard(file), choices = await readObsidianPropertyChoices(this.app);
		if (!current()) return;
		const present = new Set(loreDetailProperties(await this.plugin.lorePreparation.readAuthoritative(file)).map(property => fieldKey(property.key)));
		if (!current()) return;
		const seen = new Set<string>();
		const available = choices.filter(choice => {
			const key = fieldKey(choice.name);
			if (key.startsWith('saga-') || present.has(key) || seen.has(key)) return false;
			seen.add(key); return true;
		}).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
		new LorePropertyChooser(this.app, available, choice => {
			this.save(async guard => {
				if (!current() || !guard()) return;
				const registered = await readObsidianPropertyChoices(this.app);
				if (!registered.some(item => item.name === choice.name && item.type === choice.type)) throw new Error('This property changed in Obsidian. Reopen the property list.');
				await this.plugin.lorePreparation.editFile(file, source => buildAddLoreDetailProperty(source, choice.name), () => current() && guard());
			}, file);
		}).open();
	}
	private inputType(type: TemplatePropertyType): string {
		return type === 'number' ? 'number' : type === 'date' ? 'date' : 'text';
		// Date-times use a text control to preserve timezone/precision, which datetime-local would truncate.
	}
	/** Retained same-note DOM must follow the currently selected native leaf, including identical split/tab buffers. */
	private refreshFrontmatterAction(parent: HTMLElement, file: TFile): void {
		const frontmatter = this.plugin.loreFrontmatterControl(file);
		let button = parent.querySelector<HTMLButtonElement>('.saga-lore-frontmatter-toggle');
		if (!frontmatter) { button?.remove(); return; }
		if (!button) {
			const actions = parent.querySelector<HTMLElement>('.saga-plot-actions');
			if (!actions) return;
			button = this.iconButton(actions, 'eye', 'Show frontmatter', () => {
				// Re-resolve on click; the same retained panel may now belong to another leaf of this file.
				const current = this.plugin.loreFrontmatterControl(file);
				if (current && !current.unavailable) current.toggle();
				this.schedule();
			});
			button.addClass('saga-lore-frontmatter-toggle');
		}
		const label = frontmatter.visible ? 'Hide frontmatter' : 'Show frontmatter';
		if (button.getAttribute('aria-label') !== label) {
			setIcon(button, frontmatter.visible ? 'eye-off' : 'eye');
			button.setAttribute('title', label); button.setAttribute('aria-label', label);
		}
		button.disabled = frontmatter.unavailable;
		const pressed = String(frontmatter.visible);
		if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
	}
	/** Population is a text field: a refused or skipped write is kept as a session draft like the other properties (D-10). */
	private async saveGeography(file: TFile, field: GeographyField, value: string | number | null, token: string, attempt?: number): Promise<void> {
		const submittedInput = field === 'population' ? this.contentEl.querySelector<HTMLInputElement>('input[aria-label="Population"]') : null;
		const submittedValue = submittedInput?.value;
		const target = submittedInput ? this.draftTarget(file, submittedInput) : null;
		// While a draft is kept, leaving the field writes nothing; only Save my text retries.
		if (target && attempt === undefined && sessionDrafts.get(target)) return;
		const keep = (message: string, current: boolean) => {
			if (!target || !submittedInput) return;
			sessionDrafts.refuse(target, submittedValue ?? '', submittedInput.dataset.saved ?? '', message, { attempt, file });
			submittedInput.dataset.dirty = 'false'; this.renderedKey = '';
			if (!current) new Notice(`Population of ${file.basename} was not saved. Your text is kept for when you return to the note.`);
		};
		this.save(async current => {
			try { await this.plugin.geography.assign(file, field, value, token, current); }
			catch (error) { keep(error instanceof Error ? error.message : 'Lore edit failed.', current()); throw error; }
			if (target && attempt !== undefined) sessionDrafts.resolve(target, attempt);
			if (field === 'population' && current()) {
				if (submittedInput && this.contentEl.contains(submittedInput) && submittedInput.value === submittedValue) submittedInput.dataset.dirty = 'false';
				this.renderedKey = '';
			}
		}, file, () => keep('The note or the panel’s target changed before your text was saved.', false));
	}
	private async render(): Promise<void> {
		if (this.closed || !this.file || !this.eligible(this.file)) return;
		const generation = this.generation, file = this.file, current = this.guard(file);
		const focused = this.contentEl.ownerDocument.activeElement as HTMLElement | null;
		if (focused && this.contentEl.contains(focused) && Array.from(this.contentEl.querySelectorAll<HTMLElement>('.saga-plot-lore-results')).some(results => !results.hidden)) { this.deferred = true; return; }
		this.deferred = false;
		const container = this.contentEl.ownerDocument.createElement('div');
		let renderedKey = '', renderedRegistryKey = '', installGallery: (() => void) | undefined, installMapInformation: (() => void) | undefined;
		try {
			// Resolve the lazy registry first, then read the current buffer; never render a
			// snapshot captured before an asynchronous native load/Properties update.
			const registry = await (this.types ??= readObsidianPropertyTypes(this.app));
			if (!current() || generation !== this.generation) return;
			const source = await this.plugin.lorePreparation.readAuthoritative(file);
			if (!current() || generation !== this.generation) return;
			const sourceCurrent = this.plugin.lorePreparation.guardAuthoritative(file, source);
			const info = getFrontMatterInfo(source);
			const yaml = info.exists ? source.slice(info.from, info.to) : /^(?:\uFEFF)?---(?:\r\n|\n)/u.test(source) ? source : '';
			const drafts = sessionDrafts.find(this.plugin.getActiveEffectiveLoreScope().projectId ?? '', draft => draft.kind === 'lore' && draft.id === file.path)
				.map(draft => [draft.field, draft.message]);
			const key = JSON.stringify([file.path, yaml, this.scopeIdentity(), this.plugin.getActiveLoreCatalog(), this.pinned, drafts]);
			const registryKey = JSON.stringify([...registry]);
			if (key === this.renderedKey && registryKey === this.renderedRegistryKey) {
				this.refreshFrontmatterAction(this.contentEl, file); this.imageGallery.update(); return;
			}
			const properties = loreDetailProperties(source, registry), values = Object.fromEntries(properties.map(property => [property.key, property.value]));
			const header = container.createDiv('saga-plot-header'); header.createDiv({ cls: 'saga-plot-kind', text: 'Lore details' });
			const actions = createHeaderActions(header);
			const pin = this.iconButton(header, 'pin', this.pinned ? 'Unpin this Lore note' : 'Pin this Lore note', () => {
				this.pinned = !this.pinned; this.plugin.refreshLoreDetailsPanel(); this.schedule();
			}); pin.addClass('saga-lore-pin'); pin.setAttribute('aria-pressed', String(this.pinned));
			header.createEl('h3', { cls: 'saga-plot-title', text: file.basename });
			this.iconButton(actions, 'history', 'History', () => this.plugin.historyUI.toggle(file));
			this.iconButton(actions, 'plus', 'New state', () => this.plugin.historyUI.newState(file, this.guard(file)));
			this.refreshFrontmatterAction(container, file);
			const type = loreTypeFromFrontmatter(values), scope = this.plugin.getActiveEffectiveLoreScope();
			const eligible = resolveLoreType(this.plugin.getActiveLoreCatalog(), type).status === 'eligible';
			if (eligible) {
				this.iconButton(actions, 'map', 'Open or create primary map', () => openPrimaryLocationMap(this.plugin, file));
				// Map validation can be cold and expensive. Publish the note's editable
				// fields first; this optional action belongs only to the retained header.
				installMapInformation = () => {
					void locationMapInformation(this.plugin, file).then(maps => {
						if (!current() || !this.contentEl.contains(header) || !(maps.primary || maps.associations.length)) return;
						const information = this.iconButton(actions, 'info', 'Geographical information', () => showLocationMapInformation(this.plugin, file, information, current)); information.addClass('saga-lore-geographical-information'); actions.insertBefore(information, actions.firstChild);
					}).catch(() => { /* The map opener reports invalid storage; never present stale information. */ });
				};
			}
			installGallery = this.imageGallery.render(container, file, readLoreImages(source), false);
			const typeSection = container.createDiv('saga-plot-section'), assignment = new LoreTypeAssignment(this.plugin.lorePreparation, () => this.plugin.getActiveLoreCatalog());
			const typeProperty = properties.find(property => fieldKey(property.key) === 'saga-type');
			this.select(typeSection, 'Lore type', effectiveLoreTypes(this.plugin.settings, scope.projectId), type, !typeProperty || typeProperty.editable && typeProperty.type === 'text', choice => {
				this.save(current => assignment.assign(file, choice, scope, current, { value: type }), file);
			}, 'Unclassified');
			const associated = loreAssociatedPropertiesFor(effectiveLoreAssociatedProperties(this.plugin.settings, scope.projectId), type);
			if (associated.length || eligible) {
				const fields = container.createDiv('saga-plot-section'), saga = readSagaScalarProperties(values);
				for (const property of associated) {
					if ([LORE_IMAGES_PROPERTY, LORE_ACTIVE_IMAGE_PROPERTY].includes(property.key)) continue;
					const reading = associatedReading(saga, property.key), raw = properties.find(item => item.key.toLocaleLowerCase() === property.key);
					this.select(fields, property.label, property.choices, reading.value, reading.supported && (!raw || raw.editable), choice => {
						this.save(current => assignment.assignAssociated(file, property, choice, scope, current, { value: reading.value }), file);
					});
				}
			if (eligible) {
				renderGeographyFields(fields, file, source, this.plugin, this.saveGeography.bind(this), this.row.bind(this), this.iconButton.bind(this), this.openNote.bind(this), this.hint.bind(this));
				const population = fields.querySelector<HTMLInputElement>('input[aria-label="Population"]');
				if (population) {
					population.dataset.property = 'geography:population';
					population.addEventListener('input', () => { population.dataset.dirty = 'true'; });
					population.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.isComposing) { population.dataset.dirty = 'false'; this.renderedKey = ''; this.schedule(); } });
					const reading = readGeographyField(source, 'population'), saved = String(reading.value ?? '');
					population.dataset.saved = saved;
					this.restoreDraft(population, population.parentElement ?? fields, file, saved, attempt => {
						const text = population.value.trim();
						if (text !== '' && (!/^\d+$/u.test(text) || !Number.isSafeInteger(Number(text)))) { new Notice('Population must be a nonnegative safe integer.'); return; }
						void this.saveGeography(file, 'population', text === '' ? null : Number(text), reading.token, attempt);
					});
				}
				this.atlasRow = { host: fields.createDiv('saga-lore-atlas-controls'), file };
				void this.renderAtlasRow();
			}
			}
			// Relationships follow the type, associated and Location fields; the retained section moves with each render.
			container.append(this.relationships.element); this.relationships.show(file);
			this.properties(container, file, properties);
			// Construction can trigger native work (e.g. frontmatter visibility). Keep
			// field tokens and presentation from the same current authoritative buffer.
			if (!sourceCurrent()) { this.schedule(); return; }
			renderedKey = key;
			renderedRegistryKey = registryKey;
		} catch (error) { this.hint(container, error instanceof Error ? error.message : 'Lore metadata needs attention.', true); }
		if (!current() || generation !== this.generation) return;
		// Capture focus before moving retained rows out of the live panel: native DOM
		// removal can blur their input even though the same node will be reattached.
		const active = this.contentEl.ownerDocument.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
		const focusedProperty = active && this.contentEl.contains(active) ? active.dataset.property : undefined;
		const selection = typeof active?.selectionStart === 'number' && typeof active.selectionEnd === 'number'
			? { start: active.selectionStart, end: active.selectionEnd } : null;
		// Preserve only rows containing drafts. A refused numeric/list edit must not
		// freeze type/Geography controls or the gallery with obsolete field tokens.
		const preserved = new Set<HTMLElement>();
		for (const input of Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-dirty="true"]'))) {
			const row = input.closest<HTMLElement>('.saga-plot-row');
			if (!row || preserved.has(row)) continue;
			preserved.add(row);
			const replacement = Array.from(container.querySelectorAll<HTMLElement>('[data-property]'))
				.find(element => element.dataset.property === input.dataset.property)?.closest<HTMLElement>('.saga-plot-row');
			if (replacement) replacement.replaceWith(row);
			else container.querySelector('.saga-lore-other-properties')?.append(row);
		}
		const scroll = this.contentEl.scrollTop;
		this.releaseHeaderActions?.();
		this.contentEl.replaceChildren(...Array.from(container.childNodes)); this.contentEl.scrollTop = scroll;
		this.releaseHeaderActions = bindHeaderActions(this.contentEl);
		this.renderedKey = renderedKey; this.renderedRegistryKey = renderedRegistryKey; installGallery?.(); installMapInformation?.();
		if (focusedProperty) {
			const replacement = Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-property]')).find(element => element.dataset.property === focusedProperty);
			const focusTarget = replacement?.hidden ? replacement.parentElement?.querySelector<HTMLElement>('a') : replacement;
			focusTarget?.focus();
			if (selection && replacement && !replacement.hidden && (replacement.tagName === 'TEXTAREA' || replacement.tagName === 'INPUT'
				&& ['text', 'search', 'tel', 'url', 'password'].includes((replacement as HTMLInputElement).type)))
				(replacement as HTMLInputElement | HTMLTextAreaElement).setSelectionRange(selection.start, selection.end);
		}
	}
}

class LorePropertyChooser extends FuzzySuggestModal<ObsidianPropertyChoice> {
	constructor(app: App, private choices: ObsidianPropertyChoice[], private choose: (property: ObsidianPropertyChoice) => void) {
		super(app); this.setPlaceholder('Search existing properties');
	}
	getItems(): ObsidianPropertyChoice[] { return this.choices; }
	getItemText(property: ObsidianPropertyChoice): string { return property.name; }
	onChooseItem(property: ObsidianPropertyChoice): void { this.choose(property); }
}
