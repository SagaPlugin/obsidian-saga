import type { PolygonArea } from './maps-v2-mesh';
import { validateMap, type MapAreas, type MapDocument, type MapFeature, type MapLayer, type MapObject, type MapPoint } from '../maps-model';
import type { Kept } from './maps-country-v2';
import type { GenerationOptions } from './maps-generator';
import type { RegenerationPlan } from '../generation/maps-regeneration';
import { hash, random } from '../maps-primitives';
import { LOCATION_KINDS, cityInteriorWeights, countryCityTargets, regionalCityTargets, placeLocations, settlementSuitability, settlementTargets, type CityPlacementArea, type LocationGround, type LocationKind } from './maps-v2-locations';
import { areaRole, areasLayer, handedAreaIds, regenerateAreas, edgeNeighbours, dropGeneratedFeatures } from './maps-v2-areas';
import { generateForestAreas } from './maps-forest';
import { generateMountainAreas } from './maps-mountain';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { naturalTerritory } from './maps-v2-borders';
import { territorialFootprint, physicalGround, ownLakes } from './maps-v2-domain';
import { influenceCover, influenceGuide, influenceRelief, influenceWater, INFLUENCE_COAST, INFLUENCE_CORRIDOR, INFLUENCE_CORRIDOR_CELLS, INFLUENCE_HIGHLAND, INFLUENCE_LOWLAND, INFLUENCE_RELIEF, INFLUENCE_TERRITORY, INFLUENCE_WATER_GROUND, type DrawnCourse, type DrawnWater, type InfluenceGuide } from '../influence/maps-influence-field';
import { DETAIL_SITES, REGION_V2_DEPENDENCIES, REGION_V2_LAYERS, semanticResolution, v2LayerKey, v2LocationPlacementKey, v2SeedKey, type LocationCounts, type RegionRecipe, type V2Layer, type V2Recipe } from './maps-v2-recipe';
import { featureLabels, irregularMesh, mergeCells, signedArea, inside, type FixedSites, type SimulationMesh, type Checkpoint } from './maps-v2-mesh';
import { anchoredPointIds, connectedLocationIds, type InheritedAnchor, type InheritedGeography } from './maps-continuity';
import { clamp, smoothstep, fbm, relax, reshape, gradient, hops, components, majority, mergeSmall, sampler } from './maps-v2-fields';
import { classifyTerrain, classifyLegacyTerrain, terrainSupported, climateBand, elevationBand, riverClass, terrainAffinity, terrainMinimum, REGION_V2_TERRAIN, TERRAIN_SLOPE, type TerrainCell } from './maps-v2-taxonomy';

import { patchClimate } from './maps-v2-patches';
import { expandedBiomes, refineClimate } from './maps-v2-climate';

export type V2Simulation =
	| { kind: 'domain'; mesh: SimulationMesh; mask: number[]; landform: string; /** Other land beyond this map's authoritative territory, ascending. Context, never owned land or sea. */ outside?: number[] }
	| { kind: 'elevation'; heights: number[]; ridges: MapPoint[][]; /** A linked child, or a map generated around existing child maps, per ridge: the inherited or projected anchor it continues, '' for its own. */ lineage?: string[] }
	| { kind: 'drainage'; filled: number[]; receiver: number[]; accumulation: number[]; order: number[]; lakes: number[][]; /** Indexes of lakes that end their basin's drainage. */ terminal?: number[]; /** The same, per lake. */ lineage?: string[] }
	| { kind: 'rivers'; siteCount: number; paths: number[][]; flow: number[]; /** Strahler order and mouth state per path. */ order?: number[]; mouths?: RiverMouth[]; /** The same, per path. */ lineage?: string[] }
	| { kind: 'climate'; temperature: number[]; moisture: number[] };
/** `frame` is the retained river contract for a dry exit: it also includes an owned border
 * inside the frame. Territorial rings and mesh.boundary distinguish those two boundaries. */
export type RiverMouth = 'sea' | 'frame' | 'basin' | 'confluence';
export type Domain = Extract<V2Simulation, { kind: 'domain' }>;
export type Elevation = Extract<V2Simulation, { kind: 'elevation' }>;
export type Drainage = Extract<V2Simulation, { kind: 'drainage' }>;
export type Rivers = Extract<V2Simulation, { kind: 'rivers' }>;
export type Climate = Extract<V2Simulation, { kind: 'climate' }>;
const SITES = DETAIL_SITES;
const count = (range: { min: number; max: number }, rng: () => number) => range.min + Math.floor(rng() * (range.max - range.min + 1));
export const aspectOf = (recipe: V2Recipe) => recipe.extent.widthKm / recipe.extent.heightKm;
/** Mean site spacing in map heights: converts hop counts into physical-aspect distance at any detail. */
export const spacingOf = (cells: number, aspect: number) => Math.sqrt(aspect / cells);
function segmentDistance(p: MapPoint, a: MapPoint, b: MapPoint): number {
	const dx = b[0] - a[0], dy = b[1] - a[1], t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1));
	return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
export function lineDistance(p: MapPoint, line: MapPoint[]): number { return Math.min(...line.slice(1).map((b, i) => segmentDistance(p, line[i]!, b))); }
/** Total runoff leaving the land; a cell's share of it is its drainage magnitude. */
export function runoff(mask: readonly number[], water: Drainage): number {
	return water.accumulation.reduce((sum, a, i) => sum + (mask[i]! > 0 && (water.receiver[i]! < 0 || mask[water.receiver[i]!]! <= 0) ? a : 0), 0);
}

/** Open water: every cell that is not land, except the ground beyond a linked child's footprint. */
export function seaOf(d: Domain): boolean[] { const outside = new Set(d.outside ?? []); return d.mask.map((v, i) => v <= 0 && !outside.has(i)); }
function inheritedField(held: InheritedGeography, type: string, aspect: number): ReturnType<typeof sampler> | null {
	const g = held.anchors.find(anchor => anchor.ref.type === type)?.geometry; return g?.shape === 'field' ? sampler(g.samples, aspect) : null;
}
const inheritedOf = (held: InheritedGeography, type: string): InheritedAnchor[] => held.anchors.filter(anchor => anchor.ref.type === type);
const within = (held: InheritedGeography, p: MapPoint) => held.footprint.some(area => inside(p, area.outer) && !area.holes.some(hole => inside(p, hole)));
/** The cell of `allowed` whose site is nearest to a point, in physical-aspect space. */
export function nearestCell(mesh: SimulationMesh, aspect: number, p: MapPoint, allowed: readonly boolean[]): number {
	let best = -1, value = Infinity;
	mesh.sites.forEach(([x, y], i) => { if (!allowed[i]) return; const v = ((x - p[0]) * aspect) ** 2 + (y - p[1]) ** 2; if (v < value) { value = v; best = i; } });
	return best;
}
/** Where water leaves a linked child's simulation: the frame, the sea, and the cell just beyond the footprint at each point
 * where an inherited river leaves it. The other ground beyond the footprint carries the parent's relief and is drained
 * through like land, so water crosses the footprint edge where the terrain takes it and not everywhere at once. */
function inheritedRoots(mesh: SimulationMesh, mask: readonly number[], outside: readonly number[] | undefined, held: InheritedGeography, aspect: number,
	/** A City only: its frame is its ground, so a river of its Region enters at the frame itself. The cell it enters by is no outlet: it drains inward. */ through = false): { roots: boolean[]; outlets: number[]; entering: Set<number> } {
	const beyond = new Set(outside ?? []), open = mask.map((_, i) => beyond.has(i)), land = through ? mask.map(v => v > 0) : [];
	const entering = new Set(through ? inheritedOf(held, 'river').flatMap(river => (river.crossings ?? []).flatMap(crossing => { const cell = crossing.entering ? nearestCell(mesh, aspect, crossing.point, land) : -1; return cell >= 0 ? [cell] : []; })) : []);
	const outlets = [...new Set(inheritedOf(held, 'river').flatMap(river => (river.crossings ?? []).flatMap(crossing => { const cell = crossing.entering ? -1 : nearestCell(mesh, aspect, crossing.point, open); return cell >= 0 ? [cell] : []; })))];
	const leaving = new Set(outlets);
	return { roots: mask.map((v, i) => !entering.has(i) && (mesh.boundary[i]! || v <= 0 && !beyond.has(i) || leaving.has(i))), outlets, entering };
}
/** A linked child's domain. Its land is exactly the cells whose sites lie inside the inherited footprint: the footprint
 * is the mask, whatever the mesh, the detail or the seed. Beyond it the parent decides: its sea stays sea, so a coast
 * of the parent is a coast here, and its other land is `outside`, ground this map neither owns nor shows. */
export async function inheritedDomain(recipe: V2Recipe, held: InheritedGeography, key: string, checkpoint: Checkpoint, fixed?: FixedSites): Promise<Domain> {
	const aspect = aspectOf(recipe), mesh = await irregularMesh(key, SITES[recipe.detail], aspect, checkpoint, fixed), ground = inheritedField(held, 'land', aspect), outside: number[] = [];
	const mask = mesh.sites.map((p, i) => { if (within(held, p)) return 1; if (ground && ground.nearest(p) <= 0) return -.3; outside.push(i); return -1; });
	if (!mask.some(v => v > 0)) throw new Error('The inherited footprint is smaller than one cell at this detail. Choose a finer detail preset.');
	await checkpoint(); return { kind: 'domain', mesh, mask, landform: 'inherited', ...(outside.length ? { outside } : {}) };
}
/** An author's polygon fixes territory only. Every physical field is generated locally;
 * unlike inheritedDomain this reads no parent fields, anchors, latitude or imagery. */
export async function polygonDomain(recipe: V2Recipe, polygons: readonly PolygonArea[], key: string, checkpoint: Checkpoint, given?: FrameGround): Promise<Domain> {
 const local=await domain(recipe,key,checkpoint,given),mesh=local.mesh,aspect=aspectOf(recipe),outside:number[]=[];
 const gap=(p:MapPoint,a:MapPoint,b:MapPoint)=>{const x=(b[0]-a[0])*aspect,y=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*aspect*x+(p[1]-a[1])*y)/(x*x+y*y||1)));return Math.hypot((p[0]-a[0]-(b[0]-a[0])*t)*aspect,p[1]-a[1]-y*t);};
 const margin=.02*Math.min(aspect,1),mask=mesh.sites.map((point,i)=>{
  const part=polygons.find(p=>inside(point,p.outer)&&!p.holes.some(h=>inside(point,h)));
  if(!part){outside.push(i);return -1;}
  if(local.landform==='island'){let distance=Infinity;for(const ring of [part.outer,...part.holes])for(let k=0;k<ring.length;k++)distance=Math.min(distance,gap(point,ring[k]!,ring[(k+1)%ring.length]!));return distance>margin?1:-.3;}
  return local.landform==='landlocked'?1:local.mask[i]!;
 });
 if(!mask.some(v=>v>0))throw new Error('The chosen landform leaves no usable land inside this territory. Change landform or coast direction.');
 const excluded=new Set(outside);if(local.landform!=='landlocked'&&!mask.some((v,i)=>v<=0&&!excluded.has(i)))throw new Error('The chosen coastline does not cross this territory. Change coast direction or choose Island.');
 await checkpoint();return {kind:'domain',mesh,mask,landform:'authored',outside};
}
/** What a frame's ground is given beforehand: sites its mesh must hold, and a coast that passes through `through`
 * (normalized) with its land on the side `angle` (radians) points to, in place of the recipe's coast direction. */
export interface FrameGround { fixed?: FixedSites; shore?: { angle: number; through: MapPoint }; /** Earlier inland child frames: fit the continuous coast around these cells before protecting their ground. */ inland?: readonly number[]; /** A drawing's steer on the coast field at a point, before the coast's cleanup; positive towards land. */ bias?: (p: MapPoint) => number; }
/** The stage functions below are the physical pipeline every V2 scale runs; each scale's orchestration decides what they
 * are given and what is made of their result (`generateRegionV2` here, `maps-country-v2.ts`, `maps-continent-v2.ts`). */
export async function domain(recipe: V2Recipe, key: string, checkpoint: Checkpoint, given?: FrameGround): Promise<Domain> {
	const aspect = aspectOf(recipe), mesh = await irregularMesh(key, SITES[recipe.detail], aspect, checkpoint, given?.fixed);
	const rng = random(key), landform = recipe.constraints.landform === 'unconstrained' ? ['landlocked', 'coastal', 'island'][Math.floor(rng() * 3)]! : recipe.constraints.landform;
	if (landform === 'landlocked') return { kind: 'domain', mesh, mask: mesh.sites.map(() => 1), landform };
	// Region-scale shape first (bays, headlands, lobes), shoreline detail second; one warped field keeps them coherent.
	const broad = fbm(key + ':coast', 3, 1.3), fine = fbm(key + ':shore', 3, 5), warp = fbm(key + ':warp', 2, 1.2);
	const angle = given?.shore ? given.shore.angle : recipe.preferences.coastDirection / 180 * Math.PI, span = aspect * Math.abs(Math.cos(angle)) + Math.abs(Math.sin(angle));
	const shapeAt = (x: number, y: number) => { const px = x * aspect, wx = px + warp(px, y) * .16, wy = y + warp(px + 31.7, y - 12.3) * .16; return broad(wx, wy) * .5 + fine(wx, wy) * .1; };
	const lean = (x: number, y: number) => ((x - .5) * aspect * Math.cos(angle) + (y - .5) * Math.sin(angle)) / span;
	// How far inland the coast lies; a given shore puts it through its point.
	const offset = given?.shore ? -(lean(given.shore.through[0], given.shore.through[1]) + shapeAt(given.shore.through[0], given.shore.through[1]) * .85) : .12;
	// A drawing's steer, inside the range an accepted mask may hold.
	const steered = (v: number, x: number, y: number) => given?.bias ? Math.max(-2, Math.min(2, v + given.bias([x, y]))) : v;
	const mask = mesh.sites.map(([x, y], i) => {
		const shape = shapeAt(x, y);
		if (landform === 'island') { const r = Math.hypot(x - .5, y - .5) * 2; return mesh.boundary[i] ? -.1 : steered(Math.min(.94 - r, .6 - r + shape * 1.5), x, y); }
		return steered(lean(x, y) + offset + shape * .85, x, y);
	});
	if (given?.inland?.length && !given.shore) {
		// Move the continuous coast seaward, retaining its direction, bays and headlands. Stamping a child rectangle
		// onto sea would invent a straight-sided island or peninsula. Two surrounding cells keep its inland context inland.
		const held = new Set(given.inland), beside = hops(mesh.neighbours, mask.map((_, i) => held.has(i)));
		let shift = 0;
		for (let i = 0; i < mask.length; i++) if (beside[i]! <= 2 && (landform !== 'island' || !mesh.boundary[i])) shift = Math.max(shift, .025 - mask[i]!);
		if (shift > 0) for (let i = 0; i < mask.length; i++) if (landform !== 'island' || !mesh.boundary[i]) mask[i] = mask[i]! + shift;
	}
	// Ocean is the water reaching the map edge: enclosed pockets return to land for hydrology to resolve, and land specks sink.
	for (const group of components(mesh.neighbours, mask.map(v => v <= 0 ? 'water' : ''))) if (!group.some(i => mesh.boundary[i])) for (const i of group) mask[i] = .02;
	const minimum = Math.max(3, Math.round(mask.length * .004));
	for (const group of components(mesh.neighbours, mask.map(v => v > 0 ? 'land' : ''))) if (group.length < minimum) for (const i of group) mask[i] = -.02;
	await checkpoint(); return { kind: 'domain', mesh, mask, landform };
}
/** Priority-flood: an acyclic receiver tree through filled depressions/flats.
 * Boundary outlets and ocean are roots; the flood visitation order is the drainage tie-break.
 * `forced` names, per cell, the one neighbour it may drain to (or -1): such a cell waits for that neighbour, so a course that
 * is given is the drainage there whatever the relief beside it, and the tree stays acyclic and filled downstream. */
