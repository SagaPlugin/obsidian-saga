import { isImageMap, type ImageMapDocument, type MapImageAsset, type MapRecord } from './maps-image-model';
import { CARTOGRAPHY_OVERLAYS, forestCartographySupported, type MapDocument } from '../maps-model';
import { IMPORTED_REFUSAL } from '../landscape/maps-v2-recipe';

/** Full owner relationships, including the reverse side, decide conversion safety.
 * Missing/malformed siblings are refused by storage before this audit is reached. */
export function imageConversionRefusal(selected: MapRecord, maps: readonly MapRecord[]): string | null {
	if (!isImageMap(selected) && selected.generator.v2?.imported) return IMPORTED_REFUSAL;
	return linkedGeographyRefusal(selected, maps);
}
/** What keeps a map's source or physical ground from being replaced: a parent or child that shares it. */
export function linkedGeographyRefusal(selected: MapRecord, maps: readonly MapRecord[]): string | null {
	if (!isImageMap(selected) && selected.generator.v2?.authoredBoundary) return 'This map has an authored boundary with a fixed size. Preserve that boundary before changing its source.';
	return physicalLinkRefusal(selected, maps);
}
/** A physical parent or child on either side: this map's own block, a block another map holds for it, or a binding. Unlike a source change, a fixed outline is no link. */
export function physicalLinkRefusal(selected: MapRecord, maps: readonly MapRecord[]): string | null {
	const id = selected.mapId;
	for (const map of maps) {
		if (!isImageMap(map)) {
			const v2 = map.generator.v2;
			if (map.mapId === id && (v2?.inherited || v2?.protected?.length) || v2?.inherited?.parentMapId === id || v2?.protected?.some(p => p.childMapId === id))
				return 'Detach and review physical geography on both maps before switching the map source.';
		}
		if (map.childMaps.some(b => (map.mapId === id || b.childMapId === id) && (b.continuity?.mode === 'linked' || b.projection)))
			return 'This map has physical parent/child geography. Use the existing detach/review actions before switching its source.';
	}
	return null;
}
export function imageMapProposal(before: MapRecord, asset: MapImageAsset, relink = false): ImageMapDocument {
	if (isImageMap(before)) {
		const next = structuredClone(before), identical = relink && before.image.sha256 === asset.sha256 && before.image.width === asset.width && before.image.height === asset.height;
		next.image = { ...asset, ...(identical ? { id: before.image.id } : {}) };
		if (!identical) delete next.calibration;
		return next;
	}
	return { version: 1, source: 'image', mapId: before.mapId, owner: { ...before.owner }, locationPath: before.locationPath, scale: before.scale, revision: before.revision,
		...(before.generator.v2?.village ? { settlement: 'village' as const } : {}), bounds: structuredClone(before.bounds), image: { ...asset }, layers: [],
		objects: before.objects.map(object => {
			const keepPoint = object.geometry?.type === 'point' && (object.placementState === 'pinned' || object.origin === 'authored' || !!object.lorePath);
			return { id: object.id, kind: object.kind, origin: object.origin, ...(object.icon ? { icon: object.icon } : {}), ...(object.lorePath ? { lorePath: object.lorePath } : {}),
				geometry: keepPoint ? structuredClone(object.geometry) : null, placementState: keepPoint ? 'pinned' as const : 'unplaced' as const,
				needsAttention: 'Review placement and alignment against the imported artwork.' };
		}), childMaps: before.childMaps.map(b => ({ objectId: b.objectId, ...(b.childMapId ? { childMapId: b.childMapId } : {}) })),
		views: before.views.map(v => ({ id: v.id, name: v.name, visibleLayers: ['pins', 'areas'] })) };
}
export function generatedMapProposal(before: ImageMapDocument, generated: MapDocument): MapDocument {
	if (before.scale !== generated.scale || before.locationPath !== generated.locationPath || before.owner.id !== generated.owner.id || before.owner.kind !== generated.owner.kind) throw new Error('Generated proposal has another map identity.');
	if (before.routes?.length) throw new Error('Remove image routes explicitly before generating geography. Existing Event assignments are preserved.');
	if (before.objects.some(o => o.areaRole && o.geometry)) throw new Error('Unplace image areas explicitly before generating a map; authored polygons cannot be fitted to terrain cells without changing shape.');
	const next = structuredClone(generated); next.mapId = before.mapId; next.revision = before.revision;
	next.objects = before.objects.map(o => { const copy = structuredClone(o); delete copy.areaRole; return copy; });
	next.childMaps = structuredClone(before.childMaps);
	next.views = before.views.map(v => ({ id: v.id, name: v.name, visibleLayers: [], ...(forestCartographySupported(next) ? { overlays: [...CARTOGRAPHY_OVERLAYS] } : {}) }));
	return next;
}
