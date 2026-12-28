import type { PhysicalPath } from '../../rendering/maps-render-model';
import { urbanPoint, type UrbanGeometryV3 } from '../maps-city';
import { STREET_WIDTH } from '../generation/maps-city-buildings';
import { along, apart, box, heading, joined, offsetLine, pen, shadowOf, walk, type Spot } from './maps-city-art-geometry';

/** Bridges and quays of a City, drawn from where its ways and its stored waterfront meet the water that is drawn. A stored
 * bridge names the two street points on its banks, often tens of metres back from a narrow stream, and a Region road may cross
 * one without any: so every way over water gets a bridge as long as that water, as wide as the way. Sizes in metres. */

/** The water of a map as it is drawn: its channels by their centrelines and half widths, and its standing water. A map is drawn in a
 * square frame that is then `stretch` times as wide as it is high, and its strokes with it: a channel is that much wider where it
 * runs north to south, and as wide as it says where it runs east to west. */
export interface DrawnWater { rivers: { points: Spot[]; half: number }[]; wet: (p: Spot) => boolean; stretch?: number }
/** How far a channel is drawn to either side of its middle where it runs along `d`. */
export const drawnHalf = (half: number, d: Spot, stretch: number): number => half * Math.hypot(d[0], d[1] * stretch);
export interface WaterIndex { /** How far inside a channel or a sea or lake a point lies; 0 on dry ground. */ over(p: Spot): boolean; /** Where a stretch meets a channel's middle. */ meets(a: Spot, b: Spot): { t: number; half: number }[] }
const CELL = 40;
export function waterIndex(water: DrawnWater): WaterIndex {
	const stretch = water.stretch ?? 1, segs: number[] = [], bins = new Map<number, number[]>(), slot = (i: number, j: number) => (i + 8192) * 32768 + j + 8192;
	for (const r of water.rivers) for (let i = 1; i < r.points.length; i++) { const a = r.points[i - 1]!, b = r.points[i]!, s = segs.length / 5; segs.push(a[0], a[1], b[0], b[1], r.half);
		for (let x = Math.floor((Math.min(a[0], b[0]) - r.half * stretch) / CELL); x <= Math.floor((Math.max(a[0], b[0]) + r.half * stretch) / CELL); x++) for (let y = Math.floor((Math.min(a[1], b[1]) - r.half) / CELL); y <= Math.floor((Math.max(a[1], b[1]) + r.half) / CELL); y++) { const key = slot(x, y), list = bins.get(key); if (list) list.push(s); else bins.set(key, [s]); } }
	const over = (p: Spot): boolean => {
		for (const s of bins.get(slot(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL))) ?? []) { const o = s * 5, ax = segs[o]!, ay = segs[o + 1]!, ex = (segs[o + 2]! - ax) / stretch, px = (p[0] - ax) / stretch, ey = segs[o + 3]! - ay, t = Math.max(0, Math.min(1, (px * ex + (p[1] - ay) * ey) / (ex * ex + ey * ey || 1))); if (Math.hypot(px - t * ex, p[1] - ay - t * ey) < segs[o + 4]!) return true; }
		return water.wet(p); };
	const meets = (a: Spot, b: Spot): { t: number; half: number }[] => { const seen = new Set<number>(), out: { t: number; half: number }[] = [], dx = b[0] - a[0], dy = b[1] - a[1];
		for (let x = Math.floor(Math.min(a[0], b[0]) / CELL); x <= Math.floor(Math.max(a[0], b[0]) / CELL); x++) for (let y = Math.floor(Math.min(a[1], b[1]) / CELL); y <= Math.floor(Math.max(a[1], b[1]) / CELL); y++) for (const s of bins.get(slot(x, y)) ?? []) { if (seen.has(s)) continue; seen.add(s);
			const o = s * 5, ex = segs[o + 2]! - segs[o]!, ey = segs[o + 3]! - segs[o + 1]!, cross = dx * ey - dy * ex; if (Math.abs(cross) < 1e-9) continue;
			const px = segs[o]! - a[0], py = segs[o + 1]! - a[1], t = (px * ey - py * ex) / cross, v = (px * dy - py * dx) / cross; if (t >= 0 && t <= 1 && v >= 0 && v <= 1) out.push({ t, half: segs[o + 4]! }); }
		return out.sort((p, q) => p.t - q.t); };
	return { over, meets };
}

