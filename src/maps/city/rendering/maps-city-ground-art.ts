import type { UrbanGeometryV3 } from '../maps-city';
import { urbanBlocks } from '../maps-city';
import type { Ground } from '../generation/maps-city-urban';
import type { Km } from '../generation/maps-city-blocks';
import { ringContains } from '../generation/maps-city-fields';
import { TERRAIN_SLOPE } from '../../landscape/maps-v2-taxonomy';
import type { PhysicalPath } from '../../rendering/maps-render-model';

/** Ground cartography of a City map (docs/maps-city.md, Ground cartography): a 2.5D illustration of the unbuilt ground inside
 * the City's footprint and of the uncultivated ground a short way around it, drawn from the ground the City stands on. Woods
 * are a shadowed floor under overlapping lobed crowns, broadleaf or conifer as the ground's own cover is; marsh is pools with
 * reed beds and tussocks; grass is a mottled sward with a few trees and copses, and inside the town a green with its own
 * trees; dry, rocky and sandy ground has scrub, outcrops and scree, and dunes with marram. Presentation only: the City, its
 * countryside and its ground are read and never changed.
 *
 * Every mark is stored as five numbers (`x`, `y` and size in metres, `code` = kind × 4 + tone, `aux`) in two sets: **coarse**
 * marks that carry the mass at every resolution (canopy, reed beds, scrub, pools, dunes, outcrops, tone patches) and **fine**
 * marks drawn only close enough to be seen (single crowns, shrubs, reeds, tussocks, scree). Each set is chunked in squares of
 * `GROUND_ART.chunk` metres, and a tile draws only the chunks it meets. Shapes are made at paint time from each mark's own
 * place, so nothing is drawn from a random stream and nothing is retained per tile. */
export const GROUND_ART = {
	/** Lattice of the fine and coarse marks, metres; squares a chunk covers, metres; the most marks of each set. */
	fine: 7, coarse: 18, chunk: 400, mostFine: 120000, mostCoarse: 40000,
	/** Squares fine marks are gathered into for the masses that stand for them from afar (canopy, reed beds, scrub), metres. */
	gather: 15,
	/** How far beyond the built-up outline the illustration reaches: a share of the City's radius, within bounds, kilometres. */
	reach: { radii: .35, min: .3, max: .7 },
	/** Pixels per metre from which each kind of fine mark is drawn: crowns and shrubs, reeds, highlights, tussocks. */
	crowns: .4, reeds: .55, light: .7, tufts: 1.1,
} as const;
export const GROUND_INKS = ['grass-dark', 'grass-light', 'sand', 'snow-shade', 'snow', 'shadow', 'floor', 'pool-rim', 'pool', 'sand-shadow', 'dune-mid', 'dune-light', 'dune-crest', 'dune-shade', 'dune-deep', 'rock-shade', 'rock', 'rock-light', 'reed-mass', 'scrub', 'shrub', 'shrub-light', 'acacia', 'acacia-light', 'crown-0', 'crown-1', 'crown-2', 'conifer', 'palm', 'palm-light', 'crown-light', 'frost', 'reed', 'reed-head', 'tuft', 'marram', 'ripple'] as const;
type InkName = typeof GROUND_INKS[number];
const INK = Object.fromEntries(GROUND_INKS.map((name, i) => [name, i])) as Record<InkName, number>;
/** Stroke widths on the ground, metres; every other ink is a fill. */
const STROKE: Partial<Record<InkName, number>> = { reed: .34, tuft: .3, marram: .3, ripple: .28 };
/** Kinds of mark. Coarse: canopy, reed bed, scrub, pool, dune (a barchan), ridge (a transverse dune), outcrop, patch, snow drift.
 * Fine: crown, conifer, palm, acacia, shrub, reed, tuft, marram, scree, ripple. A mark's `code` is its kind × 8, plus 4 where it is
 * dusted with snow, plus its tone (0 to 2). */
const K = { canopy: 0, reedbed: 1, scrub: 2, pool: 3, dune: 4, outcrop: 5, patch: 6, crown: 7, conifer: 8, shrub: 9, reed: 10, tuft: 11, marram: 12, scree: 13, ridge: 14, snow: 15, palm: 16, acacia: 17, ripple: 18 } as const;
const kindOf = (code: number) => Math.floor(code / 8), snowOf = (code: number) => (code & 4) !== 0;

/** One chunk of marks, metres; `box` includes everything a mark may draw. */
export interface GroundChunk { coarse: Float32Array; fine: Float32Array; box: [number, number, number, number] }
/** A chunk as a City tile row: `scale` maps metres to the normalised frame. */
export interface GroundRow { chunk: GroundChunk; scale: [number, number] }
/** A resolved ink: fill or stroke colour from the stylesheet and its opacity; `width` is a stroke's width in metres, 0 for a fill. */
export interface GroundInk { fill: string; stroke: string; opacity: number; width: number }
/** The stylesheet classes of the inks, in paint order. */
export function groundInkClasses(): { className: string; width: number }[] { return GROUND_INKS.map(name => ({ className: `saga-map-ground-${name}`, width: STROKE[name] ?? 0 })); }
/** The normalised box a row may draw into. */
export function groundRowBox(row: GroundRow): [number, number, number, number] { const [x0, y0, x1, y1] = row.chunk.box, [sx, sy] = row.scale; return [x0 * sx, y0 * sy, x1 * sx, y1 * sy]; }

/** What the placement reads, in kilometres: the City's stored geometry, its ground and the countryside's furlongs. */
export interface GroundArtSource {
	urban: UrbanGeometryV3; g: Ground; W: number; H: number; stem: string;
	/** The furlong at a point and its use (`COUNTRYSIDE_USES` index); farmed furlongs hold no illustration. */ faceAt(x: number, y: number): number; use: ArrayLike<number>;
	/** A point's distance from the City's built-up outline, kilometres. */ away(x: number, y: number): number;
	/** The radius of a circle of the City's built-up area, kilometres: the illustration reaches `GROUND_ART.reach` of it beyond the outline. */ radius: number;
}
const FARMED = (use: number) => use >= 2 && use <= 5;

/** A 32-bit hash of integers, for positional randomness. */
function hash(a: number, b: number, c = 0): number {
	let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
	h = Math.imul(h ^ h >>> 15, 0x85ebca6b); h = Math.imul(h ^ h >>> 13, 0xc2b2ae35); return (h ^ h >>> 16) >>> 0;
}
const unit = (a: number, b: number, c = 0) => hash(a, b, c) / 4294967296;
const smooth = (t: number) => { const v = Math.max(0, Math.min(1, t)); return v * v * (3 - 2 * v); };

