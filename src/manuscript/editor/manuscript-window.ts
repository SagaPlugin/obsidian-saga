import { EditorView } from '@codemirror/view';

/**
 * Re-root every stacked scene editor under `container` in `doc`, the window its DOM
 * now lives in. CodeMirror mounts its theme styles in, and observes selection,
 * focus and resizing through, the document it was built for; Obsidian does not
 * mirror CodeMirror styles into pop-outs. An editor moved with its tab to another
 * window therefore needs `setRoot`, as Obsidian's own editors receive. Editors
 * already rooted in `doc` are unchanged. Returns the number of editors visited.
 */
export function rerootStackEditors(container: ParentNode, doc: Document): number {
	let visited = 0;
	container.querySelectorAll<HTMLElement>('.scrivenings-cm6-container > .cm-editor').forEach(editor => {
		const view = EditorView.findFromDOM(editor);
		if (!view) return;
		visited++;
		view.setRoot(doc);
	});
	return visited;
}
