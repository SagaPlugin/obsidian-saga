import { serializeMapRecord, type MapDocument } from '../maps-model';
import { parseStoredMap } from '../atlas/maps-atlas-model';
import { groundAgrees, takesPlaces, type ContinuityStatus } from '../landscape/maps-continuity';
import { continuityStatus } from '../landscape/maps-v2-inheritance';
import { linkStatus } from '../landscape/maps-v2-protection';
import { planPlaceSynchronization, planRouteSynchronization } from '../landscape/maps-v2-sync';
import { summarizeStored, type AtlasSummary, type MapSummary } from '../storage/maps-storage-summary';
import { isImageMap } from '../image/maps-image-model';

/** What a parent map hands down that its child maps can take without their ground: places, natural areas and, where it hands
 * down every road, roads. This runs in a worker from the stored texts of both maps, so the map being worked on stays
 * responsive; the plans are the very ones **Sync from parent** makes. Nothing here reads or writes the vault. */
export interface FollowChild { objectId: string; childMapId: string }
export interface FollowSide { content: string; revision: number; summary: MapSummary | AtlasSummary }
export interface FollowResult { child: FollowSide & { document?: MapDocument }; parent: FollowSide & { childMaps: MapDocument['childMaps'] }; status: ContinuityStatus; around: boolean }

export function readFollowed(content: string): MapDocument {
	const document = parseStoredMap(content); if (!('generator' in document) || isImageMap(document) || !document.generator.v2) throw new Error('This map hands nothing down.'); return document;
}
const roads = (status: ContinuityStatus) => !!status.allRoads && status.reasons.some(item => item.scope === 'routes');
/** The child maps that wait for something they can take this way. Read from the parent alone, before any child is read. */
export function waitingChildren(parent: MapDocument): FollowChild[] {
	return parent.childMaps.flatMap((binding): FollowChild[] => {
		if (!binding.childMapId || binding.continuity?.mode !== 'linked') return [];
		const read = continuityStatus(parent, binding.objectId, null), reasons = read.reasons.filter(item => item.reason !== 'child-missing'), status: ContinuityStatus = { ...read, reasons };
		return !read.anchored && reasons.length && groundAgrees(status) && (takesPlaces(status) || roads(status)) ? [{ objectId: binding.objectId, childMapId: binding.childMapId }] : [];
	});
}
/** Both maps as they are to be stored, or null when the pair has something else to settle or nothing is left to take. */
export function takeFromParent(parent: MapDocument, objectId: string, childContent: string, paths: { parent: string; child: string }, expand: boolean): (FollowResult & { next: MapDocument }) | null {
	const child = readFollowed(childContent), status = continuityStatus(parent, objectId, child); if (status.state !== 'review' || !groundAgrees(status)) return null;
	const plan = roads(status) ? planRouteSynchronization(parent, child, false) : takesPlaces(status) ? planPlaceSynchronization(parent, child) : null; if (!plan) return null;
	const below: MapDocument = { ...plan.child, revision: child.revision + 1 }, above: MapDocument = { ...plan.link(below), revision: parent.revision + 1 };
	const side = (document: MapDocument, path: string) => { const content = serializeMapRecord(document), read = readFollowed(content); return { read, side: { content, revision: document.revision, summary: summarizeStored({ path, document: read, stale: false }) } }; };
	const under = side(below, paths.child), over = side(above, paths.parent);
	return { child: { ...under.side, ...(expand ? { document: under.read } : {}) }, parent: { ...over.side, childMaps: over.read.childMaps }, status: linkStatus(over.read, objectId, under.read), around: !!over.read.generator.v2?.protected?.some(block => block.objectId === objectId), next: over.read };
}
/** One parent's turn: its text is read once and carried from child to child. */
export class FollowWork {
	private parent: MapDocument | null = null;
	begin(content: string): FollowChild[] { this.parent = readFollowed(content); return waitingChildren(this.parent); }
	take(objectId: string, childContent: string, paths: { parent: string; child: string }, expand: boolean): FollowResult | null {
		if (!this.parent) throw new Error('No parent map was read.');
		const made = takeFromParent(this.parent, objectId, childContent, paths, expand); if (!made) return null;
		const { next, ...result } = made; this.parent = next; return result;
	}
}
