import type { MapFeature, MapPoint } from '../maps-model';
import { random } from '../maps-primitives';

export interface SimulationMesh { sites: MapPoint[]; triangles: [number, number, number][]; neighbours: number[][]; cells: MapPoint[][]; boundary: boolean[]; }
export type Checkpoint = () => Promise<void>;
const cross = (a: MapPoint, b: MapPoint, c: MapPoint) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
/** Mean distance between the sites of a mesh of `target` sites, and the least distance its sampling keeps, in map heights. */
export const meshSpacing = (target: number, aspect: number) => Math.sqrt(aspect / target), meshRadius = (target: number, aspect: number) => meshSpacing(target, aspect) * .78;
/** Sites a mesh is given instead of sampling them, in physical-aspect space: they come first, in this order, and the
 * sampling stays out of every `keepOut` rectangle (x0, y0, x1, y1), which must hold them with room to spare. */
export interface FixedSites { sites: readonly MapPoint[]; keepOut: readonly (readonly [number, number, number, number])[]; }
/** Bridson active-list Poisson sampling in physical-aspect space, followed by Bowyer–Watson Delaunay.
 * Dual cells are clipped to the map rectangle. Only simulation state uses these cells. */
export async function irregularMesh(seed: string, target: number, aspect: number, checkpoint: Checkpoint, fixed?: FixedSites): Promise<SimulationMesh> {
	const rng = random(seed), radius = meshRadius(target, aspect), bucket = radius / Math.SQRT2;
	const points: MapPoint[] = fixed ? fixed.sites.map(([x, y]): MapPoint => [x, y]) : [], active: number[] = [], grid = new Map<number, number>();
	const key = (x: number, y: number) => (x + 2) * 65536 + y + 2;
	const add = (p: MapPoint) => { grid.set(key(Math.floor(p[0] / bucket), Math.floor(p[1] / bucket)), points.length); active.push(points.length); points.push(p); };
	const kept = (p: MapPoint) => !!fixed && fixed.keepOut.some(([x0, y0, x1, y1]) => p[0] > x0 && p[0] < x1 && p[1] > y0 && p[1] < y1);
	let first: MapPoint = [rng() * aspect, rng()];
	for (let trial = 0; kept(first); trial++) { if (trial > 4096) throw new Error('No ground is left to sample around the fixed sites of this mesh.'); first = [rng() * aspect, rng()]; }
	add(first);
	let work = 0;
	/** A place far from every cell: ground that fixed sites part from the rest, as on a map that grew on two opposite sides. Sampling spreads from cell to cell and never gets there by itself. */
	const missed = (): MapPoint | null => {
		if (fixed?.keepOut.length) for (let y = radius; y < 1; y += radius * 1.5) for (let x = radius; x < aspect; x += radius * 1.5) {
			if (kept([x, y])) continue; const gx = Math.floor(x / bucket), gy = Math.floor(y / bucket); let near = false;
			for (let a = gx - 5; a <= gx + 5 && !near; a++) for (let b = gy - 5; b <= gy + 5; b++) { const i = grid.get(key(a, b)); if (i !== undefined && Math.hypot(points[i]![0] - x, points[i]![1] - y) < radius * 3) { near = true; break; } }
			if (!near) return [x, y];
		}
		return null;
	};
	for (let start: MapPoint | null = null; active.length || (start = missed()); start = null) {
		if (start) add(start);
		const slot = Math.floor(rng() * active.length), p = points[active[slot]!]!; let found = false;
		for (let trial = 0; trial < 24; trial++) {
			const angle = rng() * Math.PI * 2, distance = radius * Math.sqrt(1 + 3 * rng()), q: MapPoint = [p[0] + Math.cos(angle) * distance, p[1] + Math.sin(angle) * distance];
			if (q[0] < 0 || q[0] > aspect || q[1] < 0 || q[1] > 1 || kept(q)) continue;
			const gx = Math.floor(q[0] / bucket), gy = Math.floor(q[1] / bucket); let valid = true;
			for (let x = gx - 2; x <= gx + 2; x++) for (let y = gy - 2; y <= gy + 2; y++) {
				const i = grid.get(key(x, y)); if (i !== undefined && Math.hypot(points[i]![0] - q[0], points[i]![1] - q[1]) < radius) valid = false;
			}
			if (valid) { add(q); found = true; break; }
		}
		if (!found) active.splice(slot, 1);
		if (++work % 64 === 0) await checkpoint();
	}
	const n = points.length, faces = await delaunayFaces(points, radius, aspect, checkpoint);
	const sites = points.map(([x, y]): MapPoint => [x / aspect, y]), adjacent = adjacency(n, faces), cells: MapPoint[][] = [];
	for (let i = 0; i < n; i++) { cells.push(dualCell(points, adjacent[i]!, i, aspect)); if (i % 64 === 0) await checkpoint(); }
	return { sites, triangles: faces, neighbours: adjacent.map(s => [...s].sort((a, b) => a - b)), cells, boundary: cells.map(framed) };
}
/** Bowyer–Watson over `points` in physical-aspect space, with `radius` about the distance between them: it sizes the search
 * grid and changes which triangles are compared, never which are found. `points` is left as it was given. */
