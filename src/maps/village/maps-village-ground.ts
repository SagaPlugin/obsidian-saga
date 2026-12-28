import type { MapDocument, MapPoint } from '../maps-model';
import type { PhysicalPath } from '../rendering/maps-render-model';
import { physicalGroundOf, type PhysicalGround } from '../city/generation/maps-city-urban';
import { groundArtRows, groundNoise, placeGroundArt, type GroundArtSite, type GroundLand } from '../city/rendering/maps-city-ground-art';
import { drawnRivers } from '../rendering/maps-v2-presentation';
import { villageLayer, type VillageLayer, type VillageRoute } from './maps-village';

/** Ground cartography of a Village map (docs/maps-village.md, Ground cartography): the City's own rules, marks and painter
 * (`maps-city-ground-art.ts`) over the whole of a Village's frame. This file only says what stands on that ground: the accepted
 * land uses decide what is wood, coppice or grass, and fields, holdings, ways, the palisade and water are kept clear. Presentation
 * only: it reads the stored structure and the physical layers and changes neither.
 *
 * Land use and room are read from one raster of the frame, so a mark costs the same however intricate the areas are. */
const RASTER = { /** Smallest square, metres, and the most squares. */ cell: 2.5, most: 1500000, /** Room is measured this far, metres. */ reach: 40 } as const;
/** Chunk size, metres, the most marks, and the frame beyond which the lattices widen instead of holding more, square metres. */
const COUNTRY = { chunk: 200, mostFine: 320000, mostCoarse: 120000, area: 14e6 } as const;
/** Half widths of the drawn ways with their casings, metres. */
const WAY: Record<VillageRoute['class'], number> = { road: 3.6, street: 3.4, lane: 2.6, drove: 3.8, track: 1.4 };
/** A palisade with its bank and ditch, metres either side of its line. */
const PALISADE = 9;
/** What a land use is to the ground cartography. Fields, heath, a green and a market keep the drawing they have. */
const LAND: Partial<Record<VillageLayer['structure']['landUse'][number]['use'], GroundLand>> = { open: 'open', wood: 'wood', common: 'common', meadow: 'meadow', pasture: 'pasture', coppice: 'coppice' };
const LANDS: readonly (GroundLand | null)[] = [null, 'open', 'wood', 'common', 'meadow', 'pasture', 'coppice'];
/** How far growth may wander across the edge between two land uses, metres, both ways together. */
const EDGE = 44;
/** Squares the ground's own cells are read by, metres: finer than any mark stands apart. */
const SITE_SQUARE = 5;
/** In the raster: ground that takes no mark. */
const TAKEN = 255;

/** The ground cartography of a Village map as rows of layer `village`, to be painted over its land and beneath its water, holdings and
 * ways; null where its ground is missing or stale, and the map then keeps its plain woodland and field trees. */
export function* villageGroundSteps(doc: MapDocument): Generator<void, PhysicalPath[] | null> {
	const layer = villageLayer(doc); if (!layer) return null;
	let g: PhysicalGround; try { g = physicalGroundOf(doc); } catch { return null; }
	yield;
	const { tones, marks } = groundArtRows(yield* placeGroundArt(yield* villageGroundSite(layer, g, drawnRivers(doc))), g.W, g.H, 'village'); return [...tones, ...marks];
}

