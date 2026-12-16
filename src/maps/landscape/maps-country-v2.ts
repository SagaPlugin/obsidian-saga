import { frameShare, territorialFootprint, physicalGround, ownLakes } from './maps-v2-domain';
import { influenceCover, influenceGuide, INFLUENCE_COAST, INFLUENCE_TERRITORY, type InfluenceGuide } from '../influence/maps-influence-field';
export { frameShare, physicalGround } from './maps-v2-domain';
import { validateMap, type MapAreas, type MapDocument, type MapFeature, type MapLayer, type MapObject, type MapPoint } from '../maps-model';
import type { GenerationOptions } from './maps-generator';
import type { RegenerationPlan } from '../generation/maps-regeneration';
import { hash } from '../maps-primitives';
import { COUNTRY_V2_LAYERS, PROTECTED_SHARE, COUNTRY_V2_DEPENDENCIES, frameExtent, semanticResolution, v2LayerKey, v2LocationPlacementKey, v2SeedKey, type V2Recipe } from './maps-v2-recipe';
import { forestFeatures } from './maps-forest';
import { MOUNTAIN_HEIGHT } from './maps-mountain';
import { areaCells, areasCurrent, areasLayer, dropGeneratedFeatures, regenerateAreas, setAreaCells, type GivenArea } from './maps-v2-areas';
import { inside, signedArea, type Checkpoint, type FixedSites } from './maps-v2-mesh';
import { clamp, components, hops } from './maps-v2-fields';
import { climateBand, elevationBand, riverClass, REGION_V2_TERRAIN } from './maps-v2-taxonomy';
import { toChild, type ProtectedGeography } from './maps-continuity';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { meshHolds, patchAnchors, patchCells, patchHasForeign, patchHasSea, patchLayouts, patchReader, placementIssues, type PatchLayout } from './maps-v2-patches';
import { claimDrawn, drawnRelief, drawnWater, polygonDomain, areas, aspectOf, bands, climate, courseBuilder, courseCells, cooperative, domain, drainage, elevation, generatedLocations, inheritedDomain, lineDistance, locationGround, locationTargets, nearestCell, resetPlacements, reviewWater, riverNetwork, riverPoints, runoff, seaOf, simulation, spacingOf, terrainFields, waterLabels,
	paintOutweighs, type Domain, type Elevation, type FixedRelief, type KeptWater, type Rivers, type V2Simulation } from './maps-region-v2';

/** `country-v2`: a bounded political area holding physical geography and its Regions. It runs the physical pipeline a
 * Region runs (`maps-region-v2.ts`: irregular mesh, continuous fields, classification, authoritative geometry) under its
 * own orchestration, and differs in what it is, not in how ground is made:
 * - the map frame is not the Country. An irregular footprint inside the frame is the Country's land; the ground beyond
 *   it is foreign (`outside`), as a linked child's surroundings are, and the sea stays the sea;
 * - relief and drainage are made for the whole frame, so a border cuts continuous terrain and a river crosses it with
 *   the water it gathered abroad; rivers, climate bands, terrain, areas and locations are the Country's own;
 * - its land is divided completely into Regions on the V2C area topology;
 * - it places only what matters at national scale, with an importance, and names large terrain masses as semantic areas;
 * - how much ground it covers (`semanticResolution`) decides what is significant enough to persist.
 * Pure: no Vault or UI access. */

/** Share of the mesh a Country's land must at least reach; a smaller footprint is another candidate's failure. */
const MINIMUM_FOOTPRINT = .06;
/** One Region map that existed before its Country, as generation reads it: the cells of the Country's mesh that tile its
 * frame, and per cell what the Region shows there: its own land (1), its sea (0) or ground it does not own (-1), and how
 * high its land stands. Everything here follows from the recipe and the protected block alone, never from a seed. */
interface Patch { layout: PatchLayout; cells: number[]; ground: (1 | 0 | -1)[]; heights: number[]; }
/** Every such Region of one Country. `state` says for each cell that is given, and for the cell just beyond the frame beside
 * it, whether it is land or sea; `land` lists the Regions' own land; `rects` are their frames in physical-aspect space,
 * with one cell of room, which the Country's own ranges keep out of; `shown` are the cells the Regions show as their land or
 * sea and the cells just beyond their frames, which nothing of the Country's own is led across; `other` are cells inside a
 * frame that are not the Region's (ground beyond a border cut inside the frame), which are the Country's land. */
export interface Kept { patches: Patch[]; fixed: FixedSites; state: Map<number, 0 | 1>; land: number[]; shown: Set<number>; other: number[]; rects: [number, number, number, number][]; }
/** What a Country or a Continent of this recipe is generated around. Its frame is `protectedFrame(recipe)`, which the boundary
 * stage sets. Everything from here to `keptAreas` knows no scale: a Continent's orchestration runs it around Country and
 * Region maps exactly as a Country's runs it around Region maps. */
export function keptGround(recipe: V2Recipe, list: readonly ProtectedGeography[]): Kept {
	const aspect = aspectOf(recipe), { layouts, fixed } = patchLayouts(recipe, list), state = new Map<number, 0 | 1>(), land: number[] = [], shown = new Set<number>(), other: number[] = [];
	const site = (i: number): MapPoint => [fixed.sites[i]![0] / aspect, fixed.sites[i]![1]];
	const patches = layouts.map((layout): Patch => {
		// A Continent on a World is bounded by its coast: unless it shows foreign ground of its own (a border cut on it), what lies beside its land in its frame is its ocean, not land of the World's.
		const read = patchReader(layout), cells = patchCells(layout), coastal = recipe.scale === 'world' && !patchHasForeign(layout.patch), context = layout.patch.anchors.some(a => a.ref.type === 'elevation' && a.attributes?.context === 'foreign-relief-1'), ground = cells.map(i => { const value = read.ground(site(i)); return value === -1 && coastal ? 0 : value; }), heights = cells.map((i, k) => ground[k] === 1 || context && ground[k] === -1 ? clamp(read.height(site(i)), .015, 1) : 0);
		if (!ground.includes(1)) throw new Error(recipe.scale === 'world' ? 'The land of an existing Continent map is smaller than one cell of this World at this detail. Choose a finer detail preset. No output was committed.'
			: recipe.scale === 'continent' ? 'The land of an existing child map is smaller than one cell of this Continent at this detail. Choose a finer detail preset. No output was committed.'
			: 'The land of an existing Region is smaller than one cell of this Country at this detail. Choose a finer detail preset. No output was committed.');
		cells.forEach((i, k) => { const value = ground[k]!; if (value !== -1) { state.set(i, value); shown.add(i); } else other.push(i); if (value === 1) land.push(i); });
		// The cell beyond the frame is what the Region's edge is: land runs on as land and sea as sea, so no coast is invented along the frame.
		for (const { cell, partner } of layout.ring) { const value = state.get(partner); if (value !== undefined) state.set(cell, value); shown.add(cell); }
		return { layout, cells, ground, heights };
	});
	return { patches, fixed, state, land, shown, other, rects: fixed.keepOut.map(([x0, y0, x1, y1]) => [x0, y0, x1, y1]) };
}
/** The coast a frame is given when a Region it holds has a sea: through the middle of that Region's coast, with the land
 * on the Region's land side, so the Country's sea is the Region's sea and its coast runs on from the Region's. */
