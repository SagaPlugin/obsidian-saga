import type { MapDocument, MapPoint } from '../maps-model';
import type { InheritedGeography } from './maps-continuity';
import type { Domain } from './maps-region-v2';
import type { Kept } from './maps-country-v2';
import { ringIndex } from './maps-v2-rings';
import { components, fbm, hops } from './maps-v2-fields';
import type { SimulationMesh } from './maps-v2-mesh';

/** The sea of a child map that existed first, where the author makes it a large lake of the parent. It is closed as an inland sea is (`maps-v2-inland-sea.ts`), and everything that follows
 * from a shore is made as if it were one: relief falls to it, and the child's rivers end in it. Then it is land in `Domain.mask` and part of `Domain.lake`, as every large lake
 * is, and lies as high as the lowest of the child's shore, with one river that leaves it over ground no child holds. The child's area has its share of it (`lakeShare`). The child still shows a sea.
 * Made again beneath that parent it shows the lake, its share as its own and the rest beyond its border, and remembers all of it as `Domain.shore`. Pure: no Vault or UI access. */

/** The bodies some cells form. */
const bodiesOf = (mesh: SimulationMesh, cells: readonly number[] | undefined): number[][] => { if (!cells?.length) return []; const wet = new Set(cells); return components(mesh.neighbours, mesh.sites.map((_, i) => wet.has(i) ? 'lake' : '')).map(body => body.sort((a, b) => a - b)); };
/** The bodies of water a map's `lake` cells form. */
export const lakeBodies = (d: Pick<Domain, 'mesh' | 'lake'>): number[][] => bodiesOf(d.mesh, d.lake);
/** The lakes that are the sea of a child map: on the parent the ones its children's seas made, on a child that existed first the one it remembers, with what lies beyond its border. */
export function shoreLakes(d: Domain, kept: Kept | undefined, held?: InheritedGeography): number[][] {
	return [...(kept?.lake.size ? lakeBodies(d).filter(body => body.some(i => kept.lake.has(i))) : []), ...(held?.first ? bodiesOf(d.mesh, d.shore) : [])];
}
/** The domain with those bodies as sea, for the stages that make a shore. The same object where there are none. */
export function asSea(d: Domain, bodies: readonly (readonly number[])[]): Domain {
	if (!bodies.length) return d; const wet = new Set(bodies.flat()), left = (cells: readonly number[] | undefined) => (cells ?? []).filter(i => !wet.has(i)), lake = left(d.lake), outside = left(d.outside), { lake: _lake, outside: _outside, shore: _shore, ...rest } = d;
	return { ...rest, mask: d.mask.map((v, i) => wet.has(i) ? -.3 : v), ...(outside.length ? { outside } : {}), ...(lake.length ? { lake } : {}) };
}
/** The enclosed seas that are to be large lakes, as land and lake. Their cells inside a child's own map are noted in `kept.lake`. Water that is enclosed on the child's own map already stays the inland sea it is there, unless this map's cells are too coarse to show land between the two. */
export function lakesFromSeas(d: Domain, kept: Kept | undefined): Domain {
	const seeds = lakeSeeds(kept); if (!seeds.size) return d;
	const outside = new Set(d.outside ?? []), wet = components(d.mesh.neighbours, d.mask.map((v, i) => v <= 0 && !outside.has(i) ? 'sea' : '')).filter(body => body.some(i => seeds.has(i)) && !body.some(i => d.mesh.boundary[i])).flat(); if (!wet.length) return d;
	const lake = new Set(wet); for (const { cells, layout, closes } of kept!.patches) if (closes === 'lake') for (const i of [...cells, ...layout.ring.map(({ cell }) => cell)]) if (lake.has(i) && kept!.state.get(i) === 0) kept!.lake.add(i);
	return { ...d, mask: d.mask.map((v, i) => lake.has(i) ? .05 : v), lake: [...new Set([...(d.lake ?? []), ...wet])].sort((a, b) => a - b) };
}
const lakeSeeds = (kept: Kept | undefined): Set<number> => new Set((kept?.patches ?? []).flatMap(({ cells, layout, closes, shut }) => closes === 'lake' ? [...cells, ...layout.ring.map(({ cell }) => cell)].filter(i => kept!.inland.has(i) && !shut?.has(i)) : []));
/** Whether a child's sea that was to be a large lake is still open water here: it ran into other sea and could not be closed. */
export const lakeLost = (d: Domain, kept: Kept | undefined): boolean => { const outside = new Set(d.outside ?? []); return [...lakeSeeds(kept)].some(i => d.mask[i]! <= 0 && !outside.has(i)); };
/** On a child that existed first, made again beneath such a parent: the lake the parent hands down, its own share and what lies beyond its border. */
export function withHandedShore(d: Domain, held: InheritedGeography | null | undefined): Domain {
	const bodies = held?.first ? shoreAnchors(held) : []; if (!bodies.length) return d;
	const foreign = new Set(d.outside ?? []), shore = d.mesh.sites.flatMap((p, i) => (d.mask[i]! > 0 || foreign.has(i)) && bodies.some(({ holds }) => holds(p)) ? [i] : []), whole = bodiesOf(d.mesh, shore).filter(body => body.some(i => d.mesh.boundary[i])).flat().sort((a, b) => a - b), own = whole.filter(i => !foreign.has(i)); if (!whole.length) return d;
	// A sea runs to the edge of the map that has it, and so does this lake. A scrap that doesn't is ground between the child's own shore and its parent's coarser one.
	return { ...d, ...(own.length ? { lake: [...new Set([...(d.lake ?? []), ...own])].sort((a, b) => a - b) } : {}), shore: whole };
}
const shoreAnchors = (held: InheritedGeography): { level: number; holds: (p: Readonly<MapPoint>) => boolean }[] => held.anchors.flatMap(({ ref, geometry, attributes }) => { if (ref.type !== 'lake' || geometry.shape !== 'area' || typeof attributes?.level !== 'number') return []; const rings = ringIndex(geometry.polygons); return [{ level: attributes.level, holds: p => rings.holds(p) }]; });
/** A child's share of the lake that is its sea, for its area on the parent: the cells inside its own map that lie nearer its shore than any other, as far as they hang together with its land. Where the edge of its map cuts that
 * short, the share ends a little before it, and doesn't follow the straight edge. Water that touches its own shore is always its own. */