export async function flood(mesh: SimulationMesh, mask: number[], heights: number[], checkpoint: Checkpoint, roots?: readonly boolean[], forced?: readonly number[], /** Inherited courses are the parent's, sampled on this map's coarser cells: where they close around ground, it drains out past them. An importer leaves this off, and reads what stays unreached as a loop in its source. */ releaseClosed = false): Promise<{ filled: number[]; receiver: number[]; order: number[] }> {
	const filled = [...heights], receiver = heights.map(() => -1), visited = heights.map(() => false), order: number[] = [], heap: number[] = [];
	const less = (a: number, b: number) => filled[a]! < filled[b]! || filled[a] === filled[b] && a < b;
	const push = (v: number) => { let i = heap.length; heap.push(v); while (i > 0) { const p = (i - 1) >> 1; if (!less(v, heap[p]!)) break; heap[i] = heap[p]!; i = p; } heap[i] = v; };
	const pop = () => { const first = heap[0]!, last = heap.pop()!; if (heap.length) { let i = 0; while (i * 2 + 1 < heap.length) { let j = i * 2 + 1; if (j + 1 < heap.length && less(heap[j + 1]!, heap[j]!)) j++; if (!less(heap[j]!, last)) break; heap[i] = heap[j]!; i = j; } heap[i] = last; } return first; };
	for (let i = 0; i < heights.length; i++) if (roots ? roots[i] : mesh.boundary[i] || mask[i]! <= 0) { visited[i] = true; push(i); }
	for (;;) {
		while (heap.length) {
			const i = pop(); order.push(i);
			for (const j of mesh.neighbours[i]!) if (!visited[j] && (!forced || forced[j]! < 0 || forced[j] === i)) { visited[j] = true; filled[j] = Math.max(heights[j]!, filled[i]!); receiver[j] = i; push(j); }
			if (order.length % 128 === 0) await checkpoint();
		}
		if (order.length === heights.length || !releaseClosed) break;
		const j = heights.findIndex((_, cell) => !visited[cell] && mesh.neighbours[cell]!.some(i => visited[i]!)); if (j < 0) break;
		const out = mesh.neighbours[j]!.filter(i => visited[i]!).reduce((a, b) => less(b, a) ? b : a); visited[j] = true; filled[j] = Math.max(heights[j]!, filled[out]!); receiver[j] = out; push(j);
	}
	return { filled, receiver, order };
}
/** The land cells a line runs through, in the order it meets them: the line is sampled at half the mean cell spacing. */
export function courseCells(mesh: SimulationMesh, aspect: number, land: readonly boolean[], line: readonly MapPoint[]): number[] {
	const chain: number[] = [], step = spacingOf(mesh.sites.length, aspect) / 2;
	line.slice(1).forEach((b, k) => { const a = line[k]!, pieces = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * aspect, b[1] - a[1]) / step));
		for (let s = k ? 1 : 0; s <= pieces; s++) { const i = nearestCell(mesh, aspect, [a[0] + (b[0] - a[0]) * s / pieces, a[1] + (b[1] - a[1]) * s / pieces], land); if (i >= 0 && !chain.includes(i)) chain.push(i); } });
	return chain;
}
/** Join sampled course cells through the accepted mesh, retaining tight meanders without
 * skipping a narrow intervening cell. Shared by inherited and protected river constraints. */
export function courseBuilder(mesh: SimulationMesh, allowed: ReadonlySet<number>): { chain: number[]; used: Set<number>; add: (cell: number) => void } {
	const near = mesh.neighbours, chain: number[] = [], used = new Set<number>();
	const way = (keep: number, cell: number): number[] | null => {
		const last = chain[keep - 1]!; if (near[last]!.includes(cell)) return [cell];
		const held = new Set(chain.slice(0, keep)), from = new Map<number, number>([[last, -1]]), queue = [last];
		for (let k = 0; k < queue.length && !from.has(cell); k++) for (const j of near[queue[k]!]!) if (allowed.has(j) && !held.has(j) && !from.has(j)) { from.set(j, queue[k]!); queue.push(j); }
		if (!from.has(cell)) return null;
		const out: number[] = []; for (let at = cell; at !== last; at = from.get(at)!) out.unshift(at); return out;
	};
	const add = (cell: number): void => {
		if (used.has(cell)) return; if (!chain.length) { chain.push(cell); used.add(cell); return; }
		let best: { keep: number; path: number[] } | undefined;
		for (let keep = chain.length; keep > 0 && (!best || chain.length - keep < 4); keep--) {
			const path = way(keep, cell); if (path && (!best || path.length + chain.length - keep < best.path.length + chain.length - best.keep)) best = { keep, path };
		}
		if (!best) return;
		for (const dropped of chain.splice(best.keep)) used.delete(dropped); for (const i of best.path) { chain.push(i); used.add(i); }
	};
	return { chain, used, add };
}
/** Lowers the cells along a line so that they lie below the ground beside them and fall all the way down: the drainage
 * computed afterwards then follows that line whatever the mesh or the seed. `outlets` are cells beyond the land that the
 * course leaves through; one next to its last cell is put below it, so the course does not back up at the edge. */
export function carveCourse(mesh: SimulationMesh, aspect: number, heights: number[], land: readonly boolean[], beyond: ReadonlySet<number>, line: readonly MapPoint[], outlets: readonly number[]): number[] {
	const near = mesh.neighbours, chain = courseCells(mesh, aspect, land, line);
	lowerCourse(mesh, heights, land, beyond, chain, .013, .012);
	const last = chain[chain.length - 1]; if (last !== undefined) for (const j of near[last]!) if (outlets.includes(j)) heights[j] = Math.min(heights[j]!, heights[last]! - 1e-5);
	return chain;
}
/** The cells of a course lie below the ground beside them and, unless it only asks for a valley, fall all the way down it, never below the floors given. */
export function lowerCourse(mesh: SimulationMesh, heights: number[], land: readonly boolean[], beyond: ReadonlySet<number>, chain: readonly number[], beside: number, end: number, falls = true): void {
	const near = mesh.neighbours, member = new Set(chain);
	for (const i of chain) { const banks = near[i]!.filter(j => (land[j] || beyond.has(j)) && !member.has(j)); if (banks.length) heights[i] = Math.min(heights[i]!, Math.max(beside, Math.min(...banks.map(j => heights[j]!)) - .004)); }
	if (falls) for (let k = 1; k < chain.length; k++) heights[chain[k]!] = Math.max(end + (chain.length - k) * 1e-6, Math.min(heights[chain[k]!]!, heights[chain[k - 1]!]! - 1e-5));
}
/** A painted lake is ground lowered inside a held rim: its lowest rim cell is its real outlet, and flood then fills it to exactly that level.
 * Ground the lake surrounds can't be an outlet, so it plays no part in that level: it stands clear of the water as an island, rising to its middle. `others` are the drawing's other lakes, which keep their own ground. */
function holdLake(mesh: SimulationMesh, heights: number[], lake: readonly number[], others: ReadonlySet<number>): void {
	const member = new Set(lake), open = mesh.boundary.map((edge, i) => edge && !member.has(i)), reach = open.flatMap((v, i) => v ? [i] : []);
	for (let k = 0; k < reach.length; k++) for (const j of mesh.neighbours[reach[k]!]!) if (!open[j] && !member.has(j)) { open[j] = true; reach.push(j); }
	const rim = [...new Set(lake.flatMap(i => mesh.neighbours[i]!))].filter(j => !member.has(j)), outer = rim.filter(j => open[j]), level = Math.max(.035, Math.min(...(outer.length ? outer : rim).map(j => heights[j]!)));
	for (const j of outer) heights[j] = Math.max(heights[j]!, level);
	const islands = heights.flatMap((_, i) => !member.has(i) && !others.has(i) && !open[i] ? [i] : []);
	if (islands.length) { const shore = hops(mesh.neighbours, heights.map((_, i) => member.has(i))); for (const i of islands) heights[i] = Math.max(heights[i]!, level + .012 + .012 * Math.min(4, shore[i]! - 1)); }
	const inward = hops(mesh.neighbours, heights.map((_, i) => !member.has(i)));
	for (const i of lake) heights[i] = Math.max(.012, Math.min(heights[i]!, level - .02 - .05 * Math.min(1, (inward[i]! - 1) / 4)));
}
/** A drawing's rivers on the finished relief. Every strength lowers a soft corridor, Firm also cuts a valley along its line and Strong falls all the way down it. The ground chooses which way a line runs,
 * and past its lower end it runs on along the land's own drainage to a real outlet, so it can't back up and turn. */
async function carveDrawnCourses(d: Domain, heights: number[], land: readonly boolean[], courses: readonly DrawnCourse[], checkpoint: Checkpoint): Promise<void> {
	const near = d.mesh.neighbours, carved = new Set<number>(), none = new Set<number>(), meanOf = (cells: readonly number[]) => cells.reduce((sum, i) => sum + heights[i]!, 0) / cells.length;
	for (const course of courses) {
		const on = new Set(course.cells), distance = hops(near, heights.map((_, i) => on.has(i)));
		for (let i = 0; i < heights.length; i++) if (land[i] && distance[i]! <= INFLUENCE_CORRIDOR_CELLS) heights[i] = Math.max(.012, heights[i]! - INFLUENCE_CORRIDOR * course.weight * Math.exp(-((distance[i]! / (INFLUENCE_CORRIDOR_CELLS / 2)) ** 2)));
		if (course.weight <= .6) continue;
		if (course.weight <= .9) { lowerCourse(d.mesh, heights, land, none, course.cells, .013, .012, false); continue; }
		const ends = Math.max(1, Math.min(3, course.cells.length >> 1)), head = course.cells.slice(0, ends), tail = course.cells.slice(-ends), seaward = (cells: readonly number[]) => cells.some(i => near[i]!.some(j => !land[j]));
		const flip = !course.joins && (seaward(head) !== seaward(tail) ? seaward(head) : meanOf(head) < meanOf(tail)), chain = flip ? [...course.cells].reverse() : [...course.cells];
		const member = new Set(chain), outlet = chain[chain.length - 1], walled = heights.map((h, i) => member.has(i) && i !== outlet ? 2 : h), { receiver } = await flood(d.mesh, d.mask, walled, checkpoint);
		let floor = .012; for (let at = chain[chain.length - 1]!; ;) { const next = receiver[at]!; if (next < 0 || !land[next] || member.has(next)) break; if (carved.has(next)) { floor = heights[next]! + 1e-4; break; } chain.push(next); member.add(next); at = next; }
		lowerCourse(d.mesh, heights, land, none, chain, floor + .001, floor);
		for (const i of chain) carved.add(i);
		await checkpoint();
	}
}
/** Highlands and Lowlands drawn towards their bands, as firmly as they were painted. */
export function drawnHeights(heights: readonly number[], relief: readonly number[], land: readonly boolean[]): number[] {
	return heights.map((h, i) => { const r = relief[i]!; return !land[i] || !r ? h : r > 0 ? h + (Math.max(h, INFLUENCE_HIGHLAND) - h) * r : h + (Math.min(h, INFLUENCE_LOWLAND) - h) * -r; });
}
/** A drawing's Water on finished relief: nothing may change heights after this, or a lake's rim would breach. */
export async function applyDrawnWater(d: Domain, heights: number[], land: readonly boolean[], water: DrawnWater, checkpoint: Checkpoint): Promise<void> {
	await carveDrawnCourses(d, heights, land, water.courses, checkpoint); const painted = new Set(water.lakes.flat()); for (const lake of water.lakes) holdLake(d.mesh, heights, lake, painted);
}
/** Crest lines a map's relief is given beside the ranges it makes itself, in map coordinates and in this order: the spines
 * of child maps that existed first. An end marked in `extend` runs on into this map's own ground; `avoid` (a point in
 * physical-aspect space) is ground the map's own ranges and the extensions keep out of. */
export interface FixedRelief { spines: { points: MapPoint[]; extend: [boolean, boolean]; /** A painted range's height against a full one; absent is full. */ strength?: number }[]; avoid: (p: MapPoint) => boolean;
	/** How wide a range is against the map, where the map is far larger than its ranges (a World): 1, or absent, is a range as every other scale has it. */ scale?: number;
	/** A drawing's asks: how many of the recipe's own ranges its spines stand for, the broad rise or fall of each cell (-1 to 1), how much each cell is painted mountain (0 to 1), the least share of the land that is mountainous, and its Water, made on the finished relief. */ claims?: number; relief?: readonly number[]; massif?: readonly number[]; share?: number; water?: DrawnWater;
	/** A standalone settlement's bearing water runs toward (radians, frame coordinates): inland ground leans down that way instead of a random way. */ downhill?: number; }
/** Structured relief: continental rise from the coast, broad swells, regional hill country and
 * explicit ridge systems, then drainage-driven valley carving so rivers have terrain to follow. */
