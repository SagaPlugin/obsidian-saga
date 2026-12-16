import { Modal, Notice, type TFile } from 'obsidian';
import type SagaPlugin from '../../../main';
import { eventHistoryChoices, eventHistoryOwner, eventLinkedLore, prepareEventLoreStates, type EventHistoryDraft } from '../editing/lore-history-events';
import { historyButton } from './lore-history-controls';

/**
 * Quiet native checkboxes shared by creation and the explicit Details action. Given `row` (a dialog Setting's
 * description), the live summary goes there and the choices fill the Setting's control, as Add timeline event lays out.
 */
export function renderEventStateChoices(parent: HTMLElement, choices: readonly { path: string; title: string }[], selected: Set<string>, row?: HTMLElement): void {
	parent.empty();
	for (const path of selected) if (!choices.some(note => note.path === path)) selected.delete(path);
	if (!row) parent.createEl('p', { cls: 'setting-item-description', text: 'New lore states' });
	if (!choices.length && !row) parent.createEl('p', { cls: 'setting-item-description', text: 'Select characters or a location to choose new states.' });
	const summary = row ?? parent.createEl('p', { cls: 'setting-item-description', attr: { role: 'status' } });
	if (row) row.setAttribute('role', 'status');
	const review = () => summary.setText(selected.size ? 'New states: ' + choices.filter(note => selected.has(note.path)).map(note => note.title).join(', ') + '. Assigned to this Event and its Scene/Chapter.'
		: row ? choices.length ? 'Check the participants whose state changes at this Event. Optional.' : 'Choose characters or a location first. Optional.' : 'No new states selected.');
	for (const note of choices) {
		const label = parent.createEl('label', { cls: 'saga-event-history-choice', attr: { title: note.path } });
		const input = label.createEl('input', { type: 'checkbox', attr: { 'aria-label': 'New state for ' + note.title } }); input.checked = selected.has(note.path);
		label.createSpan({ text: note.title });
		input.addEventListener('change', () => { if (input.checked) selected.add(note.path); else selected.delete(note.path); review(); });
	}
	review();
}

/** No automatic transition on ordinary Event participant edits. */
export class EventLoreStatesModal extends Modal {
	private closed = false;
	private busy = false;
	private selected = new Set<string>();
	private draft: EventHistoryDraft | null = null;
	constructor(private plugin: SagaPlugin, private file: TFile, private projectId: string, private source: string, private current: () => boolean, private finished: () => void) { super(plugin.app); }
	onOpen(): void {
		this.setTitle('New lore states');
		const links = eventLinkedLore(this.plugin, this.file.path, this.source);
		renderEventStateChoices(this.contentEl.createDiv(), eventHistoryChoices(this.plugin, links.characters, links.location), this.selected);
		this.contentEl.createEl('p', { cls: 'setting-item-description', text: 'Seal the preceding states and begin current states for the checked lore notes.' });
		const status = this.contentEl.createDiv({ attr: { role: 'status' } });
		const error = (error: unknown) => status.setText(error instanceof Error ? error.message : String(error));
		historyButton(this.contentEl, 'Repair event/lore operation', () => { this.plugin.historyUI.repairEvent(eventHistoryOwner(this.plugin)); }, error);
		historyButton(this.contentEl, 'Cancel', () => this.close(), error);
		historyButton(this.contentEl, 'Create states', async () => {
			if (this.busy || this.closed) return; this.busy = true;
			try { this.contentEl.inert = true; this.draft ??= await prepareEventLoreStates(this.plugin, { kind: 'existing', file: this.file, projectId: this.projectId, source: this.source }, [...this.selected], () => !this.closed && this.current()); await this.draft.commit(); new Notice('Lore states created.'); this.close(); }
			finally { this.busy = false; this.contentEl.inert = false; }
		}, error => status.setText(error instanceof Error ? error.message : String(error)));
		void this.plugin.loreHistory.transactions.records(eventHistoryOwner(this.plugin).folder, eventHistoryOwner(this.plugin)).then(records => { const pending = records.filter(entry => 'participants' in entry.record); if (!this.closed && pending.length) status.setText('Unfinished event/lore operation. Use repair before creating states.'); }).catch(error => status.setText(String(error)));
	}
	onClose(): void { this.closed = true; this.contentEl.empty(); this.finished(); }
}
