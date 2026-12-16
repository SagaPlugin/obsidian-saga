/**
 * Export (advanced): one native dialog bound to its project and Binder rows. Scope, preset and format come first;
 * structure, book, layout and book details follow, each showing only what the chosen format uses. **Export…** opens
 * the desktop Save dialog, then reads, renders and saves with progress and a Cancel before publication.
 */
import { ButtonComponent, FuzzySuggestModal, Menu, Modal, Notice, Setting, TFile, type App, type DropdownComponent } from 'obsidian';
import { narrativeLensActive } from '../../core/store';
import { confirmAction } from '../../shared/confirm-action';
import { containsPath } from '../../snapshots/snapshot-paths';
import { binderCoreTitle } from '../../binder/binder-items';
import {
	allPresets, authorSurname, cloneOptions, exportFileName, FORMAT_LABELS, isPaged, isRich, normalizeBookDetails, normalizeCompileOptions,
	sameOptions, type BookDetails, type CompileFormat, type CompileOptions, type CompilePreset, type CompileSettings,
} from './compile-options';
import { isWholeBook, resolveScope, type ExportScope } from './compile-scope';
import { exportBook, hostCutPredicate, matterNotes, type CompileHost, type CompileStage } from './compile-service';
import { chooseSaveTarget, guardVaultTarget, startDirectory, type VaultGuard } from './compile-publish';
import { ExportCancelledError } from './compile-reader';
import { CompileContentsPanel, contentsEntries } from './compile-contents';

export interface CompileDialogHost extends CompileHost {
	compileSettings(): CompileSettings;
	saveCompileSettings(update: (settings: CompileSettings) => void): Promise<void>;
	bookDetails(projectId: string): BookDetails | undefined;
	saveBookDetails(projectId: string, details: BookDetails | undefined): Promise<void>;
	vaultGuard(): VaultGuard;
	/** Formats whose writer is available in this build. */
	available(format: CompileFormat): boolean;
}

const HEADING_LABELS = { both: 'Number and title', number: 'Number only', title: 'Title only', none: 'None' } as const;
const SEPARATOR_LABELS = { asterisks: '* * *', hash: '#', space: 'Blank line', custom: 'Custom text', none: 'None' } as const;

class MatterNoteModal extends FuzzySuggestModal<TFile> {
	constructor(app: App, private readonly root: string, private readonly chosen: (file: TFile) => void) {
		super(app);
		this.setPlaceholder('Choose a note outside the manuscript');
	}
	getItems(): TFile[] { return this.app.vault.getMarkdownFiles().filter(file => !containsPath(this.root, file.path)).sort((a, b) => a.path.localeCompare(b.path)); }
	getItemText(file: TFile): string { return file.path; }
	onChooseItem(file: TFile): void { this.chosen(file); }
}

function addChoices<T extends string | number>(dropdown: DropdownComponent, choices: readonly (readonly [T, string])[], value: T): void {
	const list = choices.some(([key]) => key === value) ? choices : [...choices, [value, String(value)] as const];
	for (const [key, label] of list) dropdown.addOption(String(key), label);
	dropdown.setValue(String(value));
}

export class CompileDialog extends Modal {
	private options: CompileOptions;
	private preset: CompilePreset;
	private details: BookDetails;
	private detailsChanged = false;
	private wholeBook: boolean;
	private running: AbortController | null = null;
	private statusEl!: HTMLElement;
	private exportButton!: ButtonComponent;
	private cancelButton!: ButtonComponent;
	private bodyEl!: HTMLElement;
	private presetRow: Setting | null = null;
	/** The read-only "In this export" list attached beside the dialog. */
	private contents: CompileContentsPanel | null = null;
	/** A project card opened while a Narrative lens filters the Binder offers the lens view or the entire book. */
	private readonly cardLens: boolean;
	private closed = false;