export async function elevation(d: Domain, recipe: V2Recipe, key: string, checkpoint: Checkpoint, held?: InheritedGeography, fixed?: FixedRelief): Promise<Elevation> {
	const rng = random(key), aspect = aspectOf(recipe), n = d.mask.length, land = d.mask.map(v => v > 0), near = d.mesh.neighbours;
	if (!land.some(Boolean)) throw new Error('No usable land for elevation.');
	const points = d.mesh.sites.map(([x, y]): MapPoint => [x * aspect, y]), coast = hops(near, seaOf(d)).map(v => v * spacingOf(n, aspect));
	const rugged = recipe.preferences.ruggedness, coverage = recipe.preferences.mountainCoverage;
	const locator = cellLocator(d.mesh, aspect), nearest = (p: MapPoint) => locator.at([p[0] / aspect, p[1]]);
	// The accepted coast is also the surviving trace of the large-scale landform skeleton.
	// Smooth its inland distance before taking tangents: small bays must not steer whole ranges.
	const spacing = spacingOf(n, aspect), coastField = relax(near, coast.map(v => Number.isFinite(v) ? v : 1), land, .65, 4);
	const coastSlope = gradient(points, near, coastField), structural = fbm(key + ':structure', 2, 1.2);
	// A linked child's ranges are the parent's: its inherited crests are the spines, and the crest network below adds the spurs.
	const crestsHeld = held ? inheritedOf(held, 'ridge') : [], spine = (anchor: InheritedAnchor) => anchor.geometry.shape === 'line' ? anchor.geometry.points.map(([x, y]): MapPoint => [x * aspect, y]) : [];
	const lines: MapPoint[][] = crestsHeld.map(spine).filter(line => line.length >= 2), desired = held ? 0 : count(recipe.constraints.mountainRanges, rng);
	const given = (fixed?.spines ?? []).filter(item => item.points.length >= 2), own = lines.length + given.length, kept = (p: MapPoint) => !!fixed && fixed.avoid(p);
	for (const item of given) lines.push(item.points.map(([x, y]): MapPoint => [x * aspect, y]));
	for (let r = 0; r < (fixed?.claims === undefined ? desired : Math.max(desired - fixed.claims, recipe.constraints.mountainRanges.min - given.length)); r++) {
		// Coastal compression or an interior suture/uplift, never a scatter of independent peaks.
		const coastal = coast.some(v => Number.isFinite(v)) && rng() < .55, depth = Math.max(spacing * 3, .09);
		const score = (i: number) => (coastal ? -.8 * Math.abs(coastField[i]! - depth) : Math.min(coast[i]!, .3))
			+ structural(points[i]![0], points[i]![1]) * .12 - Math.hypot(points[i]![0] - aspect / 2, points[i]![1] - .5) * .12
			+ (lines.length ? Math.min(.3, ...lines.map(line => lineDistance(points[i]!, line))) : 0);
		const candidates = land.flatMap((v, i) => v && !kept(points[i]!) ? [{ i, score: score(i) }] : []).sort((a, b) => b.score - a.score || a.i - b.i);
		if (!candidates.length) break;
		const site = candidates[Math.floor(rng() * Math.max(1, candidates.length * .08))]!.i, centre = points[site]!;
		const preferred = recipe.preferences.ridgeDirection / 180 * Math.PI, tangent = Math.atan2(coastSlope.y[site]!, coastSlope.x[site]!) + Math.PI / 2;
		const base = (coastal && coastSlope.slope[site]! > .01 ? tangent + Math.sin(2 * (preferred - tangent)) * .2 : preferred) + (rng() - .5) * .5;
		const step = (.3 + coverage * .5) / 14, line: MapPoint[] = [centre];
		for (const turn of [0, Math.PI]) {
			let heading = base + turn, at = centre;
			for (let k = 0; k < 7; k++) {
				heading += (rng() - .5) * .55; const next: MapPoint = [at[0] + Math.cos(heading) * step, at[1] + Math.sin(heading) * step];
				if (next[0] < 0 || next[0] > aspect || next[1] < 0 || next[1] > 1 || !land[nearest(next)] || kept(next)) break;
				if (turn) line.unshift(next); else line.push(next); at = next;
			}
		}
		if (line.length < 2) line.push([clamp(centre[0] + Math.cos(base) * step, 0, aspect), clamp(centre[1] + Math.sin(base) * step)]);
		lines.push(line); await checkpoint();
	}
	// A City refines its Region's ground at the finest structural scale; its own map height is only a few kilometres.
	const world = recipe.scale === 'world', city = recipe.scale === 'city', local = recipe.scale === 'region' || city, km = recipe.extent.heightKm;
	// No octave represents a wavelength below two cells or the scale's meaningful footprint.
	const minimumKm = city ? .1 : local ? 2 : recipe.scale === 'country' ? 12 : world ? 350 : 70;
	const frequency = Math.min(world ? 3 : local ? 13 : 8, 1 / (spacing * 4), km / minimumKm / 2);
	const broad = fbm(key + ':broad', 3, 1.3), hills = fbm(key + ':hills', 2, Math.min(4.2, frequency / 2)), cover = fbm(key + ':cover', 2, 1.7), peaks = fbm(key + ':peaks', 2, frequency / 2), jag = fbm(key + ':jag', 2, frequency / 2), warp = fbm(key + ':warp', 2, 1.5);
	// A range is never narrower than the mesh can express, so draft detail still raises real crests.
	const narrow = fixed?.scale ?? 1, width = Math.max((.028 + coverage * .075) * narrow, spacing * 1.15, minimumKm / km / 2), drawnTilt = rng() * Math.PI * 2, tilt = fixed?.downhill === undefined ? drawnTilt : fixed.downhill + Math.PI;
	// A range is a crest network, not a band: each spine may fork, throws spurs to both sides and those throw smaller ones.
	// Every crest is a tent that falls away from its line and descends towards its tip, so the ground between two spurs is
	// a valley that opens outwards. Crests thinner than the mesh can express are not drawn, so coarse detail keeps fewer.
	type CrestProfile = 'ridge' | 'plateau' | 'dome' | 'massif';
	interface Crest { a: MapPoint; b: MapPoint; from: number; to: number; width: number; profile: CrestProfile; seaward: number; }
	const crests: Crest[] = [], onLand = (p: MapPoint) => p[0] >= 0 && p[0] <= aspect && p[1] >= 0 && p[1] <= 1 && land[nearest(p)]! && !kept(p);
	const crest = (path: MapPoint[], from: number, to: number, reach: number, profile: CrestProfile = 'ridge') => path.slice(1).forEach((b, k) => {
		const a = path[k]!, site = nearest(a), cross = (b[0] - a[0]) * coastSlope.y[site]! - (b[1] - a[1]) * coastSlope.x[site]!;
		crests.push({ a, b, from: from + (to - from) * k / (path.length - 1), to: from + (to - from) * (k + 1) / (path.length - 1), width: reach, profile, seaward: coast[site]! < .22 ? -Math.sign(cross) : 0 });
	});
	const wander = (start: MapPoint, heading: number, length: number, steps: number, turn: number): MapPoint[] => {
		const path = [start]; let at = start;
		for (let k = 0; k < steps; k++) { heading += (rng() - .5) * turn; const next: MapPoint = [at[0] + Math.cos(heading) * length / steps, at[1] + Math.sin(heading) * length / steps]; if (!onLand(next)) break; path.push(next); at = next; }
		return path;
	};
	/** Spurs leave a crest alternately to either side, longest at its middle; `depth` 1 spurs carry their own. */
	const spurs = (path: MapPoint[], heightAt: (k: number) => number, reach: number, depth: number) => {
		let gap = Math.max(reach * (1.1 + rng() * .5), spacing * 3), travelled = gap * rng(), side = rng() < .5 ? 1 : -1;
		for (let k = 1; k < path.length; k++) {
			const a = path[k - 1]!, b = path[k]!, along = Math.atan2(b[1] - a[1], b[0] - a[0]), piece = Math.hypot(b[0] - a[0], b[1] - a[1]);
			for (travelled += piece; travelled >= gap; travelled -= gap, gap = Math.max(reach * (.9 + rng()), spacing * 3), side = rng() < .8 ? -side : side) {
				const t = 1 - (travelled - gap) / piece, start: MapPoint = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], middle = Math.sin(Math.PI * (k - 1 + t) / (path.length - 1));
				const length = reach * (2 + rng() * 4) * (.6 + rugged * .8) * (.45 + .55 * middle), height = heightAt(k - 1 + t) * (.7 + rng() * .2);
				if (length < Math.max(spacing * 2.5, minimumKm / km)) continue;
				const spur = wander(start, along + side * (Math.PI / 6 + rng() * Math.PI / 6), length, Math.max(2, Math.min(5, Math.round(length / (spacing * 2.5)))), .35);
				if (spur.length < 2) continue;
				crest(spur, height, height * .35, Math.max(reach * (depth ? .4 : .55), spacing * 1.6));
				if (!depth && local) spurs(spur, j => height * (1 - .65 * j / (spur.length - 1)), reach * .5, 1);
			}
		}
	};
	// A given spine that reaches the edge of its own map runs on into this one, as one range: straight on until it has left
	// the ground it was given on, then wandering like any range, and never into other given ground.
	given.forEach((item, k) => { const line = lines[own - given.length + k]!;
		for (const end of [1, 0] as const) { if (!item.extend[end]) continue;
			const tip = end ? line[line.length - 1]! : line[0]!, before = end ? line[line.length - 2]! : line[1]!, pace = (.3 + coverage * .5) / 14, run: MapPoint[] = [];
			let heading = Math.atan2(tip[1] - before[1], tip[0] - before[0]), at = tip;
			for (let step = 0; step < 12 && run.length < 5; step++) {
				if (run.length) heading += (rng() - .5) * .5;
				const next: MapPoint = [at[0] + Math.cos(heading) * pace, at[1] + Math.sin(heading) * pace];
				if (next[0] < 0 || next[0] > aspect || next[1] < 0 || next[1] > 1 || !land[nearest(next)]) break;
				if (kept(next)) { if (run.length) break; } else run.push(next);
				at = next;
			}
			if (end) line.push(...run); else line.unshift(...run.reverse()); } });
	for (const [index, line] of lines.entries()) {
		// Archetypes vary a single structural network. Only its dominant axis is persisted;
		// subordinate crests stay in the height field and never leak upward as extra ranges.
		const inherited = index < crestsHeld.length, draw = rng(), painted = given[index - crestsHeld.length]?.strength ?? 1;
		const form = inherited ? 'range' : rugged > .75 ? draw < .45 ? 'branching' : draw < .7 ? 'massif' : 'cordillera'
			: draw < .3 ? 'range' : draw < .45 ? 'branching' : draw < .6 ? 'massif' : draw < .73 ? 'plateau' : draw < .82 ? 'dome' : draw < .93 ? 'cordillera' : 'flanked';
		const plateau = form === 'plateau' || form === 'flanked', wide = plateau || form === 'cordillera' || form === 'massif';
		const reach = width * (wide ? 1.65 : form === 'dome' ? 1.5 : 1.15), phase = rng() * Math.PI * 2;
		const spine = (j: number) => {
			const t = j / (line.length - 1), p = line[Math.min(line.length - 1, Math.round(j))]!;
			const continuing = inherited || Math.min(p[0], aspect - p[0], p[1], 1 - p[1]) < spacing * 2;
			return (continuing ? .8 : .28 + .72 * Math.sin(Math.PI * t) ** .5) * (plateau ? .83 : 1) * painted;
		};
		line.slice(1).forEach((b, k) => {
			const t = (k + .5) / (line.length - 1), taper = inherited ? 1 : .5 + .5 * Math.sin(Math.PI * t);
			crest([line[k]!, b], spine(k), spine(k + 1), reach * taper * (.85 + .2 * Math.sin(t * 7 + phase)), plateau ? 'plateau' : form === 'dome' ? 'dome' : form === 'massif' ? 'massif' : 'ridge');
		});
		if (!world && !plateau && form !== 'dome') spurs(line, spine, width, 0);
		// Broad belts split only when their physical footprint AND the mesh can separate axes.
		// The scale caps the complexity; World keeps one envelope even on an Ultra mesh.
		const chains = world || !wide ? 0 : Math.min(local ? 4 : recipe.scale === 'country' ? 3 : 2,
			Math.floor(reach * 2 / Math.max(spacing * 3, minimumKm / km)));
		for (let chain = 0; chain < chains; chain++) {
			const side = chain % 2 ? 1 : -1, offset = reach * (.45 + .22 * Math.floor(chain / 2)) * side;
			let path: MapPoint[] = [];
			const flush = () => { if (path.length > 1) { crest(path, .7, .3, Math.max(spacing * 1.2, width * .7)); if (local) spurs(path, () => .55, width * .5, 1); } path = []; };
			for (let k = 0; k < line.length; k++) {
				const a = line[Math.max(0, k - 1)]!, b = line[Math.min(line.length - 1, k + 1)]!, length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
				const at = line[k]!, bend = offset * (.7 + .3 * Math.sin(k / (line.length - 1) * Math.PI));
				const p: MapPoint = [at[0] - (b[1] - a[1]) / length * bend, at[1] + (b[0] - a[0]) / length * bend];
				if (onLand(p)) path.push(p); else flush();
			}
			flush();
		}
		if (!world && line.length >= 5 && (form === 'branching' || form === 'massif' || rng() < .35 + rugged * .4)) {
			// A fork leaves the spine at a shallow angle and is a lesser range of its own.
			const k = 1 + Math.floor(rng() * (line.length - 2)), a = line[k - 1]!, b = line[k]!, heading = Math.atan2(b[1] - a[1], b[0] - a[0]) + (rng() < .5 ? 1 : -1) * (Math.PI / 6 + rng() * Math.PI / 6) + (rng() < .5 ? Math.PI : 0);
			const fork = wander(b, heading, lineDistance(line[0]!, [line[line.length - 1]!, line[line.length - 1]!]) * (.35 + rng() * .35), 5, .5);
			if (fork.length >= 3) { const top = spine(k) * .9, at = (j: number) => top * (1 - .35 * j / (fork.length - 1)); crest(fork, top, top * .65, width); spurs(fork, at, width * .85, 0); }
		}
		await checkpoint();
	}
	// Operation-local segment bins bound cell work. Nothing survives the generation job.
	const binSize = Math.max(width * 4, spacing * 4), columns = Math.max(1, Math.ceil(aspect / binSize)), rows = Math.max(1, Math.ceil(1 / binSize));
	const bins: Crest[][] = Array.from({ length: columns * rows }, () => []), column = (x: number) => clamp(Math.floor(x / binSize), 0, columns - 1), row = (y: number) => clamp(Math.floor(y / binSize), 0, rows - 1);
	for (const c of crests) {
		const pad = c.width * 4 + width;
		for (let y = row(Math.min(c.a[1], c.b[1]) - pad); y <= row(Math.max(c.a[1], c.b[1]) + pad); y++)
			for (let x = column(Math.min(c.a[0], c.b[0]) - pad); x <= column(Math.max(c.a[0], c.b[0]) + pad); x++) bins[y * columns + x]!.push(c);
	}
	const raw: number[] = [], support: number[] = [];
	for (let i = 0; i < n; i++) {
		if (i % 64 === 0) await checkpoint();
		if (!land[i]) { raw.push(0); support.push(0); continue; }
		const [px, py] = points[i]!;
		const wx = px + warp(px, py) * .12, wy = py + warp(px + 19.1, py + 7.7) * .12, inland = coast[i] === Infinity;
		const base = (inland ? .2 + ((px / aspect - .5) * Math.cos(tilt) + (py - .5) * Math.sin(tilt)) * .14 : .05 + smoothstep(0, .42, coast[i]!) * .2) + (fixed?.relief?.[i] ?? 0) * INFLUENCE_RELIEF;
		const rolling = broad(wx, wy) * (.1 + rugged * .16), hill = hills(wx, wy) * smoothstep(-.15, .25, cover(wx, wy)) * (.03 + rugged * .12);
		// Crests are looked up from a finely warped position, which bends every straight segment into an irregular line.
		const jx = px + jag(px, py) * width * .5, jy = py + jag(px + 7.3, py - 3.9) * width * .5;
		let ridge = 0, foot = 0;
		for (const c of bins[row(py) * columns + column(px)]!) {
			const dx = c.b[0] - c.a[0], dy = c.b[1] - c.a[1], t = clamp(((jx - c.a[0]) * dx + (jy - c.a[1]) * dy) / (dx * dx + dy * dy || 1)), qx = c.a[0] + dx * t, qy = c.a[1] + dy * t, away = Math.hypot(jx - qx, jy - qy);
			if (away >= c.width * 4) continue;
			const strength = c.from + (c.to - c.from) * t;
			foot = Math.max(foot, strength * (1 - smoothstep(c.width, c.width * 4, away)));
			// Peaks and saddles belong to the crest, so they are read at the nearest point on it: a summit is higher and broader, a saddle lower and pinched.
			const summit = c.profile === 'plateau' || c.profile === 'dome' ? .85 : clamp(.8 + peaks(qx, qy) * (world ? .25 : .65), .48, 1.2);
			const oceanFlank = Math.sign(dx * (jy - qy) - dy * (jx - qx)) === c.seaward;
			const reach = c.width * (.75 + .4 * summit) * (c.seaward ? oceanFlank ? .72 : 1.2 : 1);
			if (away < reach) {
				const v = away / reach, profile = c.profile === 'plateau' ? 1 - smoothstep(.58, 1, v) : c.profile === 'dome' ? (1 - v * v) ** 2 : (1 - v) ** 1.15;
				const fracture = c.profile === 'massif' ? .78 + .22 * smoothstep(-.12, .12, jag(jx + 5, jy - 2)) : 1;
				ridge = Math.max(ridge, strength * summit * profile * fracture);
			}
		}
		// Painted Mountains are mountain ground throughout, not only along their spine, with the crest noise's peaks and saddles.
		const painted = fixed?.massif?.[i] ?? 0; if (painted > 0) { foot = Math.max(foot, painted); ridge = Math.max(ridge, painted * clamp(.72 + peaks(jx, jy) * .5, .4, 1.05)); }
		// Ridged noise roughens the flanks; it only ever adds to ground that a crest already raised.
		const mountain = ridge * (.42 + rugged * .14) + foot * (.08 + rugged * .05 + Math.abs(hills(wx, wy)) * .08);
		// Lowland meets the sea gently; ranges may still reach it as cliffs.
		const shore = inland ? 1 : smoothstep(0, .09, coast[i]!);
		raw.push(clamp((base + rolling + hill) * (.3 + .7 * shore) + mountain * (.55 + .45 * shore), .015, 1)); support.push(foot);
	}
	let heights = relax(near, raw, land, .4, 2);
	// Recipe-shaped distribution: ranks keep the simulated relief, while the quantile curve sets how much land is low, upland or
	// mountain. Coverage is the mountainous share of the land; ruggedness lifts the country below the ranges from a low plain
	// with a short foothill ramp towards rolling upland that climbs steadily to the mountain front.
	const landCount = land.filter(Boolean).length, share = lines.length ? clamp(Math.max(.04 + coverage * .42, fixed?.share ?? 0), Math.min(.5, lines.length * 9 / landCount), .5) : 0;
	const foot = .14 + rugged * .3, summit = Math.min(1, .62 + rugged * .3 + coverage * .08), lowland = (u: number) => .02 + (foot - .02) * u ** (1.9 - rugged * .9);
	const parentRelief = held ? inheritedField(held, 'elevation', aspect) : null, beyond = new Set(parentRelief ? d.outside ?? [] : []), leaving = held ? inheritedRoots(d.mesh, d.mask, d.outside, held, aspect, city) : undefined;
	if (!parentRelief) heights = relax(near, reshape(heights, land, u => { if (!share) return lowland(u);
		const v = u / (1 - share); return v <= .85 ? lowland(v / .85) : v <= 1 ? foot + (.46 - foot) * ((v - .85) / .15) ** 1.2 : .46 + (summit - .46) * ((u - 1 + share) / share) ** 1.3; }), land, .25, 1);
	// Redistribution cannot promote an unrelated noise maximum into a mountain in a plain.
	if (!parentRelief) heights = heights.map((h, i) => Math.min(h, .44 + support[i]! * .56));
	// Rank redistribution alone can leave painted ground in the wrong band: Highlands stand above the plain and Lowlands below it, as firmly as they were painted.
	if (fixed?.relief) heights = drawnHeights(heights, fixed.relief, land);
	const areas = d.mesh.cells.map((cell, i) => land[i] ? Math.abs(signedArea(cell)) : 0), total = areas.reduce((sum, a) => sum + a, 0);
	for (let pass = 0; pass < 2; pass++) {
		// Bounded stream-power carving: valleys deepen with drained area and depressions half fill, leaving shallow basins for lakes.
		const f = await flood(d.mesh, d.mask, heights, checkpoint, leaving?.roots), flux = [...areas];
		for (const i of [...f.order].reverse()) if (f.receiver[i]! >= 0) flux[f.receiver[i]!]! += flux[i]!;
		heights = relax(near, heights.map((h, i) => land[i] ? Math.max(.012, (h + f.filled[i]!) / 2 - Math.min(.1, .3 * (flux[i]! / total) ** .42) * smoothstep(.03, .3, h)) : beyond.has(i) ? h : 0), land, .25, 1);
	}
	if (parentRelief) {
		// Refine the inherited surface AFTER local geomorphic work: repeatedly eroding the
		// parent's broad heights at each generation/scale would silently lower whole belts.
		const broadly = relax(near, heights, land, .6, 8);
		heights = heights.map((h, i) => {
			if (!land[i] && !beyond.has(i)) return 0;
			const parent = parentRelief.blend(d.mesh.sites[i]!);
			// Heights are dimensionless against a Region's nominal ground: the same residual on a City's few kilometres
			// would be a cliff, so it is restated against a Region's nominal 180 km.
			const allowance = (.008 + .085 * smoothstep(.2, .65, parent)) * (city ? Math.min(1, km / 180) : 1);
			return clamp(parent + (land[i] ? clamp((h - broadly[i]!) * .7, -allowance, allowance) : 0), .015, 1);
		});
	}
	if (held) for (const river of inheritedOf(held, 'river')) {
		// An inherited river keeps its course: the cells along it lie below the ground beside them and fall all the way
		// down, so the drainage computed next follows the parent's line whatever this map's mesh or seed.
		if (river.geometry.shape !== 'line') continue;
		carveCourse(d.mesh, aspect, heights, land, beyond, river.geometry.points, leaving!.outlets);
		await checkpoint();
	}
	if (fixed?.water) await applyDrawnWater(d, heights, land, fixed.water, checkpoint);
	const inheritedLines = crestsHeld.filter(anchor => spine(anchor).length >= 2);
	const ridges = lines.map((line, index) => {
		const anchor = inheritedLines[index], item = given[index - inheritedLines.length];
		// Do not round-trip accepted coordinates through physical space when the spine was
		// not extended. Even a last-bit change would unnecessarily change continuity hashes.
		const original = anchor?.geometry.shape === 'line' ? anchor.geometry.points : item && !item.extend.some(Boolean) ? item.points : undefined;
		return original ? original.map(([x, y]): MapPoint => [x, y]) : line.map(([x, y]): MapPoint => [clamp(x / aspect), clamp(y)]);
	});
	await checkpoint(); return { kind: 'elevation', heights, ridges, ...(held ? { lineage: inheritedLines.map(anchor => anchor.ref.id) } : {}) };
}
/** Drainage tree, accumulated runoff and lakes. A lake is the deepest connected part of a real
 * depression; when the recipe needs more, valley lakes form on flat reaches of accumulated flow.
 * In a dry recipe a depression fed by a small catchment keeps its water: its lake is terminal. */
