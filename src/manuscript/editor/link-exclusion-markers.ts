import { EditorSelection, EditorState, MapMode, Prec, StateField, findClusterBreak, type ChangeSpec, type Extension, type Range, type Text, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, keymap, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { EXCLUSION_PREFIX, linkExclusions } from '../../lore/linking/lore-link-exclusions';
import { LINK_IDLE_MS } from '../../lore/linking/lore-link-job';
import { isAuthorizedReplacement } from '../replace/replace-provenance';

/**
 * Native Markdown editors: hide kept-unlinked markers (`<!-- saga-nolink: … -->`) in source and
 * Live Preview, and keep ordinary typing from editing or deleting them. The manuscript stack has
 * the hiding/typing protection built into `manuscript-links.ts`, integrated with its link-markup
 * handling, and shares `markerBehavior` below: caret navigation, Backspace/Delete and idle cleanup.
 * Document-local and changed-line incremental: no vault work; one timer only while cleanup is pending.
 */
interface Marker { from: number; to: number; valid: boolean; }

/** User event of the idle removal of a marker whose wording was edited away. */
export const INERT_MARKER_REMOVAL_EVENT = 'saga.link.marker';

export function markersBetween(doc: Text, from: number, to: number): Marker[] {
	const markers: Marker[] = [];
	for (let cursor = doc.lineAt(from).from; cursor <= to;) {
		const line = doc.lineAt(cursor);
		if (line.text.includes(EXCLUSION_PREFIX)) for (const exclusion of linkExclusions(line.text))
			markers.push({ from: line.from + exclusion.markerFrom, to: line.from + exclusion.to, valid: exclusion.valid });
		cursor = line.to + 1;
	}
	return markers;
}

function decorations(doc: Text, from: number, to: number): Range<Decoration>[] {
	return markersBetween(doc, from, to).map(marker => Decoration.replace({ inclusive: false }).range(marker.from, marker.to));
}

const markerDecorations = StateField.define<DecorationSet>({
	create: state => {
		const source = state.doc.toString();
		if (!source.includes(EXCLUSION_PREFIX)) return Decoration.none;
		return Decoration.set(linkExclusions(source).map(marker => Decoration.replace({ inclusive: false }).range(marker.markerFrom, marker.to)), true);
	},
	update(value, transaction) {
		if (!transaction.docChanged) return value;
		value = value.map(transaction.changes);
		transaction.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
			const from = transaction.newDoc.lineAt(fromB).from, to = transaction.newDoc.lineAt(toB).to;
			value = value.update({ filterFrom: from, filterTo: to, filter: (start, end) => end < from || start > to,
				add: decorations(transaction.newDoc, from, to), sort: true });
		});
		return value;
	},
	provide: field => [EditorView.decorations.from(field), EditorView.atomicRanges.of(view => view.state.field(field))],
});

/** Caret at a marker's start right after editing the wording before it: the next keystroke continues the wording. */
const wordingEdges = StateField.define<readonly number[]>({
	create: () => [],
	update(value, transaction) {
		if (!transaction.docChanged) return transaction.selection ? [] : value;
		if (!transaction.isUserEvent('input') && !transaction.isUserEvent('delete')) return [];
		const touched = new Set<number>();
		transaction.changes.iterChanges((from, to) => {
			for (const marker of markersBetween(transaction.startState.doc, from, to))
				if (to === marker.from || (from === to && from === marker.from && value.includes(from))) touched.add(transaction.changes.mapPos(marker.from, -1));
		});
		if (!touched.size) return [];
		return transaction.newSelection.ranges.filter(range => range.empty && touched.has(range.head)).map(range => range.head);
	},
});

