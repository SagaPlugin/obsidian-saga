import { type ChildMapBinding, type MapDocument, type MapObject, type MapOwner, type MapScale } from './maps-model';
import { isImageMap, type MapRecord } from './image/maps-image-model';
/** The scales a child map of a map of this scale may have. The chain World → Continent → Country → Region is not mandatory:
 * a Continent also holds Regions directly, with no Country between. Only the explicit binding says which chain a map is in.
 * A Region also holds the City maps of the Cities placed on it; a City map holds no child maps. */
export function childScales(scale: MapScale): readonly MapScale[] { return scale === 'city' ? [] : scale === 'world' ? ['continent'] : scale === 'continent' ? ['country', 'region'] : scale === 'region' ? ['region', 'city'] : ['region']; }

/** `settlement` marks a Village map (a settlement-scale map holding a Village request), so Lore Kind can be checked against it.
 * `standalone` marks a settlement map generated without a Region (Step 7A), which holds no physical link to any map. */
export type HierarchyMap = Pick<MapDocument, 'mapId' | 'owner' | 'locationPath' | 'childMaps'> & { scale?: MapScale; source?: 'image'; settlement?: 'village'; standalone?: true; objects: { id: string; lorePath?: string; kind?: string; placed?: true }[] };
export interface ChildMapStatus {
	parentMapId: string; objectId: string; childMapId?: string; locationPath?: string; status: 'valid' | 'unbound' | 'repair'; reason?: string;
}
/** A document's bindings as navigation needs them. A continuity record stays in its document: summaries are not a second copy of it. */
export function childBindings(doc: Pick<MapDocument, 'childMaps'>): HierarchyMap['childMaps'] {
	return doc.childMaps.map(({ objectId, childMapId }) => ({ objectId, ...(childMapId === undefined ? {} : { childMapId }) }));
}
/** Small derived data only: parent object -> child map is the sole persisted authority. */
export function hierarchyMaps(documents: readonly MapRecord[]): HierarchyMap[] {
	return documents.map(doc => ({ mapId: doc.mapId, owner: { ...doc.owner }, locationPath: doc.locationPath, scale: doc.scale, ...(isImageMap(doc) ? { source: 'image' as const } : {}), ...((isImageMap(doc) ? doc.settlement === 'village' : doc.generator.v2?.village) ? { settlement: 'village' as const } : {}),
		...(!isImageMap(doc) && doc.generator.v2?.recipe.scale === 'city' && doc.generator.v2.recipe.local ? { standalone: true as const } : {}),
		objects: doc.objects.map(object => ({ id: object.id, lorePath: object.lorePath, kind: object.kind, ...(object.geometry ? { placed: true as const } : {}) })), childMaps: childBindings(doc) }));
}
export function inspectHierarchy(maps: readonly HierarchyMap[], owner: MapOwner, locationAvailable: (path: string) => boolean = () => true, locationKind?: (path: string) => string | null | undefined): ChildMapStatus[] {
	const byId = new Map(maps.map(map => [map.mapId, map]));
	const duplicateIds = new Set(maps.filter((map, index) => maps.findIndex(item => item.mapId === map.mapId) !== index).map(map => map.mapId));
	const sameOwner = (map: HierarchyMap) => map.owner.kind === owner.kind && map.owner.id === owner.id;
	const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
		if (from === to) return true; if (seen.has(from)) return false; seen.add(from);
		return byId.get(from)?.childMaps.some(binding => binding.childMapId && reaches(binding.childMapId, to, seen)) ?? false;
	};
	return maps.flatMap(parent => parent.childMaps.map(binding => {
		const object = parent.objects.find(item => item.id === binding.objectId), child = binding.childMapId ? byId.get(binding.childMapId) : undefined;
		const parentKind = locationKind?.(parent.locationPath), childKind = object?.lorePath ? locationKind?.(object.lorePath) : undefined;
		const result: ChildMapStatus = { parentMapId: parent.mapId, objectId: binding.objectId, childMapId: binding.childMapId, locationPath: object?.lorePath, status: 'unbound' };
		const reason = duplicateIds.has(parent.mapId) || (binding.childMapId && duplicateIds.has(binding.childMapId)) ? 'Map ID is duplicated. Repair the competing files before navigating.'
			: !/^[a-zA-Z0-9_-]+$/u.test(parent.mapId) || !/^[a-zA-Z0-9_-]+$/u.test(binding.objectId) || (binding.childMapId && !/^[a-zA-Z0-9_-]+$/u.test(binding.childMapId)) ? 'Map/object stable ID needs repair.'
			: !sameOwner(parent) ? 'Parent map owner does not match this scope.'
			: !object ? 'Parent object is missing. Unlink the surviving child binding or repair the map file.'
			: !object.lorePath ? 'Parent object has no Location Lore binding.'
			: !locationAvailable(parent.locationPath) || !locationAvailable(object.lorePath) ? 'Location Lore is missing or unresolved. Restore it or unlink the child association.'
			: !binding.childMapId ? undefined
			: !child ? 'Child map is missing or invalid. Restore it, explicitly bind an existing map, or unlink the child association.'
			: !sameOwner(child) ? 'Child map owner does not match this scope.'
			: child.locationPath !== object.lorePath ? 'Child map Location does not match the parent object’s Lore binding.'
			: !locationAvailable(child.locationPath) ? 'Child Location Lore is unresolved.'
			: parent.scale === 'region' && child.scale === 'city' && childKind !== undefined && childKind !== (child.settlement === 'village' ? 'Village' : 'City') ? 'Location kind no longer matches its bound map scale. Review Geography and the explicit binding.'
			: parent.scale === 'country' && child.scale === 'city' && child.standalone ? childKind !== undefined && childKind !== (child.settlement === 'village' ? 'Village' : 'City') || object.kind !== mapLocationKind(child) ? 'Location kind no longer matches its map. Review Geography.' : undefined
			: parent.scale && parent.scale !== 'region' && (!child.scale || !childScales(parent.scale).includes(child.scale) || object.kind !== child.scale) ? 'Parent area/child map scale mismatch. Repair the explicit binding.'
			: parent.scale && parent.scale !== 'region' && (parentKind !== undefined && parentKind?.toLowerCase() !== parent.scale || childKind !== undefined && childKind?.toLowerCase() !== child.scale) ? 'Location kind no longer matches its bound map scale. Review Geography and the explicit binding.'
			: reaches(child.mapId, parent.mapId) ? 'Map hierarchy cycle. Unlink or repair this association.' : undefined;
		if (reason) { result.status = 'repair'; result.reason = reason; }
		else if (binding.childMapId) result.status = 'valid';
		return result;
	}));
}
export function parentBindings(statuses: readonly ChildMapStatus[], childMapId: string): ChildMapStatus[] {
	return statuses.filter(binding => binding.childMapId === childMapId);
}
/** Navigation between a placed Location and its primary map where either is an image map, or the primary is a standalone settlement map, neither of which holds
 * a physical link: the map holding the Location opens the primary, and the primary leads back, just as a stored binding does. A standalone settlement is reached
 * from a Country as well as a Region, since placing it there claims no ground. These disposable references never become stored child bindings or physical continuity. */
