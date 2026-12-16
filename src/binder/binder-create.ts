import { ButtonComponent, Modal, Notice, TextComponent, TFolder } from 'obsidian';
import type SagaPlugin from '../main';
import { createOrderedChapterFolder, createOrderedScene } from '../planning/scenes/planning-scene-files';

export type BinderCreateKind = 'scene' | 'folder';
export type BinderCreateResult = { path: string } | { error: string };

/**
 * Binder **New Scene** / **New Folder** with Rename's single-submit pattern: one creation at a time, a refusal
 * keeps the dialog and the entered name with the reason and returns focus, and success closes the dialog and
 * hands the actual created path to `created` when given. The Binder passes none: a new scene or folder is never
 * selected, focused or opened (owner decision), so creating many items while planning opens nothing. `created` is
 * not called if the writer closed the dialog before the result arrived; a late refusal is then a notice.
 */
export function openBinderCreate(plugin: SagaPlugin, folderPath: string, kind: BinderCreateKind, created?: (path: string) => void): void {
	const path = !folderPath || folderPath === '/' ? '/' : folderPath;
	const folder = path === '/' ? plugin.app.vault.getRoot() : plugin.app.vault.getAbstractFileByPath(path);
	if (plugin.snapshots.busy || !(folder instanceof TFolder)) return;
	const modal = new Modal(plugin.app);
	let submitting = false, closed = false;
	let focusTimer: number | undefined;
	modal.onOpen = () => {
		const { contentEl, titleEl } = modal;
		titleEl.setText(kind === 'scene' ? 'Create New Scene' : 'Create New Folder');
		contentEl.createEl('p', { text: 'Enter a name for your new creation:' });
		const inputRow = contentEl.createDiv('scrivenings-modal-input-row saga-binder-rename-input');
		const input = new TextComponent(inputRow).setPlaceholder('Untitled...');
		const errorEl = contentEl.createDiv({ cls: 'setting-item-description saga-binder-rename-error', attr: { role: 'alert' } });

		const buttonRow = contentEl.createDiv('saga-binder-rename-buttons');
		new ButtonComponent(buttonRow).setButtonText('Cancel').onClick(() => modal.close());
		const createButton = new ButtonComponent(buttonRow).setButtonText('Create').setCta();

		const submit = async () => {
			if (submitting) return;
			submitting = true;
			errorEl.setText('');
			createButton.setDisabled(true);
			input.setDisabled(true);
			const result = await createBinderItem(plugin, folder, path, kind, input.getValue());
			if (closed) {
				if ('error' in result) new Notice(result.error);
				return;
			}
			if ('path' in result) {
				modal.close();
				created?.(result.path);
				return;
			}
			errorEl.setText(result.error);
			submitting = false;
			createButton.setDisabled(false);
			input.setDisabled(false);
			input.inputEl.focus();
		};
		createButton.onClick(() => { void submit(); });
		input.inputEl.addEventListener('keydown', event => {
			if (event.key !== 'Enter' || event.isComposing) return;
			event.preventDefault();
			void submit();
		});
		focusTimer = window.setTimeout(() => input.inputEl.focus(), 0);
	};
	modal.onClose = () => {
		closed = true;
		window.clearTimeout(focusTimer);
		modal.contentEl.empty();
	};
	modal.open();
}

/**
 * Create one ordered scene or folder in `folder`, which must still be the item at `folderPath`. An item created
 * while a narrative lens is active is revealed first, so it stays visible although it does not match.
 */
export async function createBinderItem(plugin: SagaPlugin, folder: TFolder, folderPath: string, kind: BinderCreateKind,
	requestedName: string): Promise<BinderCreateResult> {
	const { app } = plugin;
	if (plugin.snapshots.busy) return { error: 'Wait for the current snapshot operation to finish.' };
	const current = folderPath === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(folderPath);
	if (current !== folder) return { error: 'That folder was moved or removed. Close this dialog and try again from the Binder.' };
	const reveal = (path: string) => plugin.narrativeLens.reveal(path);
	try {
		const item = kind === 'scene'
			? await createOrderedScene(app, folderPath, requestedName, '', reveal)
			: await createOrderedChapterFolder(app, folderPath, requestedName, reveal);
		return { path: item.path };
	} catch (error) {
		console.error(`[Saga] Binder ${kind} creation failed in ${folderPath}.`, error);
		return { error: error instanceof Error && error.message ? error.message : `The ${kind} could not be created.` };
	}
}
