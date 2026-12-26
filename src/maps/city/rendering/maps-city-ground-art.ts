import type { UrbanGeometryV3 } from '../maps-city';
import { urbanBlocks } from '../maps-city';
import type { PhysicalGround } from '../generation/maps-city-urban';
import type { Km } from '../generation/maps-city-blocks';
import { ringContains } from '../generation/maps-city-fields';
import { TERRAIN_SLOPE } from '../../landscape/maps-v2-taxonomy';
import type { PhysicalPath } from '../../rendering/maps-render-model';

/** Ground cartography of a settlement map (docs/maps-city.md and docs/maps-village.md, Ground cartography). The rules and the painter
 * serve both; what follows is the City's, and a Village's differences hang on its site's `country`. A City's is a 2.5D illustration of the unbuilt ground inside
 * the City's footprint and of the uncultivated ground a short way around it, drawn from the ground the City stands on. Woods
 * are a shadowed floor under overlapping lobed crowns, broadleaf or conifer as the ground's own cover is; marsh is pools with
 * reed beds and tussocks; grass is a mottled sward with a few trees and copses, and inside the town a green with its own
 * trees; dry, rocky and sandy ground has scrub, outcrops and scree, and dunes with marram. Presentation only: the City, its
 * countryside and its ground are read and never changed.
 *
 * Every mark is stored as five numbers (`x`, `y` and size in metres, `code` = kind × 8 + 4 with snow + tone, `aux`) in two sets: **coarse**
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
export const GROUND_INKS = ['grass-dark', 'grass-light', 'sand', 'snow-shade', 'snow', 'shadow', 'floor', 'pool-rim', 'pool', 'sand-shadow', 'dune-mid', 'dune-light', 'dune-crest', 'dune-shade', 'dune-deep', 'rock-shade', 'rock', 'rock-light', 'crag-base', 'crag-0', 'crag-1', 'crag-2', 'crag-3', 'crag-4', 'crag-5', 'crag-snow', 'crag-moss', 'crag-crack', 'reed-mass', 'scrub', 'shrub', 'shrub-light', 'acacia', 'acacia-light', 'stool-0', 'stool-1', 'stool-2', 'stool-light', 'crown-0', 'crown-1', 'crown-2', 'conifer', 'palm', 'palm-light', 'crown-light', 'conifer-light', 'frost', 'reed', 'reed-head', 'tuft', 'marram', 'ripple', 'bloom', 'bloom-pale'] as const;
type InkName = typeof GROUND_INKS[number];
const INK = Object.fromEntries(GROUND_INKS.map((name, i) => [name, i])) as Record<InkName, number>;
/** Stroke widths on the ground, metres; every other ink is a fill. */
const STROKE: Partial<Record<InkName, number>> = { reed: .34, tuft: .3, marram: .3, ripple: .28, 'crag-crack': .16 };
/** Kinds of mark. Coarse: canopy, reed bed, scrub, pool, dune (a barchan), ridge (a transverse dune), outcrop, patch, snow drift.
 * Fine: crown, conifer, palm, acacia, shrub, reed, tuft, marram, scree, ripple. A mark's `code` is its kind × 8, plus 4 where it is
 * dusted with snow, plus its tone (0 to 2). */
const K = { canopy: 0, reedbed: 1, scrub: 2, pool: 3, dune: 4, outcrop: 5, patch: 6, crown: 7, conifer: 8, shrub: 9, reed: 10, tuft: 11, marram: 12, scree: 13, ridge: 14, snow: 15, palm: 16, acacia: 17, ripple: 18, stool: 19, coppice: 20, crag: 21, bloom: 22 } as const;
const kindOf = (code: number) => Math.floor(code / 8), snowOf = (code: number) => (code & 4) !== 0;

/** One chunk of marks, metres; `box` includes everything a mark may draw. */
export interface GroundChunk { coarse: Float32Array; fine: Float32Array; box: [number, number, number, number] }
/** A chunk as a City tile row: `scale` maps metres to the normalised frame. */
export interface GroundRow { chunk: GroundChunk; scale: [number, number]; /** Only the chunk's coarse or fine marks: a countryside paints the
	 * floors and masses of every chunk before any crown, so no chunk's floor lies over its neighbour's trees. */ part?: 'coarse' | 'fine' }
/** A resolved ink: fill or stroke colour from the stylesheet and its opacity; `width` is a stroke's width in metres, 0 for a fill. */
export interface GroundInk { fill: string; stroke: string; opacity: number; width: number }
/** The stylesheet classes of the inks, in paint order. */
export function groundInkClasses(): { className: string; width: number }[] { return GROUND_INKS.map(name => ({ className: `saga-map-ground-${name}`, width: STROKE[name] ?? 0 })); }
/** The normalised box a row may draw into. */
export function groundRowBox(row: GroundRow): [number, number, number, number] { const [x0, y0, x1, y1] = row.chunk.box, [sx, sy] = row.scale; return [x0 * sx, y0 * sy, x1 * sx, y1 * sy]; }

/** What the placement reads, in kilometres: the City's stored geometry, its ground and the countryside's furlongs. */
export interface GroundArtSource {
	urban: UrbanGeometryV3; g: PhysicalGround; W: number; H: number; stem: string;
	/** The furlong at a point and its use (`COUNTRYSIDE_USES` index); farmed furlongs hold no illustration. */ faceAt(x: number, y: number): number; use: ArrayLike<number>;
	/** A point's distance from the City's built-up outline, kilometres. */ away(x: number, y: number): number;
	/** The radius of a circle of the City's built-up area, kilometres: the illustration reaches `GROUND_ART.reach` of it beyond the outline. */ radius: number;
}
const FARMED = (use: number) => use >= 2 && use <= 5;
/** What an accepted land use makes of the ground where it lies, whatever grows there by nature: a wood is wooded, a common or a
 * meadow is grass, coppice stands in compartments of different ages. */
export type GroundLand = 'wood' | 'coppice' | 'common' | 'meadow' | 'pasture' | 'open';
/** One map's ground as the placement asks about it, in metres of its frame: the City's (`citySite`) or a Village's
 * (`villageGroundSite`). The rules and the painter are the same for both; only what stands on the ground differs. */
export interface GroundArtSite {
	g: PhysicalGround; W: number; H: number; stem: string;
	/** Room at a point: its distance to the nearest thing it must keep clear of, negative inside one; `grows` for what grows or stands. */ room: (x: number, y: number, grows: boolean) => number;
	/** How strongly the illustration holds at a point, 0 to 1. */ hold: (x: number, y: number) => number;
	/** On a town's built-up ground, where open ground reads as greens and gardens. */ inTown: (x: number, y: number) => boolean;
	/** The box the lattices cover. */ bounds: [number, number, number, number];
	/** Ground kept open for another reason than a glade (a wall's glacis), 0 to 1. */ cleared?: (x: number, y: number) => number;
	/** The accepted land use at a point. */ land?: (x: number, y: number) => GroundLand | null;
	/** The illustration is the map's whole countryside rather than a band about a town: its marks keep inside the ground they lie
	 * on, its woods vary by stand and its chunks are smaller. */ country?: { chunk: number; mostFine: number; mostCoarse: number; /** Widens the lattices and the trees on a very large frame, 1 or more. */ pitch: number };
}

/** A 32-bit hash of integers, for positional randomness. */
function hash(a: number, b: number, c = 0): number {
	let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
	h = Math.imul(h ^ h >>> 15, 0x85ebca6b); h = Math.imul(h ^ h >>> 13, 0xc2b2ae35); return (h ^ h >>> 16) >>> 0;
}
const unit = (a: number, b: number, c = 0) => hash(a, b, c) / 4294967296;
const smooth = (t: number) => { const v = Math.max(0, Math.min(1, t)); return v * v * (3 - 2 * v); };

/** How far beyond the built-up outline the ground cartography reaches for a City of this radius, kilometres. */
export function groundArtReachKm(radiusKm: number): number { return Math.min(GROUND_ART.reach.max, Math.max(GROUND_ART.reach.min, GROUND_ART.reach.radii * radiusKm)); }
export interface GroundArt { chunks: GroundChunk[]; cleared: string; /** A countryside's sheets: broad tones of its ground as outlines, by kind, in paint order. */ sheets?: { kind: string; path: string }[] }
const saltOf = (stem: string) => hash(stem.length, [...stem].reduce((s, c) => Math.imul(s, 31) + c.charCodeAt(0) | 0, 7));
/** Smooth value noise in metres, from its own square size and salt. */
const noiseOf = (salt: number) => (x: number, y: number, size: number, s: number): number => { const fx = x / size, fy = y / size, i = Math.floor(fx), j = Math.floor(fy), tx = smooth(fx - i), ty = smooth(fy - j), v = (a: number, b: number) => unit(a, b, salt + s);
	return (v(i, j) * (1 - tx) + v(i + 1, j) * tx) * (1 - ty) + (v(i, j + 1) * (1 - tx) + v(i + 1, j + 1) * tx) * ty; };