function keptShore(kept: Kept, aspect: number): { angle: number; through: MapPoint } | undefined {
	const patch = [...kept.patches].sort((a, b) => b.ground.filter(v => v === 0).length - a.ground.filter(v => v === 0).length)[0]; if (!patch?.ground.includes(0)) return undefined;
	const centre = (value: number): MapPoint => { const cells = patch.cells.filter((_, k) => patch.ground[k] === value);
		return [cells.reduce((sum, i) => sum + kept.fixed.sites[i]![0] / aspect, 0) / cells.length, cells.reduce((sum, i) => sum + kept.fixed.sites[i]![1], 0) / cells.length]; };
	const sea = centre(0), ground = centre(1);
	return { angle: Math.atan2(ground[1] - sea[1], (ground[0] - sea[0]) * aspect), through: [(sea[0] + ground[0]) / 2, (sea[1] + ground[1]) / 2] };
}
/** Makes every kept Region's sea open sea. The frame's coast was already turned towards one Region; a sea that still lies
 * enclosed in land (a Region placed inland, or a second Region whose sea faces another way) is given an arm of the sea: the
 * way of least land from it to the frame's sea or the frame's edge, a few cells wide, which never crosses a kept Region's
 * land. The Country is built around the Regions, so this is its geography to give. False only when a sea has no way out. */
export function openSeas(d: Domain, kept: Kept, aspect: number): boolean {
	const { mesh, mask } = d, near = mesh.neighbours, n = mask.length, own = (i: number) => kept.state.get(i) === 1;
	const far = (a: number, b: number) => Math.hypot((mesh.sites[a]![0] - mesh.sites[b]![0]) * aspect, mesh.sites[a]![1] - mesh.sites[b]![1]);
	for (let round = 0; round <= kept.patches.length * 4; round++) {
		const open = new Set(components(near, mask.map(v => v <= 0 ? 'water' : '')).filter(group => group.some(i => mesh.boundary[i])).flat());
		const shut = [...kept.state].flatMap(([i, value]) => !value && !open.has(i) ? [i] : []); if (!shut.length) return true;
		// Least land first: every sea cell enclosed with the first one is a start, land costs by how far inland the frame's field puts it.
		const pool = new Set(components(near, mask.map(v => v <= 0 ? 'water' : '')).find(group => group.includes(shut[0]!)) ?? shut), cost = new Array<number>(n).fill(Infinity), from = new Array<number>(n).fill(-1), done = new Array<boolean>(n).fill(false);
		const heap: number[] = [], less = (a: number, b: number) => cost[a]! < cost[b]! || cost[a] === cost[b] && a < b;
		const push = (v: number) => { let i = heap.length; heap.push(v); while (i > 0) { const p = (i - 1) >> 1; if (!less(v, heap[p]!)) break; heap[i] = heap[p]!; i = p; } heap[i] = v; };
		const pop = () => { const first = heap[0]!, last = heap.pop()!; if (heap.length) { let i = 0; while (i * 2 + 1 < heap.length) { let j = i * 2 + 1; if (j + 1 < heap.length && less(heap[j + 1]!, heap[j]!)) j++; if (!less(heap[j]!, last)) break; heap[i] = heap[j]!; i = j; } heap[i] = last; } return first; };
		for (const i of pool) { cost[i] = 0; push(i); }
		let reached = -1;
		while (heap.length) {
			const i = pop(); if (done[i]) continue; done[i] = true;
			if (open.has(i) || mesh.boundary[i]) { reached = i; break; }
			for (const j of near[i]!) { if (done[j] || own(j)) continue; const next = cost[i]! + far(i, j) * (1 + 8 * Math.max(0, mask[j]!)); if (next < cost[j]!) { cost[j] = next; from[j] = i; push(j); } }
		}
		if (reached < 0) return false;
		const arm: number[] = []; for (let i = reached; i >= 0 && !pool.has(i); i = from[i]!) arm.push(i);
		for (const i of new Set(arm.flatMap(cell => [cell, ...near[cell]!]))) if (!own(i) && mask[i]! > 0) mask[i] = -.3;
	}
	return false;
}
/** The Country's domain: the physical land and sea of the frame, with the Country's footprint as its land. A landlocked or
 * coastal Country is an irregular area that never touches the frame, so it can later be placed whole into a Continent;
 * where it meets the sea its border is the coast. An island Country is its islands: the coast is the border.
 * Around `kept` Regions the frame is made first and they are laid into it as they are: their land is the Country's land,
 * their sea is sea and is joined to the frame's sea, and the footprint is shaped to hold them. `enclosed` says that a
 * Region's sea has no way to the frame's sea that does not cross another Region's land. */
export async function countryDomain(recipe: V2Recipe, key: string, checkpoint: Checkpoint, kept?: Kept, drawn?: { guide: InfluenceGuide; seed: string }): Promise<{ domain: Domain; share: [number, number]; enclosed?: boolean }> {
	const shore = kept ? keptShore(kept, aspectOf(recipe)) : undefined;
	// A Region with a coast needs a Country with a sea; left to the seed, the frame is coastal.
	const frame = shore && recipe.constraints.landform === 'unconstrained' ? { ...recipe, constraints: { ...recipe.constraints, landform: 'coastal' as const } } : recipe;
	const inland = kept && !kept.patches.some(patch => patchHasSea(patch.layout.patch)) ? [...kept.land, ...kept.other] : undefined;
	const physical = await domain(frame, key, checkpoint, kept ? { fixed: kept.fixed, ...(shore ? { shore } : {}), ...(inland ? { inland } : {}) } : drawn ? { bias: p => drawn.guide.land(p) * INFLUENCE_COAST } : undefined);
	let enclosed = false;
	if (kept) {
		for (const [i, value] of kept.state) physical.mask[i] = value ? physical.mask[i]! > 0 ? physical.mask[i]! : 1 : physical.mask[i]! <= 0 ? physical.mask[i]! : -.3;
		// Ground inside a frame that the Region does not show as its own lay beyond a border cut there: it is the Country's land.
		for (const i of kept.other) if (physical.mask[i]! <= 0) physical.mask[i] = 1;
		enclosed = !openSeas(physical, kept, aspectOf(recipe));
	}
	const selected = await territorialFootprint(physical, recipe, key, checkpoint, kept ? new Set([...kept.land, ...kept.other]) : undefined, drawn ? physical.mesh.sites.map(p => drawn.guide.pull(p) * INFLUENCE_TERRITORY) : undefined);
	// An island Country is its coast, so the drawing has already said all it can there.
	if (drawn && physical.landform !== 'island') {
		const own = selected.domain.mask.map(v => v > 0); claimDrawn(own, drawn.guide, physical, drawnWater(drawn.guide, physical, recipe, drawn.seed), aspectOf(recipe));
		const outside = physical.mask.flatMap((v, i) => v > 0 && !own[i] ? [i] : []), d: Domain = { kind: 'domain', mesh: physical.mesh, mask: physical.mask.map((v, i) => v > 0 && !own[i] ? -1 : v), landform: physical.landform, ...(outside.length ? { outside } : {}) };
		return { domain: d, share: frameShare(d) };
	}
	return { ...selected, ...(kept ? { enclosed } : {}) };
}

/** The domain of a Country that is a linked child: its land is exactly the cells inside the inherited footprint, the
 * Continent's sea is its sea and the Continent's other land is foreign ground, as beyond any Country's border. Regions that
 * existed first are laid into it as they are: the footprint the Continent holds was read from this Country at the
 * Continent's coarser cells, so a Region's own land and sea decide at its own cells. A Continent inside a World is made the same way. */
