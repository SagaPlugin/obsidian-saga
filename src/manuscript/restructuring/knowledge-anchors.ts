import { validSceneId } from '../../planning/scenes/planning-scene-identity';
import { sameOwner, validateLedger, type KnowledgeLedger, type KnowledgeOwner,
	type KnowledgeScene, type LoreReference } from '../../planning/knowledge/knowledge-model';

export interface ManuscriptKnowledgeAnchor {
	itemId: string;
	title: string;
	/** Null identifies the item's reader revelation. Each acquisition has its own permanent ID. */
	acquisitionId: string | null;
	characters: readonly LoreReference[];
	sceneId: string;
}

/** Project and Series owners use the same schema. Event anchors follow their Event's chronology separately. */
export function manuscriptKnowledgeAnchors(ledger: KnowledgeLedger, projectId: string,
	sceneIds: ReadonlySet<string>): ManuscriptKnowledgeAnchor[] {
	const result: ManuscriptKnowledgeAnchor[] = [];
	for (const item of ledger.items) {
		const add = (anchor: KnowledgeScene, acquisitionId: string | null, characters: readonly LoreReference[]) => {
			if (anchor.projectId === projectId && sceneIds.has(anchor.sceneId)) result.push({
				itemId: item.id, title: item.title, acquisitionId, characters: characters.map(character => ({ ...character })), sceneId: anchor.sceneId,
			});
		};
		if (item.revelation) add(item.revelation, null, []);
		for (const acquisition of item.acquisitions) {
			if (acquisition.anchor.kind === 'scene') add(acquisition.anchor, acquisition.id, acquisition.characters);
		}
	}
	return result;
}

export interface ManuscriptKnowledgeChanges {
	owner: KnowledgeOwner;
	ledgerId: string;
	projectId: string;
	changes: readonly { anchor: ManuscriptKnowledgeAnchor; to: string }[];
}

/** Apply only reviewed anchor fields to a freshly read ledger, in either direction.
 * The storage owner still validates target eligibility and compare-and-swaps the current bytes.
 */
export function applyManuscriptKnowledgeAnchors(current: KnowledgeLedger, plan: ManuscriptKnowledgeChanges,
	direction: 'forward' | 'inverse'): KnowledgeLedger {
	validateLedger(current);
	if (!sameOwner(current.owner, plan.owner) || current.ledgerId !== plan.ledgerId)
		throw new Error('The Knowledge ledger owner or identity changed.');
	if (!plan.changes.length) return current;
	const next = structuredClone(current);
	const items = new Map(next.items.map(item => [item.id, item]));
	const seen = new Set<string>();
	for (const { anchor, to } of plan.changes) {
		const key = JSON.stringify([anchor.itemId, anchor.acquisitionId]);
		if (seen.has(key) || !validSceneId(to) || !validSceneId(anchor.sceneId) || to === anchor.sceneId)
			throw new Error('Invalid or repeated Knowledge anchor change.');
		seen.add(key);
		const item = items.get(anchor.itemId);
		const acquisition = anchor.acquisitionId === null ? undefined : item?.acquisitions.find(group => group.id === anchor.acquisitionId);
		const target = anchor.acquisitionId === null ? item?.revelation : acquisition?.anchor;
		if (!item || target?.kind !== 'scene' || target.projectId !== plan.projectId
			|| target.sceneId !== (direction === 'forward' ? anchor.sceneId : to)
			|| acquisition && (acquisition.characters.length !== anchor.characters.length || acquisition.characters.some((c, i) =>
				c.path !== anchor.characters[i]!.path || c.needsRepair !== anchor.characters[i]!.needsRepair))
			|| direction === 'forward' && item.title !== anchor.title)
			throw new Error(`The reviewed Knowledge anchor for “${anchor.title}” changed.`);
		target.sceneId = direction === 'forward' ? to : anchor.sceneId;
	}
	next.revision++;
	validateLedger(next);
	return next;
}