/** The noise a map's marks are placed by. */
export function groundNoise(stem: string): (x: number, y: number, size: number, s: number) => number { return noiseOf(saltOf(stem)); }
const SLOT = (i: number, j: number) => (i + 4096) * 16384 + j + 4096;
/** Places a City's marks: a generator that yields between rows of its lattice. */
export function groundArtSteps(src: GroundArtSource): Generator<void, GroundArt> { return placeGroundArt(citySite(src)); }
/** A City's ground: clear of its streets, walls, blocks, squares, precincts and rural sites, whole on the built-up ground and
 * thinning out beyond it, and never on a furlong somebody farms. */
function citySite(src: GroundArtSource): GroundArtSite {
	const { urban: u, g, W, H, use } = src, P = u.points, noise = noiseOf(saltOf(src.stem)), slot = SLOT;
	const at = (n: number): Km => [P[n * 2]! * W * 1000, P[n * 2 + 1]! * H * 1000];
	// What every mark keeps clear of, metres: ways by their half widths, walls (and their glacis for anything that grows or
	// stands), river beds, and the blocks, squares and precincts of the town.
	const B = 40, bins = new Map<number, number[]>(), segs: number[] = [];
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
	let x0 = W * 1000, y0 = H * 1000, x1 = 0, y1 = 0;
	for (const area of u.builtUp) for (const p of area.outer) { x0 = Math.min(x0, p[0] * W * 1000); x1 = Math.max(x1, p[0] * W * 1000); y0 = Math.min(y0, p[1] * H * 1000); y1 = Math.max(y1, p[1] * H * 1000); }
	x0 = Math.max(0, x0 - reach - 60); y0 = Math.max(0, y0 - reach - 60); x1 = Math.min(W * 1000, x1 + reach + 60); y1 = Math.min(H * 1000, y1 + reach + 60);
	// The open ground kept about a wall is grass where the forest was cleared for it.
	const walls: number[] = []; for (const w of u.walls) if (w.kind !== 'precinct') for (let i = 0; i < w.nodes.length - (w.closed ? 0 : 1); i++) { const a = at(w.nodes[i]!), b = at(w.nodes[(i + 1) % w.nodes.length]!); walls.push(a[0], a[1], b[0], b[1], 11 + (w.glacis ?? 0)); }
	const cleared = (x: number, y: number): number => { let v = 0; for (let i = 0; i < walls.length && v < 1; i += 5) { const ax = walls[i]!, ay = walls[i + 1]!, ex = walls[i + 2]! - ax, ey = walls[i + 3]! - ay, t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
		v = Math.max(v, smooth((walls[i + 4]! + 4 - Math.hypot(x - ax - t * ex, y - ay - t * ey)) / 8)); } return v; };
	return { g, W, H, stem: src.stem, room, hold, inTown, bounds: [x0, y0, x1, y1], cleared };
}
/** Below this a wood of a countryside opens into a glade (its noise runs from 0 to 1). */
const GLADE = .23;
/** Compartments of a coppice, metres across: each is cut in its own year, so neighbours stand at different heights. */
const COUPE = 58;
/** Places the marks of a site: a generator that yields between rows of its lattice. */
export function* placeGroundArt(site: GroundArtSite): Generator<void, GroundArt> {
	const { g, W, H, room, hold, inTown, country } = site, [x0, y0, x1, y1] = site.bounds, salt = saltOf(site.stem), noise = noiseOf(salt), slot = SLOT;
	const most = country ?? GROUND_ART, pitch = country?.pitch ?? 1, FINE = GROUND_ART.fine * pitch, COARSE = GROUND_ART.coarse * pitch, GATHER = GROUND_ART.gather * pitch;
	// Ground and climate at a point: how cold (snow, conifers, stunted trees), how hot and how dry (palms, acacias, bare sand). An
	// accepted land use decides whether it is wooded or grass; the climate is always the ground's own.
	const climates = new Map<number, { cold: number; hot: number; arid: number; family: string; label: string }>();
	const climate = (at: number) => { let c = climates.get(at); if (!c) { const temp = g.temperature(at), moist = g.moisture(at); c = { cold: smooth((.32 - temp) / .14), hot: smooth((temp - .55) / .1), arid: smooth((.34 - moist) / .18), family: g.cover(at), label: g.label(at) }; climates.set(at, c); } return c; };
	const ground = (x: number, y: number) => { const at = g.siteAt(x / 1000, y / 1000), land = site.land?.(x, y) ?? null, { cold, hot, arid } = climate(at); let { family, label } = climate(at);
		if (land === 'wood' && family !== 'forest') { label = family === 'wetland' ? 'swamp' : cold > .5 ? 'conifer-forest' : 'broadleaf-forest'; if (family !== 'wetland') family = 'forest'; }
		else if (land && land !== 'wood' && land !== 'coppice' && family === 'forest') { family = 'lowland'; label = 'grassland'; }
		return { family, label, land, slope: g.slope(at), wet: g.wetSite(at) || !country && g.wet(x / 1000, y / 1000), cold, hot, arid }; };
	const wind = unit(salt, 3) * Math.PI;
	// Where a wood opens and where trees gather. A countryside shows whole outlines of it, so its noise is turned off the axes and
	// has a second, finer grain; a City's is as it was accepted.
	const drift = (x: number, y: number, size: number, s: number): number => { if (!country) return noise(x, y, size, s); const u = x * .809 - y * .588, v = x * .588 + y * .809; return noise(u, v, size, s) * .68 + noise(v, u, size * .41, s + 100) * .32; };
	const fine: number[] = [], coarse: number[] = [], dunes: [number, number, number][] = [];
	// Ponds by the square they lie in: no pond reaches a further square than the next.
	const pbins = new Map<number, [number, number, number][]>(), nearPond = (x: number, y: number, meets: (d: number, r: number) => boolean): boolean => { const a = Math.floor(x / 40), b = Math.floor(y / 40);
		for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) for (const [px, py, pr] of pbins.get(slot(i, j)) ?? []) if (meets(Math.hypot(px - x, py - y), pr)) return true; return false; };
	const addPond = (x: number, y: number, r: number) => { const key = slot(Math.floor(x / 40), Math.floor(y / 40)), list = pbins.get(key); if (list) list.push([x, y, r]); else pbins.set(key, [[x, y, r]]); };
	// Distance to water a dry place can see, metres (capped at 250): river banks and shores. Dunes stand back from it, and in a
	// desert a green strip of reeds, grass and palms follows it.
	const W8 = 80, wbins = new Map<number, number[]>(), wsegs: number[] = [];
	const wseg = (a: Km, b: Km, half: number) => { const s = wsegs.length / 5; wsegs.push(a[0], a[1], b[0], b[1], half);
		for (let i = Math.floor(Math.min(a[0], b[0]) / W8) - 3; i <= Math.floor(Math.max(a[0], b[0]) / W8) + 3; i++) for (let j = Math.floor(Math.min(a[1], b[1]) / W8) - 3; j <= Math.floor(Math.max(a[1], b[1]) / W8) + 3; j++) { const key = slot(i, j), list = wbins.get(key); if (list) list.push(s); else wbins.set(key, [s]); } };
	for (const r of g.rivers) for (let i = 1; i < r.points.length; i++) wseg([r.points[i - 1]![0] * 1000, r.points[i - 1]![1] * 1000], [r.points[i]![0] * 1000, r.points[i]![1] * 1000], r.half * 1000);
	for (const line of country ? g.lakeShores() : g.shores) for (let i = 1; i < line.length; i++) wseg([line[i - 1]![0] * 1000, line[i - 1]![1] * 1000], [line[i]![0] * 1000, line[i]![1] * 1000], 0);
	const toWater = (x: number, y: number): number => { let least = 250; for (const s of wbins.get(slot(Math.floor(x / W8), Math.floor(y / W8))) ?? []) { const o = s * 5, ax = wsegs[o]!, ay = wsegs[o + 1]!, ex = wsegs[o + 2]! - ax, ey = wsegs[o + 3]! - ay, t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
		least = Math.min(least, Math.hypot(x - ax - t * ex, y - ay - t * ey) - wsegs[o + 4]!); } return Math.max(0, least); };
	// Dunes are found by the square they stand in, so they stand apart and marks keep off them.
	const dbins = new Map<number, number[]>(), onDune = (x: number, y: number): boolean => (dbins.get(slot(Math.floor(x / 60), Math.floor(y / 60))) ?? []).some(i => Math.hypot(dunes[i]![0] - x, dunes[i]![1] - y) < dunes[i]![2] * .9);
	const addDune = (x: number, y: number, r: number) => { const i = dunes.length; dunes.push([x, y, r]); for (let a = Math.floor((x - r) / 60); a <= Math.floor((x + r) / 60); a++) for (let b = Math.floor((y - r) / 60); b <= Math.floor((y + r) / 60); b++) { const key = slot(a, b), list = dbins.get(key); if (list) list.push(i); else dbins.set(key, [i]); } };
	const duneClear = (x: number, y: number, r: number): boolean => { for (let a = Math.floor((x - r - 40) / 60); a <= Math.floor((x + r + 40) / 60); a++) for (let b = Math.floor((y - r - 40) / 60); b <= Math.floor((y + r + 40) / 60); b++) for (const i of dbins.get(slot(a, b)) ?? []) if (Math.hypot(dunes[i]![0] - x, dunes[i]![1] - y) < (dunes[i]![2] + r) * .78) return false; return true; };
	const put = (list: number[], x: number, y: number, r: number, kind: number, tone: number, aux = 0, snowy = false) => list.push(x, y, r, kind * 8 + (snowy ? 4 : 0) + tone, aux);
	/** How wooded the ground is at a point, 0 to 1: its own forest with glades, else copses in clumps as its kind of ground keeps them. */
	const wooded = (x: number, y: number, family: string, label: string, town: boolean, land: GroundLand | null): number => {
		if (country && (land === 'wood' || !land && family === 'forest')) return drift(x, y, 120, 21) < GLADE && family !== 'wetland' ? .05 : label === 'swamp' ? .7 : label === 'woodland' || label === 'tropical-seasonal-forest' ? .74 : .94;
		if (country && !land && (label === 'grassland' || family === 'upland' && label !== 'badlands')) return smooth((drift(x, y, 85, 23) - .62) / .12) * .42 + .006;
		if (land === 'open' || land === 'pasture') return land === 'pasture' ? .005 : 0;
		if (land && land !== 'wood') { const share = label === 'tundra' ? .1 : family === 'wetland' ? .1 : family === 'lowland' || family === 'upland' ? (land === 'meadow' ? .14 : .4) : family === 'mountain' ? .06 : family === 'dryland' ? .05 : .03; return smooth((drift(x, y, 85, 23) - .58) / .14) * share + (land === 'meadow' ? .003 : .012); }
		if (family === 'forest') { const base = label === 'woodland' || label === 'tropical-seasonal-forest' ? .55 : .86, glade = noise(x, y, 110, 21); return (glade < .3 ? base * .2 : base) * (town ? .75 : 1); }
		const copse = smooth((noise(x, y, 85, 23) - .6) / .16), share = label === 'tundra' ? .12 : label === 'savanna' ? .2 : family === 'lowland' ? .55 : family === 'upland' ? (label === 'badlands' ? .04 : .4) : family === 'wetland' ? (label === 'swamp' ? .8 : label === 'salt-marsh' ? 0 : .1) : family === 'dryland' ? (label === 'scrubland' ? .1 : label === 'steppe' ? .03 : 0) : family === 'mountain' ? .06 : label === 'sea-cliff' ? .03 : 0;
		// Savanna trees stand scattered over the grass rather than in copses.
		return copse * share * (town ? 1.1 : 1) + (label === 'savanna' ? .035 : 0) + (town && family !== 'dryland' && label !== 'beach' && label !== 'salt-marsh' ? .025 : 0); };
	// Crags stand apart, and nothing grows on one: each is found by the square it stands in, as an ellipse along its ledge.
	const cbins = new Map<number, [number, number, number, number][]>(), nearCrag = (x: number, y: number, grow: number): boolean => { const a = Math.floor(x / 60), b = Math.floor(y / 60);
		for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) for (const [cx, cy, r, turn] of cbins.get(slot(i, j)) ?? []) { const c = Math.cos(turn), s = Math.sin(turn), dx = x - cx, dy = y - cy; if (Math.hypot((dy * c - dx * s) / (1.5 * r + grow), (dx * c + dy * s) / (.95 * r + grow)) < 1) return true; } return false; };
	const addCrag = (x: number, y: number, r: number, turn: number) => { const key = slot(Math.floor(x / 60), Math.floor(y / 60)), list = cbins.get(key); if (list) list.push([x, y, r, turn]); else cbins.set(key, [[x, y, r, turn]]); };
	/** The way the ground falls at a point, read across some 150 m of it; no way at all on level ground. */
	const fall = (x: number, y: number): number => { const h = (u: number, v: number) => g.height(g.siteAt(Math.max(0, Math.min(W, u / 1000)), Math.max(0, Math.min(H, v / 1000)))), dx = h(x - 75, y) - h(x + 75, y), dy = h(x, y - 75) - h(x, y + 75); return Math.hypot(dx, dy) < 1e-6 ? drift(x, y, 200, 47) * Math.PI * 2 : Math.atan2(dy, dx); };
	/** How far snow lies at a point beyond its edge, by its cold: ragged fields where it gathers, with bare ground between. */
	const snowAt = (x: number, y: number, cold: number): number => drift(x, y, 96, 61) * .58 + drift(x, y, 29, 63) * .42 - (.7 - .145 * cold);
	// Coarse lattice: pools, dunes, outcrops and tone patches.
	for (let gy = Math.floor(y0 / COARSE); gy * COARSE < y1; gy++) {
		yield;
		for (let gx = Math.floor(x0 / COARSE); gx * COARSE < x1 && coarse.length / 5 < most.mostCoarse; gx++) {
			const h1 = unit(gx, gy, salt + 1), h2 = unit(gx, gy, salt + 2), x = (gx + .1 + .8 * h1) * COARSE, y = (gy + .1 + .8 * h2) * COARSE, keep = hold(x, y);
			if (keep <= 0 || unit(gx, gy, salt + 3) > keep) continue;
			const here = ground(x, y); if (here.wet) continue;
			const { family, label } = here, roll = unit(gx, gy, salt + 4), size = unit(gx, gy, salt + 5), steep = here.slope >= TERRAIN_SLOPE.steep;
			if (family === 'wetland') { const pools = label === 'bog' || label === 'salt-marsh' ? .5 : label === 'swamp' ? .6 : .56;
				// Pools lie apart, each its own pond: one that would run into another is left as reeds.
				// A countryside's marsh has meres among its pools: of every size, drawn out along the ground, some running together.
				if (country) { if (drift(x, y, 70, 31) > pools) { const free = room(x, y, true), r = Math.min(3 + 13 * size * size, (free - 1) / 1.7); if (r >= 2.4 && !nearPond(x, y, (d, pr) => d < (pr + r) * .92)) { put(coarse, x, y, r, K.pool, 1, wind + (noise(x, y, 160, 33) - .5) * 2.4); addPond(x, y, r); } continue; } }
				else if (noise(x, y, 55, 31) > pools + .04) { const free = room(x, y, true), r = Math.min(5 + size * 7, (free - 1) / 1.2); if (r >= 3 && !nearPond(x, y, (d, pr) => d < (pr + r) * 1.15 + 2)) { put(coarse, x, y, r, K.pool, 0); addPond(x, y, r); } continue; } }
			// Snow lies in drifts on cold ground, more the colder it is, and covers ice.
			// Snow lies in patches where it gathers, with bare ground between: irregular drifts in clusters, never a sheet or a pattern.
			// A countryside's lies in sheets (below); only a few loose drifts stand about their edges.
			const lying = country ? (family === 'ice' ? 0 : here.cold > .05 && Math.abs(snowAt(x, y, here.cold)) < .035 ? .3 : 0) : family === 'ice' ? 1 : .55 * here.cold * smooth((noise(x, y, 95, 61) - .42) / .26);
			if (lying > 0 && unit(gx, gy, salt + 9) < lying && room(x, y, false) > 0) put(coarse, x + (unit(gx, gy, salt + 12) - .5) * 8, y + (unit(gx, gy, salt + 13) - .5) * 8, country ? Math.min(1.5 + size * 4, Math.max(1, (room(x, y, false) - 4) / 2.2)) : 4 + size * 9, K.snow, 0, wind + (unit(gx, gy, salt + 10) - .5) * 1.6);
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
			// A countryside's rock breaks through where the ground is steep, as ledges across the fall of the slope in crags with grass
			// between them, never as stones strewn evenly.
			if (country) { const steepness = smooth((here.slope - TERRAIN_SLOPE.steep * .75) / (TERRAIN_SLOPE.sheer - TERRAIN_SLOPE.steep * .75)), crag = smooth((drift(x, y, 120, 45) - .55) / .07);
				const bare = (label === 'sea-cliff' ? .5 : family === 'mountain' ? .28 : label === 'badlands' ? .34 : family === 'upland' ? .06 : family === 'dryland' ? .03 : 0) + steepness * .29, tended = here.land === 'meadow' || here.land === 'pasture' || here.land === 'open' ? .2 : 1;
				if (roll < bare * crag * tended) { const free = room(x, y, true), r = Math.min((2.4 + size * size * size * 15) * (.75 + .5 * steepness), (free - .5) / 1.9); if (r >= 2 && !nearCrag(x, y, r * .75)) { const ledge = steepness > .15 || size > .5, turn = fall(x, y) + (unit(gx, gy, salt + 11) - .5) * .5; put(coarse, x, y, r, ledge ? K.crag : K.outcrop, Math.floor(unit(gx, gy, salt + 7) * 3), turn, here.cold > .25); if (ledge) addCrag(x, y, r, turn); } continue; }
				continue; }
			const rocky = (family === 'mountain' || family === 'ice' ? .3 : label === 'badlands' || label === 'sea-cliff' ? .3 : family === 'upland' ? .1 : label === 'desert' ? .1 : family === 'dryland' ? .06 : 0) + (steep ? .15 : 0);
			if (roll < rocky) { const free = room(x, y, true), r = Math.min(2.5 + size * 3.5, (free - .5) / 1.35); if (r >= 1.6) { put(coarse, x, y, r, K.outcrop, Math.floor(unit(gx, gy, salt + 7) * 3), unit(gx, gy, salt + 11) * Math.PI, here.cold > .25); continue; } }
			// A sward is mottled, rough and grazed; sand and dry ground lie in paler drifts.
			if (roll < rocky + .45 && room(x, y, false) > 0) { const sandy = family === 'dryland' || label === 'beach'; put(coarse, x, y, 9 + size * 14, K.patch, sandy ? 2 : noise(x, y, 40, 41) > .5 ? 1 : 0, unit(gx, gy, salt + 8) * Math.PI); }
		}
	}
	// Where the climate turns cold conifers come in by stands before they take over; a temperate rainforest holds stands of them too.
	const conifers = (x: number, y: number, label: string, cold: number, roll: number): boolean => (label === 'temperate-rainforest' ? .24 : 0) + cold * .9 > noise(x, y, 95, 73) * .8 + roll * .2;
	// Coppice: stools in compartments parted by narrow rides, each compartment of one age and height, under a few standard trees.
	const coppice = (x: number, y: number, gx: number, gy: number, roll: number, size: number, snowy: boolean, cold: number) => {
		const ci = Math.floor(x / COUPE), cj = Math.floor(y / COUPE); let near = Infinity, next = Infinity, age = 0;
		for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) { const d = Math.hypot((i + .2 + .6 * unit(i, j, salt + 81)) * COUPE - x, (j + .2 + .6 * unit(i, j, salt + 82)) * COUPE - y); if (d < near) { next = near; near = d; age = unit(i, j, salt + 83); } else if (d < next) next = d; }
		const standard = roll > .955, ride = next - near < 5; if (ride && !standard) return;
		const want = standard ? (4 + size * 1.8) * pitch : (age < .14 ? .9 + size * .5 : age < .42 ? 2.1 + size * .8 : 3.3 + size * 1.1) * pitch, r = Math.min(want, (room(x, y, true) - .6) / 1.4); if (r < want * .5) return;
		put(fine, x, y, r, standard ? cold > .5 ? K.conifer : K.crown : K.stool, standard ? Math.floor(size * 3) : age < .14 ? 2 : age < .42 ? 1 : 0, unit(gx, gy, salt + 16) * Math.PI * 2, snowy); };
	// Fine lattice: crowns, shrubs, reeds, tussocks and scree.
	for (let gy = Math.floor(y0 / FINE); gy * FINE < y1; gy++) {
		if (gy % 4 === 0) yield;
		for (let gx = Math.floor(x0 / FINE); gx * FINE < x1 && fine.length / 5 < most.mostFine; gx++) {
			const x = (gx + .05 + .9 * unit(gx, gy, salt + 11)) * FINE, y = (gy + .05 + .9 * unit(gx, gy, salt + 12)) * FINE, keep = hold(x, y);
			if (keep <= 0) continue;
			const here = ground(x, y); if (here.wet) continue;
			const { family, label } = here, town = inTown(x, y), roll = unit(gx, gy, salt + 13), size = unit(gx, gy, salt + 14), tone = country ? Math.max(0, Math.min(2, Math.floor((noise(x, y, 75, 71) * .9 + .05 + (unit(gx, gy, salt + 15) - .5) * 1.1) * 3))) : Math.floor(unit(gx, gy, salt + 15) * 3);
			if (family === 'wetland' && nearPond(x, y, (d, pr) => d < pr * 1.2 + 1)) continue;
			if ((label === 'beach' || label === 'desert') && onDune(x, y) || country && nearCrag(x, y, .6)) continue;
			const sandy = label === 'desert' || label === 'beach', near = country || sandy || here.hot > .2 ? toWater(x, y) : 250, riverside = label === 'desert' && near < 70;
			const banked = country && !sandy && near < 13 && family !== 'wetland' && family !== 'forest' && here.land !== 'open' && here.arid < .8 && here.cold < .7 ? .5 * smooth((drift(x, y, 70, 25) - .47) / .1) : 0;
			const wood = banked ? banked : riverside ? .3 + .25 * smooth((noise(x, y, 60, 59) - .3) / .4) : wooded(x, y, family, label, town, here.land), trees = wood * keep, cleared = family === 'forest' && wood < .3, snowy = here.cold > .25;
			if (here.land === 'coppice') { coppice(x, y, gx, gy, roll, size, snowy, here.cold); continue; }
			if (roll < trees) {
				// The trees of their climate: conifers where it is cold, small on tundra and dusted with snow; palms by water and in
				// gardens where it is hot and dry, and now and then in a tropical forest; flat-topped acacias on hot dry grass and scrub.
				const dry = here.hot > .3 && (here.arid > .3 || family === 'dryland' || label === 'savanna'), other = unit(gx, gy, salt + 18);
				const kind = dry ? (near < 90 || town || label === 'desert' ? K.palm : K.acacia) : here.hot > .5 && label.startsWith('tropical') && other < .15 ? K.palm
					: country && conifers(x, y, label, here.cold, other) || here.cold > .5 || label === 'conifer-forest' || label === 'taiga' || family === 'mountain' || label === 'alpine-meadow' ? K.conifer : K.crown;
				const big = label.startsWith('tropical') ? 1.25 : 1, stunted = 1 - .35 * here.cold * (label === 'tundra' ? 1 : .5);
				const want = kind === K.palm ? 2.6 + size * 1.6 : kind === K.acacia ? 3.8 + size * 2.4 : (family === 'forest' ? country ? 3.6 + size * size * 3.2 : 4.2 + size * 2 : 3.4 + size * 2.2) * big * stunted * pitch;
				const free = room(x, y, true), r = Math.min(want, (free - 1) / 1.5); if (r >= 1.8) put(fine, x, y, r, kind, tone, unit(gx, gy, salt + 16) * Math.PI * 2, snowy && kind !== K.palm && kind !== K.acacia);
				continue; }
			const p = (roll - trees) / Math.max(.01, 1 - trees) / Math.max(.05, keep);
			const reed = family === 'wetland' ? (label === 'salt-marsh' ? .3 : label === 'bog' ? .15 : .72) * (country ? .35 + 1.05 * smooth((drift(x, y, 48, 35) - .36) / .2) : 1) : riverside && near < 25 ? .5 : 0, ripple = sandy && !riverside ? .14 : 0;
			const tuft = family === 'wetland' ? (label === 'bog' ? .5 : .3) : family === 'forest' ? (cleared ? .12 : 0) : family === 'lowland' ? .07 : family === 'upland' ? .08 : label === 'steppe' ? .1 : family === 'mountain' || family === 'ice' ? .04 : .02;
			const shrub = label === 'scrubland' ? .16 : label === 'savanna' ? .04 : family === 'forest' ? (cleared ? .035 : 0) : family === 'upland' ? (label === 'badlands' ? .02 : .07) : family === 'wetland' ? .03 : family === 'dryland' ? .025 : family === 'lowland' ? .025 : family === 'mountain' ? .02 : 0;
			const clump = country ? .25 + 1.7 * smooth((drift(x, y, 44, 37) - .42) / .2) : 1;
			const scree = country ? ((family === 'mountain' ? .1 : label === 'badlands' || label === 'sea-cliff' ? .12 : family === 'dryland' ? .012 : 0) + .09 * smooth((here.slope - TERRAIN_SLOPE.steep * .75) / 2)) * smooth((drift(x, y, 120, 45) - .51) / .09) * (here.land === 'meadow' || here.land === 'pasture' ? .2 : 1) : (family === 'mountain' || family === 'ice' ? .12 : label === 'badlands' ? .1 : label === 'sea-cliff' ? .1 : family === 'upland' ? .03 : family === 'dryland' ? .03 : 0) + (here.slope >= TERRAIN_SLOPE.steep ? .06 : 0);
			const marram = label === 'beach' ? .22 : 0;
			const bloom = country && here.land === 'meadow' && here.cold < .5 && here.arid < .5 && label !== 'desert' && family !== 'wetland' ? .3 * smooth((drift(x, y, 52, 39) - .44) / .14) : 0;
			let kind = -1, want = 0, grows = true;
			if (p < reed) { kind = K.reed; want = 2 + size * 1.6; }
			else if (p < reed + ripple) { kind = K.ripple; want = 2.5 + size * 2; grows = false; }
			else if (p < reed + ripple + marram) { kind = K.marram; want = 1 + size * .6; grows = false; }
			else if (bloom && p > 1 - bloom) { kind = K.bloom; want = 1.6 + size * 1.4; grows = false; }
			else if (p < reed + ripple + marram + shrub * clump) { kind = K.shrub; want = (1.3 + size * 1.3) * (1 - .3 * here.cold); }
			else if (p < reed + ripple + marram + shrub * clump + scree) { kind = K.scree; want = .6 + size * .9; }
			else if (p < reed + ripple + marram + shrub * clump + scree + tuft * (country ? clump * 1.5 : 1)) { kind = K.tuft; want = .9 + size * .5; grows = false; }
			if (kind < 0) continue;
			// Low growth lies under a countryside's snow.
			if (country && (kind === K.tuft || kind === K.bloom || kind === K.reed) && (family === 'ice' || here.cold > .05 && snowAt(x, y, here.cold) > 0)) continue;
			const free = room(x, y, grows), r = Math.min(want, (free - .6) / 1.4); if (r >= want * .55) put(fine, x, y, r, kind, tone, kind === K.ripple ? wind + (noise(x, y, 320, 53) - .5) * 1.4 : unit(gx, gy, salt + 17) * Math.PI * 2, snowy && (kind === K.shrub || kind === K.scree));
		}
	}
	yield;
	// Masses for the far reading: the crowns, reeds and shrubs of each square gathered into one canopy, reed bed or scrub. A
	// canopy also lies under its crowns close up, as the wood's dark floor between them.
	const toneOf = (list: readonly number[]): number => Math.round(list.reduce((sum, i) => sum + fine[i + 3]! % 4, 0) / list.length);
	// A City gathers them by square; a countryside, whose woods fill the map, by the nearest of scattered points, so no wood shows a grid.
	const standOf = (x: number, y: number): number => { const a = Math.floor(x / GATHER), b = Math.floor(y / GATHER); if (!country) return slot(a, b); let least = Infinity, best = 0;
		for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) { const d = Math.hypot((i + unit(i, j, salt + 85)) * GATHER - x, (j + unit(i, j, salt + 86)) * GATHER - y); if (d < least) { least = d; best = slot(i, j); } } return best; };
	const gathered = new Map<number, number[]>();
	for (let i = 0; i < fine.length; i += 5) { if (i % 20000 === 19995) yield; const kind = kindOf(fine[i + 3]!), into = kind === K.crown || kind === K.conifer ? 0 : kind === K.reed ? 1 : kind === K.stool ? 3 : kind === K.shrub || kind === K.palm || kind === K.acacia ? 2 : -1; if (into < 0) continue;
		const key = standOf(fine[i]!, fine[i + 1]!) * 4 + into, held = gathered.get(key); if (held) held.push(i); else gathered.set(key, [i]); }
	yield; let stands = 0;
	for (const [key, list] of [...gathered].sort((a, b) => a[0] - b[0])) { if (++stands % 2000 === 0) yield; if (coarse.length / 5 >= most.mostCoarse) break;
		const into = key % 4; let sx = 0, sy = 0, sr = 0, conifers = 0, snowy = 0; for (const i of list) { sx += fine[i]!; sy += fine[i + 1]!; sr += fine[i + 2]! ** 2; if (kindOf(fine[i + 3]!) === K.conifer) conifers++; if (snowOf(fine[i + 3]!)) snowy++; }
		const x = sx / list.length, y = sy / list.length, free = room(x, y, into !== 1);
		// A countryside's floor reaches just beneath the outer trees of its stand, so deep wood has no gaps and an edge no halo.
		const spread = country && into === 0 ? Math.max(4, ...list.map(i => Math.hypot(fine[i]! - x, fine[i + 1]! - y) + fine[i + 2]! * .7)) : 0;
		const r = Math.min(spread ? spread : into === 0 ? Math.max(4, Math.min(13 * pitch, Math.sqrt(sr) * .9)) : Math.max(2.5, Math.min(10, Math.sqrt(sr) * .8)), (free - .5) / (into === 0 ? 1.35 : 1.15));
		if (r >= 2) put(coarse, x, y, r, into === 0 ? K.canopy : into === 1 ? K.reedbed : into === 3 ? K.coppice : K.scrub, country ? toneOf(list) : list.length % 3, conifers * 2 > list.length ? 1 : 0, snowy * 2 > list.length); }
	// Chunks, in squares of `GROUND_ART.chunk` metres, or a countryside's smaller ones.
	const span = country?.chunk ?? GROUND_ART.chunk;
	const chunks = new Map<number, { coarse: number[]; fine: number[]; box: [number, number, number, number] }>();
	for (const [list, which] of [[coarse, 'coarse'], [fine, 'fine']] as const) for (let i = 0; i < list.length; i += 5) {
		if (i % 40000 === 39995) yield;
		const x = list[i]!, y = list[i + 1]!, r = list[i + 2]!, reachOut = kindOf(list[i + 3]!) === K.ridge ? r * 2.8 : country && kindOf(list[i + 3]!) === K.snow ? r * 3 : kindOf(list[i + 3]!) === K.dune || kindOf(list[i + 3]!) === K.snow ? r * 1.5 : r * 1.7 + 1, key = slot(Math.floor(x / span), Math.floor(y / span));
		let c = chunks.get(key); if (!c) { c = { coarse: [], fine: [], box: [Infinity, Infinity, -Infinity, -Infinity] }; chunks.set(key, c); }
		c[which].push(list[i]!, list[i + 1]!, list[i + 2]!, list[i + 3]!, list[i + 4]!);
		c.box = [Math.min(c.box[0], x - reachOut), Math.min(c.box[1], y - reachOut), Math.max(c.box[2], x + reachOut), Math.max(c.box[3], y + reachOut)]; }
	// Cleared ground: forest cover with no wood on it (a glade, the open ground kept about a wall) is drawn as grass, not as the
	// wood's own dark colour. One crisp outline contoured from a smooth field over the reach, never a union of blobs.
	const field = (x: number, y: number): number => { const at = g.siteAt(x / 1000, y / 1000);
		// A countryside's lies beneath its land uses, so it may run under them: only a wood that stands leaves it out.
		if (country) return g.cover(at) !== 'forest' || g.wetSite(at) ? 0 : hold(x, y) <= 0 || site.land?.(x, y) ? 1 : Math.max(smooth((9 - room(x, y, true)) / 6), smooth((GLADE + .06 - drift(x, y, 120, 21)) / .1));
		if (hold(x, y) <= 0 || g.cover(at) !== 'forest' || g.wetSite(at)) return 0;
		return Math.max(smooth((.36 - noise(x, y, 110, 21)) / .1), site.cleared?.(x, y) ?? 0); };
	// A countryside's broad tones: what its climate makes of the grass people use (dry straw, sand, cold turf), the mottle of the
	// sward, and snow. Each is one outline contoured from a smooth field, and lies beneath the fields, so it needs no edge of its own there.
	const sheets: { kind: string; path: string }[] = [];
	if (country) {
		const seen = [...climates.values()], any = (test: (c: (typeof seen)[number]) => boolean) => seen.some(test), step = Math.max(8, Math.sqrt((x1 - x0) * (y1 - y0) / 130000)), P = (x: number, y: number) => `${(x / (W * 1000)).toFixed(6)},${(y / (H * 1000)).toFixed(6)}`;
		// The ground's own kind at a point, its cells' straight edges broken.
		const kindAt = (x: number, y: number) => climate(g.siteAt(Math.max(0, Math.min(W, (x + (noise(x, y, 60, 65) - .5) * 70) / 1000)), Math.max(0, Math.min(H, (y + (noise(x, y, 60, 67) - .5) * 70) / 1000))));
		const used = (x: number, y: number): boolean => { const l = site.land?.(x, y); return !!l && l !== 'wood' && l !== 'coppice'; };
		const add = function* (kind: string, wanted: boolean, field: (x: number, y: number) => number): Generator<void> { if (!wanted) return; const path = yield* contour(field, x0, y0, x1, y1, step, P, true); if (path) sheets.push({ kind, path }); };
		// Watered ground stays green: the banks of fresh water, the balks between fields and the ground close about them and the houses.
		const damp = (x: number, y: number, bank: number, tilled: number) => Math.min(smooth((toWater(x, y) - bank * (.6 + .8 * noise(x, y, 90, 55))) / 14), smooth((room(x, y, false) - tilled * (.55 + .9 * noise(x, y, 40, 57))) / 6));
		yield* add('ground-sheet-dry', any(c => c.family === 'dryland' && c.label !== 'desert' || c.label === 'savanna'), (x, y) => { if (!used(x, y) && hold(x, y) > 0) return 0; const c = kindAt(x, y); return c.family === 'dryland' || c.label === 'savanna' ? damp(x, y, 22, 5) : 0; });
		yield* add('ground-sheet-sand', any(c => c.label === 'desert' || c.label === 'beach'), (x, y) => { if (!used(x, y) && hold(x, y) > 0) return 0; const c = kindAt(x, y); return c.label === 'desert' || c.label === 'beach' ? damp(x, y, c.label === 'desert' ? 48 : 0, 15) : 0; });
		yield* add('ground-sheet-cold', any(c => c.label === 'tundra' || c.family === 'ice'), (x, y) => { if (!used(x, y) && hold(x, y) > 0) return 0; const c = kindAt(x, y); return c.label === 'tundra' || c.family === 'ice' ? 1 : 0; });
		const turf = (x: number, y: number): boolean => { const l = site.land?.(x, y); if (l === 'pasture' || l === 'coppice' || hold(x, y) <= 0) return false; const c = climate(g.siteAt(x / 1000, y / 1000)); return c.label !== 'desert' && c.label !== 'beach' && c.family !== 'wetland' && (!!l || c.family !== 'forest'); };
		for (const [kind, side, salted] of [['ground-sheet-sward-dark', 1, 41], ['ground-sheet-sward-light', -1, 41], ['ground-sheet-sward-deep', 1, 43]] as const) yield* add(kind, true, (x, y) => { const v = (drift(x, y, salted === 41 ? 88 : 47, salted) - .5) * side; return v > .02 && turf(x, y) ? smooth((v - (salted === 41 ? .035 : .1)) / .08 + .5) : 0; });
		yield* add('ground-sheet-pale', any(c => c.family === 'dryland' || c.label === 'savanna' || c.label === 'beach'), (x, y) => { const v = drift(x, y, 64, 49) - .56; if (v < -.05 || hold(x, y) <= 0 || site.land?.(x, y) === 'pasture') return 0; const c = climate(g.siteAt(x / 1000, y / 1000)); return c.family === 'dryland' || c.label === 'savanna' || c.label === 'beach' ? smooth(v / .09 + .5) : 0; });
		const cold = any(c => c.cold > .05 || c.family === 'ice'), snow = (x: number, y: number) => { if (hold(x, y) <= 0) return 0; const c = climate(g.siteAt(x / 1000, y / 1000)); if (c.cold <= .05 && c.family !== 'ice') return 0; const l = site.land?.(x, y), v = c.family === 'ice' ? .3 : snowAt(x, y, c.cold) - (!l ? 0 : l === 'open' || l === 'pasture' ? .06 : .02); return smooth(Math.min(v * 11 + .5, (room(x, y, false) - 2) / 8)); };
		yield* add('ground-sheet-snow-shade', cold, (x, y) => snow(x - 1.3, y - 2.2)); yield* add('ground-sheet-snow', cold, snow);
		// Wind has hollowed deep snow: long faint troughs, on an ice field above all.
		yield* add('ground-sheet-snow-hollow', cold, (x, y) => { const c = Math.cos(wind), s = Math.sin(wind), u = x * c + y * s, v = y * c - x * s, d = noise(u / 2.6, v, 34, 69) * .6 + noise(u / 2, v, 15, 75) * .4 - .56; return d > -.06 && snow(x, y) > .8 && snow(x + 7, y) > .8 && snow(x, y + 7) > .8 ? smooth(d * 7 + .5) : 0; });
	}
	const cleared = yield* contour(field, x0, y0, x1, y1, Math.max(6, Math.sqrt((x1 - x0) * (y1 - y0) / 400000)), (x, y) => `${(x / (W * 1000)).toFixed(6)},${(y / (H * 1000)).toFixed(6)}`);
	return { chunks: [...chunks].sort((a, b) => a[0] - b[0]).map(([, c]) => ({ coarse: Float32Array.from(c.coarse), fine: Float32Array.from(c.fine), box: c.box })), cleared, ...(country ? { sheets } : {}) };
}
/** The closed outlines where `field` exceeds one half over a box, by marching squares on a grid of `step` metres, as path data
 * (even-odd: holes are rings of their own). The grid's border is outside, so every ring closes. */
