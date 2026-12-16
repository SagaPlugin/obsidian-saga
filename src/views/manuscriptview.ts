import { ItemView, Scope, WorkspaceLeaf } from 'obsidian';
import { EditorView } from '@codemirror/view';
import { mount, unmount } from 'svelte';
import { manuscriptManager } from '../core/store';
import type SagaPlugin from '../main';
import ManuscriptStack from '../components/manuscriptstack.svelte';
import { hasOtherManuscriptLeaf } from '../core/projects';
import { ManuscriptFindBar, type FindPrefill } from '../manuscript/manuscript-find-bar';
import type { ManuscriptFindSession } from '../manuscript/manuscript-find';
import type { SceneRange, StackRevealResult } from '../manuscript/manuscript-navigation';
import type { Text } from '@codemirror/state';
import { registerFormattingShortcuts } from '../manuscript/editor/formatting-actions';
import { isDomInstance } from '../shared/dom-instance';
import { rerootStackEditors } from '../manuscript/editor/manuscript-window';
import { forgetSnapshotReviewBaselines, StackReview } from '../snapshots/review/stack-review';


export const VIEW_TYPE_MANUSCRIPT_STACK = 'manuscript-stack-view';

export class ManuscriptView extends ItemView {
    private component: Record<string, unknown> | null = null;
    private findBar: ManuscriptFindBar | null = null;
    private review: StackReview | null = null;
    private reviewAction: HTMLElement | null = null;
    private harperAction: HTMLElement | null = null;
    private viewWrapper: HTMLElement | null = null;

    constructor(leaf: WorkspaceLeaf, private plugin: SagaPlugin) {
        super(leaf);
        // Consulted before the app's hotkeys while this leaf is active; unclaimed keys continue to them.
        this.scope = new Scope(this.app.scope);
        registerFormattingShortcuts(this.scope, () => this.focusedSceneEditor());
    }

    /** The stacked scene editor holding keyboard focus, if any. */
    private focusedSceneEditor(): EditorView | null {
        const focused = this.contentEl.ownerDocument.activeElement;
        const content = isDomInstance(focused, HTMLElement) && this.contentEl.contains(focused) ? focused.closest<HTMLElement>('.scrivenings-cm6-container .cm-editor') : null;
        return content ? EditorView.findFromDOM(content) : null;
    }

    getViewType(): string {
        return VIEW_TYPE_MANUSCRIPT_STACK;
    }

    getDisplayText(): string {
        return 'Manuscript stack';
    }

    getIcon(): string {
        return 'layers';
    }

    /**
     * Called by Obsidian's native Find command (`editor:open-search`, Mod+F by default) and, with `replace`, by
     * Saga's "Find and replace in manuscript" command (native Replace reaches only Markdown editors).
     */
    showSearch(replace = false): void {
        const session = (this.component?.getFindSession as (() => ManuscriptFindSession) | undefined)?.();
        if (session) this.findBar?.show(session, replace);
    }

    /** The stack's Find session: its mounted scene editors are the targets every stack replacement uses. */
    findSession(): ManuscriptFindSession | null {
        return (this.component?.getFindSession as (() => ManuscriptFindSession) | undefined)?.() ?? null;
    }

    /** Open Find and Replace prefilled by another workflow (Consistency); it searches, never edits. */
    showPrefilledSearch(prefill: FindPrefill): boolean {
        const session = this.findSession();
        if (!session || !this.findBar) return false;
        this.findBar.showPrefilled(session, prefill);
        return true;
    }

    /** The stack's snapshot review, if it is on. */
    get snapshotReview(): StackReview | null { return this.review; }

    /** Turns snapshot review on or off for this stack (header action and command). A true toggle: pressed while on. */
    toggleSnapshotReview(): void {
        if (this.review) { this.review.dispose(); return; }
        if (!this.viewWrapper) return;
        this.review = new StackReview(this.plugin, this.leaf, this.viewWrapper, () => {
            this.review = null;
            this.syncReviewAction();
        });
        this.syncReviewAction();
    }

    /** Review in manuscript from the Snapshots workspace: turn review on if needed and compare with `pkg`. */
    openSnapshotReview(pkg: Parameters<StackReview['useBaseline']>[0], focus?: string): void {
        if (!this.review) this.toggleSnapshotReview();
        this.review?.useBaseline(pkg, focus);
    }