/** A way as the bridges read it: its two ends in metres, its class (1 lane, 2 street, 3 main) and its surface. */
export interface CrossingWay { a: Spot; b: Spot; cls: number; surface: string }
/** A bridge: its deck from bank to bank with a landing on each, and the stretch of it that stands over water. */
export interface CityBridge { a: Spot; b: Spot; wet: [Spot, Spot]; cls: number; surface: string; timber: boolean }
const WAY = [0, STREET_WIDTH.lane, STREET_WIDTH.street, STREET_WIDTH.main] as const, LANDING = 5, REACH = 60;
/** Every bridge of a City: one where each way crosses a channel, the greater way first, none twice. */
export function cityBridges(ways: readonly CrossingWay[], water: WaterIndex): CityBridge[] {
	const out: CityBridge[] = [], middles: Spot[] = [];
	for (const way of [...ways].sort((p, q) => q.cls - p.cls)) { const l = apart(way.a, way.b), d = heading(way.a, way.b); if (!(l > 0)) continue;
		for (const { t, half } of water.meets(way.a, way.b)) { const at = l * t, reach = Math.min(REACH, half * 6 + 8); let lo = at, hi = at;
			// The water about the crossing, along the way: a bend that comes back within a few metres is bridged with it.
			for (let s = 0, dry = 0; s <= reach && dry < 4; s += .5) if (water.over(along(way.a, d, at - s))) { lo = at - s; dry = 0; } else dry += .5;
			for (let s = 0, dry = 0; s <= reach && dry < 4; s += .5) if (water.over(along(way.a, d, at + s))) { hi = at + s; dry = 0; } else dry += .5;
			const middle = along(way.a, d, (lo + hi) / 2); if (middles.some(m => apart(m, middle) < Math.max(9, (hi - lo) * .6))) continue; middles.push(middle);
			out.push({ a: along(way.a, d, lo - LANDING), b: along(way.a, d, hi + LANDING), wet: [along(way.a, d, lo), along(way.a, d, hi)], cls: way.cls, surface: way.surface, timber: way.cls <= 1 }); } }
	return out;
}
/** A bridge's drawn paths. A stone one carries its way between parapets on cutwaters that part the stream; a lane's is a
 * plank deck between rails. */