export function lakeShare(d: Domain, kept: Kept, patch: Kept['patches'][number], land: readonly number[], touching: readonly (readonly number[])[]): number[] {
	const frame = new Set(patch.cells.filter(i => kept.lake.has(i))), lake = new Set(d.lake), mine = new Set(land); if (!frame.size) return [];
	const nearest = new Map<number, boolean>(), queue = d.mask.flatMap((v, i) => v > 0 && !lake.has(i) && touching[i]!.some(j => lake.has(j)) ? [i] : []).sort((a, b) => Number(mine.has(b)) - Number(mine.has(a)) || a - b); for (const i of queue) nearest.set(i, mine.has(i));
	for (let k = 0; k < queue.length; k++) for (const j of touching[queue[k]!]!) if (lake.has(j) && !nearest.has(j)) { nearest.set(j, nearest.get(queue[k]!)!); queue.push(j); }
	const uneven = fbm(`${patch.layout.patch.childMapId}:lake-share`, 2, 7), cut = hops(d.mesh.neighbours, d.mask.map((_, i) => lake.has(i) && !!nearest.get(i) && !frame.has(i))), taken = new Set<number>(), edge = [...land];
	const open = (i: number) => frame.has(i) && !!nearest.get(i) && (cut[i]! > 1 + Math.max(0, uneven(...d.mesh.sites[i]!) * 3) || touching[i]!.some(j => mine.has(j)));
	for (let k = 0; k < edge.length; k++) for (const j of touching[edge[k]!]!) if (!taken.has(j) && !mine.has(j) && open(j)) { taken.add(j); edge.push(j); }
	return [...taken].sort((a, b) => a - b);
}
/** The level a parent gives the water at a cell of a child, or null where it hands down no large lake there. */
export function handedLevel(held: InheritedGeography, mesh: SimulationMesh, body: readonly number[]): number | null { return shoreAnchors(held).find(({ holds }) => body.some(i => holds(mesh.sites[i]!)))?.level ?? null; }

/** The bed of any such lake, the least it lies above that, and the highest it lies: the child's coast is made for a sea, and its shore cells here can be read far inland. */
const BED = .012, ABOVE = .0015, MOST = .02;
/** How high the ground may stand at most beside the river that leaves it, by cells from it: a valley and no cut. */
const VALLEY = [.02, .05, .1, .18] as const;
/** Holds the lakes that are seas of child maps in finished relief: a level just below the lowest of the children's shores, whose ground stays as it is, other shores above it, and one way out over the
 * lowest ground that is no child's. False where there is no such way. */