function* contour(field: (x: number, y: number) => number, x0: number, y0: number, x1: number, y1: number, step: number, at: (x: number, y: number) => string, soft = false): Generator<void, string> {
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
	for (const start of next.keys()) { if (done.has(start)) continue; const ring: [number, number][] = [];
		for (let e: number | undefined = start; e !== undefined && !done.has(e); e = next.get(e)) { done.add(e); ring.push(point.get(e)!); }
		if (ring.length < 3) continue;
		// A soft outline runs through the middle of each side and bends at the crossings.
		if (soft) { const mid = (i: number) => { const p = ring[i % ring.length]!, q = ring[(i + 1) % ring.length]!; return at((p[0] + q[0]) / 2, (p[1] + q[1]) / 2); }; d += `M${mid(ring.length - 1)}${ring.map((p, i) => `Q${at(p[0], p[1])} ${mid(i)}`).join('')}Z`; }
		else d += `M${ring.map(p => at(p[0], p[1])).join('L')}Z`; }
	return d;
}
/** The chunks as City tile rows. */
export function groundArtRows(art: GroundArt, widthKm: number, heightKm: number, layer: 'urban' | 'village' = 'urban'): PhysicalPath[] {
	const scale: [number, number] = [1 / (widthKm * 1000), 1 / (heightKm * 1000)];
	const row = (chunk: GroundChunk, part?: 'coarse' | 'fine'): PhysicalPath => ({ layer, kind: 'ground-art', path: '', label: 'Ground', ground: { chunk, scale, ...(part ? { part } : {}) } });
	return [...art.cleared ? [{ layer, kind: 'ground-clearing', path: art.cleared, label: 'Cleared ground', fillRule: 'evenodd' as const }] : [], ...(art.sheets ?? []).map(({ kind, path }) => ({ layer, kind, path, fillRule: 'evenodd' as const })),
		...layer === 'urban' ? art.chunks.map(chunk => row(chunk)) : [...art.chunks.filter(c => c.coarse.length).map(c => row(c, 'coarse')), ...art.chunks.filter(c => c.fine.length).map(c => row(c, 'fine'))]];
}

