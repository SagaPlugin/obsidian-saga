import { EditorState, StateEffect, StateField, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import type { Menu } from 'obsidian';
import type { ComparisonHunk, PreparedComparisonInput } from '../snapshot-compare';

/** The DOM event a removed-text widget sends (bubbling) when clicked, so review can open its inspector. */
export const REVIEW_INSPECT_EVENT = 'saga-review-inspect';
/**
 * Context-menu contributions of an active review per stack editor; the stack's menu (`engine.ts`) consults it first.
 * A provider adds its items and returns true when it did.
 */
export const reviewMenuProviders = new WeakMap<EditorView, (menu: Menu, position: number | null) => boolean>();

/**
 * The editor side of snapshot review (docs/architecture.md › Stack review), DOM-free apart from widget rendering. Presentation is a
 * state effect and a decoration field (block widgets need direct decorations); nothing here changes a document, and
 * Original's guard rejects local document changes while letting session synchronization through.
 */
export type ReviewMode = 'margin' | 'inline';
const INSPECT_HINT = 'Ctrl-click or right-click to inspect.';
export type ReviewKind = 'addition' | 'deletion' | 'replacement' | 'formatting';
export const REVIEW_LABELS: Record<ReviewKind, string> = { addition: 'Added', deletion: 'Removed', replacement: 'Changed', formatting: 'Formatting changed' };
export const reviewKind = (hunk: ComparisonHunk): ReviewKind => hunk.formatting ? 'formatting'
	: hunk.kind === 'delete' ? 'deletion' : hunk.kind === 'insert' ? 'addition' : 'replacement';
export interface ReviewPresentation { mode: ReviewMode; hunks: ComparisonHunk[]; live: PreparedComparisonInput | null; current: number }
export const setReview = StateEffect.define<ReviewPresentation | null>();
const editorText = (text: string) => text.replace(/\r\n?/gu, '\n');

export class RemovedWidget extends WidgetType {
	constructor(readonly text: string, readonly block: boolean, readonly current: boolean, readonly index = -1) { super(); }
	eq(other: RemovedWidget): boolean { return other.text === this.text && other.block === this.block && other.current === this.current && other.index === this.index; }
	toDOM(view: EditorView): HTMLElement {
		const doc = view.dom.ownerDocument;
		const element = doc.createElement(this.block ? 'div' : 'span');
		element.className = `saga-review-removed${this.current ? ' is-current' : ''}`;
		element.setAttribute('contenteditable', 'false');
		element.setAttribute('draggable', 'false');
		element.setAttribute('role', 'note');
		element.setAttribute('aria-label', `Removed text: ${this.text.slice(0, 200)}`);
		element.setAttribute('data-saga-review-index', String(this.index));
		element.setAttribute('title', 'Removed since the snapshot. Click to inspect.');
		// Removed text is not editable, so a plain click inspects it; the editor ignores the widget's events.
		element.addEventListener('mousedown', event => {
			if ((event as MouseEvent).button !== 0 || (event.target as HTMLElement | null)?.closest?.('.saga-review-expand')) return;
			event.preventDefault();
			element.dispatchEvent(new CustomEvent(REVIEW_INSPECT_EVENT, { bubbles: true, detail: { index: this.index } }));
		});
		const limit = 600, long = this.text.length > limit;
		const body = doc.createElement('span');
		body.textContent = long ? this.text.slice(0, limit) + '…' : this.text;
		element.appendChild(body);
		if (long) {
			// Expansion is presentation only: no document or selection change.
			const toggle = doc.createElement('button');
			toggle.className = 'saga-review-expand';
			toggle.textContent = 'Show all';
			toggle.addEventListener('mousedown', event => event.preventDefault());
			toggle.addEventListener('click', () => {
				const expanded = toggle.textContent === 'Show less';
				body.textContent = expanded ? this.text.slice(0, limit) + '…' : this.text;
				toggle.textContent = expanded ? 'Show all' : 'Show less';
				view.requestMeasure();
			});
			element.appendChild(toggle);
		}
		return element;
	}
	ignoreEvent(): boolean { return true; }
}

/** Live display positions of a hunk: exact source ranges where proven, else the nearest mapped place. */
export function livePlaces(hunk: ComparisonHunk, live: PreparedComparisonInput, length: number): { ranges: { from: number; to: number }[]; anchor: number; exact: boolean } {
	if (hunk.newSource.kind === 'range') return { ranges: [{ from: hunk.newSource.from, to: hunk.newSource.to }], anchor: hunk.newSource.from, exact: true };
	if (hunk.newSource.kind === 'anchor') return { ranges: [], anchor: hunk.newSource.at, exact: true };
	const ranges = hunk.newSource.ranges;
	const near = ranges[0]?.from ?? live.sourceRanges(Math.max(0, hunk.new.from - 1), hunk.new.from)[0]?.to ?? (hunk.new.from === 0 ? 0 : length);
	return { ranges, anchor: Math.min(Math.max(0, near), length), exact: false };
}

export function buildDecorations(state: EditorState, presentation: ReviewPresentation | null): DecorationSet {
	if (!presentation?.live) return Decoration.none;
	const doc = state.doc, decorations: Range<Decoration>[] = [];
	presentation.hunks.forEach((hunk, index) => {
		const current = index === presentation.current;
		const places = livePlaces(hunk, presentation.live!, doc.length);
		const kind = reviewKind(hunk);
		const label = `${REVIEW_LABELS[kind]} since the snapshot${places.exact && !hunk.ambiguous ? '' : ' (approximate place)'}`;
		if (presentation.mode === 'margin') {
			const lines = new Set<number>();
			for (const range of places.ranges.length ? places.ranges : [{ from: places.anchor, to: places.anchor }]) {
				const first = doc.lineAt(Math.min(range.from, doc.length)).number, last = doc.lineAt(Math.min(Math.max(range.from, range.to - (range.to > range.from ? 1 : 0)), doc.length)).number;
				for (let line = first; line <= last; line++) lines.add(line);
			}
			for (const number of lines) {
				const line = doc.line(number);
				decorations.push(Decoration.line({ class: `saga-review-line${current ? ' is-current' : ''}`,
					attributes: { 'data-saga-review': kind, 'data-saga-review-index': String(index), title: label, 'aria-description': label } }).range(line.from));
			}
			return;
		}
		if (hunk.formatting) {
			// Formatting keeps its own marker; with nothing left to mark (removed heading markup), its line carries it.
			const marked = places.ranges.filter(range => range.to > range.from);
			for (const range of marked) decorations.push(Decoration.mark({ class: `saga-review-formatting${current ? ' is-current' : ''}`,
				attributes: { title: `${label}: ${hunk.oldText || '(none)'} → ${hunk.newText || '(none)'}. ${INSPECT_HINT}`, 'data-saga-review-index': String(index) } }).range(range.from, range.to));
			if (!marked.length) decorations.push(Decoration.line({ class: `saga-review-formatting-line${current ? ' is-current' : ''}`, attributes: { title: `${label}. ${INSPECT_HINT}`, 'data-saga-review-index': String(index) } }).range(doc.lineAt(places.anchor).from));
			return;
		}
		for (const range of places.ranges) if (range.to > range.from)
			decorations.push(Decoration.mark({ class: `saga-review-added${current ? ' is-current' : ''}`, attributes: { title: `${label}. ${INSPECT_HINT}`, 'data-saga-review-index': String(index) } }).range(range.from, range.to));
		if (hunk.oldText) {
			const at = places.anchor, line = doc.lineAt(at);
			const multiline = /[\r\n]/u.test(hunk.oldText);
			if (multiline && (at === line.from || at === line.to)) {
				decorations.push(Decoration.widget({ widget: new RemovedWidget(hunk.oldText.replace(/^\n+|\n+$/gu, ''), true, current, index), block: true, side: at === line.from ? -1 : 1 }).range(at));
			} else decorations.push(Decoration.widget({ widget: new RemovedWidget(hunk.oldText, false, current, index), side: -1 }).range(at));
		}
	});
	return Decoration.set(decorations, true);
}

/** Direct decorations: block widgets must come from a field, not a view plugin. */
export const reviewField = StateField.define<{ presentation: ReviewPresentation | null; decorations: DecorationSet }>({
	create: () => ({ presentation: null, decorations: Decoration.none }),
	update(value, tr) {
		let presentation = value.presentation;
		for (const effect of tr.effects) if (effect.is(setReview)) presentation = effect.value;
		if (presentation !== value.presentation) return { presentation, decorations: buildDecorations(tr.state, presentation) };
		// A live edit maps the marks until the debounced recompute replaces them; stale hunks never authorize anything.
		return tr.docChanged ? { presentation, decorations: value.decorations.map(tr.changes) } : value;
	},
	provide: field => EditorView.decorations.from(field, value => value.decorations),
});


/**
 * Original's last line of defence: while `active()`, a local document change on a covered editor is rejected and
 * reported; a change that makes the document equal the scene session's text (synchronization) passes.
 */
export function documentChangeGuard(active: () => boolean, sessionText: () => string | null, blocked: (tr: unknown) => void): Extension {
	return EditorState.transactionFilter.of(tr => {
		if (!tr.docChanged || !active()) return tr;
		const text = sessionText();
		if (text !== null && tr.newDoc.toString() === editorText(text)) return tr;
		blocked(tr);
		return [];
	});
}

/** The class names a presentation draws, for tests and the purity report. */
export function presentationClasses(state: EditorState): string[] {
	const field = state.field(reviewField, false);
	const names: string[] = [];
	field?.decorations.between(0, state.doc.length, (_from, _to, value) => {
		const spec = value.spec as { class?: string; widget?: WidgetType; block?: boolean };
		if (spec.class) names.push(spec.class);
		if (spec.widget) names.push(spec.block ? 'block-widget' : 'inline-widget');
	});
	return names;
}

