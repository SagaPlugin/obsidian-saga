import type { ProjectSeriesConfiguration, VaultPathKind } from '../../core/projects';
import { claimedFolders, ownerStoreScope, planOwnerStoreTransitions, type OwnerStore } from '../owner-store';
import { knowledgeClaims, ledgerBytes, parseLedger, type KnowledgeClaim, type KnowledgeLedger, type KnowledgeOwner } from './knowledge-model';

export const ledgerName = 'knowledge.json';
export interface KnowledgeScope { owner: KnowledgeOwner; folder: string; claim: KnowledgeClaim | null }
export interface KnowledgeTransition { before: KnowledgeClaim; after: KnowledgeClaim }

/** Knowledge as an owner store (`owner-store.ts`): its claims, ledger and Lore reference lists. */
export const KNOWLEDGE_STORE: OwnerStore<KnowledgeClaim, KnowledgeLedger> = {
	label: 'Knowledge', noun: 'ledger', folderName: 'Knowledge', documentName: ledgerName,
	stored: state => state.knowledgeClaims,
	claims: knowledgeClaims,
	foreign: state => claimedFolders(state.relationshipClaims),
	parse: (bytes, claim) => parseLedger(bytes, claim),
	bytes: ledgerBytes,
	setOwner: (ledger, owner) => { ledger.owner = owner; },
	references: ledger => ledger.items.flatMap(item => [item.relatedLore, item.acquisitions.flatMap(group => group.characters)]),
	bumpRevision: ledger => { ledger.revision++; },
};

export function knowledgeScope(state: ProjectSeriesConfiguration, projectId: string, kind: (p: string) => VaultPathKind,
	children: (p: string) => readonly string[]): KnowledgeScope {
	return ownerStoreScope(KNOWLEDGE_STORE, state, projectId, kind, children);
}
export function planKnowledgeTransitions(before: ProjectSeriesConfiguration, next: ProjectSeriesConfiguration,
	kind?: (p: string) => VaultPathKind, children?: (p: string) => readonly string[]): KnowledgeTransition[] {
	return planOwnerStoreTransitions(KNOWLEDGE_STORE, before, next, kind, children);
}
