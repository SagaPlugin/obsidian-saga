import { Compartment } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { history, historyField, redoDepth, undoDepth } from '@codemirror/commands';

// Each mounted editor retains its own history state. Reconfigure only the editors of an affected document.
const compartment = new Compartment();
export const manuscriptHistory = compartment.of(history());

export function resetManuscriptHistory(view: EditorView) {
	if (compartment.get(view.state) === undefined) throw new Error('The manuscript editor history is unavailable.');
	view.dispatch({ effects: compartment.reconfigure([]) });
	if (view.state.field(historyField, false) !== undefined) throw new Error('Another extension owns undo in this manuscript editor.');
	view.dispatch({ effects: compartment.reconfigure(history()) });
	if (undoDepth(view.state) || redoDepth(view.state)) throw new Error('The manuscript editor retained a previous undo.');
}
