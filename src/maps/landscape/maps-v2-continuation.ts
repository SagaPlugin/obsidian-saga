import type { MapPoint } from '../maps-model';
import { contractOf } from './maps-continuity';
import type { Kept, Patch } from './maps-country-v2';
import type { Domain } from './maps-region-v2';
import { clamp, components, fbm, hops, smoothstep } from './maps-v2-fields';
import type { Checkpoint } from './maps-v2-mesh';
import { patchAnchors, patchHasForeign, patchReader } from './maps-v2-patches';
import { parallelScale, worldLatitude } from './maps-world-projection';

/** How a map goes on with what its child maps show at their borders, where they existed before it (contract 2 of their protected blocks).
 * The child is the start of the ground beside it, never a stamp on it: what is carried outward is the *difference* between the child and what
 * this map makes there itself, so past its reach the recipe alone decides. Only the child's own border counts. Its frame says nothing.
 *
 * Each cell outside reads the whole border, weighted by distance. Right beside it that is the one cell next door; farther out it is the mean
 * of a longer and longer stretch. So a small wood or a single dry hollow is gone after a cell or two while a great desert goes on, without
 * any feature being measured. Several children blend the same way.
 *
 * Cover has no part in this: it follows from the climate and heights that are carried on. */

/** How far the difference goes, in cells: a share of the child's own size on this map, between these limits. */
const CLIMATE_REACH = { share: .55, least: 4, most: 14 } as const, RELIEF_REACH = { share: .5, least: 4, most: 10 } as const;
type Reach = typeof CLIMATE_REACH | typeof RELIEF_REACH;
export const continues = (patch: Patch): boolean => contractOf(patch.layout.patch) >= 2;
/** Mean distance between two cells, in map heights. */
const cellOf = (d: Domain, aspect: number) => Math.sqrt(aspect / d.mask.length);

/** The cells of a child that lie beside land which is no child's, and the cells just outside them. */
interface Border { patch: Patch; own: number[]; cells: number[]; }
interface Ground { d: Domain; aspect: number; cell: number; /** Dry ground no child owns: what may take anything over. */ free: boolean[]; borders: Border[]; /** Cells from a to b, true to scale along their own parallel on a World. */ away: (a: number, b: number) => number; offset: (a: number, b: number) => MapPoint; }
function groundAround(d: Domain, kept: Kept, aspect: number, world: boolean): Ground | null {
	const patches = kept.patches.filter(patch => continues(patch) && (!world || patchHasForeign(patch.layout.patch))); if (!patches.length) return null;
	const beyond = new Set(d.outside ?? []), taken = new Set(kept.land), free = d.mask.map((v, i) => (v > 0 || beyond.has(i)) && !taken.has(i)), cell = cellOf(d, aspect), sites = d.mesh.sites;
	const offset = (a: number, b: number): MapPoint => { const [ax, ay] = sites[a]!, [bx, by] = sites[b]!; return [(bx - ax) * aspect * (world ? parallelScale(worldLatitude((ay + by) / 2)) : 1) / cell, (by - ay) / cell]; };
	const borders = patches.flatMap((patch): Border[] => { const own = patch.cells.filter((_, k) => patch.ground[k] === 1), cells = own.filter(i => d.mesh.neighbours[i]!.some(j => free[j])); return cells.length ? [{ patch, own, cells }] : []; });
	return borders.length ? { d, aspect, cell, free, borders, offset, away: (a, b) => Math.hypot(...offset(a, b)) } : null;
}
const hopsFrom = (d: Domain, cells: readonly number[]) => { const from = new Set(cells); return hops(d.mesh.neighbours, d.mask.map((_, i) => from.has(i))); };
/** Right beside a border the map's own small variation gives way to what the child shows there, over this many cells. */
const MEETS = 5;
/** A field this map made itself, going on from what the children show at their borders. */
async function carried(g: Ground, reach: Reach, own: readonly number[], shown: (border: Border, i: number) => number | undefined, checkpoint: Checkpoint): Promise<number[]> {
	const sums = g.free.map(() => 0), weights = g.free.map(() => 0);
	for (const border of g.borders) {
		const far = clamp(Math.sqrt(border.own.length) * reach.share, reach.least, reach.most), given = border.cells.map(i => shown(border, i) ?? own[i]!), change = border.cells.map((i, k) => given[k]! - own[i]!), close = hopsFrom(g.d, border.cells);
		for (let i = 0, work = 0; i < g.free.length; i++) {
			// A hop is seldom longer than two cells, so nothing within reach is passed over.
			if (!g.free[i] || !(close[i]! <= far * 2 + 2)) continue; if (++work % 128 === 0) await checkpoint();
			let nearest = Infinity, sum = 0, edge = 0, weight = 0;
			for (const [k, b] of border.cells.entries()) { const away = Math.max(.3, g.away(i, b)), w = 1 / away ** 2.5; sum += change[k]! * w; edge += given[k]! * w; weight += w; if (away < nearest) nearest = away; }
			const share = 1 / nearest ** 2.5, led = own[i]! + sum / weight * (1 - smoothstep(.8, far + .8, nearest)); sums[i]! += (led + (edge / weight - led) * (1 - smoothstep(1, MEETS, nearest))) * share; weights[i]! += share;
		}
		await checkpoint();
	}
	return sums.map((v, i) => weights[i] ? v / weights[i] : own[i]!);
}

