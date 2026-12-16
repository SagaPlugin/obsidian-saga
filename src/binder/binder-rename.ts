import { ButtonComponent, Modal, TextComponent, TFile, TFolder } from 'obsidian';
import type SagaPlugin from '../main';
import { configuredManuscriptRenameIssue } from '../core/projects';
import { changeManuscriptStructure } from '../manuscript/manuscript-structure';
import { binderCoreTitle, planBinderRename } from './binder-items';

export function openBinderRename(plugin: SagaPlugin, path: string, expectedType?: typeof TFolder | typeof TFile): void {
	const source = plugin.app.vault.getAbstractFileByPath(path);
	if (plugin.snapshots.busy || (!(source instanceof TFile) && !(source instanceof TFolder))) return;
	if (expectedType && !(source instanceof expectedType)) return;
	const isFolder = source instanceof TFolder;
	const modal = new Modal(plugin.app);
	let submitting = false;
	let focusTimer: number | undefined;
	modal.onOpen = () => {
		const { contentEl, titleEl } = modal;
		titleEl.setText(isFolder ? 'Rename Folder' : 'Rename Scene');
		contentEl.createEl('p', { text: 'Enter the new visible Binder title. Ordering and file type are preserved.' });
		const inputRow = contentEl.createDiv('scrivenings-modal-input-row saga-binder-rename-input');
		const input = new TextComponent(inputRow).setValue(binderCoreTitle(source.name, isFolder, source instanceof TFile ? source.extension : undefined));
		const errorEl = contentEl.createDiv({ cls: 'setting-item-description saga-binder-rename-error' });

		const buttonRow = contentEl.createDiv('saga-binder-rename-buttons');
		new ButtonComponent(buttonRow).setButtonText('Cancel').onClick(() => modal.close());
		const renameButton = new ButtonComponent(buttonRow).setButtonText('Rename').setCta();

		const submit = async () => {
			if (submitting) return;
			submitting = true;
			errorEl.setText('');
			renameButton.setDisabled(true);
			input.setDisabled(true);
			const error = await renameBinderItem(plugin, source, path, input.getValue());
			if (!error) {
				modal.close();
				return;
			}
			errorEl.setText(error);
			submitting = false;
			renameButton.setDisabled(false);
			input.setDisabled(false);
			input.inputEl.focus();
		};
		renameButton.onClick(() => { void submit(); });
		input.inputEl.addEventListener('keydown', event => {
			if (event.key !== 'Enter') return;
			event.preventDefault();
			void submit();
		});
		focusTimer = window.setTimeout(() => {
			input.inputEl.focus();
			input.inputEl.select();
		}, 0);
	};
	modal.onClose = () => {
		window.clearTimeout(focusTimer);
		modal.contentEl.empty();
	};
	modal.open();
}

export async function renameBinderItem(plugin: SagaPlugin, source: TFile | TFolder, sourcePath: string, requestedTitle: string): Promise<string | null> {
	const { app } = plugin;
	if (plugin.snapshots.busy) return 'Wait for the current snapshot operation to finish.';
	if (app.vault.getAbstractFileByPath(sourcePath) !== source) return 'That Binder item no longer exists.';
	if (!source.parent || source.path === '/') return 'The vault root cannot be renamed from the Binder.';

	const isFolder = source instanceof TFolder;
	const plan = planBinderRename(
		source.path,
		source.name,
		isFolder,
		source instanceof TFile ? source.extension : undefined,
		requestedTitle,
		source.parent.children.filter(child => child !== source).map(child => child.name),
	);
	if (plan.kind === 'error') return plan.message;
	if (plan.kind === 'noop') return null;

	const configurationIssue = configuredManuscriptRenameIssue(
		plugin.settings.projects,
		plugin.settings.series,
		source.path,
		plan.path,
	);
	if (configurationIssue) return configurationIssue.message;

	try {
		await plugin.documents.flushWithin(source.path);
	} catch (error) {
		console.error(`[Saga] Could not flush ${source.path} before renaming.`, error);
		return 'Saga could not save the open item, so it was not renamed.';
	}

	const current = app.vault.getAbstractFileByPath(sourcePath);
	if (current !== source) {
		return 'That Binder item changed before the rename could finish. Try again.';
	}
	const conflict = app.vault.getAbstractFileByPath(plan.path);
	if (conflict && conflict !== current) return `An item named "${plan.name}" already exists in this folder.`;
	try {
		await changeManuscriptStructure(() => app.fileManager.renameFile(current, plan.path));
		return null;
	} catch (error) {
		console.error(`[Saga] Binder rename failed: ${sourcePath} -> ${plan.path}`, error);
		return error instanceof Error && error.message ? error.message : 'The Binder item could not be renamed.';
	}
}
