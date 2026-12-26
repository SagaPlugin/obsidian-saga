import type { MapDocument, MapPoint } from '../maps-model';
import { areaFootprint } from '../landscape/maps-v2-areas';
import { contractOf, toParent, type AnchorGeometry, type ContinuityAnchor, type ContinuityTransform, type InheritedAnchor } from '../landscape/maps-continuity';
import { bendOf, edgeFieldOf } from '../landscape/maps-v2-edge-field';
import { smoothstep } from '../landscape/maps-v2-fields';
import { inside, type PolygonArea } from '../landscape/maps-v2-mesh';
import { ownBlock } from '../landscape/maps-v2-outlines';
import { patchTransform } from '../landscape/maps-v2-patches';
import { routesLayer, type RouteEdge } from './maps-routes';

/** How the roads of a map go down to its child maps and come up from them (link contract 2). A road goes through the parent's edge field like every other line, so it crosses a border where the border is
 * and a river where the river runs. Two things hold the field still for roads beyond the places it was stored with: a road's own places, also those added since, and the ground of child maps that are not read
 * through the field (one that existed first, and one with a link of contract 1), whose roads lie as the parent draws them. A road drawn on a child goes up through the exact inverse, so it comes back where it was. */
export interface RoadBend { /** Where a point of a road lies on the child, in parent coordinates. */ put: (p: Readonly<MapPoint>) => MapPoint; /** The exact inverse. */ look: (p: Readonly<MapPoint>) => MapPoint; }
/** Cells over which the field rises again around what it is held at, as around its own fixed places. */
const REACH = 1.2;
const MAX_ROUNDS = 400;
/** Around a road's place it is held longer, in cells: still up to here, at full strength there. A road so leaves its place exactly as the parent draws it, and a City map, which takes its roads from the first few kilometres,
 * gets them where they always came in. One point is added where the bend begins; more of them, or nearer, would offer the child's own network a place to join right beside the town. */
const LEAVING = .45, LEFT = 1.6;
type Rings = { box: [number, number, number, number]; area: PolygonArea[]; edges: [number, number, number, number][] };
function stillGround(parent: MapDocument, widthKm: number, heightKm: number): Rings[] {
	const recipe = parent.generator.v2!.recipe, blocks = new Map((parent.generator.v2!.protected ?? []).map(block => [block.objectId, block] as const)), out: Rings[] = [];
	for (const binding of parent.childMaps) {
		const record = binding.continuity; if (record?.mode !== 'linked') continue; const block = blocks.get(binding.objectId)?.childMapId === binding.childMapId ? blocks.get(binding.objectId) : undefined;
		if (!block && contractOf(record) >= 2) continue; const own = block ? undefined : areaFootprint(parent, binding.objectId); if (!block && own?.role !== 'administrative') continue;
		const placed = block && patchTransform(recipe, block), up = (p: MapPoint): MapPoint => toParent(placed!, p), area = block ? block.footprint.map(part => ({ outer: part.outer.map(up), holes: part.holes.map(hole => hole.map(up)) })) : own!.polygons, edges = area.flatMap(part => [part.outer, ...part.holes]).flatMap(ring => ring.map((a, k): [number, number, number, number] => { const b = ring[(k + 1) % ring.length]!; return [a[0] * widthKm, a[1] * heightKm, b[0] * widthKm, b[1] * heightKm]; }));
		const box: Rings['box'] = [Infinity, Infinity, -Infinity, -Infinity]; for (const [x, y] of edges) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); } out.push({ box, area, edges });
	}
	return out;
}
const RECENT = 4, recent: { key: string; bend: RoadBend }[] = [];
/** `also` are places a road is about to reach that the map does not hold on a road yet. Kept by content like `bendOf`, because one action reads the same parent through several copies. */
export function roadBend(parent: MapDocument, also: readonly MapPoint[] = []): RoadBend {
	const extent = parent.generator.v2!.recipe.extent, { widthKm, heightKm } = extent, field = edgeFieldOf(parent), cell = field.cellKm, reach = REACH * cell;
	const places = [...(routesLayer(parent)?.routes?.nodes ?? []).flatMap(node => node.objectId ? [node.point] : []), ...also], still = stillGround(parent, widthKm, heightKm);
	const key = JSON.stringify([widthKm, heightKm, field, places, still.map(item => item.edges)]), at = recent.findIndex(item => item.key === key); if (at >= 0) { const item = recent.splice(at, 1)[0]!; recent.unshift(item); return item.bend; }
	const field2 = bendOf(parent), held = places.map((p): [number, number] => [p[0] * widthKm, p[1] * heightKm]);
	const hold = (x: number, y: number): number => {
		let v = 1; for (const p of held) if (Math.abs(p[0] - x) < LEFT * cell && Math.abs(p[1] - y) < LEFT * cell) v = Math.min(v, smoothstep(LEAVING * cell, LEFT * cell, Math.hypot(p[0] - x, p[1] - y)));
		for (const { box, area, edges } of still) { if (!v) return 0; if (x < box[0] - reach || x > box[2] + reach || y < box[1] - reach || y > box[3] + reach) continue; const p: MapPoint = [x / widthKm, y / heightKm]; if (area.some(part => inside(p, part.outer) && !part.holes.some(hole => inside(p, hole)))) return 0;
			let near = Infinity; for (const [ax, ay, bx, by] of edges) { const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))); near = Math.min(near, Math.hypot(x - ax - t * dx, y - ay - t * dy)); } v = Math.min(v, smoothstep(0, reach, near)); }
		return v;
	};
	const shift = (x: number, y: number): [number, number] => { const v = hold(x, y); if (!v) return [0, 0]; const e = field2.shift(x, y); return [e[0] * v, e[1] * v]; };
	const placed = new Map<string, MapPoint>(), limit = (v: number) => Math.min(1, Math.max(0, v));
	const bend: RoadBend = {
		look: p => { const e = shift(p[0] * widthKm, p[1] * heightKm); return e[0] || e[1] ? [limit(p[0] + e[0] / widthKm), limit(p[1] + e[1] / heightKm)] : [p[0], p[1]]; },
		// By damped rounds like the field's own, but until nothing moves: a road that comes back must be recognized by its course.
		put: p => { const name = String(p), known = placed.get(name); if (known) return [known[0], known[1]]; const x = p[0] * widthKm, y = p[1] * heightKm; let a = x, b = y, moved = false;
			for (let round = 0; round < MAX_ROUNDS; round++) { const e = shift(a, b); if (!round && !e[0] && !e[1]) break; moved = true; const c = a * .4 + (x - e[0]) * .6, d = b * .4 + (y - e[1]) * .6, step = Math.abs(c - a) + Math.abs(d - b); a = c; b = d; if (step < cell * 1e-13) break; }
			const q: MapPoint = moved ? [limit(a / widthKm), limit(b / heightKm)] : [p[0], p[1]]; placed.set(name, q); return [q[0], q[1]]; },
	};
	recent.unshift({ key, bend }); recent.length = Math.min(recent.length, RECENT); return bend;
}