// Authorized replacements were validated against their exact reviewed result before dispatch and pass unchanged.
const protectMarkers = EditorState.transactionFilter.of(transaction => {
	if (!transaction.docChanged || (!transaction.isUserEvent('input') && !transaction.isUserEvent('delete'))
		|| isAuthorizedReplacement(transaction)) return transaction;
	const doc = transaction.startState.doc;
	let touches = false;
	transaction.changes.iterChangedRanges(from => { if (!touches && doc.lineAt(from).text.includes(EXCLUSION_PREFIX)) touches = true; });
	if (!touches) return transaction;
	const edges = transaction.startState.field(wordingEdges);
	const changes: ChangeSpec[] = [];
	const positions: { from: number; to: number; at: number; length: number }[] = [];
	let corrected = false;
	transaction.changes.iterChanges((originalFrom, originalTo, newFrom, newTo, inserted) => {
		let from = originalFrom, to = originalTo;
		let markers = markersBetween(doc, Math.max(0, from - 1), Math.min(doc.length, to + 1));
		const inside = from === to ? undefined : markers.find(marker => from >= marker.from && to <= marker.to);
		if (from === to) {
			// Input after the wording follows its marker, keeping the wording exactly as recorded.
			const marker = markers.find(marker => from >= marker.from && from <= marker.to);
			if (marker && !(from === marker.from && edges.includes(from))) from = to = marker.to;
		} else if (inside) {
			const forward = transaction.isUserEvent('delete.forward');
			if (forward || transaction.isUserEvent('delete.backward')) {
				// Backspace/Delete remove the adjacent visible grapheme, never the hidden marker.
				let position = forward ? inside.to : inside.from;
				for (let next = markers.find(marker => forward ? marker.from === position : marker.to === position); next;
					next = markers.find(marker => forward ? marker.from === position : marker.to === position)) position = forward ? next.to : next.from;
				const line = doc.lineAt(position);
				let next = line.from + findClusterBreak(line.text, position - line.from, forward);
				if (next === position) next = Math.max(0, Math.min(doc.length, position + (forward ? 1 : -1)));
				from = Math.min(position, next); to = Math.max(position, next);
				markers = markersBetween(doc, from, to);
			} else from = to = inside.from === from && edges.includes(inside.from) ? inside.from : inside.to;
		}
		// The browser can report an edit beside hidden text as replacing it; a marker is deleted
		// only by a deletion that genuinely extends past it.
		const kept = markers.filter(marker => marker.to > from && marker.from < to && !(from <= marker.from && to > marker.to));
		let cursor = from;
		const segments: { from: number; to: number }[] = [];
		for (const marker of kept) {
			if (cursor < marker.from) segments.push({ from: cursor, to: Math.min(to, marker.from) });
			cursor = Math.max(cursor, marker.to);
		}
		if (cursor < to) segments.push({ from: cursor, to });
		if (!segments.length) segments.push({ from, to: from });
		changes.push(...segments.map((segment, index) => ({ ...segment, insert: index === 0 ? inserted : '' })));
		positions.push({ from: newFrom, to: newTo, at: segments[0]!.to, length: inserted.length });
		if (segments.length !== 1 || segments[0]!.from !== originalFrom || segments[0]!.to !== originalTo) corrected = true;
	});
	if (!corrected) return transaction;
	const replacement = transaction.startState.changes(changes);
	const mapping = transaction.changes.invertedDesc.composeDesc(replacement);
	const mapPosition = (position: number) => {
		const edit = positions.find(edit => position >= edit.from && position <= edit.to);
		return edit ? replacement.mapPos(edit.at, 1) - edit.length + position - edit.from : mapping.mapPos(position);
	};
	return [transaction, { changes: transaction.changes.invert(doc).compose(replacement), sequential: true,
		selection: EditorSelection.create(transaction.newSelection.ranges.map(range => EditorSelection.range(mapPosition(range.anchor), mapPosition(range.head))), transaction.newSelection.mainIndex) }];
});

/**
 * A hidden marker is never a caret stop of its own: a keyboard move that lands on its far side
 * continues to the near side, so arrows pass it in one press. Pointer selection is left alone.
 */
const skipMarkerStops = EditorState.transactionFilter.of(transaction => {
	if (transaction.docChanged || !transaction.selection || !transaction.isUserEvent('select') || transaction.isUserEvent('select.pointer')) return transaction;
	const before = transaction.startState.selection, after = transaction.newSelection, doc = transaction.startState.doc;
	if (before.ranges.length !== after.ranges.length) return transaction;
	let changed = false;
	const ranges = after.ranges.map((range, index) => {
		const previous = before.ranges[index]!.head, head = range.head;
		if (head === previous || !doc.lineAt(head).text.includes(EXCLUSION_PREFIX)) return range;
		const marker = markersBetween(doc, head, head).find(marker => (head > previous && head === marker.from) || (head < previous && head === marker.to));
		if (!marker) return range;
		changed = true;
		const next = head === marker.from ? marker.to : marker.from;
		return range.empty ? EditorSelection.cursor(next) : EditorSelection.range(range.anchor, next);
	});
	return changed ? [transaction, { selection: EditorSelection.create(ranges, after.mainIndex), sequential: true }] : transaction;
});

/** Backspace/Delete beside a marker delete the adjacent visible grapheme, whatever the browser would do with hidden text. */
export function deleteBesideMarker(forward: boolean) {
	return (view: EditorView): boolean => {
		const state = view.state;
		if (state.readOnly || state.selection.ranges.some(range => !range.empty)) return false;
		const changes: { from: number; to: number }[] = [], cursors: number[] = [];
		for (const range of state.selection.ranges) {
			const head = range.head, line = state.doc.lineAt(head);
			if (!line.text.includes(EXCLUSION_PREFIX)) return false;
			const markers = markersBetween(state.doc, head, head);
			if (!markers.some(marker => forward ? marker.from === head : marker.to === head)) return false;
			let position = head;
			for (let next = markers.find(marker => forward ? marker.from === position : marker.to === position); next;
				next = markers.find(marker => forward ? marker.from === position : marker.to === position)) position = forward ? next.to : next.from;
			let target = line.from + findClusterBreak(line.text, position - line.from, forward);
			if (target === position) target = Math.max(0, Math.min(state.doc.length, position + (forward ? 1 : -1)));
			if (target === position) return false;
			changes.push({ from: Math.min(position, target), to: Math.max(position, target) });
			// Backspace leaves the caret at the end of the wording, so retyping continues it.
			cursors.push(forward ? head : Math.min(position, target));
		}
		const set = state.changes(changes);
		view.dispatch({ changes: set, userEvent: forward ? 'delete.forward' : 'delete.backward', scrollIntoView: true,
			selection: EditorSelection.create(cursors.map(cursor => EditorSelection.cursor(set.mapPos(cursor, forward ? -1 : 1))), state.selection.mainIndex) });
		return true;
	};
}

