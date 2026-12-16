import { ItemView, WorkspaceLeaf } from 'obsidian';
import { mount, unmount } from 'svelte';
import BinderPanel from '../components/binderpanel.svelte';
import type SagaPlugin from '../main';

export const VIEW_TYPE_MANUSCRIPT_BINDER = 'manuscript-binder-view';

export class BinderView extends ItemView {
    private component: Record<string, unknown> | null = null;

    constructor(leaf: WorkspaceLeaf, private plugin: SagaPlugin) {
        super(leaf);
    }

    getViewType(): string {
        return VIEW_TYPE_MANUSCRIPT_BINDER;
    }

    getDisplayText(): string {
        return 'Manuscript binder';
    }

    getIcon(): string {
        return 'folder-tree';
    }

    async onOpen(): Promise<void> {
        this.contentEl.empty();
        // Flex column layout comes from the class (binderpanel.svelte), not inline styles.
        this.contentEl.addClass('saga-binder-view-content');

        const contextMap = new Map<string, unknown>();
        contextMap.set('obsidian-app', this.app);
        contextMap.set('saga-plugin', this.plugin);

        try {
            this.component = mount(BinderPanel, {
                target: this.contentEl,
                context: contextMap
            });
        } catch (err) {
            console.error('[Manuscript Plugin] Crash during core Binder panel mounting:', err);
        }
    }

    async onClose(): Promise<void> {
        if (this.component) {
            await unmount(this.component);
            this.component = null;
        }
    }
}
