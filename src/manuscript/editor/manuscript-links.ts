import { EditorSelection, EditorState, MapMode, StateField, findClusterBreak, type ChangeSpec, type Range, type Text, type Transaction } from '@codemirror/state';
import { Decoration, Direction, EditorView, ViewPlugin, keymap, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { deleteCharBackwardStrict, deleteCharForward } from '@codemirror/commands';
import { existingLinkRegions } from '../../lore/linking/lore-link-occurrences';
import { EXCLUSION_PREFIX, linkExclusions } from '../../lore/linking/lore-link-exclusions';
import { LINK_IDLE_MS } from '../../lore/linking/lore-link-job';
import { markerBehavior } from './link-exclusion-markers';
import { isAuthorizedReplacement } from '../replace/replace-provenance';
import type { HorizontalNavigationDirection, SceneEdgeNavigationIntent } from '../manuscript-navigation';

interface VisibleLink { from: number; to: number; start: number; end: number; target: string; aliased: boolean; }
/** A hidden kept-unlinked marker; `wordFrom` is the protected wording's start when the marker is valid. */
interface HiddenMarker { from: number; to: number; wordFrom: number | null; }

/** User event of the delayed removal of an emptied link. Like `saga.link`, it bypasses display preservation. */
export const EMPTY_LINK_REMOVAL_EVENT = 'saga.link.empty';

function lineLinks(text: string, offset: number): VisibleLink[] {
	const scan = existingLinkRegions(text, '');
	let step; do { step = scan.next(); } while (!step.done);
	return step.value.flatMap(region => {
		if (region.occurrence?.kind !== 'link' || region.occurrence.format !== 'wiki') return [];
		const inner = text.slice(region.from + 2, region.to - 2), pipe = inner.indexOf('|');
		const target = pipe < 0 ? inner : inner.slice(0, pipe);
		if (!target) return [];
		return [{ from: offset + region.from, to: offset + region.to,
			start: offset + region.from + 2 + (pipe < 0 ? target.lastIndexOf('/') + 1 : pipe + 1),
			end: offset + region.to - 2, target, aliased: pipe >= 0 }];
	});
}

function lineMarkers(text: string, offset: number, links: readonly VisibleLink[]): HiddenMarker[] {
	if (!text.includes(EXCLUSION_PREFIX)) return [];
	return linkExclusions(text).flatMap(exclusion => {
		const from = offset + exclusion.markerFrom, to = offset + exclusion.to;
		return links.some(link => from < link.to && to > link.from) ? []
			: [{ from, to, wordFrom: exclusion.valid ? offset + exclusion.from : null }];
	});
}

function linksBetween(doc: Text, from: number, to: number): VisibleLink[] {
	const links: VisibleLink[] = [];
	for (let cursor = doc.lineAt(from).from; cursor <= to;) {
		const line = doc.lineAt(cursor);
		links.push(...lineLinks(line.text, line.from));
		cursor = line.to + 1;
	}
	return links;
}

function markersBetween(doc: Text, from: number, to: number): HiddenMarker[] {
	const markers: HiddenMarker[] = [];
	for (let cursor = doc.lineAt(from).from; cursor <= to;) {
		const line = doc.lineAt(cursor);
		if (line.text.includes(EXCLUSION_PREFIX)) markers.push(...lineMarkers(line.text, line.from, lineLinks(line.text, line.from)));
		cursor = line.to + 1;
	}
	return markers;
}

function linkAt(doc: Text, position: number): VisibleLink | undefined {
	if (position < 0 || position > doc.length) return undefined;
	const line = doc.lineAt(position);
	return lineLinks(line.text, line.from).find(link => link.from === position);
}

const emptyDisplay = (link: VisibleLink | undefined): link is VisibleLink => !!link && link.aliased && link.start === link.end;

function decorations(doc: Text, from: number, to: number): Range<Decoration>[] {
	const ranges: Range<Decoration>[] = [];
	for (let cursor = doc.lineAt(from).from; cursor <= to;) {
		const line = doc.lineAt(cursor), links = lineLinks(line.text, line.from);
		for (const link of links) ranges.push(
			Decoration.replace({ inclusive: false }).range(link.from, link.start),
			Decoration.replace({ inclusive: false }).range(link.end, link.to));
		for (const marker of lineMarkers(line.text, line.from, links)) ranges.push(Decoration.replace({ inclusive: false }).range(marker.from, marker.to));
		cursor = line.to + 1;
	}
	return ranges;
}

/** Reparse only changed lines; caret movement never changes link markup or rendering. */
export const manuscriptLinkDecorations = StateField.define<DecorationSet>({
	create: state => Decoration.set(decorations(state.doc, 0, state.doc.length), true),
	update(value, transaction) {
		if (!transaction.docChanged) return value;
		value = value.map(transaction.changes);
		const spans: { from: number; to: number }[] = [];
		transaction.changes.iterChangedRanges((_from, _to, from, to) => {
			const span = { from: transaction.newDoc.lineAt(from).from, to: transaction.newDoc.lineAt(to).to };
			const previous = spans[spans.length - 1];
			if (previous && span.from <= previous.to) previous.to = Math.max(previous.to, span.to);
			else spans.push(span);
		});
		for (const span of spans) value = value.update({
			filterFrom: span.from, filterTo: span.to,
			filter: (from, to) => to < span.from || from > span.to,
			add: decorations(transaction.newDoc, span.from, span.to), sort: true,
		});
		return value;
	},
	provide: field => [EditorView.decorations.from(field), EditorView.atomicRanges.of(view => view.state.field(field))],
});

function besideHiddenText(state: EditorState, head: number): boolean {
	let found = false;
	state.field(manuscriptLinkDecorations).between(Math.max(0, head - 1), Math.min(state.doc.length, head + 1), () => {
		found = true;
		return false;
	});
	return found;
}

function onlyHiddenText(hidden: DecorationSet, from: number, to: number): boolean {
	const low = Math.min(from, to), high = Math.max(from, to);
	let covered = low;
	hidden.between(low, high, (start, end) => {
		if (start > covered) return false;
		covered = Math.max(covered, end);
		return undefined;
	});
	return covered >= high;
}

/** A clicked visible edge separated from the document edge only by hidden markup. */
export function manuscriptLinkBoundaryIntent(view: EditorView, direction: HorizontalNavigationDirection): SceneEdgeNavigationIntent | null {
	const { state } = view, selection = state.selection;
	if (view.composing || selection.ranges.length !== 1 || !selection.main.empty) return null;
	const hidden = state.field(manuscriptLinkDecorations, false);
	if (!hidden || !onlyHiddenText(hidden, selection.main.head, direction === 'left' ? 0 : state.doc.length)) return null;
	return direction === 'left' ? { edge: 'last', column: 'end' } : { edge: 'first', column: 0 };
}

/** One visual caret stop for each visible grapheme; hidden markup has no stop. */
export function moveManuscriptLinkCaret(view: EditorView, right: boolean): boolean {
	const { state } = view;
	if (view.composing || state.selection.ranges.some(range => !range.empty)
		|| !state.selection.ranges.some(range => besideHiddenText(state, range.head))) return false;
	const hidden = state.field(manuscriptLinkDecorations);
	// Match CodeMirror's character commands, including the line's base direction.
	const forward = right === (view.textDirectionAt(state.selection.main.head) === Direction.LTR);
	const selection = EditorSelection.create(state.selection.ranges.map(range => {
		let previous = range, moved = view.moveByChar(previous, forward);
		while (moved.head !== previous.head && onlyHiddenText(hidden, previous.head, moved.head)) {
			previous = moved;
			moved = view.moveByChar(previous, forward);
		}
		// Canonicalize the far side too, so a display ending at a scene edge is
		// already at the document edge for the existing cross-scene key binding.
		const ahead = moved.head > previous.head;
		let head = moved.head;
		if (head !== previous.head) for (;;) {
			const before = head;
			hidden.between(head, head, (from, to) => {
				if (ahead ? from <= head && to > head : from < head && to >= head) head = ahead ? to : from;
			});
			if (head === before) break;
		}
		return head === moved.head ? moved : EditorSelection.cursor(head, moved.assoc, moved.bidiLevel ?? undefined);
	}), state.selection.mainIndex);
	if (selection.eq(state.selection, true)) return false;
	view.dispatch(state.update({ selection, userEvent: 'select', scrollIntoView: true }));
	return true;
}

/** Browser deletion may stall without producing a beforeinput transaction at a replaced span. */
export function deleteManuscriptLinkCharacter(view: EditorView, forward: boolean): boolean {
	const { state } = view;
	if (state.readOnly || view.composing || state.selection.ranges.some(range => !range.empty)
		|| !state.selection.ranges.some(range => besideHiddenText(state, range.head))) return false;
	// The existing target-preservation filter redirects hidden-only deletion to
	// visible text and owns aliases, edit affinity, selection mapping and history.
	return forward ? deleteCharForward(view) : deleteCharBackwardStrict(view);
}

const linkKeyboard = keymap.of([
	{ key: 'ArrowLeft', run: view => moveManuscriptLinkCaret(view, false) },
	{ key: 'ArrowRight', run: view => moveManuscriptLinkCaret(view, true) },
	{ key: 'Backspace', run: view => deleteManuscriptLinkCharacter(view, false) },
	{ key: 'Delete', run: view => deleteManuscriptLinkCharacter(view, true) },
]);

// Continue a display-name (or kept-unlinked wording) replacement while typing. Explicit
// caret movement ends this affinity, so fresh input beside a link still belongs to surrounding prose.
const editedDisplayEdges = StateField.define<readonly number[]>({
	create: () => [],
	update(value, transaction) {
		if (!transaction.docChanged) return transaction.selection ? [] : value;
		if (!transaction.isUserEvent('input') && !transaction.isUserEvent('delete')) return [];
		const touched = new Set<number>(), touchedMarkers = new Set<number>();
		transaction.changes.iterChanges((from, to) => {
			for (const link of linksBetween(transaction.startState.doc, from, to)) {
				if ((from < link.end && to > link.start)
					|| (from === to && from >= link.start && from <= link.end && (value.includes(from) || link.start === link.end)))
					touched.add(transaction.changes.mapPos(link.from, -1));
			}
			// Editing the end of kept-unlinked wording keeps later keystrokes before its marker.
			for (const marker of markersBetween(transaction.startState.doc, from, to)) {
				if (to === marker.from || (from === to && from === marker.from && value.includes(from)))
					touchedMarkers.add(transaction.changes.mapPos(marker.from, -1));
			}
		});
		const edges: number[] = [];
		for (const range of transaction.newSelection.ranges) {
			if (!range.empty) continue;
			for (const link of linksBetween(transaction.newDoc, range.head, range.head)) {
				if (touched.has(link.from) && (range.head === link.start || range.head === link.end)) edges.push(range.head);
			}
			if (touchedMarkers.size) for (const marker of markersBetween(transaction.newDoc, range.head, range.head)) {
				if (range.head === marker.from && touchedMarkers.has(marker.from)) edges.push(range.head);
			}
		}
		return edges;
	},
});

/**
 * Keep targets immutable during prose input, using the same transaction and history. Authorized replacements
 * (Find and Replace, Undo batch) were validated against the exact reviewed result before dispatch, including any
 * explicit label introduction or link removal, so they pass unchanged.
 */
const preserveTargets = EditorState.transactionFilter.of(transaction => {
	if (!transaction.docChanged || (!transaction.isUserEvent('input') && !transaction.isUserEvent('delete'))
		|| isAuthorizedReplacement(transaction)) return transaction;
	const doc = transaction.startState.doc;
	const changes: ChangeSpec[] = [];
	const aliases = new Map<number, VisibleLink>();
	const positions: { from: number; to: number; at: number; length: number }[] = [];
	let corrected = false;
	transaction.changes.iterChanges((originalFrom, originalTo, newFrom, newTo, inserted) => {
		let from = originalFrom, to = originalTo;
		const links = linksBetween(doc, Math.max(0, from - 1), Math.min(doc.length, to + 1));
		const markers = markersBetween(doc, Math.max(0, from - 1), Math.min(doc.length, to + 1));
		// An insertion at either visible edge belongs to the surrounding prose.
		if (from === to) {
			const link = links.find(link => from >= link.from && from <= link.to);
			if (link && link.start !== link.end && !transaction.startState.field(editedDisplayEdges).includes(from)) {
				if (from <= link.start) from = to = link.from;
				else if (from >= link.end) from = to = link.to;
			}
			// Input after kept-unlinked wording follows its marker, so the wording stays exactly as recorded.
			const marker = markers.find(marker => from >= marker.from && from <= marker.to);
			if (marker && !(from === marker.from && transaction.startState.field(editedDisplayEdges).includes(from))) from = to = marker.to;
		} else {
			// Delete the next visible grapheme, never an atomic hidden delimiter or marker.
			const hidden = links.some(link => (from >= link.from && to <= link.start) || (from >= link.end && to <= link.to))
				|| markers.some(marker => from >= marker.from && to <= marker.to);
			if (hidden) {
				const forward = transaction.isUserEvent('delete.forward');
				if (forward || transaction.isUserEvent('delete.backward')) {
					let position = forward ? from : to;
					const ranges = transaction.startState.field(manuscriptLinkDecorations);
					for (;;) {
						let next = position;
						ranges.between(position, position, (start, end) => {
							if (forward ? start <= position && end > position : start < position && end >= position) next = forward ? end : start;
						});
						if (next === position) break;
						position = next;
					}
					const line = doc.lineAt(position);
					let next = line.from + findClusterBreak(line.text, position - line.from, forward);
					if (next === position) next = Math.max(0, Math.min(doc.length, position + (forward ? 1 : -1)));
					from = Math.min(position, next); to = Math.max(position, next);
					links.splice(0, links.length, ...linksBetween(doc, from, to));
					markers.splice(0, markers.length, ...markersBetween(doc, from, to));
				} else {
					// Input reported as replacing hidden text is an insertion at its visible edge.
					const link = links.find(link => (from >= link.from && to <= link.start) || (from >= link.end && to <= link.to));
					const marker = markers.find(marker => from >= marker.from && to <= marker.to);
					from = to = link ? link.start
						: marker!.from === from && transaction.startState.field(editedDisplayEdges).includes(marker!.from) ? marker!.from : marker!.to;
				}
			}
		}
		// Hidden link markup and kept-unlinked markers survive prose edits. The browser can report an
		// edit beside hidden text as replacing it (for example after Enter or Backspace rewrites the
		// line), so a marker is deleted only by a deletion that genuinely extends past it.
		const kept: { from: number; to: number }[] = [];
		for (const link of links) if (link.to > from && link.from < to) kept.push({ from: link.from, to: link.start }, { from: link.end, to: link.to });
		for (const marker of markers) if (marker.to > from && marker.from < to && !(from <= marker.from && to > marker.to)) kept.push(marker);
		kept.sort((left, right) => left.from - right.from);
		let cursor = from;
		const segments: { from: number; to: number }[] = [];
		for (const range of kept) {
			if (range.to <= cursor) continue;
			if (range.from >= to) break;
			if (cursor < range.from) segments.push({ from: cursor, to: Math.min(to, range.from) });
			cursor = Math.max(cursor, range.to);
		}
		if (cursor < to) segments.push({ from: cursor, to });
		if (!segments.length) segments.push({ from, to: from });
		const insertion = segments[0]!.from;
		for (const link of links) {
			const editing = segments.some(segment => segment.from < link.end && segment.to > link.start)
				|| (insertion > link.start && insertion < link.end);
			if (editing && !link.aliased) aliases.set(link.from, link);
		}
		changes.push(...segments.map((segment, index) => ({ ...segment, insert: index === 0 ? inserted : '' })));
		positions.push({ from: newFrom, to: newTo, at: segments[0]!.to, length: inserted.length });
		if (from !== originalFrom || to !== originalTo || segments.length !== 1 || segments[0]!.from !== originalFrom || segments[0]!.to !== originalTo) corrected = true;
	});
	if (!corrected && !aliases.size) return transaction;
	for (const link of aliases.values()) changes.push({ from: link.from + 2, to: link.start, insert: link.target + '|' });
	const replacement = transaction.startState.changes(changes);
	const mapping = transaction.changes.invertedDesc.composeDesc(replacement);
	const mapPosition = (position: number) => {
		const edit = positions.find(edit => position >= edit.from && position <= edit.to);
		return edit ? replacement.mapPos(edit.at, 1) - edit.length + position - edit.from : mapping.mapPos(position);
	};
	return [transaction, { changes: transaction.changes.invert(doc).compose(replacement), sequential: true,
		selection: EditorSelection.create(transaction.newSelection.ranges.map(range => EditorSelection.range(mapPosition(range.anchor), mapPosition(range.head))), transaction.newSelection.mainIndex) }];
});

const changeTouches = (transaction: Transaction, from: number, to: number): boolean => {
	let touched = false;
	transaction.changes.iterChangedRanges((changeFrom, changeTo) => { if (changeFrom <= to && changeTo >= from) touched = true; });
	return touched;
};

/**
 * Link starts whose display this editor's own prose input/deletion emptied. An empty display
 * stays linked (so retyping keeps its target) until the idle removal below. Undo/redo, external
 * synchronization and explicit link edits that touch a link end its pending state, so they can
 * never schedule an edit and repeated undo always reaches older history.
 */
export const pendingEmptyLinks = StateField.define<readonly number[]>({
	create: () => [],
	update(value, transaction) {
		if (!transaction.docChanged) return value;
		// An authorized replacement is an explicit edit: it ends pending state it touches and schedules no clean-up.
		const user = (transaction.isUserEvent('input') || transaction.isUserEvent('delete')) && !isAuthorizedReplacement(transaction);
		const next: number[] = [];
		for (const position of value) {
			if (!user) {
				const link = linkAt(transaction.startState.doc, position);
				if (!link || changeTouches(transaction, link.from, link.to)) continue;
			}
			const mapped = transaction.changes.mapPos(position, 1, MapMode.TrackDel);
			if (mapped !== null && emptyDisplay(linkAt(transaction.newDoc, mapped)) && !next.includes(mapped)) next.push(mapped);
		}
		if (user) transaction.changes.iterChangedRanges((_fromA, _toA, from, to) => {
			for (const link of linksBetween(transaction.newDoc, from, to)) {
				if (emptyDisplay(link) && link.from <= to && link.to >= from && !next.includes(link.from)) next.push(link.from);
			}
		});
		return next.length === value.length && next.every((position, index) => position === value[index]) ? value : next;
	},
});

/**
 * Removes every still-empty pending link in one undoable transaction. Returns whether it edited.
 * Exported for the manuscript editor's teardown: a destroyed editor is idle for good, so its pending
 * removals are applied before the editor releases its scene session instead of being left behind.
 */
export function removePendingEmptyLinks(view: EditorView): boolean {
	const state = view.state, pending = state.field(pendingEmptyLinks, false);
	if (!pending?.length || state.readOnly) return false;
	const changes = pending.flatMap(position => {
		const link = linkAt(state.doc, position);
		return emptyDisplay(link) ? [{ from: link.from, to: link.to }] : [];
	}).sort((left, right) => left.from - right.from);
	if (!changes.length) return false;
	view.dispatch({ changes, userEvent: EMPTY_LINK_REMOVAL_EVENT, scrollIntoView: false });
	return true;
}

/** Per-editor idle deadline: no timer exists while nothing is pending. */
const emptyLinkRemoval = ViewPlugin.fromClass(class {
	private timer: number | undefined;
	constructor(private readonly view: EditorView) { this.arm(); }
	update(update: ViewUpdate): void {
		if (!update.state.field(pendingEmptyLinks).length) { this.clear(); return; }
		const activity = update.transactions.some(transaction => (transaction.docChanged || transaction.selection)
			&& !transaction.isUserEvent(EMPTY_LINK_REMOVAL_EVENT));
		if (activity || this.timer === undefined) this.arm();
	}
	destroy(): void { this.clear(); }
	private clear(): void { if (this.timer !== undefined) window.clearTimeout(this.timer); this.timer = undefined; }
	private arm(): void {
		this.clear();
		if (!this.view.state.field(pendingEmptyLinks).length) return;
		this.timer = window.setTimeout(() => {
			this.timer = undefined;
			// Composition or a locked (read-only) scene defers removal to the next idle period.
			if (this.view.composing || this.view.state.readOnly) { this.arm(); return; }
			removePendingEmptyLinks(this.view);
		}, LINK_IDLE_MS);
	}
});

export const manuscriptLinks = [manuscriptLinkDecorations, linkKeyboard, editedDisplayEdges, preserveTargets, pendingEmptyLinks, emptyLinkRemoval, markerBehavior];
