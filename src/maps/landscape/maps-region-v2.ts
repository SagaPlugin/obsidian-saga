import type { PolygonArea } from './maps-v2-mesh';
import { validateMap, type MapAreas, type MapDocument, type MapFeature, type MapLayer, type MapObject, type MapPoint } from '../maps-model';
import type { Kept } from './maps-country-v2';
import type { GenerationOptions } from './maps-generator';
import type { RegenerationPlan } from '../generation/maps-regeneration';
import { hash, random } from '../maps-primitives';
import { LOCATION_KINDS, cityInteriorWeights, countryCityTargets, regionalCityTargets, placeLocations, settlementSuitability, settlementTargets, type CityPlacementArea, type LocationGround, type LocationKind } from './maps-v2-locations';
import { areaCells, areaRole, areasLayer, handedAreaIds, largeLakes, regenerateAreas, edgeNeighbours, dropGeneratedFeatures } from './maps-v2-areas';
import { generateForestAreas } from './maps-forest';
import { generateMountainAreas } from './maps-mountain';
import { givenAreaCells, placeHandedAreas } from './maps-natural-areas';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { naturalTerritory } from './maps-v2-borders';
import { inlandCells, inlandWaterIssues, paintedOff, seaCut, withInlandWater } from './maps-v2-inland-water';
import { openSea } from './maps-v2-inland-sea';
import { ARCHIPELAGO, archipelagoShape, COASTAL_COAST, coastPlan, coastShare, islandShares, landformIssues, PENINSULA_COAST, peninsulaShape, shapedCoast, unconstrainedLandform } from './maps-v2-coast';
import { frameShare, landSize, neighbourLayout, physicalGround, ownLakes, meetBorder } from './maps-v2-domain';
import { influenceCover, influenceGuide, influenceRelief, influenceWater, INFLUENCE_COAST, INFLUENCE_CORRIDOR, INFLUENCE_CORRIDOR_CELLS, INFLUENCE_HIGHLAND, INFLUENCE_LOWLAND, INFLUENCE_RELIEF, INFLUENCE_TERRITORY, INFLUENCE_WATER_GROUND, type DrawnCourse, type DrawnWater, type InfluenceGuide } from '../influence/maps-influence-field';
import { DETAIL_SITES, distanceProvider, frameExtent, inlandWaterOf, PROTECTED_SHARE, REGION_V2_DEPENDENCIES, REGION_V2_LAYERS, semanticResolution, v2LayerKey, v2LocationPlacementKey, v2SeedKey, type LocationCounts, type RegionRecipe, type V2Layer, type V2Recipe } from './maps-v2-recipe';
import { featureLabels, irregularMesh, mergeCells, signedArea, inside, type FixedSites, type SimulationMesh, type Checkpoint } from './maps-v2-mesh';
import { anchoredPointIds, connectedLocationIds, contractOf, looseConnectedIds, sharedAreaIds, type InheritedAnchor, type InheritedGeography } from './maps-continuity';
import { clamp, smoothstep, fbm, relax, reshape, gradient, hops, components, majority, mergeSmall, sampler, surface, centred } from './maps-v2-fields';
import { classifyTerrain, classifyLegacyTerrain, terrainSupported, climateBand, elevationBand, riverClass, terrainAffinity, terrainMinimum, REGION_V2_TERRAIN, TERRAIN_SLOPE, type TerrainCell } from './maps-v2-taxonomy';

import { patchClimate } from './maps-v2-patches';
import { handedStands, makeRoom } from './maps-v2-places';
import { handedCourses, handedLakes, handedPoints, levelLakes, parentSpacing, takesWaters } from './maps-v2-courses';
import { ringIndex } from './maps-v2-rings';
import { BIOME_TERRAIN_REVISION, coverRevision, coverStream, refineClimate } from './maps-v2-climate';
 import { handedSea } from './maps-v2-sea';
import { namesWater, nameWaters } from './maps-v2-water-names';
import { asSea, holdHandedShore, lakeBodies, shoreLakes, withHandedShore } from './maps-v2-shore-lake';

export type V2Simulation =
	| { kind: 'domain'; mesh: SimulationMesh; mask: number[]; landform: string; /** Other land beyond this map's authoritative territory, ascending. Context, never owned land or sea. */ outside?: number[]; /** The large lakes: the one the recipe asks for (`maps-v2-inland-water.ts`) and seas of child maps that are lakes here (`maps-v2-shore-lake.ts`), ascending: land here, water in the Water layer. */ lake?: number[]; /** On a map that existed before its parent: every cell of the lake that was its sea, its own (also in `lake`) and those beyond its border (also in `outside`), ascending. To a parent it is still its sea. */ shore?: number[] }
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
	/** A City only: its frame is its ground, so a river of its Region enters at the frame itself. The cell it enters by is no outlet: it drains inward. */ through = false, /** The large lake it keeps of its own. */ lake?: readonly number[]): { roots: boolean[]; outlets: number[]; entering: Set<number> } {
	if (takesWaters(held)) { const beyond = new Set(outside ?? []), outlets = [...new Set(handedCourses(mesh, aspect, mask, outside, held, lake).flatMap(({ exit }) => exit !== undefined && beyond.has(exit) ? [exit] : []))], leaving = new Set([...outlets, ...handedLakes(mesh, aspect, mask, outside, held, lake).flatMap(item => item.roots)]); return { roots: mask.map((v, i) => mesh.boundary[i]! || v <= 0 && !beyond.has(i) || leaving.has(i)), outlets, entering: new Set() }; }
	const beyond = new Set(outside ?? []), open = mask.map((_, i) => beyond.has(i)), land = through ? mask.map(v => v > 0) : [];
	const entering = new Set(through ? inheritedOf(held, 'river').flatMap(river => (river.crossings ?? []).flatMap(crossing => { const cell = crossing.entering ? nearestCell(mesh, aspect, crossing.point, land) : -1; return cell >= 0 ? [cell] : []; })) : []);
	const outlets = [...new Set(inheritedOf(held, 'river').flatMap(river => (river.crossings ?? []).flatMap(crossing => { const cell = crossing.entering ? -1 : nearestCell(mesh, aspect, crossing.point, open); return cell >= 0 ? [cell] : []; })))];
	const leaving = new Set(outlets);
	return { roots: mask.map((v, i) => !entering.has(i) && (mesh.boundary[i]! || v <= 0 && !beyond.has(i) || leaving.has(i))), outlets, entering };
}
/** A linked child's domain. Its land is exactly the cells whose sites lie inside the border it was handed (its refined
 * outline, or under contract 1 the footprint): that is the mask, whatever the mesh, the detail or the seed. Beyond it the
 * parent decides: its sea stays sea, so a coast of the parent is a coast here, and its other land is `outside`, ground
 * this map neither owns nor shows. Under contract 2 the coast itself is handed down, along the very points the outline has
 * there; without one the frame shows no sea. */
