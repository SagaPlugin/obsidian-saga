import { Modal, Notice, Setting, type App, type ButtonComponent } from 'obsidian';

/** Collects a planning card's optional Title only; PlanningService owns the write. Empty clears it. */
export function openCardTitleModal(app: App, current: string, save: (title: string) => Promise<unknown>): void {
	const modal = new Modal(app);
	const content = modal.contentEl;
	let value = current;
	let busy = false;
	let submitButton: ButtonComponent | null = null;
	const submit = async (): Promise<void> => {
		if (busy || !submitButton) return;
		const button = submitButton;
		busy = true; button.setDisabled(true);
		try { await save(value); modal.close(); }
		catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
		finally { busy = false; button.setDisabled(false); }
	};
	modal.titleEl.setText('Edit title');
	let titleInput: HTMLInputElement | null = null;
	new Setting(content).setName('Title').setDesc('Optional. Shown instead of the card\'s first words; the card text is not changed.').addText(text => {
		text.setValue(value).onChange(next => { value = next; });
		titleInput = text.inputEl;
		text.inputEl.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void submit(); } });
	});
	new Setting(content)
		.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton(button => { submitButton = button; button.setCta().setButtonText('Save').onClick(() => { void submit(); }); });
	modal.onClose = () => content.empty();
	modal.open();
	(titleInput as HTMLInputElement | null)?.focus();
}
