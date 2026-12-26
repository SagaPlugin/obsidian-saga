import type { MapDocument, MapPoint } from '../maps-model';
import { roadReach, type InheritedAnchor } from '../landscape/maps-continuity';
import { RouteNet, routeGround, type RouteGround } from './maps-route-terrain';
import { samePoint, validateRouteIntersections, type RouteEdge, type RouteGraph } from './maps-routes';

/** Handed roads on the ground of the child that receives them (link contract 2). The child draws its lakes, coasts and slopes finer than the parent, so a road that lay on land there can run through a bay here.
 * Such a stretch goes round it, no farther from its line than one cell of the parent; gates, junctions and places stay. Where no way is that near, the road lies as it was drawn and says so. This is decided when the
 * roads are accepted, from the ground as it is: a road is never an input of the ground. */
export const HANDED_EXCEPTION = 'There is water or impassable ground here on this map. The road stays where the larger map draws it.';
/** The same once the link has ended, when the ground beyond the border counts too. */
export const DETACHED_EXCEPTION = 'A larger map drew this road. Part of it lies on water, on impassable ground or beyond this map’s border.';
/** Water or a slope nobody climbs. Ground beyond the border is no obstacle: the road was cut at the border itself, which runs through the cells there. */
const blocked = (g: RouteGround, p: MapPoint): boolean => { const barrier = g.barrier[g.locator.at(p)]!; return barrier === 1 || barrier === 2; };
const STEP = .2, MARGIN = 1.2;
export function crossesObstacle(g: RouteGround, points: readonly MapPoint[]): boolean {
	return points.some((b, k) => { if (!k) return blocked(g, b); const a = points[k - 1]!, n = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * g.aspect, b[1] - a[1]) / (g.spacing * STEP))); for (let i = 1; i <= n; i++) if (blocked(g, [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n])) return true; return false; });
}
export function currentGround(doc: MapDocument): RouteGround | null { try { return routeGround(doc); } catch { return null; } }
/** The courses these handed roads take on this map, by anchor; a road that needs no other way is left out. */
export function fitRoads(doc: MapDocument, anchors: readonly InheritedAnchor[]): Map<string, MapPoint[]> {
	const out = new Map<string, MapPoint[]>(), g = currentGround(doc), held = doc.generator.v2?.inherited; if (!g || !held) return out;
	const reach = roadReach(held), windows: { id: string; line: MapPoint[]; at: (s: number) => MapPoint; from: number; to: number; sums: number[] }[] = [];
	for (const anchor of anchors) {
		const shape = anchor.geometry; if (shape.shape !== 'line' || anchor.attributes?.sourceMapId === doc.mapId || !crossesObstacle(g, shape.points)) continue;
		const line = shape.points, sums = [0]; for (let k = 1; k < line.length; k++) sums.push(sums[k - 1]! + Math.hypot((line[k]![0] - line[k - 1]![0]) * g.aspect, line[k]![1] - line[k - 1]![1])); const length = sums[sums.length - 1]!, step = g.spacing * STEP, n = Math.ceil(length / step);
		const at = (s: number): MapPoint => { let k = 1; while (k < line.length - 1 && sums[k]! < s) k++; const t = Math.max(0, Math.min(1, (s - sums[k - 1]!) / (sums[k]! - sums[k - 1]! || 1))), a = line[k - 1]!, b = line[k]!; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; };
		const wet = Array.from({ length: n + 1 }, (_, i) => blocked(g, at(length * i / n))), room = Math.ceil(MARGIN / STEP), runs: [number, number][] = [];
		for (let i = 0; i <= n; i++) if (wet[i]) { let j = i; while (j < n && wet[j + 1]) j++; const last = runs[runs.length - 1]; if (last && i - last[1] <= room * 2) last[1] = j; else runs.push([i, j]); i = j; }
		for (const [i, j] of runs) { let a = Math.max(0, i - room), b = Math.min(n, j + room); while (a > 0 && wet[a]) a--; while (b < n && wet[b]) b++; if (!wet[a] && !wet[b]) windows.push({ id: anchor.ref.id, line, at, from: length * a / n, to: length * b / n, sums }); }
	}
	if (!windows.length) return out;
	const graph: RouteGraph = { version: 1, nodes: windows.flatMap(({ at, from, to }, k) => [from, to].map((s, end) => ({ id: `${k}-${end}`, role: 'waypoint' as const, point: at(s) }))), edges: [], connections: [] }, net = new RouteNet(doc, graph, () => null), found = new Map<string, { from: number; to: number; way: MapPoint[] }[]>();
	windows.forEach(({ id, line, at, from, to }, k) => {
		const near = new Set<number>(), pieces = Math.max(1, Math.ceil((to - from) / (g.spacing * .5))); for (let i = 0; i <= pieces; i++) for (const cell of g.locator.within(at(from + (to - from) * i / pieces), reach)) near.add(cell);
		const avoid = new Set<number>(); for (let i = 0; i < g.n; i++) if (!near.has(i)) avoid.add(i);
		const path = net.find(net.nodeVertex.get(`${k}-0`)!, net.nodeVertex.get(`${k}-1`)!, undefined, { avoid }); if (!path) return;
		const points = path.map(v => { const p = net.point(v); return [p[0], p[1]] as MapPoint; }), last = points.length - 1, sums = [0]; for (let i = 1; i <= last; i++) { const cost = net.lineCost(points[i - 1]!, points[i]!); sums.push(sums[i - 1]! + (Number.isFinite(cost) ? cost : net.km(path[i - 1]!, path[i]!) * 4)); }
		const way = [points[0]!]; for (let i = 0; i < last;) { let j = Math.min(last, i + 24); for (; j > i + 1; j--) if (net.lineCost(points[i]!, points[j]!) <= (sums[j]! - sums[i]!) * 1.08) break; way.push(points[j]!); i = j; }
		if (simple(way) && line.length) { const list = found.get(id) ?? []; list.push({ from, to, way }); found.set(id, list); }
	});
	for (const [id, ways] of found) {
		const { line, sums } = windows.find(item => item.id === id)!; let made: MapPoint[] = [], since = 0; const until = (s: number) => { line.forEach((p, k) => { if (sums[k]! >= since && sums[k]! < s) made.push([p[0], p[1]]); }); };
		for (const { from, to, way } of ways) { until(from); made.push(...way); since = to + 1e-12; } until(Infinity); made = made.filter((p, k) => !k || !samePoint(p, made[k - 1])); made[0] = [...line[0]!]; made[made.length - 1] = [...line[line.length - 1]!];
		if (made.length > 1 && simple(made)) out.set(id, made);
	}
	return out;
}
/** Whether a line keeps clear of itself. */
function simple(points: MapPoint[]): boolean { try { validateRouteIntersections({ version: 1, nodes: [], connections: [], edges: [{ id: 'way', from: 'a', to: 'b', points } as RouteEdge] }); return true; } catch { return false; } }