export async function inheritedDomain(recipe: V2Recipe, held: InheritedGeography, key: string, checkpoint: Checkpoint, fixed?: FixedSites): Promise<Domain> {
	const aspect = aspectOf(recipe), mesh = await irregularMesh(key, SITES[recipe.detail], aspect, checkpoint, fixed), ground = held.outline ? null : inheritedField(held, 'land', aspect), outside: number[] = [];
	const inArea = (polygons: PolygonArea[]) => featureLabels(mesh, [{ id: 'area', kind: 'in', geometry: { type: 'multipolygon', polygons } }]).map(label => label === 'in'), own = held.outline ? inArea(held.outline) : null;
	const coasts = held.outline ? inheritedOf(held, 'coast').flatMap(({ geometry }) => geometry.shape === 'area' ? [inArea(geometry.polygons)] : []) : [], sea = (p: MapPoint, i: number) => coasts.length ? !coasts.some(dry => dry[i]) : !!ground && ground.nearest(p) <= 0;
	const mask = mesh.sites.map((p, i) => { if (own ? own[i] : within(held, p)) return 1; if (sea(p, i)) return -.3; outside.push(i); return -1; });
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
/** Whether the coast is the whole border: nothing lies beyond it, and no territory is cut from its land. */
export const boundedByCoast = (landform: string): boolean => landform === 'island' || landform === 'archipelago';
/** What a frame's ground is given beforehand: sites its mesh must hold, and a coast that passes through `through`
 * (normalized) with its land on the side `angle` (radians) points to, in place of the recipe's coast direction. */
export interface FrameGround { /** The share of the frame the land is to span across and down: an island's coast is fitted to it, and a Region's coast lies far enough out for it. */ span?: readonly [number, number]; fixed?: FixedSites; shore?: { angle: number; through: MapPoint }; /** Earlier inland child frames: fit the continuous coast around these cells before protecting their ground. */ inland?: readonly number[]; /** All ground of earlier child maps that has to be land, for a landform that is laid out around it. */ held?: readonly number[]; /** Frames of earlier island maps, in physical space: the coast keeps clear of them in a wide uneven curve, or they would lie in a bay cut to their square size. */ open?: readonly (readonly [number, number, number, number])[]; /** How much more or less of the frame the sea takes than its coast plan says, and a mark for another plan of the same seed. */ deeper?: number; coast?: string; /** A drawing's steer on the coast field at a point, before the coast's cleanup; positive towards land. */ bias?: (p: MapPoint) => number;
	/** A new Region or Country: the seed decides how its coast lies, and it can be a peninsula or an archipelago (`maps-v2-coast.ts`). Drawn outlines and settlements keep the plain coast. */ varied?: boolean; }
/** The land and sea of a frame. `seaward` is the way to the sea its coast lies on, `cut` how much of a territory's outline at least lies in it, and
 * `territory` the cells a peninsula holds, its border drawn back or on over the mainland (1: as laid out). */
export interface PhysicalFrame { domain: Domain; seaward?: MapPoint; cut?: number; territory?: (longer: number) => boolean[]; }
/** The stage functions below are the physical pipeline every V2 scale runs; each scale's orchestration decides what they
 * are given and what is made of their result (`generateRegionV2` here, `maps-country-v2.ts`, `maps-continent-v2.ts`). */
export async function domain(recipe: V2Recipe, key: string, checkpoint: Checkpoint, given?: FrameGround): Promise<Domain> { return (await physicalFrame(recipe, key, checkpoint, given)).domain; }
export async function physicalFrame(recipe: V2Recipe, key: string, checkpoint: Checkpoint, given?: FrameGround): Promise<PhysicalFrame> {
	const aspect = aspectOf(recipe), mesh = await irregularMesh(key, SITES[recipe.detail], aspect, checkpoint, given?.fixed);
	const rng = random(key), varied = !!given?.varied, landform = recipe.constraints.landform === 'unconstrained' ? varied && !given?.fixed ? unconstrainedLandform(key) : ['landlocked', 'coastal', 'island'][Math.floor(rng() * 3)]! : recipe.constraints.landform;
	if (landform === 'landlocked') return { domain: { kind: 'domain', mesh, mask: mesh.sites.map(() => 1), landform } };
	if (landform === 'peninsula' || landform === 'archipelago') return shapedFrame(mesh, aspect, landform, recipe, key, checkpoint, given);
	// Region-scale shape first (bays, headlands, lobes), shoreline detail second; one warped field keeps them coherent.
	const broad = fbm(key + ':coast', 3, 1.3), fine = fbm(key + ':shore', 3, 5), warp = fbm(key + ':warp', 2, 1.2);
	const angle = given?.shore ? given.shore.angle : recipe.preferences.coastDirection / 180 * Math.PI, span = aspect * Math.abs(Math.cos(angle)) + Math.abs(Math.sin(angle));
	const shapeAt = (x: number, y: number) => { const px = x * aspect, wx = px + warp(px, y) * .16, wy = y + warp(px + 31.7, y - 12.3) * .16; return broad(wx, wy) * .5 + fine(wx, wy) * .1; };
	const lean = (x: number, y: number) => ((x - .5) * aspect * Math.cos(angle) + (y - .5) * Math.sin(angle)) / span;
	// How far inland the coast lies; a given shore puts it through its point.
	let offset = given?.shore ? -(lean(given.shore.through[0], given.shore.through[1]) + shapeAt(given.shore.through[0], given.shore.through[1]) * .85) : .12;
	// The land spans most of its frame, its coast included: the sea takes about a fifth of it, along the side it lies on.
	const shaping = key + (given?.coast ?? ''), plan = varied && landform === 'coastal' ? coastPlan(shaping) : null, levelled = (field: (x: number, y: number) => number, share: number) => { const fall = mesh.sites.map(([x, y]) => field(x, y)).sort((a, b) => a - b); return -fall[Math.floor(fall.length * share)]!; };
	if (plan && !given?.shore) offset = levelled((x, y) => lean(x, y) + shapeAt(x, y) * .85, plan.share + (given?.deeper ?? 0));
	let coastAt = (x: number, y: number) => lean(x, y) + offset + shapeAt(x, y) * .85;
	if (plan) {
		// A second coast faces its own way, with bays of its own, and takes as much as the first.
		const facing = angle + plan.turn, ways = aspect * Math.abs(Math.cos(facing)) + Math.abs(Math.sin(facing)), other = (x: number, y: number) => ((x - .5) * aspect * Math.cos(facing) + (y - .5) * Math.sin(facing)) / ways + shapeAt(1 - y, x) * .85, level = plan.kind === 'corner' ? levelled(other, plan.share + (given?.deeper ?? 0)) : 0;
		const plain = coastAt, rects = given?.fixed?.keepOut ?? [], kind = shapedCoast(plan, shaping, aspect, angle, spacingOf(mesh.sites.length, aspect), (px, y) => plain(px / aspect, y), (px, y) => other(px / aspect, y) + level);
		// Around child maps that existed first the coast stays the one they leave room for; it takes its kind farther off.
		const far = (px: number, y: number) => rects.reduce((least, [x0, y0, x1, y1]) => Math.min(least, Math.hypot(Math.max(x0 - px, 0, px - x1), Math.max(y0 - y, 0, y - y1))), Infinity);
		const clear = (px: number, y: number) => (given?.open ?? []).reduce((most, [x0, y0, x1, y1]) => Math.max(most, 1 - smoothstep(1.35, 2.2, Math.hypot((px - (x0 + x1) / 2) / ((x1 - x0) / 2), (y - (y0 + y1) / 2) / ((y1 - y0) / 2)) + broad(px * 2.3 + 5.1, y * 2.3 - 3.7) * .9)), 0);
		coastAt = (x, y) => { const f = plain(x, y), share = rects.length ? smoothstep(.03, .2, far(x * aspect, y)) : 1; return (share ? f + (kind(x * aspect, y) - f) * share : f) - .9 * clear(x * aspect, y); };
	}
	// A drawing's steer, inside the range an accepted mask may hold.
	const steered = (v: number, x: number, y: number) => given?.bias ? Math.max(-2, Math.min(2, v + given.bias([x, y]))) : v;
	/** An island drawn `kx` and `ky` times narrower, and moved: the whole coast field with it, so its shape stays. */
	const island = (kx: number, ky: number, dx: number, dy: number) => mesh.sites.map(([x, y], i) => { if (mesh.boundary[i]) return -.1; const u = .5 + (x - .5 - dx) * kx, v = .5 + (y - .5 - dy) * ky, r = Math.hypot(u - .5, v - .5) * 2; return steered(Math.min(.94 - r, .6 - r + shapeAt(u, v) * 1.5), x, y); });
	let mask = landform === 'island' ? island(1, 1, 0, 0) : mesh.sites.map(([x, y]) => steered(coastAt(x, y), x, y));
	if (given?.span && landform === 'island' && !given.inland?.length) {
		mask = fitted(mesh, given.span, mask, island).mask;
	}
	if (given?.inland?.length && !given.shore) {
		// Move the continuous coast seaward, retaining its direction, bays and headlands. Stamping a child rectangle
		// onto sea would invent a straight-sided island or peninsula. Two surrounding cells keep its inland context inland.
		const held = new Set(given.inland), beside = hops(mesh.neighbours, mask.map((_, i) => held.has(i)));
		let shift = 0;
		for (let i = 0; i < mask.length; i++) if (beside[i]! <= 2 && (landform !== 'island' || !mesh.boundary[i])) shift = Math.max(shift, .025 - mask[i]!);
		if (shift > 0) for (let i = 0; i < mask.length; i++) if (landform !== 'island' || !mesh.boundary[i]) mask[i] = mask[i]! + shift;
	}
	openWater(mesh, mask);
	// Where a coast has two sides, the way to the sea lies between them.
	const towards = plan?.kind === 'corner' ? angle + plan.turn / 2 : angle, cut = plan?.cut;
	await checkpoint(); return { domain: { kind: 'domain', mesh, mask, landform }, ...(landform === 'coastal' ? { seaward: [-Math.cos(towards), -Math.sin(towards)] as MapPoint } : {}), ...(cut === undefined ? {} : { cut }) };
}
/** The frame of a new Region or Country and how its outline is laid into it, for a share of it across and down; null where its coast is its whole border. A peninsula's border lies
 * across its neck, and is what is moved to give it its length. An outline that hardly meets the sea, nearly all lies in it, or
 * cannot have the size asked for on this coast gives way to another layout of the seed, and the sea to one that takes more or less of the frame. */
export async function outlinedFrame(recipe: V2Recipe, key: string, checkpoint: Checkpoint, given: FrameGround, span: readonly [number, number], pullOf?: (mesh: SimulationMesh) => readonly number[] | undefined, /** The territory an outline gives in the end; absent, the outline itself. */ settle?: (physical: Domain, lay: (aim: readonly [number, number]) => boolean[]) => Promise<Domain>): Promise<{ physical: Domain; lay: ((aim: readonly [number, number]) => boolean[]) | null }> {
	const aspect = aspectOf(recipe), away = recipe.preferences.coastDirection / 180 * Math.PI, lengthwise = (aim: readonly [number, number]) => 1 + (aim[0] / span[0] - 1) * Math.cos(away) ** 2 + (aim[1] / span[1] - 1) * Math.sin(away) ** 2;
	let deeper = 0, best: { physical: Domain; lay: ((aim: readonly [number, number]) => boolean[]) | null } | undefined, least = Infinity, frame: PhysicalFrame | undefined;
	for (let turn = 0; turn < 8; turn++) {
		const { domain: physical, seaward, cut, territory } = frame ??= await physicalFrame(recipe, key, checkpoint, { ...given, varied: true, deeper, ...(turn >= 4 ? { coast: ':again' } : {}) }), locator = cellLocator(physical.mesh, aspect);
		if (boundedByCoast(physical.landform)) return { physical, lay: null }; if (territory) return { physical, lay: aim => territory(lengthwise(aim)) };
		const made = { physical, lay: outlineOver(physical, aspect, turn ? `${key}:again:${turn}` : key, p => locator.at(p), seaward, pullOf?.(physical.mesh), cut) };
		// An inland Region is brought to its size as its border is fitted to the ground, and around existing child maps the sea is theirs.
		if (given.fixed || physical.landform !== 'coastal' && recipe.scale === 'region') return made;
		const settled = settle ? (await settle(physical, made.lay)).mask.map(v => v > 0) : null, own = settled ?? made.lay(span), reach = frameShare({ mesh: physical.mesh, mask: own.map(Number) }), share = physical.landform === 'coastal' ? coastShare(physical.mesh, physical.mask.map((v, i) => own[i] ? v : -1), new Set(physical.mask.flatMap((v, i) => v > 0 && !own[i] ? [i] : []))) : undefined;
		const dry = share !== undefined && share < COASTAL_COAST.min, wet = share !== undefined && share > COASTAL_COAST.max, off = (dry ? COASTAL_COAST.min - share : wet ? share - COASTAL_COAST.max : 0) * 4 + Math.max(0, Math.abs(reach[0] / span[0] - 1) - .03, Math.abs(reach[1] / span[1] - 1) - .03);
		if (off < least) { least = off; best = made; } if (!off) break; await checkpoint();
		if (turn % 2 && (dry || wet) || turn === 3) { deeper = turn === 3 ? 0 : deeper + (dry ? .06 : -.04); frame = undefined; }
	}
	return best!;
}
/** `neighbourLayout` over ground whose sea can still change (`reachSea` in `maps-country-v2.ts`): the layout is kept until it does. */
function outlineOver(physical: Domain, ...rest: Parameters<typeof neighbourLayout> extends [unknown, ...infer More] ? More : never): (aim: readonly [number, number]) => boolean[] {
	let over: number[] | undefined, lay: ReturnType<typeof neighbourLayout> | undefined; return aim => { if (!lay || over !== physical.mask) { over = physical.mask; lay = neighbourLayout(physical, ...rest); } return lay(aim); };
}
/** Ocean is the water reaching the map edge: enclosed pockets return to land for hydrology to resolve, and land specks sink. */
function openWater(mesh: SimulationMesh, mask: number[]): void {
	for (const group of components(mesh.neighbours, mask.map(v => v <= 0 ? 'water' : ''))) if (!group.some(i => mesh.boundary[i])) for (const i of group) mask[i] = .02;
	const minimum = Math.max(3, Math.round(mask.length * .004));
	for (const group of components(mesh.neighbours, mask.map(v => v > 0 ? 'land' : ''))) if (group.length < minimum) for (const i of group) mask[i] = -.02;
}
/** Land bounded by its coast, drawn wider or narrower and moved until it spans `span` of the frame across and down: its whole field with it, so its shape stays. `held` says which of it counts. */
function fitted(mesh: SimulationMesh, span: readonly [number, number], first: number[], drawn: (kx: number, ky: number, dx: number, dy: number) => number[], held?: (mask: number[], at: readonly [number, number, number, number]) => readonly boolean[]): { mask: number[]; at: readonly [number, number, number, number]; miss: number } {
	const minimum = Math.max(3, Math.round(first.length * .004)), bounded = (k: number) => Math.max(.4, Math.min(2.5, k)); let mask = first, kx = 1, ky = 1, dx = 0, dy = 0, least = Infinity, best = mask, where = [1, 1, 0, 0] as const as readonly [number, number, number, number];
	for (let pass = 0; pass < 12; pass++) {
		const counts = held?.(mask, [kx, ky, dx, dy]);
		let x0 = 1, x1 = 0, y0 = 1, y1 = 0; for (const group of components(mesh.neighbours, mask.map((v, i) => v > 0 && (!counts || counts[i]) ? 'land' : ''))) if (group.length >= minimum) for (const i of group) for (const [x, y] of mesh.cells[i]!) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
		if (x1 <= x0 || y1 <= y0) break; const across = (x1 - x0) / span[0], down = (y1 - y0) / span[1], miss = Math.max(Math.abs(across - 1), Math.abs(down - 1)); if (miss < least) { least = miss; best = mask; where = [kx, ky, dx, dy]; } if (miss <= .015) break;
		kx = bounded(kx * across); ky = bounded(ky * down); dx += .5 - (x0 + x1) / 2; dy += .5 - (y0 + y1) / 2; mask = drawn(kx, ky, dx, dy);
	}
	return { mask: best, at: where, miss: least };
}
/** The frame of a peninsula or an archipelago. A few layouts of the seed are looked at, and the first that is what it is called and has its size is taken.
 * Ground of child maps that existed first is land with room around it: a peninsula is widened by it, and in an archipelago it lies on islands of its own. */
async function shapedFrame(mesh: SimulationMesh, aspect: number, landform: 'peninsula' | 'archipelago', recipe: V2Recipe, key: string, checkpoint: Checkpoint, given?: FrameGround): Promise<PhysicalFrame> {
	const n = mesh.sites.length, near = mesh.neighbours, spacing = spacingOf(n, aspect), span = given?.span ?? [PROTECTED_SHARE, PROTECTED_SHARE] as const, angle = (recipe.preferences.coastDirection + 180) / 180 * Math.PI, gap = Math.max(.035, spacing * 1.9);
	const ground = new Set(given?.held ?? given?.inland), steps = ground.size ? hops(near, mesh.sites.map((_, i) => ground.has(i))) : undefined, beside = steps?.map(v => v * spacing);
	let best: { made: PhysicalFrame; score: number } | undefined;
	for (let turn = 0; turn < 12; turn++) {
		const own = `${key}:${landform}:${turn}`, tongue = landform === 'peninsula' ? peninsulaShape(own, aspect, angle) : null, group = tongue ? null : archipelagoShape(own, aspect, gap, beside ? (px, y) => beside[cellLocator(mesh, aspect).at([px / aspect, y])]! : undefined);
		const drawn = (kx: number, ky: number, dx: number, dy: number) => { const mask = mesh.sites.map(([x, y], i) => {
			const u = (.5 + (x - .5 - dx) * kx) * aspect, v = .5 + (y - .5 - dy) * ky; let value = tongue ? tongue.land(u, v) : group!(u, v, [x, y]);
			if (group && mesh.boundary[i]) return -.1; if (group) value = Math.min(value, (Math.min(x, 1 - x, y, 1 - y) - .02) * 6);
			if (tongue && beside) value = Math.max(value, spacing * 2.6 - beside[i]!);
			return Math.max(-2, Math.min(2, value + (given?.bias?.([x, y]) ?? 0)));
		}); openWater(mesh, mask); return mask; };
		/** The peninsula's own land: what lies beyond its border, with the ground it is made around, in one piece with any island off its shore. */
		const held = (mask: number[], [kx, ky, dx, dy]: readonly [number, number, number, number], longer: number): boolean[] => mesh.sites.map(([x, y], i) => mask[i]! > 0 && !mesh.boundary[i] && Math.min(x, 1 - x, y, 1 - y) > .03 && (tongue!.own((.5 + (x - .5 - dx) * kx) * aspect, .5 + (y - .5 - dy) * ky, longer) || !!steps && steps[i]! <= 2));
		const fit = fitted(mesh, span, drawn(1, 1, 0, 0), drawn, tongue ? (mask, at) => held(mask, at, 1) : undefined), domain: Domain = { kind: 'domain', mesh, mask: fit.mask, landform };
		const made: PhysicalFrame = { domain, ...(tongue ? { territory: (longer: number) => held(domain.mask, fit.at, longer) } : {}) }; await checkpoint();
		// How far it is from what it is called, in shares, and from its size.
		let off = 0; if (tongue) { const mine = held(fit.mask, fit.at, 1), share = coastShare(mesh, fit.mask.map((v, i) => mine[i] ? v : -1), new Set(fit.mask.flatMap((v, i) => v > 0 && !mine[i] ? [i] : []))); off = Math.max(0, PENINSULA_COAST.min + .06 - share, share - PENINSULA_COAST.max + .05); }
		else { const { count: islands, largest } = islandShares(mesh, fit.mask.map(v => v > 0)); off = Math.max(0, largest - ARCHIPELAGO.largest + .04) + Math.max(0, ARCHIPELAGO.islands - islands) * .1; }
		const score = off * 4 + Math.max(0, fit.miss - .015); if (!best || score < best.score) best = { made, score }; if (!score) break;
	}
	return best!.made;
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
export function carveCourse(mesh: SimulationMesh, aspect: number, heights: number[], land: readonly boolean[], beyond: ReadonlySet<number>, line: readonly MapPoint[], outlets: readonly number[], /** Its cells, where they are already known. */ given?: readonly number[]): number[] {
	const near = mesh.neighbours, chain = given ? [...given] : courseCells(mesh, aspect, land, line);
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
/** Water that is given, with the map's own large lakes: the last of its lakes, beside those the recipe counts. */
export function withLake(water: DrawnWater | undefined, d: Pick<Domain, 'mesh' | 'lake'>): DrawnWater | undefined {
	const own = lakeBodies(d); return own.length ? { ...(water ?? { strongLakes: false, courses: [], corridor: [], strongRivers: false, firmRivers: false }), lakes: [...(water?.lakes ?? []), ...own], own: own.length } : water;
}
/** Whether a point lies in or right beside that lake, where no range is laid. */
export function besideLake(d: Pick<Domain, 'mesh' | 'lake'>, aspect: number): ((p: MapPoint) => boolean) | undefined {
	if (!d.lake?.length) return undefined; const member = new Set(d.lake), away = hops(d.mesh.neighbours, d.mesh.sites.map((_, i) => member.has(i))), locator = cellLocator(d.mesh, aspect); return p => away[locator.at([p[0] / aspect, p[1]])]! <= 3;
}
/** Relief that is given, with that lake held in it. */
export function reliefAround(d: Pick<Domain, 'mesh' | 'lake'>, aspect: number, relief: FixedRelief | undefined): FixedRelief | undefined {
	const beside = besideLake(d, aspect); return beside ? { ...(relief ?? { spines: [] }), avoid: p => beside(p) || !!relief?.avoid(p), water: withLake(relief?.water, d) } : relief;
}
/** A drawing's Water on finished relief: nothing may change heights after this, or a lake's rim would breach. */
export async function applyDrawnWater(d: Domain, heights: number[], land: readonly boolean[], water: DrawnWater, checkpoint: Checkpoint, /** Where this map's water ends, if not at its edge and its sea alone, and the courses it follows there. */ ends?: { roots: readonly boolean[]; forced: readonly number[] }): Promise<void> {
	await carveDrawnCourses(d, heights, land, water.courses, checkpoint); const painted = new Set(water.lakes.flat()); for (const lake of water.lakes) holdLake(d.mesh, heights, lake, painted);
	// A large lake runs out in one place, at the lowest of its rim, and from there the ground falls all the way: a rim that lies in a wider hollow would let it out on several sides.
	for (const lake of water.own ? water.lakes.slice(-water.own) : []) await outletOf(d, heights, land, lake, checkpoint, ends);
}
async function outletOf(d: Domain, heights: number[], land: readonly boolean[], lake: readonly number[], checkpoint: Checkpoint, ends?: { roots: readonly boolean[]; forced: readonly number[] }): Promise<void> {
	const near = d.mesh.neighbours, member = new Set(lake), rim = [...new Set([...member].flatMap(i => near[i]!))].filter(i => !member.has(i)), beside = new Set(rim), first = rim.reduce((a, b) => heights[b]! < heights[a]! || heights[b] === heights[a] && b < a ? b : a), level = heights[first]!;
	const { receiver } = await flood(d.mesh, d.mask, heights.map((h, i) => member.has(i) ? 2 : h), checkpoint, ends?.roots, ends?.forced, !!ends), way = [first]; let end = receiver[first]!; for (; end >= 0 && land[end] && !member.has(end); end = receiver[end]!) way.push(end);
	const course = way.slice(way.reduce((last, i, k) => beside.has(i) ? k : last, 0)), fall = Math.min(1e-3, Math.max(0, level - .012) / course.length);
	for (const i of rim) if (i !== course[0]) heights[i] = Math.max(heights[i]!, level + .004);
	course.forEach((i, k) => { heights[i] = Math.min(heights[i]!, level - k * fall); });
	// Past the border the parent's ground can rise again, and would back the water up into the lake.
	if (ends) for (let least = level - course.length * fall; end >= 0 && !member.has(end); end = receiver[end]!) { least = Math.max(.012, least - 1e-5); heights[end] = Math.min(heights[end]!, least); }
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
	// Under link contract 2 it is also told where the parent is mountain ground, and is given crest lines through all of it.
	const crestsHeld = held ? [...inheritedOf(held, 'ridge'), ...(held.outline ? inheritedOf(held, 'crest') : [])] : [], spine = (anchor: InheritedAnchor) => anchor.geometry.shape === 'line' ? anchor.geometry.points.map(([x, y]): MapPoint => [x * aspect, y]) : [];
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
	// Where the parent is mountain ground no slope lies far from a crest: between those it was given this map adds its own, along the same range.
	const steep = held?.outline ? mountainGround(held, d.mesh.sites, aspect) : null;
	if (steep) {
		const apart = spacing * OWN_CREST_GAP, reach = Math.max(width * .6, spacing * 1.6), laid = new Map<string, MapPoint[]>(), square = (v: number) => Math.floor(v / apart);
		const lay = (a: MapPoint, b: MapPoint) => { const pieces = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / spacing)); for (let s = 0; s <= pieces; s++) { const p: MapPoint = [a[0] + (b[0] - a[0]) * s / pieces, a[1] + (b[1] - a[1]) * s / pieces], key = `${square(p[0])},${square(p[1])}`, list = laid.get(key); if (list) list.push(p); else laid.set(key, [p]); } };
		const clear = (p: MapPoint, gap: number) => { for (let y = square(p[1]) - 1; y <= square(p[1]) + 1; y++) for (let x = square(p[0]) - 1; x <= square(p[0]) + 1; x++) if (laid.get(`${x},${y}`)?.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < gap)) return false; return true; };
		for (const c of crests) lay(c.a, c.b);
		const along = (p: MapPoint) => { let best = Infinity, heading = recipe.preferences.ridgeDirection / 180 * Math.PI; for (const line of lines) for (let k = 1; k < line.length; k++) { const a = line[k - 1]!, b = line[k]!, away = segmentDistance(p, a, b); if (away < best) { best = away; heading = Math.atan2(b[1] - a[1], b[0] - a[0]); } } return heading; };
		for (let i = 0; i < n; i++) { if (i % 256 === 255) await checkpoint();
			if (!land[i] || steep[i]! < .5 || !clear(points[i]!, apart)) continue;
			const heading = along(points[i]!), length = spacing * (5 + rng() * 5), half = (turn: number) => { const path = [points[i]!]; let at = points[i]!, way = turn; for (let k = 0; k < 4; k++) { way += (rng() - .5) * .5; const next: MapPoint = [at[0] + Math.cos(way) * length / 8, at[1] + Math.sin(way) * length / 8]; if (!onLand(next) || steep[nearest(next)]! < .5 || !clear(next, apart * .6)) break; path.push(next); at = next; } return path; };
			const path = [...half(heading + Math.PI).slice(1).reverse(), ...half(heading)]; if (path.length < 2) path.push([path[0]![0] + Math.cos(heading) * spacing, path[0]![1] + Math.sin(heading) * spacing]);
			crest(path, .8, .7, reach); path.slice(1).forEach((b, k) => lay(path[k]!, b));
		}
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
	const parentRelief = held ? inheritedField(held, 'elevation', aspect) : null, beyond = new Set(parentRelief ? d.outside ?? [] : []), leaving = held ? inheritedRoots(d.mesh, d.mask, d.outside, held, aspect, city, d.lake) : undefined;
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
		if (held!.outline) heights = await mountainRelief(d, recipe, held!, steep, raw, heights, broadly, land, beyond, leaving!.roots, checkpoint); else
		heights = heights.map((h, i) => {
			if (!land[i] && !beyond.has(i)) return 0;
			const parent = parentRelief.blend(d.mesh.sites[i]!);
			// Heights are dimensionless against a Region's nominal ground: the same residual on a City's few kilometres
			// would be a cliff, so it is restated against a Region's nominal 180 km.
			const allowance = (.008 + .085 * smoothstep(.2, .65, parent)) * (city ? Math.min(1, km / 180) : 1);
			return clamp(parent + (land[i] ? clamp((h - broadly[i]!) * .7, -allowance, allowance) : 0), .015, 1);
		});
	}
	if (takesWaters(held)) makeRoom(d.mesh, heights, land, seaOf(d), handedStands(d.mesh, aspect, d.mask, held, parentSpacing(held, aspect)));
	if (takesWaters(held)) for (const { anchor, chain } of handedCourses(d.mesh, aspect, d.mask, d.outside, held, d.lake)) { if (anchor.geometry.shape === 'line') carveCourse(d.mesh, aspect, heights, land, beyond, anchor.geometry.points, leaving!.outlets, chain); await checkpoint(); }
	else if (held) for (const river of inheritedOf(held, 'river')) {
		// An inherited river keeps its course: the cells along it lie below the ground beside them and fall all the way
		// down, so the drainage computed next follows the parent's line whatever this map's mesh or seed.
		if (river.geometry.shape !== 'line') continue;
		carveCourse(d.mesh, aspect, heights, land, beyond, river.geometry.points, leaving!.outlets);
		await checkpoint();
	}
	if (takesWaters(held)) levelLakes(d.mesh, aspect, d.mask, d.outside, held, heights, d.lake);
	if (fixed?.water) await applyDrawnWater(d, heights, land, fixed.water, checkpoint);
	// Only ranges are stored as such: the crests a parent hands down to fill its mountain ground stay in the heights, as every lesser crest does.
	const heldLines = crestsHeld.filter(anchor => spine(anchor).length >= 2), inheritedLines = heldLines.filter(anchor => anchor.ref.type === 'ridge');
	const ridges = [...lines.slice(0, inheritedLines.length), ...lines.slice(heldLines.length)].map((line, index) => {
		const anchor = inheritedLines[index], item = given[index - inheritedLines.length];
		// Do not round-trip accepted coordinates through physical space when the spine was
		// not extended. Even a last-bit change would unnecessarily change continuity hashes.
		const original = anchor?.geometry.shape === 'line' ? anchor.geometry.points : item && !item.extend.some(Boolean) ? item.points : undefined;
		return original ? original.map(([x, y]): MapPoint => [x, y]) : line.map(([x, y]): MapPoint => [clamp(x / aspect), clamp(y)]);
	});
	await checkpoint(); return { kind: 'elevation', heights, ridges, ...(held ? { lineage: inheritedLines.map(anchor => anchor.ref.id) } : {}) };
}
/** Cells between the crests a child raises itself on its parent's mountain ground: about as close as its mesh can show them apart. */
const OWN_CREST_GAP = 2;
/** How far a crest there can rise above the parent's height, and how much of the crest network's own height is taken for it. A valley is cut half as deep. */
const MOUNTAIN_RELIEF = .18, MOUNTAIN_GAIN = 2.4;
/** The widest hollow a child keeps where its parent has none, in cells of the parent. */
const OWN_HOLLOW = .25;
/** Hills on country that is no mountain on the parent stay below the height where ground counts as one. */
const HILLS_END = .585;
/** The mean height mountain ground is led towards where the parent's is lower, and the most the ground of one parent cell at its foot gives for it. */
const RANGE_STANDS = .66, FOOT_GIVES = .08;
/** How far each place lies on what the parent holds for mountain ground, 0 to 1, or null where it has none in this frame. */
function mountainGround(held: InheritedGeography, sites: readonly MapPoint[], aspect: number): number[] | null {
	const g = inheritedOf(held, 'mountain')[0]?.geometry; if (g?.shape !== 'field') return null;
	const rises = sampler(g.samples.map(s => ({ point: s.point, value: s.value > 0 ? 1 : 0 })), aspect); return sites.map(p => smoothstep(.3, .7, rises.blend(p)));
}
/** A linked child's relief under link contract 2: the parent's heights read as one surface, with what this map made of its own ground laid on
 * them. Where the parent is mountain its crests stand out in full, high and sheer enough to be mountain here too; elsewhere they stay hills.
 * Nothing is added on the whole: over each cell of the parent the mean height is the parent's, so relief doesn't drift from level to level. */
