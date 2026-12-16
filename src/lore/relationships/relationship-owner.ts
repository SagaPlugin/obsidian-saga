import type { Vault } from 'obsidian';
import type { ProjectSeriesConfiguration, VaultPathKind } from '../../core/projects';
import {
	claimedFolders, maintainOwnerStoreReferences, ownerStoreMoveParticipant, ownerStoreScope, planOwnerStoreTransitions, preflightOwnerStoreMove,
	verifiedRenamedStoreClaims, type OwnerStore, type OwnerStoreRename, type OwnerStoreScope, type OwnerStoreTransition
} from '../../planning/owner-store';
import { collectionBytes, parseCollection, relationshipClaims, type RelationshipClaim, type RelationshipCollection, type RelationshipOwner } from './relationship-model';
import { MAPS_FOLDER, isMapFileName, mapBytes, parseMap, type RelationshipMap } from './relationship-map';

export const RELATIONSHIPS_DOCUMENT = 'relationships.json';
export type RelationshipScope = OwnerStoreScope<RelationshipClaim>;
export type RelationshipTransition = OwnerStoreTransition<RelationshipClaim>;

/**
 * The Lore relationship collection as an owner store (`owner-store.ts`), following Knowledge's claim, move, rename and
 * recovery rules. All endpoints of the collection form one reference list, so two notes renamed onto one path are
 * contested and keep their original paths for repair instead of merging relationships or relating a note to itself.
 */
export const RELATIONSHIP_STORE: OwnerStore<RelationshipClaim, RelationshipCollection, RelationshipMap> = {
	label: 'Relationships', noun: 'collection', folderName: 'Relationships', documentName: RELATIONSHIPS_DOCUMENT,
	stored: state => state.relationshipClaims,
	claims: relationshipClaims,
	foreign: state => claimedFolders(state.knowledgeClaims),
	parse: (bytes, claim) => parseCollection(bytes, claim),
	bytes: collectionBytes,
	setOwner: (collection, owner) => { collection.owner = owner; },
	references: collection => [collection.relationships.flatMap(relationship => [relationship.source, relationship.target])],
	bumpRevision: collection => { collection.revision++; },
	// Named maps travel with the collection: moved, given a new owner and kept attached through renames, each map's notes
	// one reference list of its own.
	companion: {
		folder: MAPS_FOLDER, matches: isMapFileName,
		parse: (bytes, claim) => parseMap(bytes, claim), bytes: mapBytes,
		setOwner: (map, owner) => { map.owner = owner; },
		references: map => [map.notes],
		bumpRevision: map => { map.revision++; },
	},
};

export function relationshipScope(state: ProjectSeriesConfiguration, projectId: string, kind: (p: string) => VaultPathKind,
	children: (p: string) => readonly string[]): RelationshipScope {
	return ownerStoreScope(RELATIONSHIP_STORE, state, projectId, kind, children);
}
export function planRelationshipTransitions(before: ProjectSeriesConfiguration, next: ProjectSeriesConfiguration,
	kind?: (p: string) => VaultPathKind, children?: (p: string) => readonly string[]): RelationshipTransition[] {
	return planOwnerStoreTransitions(RELATIONSHIP_STORE, before, next, kind, children);
}
export function preflightRelationshipMove(vault: Vault, move: RelationshipTransition) { return preflightOwnerStoreMove(RELATIONSHIP_STORE, vault, move); }
export function relationshipMoveParticipant(vault: Vault, move: RelationshipTransition, operationId: string) {
	return ownerStoreMoveParticipant(RELATIONSHIP_STORE, vault, move, operationId);
}
export function verifiedRenamedRelationshipClaims(vault: Vault, claims: RelationshipClaim[] | undefined, renames: readonly OwnerStoreRename[]) {
	return verifiedRenamedStoreClaims(RELATIONSHIP_STORE, vault, claims, renames);
}
/** Once per native rename batch inside the configuration queue: supported renames within the owner's Lore root advance
 * endpoints; a move out of the root, an unproved path or a contested destination keeps the old path marked for repair. */
export function maintainRelationshipReferences(vault: Vault, before: ProjectSeriesConfiguration, after: ProjectSeriesConfiguration,
	renames: readonly OwnerStoreRename[], current: (owner: RelationshipOwner) => boolean, following: () => readonly OwnerStoreRename[] = () => []) {
	return maintainOwnerStoreReferences(RELATIONSHIP_STORE, vault, before, after, renames, current, following);
}