const touches = (transaction: Transaction, from: number, to: number): boolean => {
	let touched = false;
	transaction.changes.iterChangedRanges((changeFrom, changeTo) => { if (changeFrom <= to && changeTo >= from) touched = true; });
	return touched;
};
const markerAt = (doc: Text, position: number): Marker | undefined =>
	position >= 0 && position <= doc.length ? markersBetween(doc, position, position).find(marker => marker.from === position) : undefined;

/**
 * Markers this editor's own input/deletion left inert (their wording edited or erased). Like an
 * emptied link display they stay until the editor is idle, so retyping the exact wording keeps the
 * exclusion; then the marker is removed. Undo/redo, external sync and explicit edits touching one
 * end its pending state without scheduling anything.
 */
export const pendingInertMarkers = StateField.define<readonly number[]>({
	create: () => [],
	update(value, transaction) {
		if (!transaction.docChanged) return value;
		// An authorized replacement is an explicit edit: it ends pending state it touches and schedules no clean-up.
		const user = (transaction.isUserEvent('input') || transaction.isUserEvent('delete')) && !isAuthorizedReplacement(transaction);
		const next: number[] = [];
		for (const position of value) {
			if (!user) {
				const marker = markerAt(transaction.startState.doc, position);
				if (!marker || touches(transaction, marker.from, marker.to)) continue;
			}
			const mapped = transaction.changes.mapPos(position, 1, MapMode.TrackDel);
			if (mapped !== null && markerAt(transaction.newDoc, mapped)?.valid === false && !next.includes(mapped)) next.push(mapped);
		}
		if (user) transaction.changes.iterChangedRanges((_fromA, _toA, from, to) => {
			for (const marker of markersBetween(transaction.newDoc, from, to)) if (!marker.valid && !next.includes(marker.from)) next.push(marker.from);
		});
		return next.length === value.length && next.every((position, index) => position === value[index]) ? value : next;
	},
});

/** Removes every still-inert pending marker in one undoable transaction. Returns whether it edited. */
export function removePendingInertMarkers(view: EditorView): boolean {
	const state = view.state, pending = state.field(pendingInertMarkers, false);
	if (!pending?.length || state.readOnly) return false;
	const changes = pending.flatMap(position => {
		const marker = markerAt(state.doc, position);
		return marker && !marker.valid ? [{ from: marker.from, to: marker.to }] : [];
	}).sort((left, right) => left.from - right.from);
	if (!changes.length) return false;
	view.dispatch({ changes, userEvent: INERT_MARKER_REMOVAL_EVENT, scrollIntoView: false });
	return true;
}

const inertMarkerRemoval = ViewPlugin.fromClass(class {
	private timer: number | undefined;
	constructor(private readonly view: EditorView) { this.arm(); }
	update(update: ViewUpdate): void {
		if (!update.state.field(pendingInertMarkers).length) { this.clear(); return; }
		if (this.timer === undefined || update.transactions.some(transaction => (transaction.docChanged || transaction.selection)
			&& !transaction.isUserEvent(INERT_MARKER_REMOVAL_EVENT))) this.arm();
	}
	destroy(): void { this.clear(); }
	private clear(): void { if (this.timer !== undefined) window.clearTimeout(this.timer); this.timer = undefined; }
	private arm(): void {
		this.clear();
		if (!this.view.state.field(pendingInertMarkers).length) return;
		this.timer = window.setTimeout(() => {
			this.timer = undefined;
			if (this.view.composing || this.view.state.readOnly) { this.arm(); return; }
			removePendingInertMarkers(this.view);
		}, LINK_IDLE_MS);
	}
});

/** Shared by native editors and the manuscript stack. */
export const markerBehavior: Extension = [
	skipMarkerStops,
	Prec.highest(keymap.of([{ key: 'Backspace', run: deleteBesideMarker(false) }, { key: 'Delete', run: deleteBesideMarker(true) }])),
	pendingInertMarkers,
	inertMarkerRemoval,
];

export function linkExclusionMarkerExtension(): Extension {
	return [markerDecorations, wordingEdges, protectMarkers, markerBehavior];
}
