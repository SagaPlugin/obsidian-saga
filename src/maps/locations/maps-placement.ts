import { type MapDocument, type MapGeometry, type MapObject, type MapPoint, type PlacementState, validGeometry, areaKind } from '../maps-model';
import { assignArea, unplaceArea } from '../landscape/maps-subdivisions';
import { areaRole, areasCurrent, completeDivision, editAreas, reassignArea, releaseArea } from '../landscape/maps-v2-areas';
import { releaseRouteLocation } from '../routes/maps-route-updates';
import { connectedLocationIds, looseConnectedIds } from '../landscape/maps-continuity';
import { isImageMap, type MapRecord } from '../image/maps-image-model';
/** Removal is a map edit only. Lore, child maps and inherited identities require their explicit
 * release actions first; the same check runs again inside the guarded write proposal. */
export function mapObjectRemovalReason(doc: MapRecord, objectId: string): string | undefined {
	const object = doc.objects.find(o => o.id === objectId);
	if (!object) return 'This row comes from Lore; manage its parent link in Lore first.';
	if (!isImageMap(doc)) {
		if (doc.generator.v2?.inherited?.anchors.some(anchor => anchor.ref.type === 'location' && `inherited-${anchor.ref.source.featureId}` === objectId)) return 'Detach inherited geography before removing this inherited Location.';
		// A place only this map's generator put here is this map's to remove. Its child maps are asked to drop it as well.
		if (connectedLocationIds(doc).has(objectId) && !looseConnectedIds(doc).has(objectId)) return 'Detach geography before removing this cross-scale Location.';
		if (doc.generator.v2?.protected?.some(block => block.objectId === objectId)) return 'Detach linked geography before removing this area.';
	}
	if (object.placementState === 'pinned') return 'Unplace and unlink this pinned Location before removing it.';
	if (object.lorePath || doc.childMaps.some(binding => binding.objectId === objectId)) return 'Unplace and unlink this Location and its child map before removing it.';
	return undefined;
}
/** Mutates only an operation-private document; canonical area release and route graph proposals
 * remain the authorities, and the caller accepts through MapsStorage's normal guarded save. */
export function removeMapObject(doc: MapRecord, objectId: string, removing?: ReadonlySet<string>): void {
	const reason = mapObjectRemovalReason(doc, objectId); if (reason) throw new Error(reason);
	if (isImageMap(doc)) { doc.objects = doc.objects.filter(object => object.id !== objectId); for(const route of doc.routes??[]){if(route.fromObject===objectId)delete route.fromObject;if(route.toObject===objectId)delete route.toObject;} return; }
	Object.assign(doc, releaseRouteLocation(doc, objectId));
	const role = areaRole(doc, objectId), partition = doc.layers.some(l => l.partition?.areas.some(area => area.objectId === objectId));
	if (role) editAreas(doc, () => releaseArea(doc, objectId, true, removing));
	else {
		if (partition) unplaceArea(doc, objectId);
		doc.objects = doc.objects.filter(o => o.id !== objectId);
	}
	const producer = !role && !partition ? doc.layers.find(l => l.kind === 'settlements') : undefined; if (producer) producer.revision++;
}
/** Preflight the entire selection before any neighbouring area is enlarged and pinned. Selected
 * areas cannot inherit land from one another: each is being removed by this one proposal. */
export function removeMapObjects(doc: MapRecord, objectIds: readonly string[]): void {
	const removing = new Set(objectIds);
	for (const id of removing) { const reason = mapObjectRemovalReason(doc, id); if (reason) throw new Error(reason); }
	for (const id of removing) removeMapObject(doc, id, removing);
}
export function mapObjectUnplaceReason(doc: MapRecord, objectId: string): string | undefined {
	const object = doc.objects.find(o => o.id === objectId);
	if (!object?.geometry) return 'This Location has no placement on this map.';
	if (!isImageMap(doc)) {
		if (doc.generator.v2?.inherited?.anchors.some(anchor => anchor.ref.type === 'location' && `inherited-${anchor.ref.source.featureId}` === objectId)
			|| connectedLocationIds(doc).has(objectId) && !looseConnectedIds(doc).has(objectId) || doc.generator.v2?.protected?.some(block => block.objectId === objectId)) return 'Detach linked geography before unplacing this Location.';
		if (areaRole(doc, objectId) === 'administrative' && completeDivision(doc) && !object.lorePath
			&& !doc.childMaps.some(binding => binding.objectId === objectId) && object.placementState !== 'pinned') return 'Remove this generated area or edit its boundary; unplacing it would only replace it with another generated area.';
	}
	return undefined;
}
/** Same canonical area release and point edit for individual and selected-row operations.
 * Identity, Lore and child-map bindings remain; storage validates the complete guarded proposal. */
