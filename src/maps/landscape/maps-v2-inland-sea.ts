import { components, fbm, hops } from './maps-v2-fields';
import { contractOf } from './maps-continuity';
import type { Domain } from './maps-region-v2';
import type { Kept } from './maps-country-v2';

/** The sea of a child map that existed first, where the parent holds it as an inland sea (`seaCloses` in `maps-v2-patches.ts`). The child's own sea stays as its
 * map shows it; where it runs to the edge of that map it goes on in the parent and closes there with an uneven shore. Pure: no Vault or UI access. */

/** How far an inland sea goes on beyond a long open side, in map heights and at most, and as a share of the child's own map. Beyond a short side it is about half as deep as that side is long. */
const REACH = .11, REACH_OF_CHILD = .5;
/** Cells of land there are at least between an inland sea and any other sea, or the edge of the map. */
export const SHORE_CELLS = 3;
/** The cells that lie in sea with a way to the edge of the map. A map without an inland sea has no other. */
export function openSea(d: Domain): boolean[] {
	const outside = new Set(d.outside ?? []), open = new Array<boolean>(d.mask.length).fill(false);
	for (const group of components(d.mesh.neighbours, d.mask.map((v, i) => v <= 0 && !outside.has(i) ? 'sea' : ''))) if (group.some(i => d.mesh.boundary[i])) for (const i of group) open[i] = true;
	return open;
}
/** Closes every inland sea of `kept`, adding to `kept.inland` the cells it takes beyond the child's map. The water spreads from the child's open sides as warmth would, held
 * back by the land the child shows, so its shore meets the child's own coast and is round rather than square. False when another child's sea lies too near for land between. */
