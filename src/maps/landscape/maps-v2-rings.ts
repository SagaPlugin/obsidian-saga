import type { MapPoint } from '../maps-model';
import type { PolygonArea } from './maps-v2-mesh';

/** The edges of an outline, found by where they lie. A linked map asks the same outline thousands of questions (where a river or a road crosses
 * it, whether a place lies in it or on it), and an outline of a child that existed first has thousands of edges. Walking them all for every
 * question took seconds per link. Here each question sees only the edges beside it, in flat numbers: a stored map is frozen, and reading
 * frozen point pairs costs several times as much.
 *
 * The answers are those of the plain walk to the last digit, because accepted hashes hold them: each test below is the same expression in the same
 * order, and an edge is left out only where that expression could not have counted it. */
export interface RingIndex {
	/** Whether a place lies in the areas: in an outer ring and in none of its holes, as `inside` reads each. */
	holds(p: Readonly<MapPoint>): boolean;
	/** Whether a place lies on an edge. `exact` counts the tolerance itself and gives an edge of no length no place, as roads are read; without it neither holds. */
	touches(p: Readonly<MapPoint>, tolerance: number, exact: boolean): boolean;
	/** Where along p→q the line meets an edge, ascending: 0 ≤ t < 1, or 0 < t < 1 without its own `start`. */
	cuts(p: Readonly<MapPoint>, q: Readonly<MapPoint>, start: boolean): number[];
}
/** How far beside a line or a place edges are still asked, as a share of the map. Coordinates have nine decimals and the tolerances are a few of the
 * last, so nothing farther away can answer, whatever rounding does to nearly parallel lines. */
const BESIDE = 1e-5;
const MAX_ROWS = 512;