export async function delaunayFaces(points: MapPoint[], radius: number, aspect: number, checkpoint: Checkpoint): Promise<[number, number, number][]> {
	const n = points.length, span = Math.max(1, aspect) * 16;
	points.push([-span, -span], [span * 2, -span], [0, span * 2]);
	type Triangle = { vertices: [number, number, number]; x: number; y: number; r: number };
	const triangle = (a: number, b: number, c: number): Triangle => {
		if (cross(points[a]!, points[b]!, points[c]!) < 0) [a, b] = [b, a];
		const [ax, ay] = points[a]!, [bx, by] = points[b]!, [cx, cy] = points[c]!, d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
		const aa = ax * ax + ay * ay, bb = bx * bx + by * by, cc = cx * cx + cy * cy;
		const x = (aa * (by - cy) + bb * (cy - ay) + cc * (ay - by)) / d, y = (aa * (cx - bx) + bb * (ax - cx) + cc * (bx - ax)) / d;
		return { vertices: [a, b, c], x, y, r: (x - ax) ** 2 + (y - ay) ** 2 };
	};
	// Triangles live in creation order, which is the order a full scan would keep them in. A grid over
	// the map lists each triangle under the squares its circumcircle reaches, so an insertion tests the
	// triangles near its site instead of all of them and still finds exactly the set a scan would find.
	const all: Triangle[] = [], alive: boolean[] = [], stride = n + 3, size = radius * 2, columns = Math.max(1, Math.ceil(aspect / size)), rows = Math.max(1, Math.ceil(1 / size));
	const squares: number[][] = Array.from({ length: columns * rows }, () => []), wide: number[] = [];
	const column = (v: number) => Math.max(0, Math.min(columns - 1, Math.floor(v / size))), row = (v: number) => Math.max(0, Math.min(rows - 1, Math.floor(v / size)));
	const register = (t: Triangle) => {
		const id = all.length; all.push(t); alive.push(true);
		const reach = Math.sqrt(t.r + 1e-12) * (1 + 1e-9) + 1e-9;
		if (!Number.isFinite(reach)) { wide.push(id); return; }
		if (t.x + reach < 0 || t.x - reach > aspect || t.y + reach < 0 || t.y - reach > 1) return;
		const x0 = column(t.x - reach), x1 = column(t.x + reach), y0 = row(t.y - reach), y1 = row(t.y + reach);
		if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) { wide.push(id); return; }
		for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) squares[y * columns + x]!.push(id);
	};
	register(triangle(n, n + 1, n + 2));
	for (let i = 0; i < n; i++) {
		const p = points[i]!, edges = new Map<number, [number, number]>(), bad: number[] = [];
		for (const list of [squares[row(p[1]) * columns + column(p[0])]!, wide]) {
			let live = 0;
			for (const id of list) {
				if (!alive[id]) continue; list[live++] = id;
				const t = all[id]!; if (!((p[0] - t.x) ** 2 + (p[1] - t.y) ** 2 > t.r + 1e-12)) bad.push(id);
			}
			list.length = live;
		}
		bad.sort((a, b) => a - b);
		for (const id of bad) { const t = all[id]!; alive[id] = false;
			for (let j = 0; j < 3; j++) { const a = t.vertices[j]!, b = t.vertices[(j + 1) % 3]!, k = a < b ? a * stride + b : b * stride + a; if (!edges.delete(k)) edges.set(k, [a, b]); }
		}
		for (const [a, b] of edges.values()) if (Math.abs(cross(points[a]!, points[b]!, p)) > 1e-14) register(triangle(a, b, i));
		if (i % 48 === 0) await checkpoint();
	}
	const faces = all.filter((t, id) => alive[id] && t.vertices.every(i => i < n)).map(t => t.vertices);
	points.length = n;
	return faces;
}
/** Site adjacency in the order the triangles introduce it; a cell is clipped in this order. */
function adjacency(count: number, triangles: readonly (readonly number[])[]): Set<number>[] {
	const adjacent = Array.from({ length: count }, () => new Set<number>());
	for (const t of triangles) for (let j = 0; j < 3; j++) { const a = t[j]!, b = t[(j + 1) % 3]!; adjacent[a]!.add(b); adjacent[b]!.add(a); }
	return adjacent;
}
const framed = (cell: readonly MapPoint[]) => cell.some(([x, y]) => x === 0 || x === 1 || y === 0 || y === 1);
/** The dual cell of site `i`: the map rectangle clipped by the bisector to each neighbour, in
 * physical-aspect space, returned normalized. */