/** Where a painter puts shapes, in metres: polygons and circles filled by an ink, strokes drawn by a stroked ink. */
interface Sink { poly(ink: number, xs: readonly number[]): void; dot(ink: number, x: number, y: number, r: number): void; seg(ink: number, ax: number, ay: number, bx: number, by: number): void }
/** Draws a row's marks for a resolution of `k` pixels per metre; `box`, in metres, leaves out marks that lie wholly outside it. */
function drawGround(row: GroundRow, k: number, out: Sink, box?: readonly [number, number, number, number]): void {
	const { chunk, part } = row, outside = (x: number, y: number, r: number): boolean => { if (!box) return false; const q = r * 3.4 + 2; return x + q < box[0] || x - q > box[2] || y + q < box[1] || y - q > box[3]; };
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
	// A crag, as a small landform across the fall of the slope (`turn` is downhill): the ground runs level onto its top, rises to a
	// brink and breaks down over a ledge to the foot. Every facet takes its tone from the way it faces the one light (from the upper
	// left, as every shadow here does), so a face turned to it is bright, one turned away dark, and the tops lie between.
	const crag = (x: number, y: number, r: number, turn: number, seed: number, snowy: boolean) => {
		const c = Math.cos(turn), s = Math.sin(turn), px = r * k, n = px < 4 ? 3 : px < 10 ? 5 : px < 30 ? 7 : 10, high = r * (.75 + .35 * unit(seed, 60)), L = r * (1.2 + .3 * unit(seed, 61)), p1 = unit(seed, 62) * 6.28, p2 = unit(seed, 63) * 6.28;
		// Rows from the hill to the foot, across the slope (share of r) and height (share of the crag's): a flat top, a wall, a shelf and
		// a second wall. Neighbouring facets of a wall or a shelf tilt alike, so it reads as one broken face and not as a crumpled one.
		const turned = -(c + s) > .5, rows = px < 4 ? [[-.55, 0], [.02, .2], [.62, -.8]] as const : [[-.7, 0], [-.3, .07], [.02, .12], [turned ? .24 : .17, -.36], [.4, -.42], [turned ? .68 : .6, -.98]] as const;
		type Corner = [number, number, number]; const grid: Corner[][] = rows.map(([v, h], q) => { const line: Corner[] = [];
			for (let i = 0; i <= n; i++) { const t = i / n * 2 - 1, body = Math.pow(Math.max(0, 1 - t * t * t * t), .55) * (.82 + .18 * Math.sin(2.3 * t + p1)), end = i === 0 || i === n, wob = end ? 0 : 1;
				const along = t * L + wob * (unit(seed, i * 8 + q, 64) - .5) * L / n * .9, across = r * (v * body + .13 * Math.sin(2.1 * t + p2) + wob * (unit(seed, i * 8 + (px < 4 ? q : Math.floor(q / 2)), 65) - .5) * .22 + wob * (unit(seed, i * 8 + q, 59) - .5) * .05), up = high * body * (h + wob * (unit(seed, i * 8 + q, 66) - .5) * .09);
				line.push([x + across * c - along * s, y + across * s + along * c, up]); }
			return line; });
		const ring = (first: readonly Corner[], last: readonly Corner[]): number[] => { const xs: number[] = []; for (const p of first) xs.push(p[0], p[1]); for (let i = last.length - 1; i >= 0; i--) xs.push(last[i]![0], last[i]![1]); return xs; };
		// The shadow its height casts, away from the light whichever way it faces, longest where it stands highest.
		const brink = grid[px < 4 ? 1 : 2]!, foot = grid[grid.length - 1]!, cast = brink.map((p, i): Corner => { const h = (p[2] - foot[i]![2]) * .62; return [p[0] + h * .72, p[1] + h * .82, 0]; });
		out.poly(INK.shadow, ring(brink, cast)); if (c + s > 0) out.poly(INK.shadow, ring(foot, foot.map((p): Corner => [p[0] + .12 * r, p[1] + .14 * r, 0])));
		out.poly(INK['crag-base'], ring(grid[0]!, foot));
		const turnedAway = c + s > .5;
		const facet = (a: Corner, b: Corner, d: Corner, top: boolean) => { const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2]; let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
			const l = Math.hypot(nx, ny, nz); if (l < 1e-6) return; const lit = (nx * -.5 + ny * -.56 + nz * .66) / l;
			out.poly(snowy && top && nz / l > .7 ? INK['crag-snow'] : INK['crag-0'] + Math.max(0, Math.min(5, Math.floor((lit * 1.25 - .12) * 5))), [a[0], a[1], b[0], b[1], d[0], d[1]]); };
		for (let q = 0; q + 1 < grid.length; q++) for (let i = 0; i < n; i++) { const A = grid[q]![i]!, B = grid[q]![i + 1]!, D = grid[q + 1]![i]!, E = grid[q + 1]![i + 1]!, top = q < 2; if (unit(seed, i * 8 + q, 67) < .5) { facet(A, B, D, top); facet(B, E, D, top); } else { facet(A, B, E, top); facet(A, E, D, top); } }
		if (px < 14) return;
		// Close up: turf creeping over the top from the hill, joints down the face, and fallen stones at the foot.
		if (!snowy) { const back = grid[0]!, over = grid[1]!, turf: Corner[] = []; for (let i = 0; i <= n; i++) for (const part of i < n ? [0, .5] : [0]) { const a = back[i]!, b = over[i]!, e = back[Math.min(n, i + 1)]!, g = over[Math.min(n, i + 1)]!, reach = .08 + .75 * unit(seed, i * 2 + part * 2, 68) ** 1.6, bx = a[0] + (e[0] - a[0]) * part, by = a[1] + (e[1] - a[1]) * part, ox = b[0] + (g[0] - b[0]) * part, oy = b[1] + (g[1] - b[1]) * part; turf.push([bx + (ox - bx) * reach, by + (oy - by) * reach, 0]); }
			out.poly(INK['crag-moss'], ring(back.map((p): Corner => [p[0] - c * .05 * r, p[1] - s * .05 * r, 0]), turf)); }
		// The line where each wall meets its shelf, broken here and there; on a face turned from the light its brink catches a little.
		for (const q of [3, 5]) for (let i = 0; i < n; i++) if (unit(seed, i * 8 + q, 50) < .74) out.seg(INK['crag-crack'], grid[q]![i]![0], grid[q]![i]![1], grid[q]![i + 1]![0], grid[q]![i + 1]![1]);
		for (const q of turnedAway ? [2, 4] : []) for (let i = 1; i < n - 1; i++) if (unit(seed, i * 8 + q, 50) < .6) { const a = grid[q]![i]!, b = grid[q]![i + 1]!, w = Math.min(.3, .03 * r); out.poly(INK['crag-5'], [a[0], a[1], b[0], b[1], b[0] - c * w, b[1] - s * w, a[0] - c * w, a[1] - s * w]); }
		for (let i = 1; i < n; i++) { if (unit(seed, i, 51) < (turnedAway ? .5 : .85)) { let last = grid[2]![i]!; for (let q = 3; q < grid.length - (unit(seed, i, 52) < .5 ? 1 : 0); q++) { const next = grid[q]![i]!; out.seg(INK['crag-crack'], last[0], last[1], next[0], next[1]); last = next; } } }
		for (let j = 0; j < 9; j++) { const f = foot[1 + Math.floor(unit(seed, j, 53) * (n - 1))]!, d = r * (.05 + .3 * unit(seed, j, 54)), q = Math.min(1.1, r * (.045 + .07 * unit(seed, j, 55))), u = f[0] + c * d + (unit(seed, j, 56) - .5) * r * .35, v = f[1] + s * d + (unit(seed, j, 57) - .5) * r * .35;
			stone(INK['rock-shade'], u + .3 * q, v + .35 * q, q, seed + j, 6, j); stone(INK.rock, u, v, q, seed + j, 6, j); stone(INK['rock-light'], u - .22 * q, v - .24 * q, .52 * q, seed + j + 40, 5, j); } };
	const c = chunk.coarse;
	if (part !== 'fine') for (let i = 0; i < c.length; i += 5) {
		if (outside(c[i]!, c[i + 1]!, c[i + 2]!)) continue;
		const x = c[i]!, y = c[i + 1]!, r = c[i + 2]!, kind = kindOf(c[i + 3]!), tone = c[i + 3]! % 4, snowy = snowOf(c[i + 3]!), aux = c[i + 4]!, seed = seedOf(x, y);
		if (kind === K.canopy) { blob(INK.shadow, x + .32 * r, y + .42 * r, 1.08 * r, seed + 1, 8, .2); blob(INK.floor, x, y, 1.05 * r, seed, 8, .2);
			if (k < GROUND_ART.crowns) { if (aux) { blob(INK.conifer, x, y, .9 * r, seed + 2, 9, .4); if (k * r > 2) out.dot(INK['crown-light'], x - .3 * r, y - .3 * r, .3 * r); if (snowy && k * r > 1.5) frost(x, y, .9 * r, seed); } else crown(x, y, .92 * r, tone, seed, k * r > 2.5 && (!part || unit(seed, 8) < .6), snowy); } }
		else if (kind === K.snow) { const sx = 1.2 + .5 * unit(seed, 61), sy = .7 + .2 * unit(seed, 62); blob(INK['snow-shade'], x + .05 * r, y + .14 * r, r, seed + 4, 14, .75, sx, sy, aux); blob(INK.snow, x, y, .94 * r, seed + 4, 14, .75, sx, sy * .95, aux); }
		else if (kind === K.ridge) dune(x, y, r, aux, seed, true);
		else if (kind === K.reedbed) { if (k < GROUND_ART.reeds) blob(INK['reed-mass'], x, y, r, seed, 7, .35); }
		else if (kind === K.scrub) { if (k < GROUND_ART.crowns) { blob(INK.shadow, x + .3 * r, y + .4 * r, .9 * r, seed + 1, 7, .35); blob(INK.scrub, x, y, .9 * r, seed, 7, .4); if (snowy && k * r > 1.5) frost(x, y, .9 * r, seed); } }
		else if (kind === K.coppice) { if (k < GROUND_ART.crowns) { blob(INK.shadow, x + .25 * r, y + .32 * r, .95 * r, seed + 1, 7, .3); blob(INK['stool-0'] + tone, x, y, .95 * r, seed, 7, .35); } }
		else if (kind === K.pool) { if (tone) { const long = 1.15 + .4 * unit(seed, 9), wide = .85 - .2 * unit(seed, 9); blob(INK['pool-rim'], x, y, r + 1.1, seed + 3, 14, .7, long, wide, aux); blob(INK.pool, x, y, r, seed + 3, 14, .7, long, wide, aux); } else { blob(INK['pool-rim'], x, y, 1.16 * r, seed + 3, 12, .35); blob(INK.pool, x, y, r, seed + 3, 12, .35); } }
		else if (kind === K.dune) dune(x, y, r, aux, seed, false);
		else if (kind === K.outcrop) { const turn = aux; stone(INK['rock-shade'], x + .28 * r, y + .34 * r, r, seed, 7, turn, .8); stone(INK.rock, x, y, r, seed, 7, turn, .8);
			if (k * r > 1.5) out.poly(INK['rock-light'], [x - .7 * r, y - .1 * r, x - .1 * r, y - .62 * r, x + .2 * r, y - .2 * r]); if (snowy && k * r > 1.5) out.poly(INK.snow, [x - .75 * r, y - .2 * r, x - .15 * r, y - .7 * r, x + .45 * r, y - .45 * r, x - .05 * r, y - .3 * r]); }
		else if (kind === K.crag) crag(x, y, r, aux, seed, snowy);
		else if (kind === K.patch) blob(tone === 2 ? INK.sand : tone === 1 ? INK['grass-light'] : INK['grass-dark'], x, y, r, seed, 10, .5, 1.3, .8, aux);
	}
	if (part === 'coarse' || k < Math.min(GROUND_ART.crowns, GROUND_ART.reeds) * .75) return;
	const f = chunk.fine;
	for (let i = 0; i < f.length; i += 5) {
		if (outside(f[i]!, f[i + 1]!, f[i + 2]!)) continue;
		const x = f[i]!, y = f[i + 1]!, r = f[i + 2]!, kind = kindOf(f[i + 3]!), tone = f[i + 3]! % 4, snowy = snowOf(f[i + 3]!), aux = f[i + 4]!, seed = seedOf(x, y);
		if (kind === K.crown) { if (k < GROUND_ART.crowns) continue; out.dot(INK.shadow, x + .38 * r, y + .5 * r, .95 * r); crown(x, y, r, tone, seed, k >= GROUND_ART.light, snowy); }
		else if (kind === K.palm) { if (k < GROUND_ART.crowns) continue; palm(x, y, r, aux, seed, k >= GROUND_ART.light); }
		else if (kind === K.acacia) { if (k < GROUND_ART.crowns) continue; acacia(x, y, r, aux, seed, k >= GROUND_ART.light); }
		else if (kind === K.ripple) { if (k < GROUND_ART.tufts) continue; const c = Math.cos(aux + Math.PI / 2), s = Math.sin(aux + Math.PI / 2), nx = Math.cos(aux), ny = Math.sin(aux);
			for (let j = -1; j <= 1; j++) { const ox = x + nx * j * r * .35, oy = y + ny * j * r * .35; let px = ox - c * r, py = oy - s * r; for (let q = 1; q <= 4; q++) { const t = -1 + q / 2, bow = (1 - t * t) * r * .12, qx = ox + c * t * r + nx * bow, qy = oy + s * t * r + ny * bow; out.seg(INK.ripple, px, py, qx, qy); px = qx; py = qy; } } }
		else if (kind === K.conifer) { if (k < GROUND_ART.crowns) continue; out.dot(INK.shadow, x + .4 * r, y + .52 * r, .85 * r);
			// A countryside's conifers stand in whole forests: tiers of ragged boughs, softly lit, so many together read as one dark wood.
			if (part) { const tier = (ink: number, ox: number, oy: number, q: number, deep: number, turn: number) => { const ys: number[] = [], n = r * k > 6 ? 18 : 12; for (let j = 0; j < n; j++) { const a = turn + j * 2 * Math.PI / n, d = q * r * (j % 2 ? deep : .9 + .2 * unit(seed, j, 31)); ys.push(x + ox * r + Math.cos(a) * d, y + oy * r + Math.sin(a) * d); } out.poly(ink, ys); };
				tier(INK.conifer, 0, 0, 1.04, .74, aux); if (k >= GROUND_ART.light) { tier(INK['conifer-light'], -.13, -.15, .56 + .12 * unit(seed, 5), .66, aux + .2); if (snowy) frost(x, y, .85 * r, seed); } continue; }
			const xs: number[] = []; for (let j = 0; j < 14; j++) { const a = aux + j * Math.PI / 7, q = j % 2 ? .52 * r : r; xs.push(x + Math.cos(a) * q, y + Math.sin(a) * q); } out.poly(INK.conifer, xs);
			// Its lit side: a smaller star toward the light on most trees, never the same mark on every one.
			if (k >= GROUND_ART.light && unit(seed, 4) < .7) { const ys: number[] = [], q = .42 + unit(seed, 5) * .12; for (let j = 0; j < 10; j++) { const a = aux + j * Math.PI / 5, d = (j % 2 ? .5 : 1) * r * q; ys.push(x - .22 * r + Math.cos(a) * d, y - .24 * r + Math.sin(a) * d); } out.poly(INK['crown-light'], ys); }
			if (snowy && k >= GROUND_ART.light) frost(x, y, .85 * r, seed); }
		else if (kind === K.shrub) { if (k < GROUND_ART.crowns) continue; out.dot(INK.shadow, x + .35 * r, y + .45 * r, .8 * r); out.dot(INK.shrub, x - .2 * r, y + .05 * r, .62 * r); out.dot(INK.shrub, x + .25 * r, y - .1 * r, .58 * r);
			if (k >= GROUND_ART.light) out.dot(INK['shrub-light'], x - .2 * r, y - .25 * r, .26 * r); if (snowy && k >= GROUND_ART.light) frost(x, y, .7 * r, seed); }
		else if (kind === K.stool) { if (k < GROUND_ART.crowns) continue; const ink = INK['stool-0'] + tone; out.dot(INK.shadow, x + .32 * r, y + .42 * r, .92 * r);
			for (let j = 0; j < 4; j++) { const a = aux + j * Math.PI / 2, d = .36 * r; out.dot(ink, x + Math.cos(a) * d, y + Math.sin(a) * d, (.52 + .14 * unit(seed, j, 21)) * r); }
			if (k >= GROUND_ART.light) out.dot(INK['stool-light'], x - .24 * r, y - .28 * r, .36 * r); if (snowy && k >= GROUND_ART.light) frost(x, y, .8 * r, seed); }
		else if (kind === K.reed) { if (k < GROUND_ART.reeds) continue;
			for (let j = 0; j < 6; j++) { const a = -Math.PI / 2 + (j - 2.5) * .26 + (unit(seed, j, 5) - .5) * .2, l = r * (1.1 + unit(seed, j, 6) * .5), bx = x + (j - 2.5) * .12 * r, ex = bx + Math.cos(a) * l, ey = y + Math.sin(a) * l;
				out.seg(INK.reed, bx, y, ex, ey); if (k >= 1 && j % 2) out.dot(INK['reed-head'], ex, ey, .18 * r); } }
		else if (kind === K.tuft || kind === K.marram) { if (k < GROUND_ART.tufts) continue; const ink = kind === K.marram ? INK.marram : INK.tuft;
			if (kind === K.tuft) out.dot(INK.scrub, x, y - .1 * r, .32 * r);
			for (let j = 0; j < 5; j++) { const a = -Math.PI / 2 + (j - 2) * .38 + (unit(seed, j, 7) - .5) * .2; out.seg(ink, x, y, x + Math.cos(a) * r, y + Math.sin(a) * r * (kind === K.marram ? 1.3 : 1)); } }
		else if (kind === K.bloom) { if (k < GROUND_ART.tufts) continue; for (let j = 0; j < 7; j++) { const a = unit(seed, j, 25) * 6.28, d = r * Math.sqrt(unit(seed, j, 26)); out.dot(tone ? INK.bloom : INK['bloom-pale'], x + Math.cos(a) * d, y + Math.sin(a) * d, .13 + .09 * unit(seed, j, 27)); } }
		else if (kind === K.scree) { if (k < .5) continue; stone(INK['rock-shade'], x + .3 * r, y + .35 * r, r, seed, 5, aux); stone(INK.rock, x, y, r, seed, 5, aux); if (k * r > 3) out.poly(snowy ? INK.snow : INK['rock-light'], [x - .6 * r, y - .05 * r, x - .1 * r, y - .55 * r, x + .1 * r, y - .15 * r]); }
	}
}
/** A tile's box (normalised) in the metres of a row, for a countryside's rows. A City's row is always painted whole: leaving out its
 * marks beyond the tile would shift the smoothing of the edges inside it. */