export function ringIndex(polygons: readonly PolygonArea[]): RingIndex {
	let count = 0; for (const area of polygons) { count += area.outer.length; for (const hole of area.holes) count += hole.length; }
	const ax = new Float64Array(count), ay = new Float64Array(count), bx = new Float64Array(count), by = new Float64Array(count), ringOf = new Uint32Array(count), areaOf: number[] = [];
	let at = 0, y0 = Infinity, y1 = -Infinity;
	polygons.forEach((area, index) => { for (const ring of [area.outer, ...area.holes]) { const first = at, own = areaOf.length; areaOf.push(index);
		for (const point of ring) { const x = point[0], y = point[1]; ax[at] = x; ay[at] = y; ringOf[at] = own; if (at > first) { bx[at - 1] = x; by[at - 1] = y; } if (y < y0) y0 = y; if (y > y1) y1 = y; at++; }
		if (at > first) { bx[at - 1] = ax[first]!; by[at - 1] = ay[first]!; } } });
	const rows = Math.max(1, Math.min(MAX_ROWS, count >> 2)), scale = y1 > y0 ? rows / (y1 - y0) : 0, row = (y: number) => { const r = Math.floor((y - y0) * scale); return r > 0 ? r < rows ? r : rows - 1 : 0; };
	const start = new Uint32Array(rows + 1), from = new Uint16Array(count), to = new Uint16Array(count);
	for (let k = 0; k < count; k++) { const a = row(ay[k]!), b = row(by[k]!); from[k] = a < b ? a : b; to[k] = a < b ? b : a; for (let r = from[k]!; r <= to[k]!; r++) start[r + 1]!++; }
	for (let r = 0; r < rows; r++) start[r + 1]! += start[r]!;
	const items = new Uint32Array(start[rows]!), fill = start.slice(0, rows); for (let k = 0; k < count; k++) for (let r = from[k]!; r <= to[k]!; r++) items[fill[r]!++] = k;
	return {
		holds(p) {
			const x = p[0], y = p[1]; if (!count || !(y >= y0) || !(y <= y1)) return false;
			// The edges of a row stand in ring order, so a ring is settled when the next begins, and an area when its last hole is.
			let ring = -1, odd = false, area = -1, held = false; const r = row(y);
			for (let i = start[r]!; i < start[r + 1]!; i++) {
				const k = items[i]!, own = ringOf[k]!;
				if (own !== ring) { if (ring >= 0 && odd) held = outer(ring); odd = false; ring = own; const index = areaOf[own]!; if (index !== area) { if (held) return true; area = index; held = false; } }
				const cy = by[k]!, dy = ay[k]!; if ((cy > y) !== (dy > y) && x < (ax[k]! - bx[k]!) * (y - cy) / (dy - cy) + bx[k]!) odd = !odd;
			}
			if (ring >= 0 && odd) held = outer(ring); return held;
		},
		touches(p, tolerance, exact) {
			const x = p[0], y = p[1]; if (!count || !(y >= y0 - BESIDE) || !(y <= y1 + BESIDE)) return false;
			for (let r = row(y - BESIDE), last = row(y + BESIDE); r <= last; r++) for (let i = start[r]!; i < start[r + 1]!; i++) {
				const k = items[i]!, x1 = ax[k]!, z1 = ay[k]!, x2 = bx[k]!, z2 = by[k]!; if (x1 < x - BESIDE && x2 < x - BESIDE || x1 > x + BESIDE && x2 > x + BESIDE) continue;
				const dx = x2 - x1, dy = z2 - z1, length = dx * dx + dy * dy; if (!length && exact) continue;
				const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - z1) * dy) / (length || 1))), away = Math.hypot(x - x1 - t * dx, y - z1 - t * dy); if (exact ? away <= tolerance : away < tolerance) return true;
			}
			return false;
		},
		cuts(p, q, own) {
			const px = p[0], py = p[1], dx = q[0] - px, dy = q[1] - py, hits: number[] = [], low = Math.min(py, q[1]) - BESIDE, high = Math.max(py, q[1]) + BESIDE, left = Math.min(px, q[0]) - BESIDE, right = Math.max(px, q[0]) + BESIDE;
			if (!count || !(high >= y0) || !(low <= y1)) return hits;
			for (let first = row(low), r = first, last = row(high); r <= last; r++) for (let i = start[r]!; i < start[r + 1]!; i++) {
				// An edge that stands in several rows is asked in the first of them this line reaches.
				const k = items[i]!; if (r > first && from[k]! < r) continue; const x1 = ax[k]!, z1 = ay[k]!, x2 = bx[k]!, z2 = by[k]!;
				if (x1 < left && x2 < left || x1 > right && x2 > right || z1 < low && z2 < low || z1 > high && z2 > high) continue;
				const ex = x2 - x1, ey = z2 - z1, d = dx * ey - dy * ex; if (!d) continue;
				const t = ((x1 - px) * ey - (z1 - py) * ex) / d, u = ((x1 - px) * dy - (z1 - py) * dx) / d; if ((own ? t >= 0 : t > 0) && t < 1 && u >= 0 && u < 1) hits.push(t);
			}
			return hits.length > 1 ? hits.sort((a, b) => a - b) : hits;
		},
	};
	/** A ring that holds the place: an outer one makes its area hold it, a hole takes it out again. */
	function outer(ring: number): boolean { return !ring || areaOf[ring - 1] !== areaOf[ring]; }
}

const kept = new WeakMap<readonly PolygonArea[], RingIndex>();
let reading: WeakMap<readonly PolygonArea[], RingIndex> | null = null;
/** Stored maps are frozen as a whole. An outline that is only frozen itself could still change under its index. */
const frozen = (polygons: readonly PolygonArea[]): boolean => Object.isFrozen(polygons) && polygons.every(area => Object.isFrozen(area) && Object.isFrozen(area.outer) && Object.isFrozen(area.outer[0]) && Object.isFrozen(area.holes) && area.holes.every(hole => Object.isFrozen(hole) && Object.isFrozen(hole[0])));
/** The index of an outline that cannot change while it is kept: one of a stored map, or any while one read runs (`whileReading`). Null for any other, which a single question then walks. */
export function keptRings(polygons: readonly PolygonArea[]): RingIndex | null {
	const known = kept.get(polygons) ?? reading?.get(polygons); if (known) return known;
	const holder = frozen(polygons) ? kept : reading; if (!holder) return null;
	const made = ringIndex(polygons); holder.set(polygons, made); return made;
}
/** Runs one synchronous reading of a map, in which nothing is edited, and forgets the outlines it asked when it ends. */
export function whileReading<T>(run: () => T): T {
	if (reading) return run();
	reading = new WeakMap(); try { return run(); } finally { reading = null; }
}
