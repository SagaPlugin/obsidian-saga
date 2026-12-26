import type { MapDocument, MapPoint } from '../maps-model';
import { HANDED_AREA, areaFootprint, areaRole, largeLakes } from './maps-v2-areas';
import { inside } from './maps-v2-mesh';
import { acceptedOutline } from './maps-v2-outlines';
import type { PolygonArea } from './maps-v2-mesh';
import { restateLayerKeys as restate } from '../influence/maps-influence-lifecycle';
import { anchorHash, connectedLocationIds, footprintHash, inheritAnchor, inheritedLocationId, linkExtent, projectionHash, mapExtent, continuityOf, contractOf, detachContinuity, establishContinuity, inheritedGeography, setContinuity, toChild, toParent, groundAgrees, isPlaceAnchor, isRouteAnchor, isSeaDepth, looseConnectedIds, seaReviewOnly, takesPlaces, transformFootprint, type ContinuityStatus, type InheritedAnchor } from './maps-continuity';
import { areaAnchors, continuityStatus, continuitySummary, inheritedAreas, parentAnchors, placeInherited, placeInheritedAreas } from './maps-v2-inheritance';
import { renewHandedAreas } from './maps-natural-areas';
import { locationGround } from './maps-region-v2';
import { acceptRouteCrossings, acceptRouteNetwork, handsItsRoads, regionRouteCandidates, releaseRouteCrossings, requireRouteCrossings, ROUTE_CROSSING, takesAllRoads } from '../routes/maps-route-continuity';
import { raiseRoads } from '../routes/maps-route-bend';
import { samePoint, routesLayer } from '../routes/maps-routes';
import { workingRoutes, validateRouteProposal } from '../routes/maps-route-authoring';
import { changedRouteUsage, rebuildRouteConnections, refreshRouteLoads, releaseRouteLocation, satisfyRequiredRoutes } from '../routes/maps-route-updates';

/** The explicit operations on an existing link between two V2 maps: ending it (`planDetach`) and carrying a child's change of
 * shared geography up to its parent (`planPropagation`), with the one-line reading of a link the review list shows. Taking a
 * parent's changes and taking a child's are whole-map regenerations and live with them (`planChildSync`,
 * `refreshProtection`). Pure: accepted documents in, the documents as they are to be saved out. Nothing here writes, and
 * nothing is a second authority: the record stays on the parent's binding and each map keeps its own geometry. A plan is
 * not validated here: the store validates each document strictly when it serializes it, before any byte is written, and
 * validating an Ultra map twice would double the longest unbroken step of an action. */