/** How far beyond the built-up outline the ground cartography reaches for a City of this radius, kilometres. */
export function groundArtReachKm(radiusKm: number): number { return Math.min(GROUND_ART.reach.max, Math.max(GROUND_ART.reach.min, GROUND_ART.reach.radii * radiusKm)); }
/** Places the marks: a generator that yields between rows of its lattice. */
export function* groundArtSteps(src: GroundArtSource): Generator<void, { chunks: GroundChunk[]; cleared: string }> {
	const { urban: u, g, W, H, use } = src, P = u.points, salt = hash(src.stem.length, [...src.stem].reduce((s, c) => Math.imul(s, 31) + c.charCodeAt(0) | 0, 7));
	const at = (n: number): Km => [P[n * 2]! * W * 1000, P[n * 2 + 1]! * H * 1000];
	// Smooth value noise in metres, from its own square size and salt.
	const noise = (x: number, y: number, size: number, s: number): number => { const fx = x / size, fy = y / size, i = Math.floor(fx), j = Math.floor(fy), tx = smooth(fx - i), ty = smooth(fy - j), v = (a: number, b: number) => unit(a, b, salt + s);
		return (v(i, j) * (1 - tx) + v(i + 1, j) * tx) * (1 - ty) + (v(i, j + 1) * (1 - tx) + v(i + 1, j + 1) * tx) * ty; };
	// What every mark keeps clear of, metres: ways by their half widths, walls (and their glacis for anything that grows or
	// stands), river beds, and the blocks, squares and precincts of the town.
	const B = 40, bins = new Map<number, number[]>(), segs: number[] = [], slot = (i: number, j: number) => (i + 4096) * 16384 + j + 4096;
	const seg = (a: Km, b: Km, half: number, cleared: number) => { const s = segs.length / 6; segs.push(a[0], a[1], b[0], b[1], half, cleared); const r = half + cleared + 25;
		for (let i = Math.floor((Math.min(a[0], b[0]) - r) / B); i <= Math.floor((Math.max(a[0], b[0]) + r) / B); i++) for (let j = Math.floor((Math.min(a[1], b[1]) - r) / B); j <= Math.floor((Math.max(a[1], b[1]) + r) / B); j++) { const key = slot(i, j), list = bins.get(key); if (list) list.push(s); else bins.set(key, [s]); } };
	for (const s of u.streets) for (let i = 1; i < s.nodes.length; i++) seg(at(s.nodes[i - 1]!), at(s.nodes[i]!), 5.5, 0);
	for (const [list, half] of [[u.ways.street, 3.6], [u.ways.lane, 2.4], [u.ways.rural, 2]] as const) for (let i = 0; i + 1 < list.length; i += 2) seg(at(list[i]!), at(list[i + 1]!), half, 0);
	for (const lane of u.roadside ?? []) for (let i = 1; i < lane.nodes.length; i++) seg(at(lane.nodes[i - 1]!), at(lane.nodes[i]!), 2.4, 0);
	for (const w of u.walls) for (let i = 0; i < w.nodes.length - (w.closed ? 0 : 1); i++) seg(at(w.nodes[i]!), at(w.nodes[(i + 1) % w.nodes.length]!), 5, w.kind === 'precinct' ? 0 : (w.glacis ?? 0) + 6);
	for (const r of g.rivers) for (let i = 1; i < r.points.length; i++) seg([r.points[i - 1]![0] * 1000, r.points[i - 1]![1] * 1000], [r.points[i]![0] * 1000, r.points[i]![1] * 1000], r.half * 1000 * 1.2 + 1.5, 0);
	const rings: Km[][] = [...urbanBlocks(u).rings, ...u.spaces.map(s => s.nodes), ...u.institutions.map(s => s.nodes)].map(ring => ring.map(at));
	const rbins = new Map<number, number[]>(), tests = rings.map(ringContains);
	rings.forEach((ring, k) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of ring) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
		for (let i = 0; i < ring.length; i++) seg(ring[i]!, ring[(i + 1) % ring.length]!, 0, 0);
		for (let i = Math.floor(x0 / B); i <= Math.floor(x1 / B); i++) for (let j = Math.floor(y0 / B); j <= Math.floor(y1 / B); j++) { const key = slot(i, j), list = rbins.get(key); if (list) list.push(k); else rbins.set(key, [k]); } });
	// Rural sites and the terminal sites at the end of roadside lanes (a mine, a mill, a farmstead) keep their own ground.
	const sites = [...u.hamlets, ...u.farmsteads].map(s => at(s.node)).concat((u.roadside ?? []).flatMap(lane => lane.site ? [at(lane.site.node)] : []));
	/** Room at a point, metres: its distance to the nearest way, wall, bed or town edge, beyond their widths (and a glacis for
	 * `grows`), negative inside a block, square or precinct. */
	const room = (x: number, y: number, grows: boolean): number => {
		const key = slot(Math.floor(x / B), Math.floor(y / B)); for (const k of rbins.get(key) ?? []) if (tests[k]!([x, y])) return -1;
		let least = 40; for (const s of bins.get(key) ?? []) { const o = s * 6, ax = segs[o]!, ay = segs[o + 1]!, ex = segs[o + 2]! - ax, ey = segs[o + 3]! - ay, t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
			const d = Math.hypot(x - ax - t * ex, y - ay - t * ey) - segs[o + 4]! - (grows ? segs[o + 5]! : 0); if (d < least) least = d; }
		for (const [sx, sy] of sites) least = Math.min(least, Math.hypot(sx - x, sy - y) - 30);
		return least; };
	// How strongly the illustration holds at a point: whole on the town's ground and near it, thinning raggedly to nothing at its reach.
	const reach = groundArtReachKm(src.radius) * 1000;
	// On the built-up ground: its outlines and holes, by even-odd, each tested only where its box is.
	const built = u.builtUp.flatMap(area => [area.outer, ...area.holes]).map(ring => { const pts = ring.map((p): Km => [p[0] * W * 1000, p[1] * H * 1000]), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
		return { box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], test: ringContains(pts) }; });
	const inTown = (x: number, y: number): boolean => { let inside = false; for (const r of built) if (x >= r.box[0]! && x <= r.box[2]! && y >= r.box[1]! && y <= r.box[3]! && r.test([x, y])) inside = !inside; return inside; };
	const hold = (x: number, y: number): number => { if (x < 2 || y < 2 || x > W * 1000 - 2 || y > H * 1000 - 2) return 0; if (inTown(x, y)) return 1;
		const k = src.faceAt(x / 1000, y / 1000); if (k >= 0 && FARMED(use[k]!)) return 0;
		const t = src.away(x / 1000, y / 1000) * 1000 / reach + (noise(x, y, 90, 11) - .5) * .3; return t <= .55 ? 1 : 1 - smooth((t - .55) / .45); };
	// Ground and climate at a point: how cold (snow, conifers, stunted trees), how hot and how dry (palms, acacias, bare sand).
	const ground = (x: number, y: number) => { const site = g.siteAt(x / 1000, y / 1000), temp = g.temperature(site), moist = g.moisture(site);
		return { family: g.cover(site), label: g.label(site), slope: g.slope(site), wet: g.wetSite(site) || g.wet(x / 1000, y / 1000), cold: smooth((.32 - temp) / .14), hot: smooth((temp - .55) / .1), arid: smooth((.34 - moist) / .18) }; };
	const wind = unit(salt, 3) * Math.PI;
	let x0 = W * 1000, y0 = H * 1000, x1 = 0, y1 = 0;
	for (const area of u.builtUp) for (const p of area.outer) { x0 = Math.min(x0, p[0] * W * 1000); x1 = Math.max(x1, p[0] * W * 1000); y0 = Math.min(y0, p[1] * H * 1000); y1 = Math.max(y1, p[1] * H * 1000); }
	x0 = Math.max(0, x0 - reach - 60); y0 = Math.max(0, y0 - reach - 60); x1 = Math.min(W * 1000, x1 + reach + 60); y1 = Math.min(H * 1000, y1 + reach + 60);
	const fine: number[] = [], coarse: number[] = [], ponds: [number, number, number][] = [], dunes: [number, number, number][] = [];
	// Distance to water a dry place can see, metres (capped at 250): river banks and shores. Dunes stand back from it, and in a
	// desert a green strip of reeds, grass and palms follows it.
	const W8 = 80, wbins = new Map<number, number[]>(), wsegs: number[] = [];
	const wseg = (a: Km, b: Km, half: number) => { const s = wsegs.length / 5; wsegs.push(a[0], a[1], b[0], b[1], half);
		for (let i = Math.floor(Math.min(a[0], b[0]) / W8) - 3; i <= Math.floor(Math.max(a[0], b[0]) / W8) + 3; i++) for (let j = Math.floor(Math.min(a[1], b[1]) / W8) - 3; j <= Math.floor(Math.max(a[1], b[1]) / W8) + 3; j++) { const key = slot(i, j), list = wbins.get(key); if (list) list.push(s); else wbins.set(key, [s]); } };
	for (const r of g.rivers) for (let i = 1; i < r.points.length; i++) wseg([r.points[i - 1]![0] * 1000, r.points[i - 1]![1] * 1000], [r.points[i]![0] * 1000, r.points[i]![1] * 1000], r.half * 1000);
	for (const line of g.shores) for (let i = 1; i < line.length; i++) wseg([line[i - 1]![0] * 1000, line[i - 1]![1] * 1000], [line[i]![0] * 1000, line[i]![1] * 1000], 0);
	const toWater = (x: number, y: number): number => { let least = 250; for (const s of wbins.get(slot(Math.floor(x / W8), Math.floor(y / W8))) ?? []) { const o = s * 5, ax = wsegs[o]!, ay = wsegs[o + 1]!, ex = wsegs[o + 2]! - ax, ey = wsegs[o + 3]! - ay, t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
		least = Math.min(least, Math.hypot(x - ax - t * ex, y - ay - t * ey) - wsegs[o + 4]!); } return Math.max(0, least); };
	// Dunes are found by the square they stand in, so they stand apart and marks keep off them.
	const dbins = new Map<number, number[]>(), onDune = (x: number, y: number): boolean => (dbins.get(slot(Math.floor(x / 60), Math.floor(y / 60))) ?? []).some(i => Math.hypot(dunes[i]![0] - x, dunes[i]![1] - y) < dunes[i]![2] * .9);
	const addDune = (x: number, y: number, r: number) => { const i = dunes.length; dunes.push([x, y, r]); for (let a = Math.floor((x - r) / 60); a <= Math.floor((x + r) / 60); a++) for (let b = Math.floor((y - r) / 60); b <= Math.floor((y + r) / 60); b++) { const key = slot(a, b), list = dbins.get(key); if (list) list.push(i); else dbins.set(key, [i]); } };
	const duneClear = (x: number, y: number, r: number): boolean => { for (let a = Math.floor((x - r - 40) / 60); a <= Math.floor((x + r + 40) / 60); a++) for (let b = Math.floor((y - r - 40) / 60); b <= Math.floor((y + r + 40) / 60); b++) for (const i of dbins.get(slot(a, b)) ?? []) if (Math.hypot(dunes[i]![0] - x, dunes[i]![1] - y) < (dunes[i]![2] + r) * .78) return false; return true; };
	const put = (list: number[], x: number, y: number, r: number, kind: number, tone: number, aux = 0, snowy = false) => list.push(x, y, r, kind * 8 + (snowy ? 4 : 0) + tone, aux);
	/** How wooded the ground is at a point, 0 to 1: its own forest with glades, else copses in clumps as its kind of ground keeps them. */
	const wooded = (x: number, y: number, family: string, label: string, town: boolean): number => {
		if (family === 'forest') { const base = label === 'woodland' || label === 'tropical-seasonal-forest' ? .55 : .86, glade = noise(x, y, 110, 21); return (glade < .3 ? base * .2 : base) * (town ? .75 : 1); }
		const copse = smooth((noise(x, y, 85, 23) - .6) / .16), share = label === 'tundra' ? .12 : label === 'savanna' ? .2 : family === 'lowland' ? .55 : family === 'upland' ? (label === 'badlands' ? .04 : .4) : family === 'wetland' ? (label === 'swamp' ? .8 : label === 'salt-marsh' ? 0 : .1) : family === 'dryland' ? (label === 'scrubland' ? .1 : label === 'steppe' ? .03 : 0) : family === 'mountain' ? .06 : label === 'sea-cliff' ? .03 : 0;
		// Savanna trees stand scattered over the grass rather than in copses.
		return copse * share * (town ? 1.1 : 1) + (label === 'savanna' ? .035 : 0) + (town && family !== 'dryland' && label !== 'beach' && label !== 'salt-marsh' ? .025 : 0); };
	// Coarse lattice: pools, dunes, outcrops and tone patches.
	for (let gy = Math.floor(y0 / GROUND_ART.coarse); gy * GROUND_ART.coarse < y1; gy++) {
		yield;
		for (let gx = Math.floor(x0 / GROUND_ART.coarse); gx * GROUND_ART.coarse < x1 && coarse.length / 5 < GROUND_ART.mostCoarse; gx++) {
			const h1 = unit(gx, gy, salt + 1), h2 = unit(gx, gy, salt + 2), x = (gx + .1 + .8 * h1) * GROUND_ART.coarse, y = (gy + .1 + .8 * h2) * GROUND_ART.coarse, keep = hold(x, y);
			if (keep <= 0 || unit(gx, gy, salt + 3) > keep) continue;
			const here = ground(x, y); if (here.wet) continue;
			const { family, label } = here, roll = unit(gx, gy, salt + 4), size = unit(gx, gy, salt + 5), steep = here.slope >= TERRAIN_SLOPE.steep;
			if (family === 'wetland') { const pools = label === 'bog' || label === 'salt-marsh' ? .5 : label === 'swamp' ? .6 : .56;
				// Pools lie apart, each its own pond: one that would run into another is left as reeds.
				if (noise(x, y, 55, 31) > pools + .04) { const free = room(x, y, true), r = Math.min(5 + size * 7, (free - 1) / 1.2); if (r >= 3 && !ponds.some(([px, py, pr]) => Math.hypot(px - x, py - y) < (pr + r) * 1.15 + 2)) { put(coarse, x, y, r, K.pool, 0); ponds.push([x, y, r]); } continue; } }
			// Snow lies in drifts on cold ground, more the colder it is, and covers ice.
			// Snow lies in patches where it gathers, with bare ground between: irregular drifts in clusters, never a sheet or a pattern.
			const drift = family === 'ice' ? 1 : .55 * here.cold * smooth((noise(x, y, 95, 61) - .42) / .26);
			if (drift > 0 && unit(gx, gy, salt + 9) < drift && room(x, y, false) > 0) put(coarse, x + (unit(gx, gy, salt + 12) - .5) * 8, y + (unit(gx, gy, salt + 13) - .5) * 8, 4 + size * 9, K.snow, 0, wind + (unit(gx, gy, salt + 10) - .5) * 1.6);
			if (label === 'beach' || label === 'desert') {
				// Water and dunes keep apart: in a desert a green strip of reeds, grass and palms follows a river or a shore, then bare
				// sand and gravel, and only beyond that the dune fields. A beach's dunes stand back from the water's edge.
				const near = toWater(x, y), bank = label === 'desert' ? (55 + 45 * noise(x, y, 120, 55)) * (1 - .5 * here.arid) + 25 : 0;
				if (near < bank) { if (room(x, y, false) > 0) put(coarse, x, y, 10 + size * 12, K.patch, 0, unit(gx, gy, salt + 8) * Math.PI); continue; }
				const field = noise(x, y, 230, 51), turn = wind + (noise(x, y, 320, 53) - .5) * 1.4;
				if (near > bank + 35 + 45 * noise(x, y, 90, 57) && field > (label === 'desert' ? .4 : .5)) {
					// Dune fields: crescents of every size, a few to a field large, and long sinuous ridges where the sand is deepest.
					const ridge = field > .68 && roll < .45, r = ridge ? 18 + size * 22 : 5 + 24 * size * size * (label === 'desert' ? 1 : .6), free = room(x, y, false);
					// The whole dune, back and horns, keeps clear of ways and the town: its room is sampled about its footprint.
					const reachOf = r * (ridge ? 2.2 : 1.4), roomy = free > Math.min(reachOf, 30) && [0, 1, 2, 3, 4, 5, 6, 7].every(j => room(x + Math.cos(j * Math.PI / 4) * reachOf * .7, y + Math.sin(j * Math.PI / 4) * reachOf * .7, false) > reachOf * .3 + 1);
					if (roomy && duneClear(x, y, r)) { put(coarse, x, y, r, ridge ? K.ridge : K.dune, Math.floor(unit(gx, gy, salt + 6) * 3), turn + (unit(gx, gy, salt + 7) - .5) * .5); addDune(x, y, r); continue; } }
			}
			const rocky = (family === 'mountain' || family === 'ice' ? .3 : label === 'badlands' || label === 'sea-cliff' ? .3 : family === 'upland' ? .1 : label === 'desert' ? .1 : family === 'dryland' ? .06 : 0) + (steep ? .15 : 0);
			if (roll < rocky) { const free = room(x, y, true), r = Math.min(2.5 + size * 3.5, (free - .5) / 1.35); if (r >= 1.6) { put(coarse, x, y, r, K.outcrop, Math.floor(unit(gx, gy, salt + 7) * 3), unit(gx, gy, salt + 11) * Math.PI, here.cold > .25); continue; } }
			// A sward is mottled, rough and grazed; sand and dry ground lie in paler drifts.
			if (roll < rocky + .45 && room(x, y, false) > 0) { const sandy = family === 'dryland' || label === 'beach'; put(coarse, x, y, 9 + size * 14, K.patch, sandy ? 2 : noise(x, y, 40, 41) > .5 ? 1 : 0, unit(gx, gy, salt + 8) * Math.PI); }
		}
	}
	// Fine lattice: crowns, shrubs, reeds, tussocks and scree.
	for (let gy = Math.floor(y0 / GROUND_ART.fine); gy * GROUND_ART.fine < y1; gy++) {
		if (gy % 4 === 0) yield;
		for (let gx = Math.floor(x0 / GROUND_ART.fine); gx * GROUND_ART.fine < x1 && fine.length / 5 < GROUND_ART.mostFine; gx++) {
			const x = (gx + .05 + .9 * unit(gx, gy, salt + 11)) * GROUND_ART.fine, y = (gy + .05 + .9 * unit(gx, gy, salt + 12)) * GROUND_ART.fine, keep = hold(x, y);
			if (keep <= 0) continue;
			const here = ground(x, y); if (here.wet) continue;
			const { family, label } = here, town = inTown(x, y), roll = unit(gx, gy, salt + 13), size = unit(gx, gy, salt + 14), tone = Math.floor(unit(gx, gy, salt + 15) * 3);
			if (family === 'wetland' && ponds.some(([px, py, pr]) => Math.hypot(px - x, py - y) < pr * 1.2 + 1)) continue;
			if ((label === 'beach' || label === 'desert') && onDune(x, y)) continue;
			const sandy = label === 'desert' || label === 'beach', near = sandy || here.hot > .2 ? toWater(x, y) : 250, riverside = label === 'desert' && near < 70;
			const wood = riverside ? .3 + .25 * smooth((noise(x, y, 60, 59) - .3) / .4) : wooded(x, y, family, label, town), trees = wood * keep, cleared = family === 'forest' && wood < .3, snowy = here.cold > .25;
			if (roll < trees) {
				// The trees of their climate: conifers where it is cold, small on tundra and dusted with snow; palms by water and in
				// gardens where it is hot and dry, and now and then in a tropical forest; flat-topped acacias on hot dry grass and scrub.
				const dry = here.hot > .3 && (here.arid > .3 || family === 'dryland' || label === 'savanna'), other = unit(gx, gy, salt + 18);
				const kind = dry ? (near < 90 || town || label === 'desert' ? K.palm : K.acacia) : here.hot > .5 && label.startsWith('tropical') && other < .15 ? K.palm
					: here.cold > .5 || label === 'conifer-forest' || label === 'taiga' || family === 'mountain' || label === 'alpine-meadow' ? K.conifer : K.crown;
				const big = label.startsWith('tropical') ? 1.25 : 1, stunted = 1 - .35 * here.cold * (label === 'tundra' ? 1 : .5);
				const want = kind === K.palm ? 2.6 + size * 1.6 : kind === K.acacia ? 3.8 + size * 2.4 : (family === 'forest' ? 4.2 + size * 2 : 3.4 + size * 2.2) * big * stunted;
				const free = room(x, y, true), r = Math.min(want, (free - 1) / 1.5); if (r >= 1.8) put(fine, x, y, r, kind, tone, unit(gx, gy, salt + 16) * Math.PI * 2, snowy && kind !== K.palm && kind !== K.acacia);
				continue; }
			const p = (roll - trees) / Math.max(.01, 1 - trees) / Math.max(.05, keep);
			const reed = family === 'wetland' ? (label === 'salt-marsh' ? .3 : label === 'bog' ? .15 : .72) : riverside && near < 25 ? .5 : 0, ripple = sandy && !riverside ? .14 : 0;
			const tuft = family === 'wetland' ? (label === 'bog' ? .5 : .3) : family === 'forest' ? (cleared ? .12 : 0) : family === 'lowland' ? .07 : family === 'upland' ? .08 : label === 'steppe' ? .1 : family === 'mountain' || family === 'ice' ? .04 : .02;
			const shrub = label === 'scrubland' ? .16 : label === 'savanna' ? .04 : family === 'forest' ? (cleared ? .035 : 0) : family === 'upland' ? (label === 'badlands' ? .02 : .07) : family === 'wetland' ? .03 : family === 'dryland' ? .025 : family === 'lowland' ? .025 : family === 'mountain' ? .02 : 0;
			const scree = (family === 'mountain' || family === 'ice' ? .12 : label === 'badlands' ? .1 : label === 'sea-cliff' ? .1 : family === 'upland' ? .03 : family === 'dryland' ? .03 : 0) + (here.slope >= TERRAIN_SLOPE.steep ? .06 : 0);
			const marram = label === 'beach' ? .22 : 0;
			let kind = -1, want = 0, grows = true;
			if (p < reed) { kind = K.reed; want = 2 + size * 1.6; }
			else if (p < reed + ripple) { kind = K.ripple; want = 2.5 + size * 2; grows = false; }
			else if (p < reed + ripple + marram) { kind = K.marram; want = 1 + size * .6; grows = false; }
			else if (p < reed + ripple + marram + shrub) { kind = K.shrub; want = (1.3 + size * 1.3) * (1 - .3 * here.cold); }
			else if (p < reed + ripple + marram + shrub + scree) { kind = K.scree; want = .6 + size * .9; }
			else if (p < reed + ripple + marram + shrub + scree + tuft) { kind = K.tuft; want = .9 + size * .5; grows = false; }
			if (kind < 0) continue;
			const free = room(x, y, grows), r = Math.min(want, (free - .6) / 1.4); if (r >= want * .55) put(fine, x, y, r, kind, tone, kind === K.ripple ? wind + (noise(x, y, 320, 53) - .5) * 1.4 : unit(gx, gy, salt + 17) * Math.PI * 2, snowy && (kind === K.shrub || kind === K.scree));
		}
	}
	yield;
	// Masses for the far reading: the crowns, reeds and shrubs of each square gathered into one canopy, reed bed or scrub. A
	// canopy also lies under its crowns close up, as the wood's dark floor between them.
	const gathered = new Map<number, number[]>();
	for (let i = 0; i < fine.length; i += 5) { const kind = kindOf(fine[i + 3]!), into = kind === K.crown || kind === K.conifer ? 0 : kind === K.reed ? 1 : kind === K.shrub || kind === K.palm || kind === K.acacia ? 2 : -1; if (into < 0) continue;
		const key = (slot(Math.floor(fine[i]! / GROUND_ART.gather), Math.floor(fine[i + 1]! / GROUND_ART.gather))) * 4 + into, held = gathered.get(key); if (held) held.push(i); else gathered.set(key, [i]); }
	for (const [key, list] of [...gathered].sort((a, b) => a[0] - b[0])) { if (coarse.length / 5 >= GROUND_ART.mostCoarse) break;
		const into = key % 4; let sx = 0, sy = 0, sr = 0, conifers = 0, snowy = 0; for (const i of list) { sx += fine[i]!; sy += fine[i + 1]!; sr += fine[i + 2]! ** 2; if (kindOf(fine[i + 3]!) === K.conifer) conifers++; if (snowOf(fine[i + 3]!)) snowy++; }
		const x = sx / list.length, y = sy / list.length, free = room(x, y, into !== 1);
		const r = Math.min(into === 0 ? Math.max(4, Math.min(13, Math.sqrt(sr) * .9)) : Math.max(2.5, Math.min(10, Math.sqrt(sr) * .8)), (free - .5) / (into === 0 ? 1.35 : 1.15));
		if (r >= 2) put(coarse, x, y, r, into === 0 ? K.canopy : into === 1 ? K.reedbed : K.scrub, list.length % 3, conifers * 2 > list.length ? 1 : 0, snowy * 2 > list.length); }
	// Chunks, in squares of `GROUND_ART.chunk` metres.
	const chunks = new Map<number, { coarse: number[]; fine: number[]; box: [number, number, number, number] }>();
	for (const [list, which] of [[coarse, 'coarse'], [fine, 'fine']] as const) for (let i = 0; i < list.length; i += 5) {
		const x = list[i]!, y = list[i + 1]!, r = list[i + 2]!, reachOut = kindOf(list[i + 3]!) === K.ridge ? r * 2.8 : kindOf(list[i + 3]!) === K.dune || kindOf(list[i + 3]!) === K.snow ? r * 1.5 : r * 1.7 + 1, key = slot(Math.floor(x / GROUND_ART.chunk), Math.floor(y / GROUND_ART.chunk));
		let c = chunks.get(key); if (!c) { c = { coarse: [], fine: [], box: [Infinity, Infinity, -Infinity, -Infinity] }; chunks.set(key, c); }
		c[which].push(list[i]!, list[i + 1]!, list[i + 2]!, list[i + 3]!, list[i + 4]!);
		c.box = [Math.min(c.box[0], x - reachOut), Math.min(c.box[1], y - reachOut), Math.max(c.box[2], x + reachOut), Math.max(c.box[3], y + reachOut)]; }
	// Cleared ground: forest cover with no wood on it (a glade, the open ground kept about a wall) is drawn as grass, not as the
	// wood's own dark colour. One crisp outline contoured from a smooth field over the reach, never a union of blobs.
	const walls: number[] = []; for (const w of u.walls) if (w.kind !== 'precinct') for (let i = 0; i < w.nodes.length - (w.closed ? 0 : 1); i++) { const a = at(w.nodes[i]!), b = at(w.nodes[(i + 1) % w.nodes.length]!); walls.push(a[0], a[1], b[0], b[1], 11 + (w.glacis ?? 0)); }
	const field = (x: number, y: number): number => { if (hold(x, y) <= 0) return 0; const site = g.siteAt(x / 1000, y / 1000); if (g.cover(site) !== 'forest' || g.wetSite(site)) return 0;
		let v = smooth((.36 - noise(x, y, 110, 21)) / .1); for (let i = 0; i < walls.length && v < 1; i += 5) { const ax = walls[i]!, ay = walls[i + 1]!, ex = walls[i + 2]! - ax, ey = walls[i + 3]! - ay, t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
			v = Math.max(v, smooth((walls[i + 4]! + 4 - Math.hypot(x - ax - t * ex, y - ay - t * ey)) / 8)); }
		return v; };
	const cleared = yield* contour(field, x0, y0, x1, y1, Math.max(6, Math.sqrt((x1 - x0) * (y1 - y0) / 400000)), (x, y) => `${(x / (W * 1000)).toFixed(6)},${(y / (H * 1000)).toFixed(6)}`);
	return { chunks: [...chunks].sort((a, b) => a[0] - b[0]).map(([, c]) => ({ coarse: Float32Array.from(c.coarse), fine: Float32Array.from(c.fine), box: c.box })), cleared };
}
/** The closed outlines where `field` exceeds one half over a box, by marching squares on a grid of `step` metres, as path data
 * (even-odd: holes are rings of their own). The grid's border is outside, so every ring closes. */
