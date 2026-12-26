import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { Notice, TFile, type App, type Editor, type EditorPosition, type MarkdownFileInfo, type Menu } from 'obsidian';
import { splitFrontmatter } from '../../shared/markdown-visible-text';

/**
 * The core Templates plugin inserts into `workspace.activeEditor`, which is only ever a native Markdown editor.
 * Saga opens the native template picker and runs the native insertion (variables, date/time formats) with only
 * that one read redirected to the right-clicked scene editor; workspace state is never changed. These are the
 * plugin's private interfaces, all confined here; anything missing or unexpected fails closed with a notice.
 */
interface TemplatesInstance {
	onInsertTemplate(): unknown;
	insertTemplate(file: TFile): Promise<void>;
}
interface InternalPlugins { getEnabledPluginById?(id: string): unknown; }

function templatesInstance(app: App): TemplatesInstance | null {
	const internal = (app as unknown as { internalPlugins?: InternalPlugins }).internalPlugins;
	const instance = internal?.getEnabledPluginById?.('templates') as Partial<TemplatesInstance> | null | undefined;
	return instance && typeof instance.onInsertTemplate === 'function' && typeof instance.insertTemplate === 'function'
		? instance as TemplatesInstance : null;
}

/**
 * The editor members native insertion uses, with its one edit applied as an ordinary transaction at the captured
 * target. Up to Obsidian 1.15.1 it reads the cursor and replaces the selection. From 1.16 it first reads the whole
 * text to find properties, so that a template never lands above them.
 */
function sceneEditor(view: EditorView, from: number, to: number, onDone: () => void): Editor {
	const position = (offset: number): EditorPosition => {
		const line = view.state.doc.lineAt(offset);
		return { line: line.number - 1, ch: offset - line.from };
	};
	const offset = (at: EditorPosition): number => view.state.doc.line(at.line + 1).from + at.ch;
	const editor = {
		// A scene body has no properties. Prose between two scene-break lines can look like them, so none are offered.
		getValue: () => '',
		posToOffset: offset,
		offsetToPos: position,
		listSelections: () => [{ anchor: position(from), head: position(to) }],
		somethingSelected: () => from !== to,
		getCursor: (which?: string) => position(which === 'to' || which === 'head' ? to : from),
		replaceSelection(text: string) {
			// A scene body has no properties; native insertion drops them for non-Markdown editors too.
			const insert = splitFrontmatter(text).body;
			view.dispatch({
				changes: { from, to, insert },
				selection: EditorSelection.cursor(from + insert.length),
				userEvent: 'input.paste',
				scrollIntoView: true,
			});
			onDone();
		},
	};
	return editor as unknown as Editor;
}

export function addInsertTemplateMenuItem(menu: Menu, app: App, view: EditorView, scenePath: string, clicked: number | null): boolean {
	if (view.state.readOnly || !templatesInstance(app)) return false;
	menu.addItem(item => item.setTitle('Insert template').setIcon('lucide-files').onClick(() => {
		const instance = templatesInstance(app);
		const file = app.vault.getAbstractFileByPath(scenePath);
		if (!instance || !(file instanceof TFile)) { new Notice('Templates are unavailable.'); return; }
		// Replace a selection; otherwise insert where the menu was opened.
		const selection = view.state.selection.main;
		const from = selection.empty ? (clicked ?? selection.head) : selection.from;
		const to = selection.empty ? from : selection.to;
		const doc = view.state.doc;
		const target = {
			insertTemplate: async (template: TFile) => {
				if (!view.dom.isConnected || view.state.doc !== doc || view.state.readOnly) {
					new Notice('The scene changed; the template was not inserted.');
					return;
				}
				const info: MarkdownFileInfo = { app, file, editor: sceneEditor(view, from, to, () => view.focus()) } as MarkdownFileInfo;
				const workspace = Object.create(app.workspace, { activeEditor: { value: info } }) as App['workspace'];
				const sceneApp = Object.create(app, { workspace: { value: workspace } }) as App;
				const context = Object.create(instance, { app: { value: sceneApp } }) as TemplatesInstance;
				try { await instance.insertTemplate.call(context, template); } catch (error) {
					console.error('Saga: could not insert template', error);
					new Notice('Could not insert the template.');
				}
			},
		};
		try { instance.onInsertTemplate.call(Object.create(instance, { insertTemplate: { value: target.insertTemplate } })); } catch (error) {
			console.error('Saga: could not open templates', error);
			new Notice('Could not open templates.');
		}
	}));
	return true;
}