export async function linkedDomain(recipe: V2Recipe, held: NonNullable<RegenerationPlan['v2']>['inherited'] & object, key: string, checkpoint: Checkpoint, kept?: Kept): Promise<Domain> {
	const d = await inheritedDomain(recipe, held, key, checkpoint, kept?.fixed); if (!kept) return d;
	const beyond = new Set(d.outside ?? []);
	for (const [i, value] of kept.state) { d.mask[i] = value ? 1 : -.3; beyond.delete(i); }
	const outside = [...beyond].sort((a, b) => a - b); if (outside.length) d.outside = outside; else delete d.outside;
	return d;
}
/** The crest lines of the kept Regions, which the Country's relief is built around, and the ground its own ranges keep out of.
 * A spine that ends near the edge of its Region's map runs on into the Country. */
export function keptRelief(kept: Kept): { relief: FixedRelief; ids: string[] } {
	const ids: string[] = [], spines: FixedRelief['spines'] = [];
	for (const patch of kept.patches) for (const { id, anchor, points } of patchAnchors(patch.layout, 'ridge')) {
		if (anchor.geometry.shape !== 'line' || points.length < 2) continue;
		const ends = [anchor.geometry.points[0]!, anchor.geometry.points[anchor.geometry.points.length - 1]!].map(p => Math.min(p[0], 1 - p[0], p[1], 1 - p[1]) < .12) as [boolean, boolean];
		ids.push(id); spines.push({ points, extend: ends });
	}
	return { ids, relief: { spines, avoid: p => kept.rects.some(([x0, y0, x1, y1]) => p[0] > x0 && p[0] < x1 && p[1] > y0 && p[1] < y1) } };
}
/** Where a kept river leaves its Region: `partner` is the Region's cell at the crossing, the last on the course, and `cell`
 * the cell beside it that is not the Region's and lies most nearly in the direction the river leaves in. On the frame that
 * is the cell just beyond it; where the Region's border was cut inside its frame it is the Country's ground beyond the border. */
function exitGate(d: Domain, patch: Patch, point: MapPoint, direction: MapPoint, aspect: number): { cell: number; partner: number } | undefined {
	const own = new Set(patch.cells.filter((_, k) => patch.ground[k] === 1)), sites = d.mesh.sites;
	// A coarse sample near an irregular border can be an interior cell. Choose a border cell
	// with an outward neighbour, rather than losing the crossing when that sample has none.
	const eligible = (i: number) => own.has(i) && d.mesh.neighbours[i]!.some(j => {
		const dx = (sites[j]![0] - sites[i]![0]) * aspect, dy = sites[j]![1] - sites[i]![1];
		return !own.has(j) && dx * direction[0] + dy * direction[1] > 0;
	});
	const partner = nearestCell(d.mesh, aspect, point, d.mask.map((_, i) => eligible(i))); if (partner < 0) return undefined;
	const towards = (j: number) => { const dx = (sites[j]![0] - sites[partner]![0]) * aspect, dy = sites[j]![1] - sites[partner]![1]; return (dx * direction[0] + dy * direction[1]) / (Math.hypot(dx, dy) || 1); };
	const cell = d.mesh.neighbours[partner]!.filter(j => !own.has(j) && towards(j) > 0).sort((a, b) => towards(b) - towards(a) || a - b)[0];
	return cell === undefined ? undefined : { cell, partner };
}
/** How many cells beyond the frame a kept river that leaves its Region is led straight on, before it finds its own way. */
const OUTWARD = 2;
/** The way a kept river takes on from the cell beyond its exit, as a chain of neighbours: `OUTWARD` cells straight on in
 * the direction it leaves in, then the least way over the Country's own ground to the sea or the edge of the map. Least is
 * short, over ground little higher than the exit and away from every kept Region, whose cells it never uses. A Region that
 * existed alone lets its river go at its frame, whatever lies beyond; the Country's relief there is its own and random, and
 * left to it one river in eight turned back into its Region or ran along the frame. So the Country gives the river an
 * outlet: its relief is cut along this way (`keepRelief`) and its drainage follows it (`keptWater`). */
function outlet(d: Domain, kept: Kept, beside: readonly number[], heights: readonly number[], from: number, direction: MapPoint, aspect: number): number[] {
	const mesh = d.mesh, near = mesh.neighbours, n = heights.length, beyond = new Set(d.outside ?? []), ground = (i: number) => d.mask[i]! > 0 || beyond.has(i), way: number[] = [];
	// An inland territorial exit can still be inside its child's rectangular frame.
	// Foreign-ground ring cells are context, not protected relief: sealing every ring
	// cell strands the outlet inside that frame and lets it re-enter the child later.
	const protectedCell = (i: number) => kept.shown.has(i) && kept.state.has(i);
	const far = (a: number, b: number) => Math.hypot((mesh.sites[a]![0] - mesh.sites[b]![0]) * aspect, mesh.sites[a]![1] - mesh.sites[b]![1]);
	let at = from;
	for (let k = 0; k < OUTWARD && ground(at) && !mesh.boundary[at]; k++) {
		const here = at, along = (j: number) => (mesh.sites[j]![0] - mesh.sites[here]![0]) * aspect * direction[0] + (mesh.sites[j]![1] - mesh.sites[here]![1]) * direction[1];
		const next = near[here]!.filter(j => !protectedCell(j) && !way.includes(j) && j !== from && along(j) > 0).sort((p, q) => along(q) - along(p) || p - q)[0];
		if (next === undefined) break; way.push(next); at = next;
	}
	if (!way.length || !ground(at) || mesh.boundary[at]) return way;
	// The exit gate is already on the course. Returning to it would close a loop,
	// truncate forced receivers and let new parent relief divert water back into the child.
	const cost = new Array<number>(n).fill(Infinity), back = new Array<number>(n).fill(-1), done = new Array<boolean>(n).fill(false), heap: number[] = [], level = heights[from]!, taken = new Set([from, ...way]);
	const less = (a: number, b: number) => cost[a]! < cost[b]! || cost[a] === cost[b] && a < b;
	const push = (v: number) => { let i = heap.length; heap.push(v); while (i > 0) { const p = (i - 1) >> 1; if (!less(v, heap[p]!)) break; heap[i] = heap[p]!; i = p; } heap[i] = v; };
	const pop = () => { const first = heap[0]!, last = heap.pop()!; if (heap.length) { let i = 0; while (i * 2 + 1 < heap.length) { let j = i * 2 + 1; if (j + 1 < heap.length && less(heap[j + 1]!, heap[j]!)) j++; if (!less(heap[j]!, last)) break; heap[i] = heap[j]!; i = j; } heap[i] = last; } return first; };
	cost[at] = 0; push(at); let reached = -1;
	while (heap.length) {
		const i = pop(); if (done[i]) continue; done[i] = true;
		if (i !== at && (!ground(i) || mesh.boundary[i])) { reached = i; break; }
		for (const j of near[i]!) { if (done[j] || protectedCell(j) || taken.has(j)) continue; const next = cost[i]! + far(i, j) * (1 + 30 * Math.max(0, heights[j]! - level)) * (beside[j]! <= 2 ? 4 : 1); if (next < cost[j]!) { cost[j] = next; back[j] = i; push(j); } }
	}
	const rest: number[] = []; for (let i = reached; i >= 0 && i !== at; i = back[i]!) rest.unshift(i);
	return [...way, ...rest];
}
/** How many cells beyond a kept Region the Country's relief is drawn towards the Region's. */
const SKIRT = 4;
/** Makes the Country's relief agree with the kept Regions: on their land it is the height they project, their sea lies at
 * sea level, the ground just beyond their frame stands as high as their edge, and over the next cells the Country's own
 * relief is drawn towards it, so there is no step at the frame. Accepted foreign-ground relief also continues on existing
 * physical land within the projected frame, without changing territorial ownership. Rivers change nothing on a Region's land: their courses
 * are given to the drainage (`keptWater`), so the Region's relief stays exactly what it projects. */