export interface LocationNeighbour { mapId: string; objectId?: string; parentObjectId: string; side: 'parent' | 'child'; }
/** Discovery follows only explicit accepted point lineage, never names, distances or Lore equality. */
export function locationNeighbours(doc: MapDocument, objectId: string): LocationNeighbour[] {
	const held = doc.generator.v2?.inherited;
	return [
		...(held?.anchors ?? []).filter(a => a.ref.type === 'location' && a.geometry.shape === 'point' && inheritedLocationId(a) === objectId).map(a => ({ mapId: held!.parentMapId, objectId: a.ref.source.featureId, parentObjectId: held!.parentObjectId, side: 'parent' as const })),
		...doc.childMaps.filter(b => b.childMapId && b.continuity?.mode === 'linked' && b.continuity.inheritedFeatureRefs.some(r => r.type === 'location' && r.shape === 'point' && r.source.featureId === objectId)).map(b => ({ mapId: b.childMapId!, parentObjectId: b.objectId, side: 'child' as const })),
	];
}
const aligned = (a: MapPoint, b: MapPoint) => a.every((v, k) => Math.abs(v - b[k]!) <= 2e-9);
interface LocationEdge { parent: MapDocument; child: MapDocument; areaId: string; anchor: InheritedAnchor; polygons: PolygonArea[]; }
export type LocationReadContext = Map<string, { polygons: PolygonArea[]; hash: string; current?: boolean }>;
/** Resolve a logical place across its actual hierarchy. Operation-local, bounded by the accepted lineage graph. */
export function locationChain(maps: ReadonlyMap<string, MapDocument>, mapId: string, objectId: string, point: MapPoint, context: LocationReadContext = new Map()): { positions: Map<string, { mapId: string; objectId: string; point: MapPoint; scale: MapPoint }>; edges: LocationEdge[] } {
	const positions = new Map<string, { mapId: string; objectId: string; point: MapPoint; scale: MapPoint }>(), edges: LocationEdge[] = [], queue = [{ mapId, objectId, point, scale: [1, 1] as MapPoint }];
	while (queue.length) {
		const node = queue.shift()!, key = `${node.mapId}/${node.objectId}`, previous = positions.get(key);
		if (previous) { if (!aligned(previous.point, node.point)) throw new Error('Conflicting Location lineage. Nothing was changed.'); continue; }
		const doc = maps.get(node.mapId); if (!doc) throw new Error('A connected map is missing. Detach or repair its geography before moving this Location.');
		if (node.point.some(v => !Number.isFinite(v) || v < 0 || v > 1)) throw new Error('This move leaves a connected map’s frame. Detach geography or cancel the move.');
		positions.set(key, node);
		for (const neighbour of locationNeighbours(doc, node.objectId)) {
			const other = maps.get(neighbour.mapId); if (!other) throw new Error('A connected map is missing. Detach or repair its geography before moving this Location.');
			const parent = neighbour.side === 'parent' ? other : doc, child = neighbour.side === 'child' ? other : doc;
			const record = continuityOf(parent, neighbour.parentObjectId), held = child.generator.v2?.inherited, areaKey = `${parent.mapId}/${neighbour.parentObjectId}`;
			let footprint = context.get(areaKey); if (!footprint) { const read = areaFootprint(parent, neighbour.parentObjectId); if (read) { footprint = { polygons: acceptedOutline(parent, neighbour.parentObjectId)?.polygons ?? read.polygons, hash: footprintHash(read.polygons) }; context.set(areaKey, footprint); } }
			const parentId = neighbour.side === 'parent' ? neighbour.objectId : node.objectId;
			const anchor = held?.anchors.find(a => a.ref.type === 'location' && a.geometry.shape === 'point' && a.ref.source.featureId === parentId);
			if (!record || record.mode !== 'linked' || !held || held.parentMapId !== parent.mapId || held.parentObjectId !== neighbour.parentObjectId || parent.childMaps.find(b => b.objectId === neighbour.parentObjectId)?.childMapId !== child.mapId
				|| held.continuityRevision !== record.continuityRevision || JSON.stringify(held.transform) !== JSON.stringify(record.transform) || !footprint || footprint.hash !== record.footprintHash || !anchor || anchor.geometry.shape !== 'point') throw new Error('This Location’s geography needs review. Sync or detach before moving it.');
			if (JSON.stringify(parent.owner) !== JSON.stringify(child.owner)) throw new Error('Connected Locations belong to different owners. Nothing was changed.');
			if (JSON.stringify(linkExtent(parent, record.transform)) !== JSON.stringify(record.transform.parentKm) || JSON.stringify(mapExtent(child)) !== JSON.stringify(record.transform.childKm)) throw new Error('This Location’s physical transform is stale. Sync or detach geography first.');
			if (footprint.current === undefined) {
				const status = continuityStatus(parent, neighbour.parentObjectId, child);
				footprint.current = groundAgrees(status);
			}
			if (!footprint.current) throw new Error('This Location’s geography needs review. Sync or detach before moving it.');
			const source = parent.objects.find(o => o.id === parentId), own = child.objects.find(o => o.id === inheritedLocationId(anchor));
			if (source?.geometry?.type !== 'point' || own?.geometry?.type !== 'point' || !aligned(own.geometry.point, anchor.geometry.point) || !aligned(source.geometry.point, toParent(record.transform, anchor.geometry.point))) throw new Error('A connected Location is stale or missing. Review its accepted placement before moving it.');
			const parentPoint = neighbour.side === 'parent' ? toParent(record.transform, node.point) : node.point;
			if (!footprint.polygons.some(a => inside(parentPoint, a.outer) && !a.holes.some(h => inside(parentPoint, h)))) throw new Error('This move crosses a connected child’s boundary. Detach geography or cancel the move; no position was clamped.');
			const scale = node.scale.map((v, k) => v * (neighbour.side === 'parent' ? record.transform.childKm[k]! / record.transform.parentKm[k]! : record.transform.parentKm[k]! / record.transform.childKm[k]!)) as MapPoint;
			const next = neighbour.side === 'parent' ? { mapId: parent.mapId, objectId: source.id, point: parentPoint, scale } : { mapId: child.mapId, objectId: own.id, point: toChild(record.transform, node.point), scale };
			queue.push(next);
			if (!edges.some(e => e.parent.mapId === parent.mapId && e.child.mapId === child.mapId && e.anchor.ref.id === anchor.ref.id)) edges.push({ parent, child, areaId: neighbour.parentObjectId, anchor, polygons: footprint.polygons });
		}
	}
	return { positions, edges };
}
/** The connected points an edit moves. A place that only this map's generator put here may also go: its child maps are then asked to drop it, by the same light review that brings them a new one. */
export function connectedChanges(before: MapDocument, proposed: MapDocument, connected: ReadonlySet<string> = connectedLocationIds(before)): MapDocument['objects'] {
	const loose = looseConnectedIds(before), next = new Map(proposed.objects.map(o => [o.id, o]));
	return before.objects.filter(o => connected.has(o.id) && !(loose.has(o.id) && !next.get(o.id)?.geometry) && JSON.stringify(o.geometry) !== JSON.stringify(next.get(o.id)?.geometry));
}
/** Same identities and physical ground, with all changed positions and accepted point anchors renewed together. */
export function planLocationSynchronization(maps: ReadonlyMap<string, MapDocument>, before: MapDocument, proposed: MapDocument): Map<string, MapDocument> {
	const protectedIds = connectedLocationIds(before), changed = connectedChanges(before, proposed, protectedIds);
	const result = new Map<string, MapDocument>([[before.mapId, proposed]]), edges: LocationEdge[] = [], assigned = new Map<string, MapPoint>(), context: LocationReadContext = new Map();
	for (const object of changed) {
		const next = proposed.objects.find(o => o.id === object.id);
		if (next?.geometry?.type !== 'point') throw new Error('Connected Locations cannot be removed or unplaced. Detach geography first.');
		const chain = locationChain(maps, before.mapId, object.id, next.geometry.point, context);
		for (const [key, node] of chain.positions) {
			const prior = assigned.get(key); if (prior && !aligned(prior, node.point)) throw new Error('Two rerolled representations disagree about the same Location. Nothing was changed.'); assigned.set(key, node.point);
			let doc = result.get(node.mapId); if (!doc) { doc = structuredClone(maps.get(node.mapId)!); result.set(node.mapId, doc); }
			const own = doc.objects.find(o => o.id === node.objectId)!; own.geometry = { type: 'point', point: [...node.point] }; if (next.placementState === 'pinned') own.placementState = 'pinned'; delete own.needsAttention;
		}
		for (const edge of chain.edges) if (!edges.some(e => e.parent.mapId === edge.parent.mapId && e.child.mapId === edge.child.mapId && e.anchor.ref.id === edge.anchor.ref.id)) edges.push(edge);
	}
	const pairs = new Map<string, LocationEdge[]>();
	for (const edge of edges) { const key = `${edge.parent.mapId}/${edge.areaId}`, list = pairs.get(key) ?? []; list.push(edge); pairs.set(key, list); }
	for (const list of pairs.values()) {
		const first = list[0]!, parent = result.get(first.parent.mapId)!, child = result.get(first.child.mapId)!, record = continuityOf(parent, first.areaId)!;
		const beforeConfig = structuredClone(child.generator.v2!), inherited = child.generator.v2!.inherited!;
		for (const edge of list) {
			const source = parent.objects.find(o => o.id === edge.anchor.ref.source.featureId)!;
			if (source.geometry?.type !== 'point') throw new Error('A connected point lost its placement.');
			const accepted = { id: edge.anchor.ref.id, type: 'location', layerKind: parent.layers.find(l => l.id === edge.anchor.ref.source.layerId)?.kind ?? 'settlements', featureId: source.id, geometry: { shape: 'point' as const, point: source.geometry.point }, ...(edge.anchor.attributes ? { attributes: edge.anchor.attributes } : {}) };
			const ref = { ...edge.anchor.ref, hash: anchorHash(accepted) }, anchor = { ...inheritAnchor({ ...accepted, ref }, record.transform), objectId: inheritedLocationId(edge.anchor) };
			inherited.anchors[inherited.anchors.findIndex(a => a.ref.id === ref.id)] = anchor;
			record.inheritedFeatureRefs[record.inheritedFeatureRefs.findIndex(r => r.id === ref.id)] = ref;
		}
		record.continuityRevision++; inherited.continuityRevision = record.continuityRevision;
		record.parentMapRevision = first.parent.revision + 1; record.childMapRevision = first.child.revision + 1;
		restate(child, beforeConfig, child.generator.v2!);
	}
	return result;
}
/** One place on one of the maps that show it (`sharedPlaceReader` in `maps-hierarchy.ts` finds them). */
export interface PlaceRef { mapId: string; objectId: string; }
export const placeKey = (place: PlaceRef): string => `${place.mapId}/${place.objectId}`;
/** One note for one place, on every map that shows it; no `lorePath` unlinks the note the place has. */
export interface NoteChange { objectId: string; lorePath?: string; /** The Kind of that note: an administrative area takes only its own. */ kind?: string;
	/** The notes the author has agreed to replace on other maps, by `placeKey`. Any other note found there stops the change. */ replaces?: ReadonlyMap<string, string>; }