export async function drainage(mesh: SimulationMesh, mask: number[], heights: number[], recipe: V2Recipe, key: string, checkpoint: Checkpoint, held?: InheritedGeography, outside?: readonly number[], kept?: KeptWater, lakeLand?: readonly boolean[], drawn?: DrawnWater): Promise<Drainage> {
	const land = mask.map(v => v > 0), roots = held ? inheritedRoots(mesh, mask, outside, held, aspectOf(recipe), recipe.scale === 'city') : undefined;
	const courses = [...(kept?.courses ?? [])];
	if (held) {
		const own = new Set(mask.flatMap((v, i) => v > 0 ? [i] : [])), aspect = aspectOf(recipe);
		for (const river of inheritedOf(held, 'river').sort((a, b) => Number(b.attributes?.flow ?? 0) - Number(a.attributes?.flow ?? 0))) {
			if (river.geometry.shape !== 'line') continue;
			const { chain, add } = courseBuilder(mesh, own); for (const i of courseCells(mesh, aspect, land, river.geometry.points)) add(i);
			const last = chain[chain.length - 1];
			if (last === undefined) continue;
			const outlet = mesh.neighbours[last]!.find(i => roots!.outlets.includes(i) || mask[i]! <= 0 && !(outside ?? []).includes(i));
			if (outlet !== undefined) chain.push(outlet);
			// A refined City inlet can traverse several frame cells before reaching
			// the interior. Every upstream cell of its accepted course must drain
			// onward, including a later reach that skirts the frame; only its final
			// outlet is a root. Other scales retain their territorial-root contract.
			if (recipe.scale === 'city') for (const i of chain.slice(0, -1)) {
				if (mesh.boundary[i]) { roots!.roots[i] = false; roots!.entering.add(i); }
			}
			courses.push(chain); await checkpoint();
		}
	}
	// A terminal inherited lake retains its real sink instead of acquiring a
	// synthetic outlet because this smaller frame has open boundary cells.
	const terminalLakes = (kept?.lakes ?? []).filter(lake => lake.terminal);
	if (terminalLakes.length && !roots) throw new Error('Terminal inherited lakes require linked physical geography.');
	const forced = courses.length || terminalLakes.length ? forcedCourses(mesh, mask, courses, roots?.entering) : undefined;
	const terminalGroups=new Map<string,number[][]>();
	for (const lake of terminalLakes) {
		const groups:number[][]=[];terminalGroups.set(lake.id,groups);
		const remaining = new Set(lake.cells.filter(i => land[i]));
		while (remaining.size) {
			const sink = [...remaining].reduce((a,b) => heights[b]! < heights[a]! ? b : a), queue = [sink]; remaining.delete(sink); roots!.roots[sink] = true; forced![sink] = -1;
			for (let k=0;k<queue.length;k++) for (const j of mesh.neighbours[queue[k]!]!) if (remaining.delete(j)) { roots!.roots[j] = false; forced![j] = queue[k]!; queue.push(j); }
			groups.push(queue);
		}
	}
	const flooded = await flood(mesh, mask, heights, checkpoint, roots?.roots, forced, !!forced), { filled, receiver } = flooded, n = heights.length; let order = flooded.order;
	const rng = random(key), rain = heights.map((_, i) => land[i] ? Math.abs(signedArea(mesh.cells[i]!)) * (recipe.preferences.wetness + .1) * (.8 + rng() * .4) : 0);
	if (held) {
		// Water from upstream of this map arrives where an inherited river enters it, in this map's own units of runoff.
		const t = held.transform, scale = t.parentKm[0] * t.parentKm[1] / (t.childKm[0] * t.childKm[1]), aspect = aspectOf(recipe);
		for (const river of inheritedOf(held, 'river')) for (const crossing of river.crossings ?? []) {
			const cell = crossing.entering ? nearestCell(mesh, aspect, crossing.point, land) : -1, flow = Number(crossing.attributes?.flow);
			if (cell >= 0 && flow > 0) rain[cell] = Math.min(50, rain[cell]! + flow * scale);
		}
	}
	// A lake of the parent is a lake here, on the cells inside its outline; this map's own lakes form on the ground left.
	const fixed = (held ? inheritedOf(held, 'lake') : []).flatMap(lake => { const g = lake.geometry; if (g.shape !== 'area') return [];
		const cells = mesh.sites.flatMap((p, i) => land[i] && g.polygons.some(area => inside(p, area.outer) && !area.holes.some(hole => inside(p, hole))) ? [i] : []); return cells.length ? [{ id: lake.ref.id, cells }] : []; });
	for (const lake of kept?.lakes ?? []) for(const cells of terminalGroups.get(lake.id)??[lake.cells.filter(i => land[i])])if(cells.length)fixed.push({id:lake.id,cells});
	const reserved = new Set([...fixed.flatMap(lake => lake.cells), ...(kept?.reserved ?? []), ...(drawn?.lakes.flat() ?? [])]);
	const accumulate = () => { const total = [...rain]; for (const i of [...order].reverse()) if (receiver[i]! >= 0) total[receiver[i]!]! += total[i]!; return total; };
	let accumulation = accumulate();
	const depth = (i: number) => filled[i]! - heights[i]!, deeper = (a: number, b: number) => depth(a) > depth(b) || depth(a) === depth(b) && a < b;
	const lakeAllowed = land.map((v, i) => v && (lakeLand?.[i] ?? true));
	const depressions = new Set(heights.map((_, i) => depth(i) > .004 && lakeAllowed[i] ? i : -1).filter(i => i >= 0)), basins: number[][] = [];
	while (depressions.size) { const start = depressions.values().next().value!, basin = [start]; depressions.delete(start);
		for (let k = 0; k < basin.length; k++) for (const j of mesh.neighbours[basin[k]!]!) if (depressions.has(j) && Math.abs(filled[j]! - filled[start]!) < 1e-9) { depressions.delete(j); basin.push(j); }
		if (basin.length >= 2) basins.push(basin);
	}
	const cap = Math.max(3, Math.round(n * (.005 + .014 * recipe.preferences.wetness)));
	const natural = basins.map(basin => {
		const member = new Set(basin), lake = [basin.reduce((a, b) => deeper(b, a) ? b : a)], taken = new Set(lake), size = Math.min(cap, Math.max(2, Math.ceil(basin.length * .7)));
		while (lake.length < size) {
			let next = -1;
			for (const i of lake) for (const j of mesh.neighbours[i]!) if (member.has(j) && !taken.has(j) && (next < 0 || deeper(j, next))) next = j;
			if (next < 0) break; lake.push(next); taken.add(next);
		}
		return { lake, basin };
	}).filter(({ lake }) => lake.length >= 2 && !lake.some(i => reserved.has(i)));
	const volume = (lake: number[]) => lake.reduce((sum, i) => sum + depth(i), 0);
	natural.sort((a, b) => volume(b.lake) - volume(a.lake) || a.lake[0]! - b.lake[0]!);
	// Painted lakes come first, each whole and whatever its size. Each stands for one of the recipe's own lakes; Strong ones for all but its minimum.
	const painted = (drawn?.lakes ?? []).map(cells => { const lake = [...cells].sort((a, b) => (deeper(a, b) ? -1 : 1)), level = filled[lake[0]!]!, basin = [lake[0]!], member = new Set(basin);
		for (let k = 0; k < basin.length; k++) for (const j of mesh.neighbours[basin[k]!]!) if (!member.has(j) && depth(j) > .004 && Math.abs(filled[j]! - level) < 1e-9) { member.add(j); basin.push(j); }
		return { lake, basin }; });
	const asked = Math.max(recipe.constraints.lakes.min, Math.round(recipe.constraints.lakes.max * recipe.preferences.wetness)), desired = !painted.length ? asked : Math.max(drawn!.strongLakes ? recipe.constraints.lakes.min : asked, painted.length), chosen = [...painted, ...natural.slice(0, desired - painted.length)], lakes = chosen.map(item => item.lake);
	if (lakes.length < desired) {
		const coast = hops(mesh.neighbours, land.map(v => !v));
		const candidates = lakeAllowed.flatMap((v, i) => v && !reserved.has(i) && !mesh.boundary[i] && receiver[i]! >= 0 && land[receiver[i]!] && coast[i]! >= 3 && heights[i]! < .45
			? [{ i, score: Math.sqrt(accumulation[i]!) / (.01 + filled[i]! - filled[receiver[i]!]!) }] : []).sort((a, b) => b.score - a.score || a.i - b.i);
		let apart = hops(mesh.neighbours, land.map((_, i) => lakes.some(lake => lake.includes(i))));
		for (const { i } of candidates) {
			if (lakes.length >= desired) break; if (apart[i]! < 5) continue;
			const feeders = mesh.neighbours[i]!.filter(j => receiver[j] === i && lakeAllowed[j] && !mesh.boundary[j] && !reserved.has(j)).sort((a, b) => accumulation[b]! - accumulation[a]! || a - b);
			if (!feeders.length) continue;
			lakes.push([i, ...feeders.slice(0, 2)]); apart = hops(mesh.neighbours, land.map((_, j) => lakes.some(lake => lake.includes(j))));
		}
		await checkpoint();
	}
	const dryness = .45 - recipe.preferences.wetness, rainfall = rain.reduce((sum, v) => sum + v, 0) || 1, terminal: number[] = [];
	if (dryness > 0) chosen.forEach(({ lake, basin }, index) => {
		const member = new Set(basin), inflow = basin.reduce((sum, i) => sum + (member.has(receiver[i]!) ? 0 : accumulation[i]!), 0);
		if (inflow / rainfall >= dryness * .8) return;
		// Evaporation outpaces this catchment: the whole depression drains to its deepest point and no further.
		const queue = [lake[0]!], seen = new Set(queue); receiver[lake[0]!] = -1;
		for (let k = 0; k < queue.length; k++) for (const j of mesh.neighbours[queue[k]!]!) if (member.has(j) && !seen.has(j)) { seen.add(j); receiver[j] = queue[k]!; queue.push(j); }
		terminal.push(index);
	});
	if (terminal.length) {
		// Roots first, then their donors: receivers still precede everything that drains into them.
		const donors: number[][] = Array.from({ length: n }, () => []); receiver.forEach((r, i) => { if (r >= 0) donors[r]!.push(i); });
		order = receiver.flatMap((r, i) => r < 0 ? [i] : []); for (let k = 0; k < order.length; k++) for (const j of donors[order[k]!]!) order.push(j);
		accumulation = accumulate();
	}
	const own = lakes.length; for (const lake of fixed) { if ((kept?.lakes ?? []).some(source => source.id === lake.id && source.terminal)) terminal.push(lakes.length); lakes.push(lake.cells); }
	return { kind: 'drainage', filled, receiver, accumulation: accumulation.map(a => Math.min(100, a)), order, lakes, ...(terminal.length ? { terminal } : {}), ...(held || kept ? { lineage: lakes.map((_, k) => k < own ? '' : fixed[k - own]!.id) } : {}) };
}
/** Water a map keeps as it is given beside what it makes itself: the lakes and rivers of child maps that existed first.
 * `lakes` name their cells; `reserved` cells take no lake of the map's own; a river in `rivers` is traced first, from its
 * `start` cell down the drainage, as an inherited river is; `blocked` cells carry no river of the map's own. `courses` are
 * chains of neighbouring cells, each draining into the next: the drainage follows them exactly, so a kept river runs where
 * its own map has it and leaves where it leaves, and no relief has to be changed to make it. A river's `exit` is the last
 * of its own map's cells on a course that leaves that map. Water of the ground beside kept cells may drain across them: it
 * is flow, not a river, because `blocked` cells carry none of the map's own. */