export function keepRelief(d: Domain, e: Elevation, kept: Kept, aspect: number): void {
	const heights = e.heights, mesh = d.mesh, near = mesh.neighbours, n = heights.length, land = physicalGround(d).mask.map(v => v > 0), target = new Map<number, number>();
	for (const patch of kept.patches) {
		const context = patch.layout.patch.anchors.some(a => a.ref.type === 'elevation' && a.attributes?.context === 'foreign-relief-1');
		patch.cells.forEach((i, k) => { if (patch.ground[k] === 1 || context && patch.ground[k] === -1 && land[i]) target.set(i, patch.heights[k]!); else if (patch.ground[k] === 0) target.set(i, 0); });
		for (const { cell, partner } of patch.layout.ring) { const value = target.get(partner); if (value !== undefined) target.set(cell, value); }
	}
	const distance = hops(near, heights.map((_, i) => target.has(i))), shift = heights.map((h, i) => target.has(i) && land[i] ? target.get(i)! - h : 0);
	for (let ring = 1; ring <= SKIRT; ring++) for (let i = 0; i < n; i++) {
		if (distance[i] !== ring || !land[i]) continue;
		const from = near[i]!.filter(j => distance[j] === ring - 1 && land[j]); if (from.length) shift[i] = from.reduce((sum, j) => sum + shift[j]!, 0) / from.length * (1 - ring / (SKIRT + 1));
	}
	for (let i = 0; i < n; i++) heights[i] = target.has(i) ? target.get(i)! : land[i] ? clamp(heights[i]! + shift[i]!, .012, 1) : heights[i]!;
	// A river that leaves a Region gets a valley on through the Country: each cell of its outlet lies below the ground beside
	// it and below the cell before it, down to the sea or the edge. The Region's cells and the cells along its frame stay as they are.
	const beside = hops(near, heights.map((_, i) => kept.shown.has(i)));
	for (const patch of kept.patches) {
		const read = patchReader(patch.layout);
		for (const { anchor } of patchAnchors(patch.layout, 'river')) {
			const crossing = (anchor.crossings ?? []).find(item => !item.entering), gate = crossing ? exitGate(d, patch, read.toParent(crossing.point), crossing.direction, aspect) : undefined; if (!crossing || !gate) continue;
			const way = outlet(d, kept, beside, heights, gate.cell, crossing.direction, aspect), member = new Set(way); let above = heights[gate.cell]!;
			way.forEach((i, k) => {
				if (!land[i]) return;
				const flank = near[i]!.filter(j => land[j] && !member.has(j) && !kept.shown.has(j)), floor = flank.length ? Math.min(heights[i]!, Math.max(.013, Math.min(...flank.map(j => heights[j]!)) - .004)) : heights[i]!;
				above = heights[i] = Math.max(.012 + (way.length - k) * 1e-6, Math.min(floor, above - 1e-5));
			});
		}
	}
}
/** The cells a projected river runs through on its Region's land, as a chain of neighbours from its source down. A river
 * that leaves its Region's map (`leaves`: the crossing and its direction, in this map) ends on the Region's cell at that
 * crossing (`exit`), then on the cell beyond the frame there and on its `outlet` through the Country; one that reaches the
 * Region's sea (`toSea`: the end of its line) ends on the sea cell it reaches; any other where its line ends. The chain is never cut short: where the line skips a cell the shortest way over the Region's land that
 * the course has not used joins the two, a cell the course already holds is passed over (a meander smaller than a cell),
 * and only when the course has shut itself in is the stretch that did so given up. The first version stopped at the first
 * revisit; on the owner's Country that was six cells from the source of a Region's greatest river, which then drained by
 * the Country's coarse relief and left 88 km from its crossing, along a tributary's valley. Lowering the course into the
 * relief instead, as a child does for an inherited river, had failed for the same reason. */
function keptCourse(d: Domain, kept: Kept, beside: readonly number[], heights: readonly number[], patch: Patch, points: readonly MapPoint[], leaves: { point: MapPoint; direction: MapPoint } | undefined, toSea: MapPoint | undefined, aspect: number): { course: number[]; exit?: number } {
	const mesh = d.mesh, near = mesh.neighbours, own = new Set(patch.cells.filter((_, k) => patch.ground[k] === 1)), inPatch = d.mask.map((_, i) => own.has(i));
	const { chain, used, add } = courseBuilder(mesh, own);
	for (const cell of courseCells(mesh, aspect, inPatch, points)) add(cell);
	const end = chain[chain.length - 1]; if (end === undefined) return { course: chain };
	const beyond = new Set(d.outside ?? []);
	if (!leaves) {
		// A river that reaches the Region's sea reaches it here: where the line ends a cell short of the Country's coast, the shortest way over the Region's land leads on to it.
		const sea = (i: number) => d.mask[i]! <= 0 && !beyond.has(i), from = new Map<number, number>([[end, -1]]), queue = [end]; let shore = near[end]!.some(sea) ? end : -1;
		// The sea cell at the end of the line, where one of the last cells of the course lies beside it.
		const mouth = toSea ? nearestCell(mesh, aspect, toSea, d.mask.map((_, i) => sea(i))) : -1;
		for (let k = Math.max(0, chain.length - 3); mouth >= 0 && k < chain.length; k++) if (near[chain[k]!]!.includes(mouth)) return { course: [...chain.slice(0, k + 1), mouth] };
		for (let k = 0; toSea && shore < 0 && k < queue.length; k++) for (const j of near[queue[k]!]!) if (own.has(j) && !used.has(j) && !from.has(j)) { from.set(j, queue[k]!); queue.push(j); if (shore < 0 && near[j]!.some(sea)) shore = j; }
		if (shore < 0) return { course: chain };
		const on: number[] = []; for (let at = shore; at !== end; at = from.get(at)!) on.unshift(at);
		return { course: [...chain, ...on, near[shore]!.find(sea)!] };
	}
	const gate = exitGate(d, patch, leaves.point, leaves.direction, aspect); if (!gate) return { course: chain };
	const at = chain.indexOf(gate.partner); if (at >= 0) for (const dropped of chain.splice(at + 1)) used.delete(dropped); else add(gate.partner);
	if (chain[chain.length - 1] !== gate.partner) return { course: chain };
	return { course: [...chain, gate.cell, ...outlet(d, kept, beside, heights, gate.cell, leaves.direction, aspect)], exit: gate.partner };
}
/** The lakes and rivers of the kept Regions, for the drainage and river stages: each lake on the Country's cells inside its
 * outline, each river on its course from the cell where it starts. The Regions' land takes no lake and no river of the
 * Country's own. It is not closed to the water of the ground beside it: an earlier version sealed it, which with the level
 * cells along the frame made a moat, and the Country drew that as a river round the Region's square frame. */
