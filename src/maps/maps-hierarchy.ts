import { isEmptyLandscapeMap, isEmptySettlementMap, type ChildMapBinding, type MapDocument, type MapObject, type MapOwner, type MapScale } from './maps-model';
import { isImageMap, type MapRecord } from './image/maps-image-model';
import { isPlaceAnchor } from './landscape/maps-continuity';
import type { CityTheme } from './city/maps-city-profile';
import { CONTINUED_AREA, HANDED_AREA } from './landscape/maps-v2-areas';
/** The scales a child map of a map of this scale may have. The chain World → Continent → Country → Region is not mandatory:
 * a Continent also holds Regions directly, with no Country between. Only the explicit binding says which chain a map is in.
 * A Region also holds the City maps of the Cities placed on it; a City map holds no child maps. */
export function childScales(scale: MapScale): readonly MapScale[] { return scale === 'city' ? [] : scale === 'world' ? ['continent'] : scale === 'continent' ? ['country', 'region'] : scale === 'region' ? ['region', 'city'] : ['region']; }

/** `settlement` marks a Village map (a settlement-scale map holding a Village request), so Lore Kind can be checked against it.
 * `standalone` marks a settlement map generated without a Region (Step 7A), which holds no physical link to any map. */
export type HierarchyMap = Pick<MapDocument, 'mapId' | 'owner' | 'locationPath' | 'childMaps'> & { scale?: MapScale; source?: 'image'; settlement?: 'village'; standalone?: true; /** What a City is built as, where its author chose something other than European: its Region shows it in that theme's tones. */ theme?: CityTheme; /** No source chosen yet: generating a child map for its Location fills it. */ empty?: true; /** A linked map's places and areas, each with the object of its parent map it is the same place as. */ lineage?: { parentMapId: string; places: [own: string, parent: string][] }; objects: { id: string; lorePath?: string; kind?: string; /** What it stands for, and the map's own name for it: a place reads the same on every map (`placeTitleReader`). */ feature?: string; name?: string; placed?: true }[] };
export interface ChildMapStatus {
	parentMapId: string; objectId: string; childMapId?: string; locationPath?: string; status: 'valid' | 'unbound' | 'repair'; reason?: string;
}
/** A document's bindings as navigation needs them. A continuity record stays in its document: summaries are not a second copy of it. */
export function childBindings(doc: Pick<MapDocument, 'childMaps'>): HierarchyMap['childMaps'] {
	return doc.childMaps.map(({ objectId, childMapId }) => ({ objectId, ...(childMapId === undefined ? {} : { childMapId }) }));
}
/** Small derived data only: parent object -> child map is the sole persisted authority. */
export function hierarchyMaps(documents: readonly MapRecord[]): HierarchyMap[] {
	const lineage = (doc: MapRecord) => { const held = isImageMap(doc) ? undefined : doc.generator.v2?.inherited; if (isImageMap(doc) || !held) return {}; const present = new Set(doc.objects.map(object => object.id));
		const places = held.anchors.flatMap((anchor): [string, string][] => { const parent = isPlaceAnchor(anchor.ref.type) || anchor.ref.type === HANDED_AREA ? anchor.ref.source.featureId : undefined, own = anchor.objectId ?? `inherited-${parent}`; return parent && present.has(own) ? [[own, parent]] : []; }); return places.length || held.first ? { lineage: { parentMapId: held.parentMapId, places } } : {}; };
	return documents.map(doc => ({ mapId: doc.mapId, owner: { ...doc.owner }, locationPath: doc.locationPath, scale: doc.scale, ...(isImageMap(doc) ? { source: 'image' as const } : {}), ...((isImageMap(doc) ? doc.settlement === 'village' : doc.generator.v2?.village) ? { settlement: 'village' as const } : {}),
		...(!isImageMap(doc) && doc.generator.v2?.recipe.scale === 'city' && doc.generator.v2.recipe.local ? { standalone: true as const } : {}), ...(!isImageMap(doc) && doc.generator.v2?.settlement?.profile.theme ? { theme: doc.generator.v2.settlement.profile.theme } : {}), ...(isEmptyLandscapeMap(doc) || isEmptySettlementMap(doc) ? { empty: true as const } : {}), ...lineage(doc),
		objects: doc.objects.map(object => ({ id: object.id, lorePath: object.lorePath, kind: object.kind, ...('feature' in object && object.feature ? { feature: object.feature } : {}), ...('name' in object && object.name ? { name: object.name } : {}), ...(object.geometry ? { placed: true as const } : {}) })), childMaps: childBindings(doc) }));
}
/** One place as one of its maps shows it. */
export interface SharedPlace { map: HierarchyMap; object: HierarchyMap['objects'][number]; }
interface PlaceAt { mapId: string; objectId: string; }
/** Which object of which map is the same place as which. `above` is the one on the larger map of a linked pair. */
function placeLinks(maps: readonly HierarchyMap[]): { links: Map<string, Map<string, PlaceAt>>; above: Map<string, PlaceAt> } {
	const byId = new Map(maps.map(map => [map.mapId, map])), objects = new Map(maps.map(map => [map.mapId, new Set(map.objects.map(object => object.id))])), links = new Map<string, Map<string, PlaceAt>>(), above = new Map<string, PlaceAt>();
	const join = (from: PlaceAt, to: PlaceAt) => { const key = `${from.mapId}|${from.objectId}`, known = links.get(key) ?? new Map<string, PlaceAt>(); if (!known.has(to.mapId)) known.set(to.mapId, to); links.set(key, known); };
	for (const child of maps) {
		const parent = child.lineage && byId.get(child.lineage.parentMapId); if (!parent?.childMaps.some(binding => binding.childMapId === child.mapId)) continue;
		const continued = `${CONTINUED_AREA}${child.mapId}-`;
		for (const [own, larger] of [...child.lineage!.places, ...parent.objects.flatMap((object): [string, string][] => object.id.startsWith(continued) ? [[object.id.slice(continued.length), object.id]] : [])]) {
			if (!objects.get(child.mapId)!.has(own) || !objects.get(parent.mapId)!.has(larger)) continue;
			const here = { mapId: child.mapId, objectId: own }, there = { mapId: parent.mapId, objectId: larger }, key = `${here.mapId}|${own}`; join(here, there); join(there, here); if (!above.has(key)) above.set(key, there);
		}
	}
	return { links, above };
}
/** The same place on every map that shows it, asked by map and object: the one asked for first, then the others from the largest map down. It follows the accepted lineage alone, never names or positions:
 * what a linked map was handed, and the forests and ranges of a map that existed first which go on in its parent. Derived from the summaries and stored nowhere. */