/** Climate beside the children: called on the map's own finished field, before the children's own cells take what they show. */
export async function continueClimate(d: Domain, kept: Kept, aspect: number, world: boolean, climate: { temperature: number[]; moisture: number[] }, checkpoint: Checkpoint): Promise<void> {
	const g = groundAround(d, kept, aspect, world); if (!g) return;
	const read = new Map(g.borders.map(border => [border, patchReader(border.patch.layout)]));
	const next = await Promise.all((['temperature', 'moisture'] as const).map(type => carried(g, CLIMATE_REACH, climate[type], (border, i) => read.get(border)!.sample(type, d.mesh.sites[i]!), checkpoint)));
	for (let i = 0; i < g.free.length; i++) if (g.free[i]) { climate.temperature[i] = clamp(next[0]![i]!); climate.moisture[i] = clamp(next[1]![i]!); }
}

/** A range that a child's border cuts goes on for a share of the length its mountain ground has inside, in cells, between these limits. */
const RANGE_REACH = { share: 1.1, least: 5, most: 15 } as const;
/** Cells a range is wider than the ground it left the child on, on either side, and the wavelength and strength of what breaks up its edge. */
const RANGE_WIDTH = 3, EDGE_WAVE = 3.6, EDGE_NOISE = .6;
/** What mountain ground stands at where a range runs out, and how far its valleys lie below its crests. */
const RANGE_END = .64, VALLEY = .09;
/** The height from which ground that is partly mountain on the child is mountain here (`mountainous` asks for .6). */
const STANDS = .56;
/** Where a child's ranges leave it: for each of its border cells on mountain ground, which way the range runs on and how far. */
interface Exit { cell: number; way: MapPoint; reach: number; }
function exitsOf(g: Ground, border: Border): Exit[] {
	const read = patchReader(border.patch.layout), sites = g.d.mesh.sites, near = g.d.mesh.neighbours, own = new Set(border.own), high = new Set(border.patch.cells.filter((i, k) => own.has(i) && read.mountain(sites[i]!) >= (border.patch.heights[k]! >= STANDS ? .15 : .5))); if (!high.size) return [];
	const size = new Map<number, number>(); for (const group of components(near, g.free.map((_, i) => high.has(i) ? 'high' : ''))) for (const i of group) size.set(i, group.length);
	// The last stretch of each crest that crosses the border, as directions; opposite ways along one line are the same.
	const lines = patchAnchors(border.patch.layout, 'crest').filter(item => item.points.length >= 2).map(({ points }) => { const a = points[0]!, b = points[points.length - 1]!; return { at: b, angle: Math.atan2(b[1] - a[1], (b[0] - a[0]) * g.aspect) }; });
	return border.cells.filter(i => high.has(i)).map((i): Exit => {
		let nx = 0, ny = 0; for (const j of near[i]!) if (g.free[j] && !own.has(j)) { const [x, y] = g.offset(i, j), length = Math.hypot(x, y) || 1; nx += x / length; ny += y / length; }
		const out = Math.hypot(nx, ny) || 1; nx /= out; ny /= out; let c = 0, s = 0;
		for (const line of lines) { const away = Math.hypot((line.at[0] - sites[i]![0]) * g.aspect, line.at[1] - sites[i]![1]) / g.cell; if (away < 4) { const w = 1 / (1 + away * away); c += Math.cos(line.angle * 2) * w; s += Math.sin(line.angle * 2) * w; } }
		const long = clamp(Math.sqrt(size.get(i)!) * RANGE_REACH.share, RANGE_REACH.least, RANGE_REACH.most); if (!c && !s) return { cell: i, way: [nx, ny], reach: Math.max(RANGE_REACH.least, long * .5) };
		let angle = Math.atan2(s, c) / 2; if (Math.cos(angle) * nx + Math.sin(angle) * ny < 0) angle += Math.PI;
		// A range that runs along the border rather than through it leaves only its flank outside.
		const along = Math.cos(angle) * nx + Math.sin(angle) * ny, x = Math.cos(angle) + nx * .35, y = Math.sin(angle) + ny * .35, length = Math.hypot(x, y) || 1;
		return { cell: i, way: [x / length, y / length], reach: Math.max(RANGE_REACH.least, long * (.6 + .4 * smoothstep(.1, .6, along))) };
	});
}
/** Relief around the children: the ground beside them goes on from theirs, and their ranges run on as ranges. `shown` gives the height of every
 * cell a child decides itself, its sea included. What its map holds of the ground abroad leads a few cells out, whichever side of its frame they lie on. */
