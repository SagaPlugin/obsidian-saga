import { ButtonComponent, Menu, Modal, Notice, setIcon, setTooltip, type App } from 'obsidian';
import { copyStructure, customCatalogue, exportStructure, importStructure, type CustomStructure, type StructureDeletion } from './custom-story-structures';
import { STORY_STRUCTURES, type StoryStructureDefinition, type StoryStructureId } from './planning-plot-structures';
import { action, editStructure, showStructureError } from './story-structure-editor';
import { inspectStoryStructure } from './story-structure-inspector';
import { renderBeatStrip, renderBeatWheel, renderIconTile, structureIcon, structureLayout } from './story-structure-presentation';

export interface StructureLibraryStore {
	library(): readonly CustomStructure[];
	adoptions(projectId: string): readonly CustomStructure[];
	otherUsers(id: string, projectId: string): readonly string[];
	remove(preview: StructureDeletion): Promise<void>;
	/** Compare the displayed version with current settings inside the project transition queue. */
	write(expected: CustomStructure | undefined, next: CustomStructure, retained?: { projectId: string; definition: CustomStructure }): Promise<void>;
}

async function exportFile(win: Window, definition: CustomStructure) {
	const dialog = (win as Window & { electron?: { remote?: { dialog?: {
		showSaveDialog(options: { title: string; defaultPath: string; filters: { name: string; extensions: string[] }[] }): Promise<{ canceled: boolean; filePath?: string }>;
	} } } }).electron?.remote?.dialog;
	if (!dialog?.showSaveDialog) throw new Error('The desktop Save dialog is unavailable.');
	const json = exportStructure(definition);
	const { canceled, filePath } = await dialog.showSaveDialog({ title: 'Export story structure',
		defaultPath: definition.name.replace(/[<>:"/\\|?*]/gu, '-') + '.saga-structure.json',
		filters: [{ name: 'Saga story structure', extensions: ['saga-structure.json'] }] });
	if (canceled || !filePath) return;
	if (!filePath.toLowerCase().endsWith('.saga-structure.json')) throw new Error('Choose a filename ending in .saga-structure.json.');
	const fs = require('node:fs/promises') as typeof import('node:fs/promises');
	const tmp = filePath + '.' + crypto.randomUUID() + '.tmp';
	await fs.writeFile(tmp, json + '\n', { flag: 'wx' });
	try { await fs.rename(tmp, filePath); }
	finally { await fs.rm(tmp, { force: true }); }
}

type Filter = 'all' | 'built-in' | 'custom';

/** A labelled button with a leading icon, run through the shared error reporting of `action`. */
function iconAction(parent: HTMLElement, icon: string, label: string, run: () => void | Promise<void>, cls = '') {
	const button = action(parent, '', run).buttonEl;
	for (const name of cls.split(' ').filter(Boolean)) button.addClass(name);
	button.addClass('saga-story-library-button');
	setIcon(button.createSpan({ attr: { 'aria-hidden': 'true' } }), icon);
	button.createSpan({ text: label });
	return button;
}

/**
 * The Story Structure Library: built-in and custom frameworks as rows with a beat strip or wheel, Inspect and
 * Choose/Add missing, and one compact actions menu per row for duplication and custom management.
 */
export function openStructureLibrary(app: App, projectId: string, selection: () => StoryStructureId | null, store: StructureLibraryStore | undefined,
	choose: (id: StoryStructureId, expectedActive: StoryStructureId | null, definition?: CustomStructure, update?: boolean) => void) {
	const modal = new Modal(app);
	modal.modalEl.addClass('saga-story-structure-picker-modal');
	modal.titleEl.setText('Story Structure Library');
	modal.titleEl.addClass('saga-story-dialog-title');
	renderIconTile(modal.titleEl, 'layers', 'is-title', true);
	const root = modal.contentEl;
	root.addClass('saga-story-structure-picker');
	root.createEl('p', { cls: 'saga-story-dialog-intro', text: store
		? 'Choose, create and manage story structures. Add plot points creates one canonical card per beat of the project\'s story structure.'
		: 'Add plot points creates one canonical card per beat of the project\'s story structure.' });
	const toolbar = root.createDiv('saga-story-library-toolbar');
	const options = root.createDiv({ cls: 'saga-story-structure-options', attr: { role: 'list' } });
	const footer = root.createDiv('saga-story-library-footer');
	let filter: Filter = 'all';
	const file = root.createEl('input', { type: 'file', attr: { accept: '.saga-structure.json,.json', 'aria-hidden': 'true' } });
	file.hidden = true;
	file.addEventListener('change', () => {
		const chosen = file.files?.[0]; file.value = '';
		if (chosen) void load(chosen).catch(showStructureError);
	});

	const edit = (draft: CustomStructure, expected?: CustomStructure, retained?: CustomStructure) => editStructure(app, draft, async valid => {
		await store!.write(expected, { ...valid, revision: (expected?.revision ?? retained?.revision ?? 0) + 1 },
			retained && { projectId, definition: retained }); draw();
	}, expected || retained ? 'edit' : 'new');
	function confirm(title: string, message: string, label: string, run: () => Promise<void>, destructive = false) {
		const dialog = new Modal(app); dialog.titleEl.setText(title); dialog.contentEl.createEl('p', { text: message });
		const row = dialog.contentEl.createDiv('modal-button-container');
		action(row, 'Cancel', () => dialog.close());
		const button = action(row, label, async () => { dialog.close(); await run(); draw(); });
		if (destructive) button.setWarning(); else button.setCta();
		dialog.open();
	}
	async function load(chosen: File) {
		const result = importStructure(await chosen.text(), store!.library());
		if (result.status === 'identical') { new Notice('This revision is already in the library.'); return; }
		if (result.status === 'conflict') {
			confirm('Structure identity already in use', 'The library holds different content under this ID. Import an independent copy with new structure and beat identities?',
				'Import as copy', () => store!.write(undefined, copyStructure(customCatalogue(result.structure))));
			return;
		}
		await store!.write(undefined, result.structure);
		new Notice(`Imported ${result.structure.name}. Choose it to use it in this project.`);
		draw();
	}
	function showMenu(menu: Menu, button: HTMLElement) {
		const rect = button.getBoundingClientRect();
		menu.showAtPosition({ x: rect.right, y: rect.bottom + 4 });
	}

	function draw() {
		options.empty(); toolbar.empty(); footer.empty();
		const active = selection(), library = store?.library() ?? [], adopted = store?.adoptions(projectId) ?? [];
		const retained = adopted.filter(own => !library.some(s => s.id === own.id));
		const customCount = library.length + retained.length;

		if (store) {
			const filters = toolbar.createDiv({ cls: 'saga-story-library-filters', attr: { role: 'group', 'aria-label': 'Show' } });
			for (const [id, icon, label] of [['all', 'layout-grid', `All structures (${STORY_STRUCTURES.length + customCount})`],
				['built-in', 'layers', `Built-in (${STORY_STRUCTURES.length})`], ['custom', 'waypoints', `Custom (${customCount})`]] as const) {
				const button = iconAction(filters, icon, label, () => { filter = id; draw(); }, 'saga-story-library-filter');
				button.toggleClass('is-selected', id === filter);
				button.setAttr('aria-pressed', String(id === filter));
			}
			const tools = toolbar.createDiv('saga-story-library-tools');
			iconAction(tools, 'plus', 'New structure', () => edit(copyStructure()), 'mod-cta');
			iconAction(tools, 'download', 'Import…', () => file.click());
		}

		function row(structure: StoryStructureDefinition, saved?: CustomStructure, own?: CustomStructure) {
			const selected = active === structure.id, custom = saved ?? own;
			const use = (definition?: CustomStructure, update = false) => { modal.close(); choose(structure.id, active, definition, update); };
			const card = options.createDiv({ cls: 'saga-story-structure-option', attr: { role: 'listitem' } });
			card.toggleClass('is-active', selected);
			renderIconTile(card, structureIcon(structure));
			const text = card.createDiv('saga-story-structure-option-text');
			const name = text.createDiv('saga-story-structure-option-name');
			name.createSpan({ cls: 'saga-story-structure-option-title', text: structure.name });
			name.createSpan({ cls: 'saga-story-pill', text: `${structure.points.length} beat${structure.points.length === 1 ? '' : 's'}` });
			if (selected) name.createSpan({ cls: 'saga-story-pill is-active', text: 'Active' });
			const kind = name.createSpan({ cls: 'saga-story-pill is-kind', text: custom ? 'Custom' : 'Built-in' });
			if (custom) setTooltip(kind, own ? `This project uses revision ${own.revision}${saved ? `; the library holds revision ${saved.revision}` : ''}.` : `Library revision ${saved!.revision}.`);
			if (structure.description) text.createDiv({ cls: 'saga-story-structure-option-description', text: structure.description });
			const different = saved && own && exportStructure(saved) !== exportStructure(own);
			if (different || (own && !saved)) {
				const notice = text.createDiv('saga-story-structure-option-notice');
				setIcon(notice.createSpan({ attr: { 'aria-hidden': 'true' } }), different ? 'refresh-cw' : 'info');
				notice.createSpan({ text: different ? `Project revision ${own.revision} · library revision ${saved.revision} available.`
					: `Retained project copy, revision ${own.revision}. Saving an edit restores it to the library.` });
				if (different && selected) {
					new ButtonComponent(notice).setButtonText('Review update').setClass('saga-story-link-button').onClick(() => use(saved, true));
				}
			}
			const preview = card.createDiv('saga-story-structure-option-preview');
			if (structureLayout(structure) === 'circle') renderBeatWheel(preview, structure);
			else renderBeatStrip(preview, structure);
			const actions = card.createDiv('saga-story-structure-option-actions');
			action(actions, 'Inspect', () => inspectStoryStructure(app, structure));
			const button = action(actions, selected ? 'Add missing' : 'Choose', () => use(own ?? saved));
			if (selected) button.setCta();
			if (!store) return;
			const more = new ButtonComponent(actions).setIcon('more-horizontal').setTooltip('More actions').setClass('clickable-icon').setClass('saga-story-structure-more');
			more.buttonEl.setAttr('aria-label', `More actions for ${structure.name}`);
			more.buttonEl.setAttr('aria-haspopup', 'menu');
			more.onClick(() => {
				const menu = new Menu();
				if (custom) menu.addItem(item => item.setTitle(saved ? 'Edit' : 'Edit project copy').setIcon('pencil')
					.onClick(() => edit(custom, saved, saved ? undefined : own)));
				menu.addItem(item => item.setTitle(custom ? 'Duplicate' : 'Duplicate as custom structure').setIcon('copy')
					.onClick(() => edit(copyStructure(saved ? customCatalogue(saved) : structure))));
				if (custom) {
					// When the project's adopted revision differs, both definitions can be exported and are named apart.
					menu.addItem(item => item.setTitle(saved && !different ? 'Export…' : saved ? 'Export library revision…' : 'Export project revision…')
						.setIcon('upload').onClick(() => { void exportFile(root.win, custom).catch(showStructureError); }));
					if (different) menu.addItem(item => item.setTitle('Export project revision…').setIcon('upload')
						.onClick(() => { void exportFile(root.win, own).catch(showStructureError); }));
					menu.addSeparator();
					menu.addItem(item => item.setTitle('Delete…').setIcon('trash-2').setWarning(true).onClick(() => {
						const users = store.otherUsers(custom.id, projectId);
						const warning = [`Delete “${custom.name}”${saved ? ' from the vault library' : ' from this project'}?`];
						if (selected) warning.push('This structure is active in this project. Deleting it clears the project’s selection.');
						if (own) warning.push('Its Canvas cards will be detached. Their text, positions and connections will be preserved.');
						if (users.length) warning.push(`Other projects retain their adopted copies: ${users.join(', ')}.`);
						confirm('Delete custom structure', warning.join(' '), 'Delete custom structure',
							() => store.remove({ projectId, id: custom.id, active: selected, saved, adopted: own }), true);
					}));
				}
				showMenu(menu, more.buttonEl);
			});
		}

		if (filter !== 'custom') for (const s of STORY_STRUCTURES) row(s);
		if (filter !== 'built-in') {
			if (filter === 'all' && customCount) options.createDiv({ cls: 'saga-story-structure-divider', attr: { role: 'separator' } });
			for (const saved of library) { const own = adopted.find(s => s.id === saved.id); row(customCatalogue(own ?? saved), saved, own); }
			for (const own of retained) row(customCatalogue(own), undefined, own);
			if (filter === 'custom' && !customCount) options.createDiv({ cls: 'saga-story-structure-empty',
				text: 'No custom structures yet. Create one with New structure, duplicate a built-in from its menu, or import a .saga-structure.json file.' });
		}

		const status = footer.createDiv('saga-story-library-status');
		setIcon(status.createSpan({ attr: { 'aria-hidden': 'true' } }), 'info');
		const current = active && (STORY_STRUCTURES.find(s => s.id === active)
			?? (() => { const own = adopted.find(s => s.id === active); return own && customCatalogue(own); })());
		if (current) {
			status.createSpan({ text: 'Project uses: ' });
			status.createSpan({ cls: 'saga-story-library-current', text: current.name });
			status.createSpan({ text: ` · ${current.points.length} beat${current.points.length === 1 ? '' : 's'}` });
		} else status.createSpan({ text: 'This project has no story structure yet. Choose one to add its plot points.' });
		action(footer, 'Cancel', () => modal.close());
	}
	draw();
	modal.open();
}
