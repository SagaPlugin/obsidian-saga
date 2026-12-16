// Dispatching planned replacements and the temporary Undo batch record. Each affected editor receives one isolated,
// ordinary undoable `input.replace` transaction carrying replacement provenance; it is built with the editor's own
// transaction filters first and dispatched only when the result is exactly the reviewed text. The latest applied
// batch is kept in memory (never persisted) with its live editors; its actual source edits are tracked in each
// editor's state (`replacementTracking`), so Undo batch reverses only edits whose identity is still proven.
import { isolateHistory } from '@codemirror/commands';
import type { EditorState, Text, Transaction } from '@codemirror/state';
import {
	REPLACE_USER_EVENT, dropReplacementTracking, replacementProvenance, replacementTracking, trackReplacementEdits,
	type TrackedEdit, type TrackedEditSpec,
} from './replace-provenance';
import { applySourceEdits, type ScenePlan } from './replace-plan';

/** The part of a CodeMirror `EditorView` replacement needs. */
export interface ReplaceEditor {
	readonly state: EditorState;
	dispatch(transaction: Transaction): void;
	readonly composing?: boolean;
}

export type ApplyOutcome = { applied: true; edits: number } | { applied: false; reason: string };

export const STALE_REASON = 'The scene changed after it was reviewed.';

/**
 * Apply one scene's plan as one transaction. Refuses (without editing) a changed, locked or composing editor and a
 * result that the editor's filters would alter. With `track`, the edits join the editor's Undo batch tracking.
 */
export function applyScenePlan(editor: ReplaceEditor, plan: ScenePlan, expectedDoc: Text, token: number, track: boolean): ApplyOutcome {
	if (!plan.edits.length) return { applied: false, reason: 'Nothing in this scene changes.' };
	const state = editor.state;
	if (state.doc !== expectedDoc) return { applied: false, reason: STALE_REASON };
	if (state.readOnly) return { applied: false, reason: 'The scene is locked while a snapshot operation runs.' };
	if (editor.composing) return { applied: false, reason: 'Text is being composed in this scene.' };
	let delta = 0;
	const tracked: TrackedEditSpec[] = plan.edits.map((edit, index) => {
		const from = edit.from + delta;
		delta += edit.insert.length - (edit.to - edit.from);
		return { id: index, from, inserted: edit.insert, original: edit.original };
	});
	const transaction = state.update({
		changes: plan.edits.map(({ from, to, insert }) => ({ from, to, insert })),
		effects: [replacementProvenance.of({ token, direction: 'apply' }), ...(track ? [trackReplacementEdits.of({ token, edits: tracked })] : [])],
		userEvent: REPLACE_USER_EVENT,
		annotations: isolateHistory.of('full'),
	});
	if (transaction.newDoc.toString() !== plan.result) return { applied: false, reason: 'An editor rule would alter this replacement, so it was not applied.' };
	editor.dispatch(transaction);
	return { applied: true, edits: plan.edits.length };
}

/** One editor a batch changed. `connected` is false once the editor is gone or no longer this scene's editor. */
export interface BatchScene { path: string; editor: ReplaceEditor; edits: number; connected(): boolean }

/** The latest replacement action: a reviewed batch, or (`single`) one Replace current. Undo reverses either the same way. */
export class ReplacementBatch {
	constructor(readonly token: number, readonly label: string, readonly scenes: readonly BatchScene[], readonly owner: object, readonly single = false) {}
	get edits(): number { return this.scenes.reduce((sum, scene) => sum + scene.edits, 0); }
}

export interface UndoSceneReport { path: string; restored: number; alreadyRestored: number; refused: string[] }

const trackedEdits = (editor: ReplaceEditor, token: number): TrackedEdit[] =>
	(editor.state.field(replacementTracking, false) ?? []).filter(edit => edit.token === token);

