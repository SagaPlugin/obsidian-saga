import { StateEffect, type Extension, type Transaction } from '@codemirror/state';
import { invertedEffects } from '@codemirror/commands';

/**
 * Provenance of an explicit snapshot recovery (docs/writing-history.md, recovery exclusion). The recovery transaction carries it; CodeMirror's
 * history re-emits it (inverted) on ordinary undo and redo, so Writing History excludes the recovery and its undo and
 * redo by provenance, never by text. It is part of every writing editor's permanent configuration, so undo keeps its
 * provenance after review closes, the baseline changes or the day turns, for as long as the editor's history holds it.
 */
export interface RecoveryProvenance { token: number; direction: 'apply' | 'revert' }

export const recoveryProvenance = StateEffect.define<RecoveryProvenance>();
/** Not an `input.*` event: typing protections and ordinary writing classification never treat it as typing. */
export const RECOVERY_USER_EVENT = 'saga.recovery';

let sequence = 0;
export function nextRecoveryToken(): number { return ++sequence; }

export function recoveryOf(transaction: Transaction): RecoveryProvenance | null {
	for (const effect of transaction.effects) if (effect.is(recoveryProvenance)) return effect.value;
	return null;
}

export function recoveryProvenanceExtension(): Extension {
	return invertedEffects.of(transaction => transaction.effects.flatMap(effect => effect.is(recoveryProvenance)
		? [recoveryProvenance.of({ token: effect.value.token, direction: effect.value.direction === 'apply' ? 'revert' : 'apply' })] : []));
}