export function unplaceMapObject(doc: MapRecord, objectId: string): void {
	const reason = mapObjectUnplaceReason(doc, objectId); if (reason) throw new Error(reason);
	const object = doc.objects.find(o => o.id === objectId)!;
	if (isImageMap(doc)) { if (object.areaRole) { releaseArea(doc, objectId); return; } }
	else if (areaRole(doc, objectId)) { editAreas(doc, () => releaseArea(doc, objectId)); return; }
	else if (object.kind === areaKind(doc.scale) && object.geometry?.type === 'polygon') { unplaceArea(doc, objectId); return; }
	object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention;
}
export type PointContainment = 'outside' | 'inside' | 'border';
/** A manual point edit always pins. Linked edits must use MapsLoreService's parent transaction. */
export function moveUnlinkedPoint(doc: Pick<MapDocument, 'objects'>, id: string, point: MapPoint): void {
	const object = doc.objects.find(item => item.id === id);
	if (!object || object.lorePath || (object.geometry && object.geometry.type !== 'point')) throw new Error('Choose an unlinked point feature.');
	if (!validGeometry({ type: 'point', point })) throw new Error('Place the point inside the map bounds.');
	object.geometry = { type: 'point', point: [...point] }; object.placementState = 'pinned'; delete object.needsAttention;
}
export function pointInPolygon(point: MapPoint, polygon: readonly MapPoint[]): PointContainment {
	let inside = false; const [x, y] = point;
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const [ax, ay] = polygon[j]!, [bx, by] = polygon[i]!;
		const cross = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
		if (Math.abs(cross) < 1e-10 && x >= Math.min(ax, bx) - 1e-10 && x <= Math.max(ax, bx) + 1e-10 && y >= Math.min(ay, by) - 1e-10 && y <= Math.max(ay, by) + 1e-10) return 'border';
		if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
	} return inside ? 'inside' : 'outside';
}
/** One outer ring of a linked Location's area. `holes` are parts of that ring the area does not cover. */
export interface ContainingLocation { path: string; points: readonly MapPoint[]; holes?: readonly (readonly MapPoint[])[]; }
function containment(point: MapPoint, polygon: ContainingLocation): PointContainment {
	const outer = pointInPolygon(point, polygon.points); if (outer !== 'inside') return outer;
	const holes = (polygon.holes ?? []).map(hole => pointInPolygon(point, hole));
	return holes.includes('border') ? 'border' : holes.includes('inside') ? 'outside' : 'inside';
}
function strictlyContained(inner: readonly MapPoint[], outer: readonly MapPoint[]): boolean {
	if (!inner.every(vertex => pointInPolygon(vertex, outer) === 'inside')) return false;
	const orientation = (a: MapPoint, b: MapPoint, c: MapPoint) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
	for (let i = 0; i < inner.length; i++) for (let j = 0; j < outer.length; j++) {
		const a = inner[i]!, b = inner[(i + 1) % inner.length]!, c = outer[j]!, d = outer[(j + 1) % outer.length]!;
		if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0])
			|| Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue;
		if (orientation(a, b, c) * orientation(a, b, d) <= 0 && orientation(c, d, a) * orientation(c, d, b) <= 0) return false;
	}
	return true;
}
export function proposeMapParent(point: MapPoint, polygons: readonly ContainingLocation[], ownerPath: string): { status: 'ready'; path: string } | { status: 'choice'; paths: string[]; reason: string } {
	const containers = polygons.map(polygon => ({ polygon, state: containment(point, polygon) })).filter(item => item.state !== 'outside');
	if (containers.some(item => item.state === 'border')) return { status: 'choice', paths: [...new Set([...containers.map(item => item.polygon.path), ownerPath])], reason: 'This point lies on a Location boundary. Choose its parent.' };
	if (!containers.length) return { status: 'ready', path: ownerPath };
	const deepest = containers.filter(item => containers.every(other => other === item || strictlyContained(item.polygon.points, other.polygon.points)));
	if (deepest.length === 1) return { status: 'ready', path: deepest[0]!.polygon.path };
	return { status: 'choice', paths: containers.map(item => item.polygon.path), reason: 'Containing Locations overlap or have equal depth. Choose the parent explicitly.' };
}

