import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { editorInfoField } from 'obsidian';

export const ELLIPSIS = '…';

/**
 * The replacement for one typed character, or null when typing should proceed unchanged. Only the third
 * typed dot of a run directly before an empty caret qualifies; existing text is never rewritten.
 */
export function typedEllipsisReplacement(before: string, from: number, to: number, text: string):
	{ from: number; to: number; insert: string } | null {
	if (text !== '.' || from !== to || from < 2 || !before.endsWith('..')) return null;
	return { from: from - 2, to, insert: ELLIPSIS };
}

/**
 * Typed "..." becomes "…" in manuscript writing surfaces. CodeMirror calls input handlers only for typed
 * DOM input, so paste, drop, programmatic edits, sync and existing text are never touched.
 */
export function typedEllipsisExtension(isEligible: (path: string) => boolean, manuscript: boolean,
	scenePath?: string): Extension {
	return EditorView.inputHandler.of((view, from, to, text) => {
		if (view.composing || view.state.readOnly || view.state.selection.ranges.length !== 1) return false;
		const path = manuscript ? scenePath : view.state.field(editorInfoField, false)?.file?.path;
		if (!path || !isEligible(path)) return false;
		const replacement = typedEllipsisReplacement(view.state.sliceDoc(Math.max(0, from - 2), from), from, to, text);
		if (!replacement) return false;
		view.dispatch({
			changes: replacement,
			selection: { anchor: replacement.from + ELLIPSIS.length },
			scrollIntoView: true,
			userEvent: 'input.type',
		});
		return true;
	});
}