function* contour(field: (x: number, y: number) => number, x0: number, y0: number, x1: number, y1: number, step: number, at: (x: number, y: number) => string): Generator<void, string> {
	const nx = Math.ceil((x1 - x0) / step) + 3, ny = Math.ceil((y1 - y0) / step) + 3, v = new Float32Array(nx * ny), X = (i: number) => x0 + (i - 1) * step, Y = (j: number) => y0 + (j - 1) * step;
	for (let j = 1; j < ny - 1; j++) { for (let i = 1; i < nx - 1; i++) v[j * nx + i] = field(X(i), Y(j)); if (j % 16 === 0) yield; }
	// Each crossing is named by the grid edge it lies on: 2·node for the edge to the right, 2·node + 1 for the edge below.
	const point = new Map<number, [number, number]>(), next = new Map<number, number>();
	const cross = (e: number): number => { if (!point.has(e)) { const n = e >> 1, i = n % nx, j = Math.floor(n / nx), a = v[n]!, b = e & 1 ? v[n + nx]! : v[n + 1]!, t = Math.max(.05, Math.min(.95, (.5 - a) / (b - a || 1e-9)));
		point.set(e, e & 1 ? [X(i), Y(j) + t * step] : [X(i) + t * step, Y(j)]); } return e; };
	for (let j = 0; j < ny - 1; j++) { for (let i = 0; i < nx - 1; i++) { const n = j * nx + i, a = v[n]! > .5 ? 1 : 0, b = v[n + 1]! > .5 ? 1 : 0, c = v[n + nx + 1]! > .5 ? 1 : 0, d = v[n + nx]! > .5 ? 1 : 0, code = a | b << 1 | c << 2 | d << 3; if (!code || code === 15) continue;
		const top = 2 * n, right = 2 * (n + 1) + 1, bottom = 2 * (n + nx), left = 2 * n + 1;
		// Segments run with the inside on their left, so each ring is one direction and chains end to end.
		const link = (p: number, q: number) => { next.set(cross(p), cross(q)); };
		switch (code) { case 1: link(left, top); break; case 2: link(top, right); break; case 3: link(left, right); break; case 4: link(right, bottom); break; case 5: link(left, bottom); link(right, top); break;
			case 6: link(top, bottom); break; case 7: link(left, bottom); break; case 8: link(bottom, left); break; case 9: link(bottom, top); break; case 10: link(top, left); link(bottom, right); break;
			case 11: link(bottom, right); break; case 12: link(right, left); break; case 13: link(right, top); break; case 14: link(top, left); break; } }
		if (j % 32 === 0) yield; }
	let d = ''; const done = new Set<number>();
	for (const start of next.keys()) { if (done.has(start)) continue; const ring: string[] = [];
		for (let e: number | undefined = start; e !== undefined && !done.has(e); e = next.get(e)) { done.add(e); const p = point.get(e)!; ring.push(at(p[0], p[1])); }
		if (ring.length >= 3) d += `M${ring.join('L')}Z`; }
	return d;
}
/** The chunks as City tile rows. */
export function groundArtRows(art: { chunks: readonly GroundChunk[]; cleared: string }, widthKm: number, heightKm: number): PhysicalPath[] {
	const scale: [number, number] = [1 / (widthKm * 1000), 1 / (heightKm * 1000)];
	return [...art.cleared ? [{ layer: 'urban', kind: 'ground-clearing', path: art.cleared, label: 'Cleared ground', fillRule: 'evenodd' as const }] : [],
		...art.chunks.map(chunk => ({ layer: 'urban', kind: 'ground-art', path: '', label: 'Ground', ground: { chunk, scale } }))];
}

