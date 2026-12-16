import type { MapDocument, MapScale } from '../maps-model';
import { isGeneratedMap, isImageMap, type MapRecord, type MapImageAsset } from '../image/maps-image-model';
import { isAtlasMap, type StoredMap, type AtlasLocation } from '../atlas/maps-atlas-model';
import { hierarchyMaps, type HierarchyMap } from '../maps-hierarchy';
import { geometryMarker, type SpatialMap } from '../rendering/maps-projection';
import { physicalLinks, type PhysicalLinks } from '../influence/maps-influence-eligibility';
import { linkFootprint, linkExtent, footprintHash } from '../landscape/maps-continuity';

export interface AtlasSummary { path: string; mapId: string; owner: MapDocument['owner']; revision: number; source: 'atlas'; locations: readonly Pick<AtlasLocation, 'id' | 'lorePath' | 'primary'>[]; placed: readonly string[]; }
export interface MapSummary {
	path: string;
	mapId: string;
	owner: MapDocument['owner'];
	locationPath: string;
	revision: number;
	scale: MapScale;
	source?: 'image';
	image?: MapImageAsset;
	hierarchy: HierarchyMap;
	spatial: SpatialMap;
	placements: readonly { mapId: string; locationPath: string; lorePath: string; state: string }[];
	links: PhysicalLinks;
}
export function summarize(snapshot: { path: string; document: MapRecord; stale: boolean }): MapSummary {
	if (snapshot.stale) throw new Error('Map changed during read. Reload and review.');
	const doc = snapshot.document, generator = isGeneratedMap(doc) ? doc.generator : undefined;
	return freezeRead({ path: snapshot.path, mapId: doc.mapId, owner: { ...doc.owner }, locationPath: doc.locationPath, revision: doc.revision, scale: doc.scale,
		...(isImageMap(doc) ? { source: 'image' as const, image: { ...doc.image } } : {}),
		hierarchy: hierarchyMaps([doc])[0]!, links: physicalLinks(doc),
		spatial: { mapId: doc.mapId, owner: { ...doc.owner }, locationPath: doc.locationPath, scale: doc.scale, ...(isImageMap(doc) ? { source: 'image' as const } : {}), ...(generator?.v2?.village || isImageMap(doc) && doc.settlement === 'village' ? { settlement: 'village' as const } : {}),
			childMaps: doc.childMaps.map(binding => {
				const held = binding.continuity, footprint = held?.mode === 'linked' && isGeneratedMap(doc) ? linkFootprint(doc, binding.objectId, held.transform) : null;
				const extent = footprint && held && isGeneratedMap(doc) ? linkExtent(doc, held.transform) : null;
				const current = held && footprint && extent && footprintHash(footprint) === held.footprintHash && extent.every((km, index) => Math.abs(km - held.transform.parentKm[index]!) <= 1e-6);
				return { objectId: binding.objectId, childMapId: binding.childMapId,
					...(current ? { frame: { transform: held.transform, footprintHash: held.footprintHash, continuityRevision: held.continuityRevision } } : {}) };
			}),
			...(generator?.v2?.inherited ? { frame: { parentMapId: generator.v2.inherited.parentMapId, parentObjectId: generator.v2.inherited.parentObjectId,
				transform: generator.v2.inherited.transform, footprintHash: generator.v2.inherited.footprintHash, continuityRevision: generator.v2.inherited.continuityRevision } } : {}),
			objects: doc.objects.map(object => ({ id: object.id, kind: object.kind, lorePath: object.lorePath, point: geometryMarker(object.geometry), ...(object.geometry?.type === 'multipolygon' ? { area: true } : {}) })) },
		placements: doc.objects.flatMap(object => object.lorePath ? [{ mapId: doc.mapId, locationPath: doc.locationPath, lorePath: object.lorePath, state: object.placementState }] : []) });
}

export function summarizeStored(snapshot: { path: string; document: StoredMap; stale: boolean }): MapSummary | AtlasSummary {
	if (!isAtlasMap(snapshot.document)) return summarize({ ...snapshot, document: snapshot.document });
	if (snapshot.stale) throw new Error('Map changed during read. Reload and review.');
	const doc = snapshot.document;
	return freezeRead({ path: snapshot.path, mapId: doc.mapId, owner: { ...doc.owner }, revision: doc.revision, source: 'atlas' as const,
		locations: doc.locations.map(({ id, lorePath, primary }) => ({ id, lorePath, primary })), placed: doc.locations.flatMap(item => item.focus ? [item.lorePath] : []) });
}

/** Map documents contain plain data. Freeze once at the read boundary, without walking unchanged geometry again. */
export function freezeRead<T extends object>(value: T): T {
	if (Object.isFrozen(value)) return value;
	const children: unknown[] = Object.values(value);
	for (const child of children) if (child !== null && typeof child === 'object') freezeRead(child);
	return Object.freeze(value);
}
