import { drawnHalf, type WaterIndex } from './maps-city-water-art';
import { along, apart, heading, walk, type Spot } from './maps-city-art-geometry';

/** Landing stages and moored boats on the rivers of a City, derived from its stored quays and the channels that are drawn.
 * Many a City keeps its river in a green belt without a quay: there a few landings have a path from the nearest street instead.
 * Nothing here is stored: a stored dock keeps clear of every channel, and a landing follows whatever river is drawn.
 * Presentation only, in metres of the map's frame. */

/** A rectangle, or a hull: centre, axis, half length along the axis and half width across it. */
export type Deck = [number, number, number, number, number, number];
export interface RiverLanding { /** The point of the bank it stands at, and its half length along the bank with its boats. */ at: Spot; reach: number; /** Metres of the river it takes up from the bank, boats included, of the river's width there. */ out: number; width: number; decks: Deck[]; boats: Deck[]; /** The trodden way down from a quay that is not paved to the water, or from a street. */ path?: Spot[] }
/** What a landing keeps off: a way or a wall by its course, the edge of built or public ground, and a stored dock. */
export interface LandingBarrier { a: Spot; b: Spot; kind: 'way' | 'wall' | 'edge' | 'dock'; /** Half the way's width. */ half?: number }
export interface LandingInput { rivers: readonly { points: Spot[]; half: number }[]; /** As in `DrawnWater`. */ stretch?: number; water: WaterIndex; quays: readonly (readonly [Spot, Spot])[]; /** The other public ways, with half their widths. */ streets: Iterable<{ a: Spot; b: Spot; half: number }>; /** The quays' paved edges at the water, as they are drawn. */ edges: () => Generator<void, readonly (readonly Spot[])[]>; barriers: Iterable<LandingBarrier>; centres: readonly Spot[]; /** The most landings the City has use for. */ wanted: number; /** A stream of its own for each place and purpose. */ random(x: number, y: number, salt: number): () => number }
/** A river narrower than `narrow` has none; from `broad` a stage may stand out in the stream. A landing and its boats take at most
 * `share` of the river from either bank and never more than `most`. Its quay runs within `quay` of the water; where the
 * quay is not paved to the water a trodden path leads down, and a paved place `rather` metres further off is taken before it.
 * A street of the town may lie `street` metres off, and a place that needs one is taken `last` metres later. */