/** How one area's child is given the roads of its parent. */
export interface RoadReader {
	/** A road as the parent has it and, point for point, as the child is given it, both in parent coordinates. */ course(edge: RouteEdge): { from: MapPoint[]; to: MapPoint[] };
	at: (p: Readonly<MapPoint>) => MapPoint; /** The child existed first: it is handed its own roads, a Country's major ones and what the author drew. */ first: boolean;
}
export function roadReader(parent: MapDocument, objectId: string, bend = roadBend(parent)): RoadReader {
	if (ownBlock(parent, objectId)) return { at: p => [p[0], p[1]], first: true, course: edge => { const line = edge.points.map((p): MapPoint => [p[0], p[1]]); return { from: line, to: line }; } };
	const { widthKm, heightKm } = parent.generator.v2!.recipe.extent, cell = edgeFieldOf(parent).cellKm, children = new Set(parent.childMaps.map(binding => binding.childMapId)), places = new Set(routesLayer(parent)?.routes?.nodes.flatMap(node => node.objectId ? [node.id] : []));
	const between = (p: Readonly<MapPoint>, q: Readonly<MapPoint>, t: number): MapPoint => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
	return { at: bend.put, first: false, course: edge => {
		// A long straight stretch bends along with the ground under it, as the borders and rivers it crosses do. A road that came up from a child keeps the points it has there.
		const own = !!edge.lineage && children.has(edge.lineage.mapId), from = edge.points.flatMap((p, k): MapPoint[] => { const q = edge.points[k + 1]; if (!q || own) return [[p[0], p[1]]]; const cells = Math.hypot((q[0] - p[0]) * widthKm, (q[1] - p[1]) * heightKm) / cell, n = Math.max(1, Math.ceil(cells)), at = new Set(Array.from({ length: n }, (_, i) => i / n));
			if (LEAVING < cells * .8) { if (!k && places.has(edge.from)) at.add(LEAVING / cells); if (k === edge.points.length - 2 && places.has(edge.to)) at.add(1 - LEAVING / cells); }
			return [...at].sort((a, b) => a - b).map(t => between(p, q, t)); });
		return { from, to: from.map(bend.put) };
	} };
}
/** Whether any part of a line can lie in these outlines. */
export function nearOutline(polygons: readonly PolygonArea[], room: number): (points: readonly MapPoint[]) => boolean {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const area of polygons) for (const [x, y] of area.outer) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
	return points => points.some((p, k) => { const q = points[k + 1] ?? p; return Math.max(p[0], q[0]) >= x0 - room && Math.min(p[0], q[0]) <= x1 + room && Math.max(p[1], q[1]) >= y0 - room && Math.min(p[1], q[1]) <= y1 + room; });
}