export function mapNavigationStatuses(maps: readonly HierarchyMap[], owner: MapOwner, locationAvailable: (path: string) => boolean = () => true, locationKind?: (path: string) => string | null | undefined): ChildMapStatus[] {
	if (!maps.some(map => map.source === 'image' || map.standalone)) return inspectHierarchy(maps, owner, locationAvailable, locationKind);
	const key = (map: Pick<HierarchyMap, 'owner' | 'locationPath'>) => JSON.stringify([map.owner.kind, map.owner.id, map.locationPath]);
	const primaries = new Map<string, HierarchyMap | null>();
	for (const map of maps) { const id = key(map); primaries.set(id, primaries.has(id) ? null : map); }
	const navigation = maps.map(parent => {
		if (!parent.scale) return parent;
		const scales = childScales(parent.scale);
		const references = parent.objects.flatMap(object => {
			if (!object.placed || !object.lorePath || parent.childMaps.some(binding => binding.objectId === object.id)) return [];
			const primary = primaries.get(key({ owner: parent.owner, locationPath: object.lorePath }));
			const standalone = primary?.standalone && (parent.scale === 'region' || parent.scale === 'country');
			return primary && primary.mapId !== parent.mapId && primary.scale && (scales.includes(primary.scale) || standalone) && (parent.source === 'image' || primary.source === 'image' || standalone) ? [{ objectId: object.id, childMapId: primary.mapId }] : [];
		});
		return references.length ? { ...parent, childMaps: [...parent.childMaps, ...references] } : parent;
	});
	return inspectHierarchy(navigation, owner, locationAvailable, locationKind);
}
export function bindChildMap<T extends { objects: readonly Pick<MapObject, 'id' | 'lorePath'>[]; childMaps: ChildMapBinding[] }>(doc: T, objectId: string, childMapId: string): T {
	if (!doc.objects.some(object => object.id === objectId && object.lorePath)) throw new Error('Choose a stable object linked to Location Lore.');
	const next = structuredClone(doc), current = next.childMaps.find(binding => binding.objectId === objectId), same = current?.childMapId === childMapId;
	// Linked geography is broken only by an explicit detach. A record describes one child, so it follows only a rebind of that same child.
	if (current?.continuity?.mode === 'linked' && !same) throw new Error('This area’s geography is linked to its current child map. Detach geography before binding another map.');
	next.childMaps = [...next.childMaps.filter(binding => binding.objectId !== objectId), { objectId, childMapId, ...(same && current?.continuity ? { continuity: current.continuity } : {}), ...(same && current?.projection ? { projection: current.projection } : {}) }]; return next;
}
/** The Location kind a map stands for: its scale, except a Village map, which is settlement-scale but a Village. */
export function mapLocationKind(map: { scale?: MapScale; settlement?: 'village' }): string | undefined { return map.settlement === 'village' ? 'village' : map.scale; }
export function supportedChildGeneration(kind: string | number | null): boolean { return kind === 'Region' || kind === 'Country' || kind === 'Continent' || kind === 'City' || kind === 'Village'; }
