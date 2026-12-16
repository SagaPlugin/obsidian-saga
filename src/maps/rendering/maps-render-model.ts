import type { FabricRow } from '../city/rendering/maps-city-fabric';
import type { GroundRow } from '../city/rendering/maps-city-ground-art';
import type { MapDocument } from '../maps-model';
import { geometryPath } from '../landscape/maps-v2-validation';
import { regionV2Paths } from './maps-v2-presentation';
export { regionV2Paths };

/** Transient compound SVG paths, never another geometry authority. Hidden layers do no derivation work. */
export function countryPhysicalPaths(doc: MapDocument, visibleLayers: readonly string[]): { layer: string; kind: string; path: string }[] {
	const groups = new Map<string, { layer: string; kind: string; pieces: string[] }>();
	for (const layer of doc.layers) if (visibleLayers.includes(layer.id)) for (const feature of layer.features) {
		if (feature.geometry.type === 'point') continue;
		const key = `${layer.kind}:${feature.kind}`, group = groups.get(key) ?? { layer: layer.kind, kind: feature.kind, pieces: [] };
		group.pieces.push(geometryPath(feature.geometry)); groups.set(key, group);
	}
	return [...groups.values()].map(group => ({ layer: group.layer, kind: group.kind, path: group.pieces.join('') }));
}
/** `label` names a Region V2 semantic kind for its tooltip; large-scale V1 paths have none.
 * Region V2 only: `shaped` is the derived natural outline painted above the authoritative `path`
 * (alone, it is an unlabelled relief overlay), `clip` confines the path to the derived coastline
 * and `width` is a river reach's stroke width in map heights. */
export interface PhysicalPath { fillRule?: CanvasFillRule; layer: string; kind: string; path: string; label?: string; shaped?: string; clip?: boolean; width?: number;
	/** Procedural landscape paint profile. Travels with parent paths; independent of viewport zoom. */
	landscape?: 'region' | 'country' | 'continent' | 'world';
	/** A City's derived building fabric: one layer of one spatial chunk, drawn by the City tiles rather than as path data. */
	fabric?: FabricRow;
	/** A City's ground cartography: one chunk of its marks, drawn by the City tiles rather than as path data. */
	ground?: GroundRow;
	/** A City way's surface (Stage 4.5): its paving by the City's prosperity, drawn as a class beside its kind. */
	surface?: string; /** A City's way or wall: its width on the ground, in map heights, for a view that looks closer than the whole frame. */ near?: number;
	/** Derived semantic outline for decorative ink only; never a hit target. Shared by all marks of this kind. */
	clipShape?: string;
	/** City tiles only: the tile resolutions, in pixels per map height, from the first up to the second, at which this path draws. */
	range?: [number, number];
}
/** Coarse World rivers wait for detail zoom; field cells remain compound paths at every scale. */
export function largePhysicalPaths(doc: MapDocument, visibleLayers: readonly string[], zoom: number, overlays: readonly string[] = []): PhysicalPath[] {
	// Every V2 scale is drawn by the one V2 presentation; the V1 scales keep their compound cell paths.
	if (doc.generator.v2) return regionV2Paths(doc, visibleLayers, zoom, overlays);
	if (doc.scale === 'country') return countryPhysicalPaths(doc, visibleLayers);
	const projected = { ...doc, layers: doc.layers.map(layer => layer.kind === 'rivers' && doc.scale === 'world' && zoom < 2
		? { ...layer, features: layer.features.filter(feature => feature.geometry.type === 'polyline' && feature.geometry.points.length >= 4) } : layer) };
	const order = ['boundary', 'elevation', 'climate', 'terrain', 'water', 'rivers', 'routes'];
	return countryPhysicalPaths(projected, visibleLayers).sort((a, b) => order.indexOf(a.layer) - order.indexOf(b.layer));
}
