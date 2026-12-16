import type { MapDocument, MapPoint } from '../maps-model';
import { digest, toParent } from '../landscape/maps-continuity';
import { signedArea, type PolygonArea } from '../landscape/maps-v2-mesh';
import { validAreas } from '../landscape/maps-v2-validation';
import { villageLayer, VILLAGE_LANDMARKS, type VillageArea } from './maps-village';

/** What a Region shows of a Village that has a map of its own: the village's cleared ground (fields,
 * commons, holdings and the ways among them), the built ground of its nucleus and outlying farmsteads, its own streets and
 * lanes and its landmarks, simplified and stated in the **Region map's own coordinates**. It is held on the Region's
 * existing binding of that Village (`ChildMapBinding.projection`), beside the continuity record, and is derived from the
 * accepted Village map: no authority, no cell, no object, bounded (`VILLAGE_PROJECTION_BYTES`) whatever the village.
 * Village-owned approach alignments are included; unchanged inherited pieces are not repeated.
 * Field tracks are below a Region's scale. It is not City's urban schema. */
export interface VillageProjection {
	kind: 'village'; version: 1; hash: string;
	/** The cleared ground, at most four parts. */ open: PolygonArea[];
	/** The built ground of the nucleus and outlying farmsteads. */ built: PolygonArea[];
	/** The village's own streets and lanes, longest first. */ ways: MapPoint[][];
	landmarks: { id: string; kind: typeof VILLAGE_LANDMARKS[number]; point: MapPoint }[];
}
export const VILLAGE_PROJECTION_BYTES = 12 * 1024;
const MOST = { open: 4, openPoints: 72, holes: 6, hole: 24, built: 6, builtPoints: 48, ways: 16, way: 14, landmarks: 6 } as const;
const HASH = /^vp1-[0-9a-f]{16}$/u, LANDMARK = /^vk-[1-9]\d*$/u;
type Body = Omit<VillageProjection, 'kind' | 'version' | 'hash'>;
const content = (p: Body) => JSON.stringify([p.open.map(a => [a.outer, a.holes]), p.built.map(a => [a.outer, a.holes]), p.ways, p.landmarks.map(l => [l.id, l.kind, l.point])]);
const stored = (body: Body): VillageProjection => ({ kind: 'village', version: 1, hash: `vp1-${digest(content(body))}`, ...body });

/** Douglas–Peucker on an open line of metre points. */
function thin(points: readonly MapPoint[], tolerance: number): MapPoint[] {
	if (points.length < 3) return points.map(p => [p[0], p[1]]);
	const keep = new Uint8Array(points.length), spans: [number, number][] = [[0, points.length - 1]]; keep[0] = keep[points.length - 1] = 1;
	while (spans.length) {
		const [from, to] = spans.pop()!, a = points[from]!, b = points[to]!, dx = b[0] - a[0], dy = b[1] - a[1], long = dx * dx + dy * dy; let far = -1, most = tolerance;
		for (let i = from + 1; i < to; i++) { const p = points[i]!, t = long ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / long)) : 0, d = Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); if (d > most) { most = d; far = i; } }
		if (far > 0) { keep[far] = 1; spans.push([from, far], [far, to]); }
	}
	return points.filter((_, i) => keep[i]).map(p => [p[0], p[1]]);
}
const thinRing = (ring: readonly MapPoint[], most: number): MapPoint[] => {
	let far = 0, d = -1; ring.forEach((p, i) => { const e = Math.hypot(p[0] - ring[0]![0], p[1] - ring[0]![1]); if (e > d) { d = e; far = i; } });
	for (let tolerance = 2; tolerance < 2000; tolerance *= 1.4) {
		const out = far ? [...thin(ring.slice(0, far + 1), tolerance).slice(0, -1), ...thin([...ring.slice(far), ring[0]!], tolerance).slice(0, -1)] : ring.slice(0, most).map(p => [p[0], p[1]] as MapPoint);
		if (out.length <= most) return out;
	}
	return [];
};
/** Convex hull: the fallback outline where thinning a ring could make it cross itself. */
function hull(points: readonly MapPoint[]): MapPoint[] {
	const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]), cross = (o: MapPoint, a: MapPoint, b: MapPoint) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lower: MapPoint[] = [], upper: MapPoint[] = [];
	for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop(); lower.push(q); }
	for (const q of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop(); upper.push(q); }
	return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The projection of an accepted, linked Village map onto its Region, or null for a map that has none. A pure function of
 * the Village layer and the link's transform. */