export function closeSeas(d: Domain, kept: Kept, aspect: number, key: string): boolean {
	if (!kept.inland.size) return true;
	const { mesh, mask } = d, near = mesh.neighbours, spacing = Math.sqrt(aspect / mask.length), others = new Set(kept.other), beyond = new Set(d.outside ?? []), held = (i: number) => kept.state.has(i) || others.has(i);
	// A stretch of open sea the child shows with a cell or two is too small to close here: it is the child's ground, as a narrow inlet is (`fillInlets`). A sea that is enclosed on the child's own map stays, however small.
	const fresh = new Set(kept.patches.filter(patch => patch.closes && contractOf(patch.layout.patch) >= 2).flatMap(patch => [...patch.cells, ...patch.layout.ring.map(({ cell }) => cell)]));
	const pools = components(near, mask.map((_, i) => kept.inland.has(i) ? 'sea' : '')), small = pools.filter(pool => pool.length < SHORE_CELLS && pool.every(i => fresh.has(i))); if (small.length < pools.length) for (const pool of small) for (const i of pool) { mask[i] = .02; kept.inland.delete(i); }
	const away = hops(near, mask.map((_, i) => kept.inland.has(i))), foreign = hops(near, mask.map((_, i) => mesh.boundary[i]! || beyond.has(i) || kept.state.get(i) === 0 && !kept.inland.has(i) && mask[i]! <= 0));
	// A small child in a large parent has a small sea: each cell follows the child whose sea is nearest.
	const reaches = kept.patches.map(({ layout }) => Math.min(REACH, Math.max(spacing, REACH_OF_CHILD * Math.sqrt(layout.columns * layout.rows) * spacing))), reach = new Array<number>(mask.length).fill(0), order: number[] = [];
	kept.patches.forEach(({ cells, layout }, k) => { for (const i of [...cells, ...layout.ring.map(({ cell }) => cell)]) if (kept.inland.has(i)) { reach[i] = reaches[k]!; order.push(i); } });
	for (let k = 0; k < order.length; k++) for (const j of near[order[k]!]!) if (!reach[j]) { reach[j] = reach[order[k]!]!; order.push(j); }
	const free = mask.flatMap((_, i) => !held(i) && foreign[i]! > SHORE_CELLS && away[i]! * spacing < reach[i]! * 2.5 ? [i] : []).sort((a, b) => away[a]! - away[b]! || a - b);
	const warm: number[] = mask.map((_, i) => kept.inland.has(i) ? 1 : 0), fade = reach.map(v => 1 + spacing * spacing / (4 * v * v));
	for (let pass = 0; pass < 120; pass++) { let moved = 0; for (const i of free) { let sum = 0; for (const j of near[i]!) sum += warm[j]!; const next = sum / near[i]!.length / fade[i]!; moved = Math.max(moved, Math.abs(next - warm[i]!)); warm[i] = next; } if (moved < .002) break; }
	const broad = fbm(key + ':inland-shape', 2, 2.4), uneven = fbm(key + ':inland-shore', 3, 5), wide = fbm(key + ':inland-bank', 2, 6), wet = new Set(free.filter(i => { const [x, y] = mesh.sites[i]!; return warm[i]! > Math.max(.18, .46 + broad(x * aspect, y) * .75 + uneven(x * aspect, y) * .3); }));
	// Only what hangs together with the child's own sea, and without specks of land in it.
	for (const pool of components(near, mask.map((_, i) => wet.has(i) || kept.inland.has(i) ? 'sea' : ''))) if (pool.some(i => kept.inland.has(i))) for (const i of pool) kept.inland.add(i);
	const least = Math.max(3, Math.round(mask.length * .003));
	for (const speck of components(near, mask.map((_, i) => kept.inland.has(i) ? '' : 'dry'))) if (speck.length < least && !speck.some(held)) for (const i of speck) kept.inland.add(i);
	const parted = partKinds(d, kept, others);
	for (const i of kept.inland) if (mask[i]! > -.1) mask[i] = -.3;
	// Its banks: land between it and any sea the parent made there itself, wider and narrower along the way.
	const bank = hops(near, mask.map((_, i) => kept.inland.has(i)));
	mesh.sites.forEach(([x, y], i) => { if (mask[i]! <= 0 && !held(i) && !beyond.has(i) && !kept.inland.has(i) && !mesh.boundary[i] && bank[i]! <= SHORE_CELLS + Math.max(0, wide(x * aspect, y) * 4)) mask[i] = .05; });
	for (const group of components(near, mask.map((v, i) => v <= 0 && !beyond.has(i) ? 'water' : ''))) if (!group.some(i => mesh.boundary[i] || held(i) || kept.inland.has(i))) for (const i of group) mask[i] = .02;
	const open = openSea(d); return parted && ![...kept.inland].some(i => open[i]);
}
/** Land between an inland sea and a large lake that have grown towards each other: each cell belongs to the child whose water is nearest, and where the two kinds meet the cells beyond both maps stay dry. False when two children's own water of different kinds touches. */
function partKinds(d: Domain, kept: Kept, others: ReadonlySet<number>): boolean {
	if (new Set(kept.patches.flatMap(({ closes }) => closes ? [closes] : [])).size < 2) return true;
	const near = d.mesh.neighbours, kind = new Map<number, string>(), queue: number[] = [], held = (i: number) => kept.state.has(i) || others.has(i);
	for (const { cells, layout, closes } of kept.patches) for (const i of [...cells, ...layout.ring.map(({ cell }) => cell)]) if (kept.inland.has(i) && !kind.has(i)) { kind.set(i, closes ?? 'inland'); queue.push(i); }
	for (let k = 0; k < queue.length; k++) for (const j of near[queue[k]!]!) if (kept.inland.has(j) && !kind.has(j)) { kind.set(j, kind.get(queue[k]!)!); queue.push(j); }
	const meet = (i: number) => near[i]!.some(j => kept.inland.has(j) && kind.get(j) !== kind.get(i)), bank = [...kept.inland].filter(i => meet(i)), wide = new Set([...bank, ...bank.flatMap(i => near[i]!.filter(j => kept.inland.has(j)))].filter(i => !held(i)));
	for (const i of wide) { kept.inland.delete(i); d.mask[i] = .05; }
	// What the bank cut off from its child's water is no sea of its own.
	for (const pool of components(near, d.mask.map((_, i) => kept.inland.has(i) ? 'sea' : ''))) if (!pool.some(held)) for (const i of pool) { kept.inland.delete(i); d.mask[i] = .05; }
	return ![...kept.inland].some(meet);
}
