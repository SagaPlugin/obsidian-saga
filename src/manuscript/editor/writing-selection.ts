import type { EditorView } from '@codemirror/view';
import type { Editor } from 'obsidian';

export interface WritingSelectionSnapshot { document: string; from: number; to: number; text: string; }
export interface WritingSelectionTarget {
	readonly kind: 'native' | 'manuscript';
	read(): WritingSelectionSnapshot | null;
	replace(from: number, to: number, text: string): void;
}

export function nativeWritingSelectionTarget(editor: Editor, available: () => boolean): WritingSelectionTarget {
	return {
		kind: 'native',
		read: () => {
			if (!available()) return null;
			const from = editor.posToOffset(editor.getCursor('from'));
			const to = editor.posToOffset(editor.getCursor('to'));
			return { document: editor.getValue(), from, to, text: editor.getRange(editor.offsetToPos(from), editor.offsetToPos(to)) };
		},
		replace: (from, to, text) => editor.transaction({
			changes: [{ from: editor.offsetToPos(from), to: editor.offsetToPos(to), text }],
		}),
	};
}

export function manuscriptWritingSelectionTarget(view: EditorView, available: () => boolean): WritingSelectionTarget {
	return {
		kind: 'manuscript',
		read: () => {
			if (!available()) return null;
			const selection = view.state.selection.main;
			return { document: view.state.doc.toString(), from: selection.from, to: selection.to,
				text: view.state.doc.sliceString(selection.from, selection.to) };
		},
		replace: (from, to, text) => view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } }),
	};
}
