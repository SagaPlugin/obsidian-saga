import { random } from '../maps-primitives';
import { components, hops, smoothstep } from './maps-v2-fields';
import type { SimulationMesh } from './maps-v2-mesh';

/** Administrative borders that follow geography, for a map whose areas are political (a Continent's Countries and direct
 * Regions). The land that is free is divided by growth from seeds, as every V2 division is, but what it costs to cross from
 * one cell to the next is read from the accepted physical layers, so two areas meet where the land itself divides:
 * - **Rivers and lakes.** Stepping onto or off a drawn river from the side costs by the river's size, and moving along it
 *   costs nothing extra, so a border locks to the course of a large river and bends with it; a lake is wrapped the same way.
 * - **Watersheds and ranges.** Crossing the divide between two major drainage basins costs by how high the divide stands,
 *   and high ground costs to enter. A border follows the crest, jagged, and gives way where the divide is low: a pass.
 * - **Voids.** In desert and rainforest nothing is read and nothing is roughened, so a border there is the straight line
 *   between the two areas, a treaty line.
 * - **Plains.** Open country costs least, so the growth runs across it to the next natural barrier and a border lies in a
 *   plain only where it spans the gap between two barriers.
 * - **Coast.** Within a few cells of the sea each cell takes the area of the land behind it, so a border reaches the coast
 *   across the shore, not along it; a border on a river keeps to the river down to its mouth.
 * Seeds are spread by the same cost, farthest first, which puts them on opposite sides of the barriers.
 * Pure and deterministic: accepted simulation in, cell groups out. */
export interface BorderGround {
	mesh: SimulationMesh; /** Cells that share an edge inside the map. */ touching: readonly (readonly number[])[]; mask: readonly number[]; aspect: number;
	heights: readonly number[]; receiver: readonly number[]; lakes: readonly (readonly number[])[];
	rivers: { paths: readonly (readonly number[])[]; flow: readonly number[] }; climate: { temperature: readonly number[]; moisture: readonly number[] };
}
/** What a crossing between two neighbouring cells costs, as a multiple of its length, and which cells are voids. */
export function borderCosts(g: BorderGround): { step: (from: number, to: number) => number; line: number[]; basin: number[]; empty: boolean[] } {
	const n = g.mask.length, land = g.mask.map(v => v > 0), line = new Array<number>(n).fill(-1), weight = new Array<number>(n).fill(0);
	const top = g.rivers.flow.reduce((max, v) => v > max ? v : max, 0) || 1;
	// The greater river keeps a cell two rivers share.
	g.rivers.paths.forEach((path, p) => { const strength = .2 + .8 * Math.sqrt(g.rivers.flow[p]! / top); for (const i of path) if (land[i] && strength > weight[i]!) { line[i] = p; weight[i] = strength; } });
	g.lakes.forEach((lake, k) => { for (const i of lake) if (land[i] && weight[i]! < .8) { line[i] = g.rivers.paths.length + k; weight[i] = .8; } });
	// The basin of a cell is the last land cell its water passes: a river mouth, a lake that keeps its water, the map's edge.
	const basin = new Array<number>(n).fill(-1);
	for (let start = 0; start < n; start++) {
		if (!land[start] || basin[start]! >= 0) continue;
		const trail: number[] = []; let at = start;
		while (basin[at]! < 0) { trail.push(at); const next = g.receiver[at]!; if (next < 0 || !land[next]) { basin[at] = at; break; } at = next; }
		for (const i of trail) basin[i] = basin[at]!;
	}
	const size = new Map<number, number>(); let total = 0; for (let i = 0; i < n; i++) if (land[i]) { size.set(basin[i]!, (size.get(basin[i]!) ?? 0) + 1); total++; }
	const major = (id: number) => (size.get(id) ?? 0) >= Math.max(6, total * .012);
	const empty = land.map((v, i) => v && (g.climate.moisture[i]! < .2 || g.climate.moisture[i]! > .78 && g.climate.temperature[i]! > .62));
	const step = (from: number, to: number): number => {
		let cost = 1;
		if (line[from] !== line[to]) cost += 11 * Math.max(weight[from]!, weight[to]!);
		if (empty[to] && empty[from]) return cost;
		if (basin[from] !== basin[to] && major(basin[from]!) && major(basin[to]!)) cost += 3 + 22 * smoothstep(.18, .6, Math.max(g.heights[from]!, g.heights[to]!));
		return cost + 8 * Math.max(0, g.heights[to]! - .45);
	};
	return { step, line, basin, empty };
}
/** Fits a bounded territorial suggestion to the same physical barriers used for administrative division.
 * Only a broad border band competes: fixed interior and exterior prevent distant basins creating tendrils,
 * and frame cells always remain context. No random vertices or detail-dependent noise are added. */
