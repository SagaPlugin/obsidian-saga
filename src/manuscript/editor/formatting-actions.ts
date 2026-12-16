import type { ChangeSpec, EditorState } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';

/**
 * The edits behind the Formatting rail and Saga's Bold/Italic keys. Each action is computed as a
 * pure edit of the document text and the selection, then applied as one CodeMirror transaction,
 * so it is undone and redone like typing.
 */

export type FormattingAction =
	| 'undo'
	| 'redo'
	| 'clear'
	| 'heading-1'
	| 'heading-2'
	| 'heading-3'
	| 'heading-4'
	| 'heading-5'
	| 'heading-6'
	| 'bold'
	| 'italic'
	| 'strikethrough'
	| 'underline'
	| 'highlight'
	| 'checklist'
	| 'numbered-list'
	| 'bulleted-list'
	| 'outdent'
	| 'indent';

export interface FormattingSelection {
	anchor: number;
	head: number;
}

export interface FormattingEdit {
	changes: ChangeSpec[];
	selection?: FormattingSelection;
}

interface TextLine {
	from: number;
	to: number;
	text: string;
}

type InlineAction = 'bold' | 'italic' | 'strikethrough' | 'underline' | 'highlight';

/** The inline Markdown each inline action writes around the selection. */
const INLINE_MARKUP: Readonly<Record<InlineAction, { open: string; close: string }>> = {
	bold: { open: '**', close: '**' },
	italic: { open: '*', close: '*' },
	strikethrough: { open: '~~', close: '~~' },
	underline: { open: '<u>', close: '</u>' },
	highlight: { open: '==', close: '==' },
};

const isInlineAction = (action: FormattingAction): action is InlineAction => Object.prototype.hasOwnProperty.call(INLINE_MARKUP, action);

/**
 * Inline spans Clear formatting unwraps, in order. Longer asterisk forms come first, so `***x***`
 * is read as one span rather than as bold around stray asterisks. `<u>` is matched in any case.
 */
const CLEARABLE_SPANS: readonly { open: string; close: string; anyCase?: true }[] = [
	{ open: '***', close: '***' },
	{ open: '**', close: '**' },
	{ open: '*', close: '*' },
	{ open: '~~', close: '~~' },
	{ open: '<u>', close: '</u>', anyCase: true },
	{ open: '==', close: '==' },
	{ open: '`', close: '`' },
];

