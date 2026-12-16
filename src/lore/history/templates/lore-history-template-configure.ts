import { Modal } from 'obsidian';
import { TemplateHistorySession } from './lore-history-template-session';
import { renderHistoryConfigurationInventory } from '../ui/lore-history-configure';
import { historyButton } from '../ui/lore-history-controls';
import { historyError } from '../ui/lore-history-controller';

/** Same inventory and choices as note configuration; no live History session. */
export class ConfigureTemplateHistoryModal extends Modal {
	private choices = new Map<string, boolean>();
	private filter = '';
	private status!: HTMLElement;
	private inventory!: HTMLElement;
	private count!: HTMLElement;
	private recovery!: HTMLElement;
	private busy = false;
	private closed = false;
	constructor(private session: TemplateHistorySession, private finished: () => void) { super(session.plugin.app); }
	private error = (error: unknown) => { if (!this.closed) this.status.setText(historyError(error)); };
	private button(parent: HTMLElement, label: string, action: () => void | Promise<void>) {
		return historyButton(parent, label, async () => { if (this.busy || this.closed) return; this.busy = true; this.inventory.inert = true; try { await action(); } finally { this.busy = false; this.inventory.inert = false; } }, this.error);
	}
	onOpen() {
		this.setTitle('Configure history defaults'); this.modalEl.addClass('saga-history-configure');
		this.contentEl.createEl('p', { text: 'Check the properties and headings that should be historical in new lore notes. Unchecked fields stay persistent. Existing notes keep their own configuration.', cls: 'setting-item-description' });
		this.status = this.contentEl.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
		const filter = this.contentEl.createEl('input', { type: 'search', attr: { placeholder: 'Filter sections and properties', 'aria-label': 'Filter history defaults' } });
		filter.addEventListener('input', () => { this.filter = filter.value.toLocaleLowerCase(); this.draw(); });
		this.count = this.contentEl.createDiv({ attr: { role: 'status' } }); this.inventory = this.contentEl.createDiv('saga-history-inventory'); this.recovery = this.contentEl.createDiv();
		const actions = this.contentEl.createDiv('modal-button-container');
		this.button(actions, 'Save', async () => { await this.session.save(this.choices); this.close(); });
		this.button(actions, 'Cancel', () => this.close());
		void this.load().catch(this.error);
	}
	private async load() {
		let error: unknown;
		try { await this.session.refresh(); } catch (failure) { error = failure; }
		if (this.closed) return; this.draw(); this.recovery.empty();
		for (const entry of this.session.pending.filter(entry => 'participants' in entry.record)) {
			this.recovery.createEl('p', { text: `Template save needs recovery: ${entry.path}. Original and proposed contents are retained.` });
			if ('participants' in entry.record && entry.record.participants.some(p => p.path !== this.session.file.path)) { this.recovery.createEl('p', { text: 'Open the template named in this journal to repair its save. Restore its original path first if it was moved while recovery was pending.' }); continue; }
			for (const choice of ['rollback', 'complete'] as const) this.button(this.recovery, choice === 'rollback' ? 'Roll back template save' : 'Complete template save', async () => { await this.session.recover(entry.path, choice); this.choices.clear(); await this.load(); });
		}
		if (error) {
			this.error(error);
			if (this.session.source.includes('saga-lore-history-template') || this.session.source.includes('saga-history-template-section')) this.button(this.recovery, 'Clear history defaults', () => {
				const confirmation = this.recovery.createDiv(); confirmation.createEl('p', { text: 'Remove all history defaults from this template? Existing lore notes keep their configuration.' });
				this.button(confirmation, 'Confirm clear', async () => { await this.session.save(new Map(), true); this.choices.clear(); await this.load(); });
				this.button(confirmation, 'Keep defaults', () => confirmation.remove());
			});
		}
	}
	private draw() {
		this.inventory.empty();
		const changed = () => { const count = this.session.rows.filter(row => (this.choices.get(row.key) ?? row.historical) !== row.historical).length; this.count.setText(count ? `${count} unsaved ${count === 1 ? 'change' : 'changes'}` : ''); };
		renderHistoryConfigurationInventory(this.inventory, this.session.rows, this.choices, this.filter, changed, () => this.draw(), this.error); changed();
	}
	onClose() { this.closed = true; this.contentEl.empty(); this.finished(); }
}