export function naturalTerritory(g: BorderGround, suggested: readonly boolean[]): boolean[] {
	const n = g.mask.length, near = g.touching, land = g.mask.map(v => v > 0), spacing = Math.sqrt(g.aspect / n);
	const inward = hops(near as number[][], suggested.map(v => !v)), outward = hops(near as number[][], suggested);
	const band = Math.max(2, Math.round(.075 / spacing)), fixed = land.map((v, i) => !v || g.mesh.boundary[i] || Math.min(...g.mesh.cells[i]!.flatMap(([x, y]) => [x, 1 - x, y, 1 - y])) < .025
		? 0 : suggested[i] && inward[i]! > band ? 1 : !suggested[i] && outward[i]! > band ? 0 : -1);
	// Lakes already wholly in the territorial suggestion are wrapped on their outside shore.
	for (const lake of g.lakes) if (lake.every(i => suggested[i] && fixed[i] !== 0)) for (const i of lake) fixed[i] = 1;
	// Very small coastal pieces still need a core, otherwise the exterior would consume them all.
	if (!fixed.includes(1)) { const best = suggested.flatMap((v, i) => v && fixed[i] !== 0 ? [i] : []).sort((a, b) => inward[b]! - inward[a]! || a - b)[0]; if (best === undefined) return [...suggested]; fixed[best] = 1; }
	const { step, line, basin } = borderCosts(g), distance = new Array<number>(n).fill(Infinity), owner = new Array<number>(n).fill(-1);
	const heap: [number, number][] = [], less = (a: [number, number], b: [number, number]) => a[0] < b[0] || a[0] === b[0] && a[1] < b[1];
	const push = (item: [number, number]) => { let i = heap.length; heap.push(item); while (i > 0) { const p = (i - 1) >> 1; if (!less(item, heap[p]!)) break; heap[i] = heap[p]!; i = p; } heap[i] = item; };
	const pop = () => { const first = heap[0]!, last = heap.pop()!; if (heap.length) { let i = 0; while (i * 2 + 1 < heap.length) { let j = i * 2 + 1; if (j + 1 < heap.length && less(heap[j + 1]!, heap[j]!)) j++; if (!less(heap[j]!, last)) break; heap[i] = heap[j]!; i = j; } heap[i] = last; } return first; };
	for (let i = 0; i < n; i++) if (land[i] && fixed[i]! >= 0) { distance[i] = 0; owner[i] = fixed[i]!; push([0, i]); }
	while (heap.length) {
		const [cost, i] = pop(); if (cost !== distance[i]) continue;
		for (const j of near[i]!) {
			if (!land[j] || fixed[j]! >= 0) continue;
			const a = g.mesh.sites[i]!, b = g.mesh.sites[j]!, length = Math.hypot((b[0] - a[0]) * g.aspect, b[1] - a[1]);
			const next = cost + length * step(i, j); if (next < distance[j]!) { distance[j] = next; owner[j] = owner[i]!; push([next, j]); }
		}
	}
	let own = owner.map(v => v === 1);
	// A lake is wrapped, never split to achieve a procedural border. Fixed exterior/frame limits win.
	for (const lake of g.lakes) {
		const keep = lake.every(i => fixed[i] !== 0) && lake.filter(i => own[i]).length * 2 >= lake.length;
		for (const i of lake) if (fixed[i] === -1) own[i] = keep;
	}
	// Remove one-cell fingers and pinholes in low-information stretches, leaving barrier-following edges alone.
	for (let pass = 0; pass < 2; pass++) own = own.map((v, i) => {
		if (fixed[i] !== -1 || line[i]! >= 0 || near[i]!.some(j => line[j]! >= 0 || basin[j] !== basin[i])) return v;
		const adjacent = near[i]!.filter(j => own[j]).length; return adjacent >= near[i]!.length - 1 ? true : adjacent <= 1 ? false : v;
	});
	const pieces = components(near as number[][], own.map(v => v ? 'own' : '')), largest = pieces.reduce<number[]>((best, piece) => piece.length > best.length ? piece : best, []);
	// Separate physical islands retain their coast when the suggestion already included them.
	const islands = components(near as number[][], land.map(v => v ? 'land' : '')).filter(piece => piece.every(i => suggested[i]));
	const accepted = new Set([...largest, ...islands.flat()]);
	return own.map((_, i) => accepted.has(i) && fixed[i] !== 0);
}
/** Divides the `free` land into at most `count` groups of cells along natural borders. Land the growth cannot reach (an
 * island) joins the nearest group, which is how a group comes to have several parts. */