export const RIVER_LANDING = { narrow: 12, broad: 26, share: 1 / 3, most: 22, quay: 34, rather: 150, street: 52, last: 320, step: 4, bridge: 11, wall: 15, dock: 14, straight: 1.3 } as const;
const R = RIVER_LANDING, CELL = 48;
const cut = (a: Spot, b: Spot, c: Spot, d: Spot): number => { const x = b[0] - a[0], y = b[1] - a[1], u = d[0] - c[0], v = d[1] - c[1], den = x * v - y * u; if (Math.abs(den) < 1e-9) return -1; const t = ((c[0] - a[0]) * v - (c[1] - a[1]) * u) / den, s = ((c[0] - a[0]) * y - (c[1] - a[1]) * x) / den; return t >= 0 && t <= 1 && s >= 0 && s <= 1 ? t : -1; };
const from = (p: Spot, a: Spot, b: Spot): number => { const x = b[0] - a[0], y = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1))); return Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y); };
const between = (a: Spot, b: Spot, c: Spot, d: Spot): number => cut(a, b, c, d) >= 0 ? 0 : Math.min(from(a, c, d), from(b, c, d), from(c, a, b), from(d, a, b));
const cells = (a: Spot, b: Spot, by: number, run: (key: number) => void): void => { for (let x = Math.floor((Math.min(a[0], b[0]) - by) / CELL); x <= Math.floor((Math.max(a[0], b[0]) + by) / CELL); x++) for (let y = Math.floor((Math.min(a[1], b[1]) - by) / CELL); y <= Math.floor((Math.max(a[1], b[1]) + by) / CELL); y++) run((x + 8192) * 32768 + y + 8192); };
interface Stretch { a: Spot; b: Spot }
/** Stretches found by where they lie, kept only within the cells asked about. */
class Near<T extends Stretch> {
	private readonly bins = new Map<number, T[]>();
	constructor(private readonly only?: ReadonlySet<number>) { }
	add(item: T): void { cells(item.a, item.b, 0, key => { if (this.only && !this.only.has(key)) return; const list = this.bins.get(key); if (list) list.push(item); else this.bins.set(key, [item]); }); }
	about(a: Spot, b: Spot, by: number): Set<T> { const out = new Set<T>(); cells(a, b, by, key => { for (const item of this.bins.get(key) ?? []) out.add(item); }); return out; }
}
/** A place on a bank: where along it, the way the river runs there and the way out over the water, and how far off its quay is. */
interface Berth { bank: number; s: number; p: Spot; d: Spot; out: Spot; width: number; /** Metres to its quay; Infinity where it has none. */ quay: number; paved: boolean }
export function* riverLandings(input: LandingInput): Generator<void, RiverLanding[]> {
	const { water, stretch = 1 } = input, random = (x: number, y: number, salt: number) => input.random(x, y, salt), rivers = input.rivers.filter(r => r.half * 2 >= R.narrow); if (!rivers.length || input.wanted < 1) return [];
	const quays = new Near(), streets = new Near<Stretch & { half: number }>(), edges = new Near(), about = new Set<number>(); for (const [a, b] of input.quays) quays.add({ a, b }); let count = 0; for (const street of input.streets) { streets.add(street); if (++count % 4096 === 0) yield; }
	// Only what lies about a public way by such a river matters: many Cities are done here.
	const courses = rivers.map(({ points, half }) => { const spots = walk(points, R.step), by = new Uint8Array(spots.length); spots.forEach(({ p }, i) => { if (!quays.about(p, p, half * stretch + R.quay).size && !streets.about(p, p, half * stretch + R.street).size) return; by[i] = 1; cells(p, p, half * stretch + R.street + 10, key => about.add(key)); }); return { spots, by, half }; }); if (!about.size) return []; yield;
	for (const line of yield* input.edges()) for (let i = 1; i < line.length; i++) edges.add({ a: line[i - 1]!, b: line[i]! }); yield;
	const barriers = new Near<LandingBarrier>(about); for (const barrier of input.barriers) { barriers.add(barrier); if (++count % 4096 === 0) yield; } yield;
	const berths: Berth[][] = [];
	for (const { spots, by, half } of courses) for (const side of [1, -1]) { const bank = berths.length, found: Berth[] = []; let s = 0;
		for (let i = 0; i < spots.length; i++) { if (i % 64 === 63) yield; const { p } = spots[i]!; if (i) s += apart(spots[i - 1]!.p, p);
			if (!by[i]) continue;
			const d = heading(spots[Math.max(0, i - 3)]!.p, spots[Math.min(spots.length - 1, i + 3)]!.p), reach = drawnHalf(half, d, stretch), b = along(p, d, 0, side * reach), inland: Spot = [-d[1] * side, d[0] * side], out: Spot = [-inland[0], -inland[1]], far = along(b, inland, R.quay);
			// A true bank, with dry ground behind it and the river's full width before it.
			if (water.over(along(b, inland, 1.2)) || !water.over(along(b, out, 1.2))) continue;
			let width = 1; while (width < reach * 2 && water.over(along(b, out, width + 1))) width++; if (width < R.narrow - 1.5 || width < reach * 1.6) continue;
			let quay = Infinity; for (const { a: q0, b: q1 } of quays.about(b, far, 0)) { const t = cut(b, far, q0, q1), way = heading(q0, q1); if (t >= 0 && Math.abs(way[0] * d[0] + way[1] * d[1]) > .7) quay = Math.min(quay, t * R.quay); }
			// Nothing stands between the quay and the water: no wall, building ground or other way.
			if (quay < Infinity && [...barriers.about(b, far, 0)].some(o => { const t = cut(b, far, o.a, o.b); return t >= 0 && t * R.quay < quay - .6; })) continue;
			found.push({ bank, s, p: b, d, out, width: Math.min(width, reach * 2), quay, paved: [...edges.about(b, b, 3)].some(e => from(b, e.a, e.b) < 2.5) }); }
		// None stands where the paving begins or ends.
		berths.push(found.filter((at, i) => ![found[i - 1], found[i + 1]].some(b => b && Math.abs(b.s - at.s) < R.step * 1.6 && b.paved !== at.paved))); }
	/** Whether the bank runs straight for `reach` either way of a berth, and bridges, walls and docks stay clear of the water before it. */
	const open = (at: Berth, reach: number, depth: number): boolean => {
		for (const s of [-reach, -reach / 2, reach / 2, reach]) { const b = along(at.p, at.d, s); if (water.over(along(b, at.out, -R.straight)) || !water.over(along(b, at.out, R.straight)) || !water.over(along(b, at.out, depth + 1))) return false; }
		const a = along(along(at.p, at.d, -reach), at.out, depth / 2), b = along(along(at.p, at.d, reach), at.out, depth / 2);
		for (const o of barriers.about(a, b, 30)) { const clear = o.kind === 'wall' ? R.wall : o.kind === 'dock' ? R.dock : o.kind === 'way' && water.meets(o.a, o.b).length ? R.bridge + (o.half ?? 0) : 0; if (clear && between(a, b, o.a, o.b) < clear + depth / 2) return false; }
		return true; };
	/** The nearest place on a street that a straight path from a berth reaches over dry and open ground, and half that street's width. */
	const street = (at: Berth): { p: Spot; half: number } | null => { let best = R.street as number, found: { p: Spot; half: number } | null = null;
		// In the town only: a country road over the same river is no reason for one.
		if (![...barriers.about(at.p, at.p, R.street)].some(o => o.kind === 'edge' && from(at.p, o.a, o.b) < R.street + 8)) return null;
		for (const { a, b, half } of streets.about(at.p, at.p, R.street)) { const l = apart(a, b), way = heading(a, b), n = Math.max(1, Math.ceil(l / 4));
			for (let k = 0; k <= n; k++) { const s = l * k / n, p = along(a, way, s), far = apart(p, at.p); if (far >= best || far < half + 5 || (p[0] - at.p[0]) * at.out[0] + (p[1] - at.p[1]) * at.out[1] > -far * .35) continue;
				// Not from the bridge itself: from the street some metres before it.
				if ([-9, 0, 9].some(v => water.over(along(p, way, v)))) continue; best = far; found = { p, half }; } }
		if (!found) return null; const { p } = found as { p: Spot }, d = heading(at.p, p); for (let s = 1.5; s < best; s += 3) if (water.over(along(at.p, d, s))) return null;
		return [...barriers.about(at.p, p, 0)].some(o => { const t = cut(at.p, p, o.a, o.b); return t >= 0 && t * best < best - .6; }) ? null : found; };
	// The market's own waterfront first, unevenly, and the rest of the quays after it.
	const order = berths.flat().map(at => ({ at, score: Math.min(4e3, ...input.centres.map(c => apart(c, at.p))) * (.7 + .6 * random(Math.round(at.p[0] / 70), Math.round(at.p[1] / 70), 71)()) + random(at.p[0], at.p[1], 72)() * 40 + (at.paved ? 0 : at.quay < Infinity ? R.rather : R.last) })).sort((p, q) => p.score - q.score); yield;
	const made: (RiverLanding & { berth: Berth })[] = []; let far = Math.ceil(input.wanted / 2); const size = Math.min(1.25, .85 + input.wanted * .04);
	const beside = (at: Berth, reach: number, depth: number, gap: number): boolean => made.some(m => m.berth.bank === at.bank ? Math.abs(m.berth.s - at.s) < m.reach + reach + gap : apart(m.at, at.p) < m.reach + reach + m.out + depth && between(...span(m.berth, m.reach, m.out), ...span(at, reach, depth)) < (m.out + depth) / 2 + 3);
	const span = (at: Berth, reach: number, depth: number): [Spot, Spot] => { const m = along(at.p, at.out, depth / 2); return [along(m, at.d, -reach), along(m, at.d, reach)]; };
	for (const { at } of order) { if (made.length >= input.wanted) break; if (++count % 64 === 0) yield;
		if (at.quay === Infinity && !far) continue; const rnd = random(at.p[0], at.p[1], 73), plan = stage(at, size, rnd), gap = 12 + rnd() * rnd() * 60; if (beside(at, plan.reach, plan.out, gap) || !open(at, plan.reach, plan.out)) continue;
		// Where the quay's paving stops short of the water, or there is none, a path leads down from the street.
		if (at.quay === Infinity) { const way = street(at); if (!way) continue; far--; made.push({ berth: at, at: at.p, width: at.width, ...plan, path: trodden(at, way.p, way.half, rnd) }); continue; }
		made.push({ berth: at, at: at.p, width: at.width, ...plan, ...(at.paved ? {} : { path: trodden(at, along(at.p, at.out, -at.quay), 4, rnd) }) }); }
	yield;
	// Small boats tied to the quay on either side of a landing.
	for (const m of [...made]) { const rnd = random(m.at[0], m.at[1], 74);
		for (const side of [-1, 1]) { let s = m.reach + 4 + rnd() * 7; for (let n = 0; n < 3 && rnd() < .55; n++, s += 9 + rnd() * 9) { const want = m.berth.s + side * s, at = berths[m.berth.bank]!.find(b => Math.abs(b.s - want) <= R.step / 2 + .1), hl = 2.4 + rnd() * 1.2, hb = Math.min(1.15, .8 + rnd() * .4), off = .45 + hb + rnd() * .3;
			if (!at?.paved || beside(at, hl, 3, 1.5) || !open(at, hl, off + hb)) continue; const turn = lean(at.d, (rnd() - .5) * .14), c = along(at.p, at.out, off); m.boats.push([...c, ...turn, hl, hb]); } } }
	return made.map(({ berth, ...landing }) => landing);
}
const lean = (d: Spot, by: number): Spot => [d[0] * Math.cos(by) - d[1] * Math.sin(by), d[1] * Math.cos(by) + d[0] * Math.sin(by)];
/** A landing for a berth: a stage along the bank, and on a broad river also a short jetty or one with a head lying along the stream. */
function stage(at: Berth, size: number, rnd: () => number): Pick<RiverLanding, 'decks' | 'boats' | 'reach' | 'out'> {
	const decks: Deck[] = [], boats: Deck[] = [], room = Math.min(R.most, at.width * R.share), form = at.width < R.broad ? 0 : rnd() < .3 ? 0 : rnd() < .4 ? 1 : 2, { out, p } = at, d = lean(at.d, (rnd() - .5) * (form ? .12 : .04)), away = lean(out, (rnd() - .5) * (form ? .14 : 0));
	// Boats lie along a deck's face, bow to stern with gaps, some berths empty. `face` is the middle of the face and `to` the way off it.
	const moor = (face: Spot, along0: Spot, to: Spot, hu: number, beam: number, full: number): void => { if (beam < .75) return;
		for (let s = -hu + rnd() * 1.5; s < hu - 2;) { const hl = Math.min(2.5 + rnd() * 1.6 + beam * 1.1, hu * 1.15), hb = beam * (.8 + rnd() * .2); if (s + hl * 2 > hu + 2.5) break; if (rnd() < full) boats.push([...along(along(face, along0, s + hl), to, hb + .3), ...lean(along0, (rnd() - .5) * .05), hl, hb]); s += hl * 2 + 1 + rnd() * 2.5; } };
	let reach: number, deep: number;
	if (!form) { const depth = Math.min(3.2, 1.3 + room * .16), hu = Math.min(13, 4.4 + at.width * .12 + rnd() * 3.4) * size, beam = Math.min(1.7, (room - depth - .3) / 2); decks.push([...along(p, out, depth / 2 - .5), ...d, hu, depth / 2 + .5]);
		moor(along(p, out, depth), d, out, hu, beam, .75); reach = hu; deep = depth + .3 + Math.max(0, beam) * 2; }
	else if (form === 1) { const long = room * (.72 + rnd() * .24), hw = 1.15 + size * .3, beam = Math.min(1.6, .9 + long * .05); decks.push([...along(p, away, long / 2 - .5), ...away, long / 2 + .5, hw]);
		const across = lean(away, Math.PI / 2); for (const side of [-1, 1]) moor(along(along(p, away, long * .56), across, side * hw), away, [across[0] * side, across[1] * side], long * .4, beam, .7); reach = hw + beam * 2 + 1; deep = long; }
	else { const beam = Math.min(1.8, 1.1 + room * .04), head = 1.3 + size * .25, far = room - beam * 2 - .3 - head * 2, hu = (4.6 + room * .28 + rnd() * 2.6) * size, shift = rnd() < .45 ? (rnd() < .5 ? -1 : 1) * hu * .62 : (rnd() - .5) * 2, c = along(along(p, away, far + head), d, shift);
		decks.push([...along(p, away, (far + head) / 2 - .5), ...away, (far + head) / 2 + .5, 1.1 + size * .15], [...c, ...d, hu, head]); moor(along(c, out, head), d, out, hu, beam, .8);
		if (far > beam * 2 + 2.5) for (const side of [-1, 1]) { const edge = side > 0 ? hu + shift : hu - shift, free = (edge - 2) / 2; if (free > 2.6) moor(along(along(c, out, -head), d, side * (1.6 + free) - shift), d, [-out[0], -out[1]], free, Math.min(beam, 1.3), .5); }
		reach = hu + Math.abs(shift); deep = room; }
	return { decks, boats, reach, out: deep };
}
/** A trodden path from a berth to the edge of a street `half` as wide: uneven, a little bent, and wider where it leaves the street. */
function trodden(at: Berth, to: Spot, half: number, rnd: () => number): Spot[] {
	const d = heading(at.p, to), long = apart(at.p, to) - half + .4, wide = .9 + rnd() * .3, sway = (rnd() - .5) * Math.min(4, long * .1), sides = [-1, 1].map(side => [0, .2, .4, .6, .8, 1].map(t => along(at.p, d, -.3 + (long + .3) * t, sway * Math.sin(t * Math.PI) + side * (wide + (rnd() - .5) * .35 + (t === 1 ? .5 : 0)))));
	return [...sides[0]!, ...sides[1]!.reverse()];
}