    private syncReviewAction(): void {
        this.reviewAction?.toggleClass('is-active', !!this.review);
        this.reviewAction?.setAttribute('aria-pressed', String(!!this.review));
        // Harper checking: shown only during review and when Harper is enabled; a true toggle, off by default.
        const harper = this.plugin.harperCompatibility;
        this.harperAction?.toggle(!!this.review && !!harper?.available);
        const on = !!this.review?.harperOn;
        this.harperAction?.toggleClass('is-active', on);
        this.harperAction?.setAttribute('aria-pressed', String(on));
    }

    private toggleReviewHarper(): void {
        if (!this.review) return;
        this.review.setHarper(!this.review.harperOn);
        this.syncReviewAction();
    }

    /** Reveal a range of a scene in this stack; `unstacked` when the scene is not part of it, `unavailable` before it mounts. */
    revealRange(path: string, resolve: (doc: Text) => SceneRange | null): StackRevealResult {
        const reveal = this.component?.revealRange as ((path: string, resolve: (doc: Text) => SceneRange | null) => StackRevealResult) | undefined;
        return reveal ? reveal(path, resolve) : 'unstacked';
    }

    async onOpen(): Promise<void> {
        this.contentEl.empty();

        // 1. Inject the core framework typography hooks
        this.contentEl.addClass('Scene');
        this.contentEl.addClass('markdown-source-view');
        this.contentEl.addClass('cm-contentProvider');
        
        // 2. CRITICAL FIX: Add markdown-rendered to capture active font slider styles
        this.contentEl.addClass('markdown-rendered');
        this.contentEl.addClass('markdown-preview-view');
        this.contentEl.addClass('saga-manuscript-view-content');

        // Create the isolated sub-container layout (full-size flex column, styled in styles.css)
        const viewWrapper = this.contentEl.createDiv({ cls: 'scrivenings-view-mount-wrapper' });
        this.viewWrapper = viewWrapper;
        this.reviewAction = this.addAction('history', 'Snapshot review', () => this.toggleSnapshotReview());
        // Added after, so Obsidian places it immediately left of the Snapshot review toggle.
        this.harperAction = this.addAction('spell-check', 'Harper checking', () => this.toggleReviewHarper());
        this.harperAction.addClass('saga-review-harper-action');
        this.syncReviewAction();

        // The open Find bar pushes its own scope above the view's, so it carries the same shortcuts.
        this.findBar = new ManuscriptFindBar(this.app, viewWrapper, this.plugin, scope => registerFormattingShortcuts(scope, () => this.focusedSceneEditor()));
        this.registerEvent(this.app.workspace.on('active-leaf-change', leaf => {
            this.findBar?.setKeyboardActive(leaf === this.leaf);
        }));
        // Moving the tab to another window moves the stack's existing editors with it; re-root them there.
        this.register(this.contentEl.onWindowMigrated(win => { rerootStackEditors(this.contentEl, win.document); }));
        // A project switch closes Find and snapshot review; a baseline never carries into another book (SR-16).
        const closeFind = () => { this.findBar?.close(); this.review?.dispose(); forgetSnapshotReviewBaselines(); };
        window.addEventListener('saga-active-project-changing', closeFind);
        this.register(() => window.removeEventListener('saga-active-project-changing', closeFind));

        const contextMap = new Map<string, unknown>();
        contextMap.set('obsidian-app', this.app);
        contextMap.set('saga-plugin', this.plugin);

        try {
            this.component = mount(ManuscriptStack, {
                target: viewWrapper,
                context: contextMap
            });
            this.plugin.analysis.schedule();
        } catch (err) {
            console.error('[Manuscript Plugin] Crash during core Manuscript view mounting:', err);
        }
    }

    async onClose(): Promise<void> {

        // 1. Clean up framework theme typography strings from shell layers
        this.contentEl.removeClass('Scene');
        this.contentEl.removeClass('markdown-source-view');
        this.contentEl.removeClass('cm-contentProvider');
        this.contentEl.removeClass('markdown-rendered');
        this.contentEl.removeClass('markdown-preview-view');
        this.contentEl.removeClass('saga-manuscript-view-content');

        this.plugin.analysis.release(this.leaf);

        this.findBar?.destroy();
        this.findBar = null;
        this.review?.dispose();
        this.review = null;

		if (this.component) {
            await unmount(this.component);
            this.component = null;
		}

		if (!hasOtherManuscriptLeaf(this.app.workspace.getLeavesOfType(VIEW_TYPE_MANUSCRIPT_STACK), this.leaf)) {
			manuscriptManager.clearSelection();
		}
    }
}
