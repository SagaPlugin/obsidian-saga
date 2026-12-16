import { EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { defaultHighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { highlightSyntax } from '../../shared/markdown-highlight';
import { manuscriptEditorTheme } from '../../manuscript/editor/manuscript-whitespace';
import { existingLinkRegions } from '../../lore/linking/lore-link-occurrences';

/**
 * Original's reader for one captured scene: a read-only CodeMirror view with the stack editor's Markdown language,
 * syntax highlighting, theme and wrapping, so the snapshot text looks as the scene does in the stack (owner review,
 * 2026-12-06). It is not an authoring session: no document session, no registry (analysis, Find, links, comments,
 * Harper, Writing History), no history, its document never changes, and links are inert labels, never resolved.
 * `source` shows the exact Markdown; otherwise emphasis, highlight and link syntax are hidden as the stack hides them.
 */
const hidden = Decoration.replace({});
const highlight = Decoration.mark({ class: 'saga-manuscript-highlight' });
const linkLabel = Decoration.mark({ class: 'saga-review-original-link' });

function proseDecorations(view: EditorView): DecorationSet {
	const ranges: Range<Decoration>[] = [];
	const doc = view.state.doc, tree = syntaxTree(view.state);
	for (const { from, to } of view.visibleRanges) {
		tree.iterate({ from, to, enter: node => {
			const marker = node.name === 'StrongEmphasis' || node.name === 'Strikethrough' || node.name === 'Highlight' ? 2 : node.name === 'Emphasis' ? 1 : 0;
			if (!marker || node.to - node.from <= marker * 2) return;
			if (node.name === 'Highlight') ranges.push(highlight.range(node.from, node.to));
			ranges.push(hidden.range(node.from, node.from + marker), hidden.range(node.to - marker, node.to));
		} });
	}
	// Link syntax: only the visible label remains, inert (never resolved against the current vault).
	const scan = existingLinkRegions(doc.toString(), '');
	let step; do { step = scan.next(); } while (!step.done);
	for (const link of step.value) {
		if (!link.display || link.display.to <= link.display.from) { ranges.push(hidden.range(link.from, link.to)); continue; }
		if (link.display.from > link.from) ranges.push(hidden.range(link.from, link.display.from));
		ranges.push(linkLabel.range(link.display.from, link.display.to));
		if (link.to > link.display.to) ranges.push(hidden.range(link.display.to, link.to));
	}
	return Decoration.set(ranges, true);
}

const proseView = ViewPlugin.fromClass(class {
	decorations: DecorationSet;
	constructor(view: EditorView) { this.decorations = proseDecorations(view); }
	update(update: ViewUpdate) { if (update.viewportChanged) this.decorations = proseDecorations(update.view); }
}, { decorations: plugin => plugin.decorations });

export function createSnapshotReader(parent: HTMLElement, text: string, source: boolean): EditorView {
	return new EditorView({
		parent,
		root: parent.ownerDocument,
		state: EditorState.create({
			doc: text,
			extensions: [
				// Read-only but focusable, so text can be selected and copied with the keyboard. No transaction may
				// change the document, not even one a command dispatches programmatically.
				EditorState.readOnly.of(true),
				EditorState.transactionFilter.of(transaction => transaction.docChanged ? [] : transaction),
				EditorView.lineWrapping,
				markdown({ base: markdownLanguage, codeLanguages: languages, extensions: highlightSyntax }),
				syntaxHighlighting(defaultHighlightStyle),
				manuscriptEditorTheme,
				source ? [] : proseView,
			],
		}),
	});
}
