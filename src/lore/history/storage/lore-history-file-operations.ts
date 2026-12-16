import { knowledgeMoveParticipant, preflightKnowledgeMove } from '../../../planning/knowledge/knowledge-move';
import { preflightRelationshipMove, relationshipMoveParticipant } from '../../relationships/relationship-owner';
import { TFile, TFolder, type Vault } from 'obsidian';
import { historyDigest, newHistoryId, parseHistory, requireHistory, sameHistoryOwner, serializeHistory } from '../lore-history-model';
import { HistoryVaultIO, LoreHistoryTransactions, historyTree, parseHistoryTransaction, serializeHistoryTransaction, type HistoryConfigurationIO, type HistoryJournal, type HistoryParticipant } from './lore-history-transaction';
import type { PlanningConfigurationTransition } from '../../../core/projects';
import type { MapsRewrite } from '../../../maps/storage/maps-file-operations';
import { parseStoredMap } from '../../../maps/atlas/maps-atlas-model';

export interface HistoryConfigurationCommit extends HistoryConfigurationIO { before: string; after: string; current(): boolean;
	knowledgeJournal?: (folder: string, journal: HistoryJournal, io: HistoryVaultIO, current: () => boolean) => Promise<void>;
	/** The Lore relationship collection's recovery locator, used when its folder moves and Knowledge's does not. */
	relationshipJournal?: (folder: string, journal: HistoryJournal, io: HistoryVaultIO, current: () => boolean) => Promise<void>;
}
/** History's retained data participates in the existing configuration executor, not Maps' repair format. */
export async function applyHistoryConfiguration(vault: Vault, plan: PlanningConfigurationTransition, maps: readonly MapsRewrite[], configuration: HistoryConfigurationCommit, commit: () => Promise<void>): Promise<void> {
	const transitions = plan.historyTransitions ?? [], knowledge = plan.knowledgeTransitions ?? [], relationships = plan.relationshipTransitions ?? [];
	requireHistory(transitions.length || knowledge.length || relationships.length, 'No ownership transition.');
	requireHistory(!knowledge.length || knowledge.length === 1 && configuration.knowledgeJournal, 'Knowledge ownership changes require their recovery locator.');
	requireHistory(!relationships.length || relationships.length === 1 && (knowledge.length ? configuration.knowledgeJournal : configuration.relationshipJournal), 'Relationships ownership changes require their recovery locator.');
	for (const move of knowledge) await preflightKnowledgeMove(vault, move);
	for (const move of relationships) await preflightRelationshipMove(vault, move);
	// Existing root controls and fresh-Series conversion each change one Lore
	// owner. Never expose a second owner without its own durable repair locator.
	requireHistory(transitions.length <= 1, 'Change one Lore-history owner per configuration operation; no partial multi-owner move is permitted.');
	const store = knowledge[0] ?? relationships[0]!;
	const operationId = newHistoryId('operation'), first = transitions[0] ?? { from: store.before.folder, fromOwner: store.before.owner, toOwner: store.after.owner }, participants: HistoryParticipant[] = [];
	const protocol = new LoreHistoryTransactions(vault, new HistoryVaultIO(vault));
	for (const transition of transitions) {
		await protocol.assertAvailable(transition.from, transition.fromOwner);
		const root = vault.getAbstractFileByPath(transition.from); requireHistory(root instanceof TFolder, 'Missing History owner folder.');
		for (const file of [...root.children]) {
			if (file instanceof TFolder && (file.name === 'transactions' || file.name === 'drafts')) continue;
			requireHistory(file instanceof TFile && file.extension === 'json', 'Unknown History owner data; explicit repair required.');
			const document = parseHistory(await vault.read(file), transition.fromOwner); requireHistory(file.name === `${document.historyId}.json`, 'History file/ID mismatch.');
			for (const capture of document.recoveryCaptures) requireHistory(await historyDigest(capture.exactFullMarkdown) === capture.sourceDigest, 'Invalid retained History capture.');
		}
	}
	// The operation journal moves with the owner folder. Keep the directory in the
	// exact tree, but exclude this one changing journal from its own participant.
	if (!vault.getAbstractFileByPath(`${first.from}/transactions`)) await vault.createFolder(`${first.from}/transactions`);
	for (const transition of transitions) {
		const entries = await historyTree(vault, transition.from), afterEntries = structuredClone(entries);
		if (!sameHistoryOwner(transition.fromOwner, transition.toOwner)) for (const entry of afterEntries) {
			if (entry.kind !== 'file') continue;
			// Recovery drafts retain their original owner/source/revision. Moving
			// the exact tree never turns them into edits for the new owner.
			if (entry.path.startsWith('drafts/')) continue;
			if (entry.path.startsWith('transactions/')) {
				const record = parseHistoryTransaction(entry.content!); requireHistory('receipt' in record && sameHistoryOwner(record.owner, transition.fromOwner), 'Pending or foreign owner journal.');
				record.owner = transition.toOwner; record.revision++; entry.content = serializeHistoryTransaction(record);
			} else { const document = parseHistory(entry.content!, transition.fromOwner); document.owner = transition.toOwner; document.revision++; document.lastOperationId = operationId; entry.content = serializeHistory(document); }
		}
		participants.push({ kind: 'rename', path: transition.from, to: transition.to, entries, afterEntries, journalOperationId: operationId, attempted: false, outcome: 'unobserved' });
	}
	for (const move of knowledge) participants.push(await knowledgeMoveParticipant(vault, move, operationId));
	for (const move of relationships) participants.push(await relationshipMoveParticipant(vault, move, operationId));
	for (const move of plan.moves) {
		const entries = await historyTree(vault, move.from), afterEntries = structuredClone(entries);
		for (const rewrite of maps) {
			const relative = rewrite.file.path === move.from ? '' : rewrite.file.path.startsWith(`${move.from}/`) ? rewrite.file.path.slice(move.from.length + 1) : null;
			if (relative === null) continue;
			const entry = afterEntries.find(item => item.path === relative); requireHistory(entry && entry.content === rewrite.before, 'Maps move preflight changed.'); entry.content = rewrite.after;
		}
		participants.push({ kind: 'rename', path: move.from, to: move.to, entries, afterEntries, journalOperationId: operationId, attempted: false, outcome: 'unobserved' });
	}
	for (const rewrite of maps) if (rewrite.before !== rewrite.after && !plan.moves.some(move => rewrite.file.path === move.from || rewrite.file.path.startsWith(`${move.from}/`)))
		participants.push({ kind: 'file', role: 'maps', path: rewrite.file.path, before: rewrite.before, nativeBefore: null, after: rewrite.after, identity: parseStoredMap(rewrite.after).mapId, attempted: false, outcome: 'unobserved' });
	participants.push({ kind: 'configuration', path: 'data.json', before: configuration.before, after: configuration.after, attempted: false, outcome: 'unobserved' });
	const journal: HistoryJournal = { kind: 'saga-lore-history-transaction', schemaVersion: 1, operationId, owner: first.fromOwner, resultOwner: first.toOwner, configurationIdentity: configuration.before,
		action: 'owner-transition', revision: 1, status: 'prepared', stateIds: [], eventId: null, participants };
	const io = new HistoryVaultIO(vault, undefined, { read: expected => configuration.read(expected), write: async (value, expected) => {
		if (JSON.stringify(value) === configuration.after) await commit(); else await configuration.write(value, expected);
	} });
	// One locator holds the journal: Knowledge's when its ledger moves, else the relationship collection's, else History's own.
	if (knowledge.length) await configuration.knowledgeJournal!(first.from, journal, io, () => configuration.current());
	else if (relationships.length) await configuration.relationshipJournal!(first.from, journal, io, () => configuration.current());
	else await new LoreHistoryTransactions(vault, io).execute(first.from, journal, () => configuration.current());
}