	constructor(app: App, private readonly host: CompileDialogHost, readonly exportScope: ExportScope, private readonly onClosed: (dialog: CompileDialog) => void) {
		super(app);
		const settings = host.compileSettings();
		const presets = allPresets(settings);
		this.preset = presets.find(preset => preset.id === settings.lastPreset) ?? presets[0]!;
		this.cardLens = isWholeBook(exportScope) && narrativeLensActive();
		// The project card exports what the Binder shows: the lens view while a lens is active, otherwise the whole book.
		this.wholeBook = isWholeBook(exportScope) && !this.cardLens;
		this.options = this.baseline();
		const stored = host.bookDetails(exportScope.projectId) ?? {};
		this.details = { ...stored, contact: [...stored.contact ?? []], front: [...stored.front ?? []], back: [...stored.back ?? []] };
		if (!this.details.title) this.details.title = host.projectName(exportScope.projectId) ?? '';
		if (!this.details.author && settings.lastAuthor) this.details.author = settings.lastAuthor;
	}

	onOpen(): void {
		this.modalEl.addClass('saga-compile-dialog');
		this.titleEl.setText('Export manuscript');
		this.contents = new CompileContentsPanel(this.modalEl, this.containerEl, () => this.modalEl.querySelector<HTMLElement>('.saga-compile-contents-toggle'));
		this.bodyEl = this.contentEl.createDiv({ cls: 'saga-compile-body' });
		const footer = this.contentEl.createDiv({ cls: 'saga-compile-footer' });
		this.statusEl = footer.createDiv({ cls: 'saga-compile-status', attr: { role: 'status', 'aria-live': 'polite' } });
		const buttons = footer.createDiv({ cls: 'modal-button-container' });
		this.cancelButton = new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => {
			if (this.running) this.running.abort(); else this.close();
		});
		this.exportButton = new ButtonComponent(buttons).setButtonText('Export…').setCta().onClick(() => { void this.export(); });
		this.render();
	}

	/** Close without exporting; a run in progress is cancelled and releases its resources. */
	cancelAndClose(): void {
		this.running?.abort();
		this.close();
	}

	onClose(): void {
		this.closed = true;
		this.contents?.hide();
		this.running?.abort();
		this.contentEl.empty();
		this.onClosed(this);
	}

	private setStatus(text: string, kind: 'info' | 'error' = 'info'): void {
		this.statusEl.setText(text);
		this.statusEl.toggleClass('is-error', kind === 'error');
	}

	/**
	 * The scope's current scenes and summary, resolved again for every render (and once more on Export). Cut scenes
	 * get a line of their own: muted when the whole book leaves them out, a warning when a selection includes them.
	 */
	private currentScope(): { summary: string; scenes: string[]; cut: { text: string; warning: boolean; titles: string } | null } {
		try {
			const scope = resolveScope(this.app, this.exportScope, this.wholeBook, this.host.current(), hostCutPredicate(this.host));
			const count = scope.files.length;
			const scenes = (n: number) => `${n} cut ${n === 1 ? 'scene' : 'scenes'}`;
			const titles = scope.cut.map(path => binderCoreTitle(path.slice(path.lastIndexOf('/') + 1), false, 'md')).join('\n');
			const cut = scope.cut.length ? { text: `Includes ${scenes(scope.cut.length)}`, warning: true, titles }
				: scope.omitted ? { text: `${scenes(scope.omitted)} left out`, warning: false, titles: '' } : null;
			// A selection exports what the Binder shows; say so when the Narrative lens is filtering it.
			return { summary: `${count} ${count === 1 ? 'scene' : 'scenes'}${scope.lens ? ' shown by the Narrative lens' : ''}`, scenes: scope.files.map(file => file.path), cut };
		} catch (error) { return { summary: error instanceof Error ? error.message : String(error), scenes: [], cut: null }; }
	}

	private render(): void {
		const el = this.bodyEl;
		const scroll = el.scrollTop;
		el.empty();
		const format = this.options.format;
		const book = this.host.projectName(this.exportScope.projectId) ?? 'Book';

		// Scope: the book, what is exported and how many scenes, resolved again on Export. The list button beside the
		// choice opens the folders and scenes of this export in a panel attached to the dialog.
		const card = isWholeBook(this.exportScope);
		const resolved = this.currentScope();
		const scope = new Setting(el).setName('Scope').setDesc(`${book} · ${resolved.summary}`);
		if (resolved.cut) {
			const note = scope.descEl.createDiv({ cls: `saga-compile-scope-note${resolved.cut.warning ? ' mod-warning' : ''}`, text: resolved.cut.text });
			if (resolved.cut.titles) note.setAttribute('title', resolved.cut.titles);
		}
		const panelSummary = resolved.cut ? `${resolved.summary} · ${resolved.cut.text}` : resolved.summary;
		if (card && !this.cardLens) scope.controlEl.createSpan({ cls: 'saga-compile-value', text: 'Entire book' });
		else scope.addDropdown(dropdown => {
			dropdown.addOption('selection', card ? 'Shown by the Narrative lens' : 'Selection').addOption('book', 'Entire book')
				.setValue(this.wholeBook ? 'book' : 'selection').onChange(value => {
					this.wholeBook = value === 'book';
					// The scope decides the starting book matter; the writer's other choices stay.
					const start = this.baseline();
					this.options.titlePage = start.titlePage;
					this.options.bookMatter = start.bookMatter;
					this.render();
				});
		});
		scope.addExtraButton(button => {
			const sync = () => {
				const open = this.contents?.isOpen ?? false;
				button.setTooltip(open ? 'Hide the folders and scenes in this export' : 'Show the folders and scenes in this export');
				button.extraSettingsEl.setAttribute('aria-pressed', String(open));
				button.extraSettingsEl.toggleClass('is-active', open);
			};
			button.setIcon('list-tree').onClick(() => {
				if (this.contents?.isOpen) this.contents.hide();
				else this.contents?.show(contentsEntries(this.exportScope.root, resolved.scenes), panelSummary);
				sync();
			});
			button.extraSettingsEl.addClass('saga-compile-contents-toggle');
			sync();
		});
		this.contents?.update(contentsEntries(this.exportScope.root, resolved.scenes), panelSummary);

		const presetRow = new Setting(el).setName('Preset');
		this.presetRow = presetRow;
		presetRow.addDropdown(dropdown => {
			for (const preset of allPresets(this.host.compileSettings())) dropdown.addOption(preset.id, preset.name);
			dropdown.setValue(this.preset.id).onChange(id => {
				const preset = allPresets(this.host.compileSettings()).find(entry => entry.id === id);
				if (!preset) return;
				this.preset = preset;
				this.options = this.baseline();
				this.render();
			});
		});
		presetRow.addExtraButton(button => button.setIcon('more-horizontal').setTooltip('Preset actions').onClick(() => {
			const menu = new Menu();
			menu.addItem(item => item.setTitle('Save as new preset…').setIcon('plus').onClick(() => this.savePresetAs()));
			const changed = !sameOptions(this.options, this.baseline());
			menu.addItem(item => item.setTitle(`Update "${this.preset.name}"`).setIcon('save').setDisabled(this.preset.builtIn || !changed)
				.onClick(() => { void this.updatePreset(); }));
			menu.addItem(item => item.setTitle(`Delete "${this.preset.name}"`).setIcon('trash').setDisabled(this.preset.builtIn)
				.onClick(() => { void this.deletePreset(); }));
			const rect = button.extraSettingsEl.getBoundingClientRect();
			menu.showAtPosition({ x: rect.left, y: rect.bottom });
		}));

		new Setting(el).setName('Format').addDropdown(dropdown => {
			for (const key of Object.keys(FORMAT_LABELS) as CompileFormat[])
				dropdown.addOption(key, FORMAT_LABELS[key] + (this.host.available(key) ? '' : ' (not available yet)'));
			dropdown.setValue(format).onChange(value => { this.options.format = value as CompileFormat; this.render(); });
		});

		// Structure.
		new Setting(el).setName('Structure').setHeading();
		new Setting(el).setName('Chapter headings').addDropdown(dropdown => {
			addChoices(dropdown, Object.entries(HEADING_LABELS) as [CompileOptions['chapterHeadings'], string][], this.options.chapterHeadings);
			dropdown.onChange(value => { this.options.chapterHeadings = value as CompileOptions['chapterHeadings']; this.render(); });
		});
		if (this.options.chapterHeadings === 'both' || this.options.chapterHeadings === 'number')
			new Setting(el).setName('Chapter label').addText(text => text.setValue(this.options.chapterLabel).setPlaceholder('Chapter')
				.onChange(value => { this.options.chapterLabel = value.trim() || 'Chapter'; this.refreshPresetState(); }));
		this.toggle(el, 'Part headings', 'partHeadings');
		this.toggle(el, 'Scene titles', 'sceneTitles');
		new Setting(el).setName('Scene separator').addDropdown(dropdown => {
			addChoices(dropdown, Object.entries(SEPARATOR_LABELS) as [CompileOptions['separator'], string][], this.options.separator);
			dropdown.onChange(value => { this.options.separator = value as CompileOptions['separator']; this.render(); });
		});
		if (this.options.separator === 'custom')
			new Setting(el).setName('Separator text').addText(text => text.setValue(this.options.customSeparator).setPlaceholder('~')
				.onChange(value => { this.options.customSeparator = value; this.refreshPresetState(); }));

		// Book.
		new Setting(el).setName('Book').setHeading();
		this.toggle(el, 'Title page', 'titlePage', true);
		if (this.options.titlePage) this.toggle(el, 'Word count on the title page', 'wordCount');
		this.toggle(el, 'Front and back matter', 'bookMatter', true);
		if (isRich(format)) {
			new Setting(el).setName('Cover').addToggle(toggle => toggle.setValue(this.details.useCover === true)
				.onChange(value => { this.details.useCover = value; this.detailsChanged = true; }));
			this.toggle(el, 'Highlight colour', 'highlights');
		}
		if (format === 'html' || format === 'epub') this.toggle(el, format === 'html' ? 'Linked contents' : 'Contents page', 'contents');

		if (isPaged(format)) this.renderLayout(el);
		this.renderDetails(el);
		el.scrollTop = scroll;
		this.refreshPresetState();
	}

	private toggle(el: HTMLElement, name: string, key: 'partHeadings' | 'sceneTitles' | 'titlePage' | 'wordCount' | 'bookMatter' | 'contents' | 'highlights', rerender = false): void {
		new Setting(el).setName(name).addToggle(toggle => toggle.setValue(this.options[key]).onChange(value => {
			this.options[key] = value;
			if (rerender) this.render(); else this.refreshPresetState();
		}));
	}

	private renderLayout(el: HTMLElement): void {
		const layout = this.options.layout;
		new Setting(el).setName('Page layout').setHeading();
		const choose = <K extends 'size' | 'margin' | 'fontSize' | 'lineSpacing' | 'paragraphSpacing' | 'indent' | 'align'>(name: string, key: K,
			choices: readonly (readonly [string | number, string])[]) => new Setting(el).setName(name).addDropdown(dropdown => {
			addChoices(dropdown, choices, layout[key] as string | number);
			dropdown.onChange(value => {
				(layout as unknown as Record<string, string | number>)[key] = typeof layout[key] === 'number' ? Number(value) : value;
				this.refreshPresetState();
			});
		});
		choose('Page size', 'size', [['letter', 'US Letter'], ['a4', 'A4']]);
		choose('Margins', 'margin', [[0.75, '0.75 in (19 mm)'], [1, '1 in (25 mm)'], [1.25, '1.25 in (32 mm)'], [1.5, '1.5 in (38 mm)']]);
		new Setting(el).setName('Font').addText(text => text.setValue(layout.font).setPlaceholder('Times New Roman')
			.onChange(value => { layout.font = value.trim() || 'Times New Roman'; this.refreshPresetState(); }));
		choose('Font size', 'fontSize', [[10, '10 pt'], [11, '11 pt'], [12, '12 pt'], [13, '13 pt'], [14, '14 pt']]);
		choose('Line spacing', 'lineSpacing', [[1, 'Single'], [1.15, '1.15'], [1.4, '1.4'], [1.5, '1.5'], [2, 'Double']]);
		choose('Paragraph spacing', 'paragraphSpacing', [[0, 'None'], [6, '6 pt after'], [12, '12 pt after']]);
		choose('First-line indent', 'indent', [[0, 'None'], [0.25, '0.25 in'], [0.3, '0.3 in'], [0.5, '0.5 in']]);
		choose('Alignment', 'align', [['left', 'Left'], ['justify', 'Justified']]);
		const flag = (name: string, key: 'chapterBreaks' | 'pageNumbers' | 'runningHeader') => new Setting(el).setName(name)
			.addToggle(toggle => toggle.setValue(layout[key]).onChange(value => { layout[key] = value; this.refreshPresetState(); }));
		flag('Chapters start on a new page', 'chapterBreaks');
		flag('Page numbers', 'pageNumbers');
		const header = flag('Running header', 'runningHeader');
		const surname = authorSurname(this.details.author ?? '');
		header.setDesc(`${surname || 'Surname'} / ${(this.details.title || 'Title').toLocaleUpperCase()} / page`);
	}

	private renderDetails(el: HTMLElement): void {
		new Setting(el).setName('Book details').setHeading().setDesc('Saved with this project for the next export.');
		const text = (name: string, key: 'title' | 'author' | 'language', placeholder: string) => new Setting(el).setName(name).addText(input =>
			input.setValue(this.details[key] ?? '').setPlaceholder(placeholder).onChange(value => { this.details[key] = value; this.detailsChanged = true; }));
		text('Title', 'title', this.host.projectName(this.exportScope.projectId) ?? 'Title');
		text('Author', 'author', 'Author name');
		new Setting(el).setName('Contact lines').addTextArea(area => {
			area.setValue((this.details.contact ?? []).join('\n')).setPlaceholder('Name\nAddress\nEmail');
			area.inputEl.rows = 3;
			area.onChange(value => { this.details.contact = value.split('\n'); this.detailsChanged = true; });
		});
		text('Language', 'language', 'en').setDesc(this.details.language?.trim() ? '' : 'English (en) unless you enter another language tag.');
		if (this.options.bookMatter) {
			const notes = matterNotes(this.app, this.details, this.exportScope.root);
			this.matterList(el, 'Front matter', 'front', notes.missing, notes.inside);
			this.matterList(el, 'Back matter', 'back', notes.missing, notes.inside);
		}
	}

	private matterList(el: HTMLElement, name: string, key: 'front' | 'back', missing: readonly string[], inside: readonly string[]): void {
		const list = this.details[key] ?? [];
		const row = new Setting(el).setName(name);
		row.addButton(button => button.setButtonText('Add note…').onClick(() => new MatterNoteModal(this.app, this.exportScope.root, file => {
			this.details[key] = [...this.details[key] ?? [], file.path];
			this.detailsChanged = true;
			this.render();
		}).open()));
		if (!list.length) { row.setDesc('None'); return; }
		const items = row.descEl.createEl('ol', { cls: 'saga-compile-matter' });
		list.forEach((path, index) => {
			const item = items.createEl('li');
			const file = this.app.vault.getAbstractFileByPath(path);
			item.createSpan({ text: file instanceof TFile ? binderCoreTitle(file.name, false, file.extension) : path, attr: { title: path } });
			if (missing.includes(path)) item.createSpan({ cls: 'saga-compile-problem', text: ' (missing)' });
			if (inside.includes(path)) item.createSpan({ cls: 'saga-compile-problem', text: ' (inside the manuscript)' });
			const remove = item.createEl('button', { cls: 'clickable-icon saga-compile-remove', attr: { 'aria-label': `Remove ${path}`, title: 'Remove' } });
			remove.setText('×');
			remove.addEventListener('click', () => {
				this.details[key] = list.filter((_entry, at) => at !== index);
				this.detailsChanged = true;
				this.render();
			});
		});
	}

	/** The preset's options as this scope starts them: an excerpt starts without title page or book matter. */
	private baseline(): CompileOptions {
		const options = cloneOptions(this.preset.options);
		if (!this.wholeBook) { options.titlePage = false; options.bookMatter = false; }
		return options;
	}

	/** Options to store in a preset: an excerpt's untouched scope defaults keep the preset's own choice. */
	private presetChoices(): CompileOptions {
		const options = normalizeCompileOptions(this.options), start = this.baseline();
		if (!this.wholeBook) {
			if (options.titlePage === start.titlePage) options.titlePage = this.preset.options.titlePage;
			if (options.bookMatter === start.bookMatter) options.bookMatter = this.preset.options.bookMatter;
		}
		return options;
	}

	private refreshPresetState(): void {
		if (this.running) return;
		const changed = !sameOptions(this.options, this.baseline());
		// The description reports the current state: these choices differ from the chosen preset.
		this.presetRow?.setDesc(changed ? 'Changed for this export. Update the preset or save a new one to keep these choices.' : '');
		this.exportButton.setDisabled(!this.host.available(this.options.format));
		if (!this.statusEl.hasClass('is-error'))
			this.setStatus(this.host.available(this.options.format) ? '' : `${FORMAT_LABELS[this.options.format]} export is not available in this build yet.`);
	}

	private savePresetAs(): void {
		const modal = new Modal(this.app);
		modal.titleEl.setText('Save preset');
		let name = '';
		new Setting(modal.contentEl).setName('Name').addText(text => {
			text.setPlaceholder('Preset name').onChange(value => { name = value; });
			window.setTimeout(() => text.inputEl.focus(), 0);
		});
		const buttons = modal.contentEl.createDiv({ cls: 'modal-button-container' });
		new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => modal.close());
		new ButtonComponent(buttons).setButtonText('Save').setCta().onClick(async () => {
			const trimmed = name.trim();
			if (!trimmed) { new Notice('Enter a name for the preset.'); return; }
			if (allPresets(this.host.compileSettings()).some(preset => preset.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase())) {
				new Notice(`A preset named "${trimmed}" already exists.`); return;
			}
			const preset: CompilePreset = { id: 'custom-' + crypto.randomUUID(), name: trimmed.slice(0, 80), builtIn: false, options: this.presetChoices() };
			try {
				await this.host.saveCompileSettings(settings => { settings.presets.push(preset); settings.lastPreset = preset.id; });
				this.preset = preset;
				modal.close();
				if (!this.closed) this.render();
			} catch (error) { new Notice(`Could not save the preset: ${error instanceof Error ? error.message : String(error)}`); }
		});
		modal.open();
	}

	private async updatePreset(): Promise<void> {
		if (this.preset.builtIn) return;
		const id = this.preset.id, options = this.presetChoices();
		try {
			await this.host.saveCompileSettings(settings => {
				settings.presets = settings.presets.map(preset => preset.id === id ? { ...preset, options } : preset);
			});
			this.preset = allPresets(this.host.compileSettings()).find(preset => preset.id === id) ?? this.preset;
			this.render();
		} catch (error) { new Notice(`Could not update the preset: ${error instanceof Error ? error.message : String(error)}`); }
	}

	private async deletePreset(): Promise<void> {
		if (this.preset.builtIn) return;
		const { id, name } = this.preset;
		if (!await confirmAction(this.app, 'Delete preset?', `Delete the export preset "${name}"? Exported files are not affected.`, 'Delete', { destructive: true })) return;
		try {
			await this.host.saveCompileSettings(settings => {
				settings.presets = settings.presets.filter(preset => preset.id !== id);
				if (settings.lastPreset === id) settings.lastPreset = allPresets(settings)[0]!.id;
			});
			this.preset = allPresets(this.host.compileSettings())[0]!;
			if (!this.closed) this.render();
		} catch (error) { new Notice(`Could not delete the preset: ${error instanceof Error ? error.message : String(error)}`); }
	}

	private async export(): Promise<void> {
		if (this.running || this.closed) return;
		const controller = new AbortController();
		this.running = controller;
		this.exportButton.setDisabled(true);
		this.modalEl.addClass('is-exporting');
		this.setStatus('Choose where to save the file.');
		const options = normalizeCompileOptions(this.options);
		const details = normalizeBookDetails({ ...this.details, contact: (this.details.contact ?? []).filter(line => line.trim()) }) ?? {};
		let published = false;
		try {
			if (this.detailsChanged) {
				try { await this.host.saveBookDetails(this.exportScope.projectId, details); this.detailsChanged = false; }
				catch (error) { new Notice(`Book details could not be saved: ${error instanceof Error ? error.message : String(error)}`); }
			}
			const settings = this.host.compileSettings();
			const directory = await startDirectory(settings.lastDirectory);
			const target = await chooseSaveTarget(options.format, directory, exportFileName(details.title || this.host.projectName(this.exportScope.projectId) || 'Manuscript', options.format));
			if (!target) { this.setStatus(''); return; }
			if (controller.signal.aborted || this.closed) throw new ExportCancelledError();
			await guardVaultTarget(target, this.host.vaultGuard());
			this.cancelButton.setButtonText('Cancel export');
			const stage = (_stage: CompileStage, detail: string) => { if (!this.closed) this.setStatus(detail + '…'); };
			const book = await exportBook(this.host, { scope: this.exportScope, wholeBook: this.wholeBook, options, details },
				target, controller.signal, stage);
			published = true;
			const warnings = book.warnings.length ? ` ${book.warnings.length === 1 ? 'One construct was' : `${book.warnings.length} constructs were`} approximated: ${book.warnings.slice(0, 3).map(warning => `${warning.source}: ${warning.message}`).join(' ')}${book.warnings.length > 3 ? ' …' : ''}` : '';
			new Notice(`Exported ${book.sceneCount} ${book.sceneCount === 1 ? 'scene' : 'scenes'} as ${FORMAT_LABELS[options.format]} to ${target.path}.${warnings}`, warnings ? 15000 : 8000);
			try {
				await this.host.saveCompileSettings(next => {
					next.lastPreset = this.preset.id;
					next.lastDirectory = target.path.slice(0, Math.max(target.path.lastIndexOf('\\'), target.path.lastIndexOf('/')));
					if (details.author) next.lastAuthor = details.author;
				});
			} catch (error) { console.error('[Saga] Could not remember export choices:', error); }
			this.close();
		} catch (error) {
			if (published) return;
			const cancelled = error instanceof ExportCancelledError || controller.signal.aborted;
			if (!this.closed) this.setStatus(cancelled ? 'Export cancelled. Nothing was written.' : `${error instanceof Error ? error.message : String(error)}`, cancelled ? 'info' : 'error');
			if (!cancelled) console.error('[Saga] Export failed:', error);
		} finally {
			this.running = null;
			if (!this.closed) {
				this.modalEl.removeClass('is-exporting');
				this.cancelButton.setButtonText('Cancel');
				this.exportButton.setDisabled(!this.host.available(this.options.format));
			}
		}
	}
}