export function* villageGroundSite(layer: VillageLayer, g: PhysicalGround, rivers: readonly { points: readonly MapPoint[]; half: number }[]): Generator<void, GroundArtSite> {
	const S = layer.structure, W = g.W * 1000, H = g.H * 1000, cell = Math.max(RASTER.cell, Math.sqrt(W * H / RASTER.most)), nx = Math.ceil(W / cell), ny = Math.ceil(H / cell), use = new Uint8Array(nx * ny);
	const pitchOf = (p: MapPoint): MapPoint => [p[0] * W, p[1] * H];
	const fill = (rings: readonly (readonly MapPoint[])[], value: number) => fillRings(use, nx, ny, cell, rings, value);
	// In the order the land is drawn, so the raster says what is seen.
	let n = 0; const land = function* (of: readonly string[]): Generator<void> { for (const u of S.landUse) if (of.includes(u.use)) for (const a of u.areas) { fill([a.outer, ...a.holes], LAND[u.use] ? LANDS.indexOf(LAND[u.use]!) : TAKEN); if (++n % 24 === 0) yield; } };
	for (const kind of ['open', 'wood', 'common', 'meadow', 'green', 'pasture', 'coppice', 'market', 'heath', 'arable']) yield* land([kind]);
	for (const h of [...S.holdings, ...S.sites]) fill([h.ring], TAKEN);
	yield;
	// Sea and lakes: everything but the land, then the lakes on it.
	if (g.bodies) { const dry = new Uint8Array(nx * ny); for (const a of g.bodies.land) fillRings(dry, nx, ny, cell, [a.outer, ...a.holes].map(r => r.map(pitchOf)), 1); for (let i = 0; i < use.length; i++) if (!dry[i]) use[i] = TAKEN; for (const a of g.bodies.lakes) fill([a.outer, ...a.holes].map(r => r.map(pitchOf)), TAKEN); yield; }
	// Ways, the palisade, beds and shores are lines with a width: squares within it are taken.
	const line = (points: readonly (readonly [number, number])[], half: number, sx = 1, sy = 1) => { for (let i = 1; i < points.length; i++) stroke(use, nx, ny, cell, points[i - 1]![0] * sx, points[i - 1]![1] * sy, points[i]![0] * sx, points[i]![1] * sy, half); };
	for (const r of S.routes) line(r.points, WAY[r.class]);
	for (const s of S.sites) for (const path of s.access) line(path, .8);
	if (S.palisade) line([...S.palisade.ring, S.palisade.ring[0]!], PALISADE);
	for (const r of rivers) line(r.points, r.half * H, W, H);
	for (const shore of g.shores) line(shore, 1.5, 1000, 1000);
	yield;
	const far = yield* distances(use, nx, ny, RASTER.reach / cell), at = (x: number, y: number) => Math.min(ny - 1, Math.max(0, Math.floor(y / cell))) * nx + Math.min(nx - 1, Math.max(0, Math.floor(x / cell)));
	const pitch = Math.max(1, Math.sqrt(W * H / COUNTRY.area)), stem = `village:${layer.seed}:${layer.fabric.salt ?? 0}`, noise = groundNoise(stem);
	// Growth does not end on a surveyed line: where two uses meet, what grows wanders a little either side of the stored edge.
	const growing = (x: number, y: number): GroundLand | null => { const own = use[at(x, y)]!, over = use[at(x + (noise(x, y, 38, 91) - .5) * EDGE, y + (noise(x, y, 38, 92) - .5) * EDGE)]!; return LANDS[over && over !== TAKEN ? over : own] ?? null; };
	// The ground's cell at a place is asked for many times over: it is found once for each small square.
	const square = SITE_SQUARE, sx = Math.ceil(W / square) + 1, sites = new Int32Array(sx * (Math.ceil(H / square) + 1)).fill(-1), siteAt = (x: number, y: number): number => { const i = Math.floor(Math.max(0, Math.min(g.W, x)) * 1000 / square), j = Math.floor(Math.max(0, Math.min(g.H, y)) * 1000 / square), n = j * sx + i, held = sites[n]!; return held >= 0 ? held : sites[n] = g.siteAt((i + .5) * square / 1000, (j + .5) * square / 1000); };
	return { g: { ...g, siteAt }, W: g.W, H: g.H, stem, bounds: [0, 0, W, H], country: { chunk: COUNTRY.chunk, mostFine: COUNTRY.mostFine, mostCoarse: COUNTRY.mostCoarse, pitch },
		room: (x, y) => { const d = far[at(x, y)]!; return d <= 0 ? -1 : d * cell - cell * .3; },
		hold: (x, y) => x < 1 || y < 1 || x > W - 1 || y > H - 1 || use[at(x, y)] === TAKEN ? 0 : 1,
		inTown: () => false, land: growing };
}
/** Fills the squares whose centre lies inside the rings (even-odd). */
function fillRings(grid: Uint8Array, nx: number, ny: number, cell: number, rings: readonly (readonly MapPoint[])[], value: number): void {
	const rows = new Map<number, number[]>();
	for (const ring of rings) for (let i = 0; i < ring.length; i++) { let a = ring[i]!, b = ring[(i + 1) % ring.length]!; if (a[1] === b[1]) continue; if (a[1] > b[1]) [a, b] = [b, a];
		for (let j = Math.max(0, Math.ceil(a[1] / cell - .5)); j < ny && (j + .5) * cell < b[1]; j++) { const x = a[0] + (b[0] - a[0]) * ((j + .5) * cell - a[1]) / (b[1] - a[1]), row = rows.get(j); if (row) row.push(x); else rows.set(j, [x]); } }
	for (const [j, xs] of rows) { xs.sort((a, b) => a - b); for (let k = 0; k + 1 < xs.length; k += 2) { const from = Math.max(0, Math.ceil(xs[k]! / cell - .5)), to = Math.min(nx - 1, Math.floor(xs[k + 1]! / cell - .5)); if (to >= from) grid.fill(value, j * nx + from, j * nx + to + 1); } }
}
/** Takes the squares whose centre lies within `half` metres of a segment, and always those it runs through. */
function stroke(grid: Uint8Array, nx: number, ny: number, cell: number, ax: number, ay: number, bx: number, by: number, half: number): void {
	const r = Math.max(half, cell * .5), ex = bx - ax, ey = by - ay, l = ex * ex + ey * ey || 1;
	for (let j = Math.max(0, Math.floor((Math.min(ay, by) - r) / cell)); j <= Math.min(ny - 1, Math.floor((Math.max(ay, by) + r) / cell)); j++) for (let i = Math.max(0, Math.floor((Math.min(ax, bx) - r) / cell)); i <= Math.min(nx - 1, Math.floor((Math.max(ax, bx) + r) / cell)); i++) {
		const x = (i + .5) * cell, y = (j + .5) * cell, t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / l)); if (Math.hypot(x - ax - t * ex, y - ay - t * ey) <= r) grid[j * nx + i] = TAKEN; }
}
/** Each square's distance to the nearest taken one, in squares, at most `most`: exact down the columns, then along the rows. */
function* distances(grid: Uint8Array, nx: number, ny: number, most: number): Generator<void, Float32Array> {
	const down = new Float32Array(nx * ny), out = new Float32Array(nx * ny), span = Math.ceil(most);
	for (let j = 0; j < ny; j++) { for (let i = 0, n = j * nx; i < nx; i++, n++) down[n] = grid[n] === TAKEN ? 0 : j ? Math.min(most, down[n - nx]! + 1) : most; if (j % 128 === 127) yield; }
	for (let j = ny - 2; j >= 0; j--) { for (let i = 0, n = j * nx; i < nx; i++, n++) { const d = down[n + nx]! + 1; if (d < down[n]!) down[n] = d; } if (j % 128 === 0) yield; }
	// The lower envelope of the columns' parabolas along each row.
	const v = new Int32Array(nx), z = new Float64Array(nx + 1);
	for (let j = 0; j < ny; j++) { const o = j * nx; let k = -1;
		for (let q = 0; q < nx; q++) { const f = down[o + q]!; if (f >= most) continue; let s = -Infinity;
			while (k >= 0) { const p = v[k]!, h = down[o + p]!; s = (f * f + q * q - h * h - p * p) / (2 * (q - p)); if (s > z[k]!) break; k--; }
			if (k < 0) s = -Infinity; v[++k] = q; z[k] = s; }
		if (k < 0) out.fill(most, o, o + nx);
		else for (let q = 0, m = 0; q < nx; q++) { while (m < k && z[m + 1]! < q) m++; const p = v[m]!, d = q - p; out[o + q] = d > span || d < -span ? most : Math.min(most, Math.sqrt(d * d + down[o + p]! ** 2)); }
		if (j % 64 === 63) yield; }
	return out;
}
