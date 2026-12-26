import type { MapDocument } from '../maps-model';
import type { AnchorSource, ContinuityTransform, InheritedGeography } from './maps-continuity';
import type { Domain } from './maps-region-v2';
import { areaPolygons } from './maps-v2-areas';
import type { EdgeBend } from './maps-v2-edge-field';
import { featureLabels, type PolygonArea } from './maps-v2-mesh';
import { bentWithin, frameBox, sound } from './maps-v2-outlines';
import { validAreas } from './maps-v2-validation';

/** The depth of the sea across a link of contract 2. A map draws its sea in bands by the distance to its land. A child sees only the land in its own frame,
 * so by itself it has deep sea along the straight edge of its frame, right beside a coast the parent shows. It is therefore handed the bands its parent
 * shows: they follow from all land there is, and two neighbours are told the same.
 *
 * They go down as finished areas through the parent's edge field, like the coast. The first, the whole frame, says that what neither of the
 * others covers is shallow: without it a child could not tell a shallow sea from a parent that says nothing. */
export const SEA_DEPTH = 'sea-depth';
const BANDS = ['ocean-shallow', 'ocean', 'ocean-deep'] as const;
/** Pieces a cell of such a line is bent in: half as many as a border, because no neighbour has to meet it point for point. */
const LINE_STEPS = 8;
const shown = new WeakMap<object, string[]>();
/** The band each cell of a map shows, read from its accepted Water layer: whatever contract, import or parent of its own it follows. */
function bandsOf(source: MapDocument, d: Domain): string[] {
	const features = source.layers.find(layer => layer.kind === 'water')!.features; let labels = shown.get(features);
	if (!labels || labels.length !== d.mask.length) { labels = featureLabels(d.mesh, features.filter(feature => feature.kind === 'ocean' || feature.kind === 'ocean-deep')); shown.set(features, labels); }
	return labels;
}
/** What a child's frame shows of its parent's sea; empty where it shows none. */
export function seaDepths(source: MapDocument, d: Domain, bend: EdgeBend, transform: ContinuityTransform): AnchorSource[] {
	const box = frameBox(transform), room = 2.5 / Math.sqrt(d.mask.length), beyond = new Set(d.outside ?? []);
	const seen = d.mesh.cells.flatMap((cell, i) => cell.some(([x, y]) => x >= box[0] - room && x <= box[2] + room && y >= box[1] - room && y <= box[3] + room) ? [i] : []); if (!seen.some(i => d.mask[i]! <= 0 && !beyond.has(i))) return [];
	const anchor = (band: typeof BANDS[number], polygons: PolygonArea[]): AnchorSource => ({ id: `sea-${band.slice(6) || 'open'}`, type: SEA_DEPTH, layerKind: 'water', geometry: { shape: 'area', polygons }, attributes: { band } }), labels = bandsOf(source, d);
	// Everything at least as deep, so that one line parts two bands and nothing is lost between them.
	return BANDS.flatMap((band, k) => { if (!k) return [anchor(band, [{ outer: [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]], holes: [] }])];
		const cells = seen.filter(i => BANDS.indexOf(labels[i] as typeof band) >= k), polygons = cells.length ? sound(bentWithin(bend, areaPolygons(d.mesh, cells), box, 1.5 / Math.sqrt(d.mask.length), LINE_STEPS)) : []; return validAreas(polygons) ? [anchor(band, polygons)] : []; });
}
/** The band of every cell as its parent shows it, or null where the parent says nothing of it: a map without one, an earlier link, a City or Village. */
export function handedSea(d: Domain, held: InheritedGeography | undefined): string[] | null {
	const given = held?.anchors.filter(anchor => anchor.ref.type === SEA_DEPTH) ?? []; if (!given.length) return null; const out = d.mask.map(() => 'ocean-shallow');
	for (const band of BANDS.slice(1)) for (const { geometry, attributes } of given) if (attributes?.band === band && geometry.shape === 'area')
		featureLabels(d.mesh, [{ id: band, kind: band, geometry: { type: 'multipolygon', polygons: geometry.polygons } }]).forEach((label, i) => { if (label) out[i] = band; });
	return out;
}