/** The notes an edit of this map links or unlinks on objects it keeps. */
export function noteChanges(before: MapDocument, proposed: MapDocument): NoteChange[] {
	const next = new Map(proposed.objects.map(object => [object.id, object]));
	return before.objects.flatMap((object): NoteChange[] => { const now = next.get(object.id); return !now || now.lorePath === object.lorePath ? [] : [{ objectId: object.id, ...(now.lorePath ? { lorePath: now.lorePath } : {}) }]; });
}
/** A map-owned name for one place, on every map that shows it. */
export interface NameChange { objectId: string; name?: string; }
export function nameChanges(before: MapDocument, proposed: MapDocument): NameChange[] {
	const next = new Map(proposed.objects.map(object => [object.id, object]));
	return before.objects.flatMap((object): NameChange[] => { const now = next.get(object.id); return !now || now.name === object.name ? [] : [{ objectId: object.id, ...(now.name ? { name: now.name } : {}) }]; });
}
const noteName = (path: string) => path.replace(/^.*\//u, '').replace(/\.md$/u, '');
/** Why this map cannot show this place with that note (or, without one, with none), or undefined. Nothing is moved, replaced or detached to make room for it. */
export function noteRefusal(doc: MapDocument, objectId: string, lorePath?: string, kind?: string, /** Whether a map file still exists: the link to one that is gone holds nothing. */ exists: (mapId: string) => boolean = () => true): string | undefined {
	const own = doc.objects.find(object => object.id === objectId), map = noteName(doc.locationPath); if (!own || own.lorePath === lorePath) return undefined;
	if (lorePath === doc.locationPath) return `“${noteName(lorePath)}” is the location of the map ${map} itself, so it cannot be a place on it.`;
	const other = lorePath ? doc.objects.find(object => object.lorePath === lorePath) : undefined;
	if (other) return `“${noteName(lorePath!)}” is already ${other.geometry ? 'placed elsewhere' : 'listed without a placement'} on the map ${map}. Unlink it there first.`;
	if (own.lorePath && doc.childMaps.some(binding => binding.objectId === objectId && binding.childMapId && binding.continuity?.mode === 'linked' && exists(binding.childMapId))) return `On the map ${map}, the child map of “${noteName(own.lorePath)}” shows the same ground. Use Detach geography there first.`;
	if (lorePath && kind !== undefined && areaRole(doc, objectId) === 'administrative' && kind.toLowerCase() !== own.kind) return `On the map ${map} this place is a ${own.kind}, which needs a note of that Kind.`;
	return undefined;
}
/** Gives each changed place its note and its name on every map that shows it. A map's own name stays beside a note, whose title is shown while it is linked. `planned` holds the documents as they are to be saved and gains those of the other maps; `before` are the accepted ones. No geometry changes and no
 * Lore is written: a place takes the note, and its pin where the edited map pinned it. A replaced or removed note takes its navigation to a child map along, as unlinking on one map always did. */
export function planSharedPlaces(before: ReadonlyMap<string, MapDocument>, planned: Map<string, MapDocument>, mapId: string, changes: readonly NoteChange[], names: readonly NameChange[], placesOf: (objectId: string) => readonly PlaceRef[], exists: (mapId: string) => boolean): void {
	const groups: PlaceRef[][] = [], isArea = (places: readonly PlaceRef[]) => places.some(place => before.get(place.mapId)!.objects.find(object => object.id === place.objectId)?.geometry?.type === 'multipolygon'), edit = (id: string) => { let doc = planned.get(id); if (!doc) { doc = structuredClone(before.get(id)!); planned.set(id, doc); } return doc; };
	for (const change of changes) {
		const places = placesOf(change.objectId), origin = before.get(mapId)!.objects.find(object => object.id === change.objectId)!, pinned = edit(mapId).objects.find(object => object.id === change.objectId)!.placementState === 'pinned';
		if (places.length < 2) continue;
		for (const place of places) {
			const was = before.get(place.mapId)!, held = was.objects.find(object => object.id === place.objectId)!, self = place.mapId === mapId;
			// Unlinking takes the note of this place away, never another one.
			if (held.lorePath === change.lorePath || !change.lorePath && held.lorePath !== origin.lorePath) continue;
			const refusal = noteRefusal(was, place.objectId, change.lorePath, change.kind, exists); if (refusal) throw new Error(`${refusal} Nothing was changed.`);
			if (!self && change.lorePath && held.lorePath && change.replaces?.get(placeKey(place)) !== held.lorePath) throw new Error(`On the map ${noteName(was.locationPath)} this place is linked to “${noteName(held.lorePath)}”. Choose one note for it. Nothing was changed.`);
			const doc = edit(place.mapId), own = doc.objects.find(object => object.id === place.objectId)!;
			if (change.lorePath) { own.lorePath = change.lorePath; if (pinned && own.geometry) own.placementState = 'pinned'; } else delete own.lorePath;
			if (held.lorePath) doc.childMaps = doc.childMaps.filter(binding => binding.objectId !== place.objectId);
		}
		if (isArea(places)) groups.push([...places]);
	}
	for (const { objectId, name } of names) {
		const places = placesOf(objectId), pinned = edit(mapId).objects.find(object => object.id === objectId)!.placementState === 'pinned'; let changed = false;
		for (const place of places) { const own = before.get(place.mapId)!.objects.find(object => object.id === place.objectId)!; if (own.name === name) continue; changed = true;
			const next = edit(place.mapId).objects.find(object => object.id === place.objectId)!; if (name) next.name = name; else delete next.name; if (pinned && next.geometry?.type === 'point') next.placementState = 'pinned'; }
		if (changed && isArea(places)) groups.push([...places]);
	}
	// Both sides of a link hold what is handed down of an area.
	for (const places of groups) for (const place of places) edit(place.mapId);
	renewAreaAnchors(before, planned, groups);
}
/** What a map hands down of an area says whether it is linked and what it is called. After such a change both sides of a link take the renewed anchor, so nobody is asked to review it; the area keeps the shape each map gave it.
 * A link that already waits for a review of that area keeps it. Like taking places alone, this leaves the continuity revision, which the ground's random streams read. */
function renewAreaAnchors(before: ReadonlyMap<string, MapDocument>, planned: ReadonlyMap<string, MapDocument>, groups: readonly (readonly PlaceRef[])[]): void {
	if (!groups.length) return;
	const isArea = (type: string) => isPlaceAnchor(type) || type === HANDED_AREA, state = (list: readonly { ref: { id: string; hash: string } }[]) => JSON.stringify(list.map(item => [item.ref.id, item.ref.hash]).sort());
	for (const [parentId, parent] of planned) for (const binding of parent.childMaps) {
		const child = binding.childMapId ? planned.get(binding.childMapId) : undefined, record = binding.continuity, held = child?.generator.v2?.inherited, was = before.get(parentId);
		if (!child || !was || record?.mode !== 'linked' || held?.parentMapId !== parentId || held.parentObjectId !== binding.objectId || held.continuityRevision !== record.continuityRevision) continue;
		const ids = new Set(groups.flatMap(places => places.some(place => place.mapId === child.mapId) ? places.filter(place => place.mapId === parentId).map(place => place.objectId) : []));
		const mine = <T extends { ref: { type: string; shape: string; source: { featureId?: string } } }>(list: readonly T[]) => list.filter(item => isArea(item.ref.type) && item.ref.shape === 'area' && !!item.ref.source.featureId && ids.has(item.ref.source.featureId)); if (!ids.size) continue;
		let fresh: InheritedAnchor[];
		try {
			const read = (doc: MapDocument) => mine(areaAnchors(doc, binding.objectId, record.transform, contractOf(record))); if (state(read(was)) !== state(mine(held.anchors))) continue;
			fresh = read(parent).map(anchor => inheritAnchor(anchor, record.transform));
		} catch { continue; /* Without current ground the link already waits for a review. */ }
		if (state(fresh) === state(mine(held.anchors))) continue;
		const config = structuredClone(child.generator.v2!), gone = new Set(mine(held.anchors)), order = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : 1;
		held.anchors = [...held.anchors.filter(anchor => !gone.has(anchor)), ...fresh].sort((a, b) => order(a.ref, b.ref)); record.inheritedFeatureRefs = held.anchors.map(anchor => structuredClone(anchor.ref)).sort(order);
		record.parentMapRevision = was.revision + 1; record.childMapRevision = before.get(child.mapId)!.revision + 1; restate(child, config, child.generator.v2!);
	}
}
/** Lineage names the inherited or projected anchor a feature continues. A map that holds neither block any more has no
 * anchors to name; the features themselves are its own geography and stay exactly as they are. */
function releaseLineage(doc: MapDocument): void {
	if (doc.generator.v2?.inherited || doc.generator.v2?.protected) return;
	for (const layer of doc.layers) { const data = layer.simulation; if (data && (data.kind === 'elevation' || data.kind === 'drainage' || data.kind === 'rivers')) delete data.lineage; }
}
/** Preserve the Village's actual generation point before its sole inherited authority is released. */
function releaseVillagePoint(doc: MapDocument): void {
	const config = doc.generator.v2, village = config?.village;
	if (!village || !config.inherited) return;
	const centres = config.inherited.anchors.filter(a => a.ref.type === 'city-centre');
	if (centres.length !== 1 || centres[0]!.geometry.shape !== 'point') throw new Error('Village detach needs its accepted settlement point. Nothing was changed.');
	village.localPoint = [...centres[0]!.geometry.point];
}

/** The large lake of a child map its parent was generated around becomes the parent's own when the block ends: what the parent hands down from then on is still that lake, on one level and with one outlet. */
function keepLargeLake(doc: MapDocument, objectId: string): void {
	const d = doc.layers.find(layer => layer.kind === 'boundary')?.simulation, w = doc.layers.find(layer => layer.kind === 'water')?.simulation, anchor = doc.generator.v2!.protected!.find(block => block.objectId === objectId)?.anchors.find(item => item.ref.type === 'lake' && item.attributes?.large);
	if (!anchor || doc.scale === 'world' || d?.kind !== 'domain' || w?.kind !== 'drainage') return;
	const cells = w.lakes[w.lineage?.indexOf(`${objectId}--${anchor.ref.id}`) ?? -1]; if (cells?.length) d.lake = [...new Set([...(d.lake ?? []), ...cells])].sort((a, b) => a - b);
}
/** The part a child has of a large lake of its parent is its own large lake once the link ends. Without that it would be an ordinary lake, and its named place would have lost its water. */
function keepHandedLakes(doc: MapDocument): void {
	const d = doc.layers.find(layer => layer.kind === 'boundary')?.simulation, w = doc.layers.find(layer => layer.kind === 'water')?.simulation; if (d?.kind !== 'domain' || w?.kind !== 'drainage') return;
	const cells = new Set([...(d.lake ?? []), ...largeLakes(doc).flatMap(k => w.lakes[k]!)]); if (cells.size) d.lake = [...cells].sort((a, b) => a - b);
}
/** A map without the protected block it held for one area: it stops treating that child map as fixed ground. Its layers were
 * not generated again, so one that was current stays current. The same document when it holds no such block. */
export function releaseBlock(doc: MapDocument, objectId: string): MapDocument {
	const config = doc.generator.v2; if (!config?.protected?.some(block => block.objectId === objectId)) return doc;
	const next = structuredClone(doc), held = next.generator.v2!, kept = held.protected!.filter(block => block.objectId !== objectId), { protected: _released, ...rest } = held;
	keepLargeLake(next, objectId); restate(next, held, kept.length ? { ...rest, protected: kept } : rest); releaseLineage(next); return next;
}
/** Both maps as **Detach geography** saves them. `child` is null when the child map cannot be read: then only the parent's side ends. */
export interface DetachPlan { parent: MapDocument; child: MapDocument | null; }
/** The explicit break of one link. The record on the parent becomes `detached` and stays for inspection; the parent's
 * protected block for that child and the child's inherited block are released, so each map regenerates from its own recipe
 * alone from then on. Neither map's accepted geometry changes: every layer, feature, object, area, Lore binding and child
 * binding is what it was, and a layer that was current stays current. Ground a child was given as foreign (`outside`) stays
 * that ground until the child regenerates its boundary. Refuses a binding that is not linked. */
export function planDetach(parent: MapDocument, objectId: string, child: MapDocument | null): DetachPlan {
	const next = releaseBlock(detachContinuity(parent, objectId), objectId), binding = next.childMaps.find(item => item.objectId === objectId)!;
	if (binding.childMapId) releaseRouteCrossings(next, binding.childMapId);
	// What a Region shows of a City map follows the link: a detached City is a point on its Region again.
	delete binding.projection;
	const held = child && child.mapId === binding.childMapId ? child.generator.v2?.inherited : undefined;
	if (!child || !held || held.parentMapId !== parent.mapId || held.parentObjectId !== objectId) return { parent: next, child: null };
	const freed = structuredClone(child), before = child.generator.v2!; releaseVillagePoint(freed); keepHandedLakes(freed);
	const { inherited: _inherited, ...own } = freed.generator.v2!;
	restate(freed, before, own); releaseLineage(freed);
	releaseRouteCrossings(freed, parent.mapId, contractOf(held) >= 2 && !held.first);
	return { parent: next, child: freed };
}
/** A child whose parent map no longer exists: its inherited block is released alone, with the same guarantees. */
export function planRelease(child: MapDocument): MapDocument {
	if (!child.generator.v2?.inherited) throw new Error('This map’s geography is not linked to a parent area.');
	const freed = structuredClone(child), before = child.generator.v2; releaseVillagePoint(freed); keepHandedLakes(freed);
	const { inherited: _inherited, ...own } = freed.generator.v2!;
	restate(freed, before, own); releaseLineage(freed); releaseRouteCrossings(freed, child.generator.v2.inherited.parentMapId, contractOf(child.generator.v2.inherited) >= 2 && !child.generator.v2.inherited.first); return freed;
}

/** A child that takes the places and natural areas of its parent as they are now. `link` writes the matching record on the parent. */
export interface PlaceSynchronization { child: MapDocument; link: (saved: MapDocument) => MapDocument; /** Places and areas that came, went or changed. */ changed: number; }
/** The light sync of a link of contract 2 whose ground agrees: every place and natural area of the parent as it is now, and nothing else. No layer is generated again and the continuity revision stays, because the
 * ground's random streams read it. What someone put on this map by hand is left alone: a parent's place that would stand elsewhere than such a one is not taken and stays for review. Null when there is nothing to take. */
export function planPlaceSynchronization(parent: MapDocument, child: MapDocument): PlaceSynchronization | null {
	const held = child.generator.v2?.inherited, objectId = held?.parentObjectId, record = objectId ? continuityOf(parent, objectId) : null;
	if (!held || !objectId || !record || contractOf(record) < 2 || !areaFootprint(parent, objectId)) return null;
	const status = continuityStatus(parent, objectId, child); if (!groundAgrees(status)) throw new Error('This link’s geography needs review. Sync the whole map from its parent before taking places alone. Nothing was changed.');
	const mine = status.reasons.filter(item => item.scope === 'places'); if (!mine.length) return null;
	const transform = record.transform, now = parentAnchors(parent, objectId, transform, contractOf(record)).filter(anchor => isPlaceAnchor(anchor.type)), fresh = inheritedGeography(parent, objectId, transform, now, record.continuityRevision, contractOf(record));
	const placed = (anchor: InheritedAnchor) => anchor.ref.type === 'location' && anchor.geometry.shape === 'point', out = structuredClone(child), before = child.generator.v2!;
	// A place the author put on this map by hand at another spot stays theirs; the parent's is left for review.
	const taken = fresh.anchors.filter(anchor => { if (!placed(anchor)) return true; const was = held.anchors.find(item => item.ref.id === anchor.ref.id), source = parent.objects.find(o => o.id === anchor.ref.source.featureId); if (was?.objectId) anchor.objectId = was.objectId; if (was || !source?.lorePath) return true;
		const own = child.objects.find(o => o.lorePath === source.lorePath), g = anchor.geometry; return !own || own.geometry?.type === 'point' && g.shape === 'point' && aligned(own.geometry.point, g.point); });
	const ids = new Set(taken.map(anchor => anchor.ref.id)), gone = held.anchors.filter(anchor => placed(anchor) && !ids.has(anchor.ref.id));
	fresh.anchors = [...held.anchors.filter(anchor => !isPlaceAnchor(anchor.ref.type)), ...taken].sort((a, b) => a.ref.id < b.ref.id ? -1 : 1); if (held.latitude) fresh.latitude = [held.latitude[0], held.latitude[1]];
	placeInherited(out, parent, { ...fresh, anchors: taken });
	restate(out, before, { ...before, inherited: fresh });
	// A place the parent no longer has here goes, unless someone has made it this map's own: linked it, pinned it or given it a map.
	const bound = new Set(out.childMaps.map(binding => binding.objectId)); let made = out;
	for (const anchor of gone) { const id = inheritedLocationId(anchor), object = made.objects.find(o => o.id === id); if (!object || object.lorePath || object.origin !== 'generated' || object.placementState !== 'generated' || bound.has(id)) continue; made = releaseRouteLocation(made, id); made.objects = made.objects.filter(o => o.id !== id); }
	const areas = made.layers.find(layer => layer.kind === 'subdivisions'), was = areas?.revision; renewHandedAreas(made, held.anchors, locationGround(made));
	// These areas are part of what this map was given, not an edit of its own: what was current on them stays current.
	if (areas && areas.revision !== was) for (const layer of made.layers) for (const reference of layer.dependsOn) if (reference.layerId === areas.id && reference.revision === was) reference.revision = areas.revision;
	made = placeInheritedAreas(made, inheritedAreas(parent, { ...fresh, anchors: taken })); const refs = fresh.anchors.map(anchor => anchor.ref);
	return { child: made, changed: new Set(mine.map(item => item.refId)).size, link: saved => setContinuity(parent, objectId, { ...establishContinuity(parent, objectId, saved, transform, refs), continuityRevision: record.continuityRevision }) };
}

export interface RouteSynchronization { parent: MapDocument; child: MapDocument; crossings: number; link: (saved: MapDocument) => MapDocument; }
/** Explicit route-only review/adoption on an already linked Country/Region pair, or a review on any pair whose parent hands down all its roads.
 * It extends that pair's existing feature refs and graph, without changing border or physical authority. */
export function planRouteSynchronization(parent: MapDocument, child: MapDocument, adopt: boolean, canProceed: () => boolean = () => true): RouteSynchronization {
    // Roads lead to places: a review of places is settled with the one of roads, where the ground agrees.
    const settled = child.generator.v2?.inherited && (child.scale === 'region' || contractOf(child.generator.v2.inherited) >= 2) && groundAgrees(continuityStatus(parent, child.generator.v2.inherited.parentObjectId, child)) ? planPlaceSynchronization(parent, child) : null;
    if (settled) { child = settled.child; parent = settled.link(child); }
    const held = child.generator.v2?.inherited, objectId = held?.parentObjectId, record = objectId ? continuityOf(parent, objectId) : null;
    if (JSON.stringify(parent.owner) !== JSON.stringify(child.owner) || (parent.scale !== 'country' && !(takesAllRoads(parent, contractOf(record)) && !adopt)) || child.scale !== 'region' && (adopt || contractOf(record) < 2 || child.scale === 'city') || !held || held.parentMapId !== parent.mapId || !record || record.mode !== 'linked'
        || held.continuityRevision !== record.continuityRevision || JSON.stringify(held.transform) !== JSON.stringify(record.transform)
        || JSON.stringify(mapExtent(child)) !== JSON.stringify(record.transform.childKm) || JSON.stringify(linkExtent(parent, record.transform)) !== JSON.stringify(record.transform.parentKm)
        || parent.childMaps.find(b => b.objectId === objectId)?.childMapId !== child.mapId || footprintHash(areaFootprint(parent, objectId!)?.polygons ?? []) !== record.footprintHash
        || footprintHash(held.footprint) !== footprintHash(transformFootprint(areaFootprint(parent, objectId!)!.polygons, record.transform)))
        throw new Error('Route continuity needs a current Country/Region territorial border. Sync or regenerate the border first.');
    // Under contract 2 places have a review of their own. What is left of it here is a place this map holds elsewhere by hand.
    const aside = (type: string) => contractOf(record) >= 2 && (isPlaceAnchor(type) || !!held.first && isSeaDepth(type)), expected = parentAnchors(parent, objectId!, record.transform, contractOf(record)).filter(a => !isRouteAnchor(a.ref.type) && !aside(a.ref.type));
    if (expected.some(a => !held.anchors.some(old => old.ref.id === a.ref.id && old.ref.hash === a.ref.hash))
        || held.anchors.some(a => !isRouteAnchor(a.ref.type) && !aside(a.ref.type) && !expected.some(now => now.ref.id === a.ref.id && now.ref.hash === a.ref.hash)))
        throw new Error('Physical geography needs review. Resolve it before synchronizing routes.');
    const beforeParent = structuredClone(parent), beforeChild = structuredClone(child), controls = { canProceed };
    // The ground's random streams read the revision, and a road is no input of the ground: under contract 2 it stays.
    const renewed = record.continuityRevision + (contractOf(record) >= 2 ? 0 : 1);
    let proposed = beforeParent, count = 0;
    if (adopt) {
        const candidates = regionRouteCandidates(child);
        if (!candidates.length)
            throw new Error('No primary Region route reaches its territorial border. Local roads and Trails stay on the Region.');
        const working = workingRoutes(proposed);
        proposed = working.document;
        // City endpoints are real child Locations, promoted by the existing city identity convention.
        // Country-inherited cities already name their Country object and are reused.
        const promoted = new Map<string, string>();
        for (const a of candidates)
            if (a.geometry.shape === 'point' && typeof a.attributes?.objectId === 'string') {
                const source = child.objects.find(o => o.id === a.attributes!.objectId);
                if (source?.kind !== 'city' || source.geometry?.type !== 'point')
                    continue;
                const handed = held.anchors.find(a => a.ref.type === 'location' && (a.objectId ?? `inherited-${a.ref.source.featureId}`) === source.id);
                const id = handed?.ref.source.featureId ?? `city-${child.mapId}-${source.id}`;
                if (!proposed.objects.some(o => o.id === id))
                    proposed.objects.push({ ...structuredClone(source), id, geometry: { type: 'point', point: toParent(record.transform, source.geometry.point) } });
                promoted.set(source.id, id);
            }
        const projected = raiseRoads(proposed, child, objectId!, record.transform, candidates).map(a => ({ ref: a.ref, geometry: a.geometry,
            ...(a.attributes ? { attributes: { ...a.attributes, ...(typeof a.attributes.objectId === 'string' && promoted.has(a.attributes.objectId) ? { objectId: promoted.get(a.attributes.objectId)! } : {}) } } : {}), ...(a.crossings ? { crossings: a.crossings } : {}) }));
        acceptRouteNetwork(proposed, working.graph, projected);
        count = candidates.filter(a => a.type === ROUTE_CROSSING).length;
        requireRouteCrossings(proposed, working.graph);
        const leftEmpty = new Set(routesLayer(parent)?.routes?.connections.filter(c => !c.edgeIds.length && !c.attempt).map(c => c.id));
        satisfyRequiredRoutes(proposed, working.graph, controls, undefined, new Set(working.graph.connections.filter(c => !leftEmpty.has(c.id)).map(c => c.id)));
        refreshRouteLoads(proposed, working.graph);
        // A protected Region's route projection follows its accepted source graph independently
        // of the physical projection the Country was generated around. Physical anchors stay fixed.
        const config = proposed.generator.v2!, block = config.protected?.find(b => b.childMapId === child.mapId && b.objectId === objectId);
        if (block) {
            const renewed = { ...block, anchors: [...block.anchors.filter(a => !isRouteAnchor(a.ref.type)), ...candidates.map(a => ({ ref: a.ref, geometry: a.geometry, ...(a.attributes ? { attributes: a.attributes } : {}), ...(a.crossings ? { crossings: a.crossings } : {}) }))] };
            renewed.projectionHash = projectionHash(renewed.childKm, renewed.footprint, renewed.anchors);
            restate(proposed, config, { ...config, protected: config.protected!.map(b => b === block ? renewed : b) });
        }
        validateRouteProposal(proposed);
    }
    const inherited = inheritedGeography(proposed, objectId!, record.transform, parentAnchors(proposed, objectId!, record.transform, contractOf(record)), renewed, contractOf(record));
    inherited.anchors = inherited.anchors.filter(anchor => !aside(anchor.ref.type) || held.anchors.some(a => a.ref.id === anchor.ref.id) || adopt && anchor.ref.source.featureId!.startsWith(`city-${child.mapId}-`));
    for (const anchor of inherited.anchors) {
        const old = held.anchors.find(a => a.ref.id === anchor.ref.id);
        if (old?.objectId)
            anchor.objectId = old.objectId;
    }
    if (adopt)
        for (const anchor of inherited.anchors)
            if (anchor.ref.type === 'location') {
                const source = child.objects.find(o => `city-${child.mapId}-${o.id}` === anchor.ref.source.featureId);
                if (source)
                    anchor.objectId = source.id;
            }
    if (held.latitude)
        inherited.latitude = [...held.latitude];
    restate(beforeChild, beforeChild.generator.v2!, { ...beforeChild.generator.v2!, inherited });
    const working = workingRoutes(beforeChild), previous = structuredClone(working.graph);
    // Missing gates lose cross-scale constraints during this explicit sync, retaining local geometry.
    for (const node of working.graph.nodes)
        if (node.lineage?.mapId === parent.mapId && !inherited.anchors.some(a => a.ref.id === node.lineage!.crossingId)) {
            delete node.lineage;
            delete node.crossing;
            node.role = node.objectId ? 'location' : 'waypoint';
        }
    const replaced = new Set<string>();
    if (!adopt) {
        const current = new Set(inherited.anchors.filter(a => a.ref.type === 'route-corridor').map(a => a.ref.id));
        // Lineage protects a received course from local regeneration, not from replacement by
        // its own source. Old generated copies must not accumulate after a Country reroll.
        for (const edge of working.graph.edges) if (edge.lineage?.mapId === parent.mapId && !current.has(edge.lineage.crossingId) && edge.origin === 'generated' && edge.placementState !== 'pinned') replaced.add(edge.id);
        working.graph.edges = working.graph.edges.filter(e => !replaced.has(e.id));
        working.graph.connections = working.graph.connections.filter(c => !(c.origin === 'generated' && c.policy === 'required' && c.id.startsWith(`rc-${parent.mapId}-route-corridor-`) && c.edgeIds.some(id => replaced.has(id))));
        const dependent = new Set(working.graph.connections.filter(c => c.edgeIds.some(id => replaced.has(id))).map(c => c.id));
        if (dependent.size) rebuildRouteConnections(working.document, working.graph, dependent, controls, undefined, previous);
    }
    if (!adopt && inherited.anchors.some(a => a.ref.type === 'route-corridor')) {
        // Replace the earlier automatic gate-only approximations with the accepted source corridors.
        // Authored/Blocked policies and paths shared by other intents remain authoritative.
        working.graph.connections = working.graph.connections.filter(c => !(c.id.startsWith('rc-pair-') && c.origin === 'generated' && c.policy === 'required'));
        const used = new Set(working.graph.connections.flatMap(c => c.edgeIds));
        working.graph.edges = working.graph.edges.filter(e => e.origin === 'authored' || e.placementState === 'pinned' || !!e.lineage || used.has(e.id));
    }
    acceptRouteCrossings(working.document, working.graph, adopt);
    if (!adopt)
        requireRouteCrossings(working.document, working.graph);
    const moved = new Set(working.graph.nodes.filter(n => previous.nodes.some(p => p.id === n.id && !samePoint(p.point, n.point))).map(n => n.id));
    const affected = new Set(working.graph.connections.filter(c => c.edgeIds.some(id => {
        const edge = working.graph.edges.find(e => e.id === id);
        return edge && !edge.lineage && edge.origin === 'generated' && edge.placementState !== 'pinned' && (moved.has(edge.from) || moved.has(edge.to));
    })).map(c => c.id));
    if (affected.size) rebuildRouteConnections(working.document, working.graph, affected, controls);
    if (!adopt) {
        const leftEmpty = new Set(previous.connections.filter(c => !c.edgeIds.length && !c.attempt).map(c => c.id));
        satisfyRequiredRoutes(working.document, working.graph, controls, undefined, new Set(working.graph.connections.filter(c => !leftEmpty.has(c.id)).map(c => c.id)));
    }
    refreshRouteLoads(working.document, working.graph, changedRouteUsage(previous, working.graph), previous);
    validateRouteProposal(working.document);
    if (!canProceed())
        throw new Error('Route continuity cancelled. Nothing was saved.');
    return { parent: proposed, child: working.document, crossings: count || inherited.anchors.filter(a => a.ref.type === ROUTE_CROSSING).length,
        link: saved => setContinuity(proposed, objectId!, { ...establishContinuity(proposed, objectId!, saved, record.transform, inherited.anchors.map(a => a.ref)), continuityRevision: renewed }) };
}

export const PROPAGATE_SCOPE = 'Only a linked Location moved on this map is carried up to the parent map. This map’s footprint, coast, relief, ranges, rivers and lakes are its parent area’s: they cannot be carried up without deforming one of the two maps, so they are changed on the parent map and taken here with Sync from parent. Everything else on this map is its own detail and is never shown on the parent.';
/** One linked Location the child moved, as it is carried up. */
export interface PropagatedPlace { parentObjectId: string; childObjectId: string; lorePath: string; point: MapPoint; }
/** A child's change of shared geography, as **Propagate to parent** saves it: the parent with each place at the same physical
 * spot, the child holding the renewed copy of what the parent hands down, and `link`, which writes the renewed record once
 * the child is saved. */
export interface Propagation { objectId: string; places: PropagatedPlace[]; parent: MapDocument; child: MapDocument; link: (parent: MapDocument, child: MapDocument) => MapDocument; }
/** What a top-down child can carry up to its parent area, or the reason nothing can be.
 *
 * Shared, parent-visible geography of a linked child is its footprint, its coast, relief, ranges, rivers and lakes, and the
 * Locations and areas the parent handed down. Of these only a handed-down point Location can go up without deforming either
 * map: it is one point of the parent at the same physical place, inside the same area. The rest is refused, in words:
 * - the footprint and the physical skeleton are the parent's coarser geography. A child draws them at finer resolution on
 *   its own mesh; written back they would have to be re-sampled onto parent cells, which moves the parent's coast and
 *   borders and, through them, every sibling. They change on the parent and come down with **Sync from parent**;
 * - a handed-down area is cells of the parent's mesh, and a child's reshaping of it does not fall on parent cells;
 * - a child the parent was generated around is taken by its parent's whole regeneration (**Take child's changes**);
 * - a link that needs review is synchronized first, so the carry starts from two maps that agree.
 * Local child detail (its own places, areas, rivers, terrain) never propagates. Pure; nothing is written here. */
export function planPropagation(parent: MapDocument, child: MapDocument): Propagation {
	const held = child.generator.v2?.inherited;
	if (!held || held.parentMapId !== parent.mapId) throw new Error('This map’s geography is not linked to this parent map.');
	const objectId = held.parentObjectId, binding = parent.childMaps.find(item => item.objectId === objectId), record = continuityOf(parent, objectId);
	if (binding?.childMapId !== child.mapId || record?.mode !== 'linked') throw new Error('This map’s geography is not linked to this parent map.');
	if (parent.generator.v2?.protected?.some(block => block.objectId === objectId && block.childMapId === child.mapId)) throw new Error('This map existed before its parent map, which was generated around it. Its changes are taken by the parent map: use Take child’s changes there. Nothing was changed.');
	if (continuityStatus(parent, objectId, child).state !== 'current') throw new Error('This link needs review. Use Sync from parent first, so both maps agree before anything is carried up. Nothing was changed.');
	const footprint = acceptedOutline(parent, objectId)?.polygons ?? areaFootprint(parent, objectId)!.polygons, within = (p: MapPoint) => footprint.some(area => inside(p, area.outer) && !area.holes.some(hole => inside(p, hole)));
	const next = structuredClone(parent), places: PropagatedPlace[] = [];
	for (const anchor of held.anchors) {
		const g = anchor.geometry; if (anchor.ref.type !== 'location' || g.shape !== 'point') continue;
		const source = next.objects.find(object => object.id === anchor.ref.source.featureId), own = child.objects.find(object => object.id === inheritedLocationId(anchor)), at = own?.geometry;
		// A place the child unplaced or removed is the child's own decision about its map; the parent keeps its place.
		if (!source?.lorePath || source.geometry?.type !== 'point' || own?.lorePath !== source.lorePath || at?.type !== 'point' || aligned(at.point, g.point)) continue;
		const point = toParent(held.transform, at.point).map(v => Math.max(0, Math.min(1, Math.round(v * 1e9) / 1e9 + 0))) as MapPoint;
		if (!within(point)) throw new Error(`${source.lorePath} was moved beyond the area this map shows. A place is carried up only inside its own area. Nothing was changed.`);
		source.geometry = { type: 'point', point }; source.placementState = 'pinned'; delete source.needsAttention;
		places.push({ parentObjectId: source.id, childObjectId: own.id, lorePath: source.lorePath, point });
	}
	if (!places.length) throw new Error(`Nothing to propagate. ${PROPAGATE_SCOPE}`);
	const anchors = parentAnchors(next, objectId, held.transform, contractOf(record)), inherited = inheritedGeography(next, objectId, held.transform, anchors, record.continuityRevision + 1, contractOf(record));
	for (const anchor of inherited.anchors) { const original = held.anchors.find(a => a.ref.id === anchor.ref.id); if (original?.objectId) anchor.objectId = original.objectId; }
	if (held.latitude) inherited.latitude = [held.latitude[0], held.latitude[1]];
	// Nothing but the moved places may differ: the skeleton the child was generated from is exactly what it was.
	const skeleton = (list: readonly { ref: { id: string; type: string; hash: string } }[]) => JSON.stringify(list.filter(item => item.ref.type !== 'location' && !(held.first && isSeaDepth(item.ref.type))).map(item => [item.ref.id, item.ref.hash]));
	if (inherited.footprintHash !== held.footprintHash || skeleton(inherited.anchors) !== skeleton(held.anchors)) throw new Error('This link needs review. Use Sync from parent first, so both maps agree before anything is carried up. Nothing was changed.');
	const renewed = structuredClone(child), config = renewed.generator.v2!;
	// The physical layers consume the skeleton, which is unchanged, so a layer that was current stays current.
	restate(renewed, config, { ...config, inherited });
	for (const place of places) {
		const handed = inherited.anchors.find(anchor => anchor.ref.id === `location-${place.parentObjectId}`), own = renewed.objects.find(object => object.id === place.childObjectId)!;
		if (handed?.geometry.shape === 'point') own.geometry = { type: 'point', point: [handed.geometry.point[0], handed.geometry.point[1]] };
	}
	const refs = anchors.map(anchor => anchor.ref);
	return { objectId, places, parent: next, child: renewed, link: (bound, saved) => setContinuity(bound, objectId, establishContinuity(bound, objectId, saved, held.transform, refs)) };
}

/** One link of a map, as the review list shows it: the map is the parent of `childMapId` through `objectId`, or the child of
 * `parentMapId`. Derived from the two accepted documents and written nowhere. */
export interface LinkReview { parentMapId: string; objectId: string; childMapId: string; side: 'parent' | 'child'; status: ContinuityStatus; /** The parent was generated around the child map. */ around: boolean; summary: string; }
export function linkReview(parentMapId: string, objectId: string, childMapId: string, side: LinkReview['side'], status: ContinuityStatus, around: boolean): LinkReview {
	return { parentMapId, objectId, childMapId, side, status, around, summary: continuitySummary(status, around) };
}
/** What the author can do about a link from the map they are on. Nothing here is offered implicitly: each is a button. */
export function linkActions(review: Pick<LinkReview, 'side' | 'status' | 'around'>): ('fit' | 'sync' | 'take' | 'propagate' | 'resize' | 'detach')[] {
	const state = review.status.state; if (state !== 'current' && state !== 'review') return [];
	const taken = review.status.reasons.some(item => item.reason === 'projection-changed'), out: ReturnType<typeof linkActions> = [];
	// A City map is anchored on its City's point: the whole map follows that point, so there is no border to fit and no place to carry up.
	const anchored = !!review.status.anchored;
	// The area on the parent decides a child's border, whichever map existed first: a child whose area was reshaped fits its
	// border to it and keeps the rest. A child generated from its area may also be rebuilt from it as a whole.
	if (review.side === 'child' && state === 'review' && !anchored && (!review.around && !groundAgrees(review.status) && !seaReviewOnly(review.status) || review.status.reasons.some(item => item.reason === 'footprint-changed'))) out.push('fit');
	// A child takes its parent area; a parent generated around a child takes that child. Neither is offered from the other map. Places alone (`planPlaceSynchronization`) come down to either.
	if (review.side === 'child' && state === 'review' && (groundAgrees(review.status) ? takesPlaces(review.status) : !review.around)) out.push('sync');
	if (review.side === 'parent' && review.around && !groundAgrees(review.status) && (taken || state === 'review')) out.push('take');
	if (review.side === 'child' && state === 'current' && !review.around && !anchored) out.push('propagate');
	// A City map's frame follows its accepted profile only when the author asks: a whole regeneration on another frame, from the City map's own side.
	if (review.side === 'child' && anchored) out.push('resize');
	out.push('detach'); return out;
}
