import { ItemView, type WorkspaceLeaf } from 'obsidian';
import type SagaPlugin from '../main';

/** Restore-only tombstone: saved Geography leaves close and the normal Lore fallback reconciles. */
export const VIEW_TYPE_GEOGRAPHY = 'saga-geography';
export class RetiredGeographyView extends ItemView {
	private closed = false;
	constructor(leaf: WorkspaceLeaf, private plugin: SagaPlugin) { super(leaf); }
	getViewType(): string { return VIEW_TYPE_GEOGRAPHY; }
	getDisplayText(): string { return 'Lore details'; }
	getIcon(): string { return 'book-open'; }
	async onOpen(): Promise<void> {
		this.app.workspace.onLayoutReady(() => { queueMicrotask(() => { if (!this.closed) { this.leaf.detach(); this.plugin.refreshLoreDetailsPanel(); } }); });
	}
	async onClose(): Promise<void> { this.closed = true; }
}