export function villageProjection(child: MapDocument): VillageProjection | null {
	const t = child.generator.v2?.inherited?.transform, layer = villageLayer(child);
	if (child.scale !== 'city' || !t || !layer) return null;
	const [W, H] = layer.frame, onParent = (p: Readonly<MapPoint>): MapPoint => toParent(t, [Math.max(0, Math.min(1, p[0] / W)), Math.max(0, Math.min(1, p[1] / H))]).map(v => Math.round(Math.max(0, Math.min(1, v)) * 1e6) / 1e6) as MapPoint;
	const placed = (ring: readonly MapPoint[]) => { const out: MapPoint[] = []; for (const p of ring) { const q = onParent(p); const last = out[out.length - 1]; if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q); } if (out.length > 1 && out[0]![0] === out[out.length - 1]![0] && out[0]![1] === out[out.length - 1]![1]) out.pop(); return out; };
	const size = (a: VillageArea) => Math.abs(signedArea(a.outer)) - a.holes.reduce((s, h) => s + Math.abs(signedArea(h)), 0);
	const areas = (list: readonly VillageArea[], parts: number, points: number, holes: boolean): PolygonArea[] => {
		const chosen = [...list].sort((a, b) => size(b) - size(a)).slice(0, parts), out: PolygonArea[] = [];
		for (const a of chosen) {
			const outer = placed(thinRing(a.outer, points)), kept = holes ? [...a.holes].sort((x, y) => Math.abs(signedArea(y)) - Math.abs(signedArea(x))).slice(0, MOST.holes).map(h => placed(thinRing(h, MOST.hole))).filter(h => h.length >= 3) : [];
			let area: PolygonArea = { outer, holes: kept };
			if (outer.length < 3 || !validAreas([area])) area = { outer: placed(hull(a.outer)), holes: [] };
			if (area.outer.length >= 3 && validAreas([...out, area])) out.push(area);
		}
		return out;
	};
	const S = layer.structure;
	const open = areas(S.landUse.filter(u => u.use === 'open').flatMap(u => u.areas), MOST.open, MOST.openPoints, true);
	const built = areas(S.clusters.flatMap(c => c.outline), MOST.built, MOST.builtPoints, false);
	const length = (points: readonly MapPoint[]) => points.reduce((s, p, i) => i ? s + Math.hypot(p[0] - points[i - 1]![0], p[1] - points[i - 1]![1]) : 0, 0);
	const ways = S.routes.filter(r => r.class === 'street' || r.class === 'lane' || r.local).sort((a, b) => length(b.points) - length(a.points)).slice(0, MOST.ways)
		.map(r => { let line = r.points; for (let tolerance = 1; line.length > MOST.way && tolerance < 500; tolerance *= 1.5) line = thin(r.points, tolerance); return placed(line); }).filter(line => line.length >= 2);
	const landmarks = S.landmarks.slice(0, MOST.landmarks).map(l => ({ id: l.id, kind: l.kind, point: onParent(l.point) }));
	const body: Body = { open, built, ways, landmarks };
	while (JSON.stringify(stored(body)).length > VILLAGE_PROJECTION_BYTES && body.ways.length) body.ways.pop();
	if (JSON.stringify(stored(body)).length > VILLAGE_PROJECTION_BYTES) throw new Error('Village projection exceeds its 12 KB bound. No map was changed.');
	return stored(body);
}