/** The nearest place on a line, as the segment and the share of it. */
function nearest(p: Readonly<MapPoint>, line: readonly MapPoint[], aspect: number): { k: number; t: number; away: number } {
	let best = { k: 0, t: 0, away: Infinity }; for (let k = 0; k + 1 < line.length; k++) { const a = line[k]!, b = line[k + 1]!, dx = (b[0] - a[0]) * aspect, dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * aspect * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))), away = Math.hypot((p[0] - a[0]) * aspect - t * dx, p[1] - a[1] - t * dy); if (away < best.away) best = { k, t, away }; } return best;
}
/** Roads of a child as its parent is to hold them: `anchors` read from the child, returned in the parent's coordinates. A stretch the parent handed down is the parent's own road again, corner for corner, so a journey that
 * uses it adds no second road beside it; everything else goes back through the field. A child that existed first, and a link of contract 1, lie on the parent as they are. */
export function raiseRoads(parent: MapDocument, child: MapDocument, objectId: string, transform: ContinuityTransform, anchors: readonly ContinuityAnchor[]): InheritedAnchor[] {
	const held = child.generator.v2?.inherited, plain = contractOf(held) < 2 || !!held?.first, graph = routesLayer(child)?.routes, above = routesLayer(parent)?.routes;
	const lifted = (anchor: ContinuityAnchor, geometry: AnchorGeometry): InheritedAnchor => ({ ref: anchor.ref, geometry, ...(anchor.attributes ? { attributes: { ...anchor.attributes } } : {}), ...(anchor.crossings ? { crossings: anchor.crossings } : {}) });
	const each = (anchor: ContinuityAnchor, at: (p: MapPoint) => MapPoint) => { const g = anchor.geometry; return lifted(anchor, g.shape === 'point' ? { shape: 'point', point: at(g.point) } : g.shape === 'line' ? { shape: 'line', points: g.points.map(at) } : g); };
	if (plain || !graph || !above) { const bend = plain ? null : roadBend(parent); return anchors.map(anchor => each(anchor, p => { const q = toParent(transform, p); return bend ? bend.look(q) : q; })); }
	const settled = anchors.flatMap(anchor => anchor.geometry.shape === 'point' && anchor.attributes?.objectId ? [toParent(transform, anchor.geometry.point)] : []), bend = roadBend(parent, settled), reader = roadReader(parent, objectId, bend), aspect = transform.parentKm[0] / transform.parentKm[1];
	const sources = new Map(above.edges.map(edge => [edge.id, edge])), courses = new Map<string, { from: MapPoint[]; to: MapPoint[] }>(), given = (edge: RouteEdge | undefined) => { const source = edge?.lineage?.mapId === parent.mapId ? sources.get(edge.lineage.edgeId) : undefined; if (!source) return null; let course = courses.get(source.id); if (!course) courses.set(source.id, course = reader.course(source)); return course; };
	const place = (p: Readonly<MapPoint>, course: { from: MapPoint[]; to: MapPoint[] }) => { const { k, t } = nearest(toParent(transform, p), course.to, aspect), a = course.from[k]!, b = course.from[k + 1]!; const point: MapPoint = t <= 1e-9 ? [a[0], a[1]] : t >= 1 - 1e-9 ? [b[0], b[1]] : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; return { s: k + t, point }; };
	const own = new Map(graph.edges.map(edge => [edge.id, edge])), nodes = new Map<string, MapPoint>();
	for (const node of graph.nodes) { if (node.objectId) { nodes.set(node.id, toParent(transform, node.point)); continue; } const course = graph.edges.reduce<ReturnType<typeof given>>((found, edge) => found ?? (edge.from === node.id || edge.to === node.id ? given(edge) : null), null); nodes.set(node.id, course ? place(node.point, course).point : bend.look(toParent(transform, node.point))); }
	const nodeAt = (p: Readonly<MapPoint>) => graph.nodes.find(node => node.point.every((v, k) => Math.abs(v - p[k]!) < 2e-9)), end = (p: MapPoint) => { const node = nodeAt(p); return node ? nodes.get(node.id)! : bend.look(toParent(transform, p)); };
	return anchors.map(anchor => {
		const g = anchor.geometry; if (g.shape === 'point') return lifted(anchor, { shape: 'point', point: end(g.point) }); if (g.shape !== 'line') return each(anchor, p => p);
		const course = given(own.get(anchor.featureId ?? '')), first = end(g.points[0]!), last = end(g.points[g.points.length - 1]!); if (!course) return lifted(anchor, { shape: 'line', points: tidy([first, ...g.points.slice(1, -1).map(p => bend.look(toParent(transform, p))), last]) });
		const a = place(g.points[0]!, course).s, b = place(g.points[g.points.length - 1]!, course).s, [low, high] = a <= b ? [a, b] : [b, a], middle = course.from.filter((_, k) => k > low + 1e-9 && k < high - 1e-9); return lifted(anchor, { shape: 'line', points: tidy([first, ...(a <= b ? middle : middle.reverse()), last]) });
	});
}
const tidy = (points: readonly MapPoint[]): MapPoint[] => points.filter((p, k) => !k || Math.abs(p[0] - points[k - 1]![0]) > 1e-10 || Math.abs(p[1] - points[k - 1]![1]) > 1e-10);