async function mountainRelief(d: Domain, recipe: V2Recipe, held: InheritedGeography, steep: readonly number[] | null, raw: readonly number[], heights: readonly number[], broadly: readonly number[], land: readonly boolean[], beyond: ReadonlySet<number>, roots: readonly boolean[], checkpoint: Checkpoint): Promise<number[]> {
	const aspect = aspectOf(recipe), sites = d.mesh.sites, field = (type: string) => { const g = inheritedOf(held, type)[0]?.geometry; return g?.shape === 'field' ? g.samples : []; }, samples = field('elevation'), parent = surface(samples, aspect);
	// Mountains and the country at their foot are read apart, so a range has a front where the parent's mountain ground ends and doesn't sag into the plain beside it.
	const rising = new Set(field('mountain').flatMap(s => s.value > 0 ? [`${s.point[0]},${s.point[1]}`] : [])), onRange = samples.map(s => rising.has(`${s.point[0]},${s.point[1]}`)), high = samples.filter((_, k) => onRange[k]), low = samples.filter((_, k) => !onRange[k]);
	const range = high.length ? surface(high, aspect) : null, country = range && low.length ? surface(low, aspect) : parent;
	const base = sites.map((p, i) => !land[i] && !beyond.has(i) ? 0 : range && steep && steep[i]! > 0 ? range(p) * steep[i]! + (steep[i]! < 1 ? country(p) * (1 - steep[i]!) : 0) : country(p)); await checkpoint();
	// Crests are taken as they were raised, before the ground was evened out for its drainage: that keeps their flanks sheer. A valley between them is cut less deep than they rise.
	const around = relax(d.mesh.neighbours, raw, land, .6, 8), soft = (v: number, limit: number) => limit * Math.tanh(v / limit);
	const own = heights.map((h, i) => { if (!land[i]) return 0;
		const most = .008 + .085 * smoothstep(.2, .65, base[i]!), limit = (steep?.[i] ?? 0) > .5 ? most : Math.min(most, Math.max(.01, HILLS_END - base[i]!)), hill = clamp((h - broadly[i]!) * .7, -limit, limit); if (!steep?.[i]) return hill;
		const rise = (raw[i]! - around[i]!) * MOUNTAIN_GAIN + hill * .5; return hill * (1 - steep[i]) + (rise > 0 ? soft(rise, MOUNTAIN_RELIEF) : soft(rise, MOUNTAIN_RELIEF / 2)) * steep[i]; });
	// A valley shut in between crests is filled up to where it drains: mountains hold no wide lakes of this map's own. Elsewhere a hollow wide enough
	// for the parent to have shown its lake is one between two of the parent's cells: only its deepest part is left.
	const widest = Math.max(3, Math.round(OWN_HOLLOW * d.mask.length / (samples.length || 1)));
	const drained = async (ground: number[]) => {
		const { filled } = await flood(d.mesh, [...d.mask], ground, checkpoint, roots), out = [...ground], wet = ground.map((h, i) => land[i] && filled[i]! - h > .004 ? 'hollow' : '');
		if (steep) for (let i = 0; i < out.length; i++) if (land[i] && steep[i]! > .5) out[i] = Math.max(out[i]!, filled[i]!);
		for (const hollow of components(d.mesh.neighbours, wet)) if (hollow.length > widest) for (const i of hollow.sort((a, b) => (filled[b]! - ground[b]!) - (filled[a]! - ground[a]!) || a - b).slice(widest)) out[i] = Math.max(out[i]!, filled[i]!);
		return out;
	};
	const made = await drained(base.map((h, i) => land[i] || beyond.has(i) ? h + own[i]! : 0));
	// A surface passes through each sample, so over the cell of a narrow range it lies lower than the range, and over the foot of one higher. Inland that is put right as well; at a coast it is the fall to the sea.
	const read = sampler(samples, aspect), inland = samples.map((s, k) => s.value > 0 && (onRange[k] || read.near(s.point, 9).every(({ i }) => samples[i]!.value > 0))), target = samples.map(s => s.value);
	// Mountain of the parent that is barely high enough there, only sheer, stands somewhat higher here, and the ground at its foot as much lower: the front is sharper and the broad height the same.
	const given = samples.map(() => 0), spare = (i: number) => Math.max(0, Math.min(FOOT_GIVES - given[i]!, samples[i]!.value - given[i]! - .05));
	samples.forEach((s, k) => { if (!onRange[k]) return; const foot = read.near(s.point, 13).flatMap(({ i }) => !onRange[i] && inland[i] ? [i] : []), room = foot.map(spare), all = room.reduce((sum, v) => sum + v, 0), rise = Math.min(clamp(RANGE_STANDS - s.value, 0, .12), all);
		if (rise > 0) { target[k]! += rise; foot.forEach((i, n) => { const v = rise * room[n]! / all; given[i]! += v; target[i]! -= v; }); } });
	const from = sites.map((p, i) => { if (!land[i]) return 0; const k = read.near(p, 1)[0]!.i; return inland[k] ? target[k]! : base[i]!; });
	const change = centred(sites, land, made.map((h, i) => land[i] ? h - from[i]! : 0), samples, aspect); await checkpoint();
	return drained(made.map((h, i) => land[i] ? clamp(from[i]! + change[i]!, .015, 1) : beyond.has(i) ? clamp(h, .015, 1) : 0));
}
/** The relief of a map that existed before its parent, made from its own recipe on its own ground, as it meets that parent now:
 * beyond its border it is the parent's, along the border it leads there, and its rivers' last reaches lie low enough that they leave where they always left. */