export function bridgeArt(bridges: readonly CityBridge[], W: number, H: number, near: number): { deck: PhysicalPath[] } {
	if (!bridges.length) return { deck: [] };
	const { ring, line } = pen(W, H), kinds = new Map<string, string>(), add = (kind: string, d: string) => kinds.set(kind, (kinds.get(kind) ?? '') + d), decks = new Map<string, { path: string; surface: string; width: number }>(), planks: Record<string, string> = {};
	for (const b of bridges) { const d = heading(b.a, b.b), long = apart(b.a, b.b), half = WAY[b.cls]! / 2, mid = along(b.a, d, long / 2), wet = apart(b.wet[0], b.wet[1]);
		add('shadow', ring(shadowOf(box(mid, d, wet / 2 + 1, half + (b.timber ? .3 : 1)), b.timber ? 1.1 : 2.2)));
		if (b.timber) {
			const piles = Math.max(1, Math.round(wet / 4)); for (let n = 0; n <= piles; n++) for (const side of [-1, 1]) add('post', ring(box(along(b.wet[0], d, wet * n / piles, side * (half + .15)), d, .28)));
			add('timber', ring(box(mid, d, long / 2, half))); for (let s = .5; s < long; s += .62) planks['plank'] = (planks['plank'] ?? '') + line([along(b.a, d, s, -half), along(b.a, d, s, half)]);
			for (const side of [-1, 1]) add('rail', line([along(b.a, d, .4, side * (half - .05)), along(b.b, d, -.4, side * (half - .05))])); continue; }
		// Cutwaters, pointed up and down the stream, stand no further apart than an arch of the time could span.
		const outer = half + 1.1, spans = Math.max(1, Math.round(wet / 8.5));
		for (let n = 1; n < spans; n++) { const p = along(b.wet[0], d, wet * n / spans); add('pier', ring([along(p, d, -1.15, -outer), along(p, d, 0, -outer - 2.1), along(p, d, 1.15, -outer), along(p, d, 1.15, outer), along(p, d, 0, outer + 2.1), along(p, d, -1.15, outer)])); }
		// Each arch shows as a dark mouth under the deck's edge.
		for (let n = 0; n < spans; n++) for (const side of [-1, 1]) { const p = along(b.wet[0], d, wet * (n + .5) / spans, side * (outer - .1)), r = wet / spans / 2 - (spans > 1 ? 1.2 : .3); if (r > .8) add('arch', ring(Array.from({ length: 9 }, (_, i) => along(p, d, -Math.cos(i * Math.PI / 8) * r, side * Math.sin(i * Math.PI / 8) * Math.min(1.1, r * .4))))); }
		// The body of the bridge widens onto its banks.
		const splay = 1.1, s0 = LANDING - 1.6; add('body', ring([along(b.a, d, 0, -outer - splay), along(b.a, d, s0, -outer), along(b.b, d, -s0, -outer), along(b.b, d, 0, -outer - splay), along(b.b, d, 0, outer + splay), along(b.b, d, -s0, outer), along(b.a, d, s0, outer), along(b.a, d, 0, outer + splay)]));
		for (const side of [-1, 1]) add('parapet', line([along(b.a, d, .3, side * (outer + splay - .55)), along(b.a, d, s0, side * (outer - .55)), along(b.b, d, -s0, side * (outer - .55)), along(b.b, d, -.3, side * (outer + splay - .55))]));
		// A stone bridge is paved whatever its street is.
		const surface = b.surface === 'flag' ? 'flag' : 'cobble', key = `${surface}:${b.cls}`, held = decks.get(key) ?? { path: '', surface, width: WAY[b.cls]! }; held.path += line([b.a, b.b]); decks.set(key, held); }
	const out: PhysicalPath[] = [], put = (kind: string, width?: number, from = near) => { const path = kinds.get(kind); if (path) out.push({ layer: 'urban', kind: `structure-bridge-${kind}`, path, fillRule: 'nonzero', ...(width ? { width: width / 1000 / H } : {}), range: [from, Infinity] }); };
	put('shadow'); put('post'); put('pier'); put('arch'); put('body', .3); put('timber', .22);
	for (const deck of decks.values()) out.push({ layer: 'urban', kind: 'structure-bridge', path: deck.path, width: deck.width / 1000 / H, surface: deck.surface, label: 'Bridge' });
	if (planks['plank']) out.push({ layer: 'urban', kind: 'structure-bridge-plank', path: planks['plank'], width: .09 / 1000 / H, range: [near * 3, Infinity] });
	put('parapet', .9); put('rail', .3);
	return { deck: out };
}

/** The quay streets of a City. Stored quays run along the shore road, usually some metres back from the water, so where the
 * drawn water lies within `EDGE.reach` of one its paving is carried out to a stone edge at the water, with a coping, steps and
 * mooring posts; elsewhere the quay is the paved street it is. */
