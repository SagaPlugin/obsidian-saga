import { Modal, Notice } from 'obsidian';
import { HistorySurfaceSession, historyError } from './lore-history-controller';
import { historyConfigurationOverview, historyConfigurationOperation, historyIncludeSubsections, type HistoryConfigurationFocus, type HistoryConfigurationRow } from '../editing/lore-history-configuration';
import { HistorySurfaceDrafts, type HistorySurfaceDraft } from '../editing/lore-history-drafts';
import { historyButton, type HistoryValueDraft } from './lore-history-controls';
import { requireHistory, sameHistoryOwner } from '../lore-history-model';
import type { HistoryMaterialization } from '../editing/lore-history-operations';

interface ConfigurationPayload { choices: [string, boolean][]; labels: [string, string][]; mappings: [string, Record<string, HistoryMaterialization>][]; mappingEdits: [string, { choice: string; value: HistoryValueDraft }][]; }

/** Note-mode persistence and drafts around the common choice surface. */
export class ConfigureHistoryModal extends Modal {
	private rows: HistoryConfigurationRow[] = [];
	private choices = new Map<string, boolean>();
	private mappings = new Map<string, Record<string, HistoryMaterialization>>();
	private mappingEdits = new Map<string, { choice: string; value: HistoryValueDraft }>();
	private draft: HistorySurfaceDraft | null = null;
	private status!: HTMLElement;
	private inventory!: HTMLElement;
	private recovery!: HTMLElement;
	private review!: HTMLElement;
	private count!: HTMLElement;
	private reload!: HTMLButtonElement;
	private filter = '';
	private focusKey: string | null = null;
	private closed = false;
	private busy = false;
	private dirty = false;
	private draftWrite = 0;
	private unlisten: (() => void) | null = null;
	constructor(private session: HistorySurfaceSession, private drafts: HistorySurfaceDrafts, private finished: () => void, private focus?: HistoryConfigurationFocus) { super(session.plugin.app); }
	private error = (error: unknown) => { if (!this.closed) this.status.setText(historyError(error)); };
	private button(parent: HTMLElement, label: string, action: () => void | Promise<void>) {
		return historyButton(parent, label, async () => { if (this.busy || this.closed) return; this.busy = true; this.inventory.inert = true; try { await action(); } finally { this.busy = false; this.inventory.inert = false; } }, this.error);
	}
	onOpen(): void {
		this.setTitle('Configure history'); this.modalEl.addClass('saga-history-configure');
		this.contentEl.createEl('p', { text: 'Check the properties and headings that change with the story. Unchecked fields stay persistent. Changes apply from the current state onward; earlier states are left as they were.', cls: 'setting-item-description' });
		this.status = this.contentEl.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
		this.reload = this.button(this.contentEl, 'Review changed note', () => this.load(true)); this.reload.hidden = true;
		this.unlisten = this.session.subscribe(() => { if (this.busy) return; if (this.dirty) { this.reload.hidden = false; this.status.setText('The note changed while you were configuring it. Review the changed note before saving; your choices are retained.'); } else void this.load(false).catch(this.error); });
		const filter = this.contentEl.createEl('input', { type: 'search', attr: { placeholder: 'Filter sections and properties', 'aria-label': 'Filter history configuration' } });
		filter.addEventListener('input', () => { this.filter = filter.value.toLocaleLowerCase(); this.drawInventory(); });
		this.count = this.contentEl.createDiv({ attr: { role: 'status' } });
		this.inventory = this.contentEl.createDiv('saga-history-inventory');
		this.review = this.contentEl.createDiv(); this.recovery = this.contentEl.createDiv();
		const actions = this.contentEl.createDiv('modal-button-container');
		this.button(actions, 'Save', () => this.apply()); this.button(actions, 'Cancel', async () => { if (this.draft) await this.drafts.remove(this.session.owner, this.draft); this.dirty = false; this.close(); });
		void this.load(false).catch(this.error);
	}
	private async load(refresh: boolean): Promise<void> {
		const previous = this.session.source;
		if (refresh && this.dirty && this.draft) await this.persist();
		await this.session.refresh(false); if (this.closed) return;
		this.reload.hidden = true;
		if (refresh && previous !== this.session.source) {
			this.draft = null; this.choices.clear(); this.mappings.clear(); this.mappingEdits.clear(); this.dirty = false;
			this.status.setText('Current structure loaded. The previous choices are retained below for comparison; select against the current note.');
		} else this.status.setText('');
		this.rows = historyConfigurationOverview('note', this.session.source, this.session.document, this.session.catalog(), this.session.registry).rows;
		if (this.focus) {
			if (this.focus.expectedSource === this.session.source) {
				const focus = this.focus, row = focus.propertyKey ? this.rows.find(row => row.key === `property:${focus.propertyKey!.toLocaleLowerCase()}`)
					: this.rows.filter(row => row.section && row.section.headingFrom <= (focus.from ?? -1)).at(-1);
				if (row) this.focusKey = row.key;
				if (row && !row.locked && focus.historical !== undefined) { this.choices.set(row.key, focus.historical); this.dirty = true; void this.persist().catch(this.error); }
			}
			this.focus = undefined;
		}
		this.drawInventory(); this.review.empty(); await this.drawRecovery();
	}
	private updateCount(): void {
		const changed = this.rows.filter(row => (this.choices.get(row.key) ?? row.historical) !== row.historical).length;
		this.count.setText(changed ? `${changed} unsaved ${changed === 1 ? 'change' : 'changes'}` : '');
	}
	private drawInventory(): void {
		this.inventory.empty();
		const changed = this.rows.filter(row => (this.choices.get(row.key) ?? row.historical) !== row.historical).length;
		this.count.setText(changed ? `${changed} unsaved ${changed === 1 ? 'change' : 'changes'}` : '');
		renderHistoryConfigurationInventory(this.inventory, this.rows, this.choices, this.filter, () => { this.changed(); this.updateCount(); }, () => this.drawInventory(), this.error);
		const detached = this.session.document?.items.filter(item => !this.rows.some(row => row.item?.id === item.id)) ?? [];
		if (detached.length) this.inventory.createEl('p', { text: `${detached.length} retained items are absent from the current note. Open History → Repair to review or explicitly reattach them. No retained data is deleted.` });
		if (this.focusKey) {
			const target = Array.from(this.inventory.querySelectorAll<HTMLElement>('[data-history-config-key]')).find(row => row.dataset.historyConfigKey === this.focusKey);
			if (target) { target.scrollIntoView({ block: 'nearest' }); target.querySelector('input')?.focus(); this.focusKey = null; }
		}
	}
	private changed(): void {
		this.dirty = true; this.review.empty(); delete this.review.dataset.confirmed;
		void this.persist().catch(this.error);
	}
	private persist(): Promise<void> {
		const write = ++this.draftWrite;
		this.draft ??= this.drafts.create(this.session.owner, this.session.path, this.session.source, this.session.document?.revision ?? 0, this.session.document?.historyId ?? null, 'configuration');
		const payload: ConfigurationPayload = { choices: [...this.choices], labels: this.rows.map(row => [row.key, `${row.label} · ${row.context}`]), mappings: [...this.mappings], mappingEdits: [...this.mappingEdits] };
		this.draft.payload = JSON.stringify(payload);
		const request = this.drafts.write(this.session.owner, this.draft);
		return request.then(() => { if (!this.closed && write === this.draftWrite) this.status.setText(this.session.stale ? 'The note changed. Reload before saving. Your choices are retained.' : ''); });
	}
	private async drawRecovery(includeOtherPaths = false): Promise<void> {
		const retained = (await this.drafts.list(this.session.owner, this.session.path, this.session.document?.historyId, includeOtherPaths)).filter(draft => draft.editor === 'configuration' && draft.id !== this.draft?.id);
		if (this.closed) return; this.recovery.empty();
		if (!includeOtherPaths) { const options = this.recovery.createEl('details'); options.createEl('summary', { text: 'Recovery options' }); this.button(options, 'Review other retained configuration drafts', () => this.drawRecovery(true)); }
		for (const archive of this.session.retained) {
			this.recovery.createEl('p', { text: `This note has a retained archive at ${archive.path}. Review its exact note locator before reconnecting. No new archive will replace it.` });
			this.button(this.recovery, 'Reconnect retained history', async () => { await this.session.plugin.loreHistory.reconnect(this.session.owner, archive.historyId, this.session.file, this.session.source, this.session.current); await this.load(true); });
		}
		if (!retained.length) return;
		const group = this.recovery.createEl('details'); group.createEl('summary', { text: `Retained configuration drafts (${retained.length})` });
		for (const draft of retained) {
			const details = group.createEl('details'); details.createEl('summary', { text: `Configuration · revision ${draft.revision} · ${draft.path}` });
			const payload = JSON.parse(draft.payload) as ConfigurationPayload;
			if (Array.isArray(payload.choices) && Array.isArray(payload.labels)) for (const [key, historical] of payload.choices) details.createEl('p', { text: `${payload.labels.find(row => row[0] === key)?.[1] ?? key}: ${historical ? 'Historical' : 'Persistent'}` });
			const original = details.createEl('details'); original.createEl('summary', { text: 'Original note used by this draft' }); original.createEl('pre', { text: draft.source, attr: { tabindex: '0' } });
			if (Array.isArray(payload.mappingEdits)) for (const [key, edit] of payload.mappingEdits) details.createEl('p', { text: `Older-value draft · ${key}: ${edit.value.presence === 'present' ? [edit.value.text, ...edit.value.entries].join('\n') : edit.value.presence}` });
			const matches = sameHistoryOwner(draft.owner, this.session.owner) && draft.path === this.session.path && draft.source === this.session.source && draft.revision === (this.session.document?.revision ?? 0) && draft.historyId === (this.session.document?.historyId ?? null);
			if (matches) this.button(details, 'Restore choices', () => {
					requireHistory(!this.dirty && !this.session.stale && Array.isArray(payload.choices) && Array.isArray(payload.mappings), 'Finish the current draft or refresh first.');
					this.draft = draft; this.choices = new Map(payload.choices); this.mappings = new Map(payload.mappings); this.mappingEdits = new Map(payload.mappingEdits ?? []); this.dirty = true; this.drawInventory(); details.remove(); this.status.setText('Draft restored. Review and apply.');
				});
			else details.createEl('p', { text: 'Inputs changed. Use these retained choices to review the current inventory; this draft cannot write to a different source or revision.' });
			this.button(details, 'Discard retained draft', async () => { await this.drafts.remove(this.session.owner, draft); details.remove(); });
		}
	}
	private async apply(): Promise<void> {
		requireHistory(this.rows.length && !this.session.stale && this.session.current(), 'Review the changed note before saving.');
		requireHistory(!this.session.retained.length, 'Reconnect the retained archive before changing its configuration.');
		const operation = historyConfigurationOperation(this.rows, this.choices, this.session.document, new Map(), true);
		if (operation.kind !== 'configure' || !operation.additions.length && !operation.enablement.length) { if (this.draft) await this.drafts.remove(this.session.owner, this.draft); this.dirty = false; this.close(); return; }
		await this.persist(); const draft = await this.session.prepare(operation); await draft.commit();
		const warning = this.draft ? await this.drafts.removeAfterCommit(this.session.owner, this.draft) : null; this.dirty = false; this.close();
		if (warning) new Notice(warning);
	}
	onClose(): void { this.closed = true; this.unlisten?.(); this.unlisten = null; this.contentEl.empty(); this.finished(); }
}