export interface KeptWater { lakes?: { id: string; cells: number[]; terminal?: boolean }[]; reserved?: readonly number[]; rivers?: { id: string; start: number; exit?: number }[]; blocked?: readonly number[]; courses?: readonly (readonly number[])[]; }
/** The receiver each cell of a given course must take. A step that is not between neighbours, that starts at a root or that
 * would close a loop with an earlier course ends that course there; a cell two courses share keeps the first one's way on. */
function forcedCourses(mesh: SimulationMesh, mask: readonly number[], courses: readonly (readonly number[])[], /** Frame cells a given course enters by, which drain inward. */ entering?: ReadonlySet<number>): number[] {
	const forced = new Array<number>(mask.length).fill(-1), root = (i: number) => !entering?.has(i) && (mesh.boundary[i]! || mask[i]! <= 0);
	for (const course of courses) for (let k = 0; k + 1 < course.length; k++) {
		const from = course[k]!, to = course[k + 1]!; if (forced[from]! >= 0 || root(from) || !mesh.neighbours[from]!.includes(to)) break;
		let at = to, loop = false; for (let step = 0; at >= 0 && step < mask.length; step++) { if (at === from) { loop = true; break; } at = forced[at]!; }
		if (loop) break; forced[from] = to;
	}
	return forced;
}
/** Largest remaining stream first: each trunk is traced from its mouth up its strongest feeder,
 * then its tributaries become candidates, so every path is a branch of the accumulated drainage tree. */
export async function riverNetwork(d: Domain, water: Drainage, recipe: V2Recipe, key: string, checkpoint: Checkpoint, held?: InheritedGeography, kept?: KeptWater, drawn?: DrawnWater): Promise<Rivers> {
	const rng = random(key), n = d.mask.length, land = d.mask.map(v => v > 0), aspect = aspectOf(recipe), flowAt = water.accumulation, outside = new Set(d.outside ?? []);
	const priority = flowAt.map(a => a * (.9 + rng() * .2)), total = runoff(d.mask, water), significant = semanticResolution(recipe);
	// How much painted corridor drains through each cell: a painted river's mouth comes first, and its course goes up the paint rather than the strongest feeder.
	const through = new Array<number>(drawn?.courses.length ? n : 0).fill(0);
	if (through.length) { for (let i = 0; i < n; i++) if (drawn!.corridor[i]) through[i] = 1; for (const i of [...water.order].reverse()) if (water.receiver[i]! >= 0) through[water.receiver[i]!]! += through[i]!; if (drawn!.firmRivers) for (let i = 0; i < n; i++) if (through[i]) priority[i] = priority[i]! + (total + 1) * through[i]!; }
	const painted = (i: number) => (through[i] ?? 0) > 0, upstream = (a: number, b: number) => (through[b] ?? 0) - (through[a] ?? 0) || flowAt[b]! - flowAt[a]! || a - b;
	/** How a river that ends on cell `end` (or at a drainage root, `end` < 0) leaves: beyond a linked child's footprint is the frame of its ground. */
	const mouthOf = (last: number, end: number): RiverMouth => end < 0 ? d.mesh.boundary[last] ? 'frame' : 'basin' : land[end] ? 'confluence' : outside.has(end) ? 'frame' : 'sea';
	// Inherited rivers come first and are not chosen: each starts where the parent's river starts or enters and follows this
	// map's drainage down, which the elevation stage made keep to the parent's course. The largest is traced first.
	const fixed: { id: string; path: number[]; flow: number; mouth: RiverMouth }[] = [], taken = new Set<number>();
	const starts = (held ? inheritedOf(held, 'river') : []).flatMap(river => { const g = river.geometry, start = g.shape === 'line' ? nearestCell(d.mesh, aspect, g.points[0]!, land) : -1; return start >= 0 ? [{ id: river.ref.id, start }] : []; });
	starts.sort((a, b) => flowAt[b.start]! - flowAt[a.start]! || (a.id < b.id ? -1 : 1));
	// Kept rivers come in the order they are given, the greatest first, so a tributary joins its trunk and not the other way round.
	for (const river of kept?.rivers ?? []) if (river.start >= 0 && land[river.start]) starts.push(river);
	const blocked = new Set(kept?.blocked ?? []);
	for (const { id, start } of starts) {
		if (taken.has(start)) continue;
		const path = [start]; let end = -1;
		for (let at = start; ;) { const next = water.receiver[at]!; if (next < 0) break; if (!land[next] || taken.has(next)) { end = next; break; } path.push(next); at = next; }
		const last = path[path.length - 1]!; if (end >= 0) path.push(end); if (path.length < 2) continue;
		for (const i of end >= 0 ? path.slice(0, -1) : path) taken.add(i);
		fixed.push({ id, path, flow: flowAt[last]!, mouth: mouthOf(last, end) });
	}
	const counted = count(recipe.constraints.rivers, rng), drawnRivers = drawn?.courses.length ?? 0, desired = (!drawnRivers ? counted : Math.max(drawn!.strongRivers ? recipe.constraints.rivers.min : counted, drawnRivers)) + fixed.length;
	const donors: number[][] = Array.from({ length: n }, () => []);
	water.receiver.forEach((r, i) => { if (r >= 0 && land[i]) donors[r]!.push(i); });
	const length = (path: number[]) => path.slice(1).reduce((sum, i, k) => sum + Math.hypot((d.mesh.sites[i]![0] - d.mesh.sites[path[k]!]![0]) * aspect, d.mesh.sites[i]![1] - d.mesh.sites[path[k]!]![1]), 0);
	let paths: number[][] = [], flow: number[] = [], mouths: RiverMouth[] = [];
	// The preferred source size relaxes only when the required minimum cannot otherwise be reached.
	// Around kept ground, whose water is not the map's to draw, it relaxes once more.
	for (const ease of kept ? [1, .5, .25, .1, .04] : [1, .5, .25, .1]) {
		// A river is recognised, and must be long enough, where its flow reaches `source`; but it is drawn from its headwater: a chosen
		// course is then followed up its strongest feeder until hardly any ground drains into it, high on the slopes it rises from.
		const source = total * (.004 + (1 - recipe.preferences.riverProminence) * .012) * ease * significant.river, headwater = source * .06 / significant.river, used = new Set<number>([...taken, ...blocked]);
		const open = land.flatMap((v, i) => v && !used.has(i) && (water.receiver[i]! < 0 || !land[water.receiver[i]!]) && (flowAt[i]! >= source || painted(i)) ? [i] : []);
		for (const i of taken) for (const j of donors[i]!) if (!used.has(j) && flowAt[j]! >= source) open.push(j);
		paths = fixed.map(river => river.path); flow = fixed.map(river => river.flow); mouths = fixed.map(river => river.mouth);
		while (paths.length < desired && open.length) {
			let slot = 0; for (let k = 1; k < open.length; k++) if (priority[open[k]!]! > priority[open[slot]!]! || priority[open[k]!] === priority[open[slot]!] && open[k]! < open[slot]!) slot = k;
			const mouth = open.splice(slot, 1)[0]!, chain = [mouth];
			// A river of the map's own does not end on kept ground that carries no kept river: there the child map shows none.
			if (blocked.has(water.receiver[mouth]!) && !taken.has(water.receiver[mouth]!)) continue;
			for (let at = mouth; ;) {
				const next = donors[at]!.filter(j => !used.has(j) && (flowAt[j]! >= source || painted(j))).sort(upstream)[0];
				if (next === undefined) break; chain.push(next); at = next;
			}
			if (chain.length < 3 || length(water.receiver[mouth]! >= 0 ? [water.receiver[mouth]!, ...chain] : chain) < .07 * significant.reach) continue;
			for (let at = chain[chain.length - 1]!; ;) {
				const next = donors[at]!.filter(j => !used.has(j) && (flowAt[j]! >= headwater || painted(j))).sort(upstream)[0];
				if (next === undefined) break; chain.push(next); at = next;
			}
			const path = [...chain].reverse(); if (water.receiver[mouth]! >= 0) path.push(water.receiver[mouth]!);
			const end = water.receiver[mouth]!;
			paths.push(path); flow.push(flowAt[mouth]!); mouths.push(mouthOf(mouth, end)); for (const i of chain) used.add(i);
			for (const i of chain) for (const j of donors[i]!) if (!used.has(j) && (flowAt[j]! >= source || painted(j))) open.push(j);
			await checkpoint();
		}
		if (paths.length >= recipe.constraints.rivers.min + fixed.length) break;
	}
	// Strahler hierarchy over the chosen network: a tributary is always traced after the river it joins.
	const owner = new Map<number, number>(), order = paths.map(() => 1);
	paths.forEach((path, p) => { for (const i of mouths[p] === 'frame' || mouths[p] === 'basin' ? path : path.slice(0, -1)) owner.set(i, p); });
	for (let p = paths.length - 1; p >= 0; p--) {
		const joining = paths.flatMap((path, q) => q > p && mouths[q] === 'confluence' && owner.get(path[path.length - 1]!) === p ? [{ q, at: paths[p]!.indexOf(path[path.length - 1]!) }] : []).sort((a, b) => a.at - b.at || a.q - b.q);
		for (const { q } of joining) order[p] = order[q]! > order[p]! ? order[q]! : order[q] === order[p] ? order[p]! + 1 : order[p]!;
	}
	return { kind: 'rivers', siteCount: n, paths, flow, order, mouths, ...(held || kept ? { lineage: paths.map((_, p) => fixed[p]?.id ?? '') } : {}) };
}
/** Rivers end on the shoreline or the map frame rather than at a cell centre beyond it. */
export function riverPoints(d: Domain, path: number[], inlet?: MapPoint): MapPoint[] {
	const points = path.map(i => d.mesh.sites[i]!), last = path[path.length - 1]!, before = d.mesh.sites[path[path.length - 2]!]!;
	// Linked large Cities retain the actual inherited source/frame inlet, which
	// may lie between the boundary and the first drainage site. Never extrapolate.
	if (inlet && Math.hypot(inlet[0] - points[0]![0], inlet[1] - points[0]![1]) > 1e-8) points.unshift(inlet);
	if (d.mask[last]! <= 0) points[points.length - 1] = [(before[0] + d.mesh.sites[last]![0]) / 2, (before[1] + d.mesh.sites[last]![1]) / 2];
	else if (d.mesh.boundary[last]) {
		const edge = d.mesh.cells[last]!.filter(([x, y]) => x === 0 || x === 1 || y === 0 || y === 1);
		if (edge.length) points.push([edge.reduce((sum, p) => sum + p[0], 0) / edge.length, edge.reduce((sum, p) => sum + p[1], 0) / edge.length]);
	}
	return points;
}
export async function climate(d: Domain, e: Elevation, w: Drainage, rivers: Rivers, recipe: V2Recipe, key: string, checkpoint: Checkpoint, held?: InheritedGeography, kept?: Kept): Promise<Climate> {
	const aspect = aspectOf(recipe), n = d.mask.length, land = d.mask.map(v => v > 0), sites = d.mesh.sites, p = recipe.preferences;
	const signatures = (kept?.patches ?? []).flatMap(patch => { const c = patchClimate(patch.layout.patch); return c ? [c] : []; });
	const broadT = signatures.length ? signatures.reduce((sum, c) => sum + c.warmth, 0) / signatures.length : p.temperature;
	const broadM = signatures.length ? signatures.reduce((sum, c) => sum + c.moisture, 0) / signatures.length * .7 + p.moisture * .3 : p.moisture;
	const wet = new Set([...w.lakes.flat(), ...rivers.paths.flat()]), sea = seaOf(d), water = hops(d.mesh.neighbours, sea.map((v, i) => v || wet.has(i))).map(v => v * spacingOf(n, aspect));
	const drift = fbm(key + ':moisture', 3, 1.6), warmth = fbm(key + ':temperature', 2, 1.2), temperature: number[] = [], moisture: number[] = [], latitude = semanticResolution(recipe).latitude;
	// Prevailing westerlies: each cell inherits upwind moisture, gains on rising ground and dries in the lee of higher terrain.
	const transport = sites.map((_, i) => i).sort((a, b) => sites[a]![0] - sites[b]![0] || a - b);
	for (const i of transport) {
		const [x, y] = sites[i]!, px = x * aspect, west = d.mesh.neighbours[i]!.filter(j => sites[j]![0] < x && moisture[j] !== undefined), h = e.heights[i]!;
		const upwind = west.length ? west.reduce((sum, j) => sum + moisture[j]!, 0) / west.length : broadM;
		const lift = west.length ? Math.max(0, h - west.reduce((sum, j) => sum + e.heights[j]!, 0) / west.length) : 0, shadow = west.length ? Math.max(0, Math.max(...west.map(j => e.heights[j]!)) - h) : 0;
		const base = held?.latitude ? 1 - Math.abs(held.latitude[0] + (held.latitude[1] - held.latitude[0]) * y) / 78 : broadT + (y - .5) * latitude;
		temperature[i] = clamp(base - h * .38 + warmth(px, y) * .05);
		moisture[i] = clamp(broadM * .42 + upwind * .42 + Math.exp(-water[i]! / .12) * .2 + p.wetness * .1 + lift * .9 - shadow * 1.4 - h * .1 + drift(px, y) * .28);
	}
	await checkpoint();
	// Preserve absolute moisture and transport differences rather than prescribing ranks.
	return refineClimate(d, e, { kind: 'climate', temperature: relax(d.mesh.neighbours, temperature, land, .5, 1).map(v => clamp(v)),
		moisture: relax(d.mesh.neighbours, moisture, land, .35, 2).map(v => clamp(v)) }, recipe, checkpoint, held, kept, w, rivers);
}
/** Ocean depth follows distance from land; undersized bands join their neighbour, lakes never merge. */
export function waterLabels(d: Domain, w: Drainage, aspect: number): string[] {
	const n = d.mask.length, lake = new Set(w.lakes.flat()), salt = new Set((w.terminal ?? []).flatMap(t => w.lakes[t]!)), offshore = hops(d.mesh.neighbours, d.mask.map(v => v > 0)), spacing = spacingOf(n, aspect);
	const shelf = Math.max(1, Math.round(.06 / spacing)), deep = Math.max(shelf + 2, Math.round(.17 / spacing));
	const sea = seaOf(d), labels = d.mask.map((v, i) => v > 0 ? lake.has(i) ? salt.has(i) ? 'salt-lake' : 'lake' : '' : !sea[i] ? '' : offshore[i]! <= shelf ? 'ocean-shallow' : offshore[i]! > deep ? 'ocean-deep' : 'ocean');
	return mergeSmall(d.mesh.neighbours, labels, label => label.endsWith('lake') ? 0 : Math.max(4, Math.round(n * .01)), (from, to) => from.endsWith('lake') || to.endsWith('lake') ? 0 : 1);
}
/** Continuous-field bands share one cleanup: isolated cells follow their neighbours, small bands merge. */
export function bands(d: Domain, labels: string[]): string[] {
	const minimum = Math.max(3, Math.round(d.mask.length * .006));
	return mergeSmall(d.mesh.neighbours, majority(d.mesh.neighbours, labels, () => true), () => minimum, () => 1);
}
/** What a biome preference means physically: the moisture or temperature range the land's cover is
 * read from, and a shift of the forest threshold. It never names a terrain kind: relief, coasts,
 * wetlands and the classifier still decide each cell, so a forest region keeps its mountains and
 * a desert its oases. `balanced` leaves the simulated climate as it is. */
