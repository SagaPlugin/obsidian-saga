import { random } from '../maps-primitives';
import { components, hops } from './maps-v2-fields';
import { signedArea, type SimulationMesh } from './maps-v2-mesh';
import { WORLD_ASPECT, parallelScale, worldLatitude } from './maps-world-projection';

/** How a World's free land is divided among its Continents. A Continent is a semantic area, not a landmass:
 * - seats are given to the landmasses by their true size (the atlas' cells weighted by their parallel): one to each great
 *   landmass, largest first, and any left over by highest averages, so with more Continents than great landmasses the
 *   largest landmass is shared between two, and with fewer a great landmass without a seat joins the Continent nearest to it;
 * - on a shared landmass the Continents grow from seeds set far apart, over a cost that makes high ground dear, so their
 *   common border keeps to a range where there is one;
 * - an island joins, whole, the Continent whose land is nearest on the atlas, when that land is within `ISLAND_REACH`. That
 *   is how a Continent comes to be several parts. An island farther out in the ocean belongs to no Continent until the
 *   author paints it into one: a World's Continents do not have to hold every piece of its land, and a Continent that
 *   took in islands half a world away would have no map of its own worth the name.
 * - The atlas does not wrap, for identity either: an island at its east edge never joins land at its west edge, because a
 *   Continent that straddled the seam could have no map at all.
 * Nothing is read from a landmass' identity afterwards: the result is one list of cells per Continent. Deterministic. */
/** How far from a Continent's land an island may lie and still be part of it, in map heights (a tenth of the way from pole to pole). */
export const ISLAND_REACH = .1;
export function worldDivisions(g: { mesh: SimulationMesh; touching: readonly number[][]; heights: readonly number[] }, free: readonly boolean[], count: number, key: string): number[][] {
	const sites = g.mesh.sites, n = sites.length, cells = free.flatMap((v, i) => v ? [i] : []); if (!cells.length || count < 1) return [];
	const size = g.mesh.cells.map((cell, i) => free[i] ? Math.abs(signedArea(cell)) * parallelScale(worldLatitude(sites[i]![1])) : 0), rng = random(key), rough = sites.map(() => .85 + rng() * .3);
	/** Distance on the atlas with the parallel's true length. It never goes round the seam. */
	const apart = (a: number, b: number) => Math.hypot((sites[a]![0] - sites[b]![0]) * WORLD_ASPECT * parallelScale(worldLatitude((sites[a]![1] + sites[b]![1]) / 2)), sites[a]![1] - sites[b]![1]);
	const pieces = components(g.touching, free.map(v => v ? 'land' : '')).map(group => ({ cells: group, area: group.reduce((sum, i) => sum + size[i]!, 0) })).sort((a, b) => b.area - a.area || a.cells[0]! - b.cells[0]!);
	const total = pieces.reduce((sum, piece) => sum + piece.area, 0), seats = pieces.map(() => 0);
	// A landmass under a twenty-fifth of the land is an island and has no seat of its own. Every greater one has a seat before any has two;
	// seats left over go by highest averages, each to the landmass with the most land per seat it would then hold.
	const great = (k: number) => !k || pieces[k]!.area >= total * .04;
	for (let seat = 0; seat < Math.min(count, cells.length); seat++) {
		let best = pieces.findIndex((_, k) => great(k) && !seats[k]);
		if (best < 0) { let value = -1; pieces.forEach((piece, k) => { if (!great(k) || seats[k]! >= piece.cells.length) return; const v = piece.area / (seats[k]! + 1); if (v > value) { value = v; best = k; } }); }
		if (best < 0) break; seats[best]!++;
	}
	const depth = hops(g.touching, free.map(v => !v)), seeds: number[] = [];
	pieces.forEach((piece, k) => {
		const wanted = seats[k]; if (!wanted) return;
		// The first seed lies deep inland; each further one as far from the others as the landmass allows.
		const own = [piece.cells.reduce((best, i) => depth[i]! * rough[i]! > depth[best]! * rough[best]! ? i : best, piece.cells[0]!)], nearest = piece.cells.map(i => apart(i, own[0]!));
		while (own.length < wanted) {
			let best = 0; for (let c = 1; c < piece.cells.length; c++) if (nearest[c]! * rough[piece.cells[c]!]! > nearest[best]! * rough[piece.cells[best]!]!) best = c;
			const seed = piece.cells[best]!; own.push(seed); piece.cells.forEach((i, c) => { const d = apart(i, seed); if (d < nearest[c]!) nearest[c] = d; });
		}
		seeds.push(...own);
	});
	const claim = new Array<number>(n).fill(-1), reached = new Array<number>(n).fill(Infinity), heap: [number, number, number][] = [];
	const less = (a: [number, number, number], b: [number, number, number]) => a[0] < b[0] || a[0] === b[0] && a[1] < b[1];
	const push = (item: [number, number, number]) => { let i = heap.length; heap.push(item); while (i > 0) { const p = (i - 1) >> 1; if (!less(item, heap[p]!)) break; heap[i] = heap[p]!; i = p; } heap[i] = item; };
	const pop = () => { const first = heap[0]!, last = heap.pop()!; if (heap.length) { let i = 0; while (i * 2 + 1 < heap.length) { let j = i * 2 + 1; if (j + 1 < heap.length && less(heap[j + 1]!, heap[j]!)) j++; if (!less(heap[j]!, last)) break; heap[i] = heap[j]!; i = j; } heap[i] = last; } return first; };
	seeds.forEach((seed, k) => { reached[seed] = 0; push([0, seed, k]); });
	while (heap.length) {
		const [cost, i, k] = pop(); if (claim[i]! >= 0) continue; claim[i] = k;
		for (const j of g.touching[i]!) if (free[j] && claim[j]! < 0) { const next = cost + apart(i, j) * (1 + 9 * Math.max(0, g.heights[j]! - .4)) * rough[j]!; if (next < reached[j]!) { reached[j] = next; push([next, j, k]); } }
	}
	// Land no seed reached: islands, and great landmasses when there are fewer Continents than those. Each joins as a whole; an island only from nearby.
	const claimed = cells.filter(i => claim[i]! >= 0);
	for (const [k, piece] of pieces.entries()) {
		if (claim[piece.cells[0]!]! >= 0) continue;
		const step = Math.max(1, Math.floor(piece.cells.length / 8)), probes = piece.cells.filter((_, c) => c % step === 0); let owner = claim[claimed[0]!]!, value = Infinity;
		for (const p of probes) for (const i of claimed) { const d = apart(p, i); if (d < value) { value = d; owner = claim[i]!; } }
		if (great(k) || value <= ISLAND_REACH) for (const i of piece.cells) claim[i] = owner;
	}
	return seeds.map((_, k) => cells.filter(i => claim[i] === k));
}