export function keptWater(d: Domain, kept: Kept, heights: readonly number[], aspect: number): KeptWater {
	const beside = hops(d.mesh.neighbours, heights.map((_, i) => kept.shown.has(i)));
	const lakes: NonNullable<KeptWater['lakes']> = [], rivers: NonNullable<KeptWater['rivers']> = [], courses: number[][] = [];
	for (const patch of kept.patches) {
		const read = patchReader(patch.layout), own = patch.cells.filter((_, k) => patch.ground[k] === 1), member = new Set(own), inPatch = d.mask.map((v, i) => v > 0 && member.has(i));
		for (const { id, anchor } of patchAnchors(patch.layout, 'lake')) {
			const g = anchor.geometry; if (g.shape !== 'area') continue;
			const cells = own.filter(i => { const p = read.toChild(d.mesh.sites[i]!); return g.polygons.some(area => inside(p, area.outer) && !area.holes.some(hole => inside(p, hole))); });
			if (cells.length) lakes.push({ id, cells });
		}
		// The largest first: where two courses meet, the greater river keeps its way on.
		const list = patchAnchors(patch.layout, 'river').filter(river => river.points.length >= 2).sort((a, b) => Number(b.anchor.attributes?.flow ?? 0) - Number(a.anchor.attributes?.flow ?? 0) || (a.id < b.id ? -1 : 1));
		for (const { id, anchor, points } of list) {
			// A kilometre is a kilometre on both maps and neither is turned, so the direction of a crossing is the same here.
			// Just past the end of its line lies what the river ends in: its own land (a lake, a basin, another river) or, when it does not leave the map, the sea.
			const line = anchor.geometry.shape === 'line' ? anchor.geometry.points : [], tip = line[line.length - 1]!, before = line[line.length - 2]!, past: MapPoint = [clamp(tip[0] + (tip[0] - before[0]) / 2), clamp(tip[1] + (tip[1] - before[1]) / 2)];
			const crossing = (anchor.crossings ?? []).find(item => !item.entering), { course, exit } = keptCourse(d, kept, beside, heights, patch, points, crossing ? { point: read.toParent(crossing.point), direction: crossing.direction } : undefined, !crossing && read.ground(read.toParent(past)) !== 1 ? read.toParent(tip) : undefined, aspect);
			if (course.length >= 2) courses.push(course);
			rivers.push({ id, start: course[0] ?? nearestCell(d.mesh, aspect, points[0]!, inPatch), ...(exit === undefined ? {} : { exit }) });
		}
	}
	// The cells along a frame carry no river of the Country's own either: its water may cross a Region, and is drawn again beyond it.
	return { lakes, rivers, courses, reserved: kept.land, blocked: [...kept.shown] };
}
/** Kept rivers that leave their Region's map but, in this drainage, do not pass the cell where they leave it. A river that
 * joins a greater kept river on the way is that river from there on and is not missed. */
export function missedExits(water: KeptWater, rivers: Rivers): string[] {
	const owner = new Map<number, number>(); rivers.paths.forEach((path, p) => { if (rivers.lineage?.[p]) for (const i of path.slice(0, -1)) if (!owner.has(i)) owner.set(i, p); });
	return (water.rivers ?? []).flatMap(river => {
		const p = river.exit === undefined ? -1 : rivers.lineage?.indexOf(river.id) ?? -1, path = rivers.paths[p]; if (!path || path.includes(river.exit!)) return [];
		const joined = owner.get(path[path.length - 1]!); return rivers.mouths?.[p] === 'confluence' && joined !== undefined && joined !== p ? [] : [river.id];
	});
}
/** The Regions' own areas on the mesh a Country has, for the objects that still stand for them: the cells of each frame
 * that are the Region's land. While nothing about a Region or its cells has changed since `source` was made, its area is
 * the one `source` holds: a border cut on the Country is kept cell for cell, not read back through the Region's finer mesh. */
export function keptAreas(doc: MapDocument, d: Domain, kept: Kept, source?: MapDocument): GivenArea[] {
	const before = source?.generator.v2?.protected?.length && areasLayer(source) && areasCurrent(source) ? patchLayouts(source.generator.v2.recipe, source.generator.v2.protected).layouts : [];
	let locator: ReturnType<typeof cellLocator> | undefined;
	return kept.patches.flatMap((patch): GivenArea[] => {
		const now = patch.layout, id = now.patch.objectId, was = before.find(layout => layout.patch.objectId === id), block = source?.generator.v2?.protected?.find(item => item.objectId === id);
		// What the area is (a Region, or on a Continent a Country or a direct Region) is its object's to say.
		const kind = doc.objects.find(object => object.id === id)?.kind; if (kind === undefined) return [];
		const same = was && block && block.childMapId === now.patch.childMapId && was.columns === now.columns && was.rows === now.rows && JSON.stringify(block.footprint) === JSON.stringify(now.patch.footprint);
		const held = same ? areaCells(source!, id)?.map(cell => cell - was.first) : undefined;
		const cells = held?.length && held.every(k => k >= 0 && k < now.columns * now.rows)
			? held.map(k => now.first + k).filter(i => d.mask[i]! > 0) : patch.cells.filter((i, k) => patch.ground[k] === 1 && d.mask[i]! > 0);
		// Moving/resizing a protected frame can change its edge cells' Voronoi corners. Accepted points
		// stay at their physical positions and must retain their containing cell in this same child area.
		const record = doc.childMaps.find(binding => binding.objectId === id)?.continuity;
		for (const ref of record?.mode === 'linked' ? record.inheritedFeatureRefs : []) {
			if (ref.type !== 'location' || ref.shape !== 'point') continue;
			const object = doc.objects.find(o => o.id === ref.source.featureId); if (object?.geometry?.type !== 'point') continue;
			const point = object.geometry.point, local = toChild(now.transform, point); if (local.some(v => v < 0 || v > 1)) continue;
			locator ??= cellLocator(d.mesh, aspectOf(doc.generator.v2!.recipe));
			const cell = locator.at(point); if (d.mask[cell]! > 0 && !cells.includes(cell)) cells.push(cell);
		}
		return [{ objectId: id, kind, cells }];
	});
}
/** The same for an accepted Country, as **Re-fit areas** needs them; empty when its mesh does not hold its Regions' cells. */
export function protectedAreas(doc: MapDocument): GivenArea[] {
	const recipe = doc.generator.v2?.recipe, list = doc.generator.v2?.protected ?? []; if (!recipe || !list.length) return [];
	const d = simulation(doc, 'boundary', 'domain'), kept = keptGround(recipe, list);
	return meshHolds(d.mesh, aspectOf(recipe), kept.fixed) ? keptAreas(doc, d, kept) : [];
}
export function countryConstraintIssues(doc: MapDocument, regenerated: readonly string[] = COUNTRY_V2_LAYERS): string[] {
	const r = doc.generator.v2!.recipe, d = simulation(doc, 'boundary', 'domain'), e = simulation(doc, 'elevation', 'elevation'), w = simulation(doc, 'water', 'drainage'), rivers = simulation(doc, 'rivers', 'rivers'), issues: string[] = [];
	const n = d.mask.length, land = d.mask.filter(v => v > 0).length, sea = seaOf(d), aspect = aspectOf(r), beyond = new Set(d.outside ?? []);
	if (!land) return ['no land'];
	// A linked child's footprint, coast, ranges, rivers and lakes are its parent's; the recipe's counts only shape what it adds.
	if (doc.generator.v2!.inherited) return issues;
	if (regenerated.includes('boundary') && !doc.generator.v2!.authoredBoundary) {
		if (land < n * MINIMUM_FOOTPRINT) issues.push('the Country footprint is too small for its frame');
		if (d.mesh.boundary.some((frame, i) => frame && d.mask[i]! > 0)) issues.push('the Country must lie inside its frame');
		const coast = d.mesh.neighbours.some((ns, i) => d.mask[i]! > 0 && ns.some(j => sea[j]));
		if (r.constraints.landform === 'landlocked' && coast) issues.push('landlocked requires a border away from the sea');
		if (r.constraints.landform === 'coastal' && !coast) issues.push('coastal requires a coastline inside the border');
		if (r.constraints.landform === 'island' && beyond.size) issues.push('an island Country is bounded by its coast');
	}
	// Ranges are made for the whole frame and may lie beyond the border; rivers are the Country's own. A lake abroad is not counted against the minimum.
	// What a Region that existed first brought with it is that Region's: the recipe's counts are for what the Country makes itself.
	const physical = (p: MapPoint): MapPoint => [p[0] * aspect, p[1]], made = (lineage: readonly string[] | undefined, total: number) => total - (lineage?.filter(Boolean).length ?? 0);
	const ranges = e.ridges.filter((line, k) => !e.lineage?.[k] && d.mesh.sites.filter((p, i) => (d.mask[i]! > 0 || beyond.has(i)) && e.heights[i]! > .55 && lineDistance(physical(p), line.map(physical)) < Math.max(.06, spacingOf(n, aspect) * 1.5)).length >= 3).length;
	const c = r.constraints, streams = made(rivers.lineage, rivers.paths.length), lakes = made(w.lineage, w.lakes.length);
	if (regenerated.includes('elevation') && (ranges < c.mountainRanges.min || ranges > c.mountainRanges.max)) issues.push(`mountain ranges: produced ${ranges}, required ${c.mountainRanges.min}–${c.mountainRanges.max}`);
	// The water of the ground beside a Region may cross it undrawn, so a Country that is mostly its Regions draws few rivers of its own:
	// the rivers it shows of its Regions count towards the least it must show, and only its own against the most.
	if (regenerated.includes('rivers') && (rivers.paths.length < c.rivers.min || streams > c.rivers.max)) issues.push(`rivers: produced ${rivers.paths.length < c.rivers.min ? rivers.paths.length : streams}, required ${c.rivers.min}–${c.rivers.max}`);
	if (regenerated.includes('water') && lakes > c.lakes.max) issues.push(`lakes: produced ${lakes}, at most ${c.lakes.max} allowed`);
	return issues;
}

