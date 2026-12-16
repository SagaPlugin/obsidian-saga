import { Modal, Setting, type App } from 'obsidian';

export interface ConfirmActionOptions {
	/** A removal: warning-coloured title and accept button, as in the Remove calendar dialog. */
	destructive?: boolean;
	/** A muted second paragraph, such as what is kept. */
	detail?: string;
}

/** A plain Cancel/accept dialog. Resolves true only when the accept button was chosen; closing in any other way is a cancel. */
export async function confirmAction(app: App, title: string, message: string, accept: string, options: ConfirmActionOptions = {}): Promise<boolean> {
	return (await openConfirmation(app, title, message, accept, options, null)).accepted;
}

/** The same dialog with one labelled checkbox above the buttons, unchecked unless `checked`; `option` is its state when accepted. */
export async function confirmActionWithOption(app: App, title: string, message: string, accept: string,
	option: { label: string; checked?: boolean }, options: ConfirmActionOptions = {}): Promise<{ accepted: boolean; option: boolean }> {
	const result = await openConfirmation(app, title, message, accept, options, option);
	return { accepted: result.accepted, option: result.accepted && result.option };
}

function openConfirmation(app: App, title: string, message: string, accept: string, options: ConfirmActionOptions,
	option: { label: string; checked?: boolean } | null): Promise<{ accepted: boolean; option: boolean }> {
	return new Promise(resolve => {
		class Confirmation extends Modal {
			private accepted = false;
			private checked = option?.checked ?? false;
			onOpen(): void {
				this.titleEl.setText(title);
				if (options.destructive) this.titleEl.addClass('mod-warning');
				this.contentEl.createEl('p', { text: message });
				if (options.detail) this.contentEl.createEl('p', { cls: 'setting-item-description', text: options.detail });
				if (option) {
					const label = this.contentEl.createEl('label', { cls: 'saga-confirm-option' });
					const box = label.createEl('input', { type: 'checkbox' });
					box.checked = this.checked;
					box.addEventListener('change', () => { this.checked = box.checked; });
					label.createSpan({ text: option.label });
				}
				new Setting(this.contentEl)
					.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
					.addButton(button => {
						button.setButtonText(accept).onClick(() => { this.accepted = true; this.close(); });
						if (options.destructive) button.setWarning();
					});
			}
			onClose(): void { this.contentEl.empty(); resolve({ accepted: this.accepted, option: this.checked }); }
		}
		new Confirmation(app).open();
	});
}
