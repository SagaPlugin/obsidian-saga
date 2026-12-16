import { validSceneId } from '../../planning/scenes/planning-scene-identity';
import { relationshipChanges, sameRelationshipOwner, validateCollection,
	type LoreRelationship, type RelationshipCollection, type RelationshipOwner } from '../../lore/relationships/relationship-model';

/** One relationship change anchored to a Scene that restructuring touches. Each change has its own permanent ID. */
export interface ManuscriptRelationshipAnchor {
	relationshipId: string;
	changeId: string;
	/** The two notes, as reviewed; a moved endpoint refuses the plan. */
	source: string; target: string;
	sceneId: string;
}

/** Project and Series owners use the same format. Event anchors follow their Event's chronology separately. */
export function manuscriptRelationshipAnchors(collection: RelationshipCollection, projectId: string,
	sceneIds: ReadonlySet<string>): ManuscriptRelationshipAnchor[] {
	const result: ManuscriptRelationshipAnchor[] = [];
	for (const relationship of collection.relationships) {
		if (!relationship.history) continue;
		for (const change of relationshipChanges(relationship)) {
			if (change.anchor.kind === 'scene' && change.anchor.projectId === projectId && sceneIds.has(change.anchor.sceneId)) result.push({
				relationshipId: relationship.id, changeId: change.id, source: relationship.source.path, target: relationship.target.path, sceneId: change.anchor.sceneId,
			});
		}
	}
	return result;
}

export interface ManuscriptRelationshipChanges {
	owner: RelationshipOwner;
	collectionId: string;
	projectId: string;
	changes: readonly { anchor: ManuscriptRelationshipAnchor; to: string }[];
}

/** Apply only reviewed anchor fields to a freshly read collection, in either direction. The collection's own
 * validation refuses two changes of one relationship at one Scene. Storage still compare-and-swaps the bytes. */
export function applyManuscriptRelationshipAnchors(current: RelationshipCollection, plan: ManuscriptRelationshipChanges,
	direction: 'forward' | 'inverse'): RelationshipCollection {
	validateCollection(current);
	if (!sameRelationshipOwner(current.owner, plan.owner) || current.collectionId !== plan.collectionId)
		throw new Error('The relationship collection owner or identity changed.');
	if (!plan.changes.length) return current;
	const next = structuredClone(current);
	const relationships = new Map<string, LoreRelationship>(next.relationships.map(relationship => [relationship.id, relationship]));
	const seen = new Set<string>();
	for (const { anchor, to } of plan.changes) {
		if (seen.has(anchor.changeId) || !validSceneId(to) || !validSceneId(anchor.sceneId) || to === anchor.sceneId)
			throw new Error('Invalid or repeated relationship anchor change.');
		seen.add(anchor.changeId);
		const relationship = relationships.get(anchor.relationshipId);
		const change = relationship && relationshipChanges(relationship).find(entry => entry.id === anchor.changeId);
		if (!relationship || change?.anchor.kind !== 'scene' || change.anchor.projectId !== plan.projectId
			|| change.anchor.sceneId !== (direction === 'forward' ? anchor.sceneId : to)
			|| relationship.source.path !== anchor.source || relationship.target.path !== anchor.target)
			throw new Error('A reviewed relationship change moved or changed. Review the restructuring again.');
		change.anchor.sceneId = direction === 'forward' ? to : anchor.sceneId;
	}
	next.revision++;
	try { validateCollection(next); }
	catch { throw new Error('Two changes of one relationship would share a Scene. Remove one of them before restructuring.'); }
	return next;
}