/** Strict load boundary of a Village projection: exact fields, bounded sizes, valid geometry inside the map, and a hash that
 * is the hash of what it holds. Nothing is repaired. */
export function validateVillageProjection(binding: Record<string, unknown>, scale: unknown): void {
	const fail = (message: string): never => { throw new Error(`Map needs repair: Village projection ${message}`); }, p = binding.projection as Record<string, unknown>;
	const point = (v: unknown): v is MapPoint => Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1);
	if (scale !== 'region' || typeof binding.childMapId !== 'string') fail('belongs to a Village bound to a Region map.');
	if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).sort().join() !== 'built,hash,kind,landmarks,open,version,ways' || p.kind !== 'village' || p.version !== 1 || typeof p.hash !== 'string' || !HASH.test(p.hash)) fail('has an unsupported shape.');
	const value = p as unknown as VillageProjection;
	if (JSON.stringify(value).length > VILLAGE_PROJECTION_BYTES) fail('is larger than a projection may be.');
	const bounded = (list: unknown, parts: number, points: number) => Array.isArray(list) && list.length <= parts && (!list.length || validAreas(list)) && (list as PolygonArea[]).every(a => a.outer.length <= points && a.holes.length <= MOST.holes && a.holes.every(h => h.length <= MOST.hole));
	if (!bounded(value.open, MOST.open, MOST.openPoints) || !bounded(value.built, MOST.built, MOST.builtPoints)) fail('has an invalid outline.');
	if (!Array.isArray(value.ways) || value.ways.length > MOST.ways || !value.ways.every(line => Array.isArray(line) && line.length >= 2 && line.length <= MOST.way && line.every(point))) fail('has invalid ways.');
	if (!Array.isArray(value.landmarks) || value.landmarks.length > MOST.landmarks || !value.landmarks.every(l => !!l && typeof l === 'object' && Object.keys(l).sort().join() === 'id,kind,point' && LANDMARK.test(l.id) && (VILLAGE_LANDMARKS as readonly unknown[]).includes(l.kind) && point(l.point))
		|| new Set(value.landmarks.map(l => l.id)).size !== value.landmarks.length) fail('has invalid landmarks.');
	if (value.hash !== `vp1-${digest(content(value))}`) fail('does not match its hash.');
}
/** A Village projection as a Region draws it: at most five compound paths in the Region's coordinates, in the order they lie. */
export function villageProjectionPaths(p: VillageProjection): { kind: 'village-open' | 'village-built' | 'village-way-case' | 'village-way' | 'village-landmark'; path: string }[] {
	const ring = (points: readonly MapPoint[]) => `M${points.map(q => q.join(',')).join('L')}Z`, area = (list: readonly PolygonArea[]) => list.map(a => ring(a.outer) + a.holes.map(ring).join('')).join('');
	const ways = p.ways.map(line => `M${line.map(q => q.join(',')).join('L')}`).join('');
	return ([['village-open', area(p.open)], ['village-built', area(p.built)], ['village-way-case', ways], ['village-way', ways], ['village-landmark', p.landmarks.map(l => `M${l.point.join(',')}h0`).join('')]] as const)
		.filter(item => item[1]).map(([kind, path]) => ({ kind, path }));
}
/** How large a Village projection is on its Region: the longer side of its cleared ground's box, in map heights. */
export function villageProjectionSpan(p: VillageProjection, aspect: number): number {
	let x0 = 1, y0 = 1, x1 = 0, y1 = 0; for (const part of [...p.open, ...p.built]) for (const [x, y] of part.outer) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
	return Math.max(0, (x1 - x0) * aspect, y1 - y0);
}
export function isVillageProjection(p: unknown): p is VillageProjection { return !!p && typeof p === 'object' && (p as { kind?: unknown }).kind === 'village'; }