const BIOME_CLIMATE: Readonly<Record<RegionRecipe['preferences']['biome'], { moisture?: readonly [number, number]; temperature?: readonly [number, number]; forest?: number }>> = {
	balanced: {}, forest: { moisture: [.44, .9], forest: .14 }, grassland: { moisture: [.3, .56], forest: -.2 }, desert: { moisture: [.02, .19] }, tundra: { temperature: [.04, .2] },
};
export interface TerrainFields { slope: number[]; wetness: number[]; cells: (TerrainCell | null)[]; /** Per-cell classification before cleanup. */ raw: string[]; labels: string[]; }
/** Physical inputs, per-cell classification and adjacency-aware cleanup of the terrain layer. Pure
 * and free of retry state, so diagnostics and tests re-derive every stage from accepted simulation. */
export function terrainFields(d: Domain, e: Elevation, w: Drainage, c: Climate, recipe: V2Recipe, key: string, held?: InheritedGeography): TerrainFields {
	const aspect = aspectOf(recipe), n = d.mask.length, near = d.mesh.neighbours, lake = new Set(w.lakes.flat()), total = runoff(d.mask, w) || 1;
	const sea = seaOf(d), p = recipe.preferences, patches = fbm(key, 2, 2.2), biome = BIOME_CLIMATE[p.biome], forest = (p.forest - .5) * .36 + (biome.forest ?? 0);
	// On a World a gradient per map height is a far gentler slope on the ground than on any smaller map: without this every coast was a sea cliff and every upland a mountain side.
	const ground = d.mask.map((v, i) => v > 0 && !lake.has(i)), localShore=recipe.scale==='city'&&(sea.some(Boolean)||lake.size>0), measured = gradient(d.mesh.sites.map(([x, y]): MapPoint => [x * aspect, y]), localShore?near.map(row=>row.filter(i=>ground[i])):near, e.heights).slope, steepness = semanticResolution(recipe).slope, slope = steepness === undefined ? measured : measured.map(v => v * steepness);
    // Sea/lake sample heights are not a land-side gradient. Preserve genuinely
    // inherited cliff ground rather than manufacturing a cliff at every shore.
    const cliff=held?.anchors.find(a=>a.ref.type==='sea-cliff')?.geometry;
    if(localShore&&cliff?.shape==='field') {const field=sampler(cliff.samples,aspect);for(let i=0;i<n;i++)if(ground[i]&&field.nearest(d.mesh.sites[i]!)>0)slope[i]=Math.max(slope[i]!,TERRAIN_SLOPE.steep);}
	// Relative relief, not altitude alone, separates mountain slopes from a high plateau.
	// A bounded grid reads a ~2 km base at Region resolution, or several cells on coarser
	// maps. 0.05 is approximately 300 m on the generator's nominal 6 km relief span;
	// stored heights remain dimensionless, not a new absolute-altitude authority.
	const reliefSize = Math.max(1 / recipe.extent.heightKm, spacingOf(n, aspect) * 1.5), columns = Math.max(1, Math.ceil(aspect / reliefSize)), rows = Math.max(1, Math.ceil(1 / reliefSize));
	const floor = new Float64Array(columns * rows).fill(Infinity), ceiling = new Float64Array(columns * rows), cx = (x: number) => Math.min(columns - 1, Math.floor(x * aspect / reliefSize)), cy = (y: number) => Math.min(rows - 1, Math.floor(y / reliefSize));
	d.mesh.sites.forEach(([x, y], i) => { if (ground[i]) { const k = cy(y) * columns + cx(x); floor[k] = Math.min(floor[k]!, e.heights[i]!); ceiling[k] = Math.max(ceiling[k]!, e.heights[i]!); } });
	const relief = d.mesh.sites.map(([x, y], i) => {
		let low = e.heights[i]!, high = low; const gx = cx(x), gy = cy(y);
		for (let dy = Math.max(0, gy - 1); dy <= Math.min(rows - 1, gy + 1); dy++) for (let dx = Math.max(0, gx - 1); dx <= Math.min(columns - 1, gx + 1); dx++) { low = Math.min(low, floor[dy * columns + dx]!); high = Math.max(high, ceiling[dy * columns + dx]!); }
		return high - low;
	});
	// A sub-kilometre high patch is a hill; never force it into a mountain label.
	for (const group of components(near, ground.map((dry, i) => dry && relief[i]! >= .05 && e.heights[i]! >= .5 ? 'relief' : ''))) {
		const footprintKm2 = group.reduce((sum, i) => sum + Math.abs(signedArea(d.mesh.cells[i]!)), 0) * recipe.extent.widthKm * recipe.extent.heightKm;
		if (footprintKm2 < 2) for (const i of group) relief[i] = 0;
	}
	// Earlier accepted terrain used preset rank ranges. Expanded terrain reads absolute
	// accepted Climate; its producing key decides interpretation for every consumer.
	const within = (values: readonly number[], range: readonly [number, number] | undefined, nudge: number) => range ? reshape(values, ground, u => clamp(range[0] + (range[1] - range[0]) * u + nudge)) : values;
	const expanded = expandedBiomes(key), humidity = expanded ? c.moisture : within(c.moisture, biome.moisture, (p.moisture - .5) * .12), warmth = expanded ? c.temperature : within(c.temperature, biome.temperature, (p.temperature - .5) * .08);
	// Ground saturation: climate moisture, amplified where runoff concentrates, a basin holds water or a lake stands next door; slopes shed it.
	const wetness = relax(near, ground.map((dry, i) => {
		if (!dry) return 0;
		const hydro = Math.max(smoothstep(.01, .12, w.accumulation[i]! / total), smoothstep(.002, .03, w.filled[i]! - e.heights[i]!), near[i]!.some(j => lake.has(j)) ? .7 : 0);
		return clamp(c.moisture[i]! * (.45 + .55 * hydro) + hydro * .15) * (1 - .6 * smoothstep(TERRAIN_SLOPE.gentle * .6, TERRAIN_SLOPE.hilly, slope[i]!));
	}), ground, .35, 1);
	const cells = ground.map((dry, i): TerrainCell | null => {
		if (!dry) return null;
		const moisture = humidity[i]!;
		return { height: e.heights[i]!, relativeRelief: relief[i]!, slope: slope[i]!, temperature: warmth[i]!, moisture,
			vegetation: moisture + forest + patches(d.mesh.sites[i]![0] * aspect, d.mesh.sites[i]![1]) * .12, wetness: wetness[i]!, coast: near[i]!.some(j => sea[j]),
			basin: w.filled[i]! - e.heights[i]!, flux: w.accumulation[i]! / total };
	});
	const raw = cells.map(cell => cell ? (expanded ? classifyTerrain : classifyLegacyTerrain)(cell) : ''), bound = (label: string) => !REGION_V2_TERRAIN[label]!.absorbs;
	// Cleanup: a stray cell follows its neighbours, then undersized areas join the neighbour they share the most physically similar
	// border with (family, then realm, preferred). Bound kinds keep their cells and never gain one.
	const alike = (i: number, j: number) => 1 / (1 + Math.abs(e.heights[i]! - e.heights[j]!) * 6 + Math.abs(c.moisture[i]! - c.moisture[j]!) * 3 + Math.abs(c.temperature[i]! - c.temperature[j]!) * 3);
	// A map of more ground keeps larger masses: the smallest area a kind may hold grows with the physical extent (a Region: unchanged).
	const mass = semanticResolution(recipe).mass;
	const supported = (label: string, i: number) => expanded ? !!cells[i] && terrainSupported(label, cells[i]) : REGION_V2_TERRAIN[label]?.family !== 'mountain' || relief[i]! >= .05;
	const labels = mergeSmall(near, majority(near, raw, (label, i) => !bound(label) && !bound(raw[i]!) && supported(label, i)), label => terrainMinimum(label, n) * mass, terrainAffinity, alike, supported);
	return { slope, wetness, cells, raw, labels };
}

const importedCover = new WeakMap<readonly MapFeature[], string[]>();
/** The fields a map's consumers read. Slope and wetness are always derived; a generated map's cover is its classifier's, and an imported map's is what its
 * Terrain polygons hold, each a union of whole cells, so nothing the author accepted is reclassified. Nothing here is stored. */
export function acceptedTerrain(doc: MapDocument, d: Domain, e: Elevation, w: Drainage, c: Climate, key: string): TerrainFields {
	const fields = terrainFields(d, e, w, c, doc.generator.v2!.recipe, key), features = doc.generator.v2?.imported && doc.layers.find(l => l.kind === 'terrain')?.features; if (!features) return fields;
	// Read at each cell's middle: an imported site may lie exactly on the frame, on the edge of its own polygon.
	let labels = importedCover.get(features); if (!labels) { labels = featureLabels(d.mesh, features, d.mesh.cells.map(ring => [ring.reduce((sum, p) => sum + p[0], 0) / ring.length, ring.reduce((sum, p) => sum + p[1], 0) / ring.length])); importedCover.set(features, labels); }
	return { ...fields, raw: labels, labels };
}

/** What the locations layer reads: the accepted simulation of every physical layer and the cleaned terrain kinds. */
export function locationGround(doc: MapDocument): LocationGround {
	const d = simulation(doc, 'boundary', 'domain'), e = simulation(doc, 'elevation', 'elevation'), w = simulation(doc, 'water', 'drainage'), r = simulation(doc, 'rivers', 'rivers');
	const recipe = doc.generator.v2!.recipe, c = simulation(doc, 'climate', 'climate'), terrain = acceptedTerrain(doc, d, e, w, c, doc.layers.find(l => l.kind === 'terrain')?.generatedWith?.key ?? '');
	// A lake that reaches beyond a Country's border counts by the part inside it.
	const lakes = d.outside ? w.lakes.map(lake => lake.filter(i => d.mask[i]! > 0)).filter(lake => lake.length) : w.lakes;
	return { mesh: d.mesh, mask: d.mask, ...(d.outside ? { outside: new Set(d.outside) } : {}), offshoreSites: doc.scale !== 'region', heights: e.heights, slope: terrain.slope, labels: terrain.labels, lakes, accumulation: w.accumulation, runoff: runoff(d.mask, w),
		rivers: r.paths, mouths: r.mouths ?? r.paths.map(() => 'sea'), aspect: aspectOf(recipe), scale: recipe.scale,
		moisture: c.moisture, wetness: terrain.wetness };
}
/** Existing administrative ownership, grouped for the settlement scale that consumes it. */
export function locationTerritories(out: MapDocument): { owners: Map<number, number>; territories: number[][] } {
	const topology = areasLayer(out)?.areas, owners = new Map<number, number>(), territories: number[][] = [], kind = out.scale === 'continent' ? 'country' : 'region';
	topology?.administrative.forEach((id, owner) => { if (out.objects.find(o => o.id === id)?.kind === kind) { owners.set(owner, territories.length); territories.push([]); } });
	topology?.owner.forEach((owner, cell) => { const k = owners.get(owner); if (k !== undefined) territories[k]!.push(cell); });
	return { owners, territories };
}
export function locationTargets(out: MapDocument, g: LocationGround = locationGround(out)): LocationCounts { return settlementTargets(g, out.generator.v2!.recipe, undefined, locationTerritories(out).territories, out.generator.seed + ':' + (out.generator.v2!.salts.settlements ?? 0)); }
/** Pinned, authored and unplaced objects stay; generated bound objects keep their IDs and use
 * the existing placement pool. Fresh points fill their kind's target. Reset creates no points. */