export function holdShoreLakes(d: Domain, ground: readonly boolean[], heights: number[], bodies: readonly (readonly number[])[], kept: Kept, aspect: number, key: string, /** Cells the children's own rivers take beyond their maps. */ courses: ReadonlySet<number>): boolean {
	const { mesh } = d, near = mesh.neighbours, spacing = Math.sqrt(aspect / heights.length), whose = new Map(bodies.flatMap((body, k) => body.map(i => [i, k] as const))), roam = fbm(`${key}:lake-outlet`, 2, 1 / (spacing * 5)), far = (a: number, b: number) => Math.hypot((mesh.sites[a]![0] - mesh.sites[b]![0]) * aspect, mesh.sites[a]![1] - mesh.sites[b]![1]), used = new Set<number>(), water = new Set(bodies.flat());
	for (const [index, body] of bodies.entries()) {
		const member = new Set(body), rim = [...new Set(body.flatMap(i => near[i]!))].filter(i => !member.has(i) && ground[i]), own = rim.filter(i => kept.state.get(i) === 1);
		const level = Math.max(BED + ABOVE, Math.min(MOST, ...(own.length ? own : rim).map(i => heights[i]! - .001))), open = (i: number) => ground[i]! && !water.has(i) && !kept.shown.has(i) && !courses.has(i) && !used.has(i) && /* The shore of another such lake is held by that lake: a river along it would drain it or be dammed by it. */ !near[i]!.some(j => (whose.get(j) ?? index) !== index);
		// The way of least climb from its shore to the sea or the edge of the map.
		const cost = new Map<number, number>(), back = new Map<number, number>(), done = new Set<number>(); for (const i of rim) if (open(i)) cost.set(i, 8 * Math.max(0, heights[i]! - level) * spacing);
		let end = -1; for (;;) {
			let at = -1, least = Infinity; for (const [i, v] of cost) if (v < least || v === least && i < at) { at = i; least = v; } if (at < 0) break; cost.delete(at); done.add(at);
			if (mesh.boundary[at] || near[at]!.some(j => !ground[j] && !water.has(j))) { end = at; break; }
			for (const j of near[at]!) if (open(j) && !done.has(j)) { const [x, y] = mesh.sites[j]!, next = least + far(at, j) * (1 + 24 * Math.max(0, heights[j]! - level)) * (1 + Math.max(0, roam(x * aspect, y) + .5) * 1.4); if (next < (cost.get(j) ?? Infinity)) { cost.set(j, next); back.set(j, at); } }
		}
		if (end < 0) return false;
		const whole = [end]; while (back.has(whole[0]!)) whole.unshift(back.get(whole[0]!)!); const beside = new Set(rim), way = whole.slice(whole.reduce((last, i, k) => beside.has(i) ? k : last, 0)), run = new Set(way), away = hops(near, heights.map((_, i) => run.has(i))), fall = Math.min(1e-3, (level - BED) / (way.length + 1));
		heights.forEach((h, i) => { const most = VALLEY[away[i]! - 1]; if (most !== undefined && open(i)) heights[i] = Math.min(h, level + most); });
		for (const i of rim) if (!run.has(i) && kept.state.get(i) !== 1) heights[i] = Math.max(heights[i]!, level + .004);
		way.forEach((i, k) => { heights[i] = level - k * fall; used.add(i); });
		for (const i of body) heights[i] = BED;
	}
	return true;
}
/** The same lakes on a child that existed first and was made again: on the parent's level, where they run on beyond its map. */
export function holdHandedShore(d: Domain, heights: number[], bodies: readonly (readonly number[])[], held: InheritedGeography): void {
	const beyond = new Set(d.outside ?? []);
	for (const body of bodies) {
		const member = new Set(body), rim = [...new Set(body.flatMap(i => d.mesh.neighbours[i]!))].filter(i => !member.has(i) && (d.mask[i]! > 0 || beyond.has(i))), level = handedLevel(held, d.mesh, body) ?? Math.max(BED + ABOVE, Math.min(...rim.map(i => heights[i]!)) - .001);
		for (const i of rim) heights[i] = Math.max(heights[i]!, level + .001); /* Beyond the border, and at the edge of the map, is where its water ends for this map. */ for (const i of body) heights[i] = d.mesh.boundary[i] || beyond.has(i) ? level : BED;
	}
}
/** The cells of a map that are its sea to a parent made around it: the lake its own sea became. */
export function shoreCells(doc: MapDocument): Set<number> { const d = doc.layers.find(layer => layer.kind === 'boundary')?.simulation; return new Set(d?.kind === 'domain' ? d.shore : []); }