const EDGE = { street: 8, reach: 22, step: 2.5, least: 5 } as const;
/** A stretch of quay paved to the water: its edge with the street's direction at each point, the street's side of the paving, and the side the water lies on. */
export interface QuayRun { edge: Spot[]; turned: Spot[]; inner: Spot[]; side: number }
const quayCourses = (u: UrbanGeometryV3, W: number, H: number): Spot[][] => joined(u.quays.flatMap(q => q.nodes.slice(1).map((n, i): [number, number] => [q.nodes[i]!, n]))).map(nodes => nodes.map((n): Spot => { const p = urbanPoint(u, n); return [p[0] * W * 1000, p[1] * H * 1000]; }));
/** Where the quays of a City are paved to the water that is drawn. */
export function* quayRuns(u: UrbanGeometryV3, water: WaterIndex, W: number, H: number): Generator<void, QuayRun[]> {
	const out: QuayRun[] = [];
	for (const course of quayCourses(u, W, H)) { const spots = walk(course, EDGE.step); if (spots.length < 2) continue;
		// Directions are eased over the corners, so the edge turns with the street rather than fanning out at a point.
		const ways = spots.map((_, i) => { let x = 0, y = 0; for (let k = -2; k <= 2; k++) { const s = spots[Math.max(0, Math.min(spots.length - 1, i + k))]!; x += s.d[0]; y += s.d[1]; } const l = Math.hypot(x, y) || 1; return [x / l, y / l] as Spot; });
		const gap = (i: number, side: number): number => { for (let t = 2; t <= EDGE.reach; t += .5) if (water.over(along(spots[i]!.p, ways[i]!, 0, side * t))) return t; return 0; }, left: number[] = [], right: number[] = []; for (let i = 0; i < spots.length; i++) { if (i % 64 === 63) yield; left.push(gap(i, 1)); right.push(gap(i, -1)); }
		const count = (list: number[]) => list.filter(Boolean).length, side = count(left) >= count(right) ? 1 : -1, found = side > 0 ? left : right;
		// The inside of a corner can miss the water at a step or two: the edge runs on across it.
		for (let i = 1; i < found.length; i++) if (!found[i] && found[i - 1]) { let j = i; while (j < found.length && !found[j]) j++; if (j < found.length && j - i <= 4) for (let k = i; k < j; k++) found[k] = found[i - 1]! + (found[j]! - found[i - 1]!) * (k - i + 1) / (j - i + 1); i = j; }
		for (let i = 0; i < found.length; i++) { if (!found[i]) continue; let j = i; while (j + 1 < found.length && found[j + 1]) j++;
			if (j - i + 1 >= EDGE.least) { const run = found.slice(i, j + 1), eased = run.map((_, k) => { let s = 0, n = 0; for (let q = Math.max(0, k - 2); q <= Math.min(run.length - 1, k + 2); q++) { s += run[q]!; n++; } return Math.max(EDGE.street / 2 + .6, s / n + .6); });
				// Inside a tight corner the edge would double back on itself: it only ever runs on.
				const edge: Spot[] = [], turned: Spot[] = []; eased.forEach((t, k) => { const p = along(spots[i + k]!.p, ways[i + k]!, 0, side * t), d = ways[i + k]!, last = edge[edge.length - 1]; if (last && (p[0] - last[0]) * d[0] + (p[1] - last[1]) * d[1] < .6) return; edge.push(p); turned.push(d); }); if (edge.length > 1) out.push({ edge, turned, inner: run.map((_, k) => along(spots[i + k]!.p, ways[i + k]!, 0, side * 2)), side }); }
			i = j; } }
	return out;
}
export function* quayArt(u: UrbanGeometryV3, water: WaterIndex, W: number, H: number, near: number): Generator<void, { under: PhysicalPath[]; over: PhysicalPath[] }> {
	if (!u.quays.length) return { under: [], over: [] };
	const { ring, line } = pen(W, H), street = quayCourses(u, W, H).map(line).join('');
	let apron = '', face = '', coping = '', steps = '', posts = '', shadow = '';
	for (const { edge, turned, inner, side } of yield* quayRuns(u, water, W, H)) {
		apron += ring([...inner, ...edge.reverse()]); edge.reverse(); face += line(edge); coping += line(offsetLine(edge, -side * .75));
		for (let k = 1; k < edge.length; k++) shadow += ring(shadowOf([edge[k - 1]!, edge[k]!, along(edge[k]!, turned[k]!, 0, -side), along(edge[k - 1]!, turned[k]!, 0, -side)], 1.6));
		let run0 = 0; for (let k = 1; k < edge.length; k++) { run0 += apart(edge[k - 1]!, edge[k]!); const p = edge[k]!, d = turned[k]!; if (k % 3 === 1) posts += ring(box(along(p, d, 0, -side * 1.9), d, .26));
			// A flight of steps down to the water every forty metres or so.
			if (run0 > 42 && k + 2 < edge.length) { run0 = 0; for (let s = 0; s < 4; s++) steps += line([along(p, d, -1.6, -side * (.1 + s * .5)), along(p, d, 1.6, -side * (.1 + s * .5))]); } } }
	const out: PhysicalPath[] = [], w = (m: number) => m / 1000 / H;
	out.push({ layer: 'urban', kind: 'structure-quay-edge', path: street, width: w(EDGE.street + .9) });
	if (shadow) out.push({ layer: 'urban', kind: 'structure-quay-shadow', path: shadow, fillRule: 'nonzero', range: [near, Infinity] });
	if (apron) out.push({ layer: 'urban', kind: 'structure-quay-face', path: face, width: w(1) }, { layer: 'urban', kind: 'structure-quay-apron', path: apron, fillRule: 'nonzero' });
	if (coping) out.push({ layer: 'urban', kind: 'structure-quay-coping', path: coping, width: w(.95), range: [near, Infinity] });
	if (steps) out.push({ layer: 'urban', kind: 'structure-quay-steps', path: steps, width: w(.2), range: [near * 3, Infinity] });
	if (posts) out.push({ layer: 'urban', kind: 'structure-quay-post', path: posts, range: [near * 3, Infinity] });
	return { under: out, over: [{ layer: 'urban', kind: 'structure-quay', path: street, width: w(EDGE.street), label: 'Quay' }] };
}