export async function continueRelief(d: Domain, kept: Kept, aspect: number, world: boolean, heights: number[], seed: string, checkpoint: Checkpoint): Promise<void> {
	const patches = kept.patches.filter(continues), g = groundAround(d, kept, aspect, world), shown = new Map<number, number>();
	for (const patch of patches) { patch.cells.forEach((i, k) => { if (patch.ground[k] !== -1) shown.set(i, patch.ground[k] ? patch.heights[k]! : 0); }); }
	if (g) {
		const next = await carried(g, RELIEF_REACH, heights, (_, i) => shown.get(i), checkpoint);
		for (let i = 0; i < heights.length; i++) if (g.free[i]) heights[i] = clamp(next[i]!, .012, 1);
		for (const border of g.borders) {
			const read = patchReader(border.patch.layout), close = hopsFrom(d, border.cells);
			for (let i = 0; i < heights.length; i++) {
				if (!g.free[i] || !(close[i]! < 7)) continue; const abroad = read.abroad(d.mesh.sites[i]!); if (abroad === undefined) continue;
				heights[i] = heights[i]! + (Math.max(.012, abroad) - heights[i]!) * smoothstep(.5, 2, close[i]!) * (1 - smoothstep(2, 7, close[i]!));
			}
		}
		await continueRanges(g, shown, heights, seed, checkpoint);
	}
	for (const [i, h] of shown) heights[i] = h;
	// Only the child's own ground is mirrored across its frame. What lies beside its land inside the frame is this map's.
	for (const patch of patches) for (const { cell, partner } of patch.layout.ring) { const value = shown.get(partner); if (value !== undefined) heights[cell] = value; }
}
async function continueRanges(g: Ground, shown: ReadonlyMap<number, number>, heights: number[], seed: string, checkpoint: Checkpoint): Promise<void> {
	const exits = g.borders.flatMap(border => exitsOf(g, border)); if (!exits.length) return;
	const { d, cell } = g, near = d.mesh.neighbours, sites = d.mesh.sites, broken = fbm(seed + ':range-edge', 3, 1 / (cell * EDGE_WAVE)), rough = fbm(seed + ':range-crest', 2, 1 / (cell * 3.2)), swing = fbm(seed + ':range-way', 2, 1 / (cell * 9));
	const at = (i: number): MapPoint => [sites[i]![0] * g.aspect, sites[i]![1]], close = hopsFrom(d, exits.map(exit => exit.cell)), beyond = hops(near, g.free.map((_, i) => shown.has(i)));
	for (let i = 0, work = 0; i < heights.length; i++) {
		if (!g.free[i] || !(close[i]! <= RANGE_REACH.most * 2)) continue; if (++work % 64 === 0) await checkpoint();
		// How far out on the range nearest to it this cell lies: 0 at the border, 1 at its end or its edge.
		let out = Infinity, nearest = Infinity, run = 0, across = 0, top = 0, weight = 0; const [px, py] = at(i), bend = swing(px, py);
		for (const exit of exits) {
			const [x, y] = g.offset(exit.cell, i), away = Math.hypot(x, y); if (away > exit.reach * 1.6 + 2) continue; if (away < nearest) nearest = away;
			// Ranges curve: farther out the way they run turns with a slow field of the map's own.
			const turn = bend * .9 * Math.min(1, away / 8), cos = Math.cos(turn), sin = Math.sin(turn), wx = exit.way[0] * cos - exit.way[1] * sin, wy = exit.way[0] * sin + exit.way[1] * cos;
			const along = x * wx + y * wy, side = Math.abs(x * wy - y * wx), width = RANGE_WIDTH * (1 - .45 * clamp(along / exit.reach)), t = Math.hypot(along > 0 ? along / exit.reach : along / RANGE_WIDTH, side / width);
			const w = 1 / (away + .3) ** 2; top += shown.get(exit.cell)! * w; weight += w; if (t < out) { out = t; run = clamp(along / exit.reach); across = x * wy - y * wx; }
		}
		if (!Number.isFinite(out)) continue;
		const edge = out + broken(px, py) * EDGE_NOISE * smoothstep(.25, .8, out), ground = 1 - smoothstep(.84, 1.14, edge), foot = 1 - smoothstep(1, 1.8, edge); if (foot <= 0) continue;
		// Crests a couple of cells apart along the range, broken by noise: high and sheer enough to be mountain by itself.
		const crest = .5 + .5 * Math.cos(across * Math.PI / 1.5 + rough(px, py) * 4), high = top / weight * (1 - run) + RANGE_END * run, beside = smoothstep(.8, 3, nearest), stands = clamp(high + (Math.max(0, RANGE_END - high) + .05 - VALLEY * (1 - crest) + rough(px + 5, py - 3) * .05) * beside, .52, 1);
		// The first cells outside already stand as the border does. Right beside mountain they rise with it, or a ditch would part the range from the child;
		// farther along, where the border is low, a front would be a wall along it.
		const front = beyond[i]! > 1 ? 1 : .1 + .75 * (1 - smoothstep(1, 1.8, nearest)), h = heights[i]!, raised = h + (Math.max(h, .4) - h) * foot * .55 * front; heights[i] = raised + (Math.max(raised, stands) - raised) * ground * front;
	}
	// A pit between crests would hold a lake no child shows: it is filled to its lowest neighbour.
	for (let pass = 0; pass < 3; pass++) for (let i = 0; i < heights.length; i++) if (g.free[i] && heights[i]! > .5) { const low = Math.min(...near[i]!.map(j => heights[j]!)); if (heights[i]! < low) heights[i] = low + 1e-4; }
}
/** A child's spine led on beyond its border, as the same range: each end that reaches the border runs as far as the range it belongs to. Whatever of
 * it already lies abroad counts towards that. `points` and the result are in map coordinates. */