export function naturalDivisions(g: BorderGround, free: readonly boolean[], count: number, key: string): number[][] {
	const n = g.mask.length, sites = g.mesh.sites, cells = free.flatMap((v, i) => v ? [i] : []); if (!cells.length || count < 1) return [];
	const rng = random(key), { step, line, empty } = borderCosts(g), rough = sites.map((_, i) => empty[i] ? 1 : .85 + rng() * .3);
	const apart = (a: number, b: number) => Math.hypot((sites[a]![0] - sites[b]![0]) * g.aspect, sites[a]![1] - sites[b]![1]);
	const claim = new Array<number>(n).fill(-1), reached = new Array<number>(n).fill(Infinity), seeds: number[] = [];
	/** Growth from one more seed: every cell it reaches more cheaply than any earlier seed becomes its own. */
	const grow = (seed: number): void => {
		const k = seeds.push(seed) - 1, heap: [number, number][] = [[0, seed]], less = (a: [number, number], b: [number, number]) => a[0] < b[0] || a[0] === b[0] && a[1] < b[1];
		const push = (item: [number, number]) => { let i = heap.length; heap.push(item); while (i > 0) { const p = (i - 1) >> 1; if (!less(item, heap[p]!)) break; heap[i] = heap[p]!; i = p; } heap[i] = item; };
		const pop = () => { const first = heap[0]!, last = heap.pop()!; if (heap.length) { let i = 0; while (i * 2 + 1 < heap.length) { let j = i * 2 + 1; if (j + 1 < heap.length && less(heap[j + 1]!, heap[j]!)) j++; if (!less(heap[j]!, last)) break; heap[i] = heap[j]!; i = j; } heap[i] = last; } return first; };
		reached[seed] = 0; claim[seed] = k;
		while (heap.length) {
			const [cost, i] = pop(); if (cost > reached[i]! || claim[i] !== k) continue;
			for (const j of g.touching[i]!) { if (!free[j]) continue; const next = cost + apart(i, j) * step(i, j) * rough[j]!; if (next < reached[j]!) { reached[j] = next; claim[j] = k; push([next, j]); } }
		}
	};
	// Seeds stand on open ground, never on a river, a lake or a summit, each as far from the others as the land's own barriers put it.
	const open = cells.filter(i => line[i]! < 0 && g.heights[i]! < .45), pool = open.length >= count ? open : cells;
	grow(pool[Math.floor(rng() * pool.length)]!);
	while (seeds.length < Math.min(count, pool.length)) {
		let best = -1; for (const i of pool) if (reached[i]! < Infinity && !seeds.includes(i) && (best < 0 || reached[i]! > reached[best]!)) best = i;
		// Land no seed reaches yet (another landmass) takes the next seed before the reached land is divided further.
		const apartLand = pool.find(i => reached[i] === Infinity); if (apartLand !== undefined && (best < 0 || rng() < .5)) best = apartLand;
		if (best < 0) break; grow(best);
	}
	const claimed = cells.filter(i => claim[i]! >= 0);
	for (const start of cells) {
		if (claim[start]! >= 0) continue;
		const group = [start], seen = new Set(group); for (let k = 0; k < group.length; k++) for (const j of g.touching[group[k]!]!) if (free[j] && claim[j]! < 0 && !seen.has(j)) { seen.add(j); group.push(j); }
		const near = claimed.reduce((best, i) => apart(i, start) < apart(best, start) ? i : best, claimed[0]!);
		for (const i of group) claim[i] = claim[near]!;
	}
	// Coast: from the depth of a few cells outwards, each cell takes the area of the land behind it.
	const sea = g.mask.map(v => v <= 0), shore = hops(g.mesh.neighbours, sea), depth = Math.max(2, Math.min(4, Math.round(.035 / Math.sqrt(g.aspect / n))));
	const riverside = (i: number) => line[i]! >= 0 || g.touching[i]!.some(j => line[j]! >= 0);
	for (let d = depth - 1; d >= 1; d--) for (const i of cells) {
		if (shore[i] !== d || riverside(i)) continue;
		const inland = g.touching[i]!.filter(j => free[j] && shore[j] === d + 1).sort((a, b) => apart(i, a) - apart(i, b) || a - b)[0];
		if (inland !== undefined) claim[i] = claim[inland]!;
	}
	// A piece cut off from its own area by that, or by a neighbour's growth, joins the area it lies against.
	const labels = g.mask.map((_, i) => free[i] ? String(claim[i]) : ''), largest = new Map<string, number>(), pieces = components(g.touching as number[][], labels);
	for (const piece of pieces) { const label = labels[piece[0]!]!; if (piece.length > (largest.get(label) ?? 0)) largest.set(label, piece.length); }
	const kept = new Set<string>();
	for (const piece of pieces) {
		const label = labels[piece[0]!]!; if (piece.length === largest.get(label) && !kept.has(label)) { kept.add(label); continue; }
		const beside = new Map<number, number>(); for (const i of piece) for (const j of g.touching[i]!) if (free[j] && claim[j] !== claim[i]) beside.set(claim[j]!, (beside.get(claim[j]!) ?? 0) + 1);
		const heir = [...beside].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]; if (heir) for (const i of piece) claim[i] = heir[0];
	}
	return seeds.map((_, k) => cells.filter(i => claim[i] === k)).filter(group => group.length);
}