/** Line-start markers Clear formatting removes from each line: heading, bullet, number, quote. */
const CLEARABLE_LINE_MARKERS: readonly RegExp[] = [/^#{1,6}\s*/gm, /^[-*+]\s/gm, /^\d+\.\s/gm, /^>\s?/gm];

const escapePattern = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One single-line span per entry, shortest content first. */
const CLEARABLE_SPAN_PATTERNS: readonly RegExp[] = CLEARABLE_SPANS.map(span =>
	new RegExp(`${escapePattern(span.open)}(.+?)${escapePattern(span.close)}`, span.anyCase ? 'gi' : 'g'));

/** Markup that may sit just outside a cleared selection, where Live Preview hides it. */
const SURROUNDING_SPANS = CLEARABLE_SPANS.filter(span => span.open !== '***');

const HEADING_MARKER = /^#{1,6}\s*/;
const NUMBER_MARKER = /^\d+\.\s/;
const INDENT_SPACES = /^ {1,4}/;

const clamp = (value: number, length: number): number => Math.max(0, Math.min(value, length));

/** Every line the range touches, as CodeMirror's `lineAt(from)` through `lineAt(to)` would give them. */
function touchedLines(text: string, from: number, to: number): TextLine[] {
	const lines: TextLine[] = [];
	let start = from > 0 ? text.lastIndexOf('\n', from - 1) + 1 : 0;
	for (;;) {
		const newline = text.indexOf('\n', start);
		const end = newline < 0 ? text.length : newline;
		lines.push({ from: start, to: end, text: text.slice(start, end) });
		if (newline < 0 || end >= to) return lines;
		start = newline + 1;
	}
}

/** Applies `edit` to each touched line; a line it returns null for is left alone. */
function editLines(text: string, from: number, to: number, edit: (line: TextLine, index: number) => ChangeSpec | null): ChangeSpec[] {
	return touchedLines(text, from, to).flatMap((line, index) => edit(line, index) ?? []);
}

/** Length of the run of `char` ending at `end` (exclusive). */
function runEndingAt(text: string, end: number, char: string): number {
	let start = end;
	while (start > 0 && text[start - 1] === char) start--;
	return end - start;
}

/** Length of the run of `char` starting at `start`. */
function runStartingAt(text: string, start: number, char: string): number {
	let end = start;
	while (end < text.length && text[end] === char) end++;
	return end - start;
}

/**
 * Whether asterisk runs of these lengths close an emphasis of this kind: bold needs two on each
 * side; italic an odd number, so `***x***` carries italic as well as bold.
 */
function asteriskRunsMatch(action: 'bold' | 'italic', before: number, after: number): boolean {
	return action === 'bold' ? before >= 2 && after >= 2 : before % 2 === 1 && after % 2 === 1;
}

/** Whether the selected text itself begins and ends with the action's markup. */
function selectionCarriesMarkup(selected: string, action: InlineAction): boolean {
	const { open, close } = INLINE_MARKUP[action];
	if (selected.length < open.length + close.length) return false;
	if (action === 'bold' || action === 'italic') {
		return asteriskRunsMatch(action, runStartingAt(selected, 0, '*'), runEndingAt(selected, selected.length, '*'));
	}
	return selected.startsWith(open) && selected.endsWith(close);
}

/** Whether the action's markup sits immediately outside the selection, as Live Preview hides it. */
function selectionInsideMarkup(text: string, from: number, to: number, action: InlineAction): boolean {
	if (action === 'bold' || action === 'italic') {
		return asteriskRunsMatch(action, runEndingAt(text, from, '*'), runStartingAt(text, to, '*'));
	}
	const { open, close } = INLINE_MARKUP[action];
	return from >= open.length && text.startsWith(open, from - open.length) && text.startsWith(close, to);
}

/** Toggles inline markup: removes it from or around the selection, or wraps the selection in it. */
function inlineEdit(text: string, from: number, to: number, action: InlineAction): FormattingEdit {
	const { open, close } = INLINE_MARKUP[action];
	const selected = text.slice(from, to);
	if (selectionCarriesMarkup(selected, action)) {
		const inner = selected.slice(open.length, selected.length - close.length);
		return { changes: [{ from, to, insert: inner }], selection: { anchor: from, head: from + inner.length } };
	}
	if (selectionInsideMarkup(text, from, to, action)) {
		const start = from - open.length;
		return {
			changes: [{ from: start, to: to + close.length, insert: selected }],
			selection: { anchor: start, head: start + selected.length },
		};
	}
	const start = from + open.length;
	return {
		changes: [{ from, to, insert: open + selected + close }],
		selection: { anchor: start, head: start + selected.length },
	};
}

/** Sets each touched line to the heading level, or back to body text when it already has that level. */
function headingEdit(text: string, from: number, to: number, level: number): FormattingEdit {
	const marker = `${'#'.repeat(level)} `;
	return {
		changes: editLines(text, from, to, line => {
			const body = line.text.replace(HEADING_MARKER, '');
			return { from: line.from, to: line.to, insert: line.text.startsWith(marker) ? body : marker + body };
		}),
	};
}

/** Adds a line marker to each touched line, or removes it from the lines that already start with it. */
function lineMarkerEdit(text: string, from: number, to: number, marker: string): FormattingEdit {
	return {
		changes: editLines(text, from, to, line => line.text.startsWith(marker)
			? { from: line.from, to: line.from + marker.length, insert: '' }
			: { from: line.from, to: line.from, insert: marker }),
	};
}

/** Numbers the touched lines from 1, or removes the numbers when every line already has one. */
function numberedListEdit(text: string, from: number, to: number): FormattingEdit {
	const lines = touchedLines(text, from, to);
	const removing = lines.every(line => NUMBER_MARKER.test(line.text));
	return {
		changes: lines.map((line, index): ChangeSpec => {
			const body = line.text.replace(NUMBER_MARKER, '');
			if (removing) return { from: line.from, to: line.to, insert: body };
			const marker = `${index + 1}. `;
			return NUMBER_MARKER.test(line.text) ? { from: line.from, to: line.to, insert: marker + body } : { from: line.from, to: line.from, insert: marker };
		}),
	};
}

/** Widens a range over markup immediately around it, which Live Preview hides from a visual selection. */
function widenOverSurroundingMarkup(text: string, from: number, to: number): { from: number; to: number } {
	let start = from, end = to;
	const surrounds = (span: { open: string; close: string }): boolean => start >= span.open.length
		&& text.startsWith(span.open, start - span.open.length) && text.startsWith(span.close, end);
	for (let span = SURROUNDING_SPANS.find(surrounds); span; span = SURROUNDING_SPANS.find(surrounds)) {
		start -= span.open.length;
		end += span.close.length;
	}
	return { from: start, to: end };
}

/** Plain text of the selection: inline spans unwrapped, then line markers removed. Needs a selection. */
function clearEdit(text: string, from: number, to: number): FormattingEdit | null {
	if (from === to) return null;
	let plain = text.slice(from, to);
	for (const pattern of CLEARABLE_SPAN_PATTERNS) plain = plain.replace(pattern, '$1');
	for (const pattern of CLEARABLE_LINE_MARKERS) plain = plain.replace(pattern, '');
	const range = widenOverSurroundingMarkup(text, from, to);
	return {
		changes: [{ from: range.from, to: range.to, insert: plain }],
		selection: { anchor: range.from, head: range.from + plain.length },
	};
}

/** Indents each touched line by one tab. */
function indentEdit(text: string, from: number, to: number): FormattingEdit {
	return { changes: editLines(text, from, to, line => ({ from: line.from, to: line.from, insert: '\t' })) };
}

/** Removes one tab, or else up to four spaces, from the start of each touched line; null when none has any. */
function outdentEdit(text: string, from: number, to: number): FormattingEdit | null {
	const changes = editLines(text, from, to, line => {
		const width = line.text.startsWith('\t') ? 1 : INDENT_SPACES.exec(line.text)?.[0].length ?? 0;
		return width ? { from: line.from, to: line.from + width, insert: '' } : null;
	});
	return changes.length ? { changes } : null;
}

export function createFormattingEdit(
	text: string,
	selectionFrom: number,
	selectionTo: number,
	action: FormattingAction,
): FormattingEdit | null {
	const from = clamp(Math.min(selectionFrom, selectionTo), text.length);
	const to = clamp(Math.max(selectionFrom, selectionTo), text.length);
	if (isInlineAction(action)) return inlineEdit(text, from, to, action);
	switch (action) {
		case 'heading-1': case 'heading-2': case 'heading-3': case 'heading-4': case 'heading-5': case 'heading-6':
			return headingEdit(text, from, to, Number(action.slice('heading-'.length)));
		case 'checklist': return lineMarkerEdit(text, from, to, '- [ ] ');
		case 'bulleted-list': return lineMarkerEdit(text, from, to, '- ');
		case 'numbered-list': return numberedListEdit(text, from, to);
		case 'clear': return clearEdit(text, from, to);
		case 'indent': return indentEdit(text, from, to);
		case 'outdent': return outdentEdit(text, from, to);
		default: return null;
	}
}

export function applyFormattingAction(view: EditorView, action: FormattingAction): boolean {
	if (view.state.readOnly) {
		view.focus();
		return false;
	}
	let applied = false;
	if (action === 'undo') applied = undo(view);
	else if (action === 'redo') applied = redo(view);
	else {
		const { from, to } = view.state.selection.main;
		const edit = createFormattingEdit(view.state.doc.toString(), from, to, action);
		if (edit) {
			view.dispatch({ changes: edit.changes, selection: edit.selection });
			applied = true;
		}
	}
	view.focus();
	return applied;
}

/** The part of an Obsidian `Scope` the formatting shortcuts need. */
export interface FormattingShortcutScope {
	register(modifiers: ('Mod' | 'Ctrl' | 'Meta' | 'Shift' | 'Alt')[], key: string | null, func: (event: KeyboardEvent) => false | undefined): unknown;
}

/**
 * Obsidian's default Bold/Italic keys for stacked manuscript editors. Obsidian consumes every
 * key bound to a command at the window before the focused element sees it, whether or not the
 * command could run, and `editor:toggle-bold`/`-italics` only act on a native Markdown editor.
 * A CodeMirror keymap in the stack therefore never receives these keys; they have to be claimed
 * on a keymap scope that is consulted before the app's hotkeys. `focusedEditor` returns the
 * stacked editor holding focus; without one the key is left alone.
 */
export function registerFormattingShortcuts(scope: FormattingShortcutScope, focusedEditor: () => EditorView | null): void {
	const shortcuts: readonly (readonly [key: string, action: FormattingAction])[] = [['B', 'bold'], ['I', 'italic']];
	for (const [key, action] of shortcuts) {
		scope.register(['Mod'], key, () => {
			const view = focusedEditor();
			if (!view) return undefined;
			applyFormattingAction(view, action);
			return false;
		});
	}
}

const FORMATTED_NODES = new Set(['Emphasis', 'StrongEmphasis', 'Strikethrough']);
/** Inline wrappers the Markdown grammar does not parse; matched on the caret's line. */
const FORMATTED_SPANS: readonly RegExp[] = [/==(?=\S).+?==/gu, /<u>.+?<\/u>/giu];

/**
 * The position just past the formatted section containing a plain caret: the end of the
 * outermost enclosing emphasis, strong emphasis, strikethrough, highlight or underline,
 * closing marker included. Null when the caret is not strictly inside one (already past the
 * closing marker counts as outside) or text is selected.
 */
export function formattedSectionEnd(state: EditorState): number | null {
	const selection = state.selection;
	if (selection.ranges.length !== 1 || !selection.main.empty) return null;
	const position = selection.main.head;
	let end = -1;
	const tree = ensureSyntaxTree(state, Math.min(state.doc.length, position + 1), 50) ?? syntaxTree(state);
	for (const side of [-1, 1] as const) {
		for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(position, side); node; node = node.parent) {
			if (FORMATTED_NODES.has(node.name) && node.from < position && position < node.to) end = Math.max(end, node.to);
		}
	}
	const line = state.doc.lineAt(position);
	for (const pattern of FORMATTED_SPANS) {
		for (const match of line.text.matchAll(pattern)) {
			const from = line.from + match.index, to = from + match[0].length;
			if (from < position && position < to) end = Math.max(end, to);
		}
	}
	return end < 0 ? null : end;
}

/** Tab inside a formatted section moves the caret just past it; anywhere else Tab is left alone. */
export function exitFormattedSection(view: EditorView): boolean {
	const end = formattedSectionEnd(view.state);
	if (end === null) return false;
	view.dispatch({ selection: { anchor: end }, scrollIntoView: true, userEvent: 'select' });
	return true;
}