export function sharedPlaceReader(maps: readonly HierarchyMap[]): (mapId: string, objectId: string) => SharedPlace[] {
	const byId = new Map(maps.map(map => [map.mapId, map])), objects = new Map(maps.map(map => [map.mapId, new Map(map.objects.map(object => [object.id, object]))])), { links } = placeLinks(maps);
	const order: readonly (MapScale | undefined)[] = ['world', 'continent', 'country', 'region', 'city'];
	return (mapId, objectId) => {
		const found = new Map([[mapId, objectId]]), queue = [{ mapId, objectId }];
		for (const at of queue) for (const next of links.get(`${at.mapId}|${at.objectId}`)?.values() ?? []) if (!found.has(next.mapId)) { found.set(next.mapId, next.objectId); queue.push(next); }
		const [first, ...others] = [...found].flatMap(([id, object]): SharedPlace[] => { const map = byId.get(id), own = objects.get(id)?.get(object); return map && own ? [{ map, object: own }] : []; });
		return first ? [first, ...others.sort((a, b) => order.indexOf(a.map.scale) - order.indexOf(b.map.scale) || a.map.locationPath.localeCompare(b.map.locationPath))] : [];
	};
}
/** What a place without a note on this map is called: the title of the note it has on another map, its own name, or the name another map gives it. Failing all of these, a kind and number, which a shared place takes from
 * the largest map that shows it, so that it reads the same on every one; a place of this map alone that would have the same number as a shared one takes the next free one. Undefined for an object it does not know. */
