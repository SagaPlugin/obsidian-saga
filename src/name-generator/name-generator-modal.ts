import { App, MarkdownView, Modal, Notice } from 'obsidian';
import { mount, unmount } from 'svelte';
import type { EditorView } from '@codemirror/view';
import NameGenerator from '../components/name-generator.svelte';
import { NameGeneratorController, NameGeneratorForm } from './name-generator-controller';

/** The manuscript stack's current scene editor (Saga's own writing target); never registered with Obsidian. */
export type ManuscriptInsertTarget = () => { view: EditorView } | null;

export async function copyGeneratedNames(text: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); new Notice('Names copied.'); }
    catch { new Notice('Unable to copy names to the clipboard.'); }
}

/**
 * Resolve the target on every click: the active native Markdown editor, otherwise the active manuscript
 * stack's current scene editor, each through its ordinary selection/undo/save path.
 */
export function insertGeneratedName(app: App, name: string, manuscript?: ManuscriptInsertTarget): void {
    const view = app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.editor) {
        if (view.getMode() !== 'source') { new Notice('Switch the note to editing mode to insert a name.'); return; }
        view.editor.replaceSelection(name);
        new Notice(`Inserted: ${name}`);
        return;
    }
    const scene = view ? null : manuscript?.()?.view;
    if (scene?.dom.isConnected) {
        if (scene.state.readOnly) { new Notice('This scene is read-only.'); return; }
        const { from, to } = scene.state.selection.main;
        scene.dispatch({ changes: { from, to, insert: name }, selection: { anchor: from + name.length },
            userEvent: 'input.paste', scrollIntoView: true });
        new Notice(`Inserted: ${name}`);
        return;
    }
    new Notice('Open a note first to insert the name!');
}

export class NameGeneratorModal extends Modal {
    private component?: ReturnType<typeof mount>;
    private form?: NameGeneratorForm;
    private detach?: () => void;

    constructor(app: App, private readonly controller: NameGeneratorController, private readonly manuscript?: ManuscriptInsertTarget) { super(app); }

    onOpen(): void {
        if (this.controller.isDisposed) { this.close(); return; }
        this.modalEl.addClass('saga-name-generator-modal');
        this.titleEl.setText('Name generator');
        this.form = new NameGeneratorForm(this.controller);
        this.detach = this.controller.attach(() => this.close());
        try {
            this.component = mount(NameGenerator, { target: this.contentEl,
                props: { form: this.form, insert: (name: string) => insertGeneratedName(this.app, name, this.manuscript),
                    copy: (text: string) => { void copyGeneratedNames(text); } } });
        } catch (error) {
            this.close();
            throw error;
        }
    }

    onClose(): void {
        this.detach?.();
        this.detach = undefined;
        this.form?.dispose();
        this.form = undefined;
        if (this.component) void unmount(this.component);
        this.component = undefined;
        this.contentEl.empty();
    }
}