/** Where a painter puts shapes, in metres: polygons and circles filled by an ink, strokes drawn by a stroked ink. */
interface Sink { poly(ink: number, xs: readonly number[]): void; dot(ink: number, x: number, y: number, r: number): void; seg(ink: number, ax: number, ay: number, bx: number, by: number): void }
/** Draws one chunk's marks for a resolution of `k` pixels per metre. */
function drawGround(chunk: GroundChunk, k: number, out: Sink): void {
	// A soft outline: its radius wanders by three low harmonics, so a pool, a patch or a wood's floor has lobes rather than corners.
	// Enough points that the outline stays smooth when its radius is many pixels; few where it is small.
	const blob = (ink: number, x: number, y: number, r: number, seed: number, n = 7, jitter = .3, sx = 1, sy = 1, turn = 0) => { const xs: number[] = [], c = Math.cos(turn), s = Math.sin(turn);
		const m = Math.max(n, Math.min(28, Math.ceil(r * k * .9))), p1 = unit(seed, 1, 91) * 6.28, p2 = unit(seed, 2, 91) * 6.28, p3 = unit(seed, 3, 91) * 6.28;
		for (let i = 0; i < m; i++) { const a = i * Math.PI * 2 / m, q = r * (1 + jitter * (.28 * Math.sin(a + p1) + .38 * Math.sin(2 * a + p2) + .26 * Math.sin(3 * a + p3))), u = Math.cos(a) * q * sx, v = Math.sin(a) * q * sy; xs.push(x + u * c - v * s, y + u * s + v * c); }
		out.poly(ink, xs); };
	// An angular outline, for stone.
	const stone = (ink: number, x: number, y: number, r: number, seed: number, n: number, turn: number, sy = 1) => { const xs: number[] = [], c = Math.cos(turn), s = Math.sin(turn);
		for (let i = 0; i < n; i++) { const a = (i + (unit(seed, i, 93) - .5) * .5) * Math.PI * 2 / n, q = r * (.72 + .4 * unit(seed, i, 92)), u = Math.cos(a) * q, v = Math.sin(a) * q * sy; xs.push(x + u * c - v * s, y + u * s + v * c); }
		out.poly(ink, xs); };
	const seedOf = (x: number, y: number) => hash(Math.round(x * 8), Math.round(y * 8));
	// Snow on a crown: a few white specks on its upper side, each tree its own.
	const frost = (x: number, y: number, r: number, seed: number) => { for (let j = 0; j < 4; j++) { const a = -2.2 + unit(seed, j, 11) * 2.4, d = r * (.25 + .45 * unit(seed, j, 12)); out.dot(INK.frost, x + Math.cos(a) * d, y + Math.sin(a) * d, r * (.1 + .08 * unit(seed, j, 13))); } };
	const crown = (x: number, y: number, r: number, tone: number, seed: number, light: boolean, snowy = false) => {
		out.dot(INK['crown-0'] + tone, x - .26 * r, y + .12 * r, .7 * r); out.dot(INK['crown-0'] + tone, x + .28 * r, y + .08 * r, .68 * r); out.dot(INK['crown-0'] + (tone + 1) % 3, x + .02 * r, y - .24 * r, .74 * r);
		if (light) { out.dot(INK['crown-light'], x - .3 * r, y - .3 * r, .34 * r); if (unit(seed, 2) < .5) out.dot(INK['crown-light'], x + .16 * r, y - .44 * r, .2 * r); }
		if (snowy && light) frost(x, y, r, seed); };
	// A dune, built along its crest across the wind (`turn` is downwind): a gentle windward back and a steep slip face below
	// the crest. Painted from the ground up: the shadow it casts on the sand, its back, the lit upper back, a bright sliver at the
	// crest, the slip face and a deeper band at its foot; close up, ripples follow the curve of the back. Which side is lit
	// follows how the dune faces the light (from the upper left), so a slip face turned toward it is not drawn in shadow.
	// A barchan is a crescent whose horns run downwind, with its own horns, depth and wobble; a small one is a rounded mound;
	// `long` is a transverse ridge of linked crescents, scalloped along its crest.
	const dune = (x: number, y: number, r: number, turn: number, seed: number, long: boolean) => {
		const c = Math.cos(turn), s = Math.sin(turn), at = (u: number, v: number, xs: number[]) => { xs.push(x + u * c - v * s, y + u * s + v * c); };
		const mound = !long && r < 7 && unit(seed, 70) < .45;
		// Half-widths across the wind, how far each horn trails downwind, and the depth of the back and of the slip face.
		const L1 = r * (long ? 1.3 + .9 * unit(seed, 71) : .8 + .35 * unit(seed, 71)), L2 = r * (long ? 1.3 + .9 * unit(seed, 72) : .8 + .35 * unit(seed, 72));
		const sweep1 = r * (mound ? .15 : .5 + .5 * unit(seed, 73)), sweep2 = r * (mound ? .15 : .5 + .5 * unit(seed, 74)), back = r * (long ? .7 : mound ? .8 : .85 + .35 * unit(seed, 75)), face = r * (long ? .2 : mound ? .12 : .22 + .1 * unit(seed, 76));
		const lam = r * (1.1 + .7 * unit(seed, 77)), ph = unit(seed, 78) * 6.28, p1 = unit(seed, 79) * 6.28, p2 = unit(seed, 80) * 6.28;
		const n = Math.max(12, Math.min(48, Math.ceil((L1 + L2) * k * .6))), V: number[] = [], C: number[] = [], B: number[] = [], F: number[] = [];
		for (let i = 0; i <= n; i++) {
			const v = -L1 + (L1 + L2) * i / n, t = v < 0 ? v / L1 : v / L2, body = Math.max(0, 1 - t * t), wob = 1 + .12 * Math.sin(3.1 * t + p1) + .07 * Math.sin(6.7 * t + p2);
			// A ridge's crest is a row of scallops (crescents linked at their horns); a barchan's sweeps its horns downwind.
			const scallop = Math.abs(Math.sin(Math.PI * v / lam + ph));
			V.push(v); C.push(long ? r * .42 * (Math.pow(scallop, .6) - .6) : (t < 0 ? sweep1 : sweep2) * Math.pow(Math.abs(t), 1.7) - .25 * r);
			B.push(back * Math.sqrt(body) * wob * (long ? .85 + .3 * scallop : 1));
			F.push(face * Math.pow(body, long ? .8 : .35) * (long ? .7 + .8 * (1 - scallop) : 1)); }
		const band = (ink: number, from: (i: number) => number, to: (i: number) => number) => { const xs: number[] = []; for (let i = 0; i <= n; i++) at(from(i), V[i]!, xs); for (let i = n; i >= 0; i--) at(to(i), V[i]!, xs); out.poly(ink, xs); };
		const facing = -(c + s) / Math.SQRT2, turned = facing > .35;
		band(INK['sand-shadow'], i => C[i]!, i => C[i]! + F[i]! * 1.7 + r * .04);
		band(INK['dune-mid'], i => C[i]! - B[i]!, i => C[i]!);
		band(turned ? INK['dune-mid'] : INK['dune-light'], i => C[i]! - B[i]! * .62, i => C[i]!);
		if (k * r > 2.5) band(INK['dune-crest'], i => C[i]! - B[i]! * (turned ? .06 : .13), i => C[i]!);
		band(turned ? INK['dune-light'] : INK['dune-shade'], i => C[i]!, i => C[i]! + F[i]!);
		if (k * r > 2.5 && !turned) band(INK['dune-deep'], i => C[i]! + F[i]! * .5, i => C[i]! + F[i]!);
		// Ripples across the back, broken into runs.
		if (k >= .8 && !mound) for (let row = 0; row < 6; row++) { const f = .2 + row * .13 + (unit(seed, row, 81) - .5) * .05;
			for (let i = 1; i <= n; i++) { if (unit(seed, row * 64 + i, 82) < .3) continue; const a: number[] = [], z: number[] = []; at(C[i - 1]! - B[i - 1]! * f, V[i - 1]!, a); at(C[i]! - B[i]! * f, V[i]!, z); out.seg(INK.ripple, a[0]!, a[1]!, z[0]!, z[1]!); } } };
	// A palm seen from above: fronds radiating from its crown, alternately lit, over its shadow.
	const palm = (x: number, y: number, r: number, turn: number, seed: number, light: boolean) => {
		const n = 7; for (let pass = 0; pass < 2; pass++) for (let j = 0; j < n; j++) {
			const a = turn + j * Math.PI * 2 / n + (unit(seed, j, 41) - .5) * .4, l = r * (.85 + .3 * unit(seed, j, 42)), bend = (unit(seed, j, 43) - .5) * .5, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(a + bend), sb = Math.sin(a + bend);
			const ox = pass ? 0 : .5 * r, oy = pass ? 0 : .62 * r, w = l * .2;
			const xs = [x + ox, y + oy, x + ox + ca * l * .45 - sa * w, y + oy + sa * l * .45 + ca * w, x + ox + cb * l, y + oy + sb * l, x + ox + ca * l * .45 + sa * w, y + oy + sa * l * .45 - ca * w];
			out.poly(pass ? (j % 2 && light ? INK['palm-light'] : INK.palm) : INK.shadow, xs); }
		out.dot(INK['reed-head'], x, y, r * .14); };
	// An acacia: a broad flat crown, lacy at its edge, light on its upper side.
	const acacia = (x: number, y: number, r: number, turn: number, seed: number, light: boolean) => {
		blob(INK.shadow, x + .45 * r, y + .55 * r, r, seed + 7, 9, .3, 1.35, .7, turn * .2);
		blob(INK.acacia, x, y, r, seed, 10, .35, 1.35, .75, turn * .2);
		for (let j = 0; j < 5; j++) { const a = unit(seed, j, 51) * 6.28; out.dot(INK.acacia, x + Math.cos(a) * r * 1.15, y + Math.sin(a) * r * .7, r * .22); }
		if (light) blob(INK['acacia-light'], x - .3 * r, y - .2 * r, .55 * r, seed + 3, 8, .4, 1.3, .7, turn * .2); };
	const c = chunk.coarse;
	for (let i = 0; i < c.length; i += 5) {
		const x = c[i]!, y = c[i + 1]!, r = c[i + 2]!, kind = kindOf(c[i + 3]!), tone = c[i + 3]! % 4, snowy = snowOf(c[i + 3]!), aux = c[i + 4]!, seed = seedOf(x, y);
		if (kind === K.canopy) { blob(INK.shadow, x + .32 * r, y + .42 * r, 1.08 * r, seed + 1, 8, .2); blob(INK.floor, x, y, 1.05 * r, seed, 8, .2);
			if (k < GROUND_ART.crowns) { if (aux) { blob(INK.conifer, x, y, .9 * r, seed + 2, 9, .4); if (k * r > 2) out.dot(INK['crown-light'], x - .3 * r, y - .3 * r, .3 * r); if (snowy && k * r > 1.5) frost(x, y, .9 * r, seed); } else crown(x, y, .92 * r, tone, seed, k * r > 2.5, snowy); } }
		else if (kind === K.snow) { const sx = 1.2 + .5 * unit(seed, 61), sy = .7 + .2 * unit(seed, 62); blob(INK['snow-shade'], x + .05 * r, y + .14 * r, r, seed + 4, 14, .75, sx, sy, aux); blob(INK.snow, x, y, .94 * r, seed + 4, 14, .75, sx, sy * .95, aux); }
		else if (kind === K.ridge) dune(x, y, r, aux, seed, true);
		else if (kind === K.reedbed) { if (k < GROUND_ART.reeds) blob(INK['reed-mass'], x, y, r, seed, 7, .35); }
		else if (kind === K.scrub) { if (k < GROUND_ART.crowns) { blob(INK.shadow, x + .3 * r, y + .4 * r, .9 * r, seed + 1, 7, .35); blob(INK.scrub, x, y, .9 * r, seed, 7, .4); if (snowy && k * r > 1.5) frost(x, y, .9 * r, seed); } }
		else if (kind === K.pool) { blob(INK['pool-rim'], x, y, 1.16 * r, seed + 3, 12, .35); blob(INK.pool, x, y, r, seed + 3, 12, .35); }
		else if (kind === K.dune) dune(x, y, r, aux, seed, false);
		else if (kind === K.outcrop) { const turn = aux; stone(INK['rock-shade'], x + .28 * r, y + .34 * r, r, seed, 7, turn, .8); stone(INK.rock, x, y, r, seed, 7, turn, .8);
			if (k * r > 1.5) out.poly(INK['rock-light'], [x - .7 * r, y - .1 * r, x - .1 * r, y - .62 * r, x + .2 * r, y - .2 * r]); if (snowy && k * r > 1.5) out.poly(INK.snow, [x - .75 * r, y - .2 * r, x - .15 * r, y - .7 * r, x + .45 * r, y - .45 * r, x - .05 * r, y - .3 * r]); }
		else if (kind === K.patch) blob(tone === 2 ? INK.sand : tone === 1 ? INK['grass-light'] : INK['grass-dark'], x, y, r, seed, 10, .5, 1.3, .8, aux);
	}
	if (k < Math.min(GROUND_ART.crowns, GROUND_ART.reeds) * .75) return;
	const f = chunk.fine;
	for (let i = 0; i < f.length; i += 5) {
		const x = f[i]!, y = f[i + 1]!, r = f[i + 2]!, kind = kindOf(f[i + 3]!), tone = f[i + 3]! % 4, snowy = snowOf(f[i + 3]!), aux = f[i + 4]!, seed = seedOf(x, y);
		if (kind === K.crown) { if (k < GROUND_ART.crowns) continue; out.dot(INK.shadow, x + .38 * r, y + .5 * r, .95 * r); crown(x, y, r, tone, seed, k >= GROUND_ART.light, snowy); }
		else if (kind === K.palm) { if (k < GROUND_ART.crowns) continue; palm(x, y, r, aux, seed, k >= GROUND_ART.light); }
		else if (kind === K.acacia) { if (k < GROUND_ART.crowns) continue; acacia(x, y, r, aux, seed, k >= GROUND_ART.light); }
		else if (kind === K.ripple) { if (k < GROUND_ART.tufts) continue; const c = Math.cos(aux + Math.PI / 2), s = Math.sin(aux + Math.PI / 2), nx = Math.cos(aux), ny = Math.sin(aux);
			for (let j = -1; j <= 1; j++) { const ox = x + nx * j * r * .35, oy = y + ny * j * r * .35; let px = ox - c * r, py = oy - s * r; for (let q = 1; q <= 4; q++) { const t = -1 + q / 2, bow = (1 - t * t) * r * .12, qx = ox + c * t * r + nx * bow, qy = oy + s * t * r + ny * bow; out.seg(INK.ripple, px, py, qx, qy); px = qx; py = qy; } } }
		else if (kind === K.conifer) { if (k < GROUND_ART.crowns) continue; out.dot(INK.shadow, x + .4 * r, y + .52 * r, .85 * r);
			const xs: number[] = []; for (let j = 0; j < 14; j++) { const a = aux + j * Math.PI / 7, q = j % 2 ? .52 * r : r; xs.push(x + Math.cos(a) * q, y + Math.sin(a) * q); } out.poly(INK.conifer, xs);
			// Its lit side: a smaller star toward the light on most trees, never the same mark on every one.
			if (k >= GROUND_ART.light && unit(seed, 4) < .7) { const ys: number[] = [], q = .42 + unit(seed, 5) * .12; for (let j = 0; j < 10; j++) { const a = aux + j * Math.PI / 5, d = (j % 2 ? .5 : 1) * r * q; ys.push(x - .22 * r + Math.cos(a) * d, y - .24 * r + Math.sin(a) * d); } out.poly(INK['crown-light'], ys); }
			if (snowy && k >= GROUND_ART.light) frost(x, y, .85 * r, seed); }
		else if (kind === K.shrub) { if (k < GROUND_ART.crowns) continue; out.dot(INK.shadow, x + .35 * r, y + .45 * r, .8 * r); out.dot(INK.shrub, x - .2 * r, y + .05 * r, .62 * r); out.dot(INK.shrub, x + .25 * r, y - .1 * r, .58 * r);
			if (k >= GROUND_ART.light) out.dot(INK['shrub-light'], x - .2 * r, y - .25 * r, .26 * r); if (snowy && k >= GROUND_ART.light) frost(x, y, .7 * r, seed); }
		else if (kind === K.reed) { if (k < GROUND_ART.reeds) continue;
			for (let j = 0; j < 6; j++) { const a = -Math.PI / 2 + (j - 2.5) * .26 + (unit(seed, j, 5) - .5) * .2, l = r * (1.1 + unit(seed, j, 6) * .5), bx = x + (j - 2.5) * .12 * r, ex = bx + Math.cos(a) * l, ey = y + Math.sin(a) * l;
				out.seg(INK.reed, bx, y, ex, ey); if (k >= 1 && j % 2) out.dot(INK['reed-head'], ex, ey, .18 * r); } }
		else if (kind === K.tuft || kind === K.marram) { if (k < GROUND_ART.tufts) continue; const ink = kind === K.marram ? INK.marram : INK.tuft;
			if (kind === K.tuft) out.dot(INK.scrub, x, y - .1 * r, .32 * r);
			for (let j = 0; j < 5; j++) { const a = -Math.PI / 2 + (j - 2) * .38 + (unit(seed, j, 7) - .5) * .2; out.seg(ink, x, y, x + Math.cos(a) * r, y + Math.sin(a) * r * (kind === K.marram ? 1.3 : 1)); } }
		else if (kind === K.scree) { if (k < .5) continue; stone(INK['rock-shade'], x + .3 * r, y + .35 * r, r, seed, 5, aux); stone(INK.rock, x, y, r, seed, 5, aux); if (k * r > 3) out.poly(snowy ? INK.snow : INK['rock-light'], [x - .6 * r, y - .05 * r, x - .1 * r, y - .55 * r, x + .1 * r, y - .15 * r]); }
	}
}
/** Draws a row on a tile whose context maps the normalised frame to its pixels; false where nothing of it is for this resolution. */
export function paintGroundRow(ctx: CanvasRenderingContext2D, row: GroundRow, inks: readonly GroundInk[]): boolean {
	const k = Math.abs(ctx.getTransform().a) * row.scale[0], paths: (Path2D | null)[] = inks.map(() => null), path = (ink: number) => paths[ink] ?? (paths[ink] = new Path2D());
	drawGround(row.chunk, k, {
		poly: (ink, xs) => { const p = path(ink); p.moveTo(xs[0]!, xs[1]!); for (let i = 2; i < xs.length; i += 2) p.lineTo(xs[i]!, xs[i + 1]!); p.closePath(); },
		dot: (ink, x, y, r) => { const p = path(ink); if (r * k < 1) p.rect(x - r, y - r, 2 * r, 2 * r); else { p.moveTo(x + r, y); p.arc(x, y, r, 0, Math.PI * 2); } },
		seg: (ink, ax, ay, bx, by) => { const p = path(ink); p.moveTo(ax, ay); p.lineTo(bx, by); },
	});
	if (!paths.some(Boolean)) return false;
	ctx.save(); ctx.transform(row.scale[0], 0, 0, row.scale[1], 0, 0);
	paths.forEach((p, i) => { if (!p) return; const ink = inks[i]!; ctx.globalAlpha = ink.opacity;
		if (ink.width > 0) { if (ink.stroke === 'none') return; ctx.strokeStyle = ink.stroke; ctx.lineWidth = Math.max(ink.width, .5 / k); ctx.lineCap = 'round'; ctx.stroke(p); }
		else if (ink.fill !== 'none') { ctx.fillStyle = ink.fill; ctx.fill(p, 'nonzero'); } });
	ctx.restore();
	return true;
}
/** The same row as SVG path data per ink, in metres beneath `transform`; `k` is the tile's pixels per metre. */
export function groundRowSvg(row: GroundRow, k: number): { transform: string; paths: { ink: number; d: string }[] } {
	const parts: string[][] = [], v = (n: number) => Number(n.toFixed(2)), at = (ink: number) => parts[ink] ?? (parts[ink] = []);
	drawGround(row.chunk, k, {
		poly: (ink, xs) => { let d = `M${v(xs[0]!)},${v(xs[1]!)}`; for (let i = 2; i < xs.length; i += 2) d += `L${v(xs[i]!)},${v(xs[i + 1]!)}`; at(ink).push(d + 'Z'); },
		dot: (ink, x, y, r) => { at(ink).push(`M${v(x - r)},${v(y)}a${v(r)},${v(r)} 0 1 0 ${v(2 * r)},0a${v(r)},${v(r)} 0 1 0 ${v(-2 * r)},0Z`); },
		seg: (ink, ax, ay, bx, by) => { at(ink).push(`M${v(ax)},${v(ay)}L${v(bx)},${v(by)}`); },
	});
	const paths: { ink: number; d: string }[] = []; parts.forEach((list, ink) => { if (list?.length) paths.push({ ink, d: list.join('') }); });
	return { transform: `scale(${row.scale[0]} ${row.scale[1]})`, paths };
}
/** Bytes the marks of these rows hold. */
export function groundBytes(rows: readonly GroundRow[]): number { return rows.reduce((sum, r) => sum + r.chunk.coarse.byteLength + r.chunk.fine.byteLength, 0); }
