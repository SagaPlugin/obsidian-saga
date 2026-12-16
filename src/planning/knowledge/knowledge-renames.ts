import type { TAbstractFile, Vault } from 'obsidian';
import type { ProjectSeriesConfiguration, VaultRename } from '../../core/projects';
import { maintainOwnerStoreReferences, renamedStoreClaims, verifiedRenamedStoreClaims } from '../owner-store';
import type { KnowledgeClaim, KnowledgeOwner } from './knowledge-model';
import { KNOWLEDGE_STORE } from './knowledge-owner';

export interface KnowledgeRename extends VaultRename { file: TAbstractFile }

/** Native renames of claimed folders, without verification. The rules are the shared owner-store rules. */
export function renamedClaims(claims: KnowledgeClaim[] | undefined, renames: readonly KnowledgeRename[]) {
	return renamedStoreClaims(KNOWLEDGE_STORE, claims, renames);
}
export function verifiedRenamedClaims(vault: Vault, claims: KnowledgeClaim[] | undefined, renames: readonly KnowledgeRename[]) {
	return verifiedRenamedStoreClaims(KNOWLEDGE_STORE, vault, claims, renames);
}
/** Called once inside the configuration queue, also when the owner has no open surface. Related Lore and all learner
 * records of an item each have their own uniqueness constraint; one learner's several records follow a rename together. */
export function maintainKnowledgeReferences(vault: Vault, before: ProjectSeriesConfiguration, after: ProjectSeriesConfiguration,
	renames: readonly KnowledgeRename[], current: (owner: KnowledgeOwner) => boolean, following: () => readonly KnowledgeRename[] = () => []) {
	return maintainOwnerStoreReferences(KNOWLEDGE_STORE, vault, before, after, renames, current, following);
}