/** Natural features a Country names: localized forest hearts and the other families' connected masses, generated and
 * unlinked. They overlay the Regions and own nothing. Significance is the mass's share of the Country's land, with a
 * threshold that rises with the ground the map covers; types take turns, largest first. Returns how many were made. */
export function featureAreas(out: MapDocument, key: string, limit: number, includeForests = true): number {
	if (limit <= 0 || !areasCurrent(out)) return 0;
	const d = simulation(out, 'boundary', 'domain'), g = locationGround(out), near = d.mesh.neighbours, size = d.mesh.cells.map(cell => Math.abs(signedArea(cell)));
	const land = g.mask.map(v => v > 0), total = land.reduce((sum, v, i) => sum + (v ? size[i]! : 0), 0), minimum = total * .02 * (1 + semanticResolution(out.generator.v2!.recipe).coarse);
	const family = (i: number) => REGION_V2_TERRAIN[g.labels[i]!]?.family ?? '';
	const masses = (feature: string, member: (i: number) => boolean, least: number) => components(near, land.map((v, i) => v && member(i) ? feature : ''))
		.map(cells => ({ feature, cells: cells.sort((a, b) => a - b), area: cells.reduce((sum, i) => sum + size[i]!, 0) })).filter(mass => mass.area >= least).sort((a, b) => b.area - a.area || a.cells[0]! - b.cells[0]!);
	const islands = masses('island', () => true, 0), groups = [masses('mountain', i => g.heights[i]! >= MOUNTAIN_HEIGHT, minimum), !includeForests ? [] : out.scale === 'country' ? forestFeatures(out, g, key, limit) : masses('forest', i => family(i) === 'forest', minimum),
		masses('desert', i => ['desert', 'salt-flat', 'badlands'].includes(g.labels[i]!), minimum), masses('wetland', i => family(i) === 'wetland', minimum * .4), islands.slice(1).filter(mass => mass.area >= minimum * .5)];
	// What the author already holds stays the only area over that ground.
	const held = new Set((areasLayer(out)?.areas.semantic ?? []).flatMap(area => area.cells)), stamp = hash(key).toString(16); let made = 0;
	for (let round = 0; made < limit && groups.some(list => round < list.length); round++) for (const list of groups) {
		const mass = list[round]; if (!mass || made >= limit || mass.cells.filter(i => held.has(i)).length * 2 > mass.cells.length) continue;
		let id = `generated-feature-${stamp}-${made}`; for (let suffix = 1; out.objects.some(o => o.id === id); suffix++) id = `generated-feature-${stamp}-${made}-${suffix}`;
		// An outline that would touch itself at a corner is left out rather than forced.
		try { setAreaCells(out, { objectId: id, cells: mass.cells, create: { role: 'semantic', kind: 'natural-feature' } }); } catch { continue; }
		const share = mass.area / total; Object.assign(out.objects.find(o => o.id === id)!, { origin: 'generated', placementState: 'generated', importance: share >= .1 ? 1 : share >= .04 ? 2 : 3, feature: mass.feature }); made++;
	}
	return made;
}
/** Importance and what each generated point stands for, read from the ground it was placed on. Importance is the map's
 * own ranking (1 national, 2 regional, 3 local): it says nothing of a Lore kind or a population and is kept when the
 * object is linked. The first selected city is the capital unless the author already holds one; `first` names what that
 * site stands for on another scale. */
