import { ButtonComponent, Modal, Notice, Setting, type App } from 'obsidian';
import { bindSearchDropdown, type SearchDropdownBinding } from '../../shared/search-dropdown';

/** One manuscript folder a scene can go into, named by its Binder path without ordering prefixes ("Act 1/Chapter 2"). */
export interface SceneDestination { readonly path: string; readonly title: string }

export interface SceneDestinationChoice {
	readonly title: string;
	readonly folder: string;
	/** Create this chapter folder first (inside `parent`), then the scene in it. */
	readonly newChapter?: { readonly parent: string; readonly name: string };
}

/**
 * The searchable manuscript-destination field shared by the Add scene dialogs: the manuscript root and Binder
 * folders titled without order prefixes, filtered as the writer types; same titles are told apart by path. Only a
 * chosen entry commits, by its full path; leaving the field unconfirmed restores the chosen title. The list floats
 * over the dialog and opens on a click, typing or an arrow key, not on the dialog's initial focus. The caller
 * disposes the returned binding when its dialog closes.
 */
export function addSceneDestinationField(setting: Setting, options: { key: string; label: string; placeholder?: string;
	destinations: readonly SceneDestination[]; value: () => string; choose: (path: string) => void }): SearchDropdownBinding {
	const name = (path: string) => options.destinations.find(item => item.path === path)?.title ?? path;
	let binding: SearchDropdownBinding | undefined;
	setting.addText(text => {
		const input = text.inputEl, field = input.parentElement!.createDiv('saga-add-scene-field');
		field.appendChild(input);
		input.type = 'search'; input.autocomplete = 'off'; input.placeholder = options.placeholder ?? 'Search chapters';
		input.setAttribute('aria-label', options.label);
		text.setValue(name(options.value()));
		// Escape dismisses the suggestions before it closes the dialog.
		input.addEventListener('keydown', event => { if (event.key === 'Escape' && input.getAttribute('aria-expanded') === 'true') event.stopPropagation(); });
		input.addEventListener('blur', () => window.setTimeout(() => {
			if (input.getAttribute('aria-expanded') !== 'true') input.value = name(options.value());
		}, 150));
		// The list floats in the window's top layer, over the dialog rather than inside it.
		binding = bindSearchDropdown(field, input, options.key, options.destinations.map(item => ({ ...item, icon: { icon: 'folder' } })),
			choice => { options.choose(choice.path); input.value = choice.title; }, undefined, true, false);
	});
	return binding!;
}

/**
 * A chapter folder was created but the scene was not: the dialog switches to that chapter, so retrying creates
 * only the scene instead of a second chapter.
 */
export class SceneCreatedChapterError extends Error {
	constructor(message: string, readonly chapter: SceneDestination) { super(message); }
}

/**
 * Add scene with a destination: a searchable chapter picker (Binder paths without prefixes) or a new chapter
 * inside a chosen folder, then the scene title. The dialog creates at most once at a time; a failure keeps it open
 * with its input. Built inside the function, like Planning's other dialogs, so loading this module needs no Modal.
 */
export function openAddSceneDestination(app: App, options: { intro: string; destinations: readonly SceneDestination[]; initial: string;
	create: (choice: SceneDestinationChoice) => Promise<void> }): void {
	const destinations = [...options.destinations];
	const known = destinations.some(item => item.path === options.initial);
	let folder = known ? options.initial : destinations[0]?.path ?? '';
	let parent = folder, creatingChapter = false, busy = false, closed = false, sceneTitle = '';
	const bindings: SearchDropdownBinding[] = [];
	const modal = new Modal(app);
	modal.modalEl.addClass('saga-add-scene-modal');
	modal.titleEl.setText('Add scene');
	modal.onClose = () => { closed = true; for (const binding of bindings.splice(0)) binding.dispose(); modal.contentEl.empty(); };

	const picker = (setting: Setting, key: string, label: string, value: () => string, choose: (path: string) => void) => {
		bindings.push(addSceneDestinationField(setting, { key, label, destinations, value, choose }));
		return setting;
	};

	const render = (): void => {
		for (const binding of bindings.splice(0)) binding.dispose();
		const content = modal.contentEl;
		content.empty();
		content.createEl('p', { cls: 'saga-add-scene-intro', text: options.intro });
		const inputs: { chapter?: HTMLInputElement; title?: HTMLInputElement } = {};
		if (!creatingChapter) {
			// Beside the field rather than at the end of a long list.
			picker(new Setting(content).setName('Chapter'), 'add-scene-chapter', 'Chapter', () => folder, path => { folder = path; })
				.addButton(button => button.setButtonText('New chapter').onClick(() => { creatingChapter = true; parent = folder; render(); }));
		} else {
			new Setting(content).setName('New chapter').addText(text => { inputs.chapter = text.inputEl; text.setPlaceholder('Chapter title'); })
				.addExtraButton(button => button.setIcon('x').setTooltip('Choose an existing chapter').onClick(() => { creatingChapter = false; render(); }));
			picker(new Setting(content).setName('Inside').setDesc('The folder that will contain the new chapter.'),
				'add-scene-parent', 'Parent folder', () => parent, path => { parent = path; });
		}
		new Setting(content).setName('Scene title').addText(text => {
			inputs.title = text.inputEl; text.setPlaceholder('Scene title'); text.setValue(sceneTitle);
			text.onChange(value => { sceneTitle = value; });
		});
		const buttons = content.createDiv('modal-button-container');
		new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => modal.close());
		const submit = new ButtonComponent(buttons).setButtonText('Add scene').setCta().onClick(() => {
			if (busy) return;
			sceneTitle = inputs.title?.value ?? sceneTitle;
			const chapter = inputs.chapter?.value.trim() ?? '';
			const choice: SceneDestinationChoice = creatingChapter
				? { title: sceneTitle, folder: parent, newChapter: { parent, name: chapter } }
				: { title: sceneTitle, folder };
			busy = true; submit.setDisabled(true);
			void options.create(choice).then(() => modal.close(), error => {
				busy = false; submit.setDisabled(false);
				new Notice(error instanceof Error ? error.message : String(error));
				if (closed || !(error instanceof SceneCreatedChapterError)) return;
				// The chapter exists now: offer it as the destination, keeping the scene title for the retry.
				if (!destinations.some(item => item.path === error.chapter.path)) destinations.push(error.chapter);
				folder = error.chapter.path; creatingChapter = false;
				render();
			});
		});
		inputs.title?.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submit.buttonEl.click(); } });
		const first = creatingChapter ? inputs.chapter : inputs.title;
		window.setTimeout(() => first?.focus(), 0);
	};
	render();
	modal.open();
}