/** Geometry/protection changes stay separate from Lore binding and semantic parent facts. */
export function placeMapObject<D extends Pick<MapDocument, 'objects'>>(doc: D, id: string, lorePath: string, point: MapPoint | null, state: PlacementState, kind = 'site'): D {
	if ((state === 'unplaced') !== (point === null) || (point && !validGeometry({ type: 'point', point }))) throw new Error('Invalid placement state/coordinates.');
	if (doc.objects.some(object => object.lorePath === lorePath && object.id !== id)) throw new Error('This Location already has another placement on this map. Review before replacing it.');
	const next = structuredClone(doc), existing = next.objects.find(object => object.id === id);
	const object: MapObject = { ...(existing ?? { id, kind, origin: state === 'generated' ? 'generated' : 'authored' }), lorePath,
		geometry: point ? { type: 'point', point: [...point] } : null, placementState: state };
	if (state === 'generated') object.origin = 'generated';
	delete object.needsAttention;
	next.objects = existing ? next.objects.map(item => item.id === id ? object : item) : [...next.objects, object]; return next;
}
/** Area linking changes only the existing partition object's binding/protection, never its cell ownership. */
export function placeMapArea(doc: MapDocument, id: string, lorePath: string, geometry: MapGeometry, state: 'generated' | 'pinned'): MapDocument {
	const existing = doc.objects.find(object => object.id === id);
	if (doc.generator.v2) {
		// A V2 area is whatever the area topology lists; binding Lore never touches its cells or outline.
		if (!existing || !areaRole(doc, id) || !areasCurrent(doc) || geometry.type !== 'multipolygon' || JSON.stringify(existing.geometry) !== JSON.stringify(geometry)) throw new Error('Choose a current area of this map.');
		const other = doc.objects.find(object => object.lorePath === lorePath && object.id !== id);
		if (other?.geometry) throw new Error('This Location already has another map placement. Unplace or unlink deliberately first.');
		const next = structuredClone(doc); if (other) editAreas(next, () => reassignArea(next, id, other.id));
		const object = next.objects.find(item => item.id === (other?.id ?? id))!; object.lorePath = lorePath; object.placementState = state; delete object.needsAttention; return next;
	}
	if (!areaKind(doc.scale) || existing?.kind !== areaKind(doc.scale) || geometry.type !== 'polygon'
		|| !doc.layers.find(layer => layer.kind === 'subdivisions')?.partition?.areas.some(area => area.objectId === id)
		|| JSON.stringify(existing.geometry) !== JSON.stringify(geometry)) throw new Error('Choose a current topology-backed child area.');
	const duplicate = doc.objects.find(object => object.lorePath === lorePath && object.id !== id);
	if (duplicate && (duplicate.geometry || duplicate.kind !== areaKind(doc.scale))) throw new Error('This Location already has another map placement. Unplace or unlink deliberately first.');
	const next = structuredClone(doc); if (duplicate) assignArea(next, id, duplicate.id);
	const object = next.objects.find(item => item.id === (duplicate?.id ?? id))!; object.lorePath = lorePath; object.placementState = state; delete object.needsAttention; return next;
}

export function compatibleLocationKinds(child: string | number | null, parent: string | number | null): boolean {
	if (child === null || parent === null) return true;
	const levels: Record<string, number> = { World: 0, Continent: 1, Country: 2, Region: 3, City: 4, Village: 4, 'Natural feature': 5, Site: 5 };
	return typeof child === 'string' && typeof parent === 'string' && levels[child] !== undefined && levels[parent] !== undefined
		&& (levels[child] > levels[parent] || (child === 'Region' && parent === 'Region'));
}