export function rankLocations(out: MapDocument, key: string, first = 'capital'): void {
	const g = locationGround(out), cell = new Map(g.mesh.sites.map((p, i) => [`${p[0]},${p[1]}`, i])), lake = new Set(g.lakes.flat()), near = g.mesh.neighbours;
	const family = (i: number) => REGION_V2_TERRAIN[g.labels[i]!]?.family ?? '', coast = (i: number) => near[i]!.some(j => g.mask[j]! <= 0 && !g.outside?.has(j));
	const count = (kind: string) => out.objects.filter(o => o.kind === kind && o.geometry?.type === 'point' && o.origin === 'generated' && o.placementState === 'generated').length;
	let capital = out.objects.some(o => o.feature === first);
	for (const object of out.objects) {
		if (object.geometry?.type !== 'point' || object.origin !== 'generated' || object.placementState !== 'generated' || object.importance !== undefined) continue;
		// A freshly placed object's ID ends in its selection order among its kind.
		const order = /^generated-[a-z-]+-[0-9a-f]+-(\d+)$/u.exec(object.id), rank = order ? Number(order[1]) : Infinity, i = cell.get(`${object.geometry.point[0]},${object.geometry.point[1]}`);
		const mark = (importance: number, feature?: string) => { object.importance = importance; if (feature) object.feature = feature; };
		if (object.kind === 'city') { if (!capital && rank === 0) { capital = true; mark(1, first); } else mark(2, i !== undefined && coast(i) ? 'port' : undefined); }
		else if (object.kind === 'village') mark(out.scale === 'country' ? 2 : 3);
		else if (object.kind === 'natural-feature') {
			const ends = i === undefined ? [] : g.rivers.flatMap((path, p) => path[path.length - 1] === i || path[path.length - 2] === i ? [g.mouths[p]!] : []);
			mark(rank < Math.ceil(count('natural-feature') / 3) ? 2 : 3, i === undefined ? undefined : lake.has(i) ? 'lake' : g.labels[i] === 'sea-cliff' ? 'sea-cliff' : family(i) === 'wetland' ? 'wetland' : family(i) === 'ice' ? 'glacier' : g.labels[i] === 'salt-flat' ? 'salt-flat'
				: g.heights[i]! >= .5 && near[i]!.every(j => g.heights[j]! <= g.heights[i]!) ? 'summit' : ends.includes('confluence') ? 'confluence' : ends.length ? 'river-mouth' : g.rivers.some(path => path.includes(i)) ? 'falls' : undefined);
		} else if (object.kind === 'site') {
			const pick = hash(`${key}:${object.id}`);
			mark(rank < Math.ceil(count('site') / 2) ? 2 : 3, i === undefined ? undefined : g.mask[i]! <= 0 ? 'wreck' : g.heights[i]! >= .46 || family(i) === 'mountain' ? ['pass', 'mine'][pick % 2] : ['fortress', 'ruins', 'sacred-site'][pick % 3]);
		}
	}
}
/** The locations stage: the Country's named terrain masses first, then the points. About half the natural features asked
 * for become areas where the land has masses large enough; the rest are points. Kept objects are kept exactly. */
function countryLocations(out: MapDocument, key: string, reset: boolean, locationInputs?: ReadonlySet<string>, keepForests = false): MapObject[] {
	key = v2LocationPlacementKey(key);
	const wanted = locationTargets(out), forests = keepForests ? out.objects.filter(o => (o.feature === 'forest' || o.feature === 'mountain') && o.geometry?.type === 'multipolygon').length : 0,
		made = reset ? 0 : forests + featureAreas(out, key, Math.max(0, Math.ceil(wanted.naturalFeatures / 2) - forests), !keepForests);
	out.objects = generatedLocations(out, key, reset, { ...wanted, naturalFeatures: wanted.naturalFeatures - made }, locationInputs); if (!reset) rankLocations(out, key);
	return out.objects;
}