export function generatedLocations(out: MapDocument, key: string, reset: boolean, counted?: LocationCounts, locationInputs?: ReadonlySet<string>): MapObject[] {
	key = v2LocationPlacementKey(key);
	// Areas are not locations: whatever their state, this layer leaves them as they are.
	const connected = connectedLocationIds(out), anchored = anchoredPointIds(out);
	for (const id of locationInputs ?? []) connected.add(id);
	// A bottom-up proposal has projected points before the paired link is accepted.
	for (const o of out.objects) if (out.generator.v2?.protected?.some(b => o.id.startsWith(`city-${b.childMapId}-`))) connected.add(o.id);
	// Areas can have lost their topology in an earlier reset stage. Keep their
	// identities here so resetPlacements clears their footprints instead of deleting them.
	const bound = new Set([...out.childMaps.map(binding => binding.objectId), ...out.layers.flatMap(l => l.routes?.nodes.flatMap(n => n.objectId ? [n.objectId] : []) ?? [])]), kept = out.objects.filter(o => connected.has(o.id) || anchored.has(o.id) || o.placementState === 'pinned' || o.origin === 'authored' || o.placementState === 'unplaced' || o.geometry?.type === 'multipolygon' || !!areaRole(out, o.id));
	const movers = out.objects.filter(o => !kept.includes(o) && (o.lorePath || bound.has(o.id)) && o.placementState === 'generated' && o.origin === 'generated');
	const kindOf = (o: MapObject): LocationKind => (LOCATION_KINDS as readonly string[]).includes(o.kind) ? o.kind as LocationKind : o.kind === 'settlement' ? 'village' : 'site';
	const g = locationGround(out), recipe = out.generator.v2!.recipe, suitable = settlementSuitability(g), territorial = locationTerritories(out), targets = settlementTargets(g, recipe, suitable, territorial.territories, out.generator.seed + ':' + (out.generator.v2!.salts.settlements ?? 0));
	const wanted = counted ? { ...targets, naturalFeatures: counted.naturalFeatures, sites: counted.sites } : targets, fresh: Record<LocationKind, number> = reset ? { 'city': 0, 'village': 0, 'natural-feature': 0, 'site': 0 }
		: { 'city': wanted.cities, 'village': wanted.villages, 'natural-feature': wanted.naturalFeatures, 'site': wanted.sites };
	if (!reset) for (const kind of LOCATION_KINDS) fresh[kind] = Math.max(0, fresh[kind] - kept.filter(o => connected.has(o.id) && o.kind === kind && o.geometry?.type === 'point').length);
	// Automatic settlement targets include viable retained/linked places, rather than adding local
	// replacements beside inherited/projected cities. Fixed-count recipes keep their additional-point semantics.
	if (!reset && (recipe.settlementCounts || recipe.scale === 'country' && recipe.locations.cities === 0)) {
		const locator = cellLocator(g.mesh, g.aspect);
		const viable = (o: MapObject, kind: 'city' | 'village') => o.kind === kind && o.geometry?.type === 'point' && !o.needsAttention && suitable[kind][locator.at(o.geometry.point)]! > 0;
		if (recipe.settlementCounts) for (const kind of ['city', 'village'] as const) fresh[kind] = Math.max(0, fresh[kind] - kept.filter(o => !connected.has(o.id) && viable(o, kind)).length - movers.filter(o => o.kind === kind).length);
		else if (kept.some(o => viable(o, 'city')) || movers.some(o => o.kind === 'city')) fresh.city = 0;
	}
	const counts = { ...fresh }; for (const o of movers) counts[kindOf(o)]++;
	const cityAreas: CityPlacementArea[] = [];
	if (!reset && (recipe.scale === 'continent' || recipe.scale === 'country' && recipe.settlementCounts)) {
		const topology = areasLayer(out)?.areas, { owners, territories } = territorial;
		if (territories.length && topology) {
			const desired = recipe.scale === 'continent' ? countryCityTargets(g, recipe, territories, suitable) : regionalCityTargets(g, recipe, territories, suitable), locator = cellLocator(g.mesh, g.aspect), lake = new Set(g.lakes.flat()), represented = new Set<number>(), protectedAreas = new Set(out.generator.v2!.protected?.map(block => block.objectId));
			// Accepted cities already represent their Country. Pinned/projected identities are never replaced
			// just to fill a quota; generated bound movers use the same ordered placement pool as before.
			for (const o of kept) if (o.kind === 'city' && o.geometry?.type === 'point' && !o.needsAttention) {
				const cell = locator.at(o.geometry.point), k = owners.get(topology.owner[cell]!);
				// A protected child's accepted city may occupy a buildable pocket its coarser parent cannot resolve.
				// It still represents that Region on dry owned land; new placements continue to require suitability.
				if (k !== undefined && g.mask[cell]! > 0 && !lake.has(cell) && (recipe.scale === 'continent' || suitable.city[cell]! > 0 || protectedAreas.has(topology.administrative[topology.owner[cell]!]!))) { desired[k] = Math.max(0, desired[k]! - 1); represented.add(k); }
			}
			desired.forEach((count, k) => { if (count) cityAreas.push({ cells: new Set(territories[k]), count, minimum: recipe.scale === 'continent' && !represented.has(k) ? 1 : 0 }); });
			const needed = desired.reduce((sum, count) => sum + count, 0), moving = movers.filter(o => kindOf(o) === 'city').length;
			if (recipe.scale === 'continent' || needed || represented.size) { fresh.city = Math.max(0, needed - moving); counts.city = fresh.city + moving; }
		}
	}
	const places = placeLocations(g, counts, key, kept.flatMap(o => o.geometry?.type === 'point' ? [o.geometry.point] : []), suitable, cityAreas);
	const moved = movers.map((o): MapObject => { const point = places[kindOf(o)].shift(); const next = structuredClone(o); delete next.needsAttention;
		return point ? { ...next, geometry: { type: 'point', point }, placementState: 'generated' } : { ...next, geometry: null, placementState: 'unplaced', needsAttention: 'No suitable placement available.' }; });
	const taken = new Set([...kept, ...moved].map(o => o.id)), stamp = hash(key).toString(16);
	const created = LOCATION_KINDS.flatMap(kind => places[kind].slice(0, fresh[kind]).flatMap((point, i): MapObject[] => { let id = `generated-${kind}-${stamp}-${i}`;
		// Same-key regeneration can retain an original ordinal. Reserve accepted identities without
		// silently dropping another chosen point; fresh placements take the next free ordinal.
		for (let ordinal = i; taken.has(id);) id = `generated-${kind}-${stamp}-${++ordinal}`;
		if (taken.has(id)) return []; taken.add(id);
		return [{ id, kind, origin: 'generated', geometry: { type: 'point', point }, placementState: 'generated', ...settlementData(kind, out.scale, key, id, i) }]; }));
	for (const o of moved) if (o.kind === 'city' || o.kind === 'village') Object.assign(o, settlementData(o.kind, out.scale, key, o.id));
	return [...kept.map(o => structuredClone(o)), ...moved, ...created];
}
/** Deterministic provisional significance, kept entirely separate from semantic Lore facts. */
export function settlementData(kind: string, scale: string, key: string, id: string, ordinal = 0): Pick<MapObject, 'generatedPopulation' | 'importance'> {
	if (kind !== 'city' && kind !== 'village') return {};
	const base = kind === 'village' ? 300 : scale === 'region' ? 6000 : scale === 'country' ? 30000 : 100000;
	return { generatedPopulation: Math.round(base * (.5 + random(`${key}:population:${id}`)() * 2) / Math.pow(ordinal + 1, .35)), ...(scale === 'region' ? { importance: kind === 'village' ? 3 : ordinal === 0 ? 1 : 2 } : {}) };
}
/** Reroll the same generated connected identities, within operation-local physical constraints. */
export async function randomizeConnectedLocations(out: MapDocument, accepts: (id: string, point: MapPoint) => boolean, movable: (id: string) => boolean = () => true, options: GenerationOptions): Promise<MapDocument> {
	const { cancel, checkpoint } = cooperative(options); cancel();
	const connected = connectedLocationIds(out), moving = out.objects.filter(o => connected.has(o.id) && movable(o.id) && o.origin === 'generated' && o.placementState === 'generated' && o.geometry?.type === 'point');
	if (!moving.length) return out;
	const g = locationGround(out), suitable = settlementSuitability(g), key = v2LayerKey(out.generator.seed, out.generator.v2!, 'settlements');
	const interior = out.scale === 'world' ? undefined : cityInteriorWeights(g, []);
	const occupied = out.objects.filter(o => !moving.includes(o)).flatMap(o => o.geometry?.type === 'point' ? [o.geometry.point] : []);
	for (const object of moving) {
		await checkpoint(); cancel();
		const kind = object.kind as LocationKind;
		if (!LOCATION_KINDS.includes(kind)) throw new Error('This connected Location has no supported placement generator. Detach geography before changing it.');
		const scores = { ...suitable, city: suitable.city.map((v, i) => accepts(object.id, g.mesh.sites[i]!) ? v : 0), village: suitable.village.map((v, i) => accepts(object.id, g.mesh.sites[i]!) ? v : 0) };
		const counts = { city: 0, village: 0, 'natural-feature': 0, site: 0 }; counts[kind] = 1;
		const point = placeLocations(g, counts, `${key}:connected:${object.id}`, occupied, scores, [], interior)[kind].find(p => accepts(object.id, p));
		if (!point) throw new Error('No valid new position exists inside this Location’s connected footprints. Nothing was changed.');
		object.geometry = { type: 'point', point }; Object.assign(object, settlementData(kind, out.scale, key, object.id)); occupied.push(point);
	}
	cancel();
	return out;
}
export function simulation<K extends V2Simulation['kind']>(doc: MapDocument, layer: V2Layer, kind: K): Extract<V2Simulation, { kind: K }> {
	const data = doc.layers.find(l => l.kind === layer)?.simulation;
	if (!data || data.kind !== kind) throw new Error(`Region V2 ${layer} simulation is missing; regenerate its required inputs.`);
	return data as Extract<V2Simulation, { kind: K }>;
}
export async function areas(d: Domain, labels: string[], layer: V2Layer, checkpoint: Checkpoint): Promise<MapFeature[]> {
	const merged = await mergeCells(d.mesh, labels, checkpoint);
	return [...merged].filter(([, polygons]) => polygons.length).map(([kind, polygons]) => ({ id: `v2-${layer}-${kind}`, kind, geometry: { type: 'multipolygon', polygons } }));
}
/** Whether an active drawing outweighs this issue (owner's decision): a recipe's least count of ranges, rivers or lakes, or its least land,
 * that the paint leaves no room for. Generation still tries every candidate for the whole recipe first, and Messages say what fell short. */
export function paintOutweighs(issue: string): boolean {
	const made = /^(?:mountain ranges|rivers|lakes): produced (\d+), required (\d+)–/u.exec(issue);
	return made ? Number(made[1]) < Number(made[2]) : / is too small for its frame$|^no mountain range could be laid on this land$/u.test(issue);
}
/** The accepted map's shortfalls that its drawing outweighed, in the words Messages use. A map without a drawing never has one. */
export function influenceShortfallNotes(issues: readonly string[]): string[] {
	return issues.filter(paintOutweighs).map(issue => {
		const made = /^(mountain ranges|rivers|lakes): produced (\d+), required (\d+)–/u.exec(issue);
		if (!made) return issue.startsWith('no mountain') ? 'The expected mountain range could not generate: the drawing leaves no land where one fits. The drawing wins; leave more open land, or paint Mountains, to have one.' : 'This map’s land is smaller than its recipe expects for the frame, because of the drawing. The drawing wins; paint more Land to have more.';
		const [, kind, n, least] = made, one = least === '1', name = kind === 'mountain ranges' ? one ? 'mountain range' : 'mountain ranges' : one ? kind!.slice(0, -1) : kind;
		return `The expected ${name} could not ${one ? '' : 'all '}generate: the recipe asks for at least ${least} and the drawing leaves room for ${n === '0' ? 'none' : n}. The drawing wins; ${kind === 'mountain ranges' ? 'leave more open land, or paint Mountains,' : kind === 'rivers' ? 'leave more land, or paint Rivers,' : 'paint Lakes'} to have ${one ? 'one' : 'more'}.`;
	});
}
export function regionConstraintIssues(doc: MapDocument, regenerated: readonly string[] = REGION_V2_LAYERS): string[] {
	const r = doc.generator.v2!.recipe, d = simulation(doc, 'boundary', 'domain'), e = simulation(doc, 'elevation', 'elevation'), w = simulation(doc, 'water', 'drainage'), rivers = simulation(doc, 'rivers', 'rivers'), issues: string[] = [];
	const land = d.mask.filter(v => v > 0).length, sea = seaOf(d), ocean = sea.filter(Boolean).length, aspect = aspectOf(r);
	if (!land) issues.push('no land');
	// A linked child's landform, ranges, rivers and lakes are its parent's; the recipe's counts only shape what it adds.
	if (doc.generator.v2!.inherited) return issues;
	if (regenerated.includes('boundary') && !doc.generator.v2!.authoredBoundary) {
		if (land < d.mask.length * .06) issues.push('the Region footprint is too small for its frame');
		if (d.mesh.boundary.some((b, i) => b && d.mask[i]! > 0)) issues.push('the Region must lie inside its frame');
	}
	if (!doc.generator.v2!.authoredBoundary && r.constraints.landform === 'landlocked' && ocean) issues.push('landlocked requires no ocean');
	if (!doc.generator.v2!.authoredBoundary && r.constraints.landform === 'coastal' && (!ocean || !d.mesh.boundary.some((b, i) => b && sea[i]) || !d.mesh.neighbours.some((ns, i) => d.mask[i]! > 0 && ns.some(j => sea[j])))) issues.push('coastal requires ocean-contact coastline');
	if (!doc.generator.v2!.authoredBoundary && r.constraints.landform === 'island' && (!ocean || d.mesh.boundary.some((b, i) => b && d.mask[i]! > 0))) issues.push('island land must be surrounded by mapped water');
	const physical = (p: MapPoint): MapPoint => [p[0] * aspect, p[1]];
	const ranges = regenerated.includes('elevation') ? e.ridges.filter(line => d.mesh.sites.filter((p, i) => d.mask[i]! > 0 && e.heights[i]! > .55 && lineDistance(physical(p), line.map(physical)) < Math.max(.06, spacingOf(d.mask.length, aspect) * 1.5)).length >= 3).length : e.ridges.length;
	for (const [layer, name, n, range] of [['elevation', 'mountain ranges', ranges, r.constraints.mountainRanges], ['rivers', 'rivers', rivers.paths.length, r.constraints.rivers], ['water', 'lakes', w.lakes.length, r.constraints.lakes]] as const)
		if (regenerated.includes(layer) && (n < range.min || n > range.max)) issues.push(`${name}: produced ${n}, required ${range.min}–${range.max}`);
	return issues;
}

/** Check cancellation at every batch, but spend timer waits only after eight milliseconds of active work.
 * Explicit yieldWork retains its per-checkpoint contract for callers and deterministic probes. */
export function cooperative(options: GenerationOptions): { cancel: () => void; checkpoint: Checkpoint } {
	const cancel = () => { if (options.signal.aborted) throw new Error('Generation cancelled. No output was committed.'); };
	let lastYield = performance.now();
	const checkpoint = async () => {
		cancel();
		if (options.yieldWork) await options.yieldWork();
		else if (performance.now() - lastYield >= 8) {
			await new Promise<void>(resolve => {
				const abort = () => { window.clearTimeout(timer); resolve(); }, timer = window.setTimeout(() => { options.signal.removeEventListener('abort', abort); resolve(); }, 0);
				options.signal.addEventListener('abort', abort, { once: true });
			});
			lastYield = performance.now();
		}
		cancel();
	};
	return { cancel, checkpoint };
}
/** Retained placements that now lie in generated water are flagged for review; generated points and areas are not. */
export function reviewWater(out: MapDocument): void {
	const water = out.layers.find(l => l.kind === 'water')!.features;
	const d = simulation(out, 'boundary', 'domain'), outside = new Set(d.outside ?? []), locator = out.scale === 'region' && outside.size ? cellLocator(d.mesh, aspectOf(out.generator.v2!.recipe)) : undefined;
	// Generated points are placed with the water in view (a lake as a natural feature, a site just offshore); only placements the author keeps are reviewed.
	// An area contains shores and lakes by nature; only point placements are reviewed against water.
	for (const object of out.objects) if (object.geometry && object.geometry.type !== 'multipolygon' && !(object.origin === 'generated' && object.placementState === 'generated')) {
		const points = object.geometry.type === 'point' ? [object.geometry.point] : object.geometry.points;
		if (locator && points.some(p => outside.has(locator.at(p)))) {
			object.needsAttention = 'Retained placement lies outside this map’s territory; review its geometry.'; continue;
		}
		if (object.needsAttention === 'Retained placement lies outside this map’s territory; review its geometry.') delete object.needsAttention;
		const wet = points.some(p => water.some(f => f.geometry.type === 'multipolygon' && f.geometry.polygons.some(a => inside(p, a.outer) && !a.holes.some(h => inside(p, h)))));
		if (wet) object.needsAttention = 'Retained placement intersects generated water; review its geometry.';
		else if (object.needsAttention === 'Retained placement intersects generated water; review its geometry.') delete object.needsAttention;
	}
}
/** A reset clears every placement and footprint and keeps every object, Lore binding and child binding. The areas in `keep`
 * are not placements: they are the ground of child maps that existed first, and stay as they are. */