function dualCell(points: readonly MapPoint[], neighbours: Iterable<number>, i: number, aspect: number): MapPoint[] {
	const p = points[i]!; let polygon: MapPoint[] = [[0, 0], [aspect, 0], [aspect, 1], [0, 1]];
	for (const j of neighbours) {
		const q = points[j]!, nx = q[0] - p[0], ny = q[1] - p[1], limit = (q[0] ** 2 + q[1] ** 2 - p[0] ** 2 - p[1] ** 2) / 2;
		const next: MapPoint[] = [];
		for (let k = 0; k < polygon.length; k++) {
			const a = polygon[k]!, b = polygon[(k + 1) % polygon.length]!, da = a[0] * nx + a[1] * ny - limit, db = b[0] * nx + b[1] * ny - limit;
			if (da <= 1e-12) next.push(a);
			if ((da < 0) !== (db < 0)) { const t = da / (da - db); next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
		}
		polygon = next;
	}
	// Where four cells meet at one corner (mirrored fixed sites), a bisector through that corner leaves it twice: one copy is kept.
	return polygon.map(([x, y]): MapPoint => [Math.max(0, Math.min(1, Math.round(x / aspect * 1e9) / 1e9)), Math.max(0, Math.min(1, Math.round(y * 1e9) / 1e9))])
		.filter((p, k, ring) => { const q = ring[(k + ring.length - 1) % ring.length]!; return ring.length < 2 || p[0] !== q[0] || p[1] !== q[1]; });
}
/** Everything a mesh holds beyond its sites and triangles, recomputed from them. A stored file keeps
 * only those two; `sites` are normalized, so the physical position is their product with `aspect`. */
export function meshFromTriangles(sites: MapPoint[], triangles: [number, number, number][], aspect: number): SimulationMesh {
	const points = sites.map(([x, y]): MapPoint => [x * aspect, y]), adjacent = adjacency(sites.length, triangles), cells = sites.map((_, i) => dualCell(points, adjacent[i]!, i, aspect));
	return { sites, triangles, neighbours: adjacent.map(s => [...s].sort((a, b) => a - b)), cells, boundary: cells.map(framed) };
}

export function signedArea(points: readonly MapPoint[]): number { return points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]!; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2; }
export function inside(point: MapPoint, ring: readonly MapPoint[]): boolean {
	let result = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[i]!, b = ring[j]!;
		if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) result = !result;
	} return result;
}
/** Shared corners of the dual cells: `rings[i]` lists cell i's corners in ring order and `cells[k]`
 * the cells meeting at corner k. Derived from the mesh on demand, never persisted. */
export interface MeshCorners { points: MapPoint[]; rings: number[][]; cells: number[][]; }
/** Identity of a cell corner. Each cell computes and rounds its own copy of a shared corner, and two copies can
 * differ in the ninth decimal, which a plain rounded key splits into two corners when they straddle a rounding
 * boundary. A copy therefore takes the key of an earlier one within a quarter step before it founds its own. */
