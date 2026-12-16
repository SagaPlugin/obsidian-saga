import { Modal } from 'obsidian';
import type SagaPlugin from '../../../main';
import type { HistoryOwnerScope } from '../storage/lore-history-owner';
import { historyButton } from './lore-history-controls';
import { historyError } from './lore-history-controller';
import { requireHistory } from '../lore-history-model';
import { authorizeEventHistoryRecovery } from '../editing/lore-history-events';

/** Creation can fail before the first Lore note exists. Repair therefore cannot
 * depend on opening a note or a main History surface. */
export class HistoryCreationRepairModal extends Modal {
	private closed = false;
	private busy = false;
	private status!: HTMLElement;
	private body!: HTMLElement;
	constructor(private plugin: SagaPlugin, private owner: HistoryOwnerScope, private current: () => boolean, private finished: () => void, private eventMode = false) { super(plugin.app); }
	onOpen() { this.setTitle(this.eventMode ? 'Repair Event/Lore operation' : 'Repair lore creation'); this.status = this.contentEl.createDiv({ attr: { role: 'status' } }); this.body = this.contentEl.createDiv(); void this.load().catch(this.error); }
	private error = (error: unknown) => { if (!this.closed) this.status.setText(historyError(error)); };
	private async load() {
		const records = await this.plugin.loreHistory.transactions.records(this.owner.folder, this.owner); if (this.closed) return;
		this.body.empty();
		const pending = records.filter(entry => 'participants' in entry.record);
		if (!pending.length) this.body.createEl('p', { text: this.eventMode ? 'No unfinished Event/Lore operation remains.' : 'No unfinished lore creation remains. A completed note can be opened normally; source links are never applied by recovery.' });
		for (const entry of pending) {
			const journal = entry.record; if (!('participants' in journal)) continue;
			if (journal.action !== 'event-states' && (journal.action !== 'initialize' || !journal.participants.some(p => p.kind === 'file' && p.role === 'lore' && p.temporaryPath))) { this.body.createEl('p', { text: `${entry.path}: use History → Repair for this operation.` }); continue; }
			const block = this.body.createEl('details'); block.open = true; block.createEl('summary', { text: `${journal.status} · ${entry.path}` });
			for (const p of journal.participants) if (p.kind === 'file') { block.createEl('p', { text: `${p.path} · ${p.outcome}` }); const bytes = block.createEl('details'); bytes.createEl('summary', { text: 'Retained creation contents' }); bytes.createEl('pre', { text: p.after }); }
			if (journal.action === 'event-states') { const bytes = block.createEl('details'); bytes.createEl('summary', { text: 'Exact retained before/after material' }); bytes.createEl('pre', { text: entry.content }); }
			for (const choice of ['complete', 'rollback'] as const) historyButton(block, journal.action === 'event-states' ? choice === 'complete' ? 'Complete operation' : 'Roll back operation' : choice === 'complete' ? 'Complete creation' : 'Roll back creation', async () => {
				if (this.busy || this.closed) return; this.busy = true; this.body.inert = true;
				try { requireHistory(this.current(), 'Creation repair owner changed.'); await this.plugin.loreHistory.recover(this.owner, entry.path, choice, this.current, record => authorizeEventHistoryRecovery(this.plugin, this.owner, record), entry.content); await this.load(); }
				catch (error) { if (journal.action === 'event-states') await this.load(); throw error; }
				finally { this.busy = false; this.body.inert = false; }
			}, this.error);
		}
	}
	onClose() { this.closed = true; this.contentEl.empty(); this.finished(); }
}