export async function meetParent(d: Domain, e: Elevation, recipe: V2Recipe, held: InheritedGeography, checkpoint: Checkpoint): Promise<void> {
	const aspect = aspectOf(recipe), land = d.mask.map(v => v > 0), beyond = new Set(d.outside ?? []), relief = inheritedField(held, 'elevation', aspect);
	if (relief) e.heights = meetBorder(d, aspect, e.heights, p => relief.blend(p)).map((h, i) => beyond.has(i) ? clamp(relief.blend(d.mesh.sites[i]!), .015, 1) : land[i] ? clamp(h, .015, 1) : 0);
	makeRoom(d.mesh, e.heights, land, seaOf(d), handedStands(d.mesh, aspect, d.mask, held, parentSpacing(held, aspect)));
	const { outlets, roots } = inheritedRoots(d.mesh, d.mask, d.outside, held, aspect), courses: number[][] = [];
	for (const river of inheritedOf(held, 'river')) { if (river.geometry.shape === 'line') { const chain = carveCourse(d.mesh, aspect, e.heights, land, beyond, river.geometry.points, outlets), last = chain[chain.length - 1], exit = last === undefined ? undefined : d.mesh.neighbours[last]!.find(i => outlets.includes(i)); courses.push(exit === undefined ? chain : [...chain, exit]); } await checkpoint(); }
	// Its own large lake is held again in the ground it has now, and runs out where its rivers leave.
	const own = withLake(undefined, d); if (own) await applyDrawnWater(d, e.heights, land, own, checkpoint, { roots, forced: forcedCourses(d.mesh, d.mask, courses) });
}
/** Drainage tree, accumulated runoff and lakes. A lake is the deepest connected part of a real
 * depression; when the recipe needs more, valley lakes form on flat reaches of accumulated flow.
 * In a dry recipe a depression fed by a small catchment keeps its water: its lake is terminal. */