function cornerKeys(): (p: MapPoint) => string {
	const columns = new Map<number, Map<number, string>>();
	return p => {
		const x = p[0] * 1e8, y = p[1] * 1e8;
		const x0 = Math.round(x - .25), x1 = Math.round(x + .25), y0 = Math.round(y - .25), y1 = Math.round(y + .25);
		const left = columns.get(x0), first = left?.get(y0) ?? left?.get(y1); if (first !== undefined) return first;
		const right = columns.get(x1), second = right?.get(y0) ?? right?.get(y1); if (second !== undefined) return second;
		const kx = Math.round(x), ky = Math.round(y), key = `${kx},${ky}`;
		let column = columns.get(kx); if (!column) { column = new Map(); columns.set(kx, column); }
		column.set(ky, key); return key;
	};
}
const cornersOf = new WeakMap<SimulationMesh, MeshCorners>();
export function meshCorners(mesh: SimulationMesh): MeshCorners {
	const known = cornersOf.get(mesh); if (known) return known;
	const index = new Map<string, number>(), points: MapPoint[] = [], cells: number[][] = [], vertexKey = cornerKeys();
	const rings = mesh.cells.map((ring, i) => {
		const out: number[] = [];
		for (const p of ring) {
			const key = vertexKey(p); let k = index.get(key);
			if (k === undefined) { k = points.length; index.set(key, k); points.push(p); cells.push([]); }
			if (out[out.length - 1] !== k && out[0] !== k) { out.push(k); cells[k]!.push(i); }
		}
		return out;
	});
	const corners = { points, rings, cells }; cornersOf.set(mesh, corners); return corners;
}
export interface PolygonArea { outer: MapPoint[]; holes: MapPoint[][]; }
/** Cancel shared dual edges, trace exterior/hole loops. No per-cell shapes reach the SVG. */
export async function mergeCells(mesh: SimulationMesh, labels: readonly string[], checkpoint: Checkpoint): Promise<Map<string, PolygonArea[]>> {
	const groups = new Map<string, Map<string, { a: MapPoint; b: MapPoint }>>(), vertex = cornerKeys();
	for (let i = 0; i < labels.length; i++) {
		const label = labels[i]; if (!label) continue;
		const edges = groups.get(label) ?? new Map<string, { a: MapPoint; b: MapPoint }>(); groups.set(label, edges);
		const ring = mesh.cells[i]!;
		for (let j = 0; j < ring.length; j++) { const a = ring[j]!, b = ring[(j + 1) % ring.length]!, ka = vertex(a), kb = vertex(b); if (ka === kb) continue;
			if (edges.has(`${kb}:${ka}`)) edges.delete(`${kb}:${ka}`); else edges.set(`${ka}:${kb}`, { a, b }); }
		if (i % 128 === 0) await checkpoint();
	}
	const result = new Map<string, PolygonArea[]>();
	for (const [label, edges] of groups) {
		const outgoing = new Map<string, { a: MapPoint; b: MapPoint }[]>();
		for (const edge of edges.values()) { const k = vertex(edge.a), list = outgoing.get(k) ?? []; list.push(edge); outgoing.set(k, list); }
		const loops: MapPoint[][] = [];
		while (outgoing.size) {
			const start = outgoing.keys().next().value!, ring: MapPoint[] = []; let at = start;
			do { const list = outgoing.get(at); if (!list?.length) throw new Error('Region V2 boundary topology could not close. Retry with another seed.');
				const edge = list.pop()!; if (!list.length) outgoing.delete(at); ring.push(edge.a); at = vertex(edge.b);
			} while (at !== start);
			if (ring.length >= 3 && Math.abs(signedArea(ring)) > 1e-12) loops.push(ring);
		}
		const areas = loops.filter(ring => signedArea(ring) > 0).map(outer => ({ outer, holes: [] as MapPoint[][] }));
		for (const hole of loops.filter(ring => signedArea(ring) < 0)) { const area = areas.filter(a => inside(hole[0]!, a.outer)).sort((a, b) => signedArea(a.outer) - signedArea(b.outer))[0]; if (!area) throw new Error('Region V2 orphan area hole.'); area.holes.push(hole); }
		result.set(label, areas); await checkpoint();
	}
	return result;
}

/** The kind each cell has in a layer's merged area features. Such a feature is the outline of all cells of one kind, so a
 * cell's site lies in exactly the feature of its own kind: even-odd over the feature's rings, with the edges kept by the
 * band of the map they cross, so a map of twenty thousand cells is read in a few million steps instead of billions. */
export function featureLabels(mesh: SimulationMesh, features: readonly MapFeature[], points: readonly MapPoint[] = mesh.sites): string[] {
	const BANDS = 256, band = (y: number) => Math.max(0, Math.min(BANDS - 1, Math.floor(y * BANDS))), labels = points.map(() => '');
	for (const feature of features) {
		const g = feature.geometry; if (g.type !== 'multipolygon') continue;
		const edges: number[] = [], rows: number[][] = Array.from({ length: BANDS }, () => []);
		for (const area of g.polygons) for (const ring of [area.outer, ...area.holes]) ring.forEach((a, k) => {
			const b = ring[(k + 1) % ring.length]!; if (a[1] === b[1]) return;
			const edge = edges.length; edges.push(a[0], a[1], b[0], b[1]); for (let row = band(Math.min(a[1], b[1])); row <= band(Math.max(a[1], b[1])); row++) rows[row]!.push(edge);
		});
		points.forEach(([x, y], i) => {
			if (labels[i]) return; let within = false;
			for (const edge of rows[band(y)]!) { const x1 = edges[edge]!, y1 = edges[edge + 1]!, x2 = edges[edge + 2]!, y2 = edges[edge + 3]!; if (y1 > y !== y2 > y && x < x1 + (y - y1) / (y2 - y1) * (x2 - x1)) within = !within; }
			if (within) labels[i] = feature.kind;
		});
	}
	return labels;
}
