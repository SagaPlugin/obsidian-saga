import type { Vault } from 'obsidian';
import type { HistoryParticipant } from '../../lore/history/storage/lore-history-transaction';
import { ownerStoreMoveParticipant, preflightOwnerStoreMove } from '../owner-store';
import { KNOWLEDGE_STORE, type KnowledgeTransition } from './knowledge-owner';

export function preflightKnowledgeMove(vault: Vault, move: KnowledgeTransition) {
	return preflightOwnerStoreMove(KNOWLEDGE_STORE, vault, move);
}
export function knowledgeMoveParticipant(vault: Vault, move: KnowledgeTransition, operationId: string): Promise<HistoryParticipant> {
	return ownerStoreMoveParticipant(KNOWLEDGE_STORE, vault, move, operationId);
}
