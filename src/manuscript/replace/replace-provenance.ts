// Provenance and live tracking for manuscript replacements. Every replacement and batch-inverse transaction
// carries `replacementProvenance`; CodeMirror history re-emits its inverse on ordinary undo and redo, so
// Writing History and Undo batch recognise those transactions by provenance rather than by text equality.
// Batches additionally record their actual source edits in `replacementTracking`, which maps each edit through
// every later transaction of the same editor and marks it lost as soon as its identity can no longer be proven.
import { StateEffect, StateField, type Extension, type Transaction } from '@codemirror/state';
import { invertedEffects } from '@codemirror/commands';

export type ReplacementDirection = 'apply' | 'revert';
export interface ReplacementProvenance { token: number; direction: ReplacementDirection }

/** The user event of replacement and batch-inverse transactions: ordinary input, so Writing History observes it. */
export const REPLACE_USER_EVENT = 'input.replace';
/** The user event of the Lore linker's explicit and automatic edits (`LoreLinkDocuments.apply`). */
const LORE_LINK_EVENT = 'saga.link';

export const replacementProvenance = StateEffect.define<ReplacementProvenance>();

let tokenSequence = 0;
/** A fresh identity for one replacement action (one Replace current, one batch or one batch inverse share it). */
export function nextReplacementToken(): number { return ++tokenSequence; }

export function provenanceOf(transaction: Transaction): ReplacementProvenance | null {
	for (const effect of transaction.effects) if (effect.is(replacementProvenance)) return effect.value;
	return null;
}

/** One actual source edit of a batch: `inserted` replaced `original` at [from, from + inserted.length). */
export interface TrackedEditSpec { id: number; from: number; inserted: string; original: string }

/**
 * `applied`: the range holds `inserted`. `restored`: it holds `original` again (Undo batch or ordinary undo).
 * `wrapped`: the Lore linker linked exactly the inserted wording afterwards; `wrap` holds that link.
 * `lost`: identity can no longer be proven (`reason` says why); such an edit is never reversed.
 */
export type TrackedStatus = 'applied' | 'restored' | 'wrapped' | 'lost';
export interface TrackedEdit extends TrackedEditSpec {
	token: number;
	status: TrackedStatus;
	/** Current start of the tracked text: `inserted`, `original`, or the wrapping link's start. */
	at: number;
	wrap?: string;
	reason?: string;
}

export const trackReplacementEdits = StateEffect.define<{ token: number; edits: readonly TrackedEditSpec[] }>();
export const dropReplacementTracking = StateEffect.define<number>();

const currentText = (edit: TrackedEdit): string =>
	edit.status === 'restored' ? edit.original : edit.status === 'wrapped' ? edit.wrap! : edit.inserted;

const lost = (edit: TrackedEdit, reason: string): TrackedEdit => ({ ...edit, status: 'lost', reason });

/** The Lore linker's wrap of exactly the inserted wording: `[[target|inserted]]` replacing it and nothing else. */
function loreWrap(edit: TrackedEdit, transaction: Transaction): { at: number; markup: string } | null {
	if (edit.status !== 'applied' || !edit.inserted || !transaction.isUserEvent(LORE_LINK_EVENT)) return null;
	let found: { at: number; markup: string } | null = null, other = false;
	transaction.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
		if (toA < edit.at || fromA > edit.at + edit.inserted.length) return;
		const markup = inserted.toString();
		if (fromA === edit.at && toA === edit.at + edit.inserted.length && /^\[\[[^[\]|\n]+\|/u.test(markup)
			&& markup.endsWith(`|${edit.inserted}]]`) && markup.indexOf('|') === markup.length - edit.inserted.length - 3) found = { at: fromB, markup };
		else other = true;
	});
	return other ? null : found;
}

function mapTracked(edit: TrackedEdit, transaction: Transaction, provenance: ReplacementProvenance | null): TrackedEdit {
	if (edit.status === 'lost') return edit;
	const doc = transaction.newDoc, changes = transaction.changes;
	if (provenance?.token === edit.token) {
		// The edit's own transaction undone or redone, or Undo batch: the text must be exactly what that inverse leaves.
		const at = changes.mapPos(edit.at, -1);
		const candidates: [TrackedStatus, string][] = provenance.direction === 'revert'
			? [['restored', edit.original]]
			: [['applied', edit.inserted], ...(edit.wrap ? [['wrapped', edit.wrap] as [TrackedStatus, string]] : [])];
		for (const [status, text] of candidates) {
			if (doc.sliceString(at, at + text.length) === text) return { ...edit, status, at };
		}
		return lost(edit, 'The text no longer matches what undo should restore.');
	}
	const text = currentText(edit), from = edit.at, to = edit.at + text.length;
	const wrap = loreWrap(edit, transaction);
	if (wrap) return { ...edit, status: 'wrapped', at: wrap.at, wrap: wrap.markup };
	let touched = false;
	changes.iterChangedRanges((changeFrom, changeTo) => { if (changeFrom < to && changeTo > from) touched = true; });
	if (touched) return lost(edit, transaction.isUserEvent(LORE_LINK_EVENT) ? 'Lore linking changed this text after the batch.'
		: edit.status === 'wrapped' ? 'The link created after the batch was edited.' : 'The text was edited after the batch.');
	if (from === to) {
		// An empty edit (a deletion's anchor) needs an unambiguous position: insertion exactly there makes it unknowable.
		const before = changes.mapPos(from, -1), after = changes.mapPos(from, 1);
		return before === after ? { ...edit, at: before } : lost(edit, 'Text was inserted exactly where the deleted text was.');
	}
	const mappedFrom = changes.mapPos(from, 1), mappedTo = changes.mapPos(to, -1);
	return mappedTo - mappedFrom === text.length ? { ...edit, at: mappedFrom } : lost(edit, 'The text was edited after the batch.');
}

/** The latest batch's edits in this editor, mapped through every later transaction. */
export const replacementTracking = StateField.define<readonly TrackedEdit[]>({
	create: () => [],
	update(value, transaction) {
		let next = value;
		for (const effect of transaction.effects) if (effect.is(dropReplacementTracking)) next = next.filter(edit => edit.token !== effect.value);
		if (transaction.docChanged && next.length) {
			const provenance = provenanceOf(transaction);
			next = next.map(edit => mapTracked(edit, transaction, provenance));
		}
		for (const effect of transaction.effects) {
			// A newer batch supersedes the previous one in this editor.
			if (effect.is(trackReplacementEdits)) next = effect.value.edits.map(spec => ({ ...spec, token: effect.value.token, status: 'applied', at: spec.from }));
		}
		return next;
	},
});

/** Undo and redo of a replacement re-emit its provenance in the opposite direction. */
const invertProvenance = invertedEffects.of(transaction => transaction.effects.flatMap(effect => effect.is(replacementProvenance)
	? [replacementProvenance.of({ token: effect.value.token, direction: effect.value.direction === 'apply' ? 'revert' : 'apply' })] : []));

/** Added to every Saga writing editor (stacked and native) through the shared writing extension. */
export function replacementExtension(): Extension { return [replacementTracking, invertProvenance]; }

/** Authorized replacement transactions were validated in full before dispatch; typing-protection filters leave them alone. */
export function isAuthorizedReplacement(transaction: Transaction): boolean { return provenanceOf(transaction) !== null; }