/** Whether Undo batch could still reverse anything in this scene. */
export function sceneUndoable(scene: BatchScene, token: number): boolean {
	return scene.connected() && trackedEdits(scene.editor, token).some(edit => edit.status === 'applied' || edit.status === 'wrapped');
}

/**
 * Reverse a batch's tracked edits in one scene through the same guarded transaction path. Edits already restored
 * (by ordinary undo) are skipped; edits whose identity was lost are refused with their reason. The inverse carries the
 * batch's provenance, so Writing History can cancel exactly that batch's verified contribution.
 */
export function undoBatchScene(scene: BatchScene, token: number, guard: string | null): UndoSceneReport {
	const report: UndoSceneReport = { path: scene.path, restored: 0, alreadyRestored: 0, refused: [] };
	const refuseAll = (reason: string, count: number) => { for (let index = 0; index < count; index++) report.refused.push(reason); };
	if (!scene.connected()) { refuseAll('The scene was closed or left the stack after the batch.', scene.edits); return report; }
	const edits = trackedEdits(scene.editor, token);
	if (!edits.length) { refuseAll('This scene no longer tracks the batch (it was reloaded or already undone).', scene.edits); return report; }
	const live: TrackedEdit[] = [];
	for (const edit of edits) {
		if (edit.status === 'restored') report.alreadyRestored++;
		else if (edit.status === 'lost') report.refused.push(edit.reason ?? 'The text changed after the batch.');
		else live.push(edit);
	}
	if (!live.length) return report;
	const state = scene.editor.state;
	const block = guard ?? (state.readOnly ? 'The scene is locked while a snapshot operation runs.' : scene.editor.composing ? 'Text is being composed in this scene.' : null);
	if (block) { refuseAll(block, live.length); return report; }
	const changes = live.map(edit => {
		const current = edit.status === 'wrapped' ? edit.wrap! : edit.inserted;
		return { from: edit.at, to: edit.at + current.length, insert: edit.original, current };
	}).sort((left, right) => left.from - right.from);
	const overlapping = changes.some((change, index) => index > 0 && change.from < changes[index - 1]!.to);
	if (overlapping || changes.some(change => state.doc.sliceString(change.from, change.to) !== change.current)) {
		refuseAll('The tracked text no longer matches the batch.', live.length);
		return report;
	}
	const expected = applySourceEdits(state.doc.toString(), changes);
	const transaction = state.update({
		changes: changes.map(({ from, to, insert }) => ({ from, to, insert })),
		effects: [replacementProvenance.of({ token, direction: 'revert' }), dropReplacementTracking.of(token)],
		userEvent: REPLACE_USER_EVENT,
		annotations: isolateHistory.of('full'),
	});
	if (transaction.newDoc.toString() !== expected) { refuseAll('An editor rule would alter the restored text, so it was not restored.', live.length); return report; }
	scene.editor.dispatch(transaction);
	report.restored = live.length;
	return report;
}

// The most recent replacement action (a batch or a single Replace current), for this plugin session only.
let latest: ReplacementBatch | null = null;
const listeners = new Set<() => void>();

export function currentBatch(): ReplacementBatch | null { return latest; }

/** A new batch supersedes the previous one; its tracking is released in editors that are still open. */
export function setCurrentBatch(batch: ReplacementBatch | null): void {
	const previous = latest;
	latest = batch;
	if (previous && previous !== batch) {
		for (const scene of previous.scenes) {
			if (scene.connected() && trackedEdits(scene.editor, previous.token).length)
				scene.editor.dispatch(scene.editor.state.update({ effects: dropReplacementTracking.of(previous.token) }));
		}
	}
	for (const listener of listeners) listener();
}

export function subscribeBatch(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Whether `owner`'s workflow can offer Undo batch now. */
export function batchUndoable(owner: object): boolean {
	return !!latest && latest.owner === owner && latest.scenes.some(scene => sceneUndoable(scene, latest!.token));
}