/** Common note/template choice surface; storage authorities stay separate. */
export function renderHistoryConfigurationInventory(inventory: HTMLElement, rows: HistoryConfigurationRow[], choices: Map<string, boolean>, filter: string, changed: () => void, redraw: () => void, error: (error: unknown) => void): void {
	for (const group of ['Properties', 'Sections'] as const) {
		const visibleRows = rows.filter(row => !row.locked && row.item && row.group === group && (!filter || row.label.toLocaleLowerCase().includes(filter)));
		if (!visibleRows.length) continue;
		const header = inventory.createDiv('saga-history-config-heading');
		header.createEl('h3', { text: group }); header.createSpan({ text: 'Historical' });
		for (const row of visibleRows) {
			const host = inventory.createDiv('saga-history-config-row');
			host.dataset.historyConfigKey = row.key;
			const label = host.createEl('label', { cls: 'saga-history-config-choice' });
			label.createSpan({ text: row.label });
			const checkbox = label.createEl('input', { type: 'checkbox', attr: { 'aria-label': `Historical: ${row.label}` } });
			checkbox.checked = choices.get(row.key) ?? row.historical;
			checkbox.addEventListener('change', () => { choices.set(row.key, checkbox.checked); changed(); });
			if (row.section && historyIncludeSubsections(rows, row).length) historyButton(host, 'Include subsections', () => { const selected = choices.get(row.key) ?? row.historical; for (const child of historyIncludeSubsections(rows, row)) choices.set(child.key, selected); changed(); redraw(); }, error);
		}
	}
}
