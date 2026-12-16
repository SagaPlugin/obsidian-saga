import { EditorView, type DOMEventHandlers } from '@codemirror/view';
import type { DestinationEdge } from '../manuscript-navigation';

export interface ManuscriptSceneBounds {
	path: string;
	top: number;
	bottom: number;
}

export interface ManuscriptDividerBounds {
	top: number;
	bottom: number;
}

export interface ManuscriptWhitespaceDestination {
	path: string;
	edge: DestinationEdge;
}

/** Resolve outer-stack blank space without claiming the visible divider itself. */
export function manuscriptWhitespaceDestination(
	y: number,
	scenes: readonly ManuscriptSceneBounds[],
	dividers: readonly ManuscriptDividerBounds[],
): ManuscriptWhitespaceDestination | null {
	if (!scenes.length || !Number.isFinite(y)) return null;
	for (const divider of dividers) {
		if (y >= divider.top && y <= divider.bottom) return null;
	}
	const sceneIndex = Math.min(
		scenes.length - 1,
		dividers.reduce((count, divider) => count + (y > divider.bottom ? 1 : 0), 0),
	);
	const scene = scenes[sceneIndex];
	if (!scene) return null;
	if (y <= scene.top) return { path: scene.path, edge: 'first' };
	if (y >= scene.bottom) return { path: scene.path, edge: 'last' };
	return { path: scene.path, edge: y < (scene.top + scene.bottom) / 2 ? 'first' : 'last' };
}

/**
 * Give an auto-height manuscript editor ownership of clicks in its own blank
 * content area without changing CodeMirror's ordinary text hit testing.
 */
export function handleManuscriptWhitespaceMouseDown(event: MouseEvent, view: EditorView): boolean {
	if (event.button !== 0 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
	const target = event.target as Element | null;
	if (!target || !view.contentDOM.contains(target) || target.closest('.cm-line')) return false;

	const contentRect = view.contentDOM.getBoundingClientRect();
	if (event.clientX < contentRect.left || event.clientX > contentRect.right) return false;
	const finalLineBottom = view.documentTop + view.lineBlockAt(view.state.doc.length).bottom;
	if (event.clientY <= finalLineBottom) return false;

	event.preventDefault();
	view.focus();
	view.dispatch({
		selection: { anchor: view.state.doc.length },
		userEvent: 'select.pointer',
	});
	return true;
}

export function manuscriptWhitespaceExtension() {
	return EditorView.domEventHandlers({
		mousedown: handleManuscriptWhitespaceMouseDown,
	} satisfies DOMEventHandlers<unknown>);
}

// Stateless presentation shared by every scene. Creating this per editor adds
// identical StyleModules to CodeMirror's document-wide stylesheet, which retains
// those modules after the editors close.
export const manuscriptEditorTheme = EditorView.theme({
    '&': {
        height: 'auto',
        maxWidth: 'var(--saga-manuscript-width, 1050px) !important',
        margin: '0 auto !important',
    },
    '.cm-scroller': { overflow: 'visible' },
    '&.cm-focused': { outline: 'none' },
    '.cm-content': {
        fontFamily: 'var(--font-text) !important',
        fontSize: 'var(--font-text-size, inherit) !important',
        maxWidth: '100% !important',
        width: '100% !important',
    },
    '.cm-line': { maxWidth: '100% !important', width: '100% !important' },
    '& .cm-strong': { fontWeight: 'bold !important' },
    '& .cm-em': { fontStyle: 'italic !important' },
    '& .cm-heading': { fontWeight: 'bold !important', color: 'var(--text-accent) !important' },
    '& .cm-link': { color: 'var(--link-color, var(--text-accent)) !important', textDecoration: 'underline !important' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
        backgroundColor: 'var(--text-selection) !important',
    },
});