export function continueSpines(d: Domain, kept: Kept, aspect: number, world: boolean, spines: { patch: Patch; points: MapPoint[] }[], seed: string, /** The cell a point lies in. Given, not imported: this module is read before the engine is. */ cellAt: (p: MapPoint) => number): MapPoint[][] {
	const g = groundAround(d, kept, aspect, world); if (!g) return spines.map(item => item.points);
	const swing = fbm(seed + ':range-way', 2, 1 / (g.cell * 9)), exits = new Map(g.borders.map(border => [border.patch, exitsOf(g, border)])), sites = d.mesh.sites;
	return spines.map(({ patch, points }) => {
		const leaving = exits.get(patch); if (!leaving?.length || points.length < 2) return points; const line = [...points];
		for (const end of [true, false]) {
			const tip = end ? line[line.length - 1]! : line[0]!, before = end ? line[line.length - 2]! : line[1]!, gap = (exit: Exit) => Math.hypot((sites[exit.cell]![0] - tip[0]) * aspect, sites[exit.cell]![1] - tip[1]) / g.cell, exit = leaving.reduce((a, b) => gap(b) < gap(a) ? b : a);
			const away = gap(exit), inside = !g.free[cellAt(tip)]; if (inside ? away > 1.6 : away > exit.reach) continue;
			let heading = Math.atan2(tip[1] - before[1], (tip[0] - before[0]) * aspect), at: MapPoint = tip; const own = Math.atan2(exit.way[1], exit.way[0]);
			// A spine that turns back into its child is not led on.
			if (Math.cos(heading - own) < 0) { if (inside) continue; } else heading += Math.atan2(Math.sin(own - heading), Math.cos(own - heading)) * .5;
			const run: MapPoint[] = [];
			for (let k = 0; k < Math.round(exit.reach * .85 - (inside ? 0 : away)); k++) {
				const px = at[0] * aspect, next: MapPoint = [at[0] + Math.cos(heading) * g.cell / aspect, at[1] + Math.sin(heading) * g.cell]; heading += swing(px, at[1]) * .25;
				if (next[0] < .01 || next[0] > .99 || next[1] < .01 || next[1] > .99) break; const cell = cellAt(next); if (!g.free[cell]) { if (inside && k < 2) { at = next; continue; } break; }
				run.push(next); at = next;
			}
			if (end) line.push(...run); else line.unshift(...run.reverse());
		}
		return line;
	});
}