export function resetPlacements(out: MapDocument, keep: ReadonlySet<string> = new Set()): void {
	keep = new Set([...keep, ...connectedLocationIds(out), ...anchoredPointIds(out), ...handedAreaIds(out)]);
	for (const object of out.objects) if (!keep.has(object.id)) { object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; }
	// No ownership may outlive it, whichever layers were regenerated.
	const held = areasLayer(out); if (!held) return;
	const administrative = held.areas.administrative.filter(id => keep.has(id));
	if (administrative.length === held.areas.administrative.length && !held.areas.semantic.length) return;
	const index = held.areas.administrative.map(id => administrative.indexOf(id));
	held.areas = { siteCount: held.areas.siteCount, owner: held.areas.owner.map(owner => owner < 0 ? -1 : index[owner]!), administrative, semantic: [] }; held.revision++;
}
/** No Vault/UI access. Accepted upstream simulation is consumed verbatim for selective rerolls. */
/** Land and water the author painted belong to this territory, however they join the rest, and water brings a valley's width of ground: a river alone would be a ribbon of territory. Ground held out by broad painting goes. The frame's own margin stays context. */
export function claimDrawn(own: boolean[], drawing: InfluenceGuide, physical: Domain, wet: DrawnWater, aspect: number): void {
	const near = physical.mesh.neighbours, lakeCells = new Set(wet.lakes.flat()), valley = wet.courses.length ? hops(near, physical.mask.map((_, i) => wet.corridor[i]! || false)) : undefined, lakeDistance = lakeCells.size ? hops(near, physical.mask.map((_, i) => lakeCells.has(i))) : undefined, reach = INFLUENCE_WATER_GROUND / spacingOf(physical.mask.length, aspect);
	const asked = (i: number) => (valley ? valley[i]! <= reach : false) || (lakeDistance ? lakeDistance[i]! <= reach : false);
	physical.mesh.sites.forEach((p, i) => { if (!own[i] && physical.mask[i]! > 0 && !physical.mesh.boundary[i] && (drawing.land(p) > .25 || asked(i)) && Math.min(...physical.mesh.cells[i]!.flatMap(([x, y]) => [x, 1 - x, y, 1 - y])) >= .025) own[i] = true; else if (own[i] && drawing.hold(p) > .5) own[i] = false; });
}
/** A drawing's Water on this ground. Its key holds the seed alone, so the Elevation and Water stages and any reroll agree on the same cells. */
export function drawnWater(drawing: InfluenceGuide, ground: Domain, recipe: V2Recipe, seed: string): DrawnWater {
	return influenceWater(drawing, ground.mesh, ground.mask, { lakes: recipe.constraints.lakes.max, rivers: recipe.constraints.rivers.max }, seed);
}
/** A drawing's Mountains, broad relief and Water, as `elevation` takes them on this ground. */
export function drawnRelief(drawing: InfluenceGuide, ground: Domain, recipe: V2Recipe, key: string, seed: string): FixedRelief {
	return { ...influenceRelief(drawing, ground.mesh.sites, ground.mask.map(v => v > 0), recipe.constraints.mountainRanges.max, key), water: drawnWater(drawing, ground, recipe, seed), avoid: () => false };
}
export async function generateRegionV2(input: MapDocument, plan: RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	validateMap(input); if (input.generator.id !== 'region-v2' || !plan.v2) throw new Error('Region V2 requires explicit upgrade and recipe.');
	if (plan.blocked.length) throw new Error(plan.blocked.join(' '));
	const { cancel, checkpoint } = cooperative(options);
	cancel(); let lastIssues: string[] = [], waived: MapDocument | undefined;
	const keepForests = !plan.regenerated.includes('boundary') && !plan.regenerated.includes('subdivisions');
	if (plan.regenerated.includes('boundary') || plan.regenerated.includes('settlements')) { input = structuredClone(input); dropGeneratedFeatures(input, keepForests); }
	candidates: for (let attempt = 0; attempt < 4; attempt++) {
		let out = structuredClone(input); out.generator.seed = plan.seed; out.generator.v2 = structuredClone(plan.v2);
		const recipe = plan.v2.recipe, aspect = aspectOf(recipe), held = plan.v2.inherited, drawing = influenceGuide(plan.v2.influence, aspect, !!plan.v2.authoredBoundary);
		let prepared: { elevation: Elevation; water: Drainage } | undefined, pendingLocationsKey: string | undefined;
		for (const kind of REGION_V2_LAYERS) {
			if (!plan.regenerated.includes(kind)) continue;
			// Paint can take all of a candidate's land; the next candidate's coast may lie elsewhere.
			if (kind === 'elevation' && drawing && !simulation(out, 'boundary', 'domain').mask.some(v => v > 0)) { lastIssues = ['the drawing leaves no land']; continue candidates; }
			options.progress?.(`${kind}${attempt ? ` (candidate ${attempt + 1}/4)` : ''}`); await checkpoint();
			// A drawing is identified in `key` but never seeds a stream: an edit keeps this seed's mesh, coast and noise.
			const key = v2LayerKey(plan.seed, plan.v2, kind), rngKey = `${v2SeedKey(plan.seed, plan.v2, kind)}:attempt:${attempt}`; let data: V2Simulation | undefined, features: MapFeature[] = [], topology: MapAreas | undefined;
			if (kind === 'boundary') {
				let d: Domain;
				if (plan.v2.authoredBoundary) d = await polygonDomain(recipe, plan.v2.authoredBoundary.polygons, rngKey, checkpoint, drawing ? { bias: p => drawing.land(p) * INFLUENCE_COAST } : undefined);
				else if (held) d = await inheritedDomain(recipe, held, rngKey, checkpoint);
				else {
					const physical = await domain(recipe, rngKey, checkpoint, drawing ? { bias: p => drawing.land(p) * INFLUENCE_COAST } : undefined), suggested = (await territorialFootprint(physical, recipe, rngKey, checkpoint, undefined, drawing ? physical.mesh.sites.map(p => drawing.pull(p) * INFLUENCE_TERRITORY) : undefined)).domain;
					// Make physical ground once for this candidate. The boundary consumes this scaffold and the
					// physical stages accept it verbatim; later selective rerolls keep the accepted territory fixed.
					const guide = { ...plan.v2, salts: { ...plan.v2.salts, elevation: 0, water: 0, rivers: 0 } }, guideKey = (layer: V2Layer) => `${v2SeedKey(plan.seed, guide, layer)}:attempt:${attempt}`, painted = drawing ? drawnRelief(drawing, physical, recipe, guideKey('elevation'), plan.seed) : undefined;
					const locator = cellLocator(physical.mesh, aspect), e = await elevation(physical, recipe, guideKey('elevation'), checkpoint, undefined,
						physical.landform === 'island' ? painted : { ...(painted ?? { spines: [] }), avoid: p => suggested.mask[locator.at([p[0] / aspect, p[1]])]! <= 0 });
					const w = await drainage(physical.mesh, physical.mask, e.heights, recipe, guideKey('water'), checkpoint, undefined, undefined, undefined, suggested.mask.map(v => v > 0), painted?.water);
					const rivers = await riverNetwork(physical, w, recipe, guideKey('rivers'), checkpoint, undefined, undefined, painted?.water);
					const own = physical.landform === 'island' ? physical.mask.map(v => v > 0) : naturalTerritory({ mesh: physical.mesh, touching: edgeNeighbours(physical.mesh), mask: physical.mask, aspect,
						heights: e.heights, receiver: w.receiver, lakes: w.lakes, rivers, climate: { temperature: physical.mask.map(() => .5), moisture: physical.mask.map(() => .5) } }, suggested.mask.map(v => v > 0));
					if (drawing) claimDrawn(own, drawing, physical, painted!.water!, aspect);
						const outside = physical.mask.flatMap((v, i) => v > 0 && !own[i] ? [i] : []);
					d = { ...physical, mask: physical.mask.map((v, i) => v > 0 && !own[i] ? -1 : v), ...(outside.length ? { outside } : {}) };
					prepared = { elevation: e, water: ownLakes(d, w) };
				}
				data = d; features = await areas(d, d.mask.map(v => v > 0 ? 'land' : ''), kind, checkpoint);
			}
			else {
				const d = simulation(out, 'boundary', 'domain');
				if (kind === 'elevation') { const e = prepared && !plan.v2.salts.elevation ? prepared.elevation : await elevation(held ? d : physicalGround(d), recipe, rngKey, checkpoint, held, drawing ? drawnRelief(drawing, physicalGround(d), recipe, rngKey, plan.seed) : undefined); data = e;
					features = await areas(d, bands(d, e.heights.map((h, i) => d.mask[i]! > 0 ? elevationBand(h) : '')), kind, checkpoint);
					features.push(...e.ridges.map((points, i): MapFeature => ({ id: `v2-ridge-${i}`, kind: 'ridge', geometry: { type: 'polyline', points } })));
				} else if (kind === 'water') { const e = simulation(out, 'elevation', 'elevation'), w = prepared && !plan.v2.salts.elevation && !plan.v2.salts.water && plan.regenerated.includes('elevation') ? prepared.water
					: held ? await drainage(d.mesh, d.mask, e.heights, recipe, rngKey, checkpoint, held, d.outside) : ownLakes(d, await drainage(d.mesh, physicalGround(d).mask, e.heights, recipe, rngKey, checkpoint, undefined, undefined, undefined, d.mask.map(v => v > 0), drawing ? drawnWater(drawing, physicalGround(d), recipe, plan.seed) : undefined)); data = w;
					features = await areas(d, waterLabels(d, w, aspect), kind, checkpoint);
				} else if (kind === 'rivers') { const rivers = await riverNetwork(d, simulation(out, 'water', 'drainage'), recipe, rngKey, checkpoint, held, undefined, drawing ? drawnWater(drawing, physicalGround(d), recipe, plan.seed) : undefined); data = rivers;
					const total = runoff(d.mask, simulation(out, 'water', 'drainage')) || 1;
					// An inherited river keeps the class its parent gives it: a great river of the parent is not a stream here because this map is smaller.
					const parentClass = (i: number) => { const id = rivers.lineage?.[i], value = id ? held?.anchors.find(anchor => anchor.ref.id === id)?.attributes?.class : undefined; return typeof value === 'string' ? value : undefined; };
					features = rivers.paths.map((path, i) => ({ id: `v2-river-${i}`, kind: parentClass(i) ?? riverClass(rivers.flow[i]! / total, rivers.order![i]!), geometry: { type: 'polyline', points: riverPoints(d, path) }, flow: rivers.flow[i]! }));
				} else if (kind === 'climate') { const raw = await climate(d, simulation(out, 'elevation', 'elevation'), simulation(out, 'water', 'drainage'), simulation(out, 'rivers', 'rivers'), recipe, rngKey, checkpoint, held), c = drawing ? { ...raw, ...influenceCover(drawing, d.mesh.sites, d.mask, raw) } : raw; data = c;
					features = await areas(d, bands(d, c.temperature.map((t, i) => d.mask[i]! > 0 ? climateBand(t) : '')), kind, checkpoint);
				} else if (kind === 'subdivisions') {
					// Area topology, not simulation. The key carries no candidate number, so kept and regrown areas do not depend on the retry.
					const result = regenerateAreas(input, out, key, plan.placements === 'reset', plan.regenerated.includes('boundary'));
					out.childMaps = out.childMaps.filter(binding => out.objects.some(object => object.id === binding.objectId));
					if (result === 'skip' || result === 'retain') continue;
					topology = result;
				} else if (kind === 'settlements') {
					// Complete Locations after Areas has retained/refitted its topology. Forests and
					// points share the natural-feature target, as on Country, without changing stage keys.
					pendingLocationsKey = key;
				} else features = await areas(d, terrainFields(d, simulation(out, 'elevation', 'elevation'), simulation(out, 'water', 'drainage'), simulation(out, 'climate', 'climate'), recipe, key).labels, kind, checkpoint);
			}
			const previous = input.layers.find(l => l.kind === kind), layer: MapLayer = { id: previous?.id ?? `layer-${kind}`, kind, revision: (previous?.revision ?? 0) + 1, features,
				generatedWith: { seed: plan.seed, settings: { ...input.generator.settings }, key }, dependsOn: REGION_V2_DEPENDENCIES[kind].map(upstream => { const l = out.layers.find(l => l.kind === upstream)!; return { layerId: l.id, revision: l.revision }; }), ...(data ? { simulation: data } : {}), ...(topology ? { areas: topology } : {}) };
			const index = out.layers.findIndex(l => l.kind === kind); if (index < 0) out.layers.push(layer); else out.layers[index] = layer;
			// A layer added to an existing map (locations on a map made before them) starts visible in every view.
			if (index < 0 && input.layers.length) for (const view of out.views) if (!view.visibleLayers.includes(layer.id)) view.visibleLayers.push(layer.id);
		}
		// The Region's Areas stage follows Locations. Add forest areas only after both have
		// accepted their inputs, so subdivision regeneration cannot discard the new topology.
		if (pendingLocationsKey) {
			await checkpoint();
			const reset = plan.placements === 'reset', g = locationGround(out), wanted = locationTargets(out, g);
			const made = reset ? 0 : keepForests ? out.objects.filter(o => o.feature === 'forest' && areaRole(out, o.id) === 'semantic').length : generateForestAreas(out, g, v2LocationPlacementKey(pendingLocationsKey), Math.ceil(wanted.naturalFeatures / 2));
			out.objects = generatedLocations(out, pendingLocationsKey, reset, { ...wanted, naturalFeatures: wanted.naturalFeatures - made }, options.locationInputs);
			// Mountain masses name accepted high ground after the points are placed, so they never alter a point stream.
			if (!reset) generateMountainAreas(out, g, v2LocationPlacementKey(pendingLocationsKey), Math.max(1, Math.ceil(wanted.naturalFeatures / 4)));
			out.childMaps = out.childMaps.filter(binding => out.objects.some(object => object.id === binding.objectId));
		}
		lastIssues = regionConstraintIssues(out, plan.regenerated);
		// Paint outweighs a recipe minimum it leaves no room for, but only once no candidate meets the whole recipe.
		if (lastIssues.length) { if (drawing && lastIssues.every(paintOutweighs)) waived ??= out; if (attempt < 3 || !waived) continue; out = waived; }
		if (plan.placements === 'reset') resetPlacements(out, options.locationInputs); else reviewWater(out);
		if (!input.layers.length) for (const view of out.views) view.visibleLayers = out.layers.filter(l => l.kind !== 'climate').map(l => l.id);
		cancel(); validateMap(out); return out;
	}
	throw new Error(`Region V2 constraints could not be satisfied after 4 deterministic candidates: ${lastIssues.join('; ')}. Reduce the constraints or change the seed/detail. No output was committed.`);
}
