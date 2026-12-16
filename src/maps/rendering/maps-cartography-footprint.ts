import { union } from 'polyclip-ts';
import type { MapDocument, MapPoint } from '../maps-model';
import { areasCurrent, areasLayer, areaPolygons } from '../landscape/maps-v2-areas';
import { inside, type PolygonArea, type SimulationMesh } from '../landscape/maps-v2-mesh';
import { cellLocator, type CellLocator } from './maps-v2-area-tools';

/** The combined artwork footprint of every placed semantic area with one `feature` classification, shared by the
 * Forest and Mountain cartography overlays. Overlaps are painted once; multipart shapes and holes keep exact canonical
 * coordinates in an even-odd clip. Composition-local: the existing presentation cache owns only the paint paths. */
export interface CartographyFootprint {
	readonly mesh: SimulationMesh; readonly extent: { widthKm: number; heightKm: number };
	/** Footprint cells on the current mesh; empty on a stale mesh, where `polygons` alone are authoritative. */
	readonly cells: ReadonlySet<number>; readonly current: boolean;
	readonly polygons: readonly PolygonArea[]; readonly clipShape: string;
	readonly locator: CellLocator | null;
	readonly inFootprint: (p: MapPoint) => boolean;
	/** Physical distance (km) from `point` to the union's outer edges and holes, at most `limit`. Internal cell edges
	 * and overlapping area boundaries never constrain artwork. */
	readonly clearance: (point: MapPoint, limit: number) => number;
}

export function cartographyFootprint(doc: MapDocument, feature: string, bucketKm: (extentMaxKm: number) => number): CartographyFootprint | null {
	const topology = areasLayer(doc), ids = new Set(doc.objects.filter(o => o.kind === 'natural-feature' && o.feature === feature && o.geometry?.type === 'multipolygon').map(o => o.id));
	const entries = topology?.areas.semantic.filter(a => ids.has(a.objectId)) ?? [];
	if (!entries.length) return null;
	const boundary = doc.layers.find(l => l.kind === 'boundary')?.simulation, extent = doc.generator.v2!.recipe.extent;
	if (boundary?.kind !== 'domain') return null;
	const current = areasCurrent(doc), cells = new Set(entries.flatMap(a => a.cells));
	let polygons: PolygonArea[];
	if (current) polygons = areaPolygons(boundary.mesh, [...cells].sort((a, b) => a - b));
	else {
		// A kept footprint on an earlier mesh is still the accepted artwork boundary. Never
		// reinterpret its old cell indexes on the replacement mesh or repair it for display.
		const parts = doc.objects.flatMap(o => ids.has(o.id) && o.geometry?.type === 'multipolygon' ? o.geometry.polygons : []);
		polygons = union(parts.map(p => [p.outer, ...p.holes])).map(r => ({ outer: r[0]!.slice(0, -1), holes: r.slice(1).map(h => h.slice(0, -1)) }));
	}
	// Authoritative clipping keeps every accepted coordinate; only decorative pen strokes round.
	const exactRing = (points: readonly MapPoint[]) => `M${points.map(p => p.join(',')).join('L')}Z`;
	const clipShape = polygons.map(p => exactRing(p.outer) + p.holes.map(exactRing).join('')).join('');
	if (!clipShape) return null;
	const locator = current ? cellLocator(boundary.mesh, extent.widthKm / extent.heightKm) : null;
	const inFootprint = (p: MapPoint) => locator ? cells.has(locator.at(p)) : polygons.some(a => inside(p, a.outer) && !a.holes.some(h => inside(p, h)));
	// Index only the union boundary, not internal cell edges. Scratch buckets die with this composition.
	type Edge = [MapPoint, MapPoint];
	const buckets = new Map<string, Edge[]>(), bucketSize = bucketKm(Math.max(extent.widthKm, extent.heightKm));
	const km = (p: MapPoint): MapPoint => [p[0] * extent.widthKm, p[1] * extent.heightKm];
	for (const polygon of polygons) for (const outline of [polygon.outer, ...polygon.holes]) outline.forEach((point, i) => {
		const a = km(point), b = km(outline[(i + 1) % outline.length]!), edge: Edge = [a, b];
		for (let y = Math.floor(Math.min(a[1], b[1]) / bucketSize); y <= Math.floor(Math.max(a[1], b[1]) / bucketSize); y++)
			for (let x = Math.floor(Math.min(a[0], b[0]) / bucketSize); x <= Math.floor(Math.max(a[0], b[0]) / bucketSize); x++) {
				const key = `${x}:${y}`, list = buckets.get(key); if (list) list.push(edge); else buckets.set(key, [edge]);
			}
	});
	const clearance = (point: MapPoint, limit: number) => {
		const p = km(point); let distance = limit;
		for (let y = Math.floor((p[1] - limit) / bucketSize); y <= Math.floor((p[1] + limit) / bucketSize); y++)
			for (let x = Math.floor((p[0] - limit) / bucketSize); x <= Math.floor((p[0] + limit) / bucketSize); x++)
				for (const [a, b] of buckets.get(`${x}:${y}`) ?? []) {
					const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
					const t = length2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)) : 0;
					distance = Math.min(distance, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
				}
		return distance;
	};
	return { mesh: boundary.mesh, extent, cells: current ? cells : new Set(), current, polygons, clipShape, locator, inFootprint, clearance };
}