export function placeTitleReader(maps: readonly HierarchyMap[], read: { note: (lorePath: string) => string; kind: (kind: string) => string }): (mapId: string, objectId: string) => { title: string; named: boolean } | undefined {
	const places = sharedPlaceReader(maps), { above } = placeLinks(maps), byId = new Map(maps.map(map => [map.mapId, map])), numbered = new Map<string, Map<string, string>>();
	const numbers = (mapId: string): Map<string, string> => {
		const known = numbered.get(mapId); if (known) return known; const out = new Map<string, string>(); numbered.set(mapId, out); const objects = byId.get(mapId)?.objects ?? [];
		for (const object of objects) { const larger = above.get(`${mapId}|${object.id}`), title = larger && numbers(larger.mapId).get(larger.objectId); if (title) out.set(object.id, title); }
		const taken = new Set(out.values());
		objects.forEach((object, index) => { if (out.has(object.id)) return; const kind = read.kind(object.feature ?? object.kind ?? ''); let number = index + 1; while (taken.has(`${kind} ${number}`)) number += objects.length; out.set(object.id, `${kind} ${number}`); });
		return out;
	};
	return (mapId, objectId) => {
		const found = places(mapId, objectId); if (!found.length) return undefined;
		const note = found.find(place => place.object.lorePath)?.object.lorePath, name = note ? read.note(note) : found.find(place => place.object.name)?.object.name;
		return name ? { title: name, named: true } : { title: numbers(mapId).get(objectId)!, named: false };
	};
}
export function inspectHierarchy(maps: readonly HierarchyMap[], owner: MapOwner, locationAvailable: (path: string) => boolean = () => true, locationKind?: (path: string) => string | null | undefined, /** Bindings nobody stored (`mapNavigationStatuses`), as `map|object`: a settlement map is reached from any larger map that shows its place. */ references?: ReadonlySet<string>): ChildMapStatus[] {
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
			: child.scale === 'city' && parent.scale !== 'region' && (parent.scale === 'country' && child.standalone || references?.has(`${parent.mapId}|${binding.objectId}`)) ? childKind !== undefined && childKind !== (child.settlement === 'village' ? 'Village' : 'City') || !references?.has(`${parent.mapId}|${binding.objectId}`) && object.kind !== mapLocationKind(child) ? 'Location kind no longer matches its map. Review Geography.' : undefined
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
/** Navigation between a placed Location and its primary map where no binding is stored: either is an image map, or the primary is a settlement map. The map holding the Location opens the
 * primary, and the primary leads back, just as a stored binding does. A City or Village has one map whatever scale shows it: its ground belongs to the one Region that holds its binding, and every
 * Country, Continent and World with the same place refers to it. A standalone settlement needs no Region, since placing it claims no ground. The place is known by its Lore, whose Kind alone says what it is: a point placed by hand is a plain site on the map. Where a larger map
 * holds none, by the lineage that makes it the same object. These disposable references never become stored child bindings or physical continuity. */
export function mapNavigationStatuses(maps: readonly HierarchyMap[], owner: MapOwner, locationAvailable: (path: string) => boolean = () => true, locationKind?: (path: string) => string | null | undefined): ChildMapStatus[] {
	if (!maps.some(map => map.source === 'image' || map.scale === 'city')) return inspectHierarchy(maps, owner, locationAvailable, locationKind);
	const key = (map: Pick<HierarchyMap, 'owner' | 'locationPath'>) => JSON.stringify([map.owner.kind, map.owner.id, map.locationPath]);
	const primaries = new Map<string, HierarchyMap | null>(), bound = new Set(maps.flatMap(map => map.childMaps.map(binding => binding.childMapId))), made = new Set<string>();
	for (const map of maps) { const id = key(map); primaries.set(id, primaries.has(id) ? null : map); }
	// The Lore of a place that has none on this map, from the map below it that shows the same place.
	const below = new Map<string, { map: HierarchyMap; own: string }[]>(); for (const map of maps) for (const [own, parent] of map.lineage?.places ?? []) { const id = `${map.lineage!.parentMapId}|${parent}`; below.set(id, [...below.get(id) ?? [], { map, own }]); }
	const byMap = new Map<HierarchyMap, Map<string, HierarchyMap['objects'][number]>>(), objectOf = (map: HierarchyMap, id: string) => { let known = byMap.get(map); if (!known) byMap.set(map, known = new Map(map.objects.map(object => [object.id, object]))); return known.get(id); };
	const loreOf = (map: HierarchyMap, objectId: string, seen = new Set<string>()): string | undefined => { const id = `${map.mapId}|${objectId}`; if (seen.has(id)) return undefined; seen.add(id); return objectOf(map, objectId)?.lorePath ?? below.get(id)?.map(item => loreOf(item.map, item.own, seen)).find(Boolean); };
	const navigation = maps.map(parent => {
		if (!parent.scale) return parent;
		const scales = childScales(parent.scale), named = new Map<string, string>();
		const references = parent.objects.flatMap(object => {
			if (!object.placed || parent.childMaps.some(binding => binding.objectId === object.id)) return [];
			const lorePath = object.lorePath ?? loreOf(parent, object.id), primary = lorePath ? primaries.get(key({ owner: parent.owner, locationPath: lorePath })) : undefined; if (!lorePath || !primary?.scale || primary.mapId === parent.mapId) return [];
			// A generated settlement map that no Region holds is an independent map: it is bound by hand, as before.
			const settlement = primary.scale === 'city' && parent.scale !== 'city' && (primary.source === 'image' || primary.standalone || bound.has(primary.mapId))
				&& (parent.scale === 'region' || [undefined, primary.settlement === 'village' ? 'Village' : 'City'].includes(locationKind?.(lorePath) ?? undefined));
			if (!settlement && !(object.lorePath && scales.includes(primary.scale) && (parent.source === 'image' || primary.source === 'image'))) return [];
			if (!object.lorePath) named.set(object.id, lorePath); if (settlement) made.add(`${parent.mapId}|${object.id}`); return [{ objectId: object.id, childMapId: primary.mapId }];
		});
		return references.length ? { ...parent, ...(named.size ? { objects: parent.objects.map(object => named.has(object.id) ? { ...object, lorePath: named.get(object.id)! } : object) } : {}), childMaps: [...parent.childMaps, ...references] } : parent;
	});
	return inspectHierarchy(navigation, owner, locationAvailable, locationKind, made);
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
/** Whether the Location's existing map is an empty one its child map is generated into, rather than a map to bind. */
export function fillsEmptyMap(map: Pick<HierarchyMap, 'empty' | 'scale' | 'settlement'>, kind: string): boolean { return !!map.empty && mapLocationKind(map) === kind.toLowerCase(); }
export function supportedChildGeneration(kind: string | number | null): boolean { return kind === 'Region' || kind === 'Country' || kind === 'Continent' || kind === 'City' || kind === 'Village'; }