const metres = (row: GroundRow, tile?: readonly [number, number, number, number]): [number, number, number, number] | undefined => tile && row.part && [tile[0] / row.scale[0], tile[1] / row.scale[1], tile[2] / row.scale[0], tile[3] / row.scale[1]] || undefined;
/** Draws a row on a tile whose context maps the normalised frame to its pixels; false where nothing of it is for this resolution. */
export function paintGroundRow(ctx: CanvasRenderingContext2D, row: GroundRow, inks: readonly GroundInk[], tile?: readonly [number, number, number, number]): boolean {
	const k = Math.abs(ctx.getTransform().a) * row.scale[0], paths: (Path2D | null)[] = inks.map(() => null), path = (ink: number) => paths[ink] ?? (paths[ink] = new Path2D());
	drawGround(row, k, {
		poly: (ink, xs) => { const p = path(ink); p.moveTo(xs[0]!, xs[1]!); for (let i = 2; i < xs.length; i += 2) p.lineTo(xs[i]!, xs[i + 1]!); p.closePath(); },
		dot: (ink, x, y, r) => { const p = path(ink); if (r * k < 1) p.rect(x - r, y - r, 2 * r, 2 * r); else { p.moveTo(x + r, y); p.arc(x, y, r, 0, Math.PI * 2); } },
		seg: (ink, ax, ay, bx, by) => { const p = path(ink); p.moveTo(ax, ay); p.lineTo(bx, by); },
	}, metres(row, tile));
	if (!paths.some(Boolean)) return false;
	ctx.save(); ctx.transform(row.scale[0], 0, 0, row.scale[1], 0, 0);
	paths.forEach((p, i) => { if (!p) return; const ink = inks[i]!; ctx.globalAlpha = ink.opacity;
		if (ink.width > 0) { if (ink.stroke === 'none') return; ctx.strokeStyle = ink.stroke; ctx.lineWidth = Math.max(ink.width, .5 / k); ctx.lineCap = 'round'; ctx.stroke(p); }
		else if (ink.fill !== 'none') { ctx.fillStyle = ink.fill; ctx.fill(p, 'nonzero'); } });
	ctx.restore();
	return true;
}
/** The same row as SVG path data per ink, in metres beneath `transform`; `k` is the tile's pixels per metre. */
export function groundRowSvg(row: GroundRow, k: number, tile?: readonly [number, number, number, number]): { transform: string; paths: { ink: number; d: string }[] } {
	const parts: string[][] = [], v = (n: number) => Number(n.toFixed(2)), at = (ink: number) => parts[ink] ?? (parts[ink] = []);
	drawGround(row, k, {
		poly: (ink, xs) => { let d = `M${v(xs[0]!)},${v(xs[1]!)}`; for (let i = 2; i < xs.length; i += 2) d += `L${v(xs[i]!)},${v(xs[i + 1]!)}`; at(ink).push(d + 'Z'); },
		dot: (ink, x, y, r) => { at(ink).push(`M${v(x - r)},${v(y)}a${v(r)},${v(r)} 0 1 0 ${v(2 * r)},0a${v(r)},${v(r)} 0 1 0 ${v(-2 * r)},0Z`); },
		seg: (ink, ax, ay, bx, by) => { at(ink).push(`M${v(ax)},${v(ay)}L${v(bx)},${v(by)}`); },
	}, metres(row, tile));
	const paths: { ink: number; d: string }[] = []; parts.forEach((list, ink) => { if (list?.length) paths.push({ ink, d: list.join('') }); });
	return { transform: `scale(${row.scale[0]} ${row.scale[1]})`, paths };
}
/** Bytes the marks of these rows hold. */
export function groundBytes(rows: readonly GroundRow[]): number { return rows.reduce((sum, r) => sum + (r.part === 'fine' ? 0 : r.chunk.coarse.byteLength) + (r.part === 'coarse' ? 0 : r.chunk.fine.byteLength), 0); }