/** No Vault/UI access. Accepted upstream simulation is consumed verbatim for selective rerolls. */
export async function generateCountryV2(input: MapDocument, plan: RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	validateMap(input); if (input.generator.id !== 'country-v2' || input.scale !== 'country' || !plan.v2 || plan.v2.recipe.scale !== 'country') throw new Error('Country V2 requires the Country scale, generator and recipe.');
	if (plan.blocked.length) throw new Error(plan.blocked.join(' '));
	// Regions that existed first are fixed ground. A place they cannot have is refused before anything is generated: nothing is moved, scaled or reshaped to fit.
	const given = plan.v2.protected ?? [], unfit = placementIssues(plan.v2.recipe, given);
	if (unfit.length) throw new Error(`${unfit.join(' ')} No output was committed.`);
	const { cancel, checkpoint } = cooperative(options); cancel(); let lastIssues: string[] = [], waived: MapDocument | undefined;
	// Generated terrain masses belong to the locations stage and to one mesh: they go when either is replaced.
	const keepForests = input.scale === 'country' && !plan.regenerated.includes('boundary') && !plan.regenerated.includes('subdivisions');
	const replace = plan.regenerated.includes('boundary') || plan.regenerated.includes('settlements'), source = replace ? structuredClone(input) : input; if (replace) dropGeneratedFeatures(source, keepForests);
	candidates: for (let attempt = 0; attempt < 4; attempt++) {
		let out = structuredClone(source); out.generator.seed = plan.seed; out.generator.v2 = structuredClone(plan.v2);
		// The recipe of the output: the boundary stage writes the frame's extent into it, and every later stage reads it there.
		const recipe = out.generator.v2.recipe, reset = plan.placements === 'reset'; let kept: Kept | undefined, enclosed = false, missed: string[] = [];
		// A Country that is a linked child of a Continent area is generated inside that area: the footprint is the mask, the
		// extent is fixed, and coast, relief, ranges, rivers and lakes are the Continent's, as for any linked child. It still
		// divides its land completely into Regions and places what matters at Country scale.
		const held = plan.v2.inherited, drawing = influenceGuide(plan.v2.influence, aspectOf(recipe), !!plan.v2.authoredBoundary);
		/** The kept Regions on the mesh this Country has; a mesh made before they were placed does not hold their cells. */
		const keptOn = (d: Domain): Kept | undefined => {
			if (!given.length) return undefined; kept ??= keptGround(recipe, given);
			if (!meshHolds(d.mesh, aspectOf(recipe), kept.fixed)) throw new Error('This Country’s mesh was made before its existing Regions were placed. Regenerate the Country as a whole. No output was committed.');
			return kept;
		};
		/** The Regions' own areas, for the objects that still stand for them. */
		const givenAreas = (d: Domain): GivenArea[] => { const around = keptOn(d); return around ? keptAreas(out, d, around, source) : []; };
		for (const kind of COUNTRY_V2_LAYERS) {
			if (!plan.regenerated.includes(kind)) continue;
			// Paint can take all of a candidate's land; the next candidate's coast may lie elsewhere.
			if (kind === 'elevation' && drawing && !simulation(out, 'boundary', 'domain').mask.some(v => v > 0)) { lastIssues = ['the drawing leaves no land']; continue candidates; }
			options.progress?.(`${kind}${attempt ? ` (candidate ${attempt + 1}/4)` : ''}`); await checkpoint();
			// A drawing is identified in `key` but never seeds a stream: an edit keeps this seed's mesh, coast and noise.
				const config = kind === 'settlements' || kind === 'subdivisions' || kind === 'elevation' || kind === 'terrain' || kind === 'climate' ? out.generator.v2 : plan.v2, key = v2LayerKey(plan.seed, config, kind), rngKey = `${v2SeedKey(plan.seed, config, kind)}:attempt:${attempt}`; let data: V2Simulation | undefined, features: MapFeature[] = [], topology: MapAreas | undefined;
			if (kind === 'boundary') {
				// `size` is the Country the author asked for. The frame around it follows from how much of the frame the footprint spans,
				// so the Country, not the frame, has those kilometres. A recipe without it (a map made before) keeps its extent as the frame.
				// Around kept Regions the frame stays at that first size: their place in it is fixed in kilometres, and the footprint is shaped to the frame instead.
				// An accepted route graph fixes the physical frame; ordinary regeneration never stretches its corridors.
				const size = recipe.scale === 'country' && !held && !plan.v2.authoredBoundary && !out.layers.some(l => l.routes?.edges.length) ? recipe.size : undefined; if (size) recipe.extent = frameExtent(size, PROTECTED_SHARE);
				if (given.length) kept = keptGround(recipe, given);
				const { domain: d, share, enclosed: shut } = plan.v2.authoredBoundary ? { domain: await polygonDomain(recipe, plan.v2.authoredBoundary.polygons, rngKey, checkpoint, drawing ? { bias: p => drawing.land(p) * INFLUENCE_COAST } : undefined), share: [0, 0] as [number, number], enclosed: false } : held ? { domain: await linkedDomain(recipe, held, rngKey, checkpoint, kept), share: [0, 0] as [number, number], enclosed: false } : await countryDomain(recipe, rngKey, checkpoint, kept, drawing ? { guide: drawing, seed: plan.seed } : undefined);
				data = d; enclosed = !!shut; features = await areas(d, d.mask.map(v => v > 0 ? 'land' : ''), kind, checkpoint);
				if (size && share[0] > 0 && !given.length) recipe.extent = frameExtent(size, Math.max(share[0], share[1]));
			}
			else {
				const d = simulation(out, 'boundary', 'domain');
				const around = keptOn(d);
				if (kind === 'elevation') { const spines = around ? keptRelief(around) : undefined, e = await elevation(held ? d : physicalGround(d), recipe, rngKey, checkpoint, held, spines?.relief ?? (drawing ? drawnRelief(drawing, physicalGround(d), recipe, rngKey, plan.seed) : undefined)); data = e;
					// Inherited crests come first, then the spines of Regions that existed first, then the Country's own.
					if (around && spines) { const inherited = e.lineage ?? []; keepRelief(d, e, around, aspectOf(recipe)); e.lineage = e.ridges.map((_, k) => inherited[k] ?? spines.ids[k - inherited.length] ?? ''); }
					features = await areas(d, bands(d, e.heights.map((h, i) => d.mask[i]! > 0 ? elevationBand(h) : '')), kind, checkpoint);
					features.push(...e.ridges.map((points, i): MapFeature => ({ id: `v2-ridge-${i}`, kind: 'ridge', geometry: { type: 'polyline', points } })));
				} else if (kind === 'water') { const heights = simulation(out, 'elevation', 'elevation').heights, water = around ? keptWater(d, around, heights, aspectOf(recipe)) : undefined;
					const w = held ? await drainage(d.mesh, d.mask, heights, recipe, rngKey, checkpoint, held, d.outside, water) : ownLakes(d, await drainage(d.mesh, physicalGround(d).mask, heights, recipe, rngKey, checkpoint, undefined, undefined, water, undefined, drawing ? drawnWater(drawing, physicalGround(d), recipe, plan.seed) : undefined)); data = w;
					features = await areas(d, waterLabels(d, w, aspectOf(recipe)), kind, checkpoint);
				} else if (kind === 'rivers') { const water = simulation(out, 'water', 'drainage'), courses = around ? keptWater(d, around, simulation(out, 'elevation', 'elevation').heights, aspectOf(recipe)) : undefined, rivers = await riverNetwork(d, water, recipe, rngKey, checkpoint, held, courses, drawing ? drawnWater(drawing, physicalGround(d), recipe, plan.seed) : undefined); data = rivers;
					// A course is given to the drainage, so this holds by construction; it is checked where that drainage was made now.
					if (courses && plan.regenerated.includes('water')) missed = missedExits(courses, rivers);
					const total = runoff(d.mask, water) || 1;
					// A river a Region projected is one the Country shows: it is never classed below a river here.
					// An inherited river keeps the class its Continent gives it, as on any linked child.
					const handed = (i: number) => { const id = rivers.lineage?.[i], value = id ? held?.anchors.find(anchor => anchor.ref.id === id)?.attributes?.class : undefined; return typeof value === 'string' ? value : undefined; };
					const classed = (i: number) => { const own = riverClass(rivers.flow[i]! / total, rivers.order![i]!); return handed(i) ?? (rivers.lineage?.[i] && own === 'stream' ? 'river' : own); };
					features = rivers.paths.map((path, i) => ({ id: `v2-river-${i}`, kind: classed(i), geometry: { type: 'polyline', points: riverPoints(d, path) }, flow: rivers.flow[i]! }));
				} else if (kind === 'climate') { const raw = await climate(d, simulation(out, 'elevation', 'elevation'), simulation(out, 'water', 'drainage'), simulation(out, 'rivers', 'rivers'), recipe, rngKey, checkpoint, held, around), c = drawing ? { ...raw, ...influenceCover(drawing, d.mesh.sites, d.mask, raw) } : raw; data = c;
					features = await areas(d, bands(d, c.temperature.map((t, i) => d.mask[i]! > 0 ? climateBand(t) : '')), kind, checkpoint);
				} else if (kind === 'terrain') features = await areas(d, terrainFields(d, simulation(out, 'elevation', 'elevation'), simulation(out, 'water', 'drainage'), simulation(out, 'climate', 'climate'), recipe, key).labels, kind, checkpoint);
				else if (kind === 'subdivisions') {
					// The Regions: kept areas exactly, generated ones regrown over all the land they leave. The key carries no candidate number.
					const result = regenerateAreas(source, out, key, reset, plan.regenerated.includes('boundary'), givenAreas(d));
					out.childMaps = out.childMaps.filter(binding => out.objects.some(object => object.id === binding.objectId));
					if (result === 'skip' || result === 'retain') continue;
					topology = result;
				} else { countryLocations(out, key, reset, options.locationInputs, keepForests); out.childMaps = out.childMaps.filter(binding => out.objects.some(object => object.id === binding.objectId)); }
			}
			const previous = source.layers.find(l => l.kind === kind), layer: MapLayer = { id: previous?.id ?? `layer-${kind}`, kind, revision: (previous?.revision ?? 0) + 1, features,
				generatedWith: { seed: plan.seed, settings: { ...input.generator.settings }, key }, dependsOn: COUNTRY_V2_DEPENDENCIES[kind].map(upstream => { const l = out.layers.find(l => l.kind === upstream)!; return { layerId: l.id, revision: l.revision }; }), ...(data ? { simulation: data } : {}), ...(topology ? { areas: topology } : {}) };
			const index = out.layers.findIndex(l => l.kind === kind); if (index < 0) out.layers.push(layer); else out.layers[index] = layer;
			if (index < 0 && input.layers.length) for (const view of out.views) if (!view.visibleLayers.includes(layer.id)) view.visibleLayers.push(layer.id);
		}
		lastIssues = countryConstraintIssues(out, plan.regenerated);
		if (enclosed) lastIssues.push('the sea of an existing Region is shut in by the land of another existing Region and cannot reach this Country’s sea; move one of them in the placement step of Regenerate country');
		if (missed.length) lastIssues.push('a river of an existing Region does not leave that Region where its own map has it leave');
		// Paint outweighs a recipe minimum it leaves no room for, but only once no candidate meets the whole recipe.
		if (lastIssues.length) { if (drawing && lastIssues.every(paintOutweighs)) waived ??= out; if (attempt < 3 || !waived) continue; out = waived; }
		if (reset) resetPlacements(out, new Set([...given.map(patch => patch.objectId), ...options.locationInputs ?? []])); else reviewWater(out);
		// One geography, two readings: the physical view shows the ground, the political view the Regions and places on plain land.
		if (!input.layers.length) out.views.forEach((view, k) => { view.visibleLayers = out.layers.filter(l => l.kind !== 'climate' && (k !== 1 || l.kind !== 'elevation' && l.kind !== 'terrain')).map(l => l.id); });
		cancel(); validateMap(out); return out;
	}
	throw new Error(`Country V2 constraints could not be satisfied after 4 deterministic candidates: ${lastIssues.join('; ')}. Reduce the constraints or change the seed/detail. No output was committed.`);
}