export async function drainage(mesh: SimulationMesh, mask: number[], heights: number[], recipe: V2Recipe, key: string, checkpoint: Checkpoint, held?: InheritedGeography, outside?: readonly number[], kept?: KeptWater, lakeLand?: readonly boolean[], drawn?: DrawnWater): Promise<Drainage> {
	const land = mask.map(v => v > 0), ownLake = drawn?.own ? drawn.lakes.slice(-drawn.own).flat() : undefined, roots = held ? inheritedRoots(mesh, mask, outside, held, aspectOf(recipe), recipe.scale === 'city', ownLake) : undefined;
	const courses = [...(kept?.courses ?? [])], waters = takesWaters(held) ? handedCourses(mesh, aspectOf(recipe), mask, outside, held, ownLake) : null;
	if (waters) for (const { chain, exit } of waters) courses.push(exit === undefined ? chain : [...chain, exit]);
	else if (held) {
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
	const flooded = await flood(mesh, mask, heights, checkpoint, roots?.roots, forced, !!forced), n = heights.length; let { filled, receiver, order } = flooded;
	const rng = random(key), rain = heights.map((_, i) => land[i] ? Math.abs(signedArea(mesh.cells[i]!)) * (recipe.preferences.wetness + .1) * (.8 + rng() * .4) : 0);
	if (held && !waters) {
		// Water from upstream of this map arrives where an inherited river enters it, in this map's own units of runoff.
		const t = held.transform, scale = t.parentKm[0] * t.parentKm[1] / (t.childKm[0] * t.childKm[1]), aspect = aspectOf(recipe);
		for (const river of inheritedOf(held, 'river')) for (const crossing of river.crossings ?? []) {
			const cell = crossing.entering ? nearestCell(mesh, aspect, crossing.point, land) : -1, flow = Number(crossing.attributes?.flow);
			if (cell >= 0 && flow > 0) rain[cell] = Math.min(50, rain[cell]! + flow * scale);
		}
	}
	// A lake of the parent is a lake here, on the cells inside its outline; this map's own lakes form on the ground left.
	const away = new Set(outside ?? []), fixed = (held ? inheritedOf(held, 'lake') : []).flatMap(lake => { const g = lake.geometry; if (g.shape !== 'area') return [];
		const rings = ringIndex(g.polygons), covered = mesh.sites.flatMap((p, i) => rings.holds(p) ? [i] : []), cells = covered.filter(i => land[i]);
		// A large lake that this map, which existed first, still shows as its sea is no lake on its shore. Made again as a whole it has it as one of its own.
		if (lake.attributes?.level !== undefined && (held?.first || shownAsSea(mask, away, covered))) return [];
		// A lake smaller than this map's cells is still that lake: it takes the cell in its middle. A large one with no cell here lies beyond the border.
		if (!cells.length && waters && lake.attributes?.level === undefined) { const ring = g.polygons[0]!.outer, middle: MapPoint = [ring.reduce((sum, p) => sum + p[0], 0) / ring.length, ring.reduce((sum, p) => sum + p[1], 0) / ring.length], cell = nearestCell(mesh, aspectOf(recipe), middle, mask.map(() => true)); if (land[cell]) cells.push(cell); }
		return cells.length ? [{ id: lake.ref.id, cells }] : []; });
	// Two small lakes side by side can share a cell of this map. The first keeps it.
	if (waters) { const wet = new Set<number>(); for (const lake of fixed) { lake.cells = lake.cells.filter(i => !wet.has(i)); for (const i of lake.cells) wet.add(i); } fixed.splice(0, fixed.length, ...fixed.filter(lake => lake.cells.length)); }
	for (const lake of kept?.lakes ?? []) for(const cells of terminalGroups.get(lake.id)??[lake.cells.filter(i => land[i])])if(cells.length)fixed.push({id:lake.id,cells});
	// The map's own large lake is no second one beside the copy of it a parent has.
	if (held && ownLake) { const own = new Set(ownLake); fixed.splice(0, fixed.length, ...fixed.filter(lake => !lake.cells.some(i => own.has(i)))); }
	const reserved = new Set([...fixed.flatMap(lake => lake.cells), ...(kept?.reserved ?? []), ...(drawn?.lakes.flat() ?? [])]), great = drawn?.own ? drawn.lakes.length - drawn.own : Infinity;
	// No small lake lies against the shore of the map's own large one.
	if (ownLake) for (const i of ownLake) for (const j of mesh.neighbours[i]!) for (const k of mesh.neighbours[j]!) reserved.add(k);
	const accumulate = () => { const total = [...rain]; for (const i of [...order].reverse()) if (receiver[i]! >= 0) total[receiver[i]!]! += total[i]!; return total; };
	let accumulation = accumulate();
	if (waters) {
		const led = await leadWaters(mesh, aspectOf(recipe), mask, heights, outside, held!, waters, courses, roots!.roots, { filled, receiver, order }, rain, accumulate, checkpoint, ownLake, next => { filled = next.filled; receiver = next.receiver; order = next.order; });
		accumulation = accumulate(); for (const i of led) reserved.add(i);
		// This map's own lakes keep off the places its parent put here, and beside a lake of the parent they would only blur its shore.
		for (const lake of fixed) for (const i of lake.cells) for (const j of mesh.neighbours[i]!) reserved.add(j);
		for (const { ref, geometry } of held!.anchors) if (ref.type === 'location' && geometry.shape === 'point') { const cell = nearestCell(mesh, aspectOf(recipe), geometry.point, land); if (cell >= 0) for (const i of [cell, ...mesh.neighbours[cell]!]) reserved.add(i); }
	}
	// So they do on a map that existed before its parent, when it makes its ground anew.
	if (held?.first) for (const { cell } of handedStands(mesh, aspectOf(recipe), mask, held, parentSpacing(held, aspectOf(recipe)))) for (const i of [cell, ...mesh.neighbours[cell]!]) reserved.add(i);
	const depth = (i: number) => filled[i]! - heights[i]!, deeper = (a: number, b: number) => depth(a) > depth(b) || depth(a) === depth(b) && a < b;
	const lakeAllowed = land.map((v, i) => v && (lakeLand?.[i] ?? true));
	const depressions = new Set(heights.map((_, i) => depth(i) > .004 && lakeAllowed[i] ? i : -1).filter(i => i >= 0)), basins: number[][] = [];
	while (depressions.size) { const start = depressions.values().next().value!, basin = [start]; depressions.delete(start);
		for (let k = 0; k < basin.length; k++) for (const j of mesh.neighbours[basin[k]!]!) if (depressions.has(j) && Math.abs(filled[j]! - filled[start]!) < 1e-9) { depressions.delete(j); basin.push(j); }
		if (basin.length >= 2) basins.push(basin);
	}
	// A lake the parent would have shown is not this map's to add.
	const widest = waters ? OWN_LAKE * parentSpacing(held!, aspectOf(recipe)) ** 2 / aspectOf(recipe) : Infinity, spread = (lake: readonly number[]) => lake.reduce((sum, i) => sum + Math.abs(signedArea(mesh.cells[i]!)), 0);
	const cap = Math.min(Math.max(3, Math.round(n * (.005 + .014 * recipe.preferences.wetness))), waters ? Math.max(2, Math.floor(widest * n)) : Infinity);
	/** The same lake without the last cells it took, down to what its size allows; empty where even one cell is too much. */
	const fitting = (lake: number[]) => { while (lake.length && spread(lake) > widest) lake.pop(); return lake; };
	const natural = basins.map(basin => {
		const member = new Set(basin), lake = [basin.reduce((a, b) => deeper(b, a) ? b : a)], taken = new Set(lake), size = Math.min(cap, Math.max(2, Math.ceil(basin.length * .7)));
		if (waters) while (lake.length < size) {
			// It grows round: the cell with most of the lake beside it first, the deepest of those. Taken by depth alone it follows every valley and becomes a maze.
			let next = -1, beside = 0; for (const i of lake) for (const j of mesh.neighbours[i]!) { if (!member.has(j) || taken.has(j)) continue; const shared = mesh.neighbours[j]!.filter(k => taken.has(k)).length / mesh.neighbours[j]!.length; if (next < 0 || shared > beside + 1e-9 || Math.abs(shared - beside) <= 1e-9 && deeper(j, next)) { next = j; beside = shared; } }
			if (next < 0 || lake.length > 5 && beside < .3) break; lake.push(next); taken.add(next);
		}
		else while (lake.length < size) {
			let next = -1;
			for (const i of lake) for (const j of mesh.neighbours[i]!) if (member.has(j) && !taken.has(j) && (next < 0 || deeper(j, next))) next = j;
			if (next < 0) break; lake.push(next); taken.add(next);
		}
		return { lake: waters ? fitting(lake) : lake, basin };
	}).filter(({ lake }) => lake.length >= (waters ? 1 : 2) && !lake.some(i => reserved.has(i)));
	const volume = (lake: number[]) => lake.reduce((sum, i) => sum + depth(i), 0);
	natural.sort((a, b) => volume(b.lake) - volume(a.lake) || a.lake[0]! - b.lake[0]!);
	// Painted lakes come first, each whole and whatever its size. Each stands for one of the recipe's own lakes; Strong ones for all but its minimum.
	const painted = (drawn?.lakes ?? []).map(cells => { const lake = [...cells].sort((a, b) => (deeper(a, b) ? -1 : 1)), level = filled[lake[0]!]!, basin = [lake[0]!], member = new Set(basin);
		for (let k = 0; k < basin.length; k++) for (const j of mesh.neighbours[basin[k]!]!) if (!member.has(j) && depth(j) > .004 && Math.abs(filled[j]! - level) < 1e-9) { member.add(j); basin.push(j); }
		return { lake, basin }; });
	const asked = Math.max(recipe.constraints.lakes.min, Math.round(recipe.constraints.lakes.max * recipe.preferences.wetness)), extra = drawn?.own ?? 0, standing = painted.length - extra, desired = extra + (!standing ? asked : Math.max(drawn!.strongLakes ? recipe.constraints.lakes.min : asked, standing)), chosen = [...painted, ...natural.slice(0, desired - painted.length)], lakes = chosen.map(item => item.lake);
	if (lakes.length < desired) {
		const coast = hops(mesh.neighbours, land.map(v => !v));
		const candidates = lakeAllowed.flatMap((v, i) => v && !reserved.has(i) && !mesh.boundary[i] && receiver[i]! >= 0 && land[receiver[i]!] && coast[i]! >= 3 && heights[i]! < .45
			? [{ i, score: Math.sqrt(accumulation[i]!) / (.01 + filled[i]! - filled[receiver[i]!]!) }] : []).sort((a, b) => b.score - a.score || a.i - b.i);
		let apart = hops(mesh.neighbours, land.map((_, i) => lakes.some(lake => lake.includes(i))));
		for (const { i } of candidates) {
			if (lakes.length >= desired) break; if (apart[i]! < 5) continue;
			const feeders = mesh.neighbours[i]!.filter(j => receiver[j] === i && lakeAllowed[j] && !mesh.boundary[j] && !reserved.has(j)).sort((a, b) => accumulation[b]! - accumulation[a]! || a - b);
			if (!feeders.length) continue;
			const made = [i, ...feeders.slice(0, 2)]; if (waters && !fitting(made).length) continue; lakes.push(made); apart = hops(mesh.neighbours, land.map((_, j) => lakes.some(lake => lake.includes(j))));
		}
		await checkpoint();
	}
	const dryness = .45 - recipe.preferences.wetness, rainfall = rain.reduce((sum, v) => sum + v, 0) || 1, terminal: number[] = [];
	if (dryness > 0) chosen.forEach(({ lake, basin }, index) => {
		// The large lake keeps its outlet however dry the map is.
		if (index >= great && index < painted.length) return;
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
/** Whether a map shows most of what a parent calls a large lake as sea: one that existed first, until it is made again. */
export const shownAsSea = (mask: readonly number[], outside: ReadonlySet<number>, cells: readonly number[]): boolean => { let sea = 0, land = 0; for (const i of cells) if (mask[i]! > 0) land++; else if (!outside.has(i)) sea++; return sea > land; };
/** The largest lake a linked child adds of its own, in cells of its parent (contract 2). */
const OWN_LAKE = .42;
/** A stream of a linked child's own that carries more than this share of all its water is a river, and rivers cross its border only where the parent says so. */
const OWN_EXIT = .025;
/** Water across a linked child's border (contract 2). The handed rivers arrive with what they carry on the parent, and leave with it: what this map's own rain does not make up comes in along their course.
 * A larger stream of the map's own that would leave anywhere else is led over the lowest ground to the nearest handed river or the sea instead. Returns the cells of those ways, where no lake
 * belongs. `rain` is changed in place; a new drainage is given to `renew`. */
async function leadWaters(mesh: SimulationMesh, aspect: number, mask: readonly number[], heights: readonly number[], outside: readonly number[] | undefined, held: InheritedGeography, waters: ReturnType<typeof handedCourses>, courses: (readonly number[])[], roots: readonly boolean[], first: { filled: number[]; receiver: number[]; order: number[] }, rain: number[], accumulate: () => number[], checkpoint: Checkpoint, ownLake: readonly number[] | undefined, renew: (next: { filled: number[]; receiver: number[]; order: number[] }) => void): Promise<Set<number>> {
	const t = held.transform, scale = t.parentKm[0] * t.parentKm[1] / (t.childKm[0] * t.childKm[1]), beyond = new Set(outside ?? []), land = mask.map(v => v > 0), led = new Set<number>(), large = handedLakes(mesh, aspect, mask, outside, held, ownLake), wet = new Set(large.flatMap(lake => lake.cells)), given = new Set([...waters.flatMap(({ exit }) => exit === undefined ? [] : [exit]), ...large.flatMap(lake => lake.roots)]);
	const natural = accumulate(); for (const { chain, from, enters } of waters) rain[chain[0]!]! += Math.max(0, from * scale - (enters ? 0 : natural[chain[0]!]!));
	let receiver = first.receiver; const onCourse = new Set(waters.flatMap(({ chain }) => chain));
	for (let round = 0; round < 4 && (onCourse.size || land.some((v, i) => v && mesh.neighbours[i]!.some(j => !land[j] && !beyond.has(j)))); round++) {
		const flow = accumulate(), own = new Set(onCourse), total = land.reduce((sum, v, i) => sum + (v && (receiver[i]! < 0 || !land[receiver[i]!]) ? flow[i]! : 0), 0);
		const stray = land.flatMap((v, i) => v && beyond.has(receiver[i]!) && !given.has(receiver[i]!) && !own.has(i) && flow[i]! > total * OWN_EXIT ? [i] : []).sort((a, b) => flow[b]! - flow[a]! || a - b); if (!stray.length) break;
		for (const start of stray) {
			const way = lowestWay(mesh, aspect, land, beyond, heights, start, i => onCourse.has(i) || led.has(i) || wet.has(i)); if (!way) continue;
			courses.push(way); for (const i of way) if (land[i] && !onCourse.has(i)) led.add(i);
		}
		const next = await flood(mesh, [...mask], [...heights], checkpoint, roots, forcedCourses(mesh, mask, courses), true); receiver = next.receiver; renew(next); await checkpoint();
	}
	// The least river first, so that a greater one already has what its tributaries bring.
	for (const { chain, to } of [...waters].filter(item => item.to !== undefined).sort((a, b) => a.to! - b.to!)) { const short = to! * scale - accumulate()[chain[chain.length - 1]!]!; if (short > 0) for (const i of chain) rain[i]! += short / chain.length; }
	await checkpoint(); return led;
}
/** The way of least climb from a cell to the first cell `goal` accepts, or to the sea beside the land. */
function lowestWay(mesh: SimulationMesh, aspect: number, land: readonly boolean[], beyond: ReadonlySet<number>, heights: readonly number[], start: number, goal: (cell: number) => boolean): number[] | null {
	const cost = new Map([[start, 0]]), back = new Map<number, number>(), done = new Set<number>(), sites = mesh.sites, rim = (i: number) => mesh.neighbours[i]!.some(j => beyond.has(j));
	for (;;) {
		let at = -1, least = Infinity; for (const [i, v] of cost) if (!done.has(i) && (v < least || v === least && i < at)) { at = i; least = v; } if (at < 0) return null;
		if (at !== start && (goal(at) || !land[at])) { const out = [at]; for (let i = at; i !== start;) { i = back.get(i)!; out.unshift(i); } return out; } done.add(at);
		for (const j of mesh.neighbours[at]!) { if (done.has(j) || beyond.has(j)) continue; const next = least + Math.hypot((sites[j]![0] - sites[at]![0]) * aspect, sites[j]![1] - sites[at]![1]) * (1 + 40 * Math.max(0, heights[j]! - heights[start]!)) * (land[j] && rim(j) ? 2.5 : 1); if (next < (cost.get(j) ?? Infinity)) { cost.set(j, next); back.set(j, at); } }
	}
}
/** Water a map keeps as it is given beside what it makes itself: the lakes and rivers of child maps that existed first.
 * `lakes` name their cells; `reserved` cells take no lake of the map's own; a river in `rivers` is traced first, from its
 * `start` cell down the drainage, as an inherited river is; `blocked` cells carry no river of the map's own. `courses` are
 * chains of neighbouring cells, each draining into the next: the drainage follows them exactly, so a kept river runs where
 * its own map has it and leaves where it leaves, and no relief has to be changed to make it. A river's `exit` is the last
 * of its own map's cells on a course that leaves that map. Water of the ground beside kept cells may drain across them: it
 * is flow, not a river, because `blocked` cells carry none of the map's own. */
export interface KeptWater { lakes?: { id: string; cells: number[]; terminal?: boolean }[]; reserved?: readonly number[]; rivers?: { id: string; start: number; exit?: number }[]; blocked?: readonly number[]; /** Cells no river of the map's own may join either: the land of a child map (contract 2), which shows no such inflow. */ closed?: readonly number[]; courses?: readonly (readonly number[])[]; }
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
	const waters = takesWaters(held) ? handedCourses(d.mesh, aspect, d.mask, d.outside, held, d.lake) : null;
	const starts = waters ? waters.map(({ id, chain }) => ({ id, start: chain[0]! })) : (held ? inheritedOf(held, 'river') : []).flatMap(river => { const g = river.geometry, start = g.shape === 'line' ? nearestCell(d.mesh, aspect, g.points[0]!, land) : -1; return start >= 0 ? [{ id: river.ref.id, start }] : []; });
	// A handed river is as great as it becomes, not as it begins, and their list is in that order already.
	if (!waters) starts.sort((a, b) => flowAt[b.start]! - flowAt[a.start]! || (a.id < b.id ? -1 : 1));
	// Kept rivers come in the order they are given, the greatest first, so a tributary joins its trunk and not the other way round.
	for (const river of kept?.rivers ?? []) if (river.start >= 0 && land[river.start]) starts.push(river);
	const blocked = new Set(kept?.blocked ?? []), closed = new Set(kept?.closed ?? []);
	// A river its parent doesn't draw is handed down from where it has gathered enough to matter there, which can be right at the border. On this map it rises on the slopes above, as its own rivers do, clear of every other handed river.
	const rising = new Set((waters ?? []).flatMap(({ anchor, enters, id }) => anchor.ref.type === 'undrawn-river' && !enters ? [id] : [])), above = rising.size ? water.receiver.reduce<number[][]>((list, r, i) => { if (r >= 0 && land[i]) list[r]!.push(i); return list; }, Array.from({ length: n }, () => [])) : [], courses = new Set(rising.size ? waters!.flatMap(({ chain }) => chain) : []), trickle = total * (.004 + (1 - recipe.preferences.riverProminence) * .012) * .06;
	for (const { id, start } of starts) {
		if (taken.has(start)) continue;
		const path = [start]; let end = -1;
		for (let at = start; ;) { const next = water.receiver[at]!; if (next < 0) break; if (!land[next] || taken.has(next)) { end = next; break; } path.push(next); at = next; }
		const last = path[path.length - 1]!; if (end >= 0) path.push(end); if (path.length < 2) continue;
		if (rising.has(id)) for (let at = start; ;) { const next = above[at]!.filter(i => !taken.has(i) && !courses.has(i) && !path.includes(i) && !blocked.has(i) && flowAt[i]! >= trickle).sort((a, b) => flowAt[b]! - flowAt[a]! || a - b)[0]; if (next === undefined) break; path.unshift(next); at = next; }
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
			if (closed.has(water.receiver[mouth]!) || blocked.has(water.receiver[mouth]!) && !taken.has(water.receiver[mouth]!)) continue;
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
	// The river that leaves a large lake is shown however little it carries: it takes the place of the least of the map's own where the recipe allows no more.
	const shore = new Set(d.shore), along = new Set(paths.flat()); for (const body of recipe.constraints.rivers.max ? lakeBodies(d).filter(cells => !shore.has(cells[0]!)) : []) {
		const wet = new Set(body), last = body.find(i => water.receiver[i]! >= 0 && !wet.has(water.receiver[i]!)); if (last === undefined || paths.some(path => path.some((i, k) => wet.has(i) && k + 1 < path.length && !wet.has(path[k + 1]!)))) continue;
		if (paths.length - fixed.length >= recipe.constraints.rivers.max) { paths.pop(); flow.pop(); mouths.pop(); along.clear(); for (const i of paths.flat()) along.add(i); }
		const path = [last]; let end = -1; for (let at = last; ;) { const next = water.receiver[at]!; if (next < 0) break; path.push(next); if (!land[next] || along.has(next)) { end = next; break; } at = next; }
		const mouth = path[path.length - (end < 0 ? 1 : 2)]!; paths.push(path); flow.push(flowAt[mouth]!); mouths.push(mouthOf(mouth, end)); for (const i of path) along.add(i);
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
/** What a river of a linked child is called: what its parent calls it, or by its share of this map's water. One of its own that leaves over the border is a stream there, whatever it is here (contract 2). */
export function riverKinds(d: Domain, rivers: Rivers, total: number, held?: InheritedGeography): (index: number) => string {
	const handed = new Map((held?.anchors ?? []).map(anchor => [anchor.ref.id, anchor.attributes?.class] as const));
	return i => { const id = rivers.lineage?.[i], given = id ? handed.get(id) : undefined, own = riverClass(rivers.flow[i]! / total, rivers.order![i]!); return typeof given === 'string' ? given : id && own === 'stream' ? 'river' : !id && takesWaters(held) && rivers.mouths?.[i] === 'frame' ? 'stream' : own; };
}
/** The line each river of a map is drawn along. */
export function riverLines(d: Domain, rivers: Rivers, aspect: number, held?: InheritedGeography): MapPoint[][] {
	const courses = takesWaters(held) ? new Map(handedCourses(d.mesh, aspect, d.mask, d.outside, held, d.lake).map(course => [course.id, course])) : null; return rivers.paths.map((path, i) => courses ? handedPoints(d, path, courses.get(rivers.lineage?.[i] ?? ''), aspect) : riverPoints(d, path));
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
/** Ocean depth follows distance from land; undersized bands join their neighbour, lakes never merge. A linked child has the depths its parent shows instead (`maps-v2-sea.ts`):
 * a corner of deep sea cut off by its frame is no scrap there, so only single cells are tidied. */
export function waterLabels(d: Domain, w: Drainage, aspect: number, held?: InheritedGeography): string[] {
	const n = d.mask.length, lake = new Set(w.lakes.flat()), salt = new Set((w.terminal ?? []).flatMap(t => w.lakes[t]!)), offshore = hops(d.mesh.neighbours, d.mask.map(v => v > 0)), spacing = spacingOf(n, aspect);
	const shelf = Math.max(1, Math.round(.06 / spacing)), deep = Math.max(shelf + 2, Math.round(.17 / spacing));
	const given = handedSea(d, held), sea = seaOf(d), labels = d.mask.map((v, i) => v > 0 ? lake.has(i) ? salt.has(i) ? 'salt-lake' : 'lake' : '' : !sea[i] ? '' : given ? given[i]! : offshore[i]! <= shelf ? 'ocean-shallow' : offshore[i]! > deep ? 'ocean-deep' : 'ocean');
	return mergeSmall(d.mesh.neighbours, labels, label => label.endsWith('lake') ? 0 : given ? 3 : Math.max(4, Math.round(n * .01)), (from, to) => from.endsWith('lake') || to.endsWith('lake') ? 0 : 1);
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
/** Relative relief, not altitude alone, separates mountain slopes from a high plateau: the greatest less the least height around each cell of dry ground. */
export function relativeRelief(d: Domain, heights: readonly number[], ground: readonly boolean[], recipe: V2Recipe): number[] {
	const aspect = aspectOf(recipe), n = d.mask.length, near = d.mesh.neighbours;
	// A bounded grid reads a ~2 km base at Region resolution, or several cells on coarser
	// maps. 0.05 is approximately 300 m on the generator's nominal 6 km relief span;
	// stored heights remain dimensionless, not a new absolute-altitude authority.
	const reliefSize = Math.max(1 / recipe.extent.heightKm, spacingOf(n, aspect) * 1.5), columns = Math.max(1, Math.ceil(aspect / reliefSize)), rows = Math.max(1, Math.ceil(1 / reliefSize));
	const floor = new Float64Array(columns * rows).fill(Infinity), ceiling = new Float64Array(columns * rows), cx = (x: number) => Math.min(columns - 1, Math.floor(x * aspect / reliefSize)), cy = (y: number) => Math.min(rows - 1, Math.floor(y / reliefSize));
	d.mesh.sites.forEach(([x, y], i) => { if (ground[i]) { const k = cy(y) * columns + cx(x); floor[k] = Math.min(floor[k]!, heights[i]!); ceiling[k] = Math.max(ceiling[k]!, heights[i]!); } });
	const relief = d.mesh.sites.map(([x, y], i) => {
		let low = heights[i]!, high = low; const gx = cx(x), gy = cy(y);
		for (let dy = Math.max(0, gy - 1); dy <= Math.min(rows - 1, gy + 1); dy++) for (let dx = Math.max(0, gx - 1); dx <= Math.min(columns - 1, gx + 1); dx++) { low = Math.min(low, floor[dy * columns + dx]!); high = Math.max(high, ceiling[dy * columns + dx]!); }
		return high - low;
	});
	// A sub-kilometre high patch is a hill; never force it into a mountain label.
	for (const group of components(near, ground.map((dry, i) => dry && relief[i]! >= .05 && heights[i]! >= .5 ? 'relief' : ''))) {
		const footprintKm2 = group.reduce((sum, i) => sum + Math.abs(signedArea(d.mesh.cells[i]!)), 0) * recipe.extent.widthKm * recipe.extent.heightKm;
		if (footprintKm2 < 2) for (const i of group) relief[i] = 0;
	}
	return relief;
}
/** Physical inputs, per-cell classification and adjacency-aware cleanup of the terrain layer. Pure
 * and free of retry state, so diagnostics and tests re-derive every stage from accepted simulation. */
export function terrainFields(d: Domain, e: Elevation, w: Drainage, c: Climate, recipe: V2Recipe, key: string, held?: InheritedGeography): TerrainFields {
	const aspect = aspectOf(recipe), n = d.mask.length, near = d.mesh.neighbours, lake = new Set(w.lakes.flat()), total = runoff(d.mask, w) || 1;
	const sea = seaOf(d), p = recipe.preferences, patches = fbm(coverStream(key), 2, 2.2), biome = BIOME_CLIMATE[p.biome], cover = coverRevision(key), expanded = cover !== null, cold = cover === BIOME_TERRAIN_REVISION,
		// Forest grows in the cold now, so a Tundra choice asks for open ground as Grassland does.
		forest = (p.forest - .5) * .36 + (biome.forest ?? (cold && p.biome === 'tundra' ? -.14 : 0));
	// On a World a gradient per map height is a far gentler slope on the ground than on any smaller map: without this every coast was a sea cliff and every upland a mountain side.
	const ground = d.mask.map((v, i) => v > 0 && !lake.has(i)), localShore=recipe.scale==='city'&&(sea.some(Boolean)||lake.size>0), measured = gradient(d.mesh.sites.map(([x, y]): MapPoint => [x * aspect, y]), localShore?near.map(row=>row.filter(i=>ground[i])):near, e.heights).slope, steepness = semanticResolution(recipe).slope, slope = steepness === undefined ? measured : measured.map(v => v * steepness);
    // Sea/lake sample heights are not a land-side gradient. Preserve genuinely
    // inherited cliff ground rather than manufacturing a cliff at every shore.
    const cliff=held?.anchors.find(a=>a.ref.type==='sea-cliff')?.geometry;
    if(localShore&&cliff?.shape==='field') {const field=sampler(cliff.samples,aspect);for(let i=0;i<n;i++)if(ground[i]&&field.nearest(d.mesh.sites[i]!)>0)slope[i]=Math.max(slope[i]!,TERRAIN_SLOPE.steep);}
	const relief = relativeRelief(d, e.heights, ground, recipe);
	// Earlier accepted terrain used preset rank ranges. Expanded terrain reads absolute
	// accepted Climate; its producing key decides interpretation for every consumer.
	const within = (values: readonly number[], range: readonly [number, number] | undefined, nudge: number) => range ? reshape(values, ground, u => clamp(range[0] + (range[1] - range[0]) * u + nudge)) : values;
	const humidity = expanded ? c.moisture : within(c.moisture, biome.moisture, (p.moisture - .5) * .12), warmth = expanded ? c.temperature : within(c.temperature, biome.temperature, (p.temperature - .5) * .08);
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
	const raw = cells.map(cell => cell ? (expanded ? classifyTerrain(cell, cold) : classifyLegacyTerrain(cell)) : ''), bound = (label: string) => !REGION_V2_TERRAIN[label]!.absorbs;
	// Cleanup: a stray cell follows its neighbours, then undersized areas join the neighbour they share the most physically similar
	// border with (family, then realm, preferred). Bound kinds keep their cells and never gain one.
	const alike = (i: number, j: number) => 1 / (1 + Math.abs(e.heights[i]! - e.heights[j]!) * 6 + Math.abs(c.moisture[i]! - c.moisture[j]!) * 3 + Math.abs(c.temperature[i]! - c.temperature[j]!) * 3);
	// A map of more ground keeps larger masses: the smallest area a kind may hold grows with the physical extent (a Region: unchanged).
	const mass = semanticResolution(recipe).mass;
	const supported = (label: string, i: number) => expanded ? !!cells[i] && terrainSupported(label, cells[i], cold) : REGION_V2_TERRAIN[label]?.family !== 'mountain' || relief[i]! >= .05;
	const labels = mergeSmall(near, majority(near, raw, (label, i) => !bound(label) && !bound(raw[i]!) && supported(label, i)), label => terrainMinimum(label, n) * mass, terrainAffinity, alike, supported);
	return { slope, wetness, cells, raw, labels };
}

const importedCover = new WeakMap<readonly MapFeature[], string[]>();
/** The fields a map's consumers read. Slope and wetness are always derived; a generated map's cover is its classifier's, and an imported map's is what its
 * Terrain polygons hold, each a union of whole cells, so nothing the author accepted is reclassified. Nothing here is stored. */
export function acceptedTerrain(doc: MapDocument, d: Domain, e: Elevation, w: Drainage, c: Climate, key: string): TerrainFields {
	const fields = terrainFields(d, e, w, c, doc.generator.v2!.recipe, key), labels = importedLabels(doc, d);
	return labels ? { ...fields, raw: labels, labels } : fields;
}
/** The cover an imported map holds for each cell, or null for a generated one. */
export function importedLabels(doc: MapDocument, d: Domain): string[] | null {
	const features = doc.generator.v2?.imported && doc.layers.find(l => l.kind === 'terrain')?.features; if (!features) return null;
	// Read at each cell's middle: an imported site may lie exactly on the frame, on the edge of its own polygon.
	let labels = importedCover.get(features); if (!labels) { labels = featureLabels(d.mesh, features, d.mesh.cells.map(ring => [ring.reduce((sum, p) => sum + p[0], 0) / ring.length, ring.reduce((sum, p) => sum + p[1], 0) / ring.length])); importedCover.set(features, labels); }
	return labels;
}

/** What the locations layer reads: the accepted simulation of every physical layer and the cleaned terrain kinds. */
export function locationGround(doc: MapDocument): LocationGround {
	const d = simulation(doc, 'boundary', 'domain'), e = simulation(doc, 'elevation', 'elevation'), w = simulation(doc, 'water', 'drainage'), r = simulation(doc, 'rivers', 'rivers');
	const recipe = doc.generator.v2!.recipe, c = simulation(doc, 'climate', 'climate'), terrain = acceptedTerrain(doc, d, e, w, c, doc.layers.find(l => l.kind === 'terrain')?.generatedWith?.key ?? '');
	// A lake that reaches beyond a Country's border counts by the part inside it.
	const lakes = d.outside ? w.lakes.map(lake => lake.filter(i => d.mask[i]! > 0)).filter(lake => lake.length) : w.lakes;
	const large = new Set(largeLakes(doc).flatMap(k => w.lakes[k]!));
	return { mesh: d.mesh, mask: d.mask, ...(d.outside ? { outside: new Set(d.outside) } : {}), offshoreSites: doc.scale !== 'region', heights: e.heights, slope: terrain.slope, labels: terrain.labels, lakes, ...(large.size ? { large } : {}), accumulation: w.accumulation, runoff: runoff(d.mask, w),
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
	releaseMisplaced(out); const connected = connectedLocationIds(out), anchored = anchoredPointIds(out);
	for (const id of locationInputs ?? []) connected.add(id);
	// A bottom-up proposal has projected points before the paired link is accepted.
	for (const o of out.objects) if (out.generator.v2?.protected?.some(b => o.id.startsWith(`city-${b.childMapId}-`))) connected.add(o.id);
	// Areas can have lost their topology in an earlier reset stage. Keep their
	// identities here so resetPlacements clears their footprints instead of deleting them.
	const bound = new Set([...out.childMaps.map(binding => binding.objectId), ...out.layers.flatMap(l => l.routes?.nodes.flatMap(n => n.objectId ? [n.objectId] : []) ?? [])]), kept = out.objects.filter(o => connected.has(o.id) || anchored.has(o.id) || o.placementState === 'pinned' || o.origin === 'authored' || o.placementState === 'unplaced' || o.geometry?.type === 'multipolygon' || !!areaRole(out, o.id) || namesWater(o) && (o.lorePath || o.name || bound.has(o.id)));
	const movers = out.objects.filter(o => !kept.includes(o) && (o.lorePath || bound.has(o.id)) && o.placementState === 'generated' && o.origin === 'generated');
	const kindOf = (o: MapObject): LocationKind => (LOCATION_KINDS as readonly string[]).includes(o.kind) ? o.kind as LocationKind : o.kind === 'settlement' ? 'village' : 'site';
	const g = groundForPlaces(out), recipe = out.generator.v2!.recipe, suitable = settlementSuitability(g), territorial = locationTerritories(out), targets = settlementTargets(g, recipe, suitable, territorial.territories, out.generator.seed + ':' + (out.generator.v2!.salts.settlements ?? 0));
	const wanted = counted ? { ...targets, naturalFeatures: counted.naturalFeatures, sites: counted.sites } : targets, fresh: Record<LocationKind, number> = reset ? { 'city': 0, 'village': 0, 'natural-feature': 0, 'site': 0 }
		: { 'city': wanted.cities, 'village': wanted.villages, 'natural-feature': wanted.naturalFeatures, 'site': wanted.sites };
	if (!reset) for (const kind of LOCATION_KINDS) fresh[kind] = Math.max(0, fresh[kind] - kept.filter(o => connected.has(o.id) && o.kind === kind && o.geometry?.type === 'point').length);
	// On the ground of a child map that existed first this map places nothing of its own but a city, so it asks for as much less.
	const first = reset ? [] : firstAreaIds(out).flatMap(id => areaCells(out, id) ?? []);
	if (first.length) { const land = g.mask.filter(v => v > 0).length, left = 1 - first.filter(i => g.mask[i]! > 0).length / (land || 1); for (const kind of ['village', 'natural-feature', 'site'] as const) fresh[kind] = Math.round(fresh[kind] * left); }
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
const firstAreaIds = (out: MapDocument): string[] => (out.generator.v2?.protected ?? []).filter(block => contractOf(block) >= 2).map(block => block.objectId);
/** The ground new places are chosen on. What a child map that existed first shows is left to that map (contract 2 of its block), and what a linked child was handed stays as the two maps share it. */
function groundForPlaces(out: MapDocument): LocationGround {
	const ids = new Set([...firstAreaIds(out), ...sharedAreaIds(out)]); return ids.size ? { ...locationGround(out), reserved: new Set([...ids].flatMap(id => areaCells(out, id) ?? [])) } : locationGround(out);
}
/** Points that name a piece of this map's ground, held by its child maps, whose ground is no longer that: a lake that is gone, falls without a river. The map keeps them only while they are true. */
function releaseMisplaced(out: MapDocument): void {
	const loose = looseConnectedIds(out), list = out.objects.filter(o => loose.has(o.id) && o.kind === 'natural-feature' && o.feature && o.geometry?.type === 'point' && o.origin === 'generated' && o.placementState === 'generated'); if (!list.length) return;
	const g = locationGround(out), locator = cellLocator(g.mesh, g.aspect), lake = new Set(g.lakes.flat()), water = new Set(g.rivers.flat()), family = (i: number) => REGION_V2_TERRAIN[g.labels[i]!]?.family ?? '';
	const large = new Set(g.large), holds = (feature: string, i: number) => feature === 'large-lake' ? large.has(i) : feature === 'inland-sea' ? g.mask[i]! <= 0 : feature === 'lake' ? lake.has(i) : ['falls', 'confluence', 'river-mouth'].includes(feature) ? water.has(i) : feature === 'summit' ? g.heights[i]! >= .5 : feature === 'sea-cliff' || feature === 'salt-flat' ? g.labels[i] === feature : feature === 'wetland' ? family(i) === 'wetland' : feature === 'glacier' ? family(i) === 'ice' : true;
	const gone = new Set(list.filter(o => o.geometry?.type === 'point' && !holds(o.feature!, locator.at(o.geometry.point))).map(o => o.id)); if (gone.size) out.objects = out.objects.filter(o => !gone.has(o.id));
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
		// A site or a natural feature is chosen from the ground its connected maps share. Where that has no other place for it, it stays where it is.
		const placed = kind === 'site' || kind === 'natural-feature', ground = placed ? { ...g, reserved: new Set(g.mask.flatMap((_, i) => accepts(object.id, g.mesh.sites[i]!) ? [] : [i])) } : g;
		const point = placeLocations(ground, counts, `${key}:connected:${object.id}`, occupied, scores, [], interior)[kind].find(p => accepts(object.id, p));
		if (!point && placed) { if (object.geometry?.type === 'point') occupied.push(object.geometry.point); continue; }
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
	return made ? Number(made[1]) < Number(made[2]) : / is too small for its frame$|^no mountain range could be laid on this land$|^an? (?:peninsula|archipelago) needs |^the land has no room for (?:a large lake|an inland sea)$/u.test(issue);
}
/** The accepted map's shortfalls that its drawing outweighed, in the words Messages use. A map without a drawing never has one. */
export function influenceShortfallNotes(issues: readonly string[]): string[] {
	return issues.filter(paintOutweighs).map(issue => {
		const made = /^(mountain ranges|rivers|lakes): produced (\d+), required (\d+)–/u.exec(issue);
		const water = /^the land has no room for (a large lake|an inland sea)$/u.exec(issue); if (water) return `This map has no room for ${water[1]}, because of the drawing. The drawing wins; leave more land unpainted to have one.`;
		const shaped = /^an? (peninsula|archipelago) needs /u.exec(issue); if (shaped) return `This map is no longer ${shaped[1] === 'peninsula' ? 'a peninsula' : 'an archipelago'}, because of the drawing. The drawing wins; paint ${shaped[1] === 'peninsula' ? 'Sea on three sides' : 'Sea between the islands'} to have one.`;
		if (!made) return issue.startsWith('no mountain') ? 'The expected mountain range could not generate: the drawing leaves no land where one fits. The drawing wins; leave more open land, or paint Mountains, to have one.' : 'This map’s land is smaller than its recipe expects for the frame, because of the drawing. The drawing wins; paint more Land to have more.';
		const [, kind, n, least] = made, one = least === '1', name = kind === 'mountain ranges' ? one ? 'mountain range' : 'mountain ranges' : one ? kind!.slice(0, -1) : kind;
		return `The expected ${name} could not ${one ? '' : 'all '}generate: the recipe asks for at least ${least} and the drawing leaves room for ${n === '0' ? 'none' : n}. The drawing wins; ${kind === 'mountain ranges' ? 'leave more open land, or paint Mountains,' : kind === 'rivers' ? 'leave more land, or paint Rivers,' : 'paint Lakes'} to have ${one ? 'one' : 'more'}.`;
	});
}
export function regionConstraintIssues(doc: MapDocument, regenerated: readonly string[] = REGION_V2_LAYERS): string[] {
	const r = doc.generator.v2!.recipe, d = simulation(doc, 'boundary', 'domain'), e = simulation(doc, 'elevation', 'elevation'), w = simulation(doc, 'water', 'drainage'), rivers = simulation(doc, 'rivers', 'rivers'), issues: string[] = [];
	const land = d.mask.filter(v => v > 0).length, sea = openSea(d), ocean = sea.filter(Boolean).length, aspect = aspectOf(r);
	if (!land) issues.push('no land');
	// A linked child's landform, ranges, rivers and lakes are its parent's; the recipe's counts only shape what it adds.
	if (doc.generator.v2!.inherited) return issues;
	if (regenerated.includes('boundary') && !doc.generator.v2!.authoredBoundary) {
		if (land < d.mask.length * .06) issues.push('the Region footprint is too small for its frame');
		if (d.mesh.boundary.some((b, i) => b && d.mask[i]! > 0)) issues.push('the Region must lie inside its frame');
	}
	if (regenerated.includes('boundary')) issues.push(...inlandWaterIssues(doc.generator.v2!, d));
	// The coast is the boundary's to make, and no other layer changes it. A map whose sea became a lake beneath its parent has none, and keeps that ground when the link ends.
	const coastMade = !doc.generator.v2!.authoredBoundary && regenerated.includes('boundary');
	if (coastMade && r.constraints.landform === 'landlocked' && ocean) issues.push('landlocked requires no ocean');
	if (coastMade && r.constraints.landform === 'coastal' && (!ocean || !d.mesh.boundary.some((b, i) => b && sea[i]) || !d.mesh.neighbours.some((ns, i) => d.mask[i]! > 0 && ns.some(j => sea[j])))) issues.push('coastal requires ocean-contact coastline');
	if (!doc.generator.v2!.authoredBoundary && regenerated.includes('boundary')) { const beyond = new Set(d.outside ?? []); issues.push(...landformIssues(r.constraints.landform, d.mesh, d.mask.map((v, i) => v <= 0 && !beyond.has(i) && !sea[i] ? 1 : v), beyond)); }
	if (coastMade && r.constraints.landform === 'island' && (!ocean || d.mesh.boundary.some((b, i) => b && d.mask[i]! > 0))) issues.push('island land must be surrounded by mapped water');
	const physical = (p: MapPoint): MapPoint => [p[0] * aspect, p[1]];
	const ranges = regenerated.includes('elevation') ? e.ridges.filter(line => d.mesh.sites.filter((p, i) => d.mask[i]! > 0 && e.heights[i]! > .55 && lineDistance(physical(p), line.map(physical)) < Math.max(.06, spacingOf(d.mask.length, aspect) * 1.5)).length >= 3).length : e.ridges.length;
	for (const [layer, name, n, range] of [['elevation', 'mountain ranges', ranges, r.constraints.mountainRanges], ['rivers', 'rivers', rivers.paths.length, r.constraints.rivers], ['water', 'lakes', w.lakes.length - lakeBodies(d).length, r.constraints.lakes]] as const)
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
	for (const object of out.objects) if (object.geometry && object.geometry.type !== 'multipolygon' && !namesWater(object) && !(object.origin === 'generated' && object.placementState === 'generated')) {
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
/** Whether a Region's land misses the Width or Height asked for by more than a twentieth. */
function offSize(doc: MapDocument): boolean {
	const v2 = doc.generator.v2!, size = v2.recipe.scale === 'region' && !v2.inherited && !v2.authoredBoundary ? v2.recipe.size : undefined, land = size && landSize(doc);
	return !!size && !!land && Math.max(Math.abs(land.widthKm / size.widthKm - 1), Math.abs(land.heightKm / size.heightKm - 1)) > .05;
}
/** On a frame of other kilometres the roads a map still holds have other lengths. Only automatic ones ever stand on one, and only until the network is made again. */
export function restateRoads(input: MapDocument, out: MapDocument): void {
	const { widthKm, heightKm } = out.generator.v2!.recipe.extent, was = input.generator.v2!.recipe.extent; if (was.widthKm === widthKm && was.heightKm === heightKm) return;
	const { length } = distanceProvider({ type: 'planar', widthKm, heightKm }); for (const layer of out.layers) for (const edge of layer.routes?.edges ?? []) edge.lengthKm = length(edge.points);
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
export async function generateRegionV2(input: MapDocument, planned: RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	validateMap(input); if (input.generator.id !== 'region-v2' || !planned.v2) throw new Error('Region V2 requires explicit upgrade and recipe.');
	if (planned.blocked.length) throw new Error(planned.blocked.join(' '));
	const { cancel, checkpoint } = cooperative(options);
	cancel(); let lastIssues: string[] = [], waived: MapDocument | undefined, off: MapDocument | undefined;
	const keepForests = !planned.regenerated.includes('boundary') && !planned.regenerated.includes('subdivisions');
	if (planned.regenerated.includes('boundary') || planned.regenerated.includes('settlements')) { input = structuredClone(input); dropGeneratedFeatures(input, keepForests, !planned.regenerated.includes('boundary')); }
	candidates: for (let attempt = 0; attempt < 4; attempt++) {
		// A drawing can change the frame below, for this candidate alone.
		const plan = { ...planned, v2: structuredClone(planned.v2) };
		let out = structuredClone(input); out.generator.seed = plan.seed; out.generator.v2 = structuredClone(plan.v2);
		const recipe = plan.v2.recipe, aspect = aspectOf(recipe), held = plan.v2.inherited, drawing = influenceGuide(plan.v2.influence, aspect, !!plan.v2.authoredBoundary);
		let prepared: { elevation: Elevation; water: Drainage } | undefined, pendingLocationsKey: string | undefined;
		for (const kind of REGION_V2_LAYERS) {
			if (!plan.regenerated.includes(kind)) continue;
			// Paint can take all of a candidate's land; the next candidate's coast may lie elsewhere.
			if (kind === 'elevation' && drawing && !simulation(out, 'boundary', 'domain').mask.some(v => v > 0)) { lastIssues = ['the drawing leaves no land']; continue candidates; }
			options.progress?.(`${kind}${attempt ? ` (candidate ${attempt + 1}/4)` : ''}`); await checkpoint();
			// A drawing is identified in `key` but never seeds a stream: an edit keeps this seed's mesh, coast and noise.
			let key = v2LayerKey(plan.seed, plan.v2, kind); const rngKey = `${v2SeedKey(plan.seed, plan.v2, kind)}:attempt:${attempt}`; let data: V2Simulation | undefined, features: MapFeature[] = [], topology: MapAreas | undefined;
			if (kind === 'boundary') {
				let d: Domain;
				if (plan.v2.authoredBoundary) d = withInlandWater(await polygonDomain(recipe, plan.v2.authoredBoundary.polygons, rngKey, checkpoint, drawing ? { bias: p => drawing.land(p) * INFLUENCE_COAST } : undefined), plan.v2, aspect, rngKey, drawing);
				else if (held) d = withInlandWater(withHandedShore(await inheritedDomain(recipe, held, rngKey, checkpoint), held), plan.v2, aspect, rngKey);
				else {
					// Width and Height are the Region's own: its land spans this share of the frame, across and down.
					const size = recipe.scale === 'region' ? recipe.size : undefined, span: [number, number] = size ? [size.widthKm / recipe.extent.widthKm, size.heightKm / recipe.extent.heightKm] : [PROTECTED_SHARE, PROTECTED_SHARE];
					const { physical, lay } = await outlinedFrame(recipe, rngKey, checkpoint, { span, ...(drawing ? { bias: (p: MapPoint) => drawing.land(p) * INFLUENCE_COAST } : {}) }, span, drawing ? mesh => mesh.sites.map(p => drawing.pull(p) * INFLUENCE_TERRITORY) : undefined), locator = cellLocator(physical.mesh, aspect);
					// The Region's own inland water lies inside its suggested ground. A sea is cut out of the land before relief is made; a lake is held in that relief.
					const inlandKind = inlandWaterOf(plan.v2), laid = lay ? lay(span) : physical.mask.map(v => v > 0), inland = inlandKind ? inlandCells(inlandKind, physical.mesh, laid, aspect, rngKey, paintedOff(drawing, physical.mesh, inlandKind)) : [], cut = inlandKind === 'sea' && inland.length > 0, lake = inlandKind === 'lake' && inland.length ? inland : undefined;
					const ground: Domain = cut ? { ...physical, mask: seaCut(physical.mask, inland) } : physical, dry = (cells: boolean[]) => cut ? cells.map((v, i) => v && ground.mask[i]! > 0) : cells, suggested = dry(laid); await checkpoint();
					// Make physical ground once for this candidate. The boundary consumes this scaffold and the
					// physical stages accept it verbatim; later selective rerolls keep the accepted territory fixed.
					const guide = { ...plan.v2, salts: { ...plan.v2.salts, elevation: 0, water: 0, rivers: 0 } }, guideKey = (layer: V2Layer) => `${v2SeedKey(plan.seed, guide, layer)}:attempt:${attempt}`, painted = reliefAround({ mesh: physical.mesh, ...(lake ? { lake } : {}) }, aspect, drawing ? drawnRelief(drawing, ground, recipe, guideKey('elevation'), plan.seed) : undefined);
					const e = await elevation(ground, recipe, guideKey('elevation'), checkpoint, undefined,
						!lay ? painted : { ...(painted ?? { spines: [] }), avoid: p => !suggested[locator.at([p[0] / aspect, p[1]])] || !!lake && !!painted?.avoid(p) });
					const w = await drainage(physical.mesh, ground.mask, e.heights, recipe, guideKey('water'), checkpoint, undefined, undefined, undefined, suggested, painted?.water);
					const rivers = await riverNetwork(ground, w, recipe, guideKey('rivers'), checkpoint, undefined, undefined, painted?.water);
					const barriers = { mesh: physical.mesh, touching: edgeNeighbours(physical.mesh), mask: ground.mask, aspect,
						heights: e.heights, receiver: w.receiver, lakes: w.lakes, rivers, climate: { temperature: physical.mask.map(() => .5), moisture: physical.mask.map(() => .5) } };
					let own = lay ? naturalTerritory(barriers, suggested) : suggested;
					// Following the ground moves the border by a few cells: the Region is laid out again, larger or smaller by what it then misses, until it has its size. Where
					// a lake or a river makes it jump from too small to too large, the border may follow the ground less far.
					const missed = (cells: readonly boolean[]) => { const share = frameShare({ mesh: physical.mesh, mask: cells.map(Number) }); return [share[0] / span[0], share[1] / span[1]] as const; };
					if (lay) for (let pass = 0, aim = span, miss = missed(own); pass < 10 && Math.max(Math.abs(miss[0] - 1), Math.abs(miss[1] - 1)) > .015 && miss[0] > 0 && miss[1] > 0; pass++) {
						aim = [Math.max(.2, Math.min(.96, aim[0] / miss[0])), Math.max(.2, Math.min(.96, aim[1] / miss[1]))]; const next = naturalTerritory(barriers, dry(lay(aim)), pass < 4 ? .11 : pass < 7 ? .07 : .035); miss = missed(next);
						const was = missed(own); if (Math.max(Math.abs(miss[0] - 1), Math.abs(miss[1] - 1)) < Math.max(Math.abs(was[0] - 1), Math.abs(was[1] - 1))) own = next; await checkpoint();
					}
					// It stays inside the Region with a strip of shore, however the border followed the ground.
					if (inland.length) { const member = new Set(inland), away = hops(physical.mesh.neighbours, own.map((_, i) => member.has(i))); own = own.map((v, i) => v || away[i]! <= 2 && ground.mask[i]! > 0 && !physical.mesh.boundary[i]); }
					if (drawing) {
						claimDrawn(own, drawing, ground, painted!.water!, aspect);
						// Paint decides how much of the frame is land. The frame then follows, so that the Region has its size, unless kept roads or earlier proportions fix it.
						const first = size && frameExtent(size, PROTECTED_SHARE), share = Math.max(...missed(own));
						if (size && first && first.widthKm === recipe.extent.widthKm && first.heightKm === recipe.extent.heightKm && share > 0) { recipe.extent = frameExtent(size, PROTECTED_SHARE * share); out.generator.v2.recipe.extent = { ...recipe.extent }; key = v2LayerKey(plan.seed, plan.v2, kind); }
					}
						const outside = ground.mask.flatMap((v, i) => v > 0 && !own[i] ? [i] : []);
					d = { ...ground, mask: ground.mask.map((v, i) => v > 0 && !own[i] ? -1 : v), ...(outside.length ? { outside } : {}), ...(lake ? { lake } : {}) };
					prepared = { elevation: e, water: ownLakes(d, w) };
				}
				data = d; features = await areas(d, d.mask.map(v => v > 0 ? 'land' : ''), kind, checkpoint);
			}
			else {
				const d = simulation(out, 'boundary', 'domain');
				if (kind === 'elevation') { const shore = shoreLakes(d, undefined, held), made = asSea(d, shore), from = held?.first ? undefined : held, e = prepared && !plan.v2.salts.elevation ? prepared.elevation : await elevation(from ? d : physicalGround(made), recipe, rngKey, checkpoint, from, reliefAround(made, aspect, drawing ? drawnRelief(drawing, physicalGround(made), recipe, rngKey, plan.seed) : undefined)); data = e;
					if (held?.first) { await meetParent(made, e, recipe, held, checkpoint); holdHandedShore(d, e.heights, shore, held); }
					features = await areas(d, bands(d, e.heights.map((h, i) => d.mask[i]! > 0 ? elevationBand(h) : '')), kind, checkpoint);
					features.push(...e.ridges.map((points, i): MapFeature => ({ id: `v2-ridge-${i}`, kind: 'ridge', geometry: { type: 'polyline', points } })));
				} else if (kind === 'water') { const e = simulation(out, 'elevation', 'elevation'), w = prepared && !plan.v2.salts.elevation && !plan.v2.salts.water && plan.regenerated.includes('elevation') ? prepared.water
					: held ? await drainage(d.mesh, d.mask, e.heights, recipe, rngKey, checkpoint, held, d.outside, undefined, undefined, withLake(undefined, d)) : ownLakes(d, await drainage(d.mesh, physicalGround(d).mask, e.heights, recipe, rngKey, checkpoint, undefined, undefined, undefined, d.mask.map(v => v > 0), withLake(drawing ? drawnWater(drawing, physicalGround(d), recipe, plan.seed) : undefined, d))); data = w;
					features = await areas(d, waterLabels(d, w, aspect, held), kind, checkpoint);
				} else if (kind === 'rivers') { const rivers = await riverNetwork(d, simulation(out, 'water', 'drainage'), recipe, rngKey, checkpoint, held, undefined, drawing ? drawnWater(drawing, physicalGround(d), recipe, plan.seed) : undefined); data = rivers;
					const total = runoff(d.mask, simulation(out, 'water', 'drainage')) || 1;
					// An inherited river keeps the class its parent gives it: a great river of the parent is not a stream here because this map is smaller.
					const parentClass = (i: number) => { const id = rivers.lineage?.[i], value = id ? held?.anchors.find(anchor => anchor.ref.id === id)?.attributes?.class : undefined; return typeof value === 'string' ? value : undefined; };
					const kinds = riverKinds(d, rivers, total, held), lines = riverLines(d, rivers, aspect, held); features = rivers.paths.map((_, i) => ({ id: `v2-river-${i}`, kind: takesWaters(held) ? kinds(i) : parentClass(i) ?? riverClass(rivers.flow[i]! / total, rivers.order![i]!), geometry: { type: 'polyline', points: lines[i]! }, flow: rivers.flow[i]! }));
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
			// What the parent shows of forests and ranges comes first; the map's own fill what is left of the target.
			const had = keepForests ? out.objects.filter(o => o.feature === 'forest' && areaRole(out, o.id) === 'semantic').length : 0, handed = reset ? 0 : placeHandedAreas(out, g), given = givenAreaCells(out, !plan.regenerated.includes('boundary')), most = Math.ceil(wanted.naturalFeatures / 2);
			const made = reset ? 0 : keepForests ? had + handed : Math.min(most, handed) + generateForestAreas(out, g, v2LocationPlacementKey(pendingLocationsKey), Math.max(0, most - handed), given);
			out.objects = generatedLocations(out, pendingLocationsKey, reset, { ...wanted, naturalFeatures: wanted.naturalFeatures - made }, options.locationInputs);
			// Mountain masses name accepted high ground after the points are placed, so they never alter a point stream.
			if (!reset) generateMountainAreas(out, g, v2LocationPlacementKey(pendingLocationsKey), Math.max(1, Math.ceil(wanted.naturalFeatures / 4)), given);
			nameWaters(out, v2LocationPlacementKey(pendingLocationsKey), reset);
			out.childMaps = out.childMaps.filter(binding => out.objects.some(object => object.id === binding.objectId));
		}
		lastIssues = regionConstraintIssues(out, plan.regenerated);
		// Paint outweighs a recipe minimum it leaves no room for, but only once no candidate meets the whole recipe.
		if (lastIssues.length) { if (drawing && lastIssues.every(paintOutweighs)) waived ??= out; const fallback = off ?? waived; if (attempt < 3 || !fallback) continue; out = fallback; }
		// Now and then a coast or a lake keeps an outline from its size. Another candidate is looked at first; when none is nearer, the first is right in everything else.
		else if (!drawing && plan.regenerated.includes('boundary') && offSize(out)) { off ??= out; if (attempt < 3) continue; out = off; }
		if (plan.placements === 'reset') resetPlacements(out, options.locationInputs); else reviewWater(out);
		if (!input.layers.length) for (const view of out.views) view.visibleLayers = out.layers.filter(l => l.kind !== 'climate').map(l => l.id);
		restateRoads(input, out); cancel(); validateMap(out); return out;
	}
	throw new Error(`Region V2 constraints could not be satisfied after 4 deterministic candidates: ${lastIssues.join('; ')}. Reduce the constraints or change the seed/detail. No output was committed.`);
}
