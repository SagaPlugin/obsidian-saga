import { validateMap, type MapDocument, type MapFeature, type MapLayer, type MapPoint } from '../../maps-model';
import type { GenerationOptions } from '../../landscape/maps-generator';
import type { RegenerationPlan } from '../../generation/maps-regeneration';
import type { InheritedGeography } from '../../landscape/maps-continuity';
import { cityCapabilities, cityCapabilityInput } from '../engine/maps-city-lab-profile';
import { lineDistance, applyDrawnWater, areas, aspectOf, bands, climate, cooperative, courseBuilder, courseCells, domain, drainage, elevation, lowerCourse, resetPlacements, reviewWater, riverNetwork, riverPoints, simulation, terrainFields, waterLabels, type Domain, type KeptWater, type V2Simulation } from '../../landscape/maps-region-v2';
import { components, fbm, hops } from '../../landscape/maps-v2-fields';
import { CITY_V2_DEPENDENCIES, CITY_V2_LAYERS, DETAIL_SITES, REGION_V2_DEPENDENCIES, urbanised, v2LayerKey, type CityRecipe, type StandaloneTerrain, type V2Recipe } from '../../landscape/maps-v2-recipe';
import type { DrawnWater } from '../../influence/maps-influence-field';
import { random } from '../../maps-primitives';
import { MUNICIPAL_AREA_ID } from '../maps-city';
import { generateUrban } from './maps-city-urban';
import { sampler } from '../../landscape/maps-v2-fields';
import { irregularMesh, meshRadius, type Checkpoint, type FixedSites } from '../../landscape/maps-v2-mesh';
import { climateBand, elevationBand } from '../../landscape/maps-v2-taxonomy';
import { refineCityShores, cityLandAreas, onCityLand, cityShoreHit, clipCityAreas } from './maps-city-shores';
import { generateVillageLayer } from '../../village/maps-village-lab';

/** City V2 orchestration: the shared physical stages (`maps-region-v2.ts`) on the ground of the Region that holds the City.
 * A City map owns no territory of its Region: its whole frame is its ground, so there is no footprint mask and no `outside`.
 * What the Region shows of that ground is handed down as bounded lattice fields inside the frame (`cityExtractors`).
 * On that ground a City with an accepted settlement generates its `urban` layer (`maps-city-urban.ts`), the one stage that
 * consumes the settlement and the Region roads the City was handed; it delineates the `municipal` layer's boundary.
 * A Village map (`maps-village.ts`) generates the same physical layers and then its `village` layer instead, through the
 * Village engine's worker (`maps-village-lab.ts`), which reads the saved Village request and the fresh ground. */
const fieldOf = (held: InheritedGeography, type: string, aspect: number): ReturnType<typeof sampler> | null => {
	const g = held.anchors.find(anchor => anchor.ref.type === type)?.geometry; return g?.shape === 'field' && g.samples.length ? sampler(g.samples, aspect) : null;
};
/** The Region's land is this map's land and its sea this map's sea, read at the Region's own cells. */
/** A row of sites along the frame, 10 to 20 m inside it and at most 84 m apart. Sampling alone leaves the edge of a frame open where chance does,
 * and with sites some 50 m apart or more a strip there can lie farther from every site than the City engine's strict import accepts (50 m). */
function frameRow(recipe: V2Recipe, key: string): FixedSites {
	const { widthKm, heightKm } = recipe.extent, aspect = aspectOf(recipe), m = .001 / heightKm, radius = meshRadius(DETAIL_SITES[recipe.detail], aspect), rng = random(`${key}:frame-row`), sites: MapPoint[] = [], inset = () => (10 + rng() * 10) * m;
	const step = Math.min(84 * m, radius * 1.25), across = Math.ceil((aspect - 30 * m) / step), down = Math.ceil((1 - 30 * m) / step), at = (k: number, count: number, length: number) => 15 * m + (length - 30 * m) * k / count;
	for (let k = 0; k <= across; k++) for (const far of [false, true]) { const y = inset(); sites.push([at(k, across, widthKm / heightKm), far ? 1 - y : y]); }
	for (let k = 1; k < down; k++) for (const far of [false, true]) { const x = inset(); sites.push([far ? aspect - x : x, at(k, down, 1)]); }
	const deep = 20 * m + radius * .5; return { sites, keepOut: [[-1, -1, aspect + 1, deep], [-1, 1 - deep, aspect + 1, 2], [-1, -1, deep, 2], [aspect - deep, -1, aspect + 1, 2]] };
}
async function cityDomain(recipe: V2Recipe, held: InheritedGeography, key: string, checkpoint: Checkpoint, row = false): Promise<Domain> {
	const aspect = aspectOf(recipe), mesh = await irregularMesh(key, DETAIL_SITES[recipe.detail], aspect, checkpoint, row ? frameRow(recipe, key) : undefined), ground = fieldOf(held, 'land', aspect);
    const shore=held.anchors.find(a=>a.ref.type==='coast')?.geometry;
	const mask = mesh.sites.map(p => (shore?.shape==='area'?onCityLand(p,shore.polygons):!ground || ground.nearest(p)>0) ? 1 : -.3);
	if (!mask.some(v => v > 0)) throw new Error('This City’s frame holds no land of its Region. Move the City onto land there before generating its map.');
	await checkpoint(); return { kind: 'domain', mesh, mask, landform: 'inherited' };
}
/** The Region's lakes on this map: each connected group of land cells the Region has under a lake. */
function cityLakes(d:Domain,held:InheritedGeography,recipe:V2Recipe,key:string):{kept?:KeptWater;features:MapFeature[]} {
    const bodies=held.anchors.filter(a=>a.ref.type==='lake-body');
    const raw=bodies.map((a):MapFeature=>{
        if(a.geometry.shape!=='area')throw new Error('Inherited lake contours are missing. Sync this disposable City from its Region.');
        return {id:`v2-water-${a.ref.id}`,kind:a.attributes?.salt===1?'salt-lake':'lake',geometry:{type:'multipolygon',polygons:a.geometry.polygons}};
    });
    const lines=held.anchors.flatMap(a=>a.ref.type==='river'&&a.geometry.shape==='line'?[a.geometry.points]:[]);
    const features=raw.length?refineCityShores(raw,recipe.extent,key,lines):[];
    const lakes=features.map((f,k)=>{const areas=cityLandAreas([f]),cells=d.mesh.sites.flatMap((p,i)=>d.mask[i]!>0&&onCityLand(p,areas)?[i]:[]);if(!cells.length)throw new Error('Inherited lake has no physical drainage sites. Increase City detail before generation.');return {id:bodies[k]!.ref.id,cells,...(f.kind==='salt-lake'?{terminal:true}:{})};});
    if(!lakes.length&&held.anchors.some(a=>a.ref.type==='lake'&&a.geometry.shape==='field'&&a.geometry.samples.some(s=>s.value>0)))throw new Error('Inherited lake identity is missing. Sync this disposable City from its Region.');
    return {features,...(lakes.length?{kept:{lakes}}:{})};
}
/** A standalone settlement (Step 7A) is generated without a Region and owns its ground: the shared stages make it from its own
 * recipe on the unlinked branch, as a detached map's are, with what `local` adds. Nothing is inherited, guessed or projected. */
const standaloneOf = (recipe: V2Recipe): StandaloneTerrain | undefined => recipe.scale === 'city' ? recipe.local : undefined;
/** The bearing water runs toward on a standalone settlement's ground, in radians of its physical frame: away from the land
 * on a coast (`domain` puts the land on the side `coastDirection` points to), the author's bearing, or one drawn from the
 * elevation layer's own stream, so the relief and the river read the same bearing. */
function standaloneBearing(recipe: CityRecipe, elevationKey: string): number {
	if (recipe.constraints.landform === 'coastal') return (recipe.preferences.coastDirection + 180) % 360 / 180 * Math.PI;
	return recipe.local?.flow !== undefined ? recipe.local.flow / 180 * Math.PI : random(`${elevationKey}:standalone-flow`)() * Math.PI * 2;
}
/** A standalone settlement's own relief, restated as one place on the ground of a Region it does not have. The shared stage
 * spreads heights over a Region's whole range, which across a frame a few kilometres high would read as cliffs (slopes are
 * restated against a Region's nominal 180 km, `semanticResolution`). Ranks, carved valleys and drainage are kept; the level
 * follows ruggedness and mountain coverage. The fall across the frame is set so that the median land slope reads in its class
 * (`TERRAIN_SLOPE`): about .15 flat, .45 rolling, 1 hilly and 2 rugged, measured at Village and City frame sizes. The sea stays at 0.
 * A lake's bed then shelves gently from its outlet level (`lake`), instead of the Region depth its basin was cut at, so its
 * banks read as the ground around them does. */
function standaloneRelief(heights: readonly number[], mask: readonly number[], recipe: CityRecipe, near: readonly (readonly number[])[], lake: readonly number[] | null): number[] {
	const p = recipe.preferences, r = p.ruggedness, land = heights.filter((_, i) => mask[i]! > 0), low = Math.min(...land), range = Math.max(...land) - low || 1;
	const level = (recipe.constraints.landform === 'landlocked' ? .05 + r * .3 : .02 + r * .14) + p.mountainCoverage * .1;
	const fall = Math.min(.45, (.1 + r + r * r) * recipe.extent.heightKm / 180 * .85);
	const out = heights.map((h, i) => mask[i]! > 0 ? Math.min(1, level + (h - low) / range * fall) : h);
	if (lake) {
		const member = new Set(lake), outlet = Math.min(...lake.flatMap(i => near[i]!.filter(j => !member.has(j)).map(j => out[j]!)));
		for (const i of lake) out[i] = outlet - Math.max(1e-5, (outlet - out[i]!) * .15);
	}
	return out;
}
/** The one principal river a standalone settlement asks for: a line across its frame along the bearing, from the side water
 * comes from to the side it leaves by (an island's rises just inland of its middle), meandering by the layer's own stream and
 * ending where it first meets the sea. Returned as the land cells it runs through, joined into a chain of neighbours, upstream first. */
function standaloneCourse(d: Domain, recipe: CityRecipe, elevationKey: string): number[] {
	const aspect = aspectOf(recipe), angle = standaloneBearing(recipe, elevationKey), rng = random(`${elevationKey}:standalone-river`);
	const dir = [Math.cos(angle), Math.sin(angle)] as const, size = [aspect, 1] as const;
	// How far the frame reaches from its middle along the bearing; it is symmetric, so the same both ways.
	const reach = Math.min(...[0, 1].map(k => Math.abs(dir[k]!) < 1e-9 ? Infinity : size[k]! / 2 / Math.abs(dir[k]!)));
	const from = recipe.constraints.landform === 'island' ? -.15 : -reach, line: MapPoint[] = [];
	for (let k = 0; k <= 6; k++) {
		const t = from + (reach - from) * k / 6, bend = k && k < 6 ? (rng() - .5) * .12 : 0;
		const x = aspect / 2 + dir[0] * t - dir[1] * bend, y = .5 + dir[1] * t + dir[0] * bend;
		line.push([Math.min(1, Math.max(0, x / aspect)), Math.min(1, Math.max(0, y))]);
	}
	const land = d.mask.map(v => v > 0), crossed = courseCells(d.mesh, aspect, d.mask.map(() => true), line), sea = crossed.findIndex(i => !land[i]);
	const { chain, add } = courseBuilder(d.mesh, new Set(land.flatMap((v, i) => v ? [i] : [])));
	for (const i of sea < 0 ? crossed : crossed.slice(0, sea)) add(i);
	if (chain.length < 3) throw new Error('This settlement’s ground leaves no room for a river across it. Choose Streams or None, or another landform, and generate again. No map was changed.');
	return chain;
}
/** The one lake a standalone settlement asks for: a basin of about a tenth of its frame beside the middle, where the settlement
 * is founded, with an irregular shore from the layer's own stream. It keeps three cells from the sea and the frame, so it drains
 * through a real outlet in its rim. Smaller where the land is short of room; null where none fits, when drainage keeps its
 * deepest natural basin as on any map. A natural depression alone is a few cells wherever relief happens to leave one. */
function standaloneLake(d: Domain, recipe: CityRecipe, elevationKey: string): number[] | null {
	const aspect = aspectOf(recipe), angle = random(`${elevationKey}:standalone-lake`)() * Math.PI * 2, shore = fbm(`${elevationKey}:standalone-shore`, 2, 1.5);
	const land = d.mask.map(v => v > 0), clear = hops(d.mesh.neighbours, d.mask.map((v, i) => v <= 0 || !!d.mesh.boundary[i]));
	for (const share of [.1, .07, .045]) {
		const radius = Math.sqrt(share * aspect / Math.PI), margin = radius * 1.3 + .04;
		if (margin * 2 >= Math.min(aspect, 1)) continue;
		const cx = Math.min(aspect - margin, Math.max(margin, aspect / 2 + Math.cos(angle) * radius * .85)), cy = Math.min(1 - margin, Math.max(margin, .5 + Math.sin(angle) * radius * .85));
		const inside = d.mesh.sites.map(([x, y], i) => { const dx = x * aspect - cx, dy = y - cy, a = Math.atan2(dy, dx);
			return land[i]! && clear[i]! >= 3 && Math.hypot(dx, dy) <= radius * (1 + .3 * shore(Math.cos(a) + 3, Math.sin(a) + 3)) ? 'lake' : ''; });
		const lake = components(d.mesh.neighbours, inside).reduce<number[]>((best, group) => group.length > best.length ? group : best, []);
		if (lake.length >= 6) return [...lake].sort((a, b) => a - b);
	}
	return null;
}
const lakeWater = (lake: number[]): DrawnWater => ({ lakes: [lake], strongLakes: false, courses: [], corridor: [], strongRivers: false, firmRivers: false });
/** The carved course as the river network reads a painted one: traced first and up its own cells, never ranking above the recipe's other streams. */
function standaloneWater(course: readonly number[], sites: number): DrawnWater {
	const corridor = new Array<boolean>(sites).fill(false); for (const i of course) corridor[i] = true;
	return { lakes: [], strongLakes: false, courses: [{ cells: [...course], joins: false, weight: 1 }], corridor, strongRivers: false, firmRivers: true };
}
/** Where a standalone settlement is founded on the ground just generated: a waterfront City or a fishing Village by the shore of
 * its sea or lake first (one site back from it where that is dry), then beside its principal river, then (a City only, `streams`) beside any watercourse; a Village beside
 * its principal river; otherwise on the dry ground nearest the middle of its frame, kept a fifth of the frame clear of its edges
 * wherever the ground allows. A fishing Village needs a sea, lake or principal river: a stream is no landing. Any other City with a principal
 * river is founded on one bank, `clear` (its built-up radius, in frame heights) from the river where the ground allows: the
 * City engine bridges a river only at a waterfront founding, and grows a market town on the bank it is founded on. `off` keeps
 * the point that far (in frame heights) from the line of every watercourse, streams included. Derived, deterministic and saved. */
export function standaloneFounding(doc: MapDocument, waterfront: boolean, clear = 0, streams = true, off = 0): MapPoint {
	const d = simulation(doc, 'boundary', 'domain'), w = simulation(doc, 'water', 'drainage'), r = simulation(doc, 'rivers', 'rivers'), features = doc.layers.find(l => l.kind === 'rivers')!.features;
	const aspect = aspectOf(doc.generator.v2!.recipe), lakes = new Set(w.lakes.flat()), sites = d.mesh.sites, near = d.mesh.neighbours;
	const dry = (i: number) => d.mask[i]! > 0 && !lakes.has(i), principal = new Set(r.paths.flatMap((path, j) => features[j]?.kind === 'river' ? path : [])), courses = new Set(r.paths.flat());
	const beside = (water: (j: number) => boolean) => sites.flatMap((_, i) => dry(i) && !courses.has(i) && near[i]!.some(water) ? [i] : []);
	const river = [...principal].map(i => sites[i]!), apart = (i: number) => river.every(p => Math.hypot((p[0] - sites[i]![0]) * aspect, p[1] - sites[i]![1]) >= clear);
	// A waterfront founding stands one site back from a sea or lake shore, so its square has dry ground; the shore itself is the fallback.
	const fromShore = waterfront ? hops(near, sites.map((_, i) => d.mask[i]! <= 0 || lakes.has(i))) : [], back = sites.flatMap((_, i) => dry(i) && !courses.has(i) && fromShore[i] === 2 ? [i] : []);
	const pools = [clear && principal.size ? sites.flatMap((_, i) => dry(i) && apart(i) ? [i] : []) : [], back, waterfront ? beside(j => d.mask[j]! <= 0 || lakes.has(j)) : [], principal.size ? beside(j => principal.has(j)) : [],
		waterfront && streams ? beside(j => courses.has(j)) : [], sites.flatMap((_, i) => dry(i) ? [i] : [])];
	const lines = off ? features.flatMap(f => f.geometry.type === 'polyline' ? [f.geometry.points.map((p): MapPoint => [p[0] * aspect, p[1]])] : []) : [], away = (i: number) => lines.every(line => lineDistance([sites[i]![0] * aspect, sites[i]![1]], line) >= off);
	const inner = (i: number) => Math.min(sites[i]![0], 1 - sites[i]![0], sites[i]![1], 1 - sites[i]![1]) >= .2, distance = (i: number) => Math.hypot((sites[i]![0] - .5) * aspect, sites[i]![1] - .5);
	for (const pool of off ? pools.map(pool => pool.filter(away)) : pools) for (const candidates of [pool.filter(inner), pool]) if (candidates.length) {
		const best = candidates.reduce((a, b) => distance(b) < distance(a) || distance(b) === distance(a) && b < a ? b : a);
		return [sites[best]![0], sites[best]![1]];
	}
	throw new Error('This settlement’s ground holds no dry land to found it on. Choose another landform or less water, and generate again. No map was changed.');
}
/** No Vault/UI access. Accepted upstream simulation is consumed verbatim for selective rerolls. A City whose geography was
 * detached from its Region regenerates as plain local ground from its own recipe. */
export async function generateCityV2(input: MapDocument, plan: RegenerationPlan, options: GenerationOptions, reframe?: Reframe, settle?: Settle): Promise<MapDocument> {
	// A new linked City mesh that does not reach the edge of its frame is made once more with a row of sites along it. A mesh that is accepted is never made again.
	try { return await cityOnMesh(input, plan, options, reframe, settle); }
	catch (error) {
		if (!plan.v2?.inherited || !plan.regenerated.includes('boundary') || !(error instanceof Error) || !error.message.includes('Accepted physical mesh does not cover the frame')) throw error;
		return cityOnMesh(input, plan, options, reframe, settle, true);
	}
}
type Reframe = (physical: MapDocument, checkpoint: Checkpoint) => Promise<MapDocument | null>;
type Settle = (physical: MapDocument) => void;
async function cityOnMesh(input: MapDocument, plan: RegenerationPlan, options: GenerationOptions,
	/** Whole linked generation only: measure founding on provisional physical ground, then replace the real frame once. */
	reframe?: Reframe,
	/** Standalone City creation only: accept the reviewed profile on the ground just generated, before its streets (`refitSettlement`). */
	settle?: Settle, /** The mesh has a row of sites along its frame. */ row = false): Promise<MapDocument> {
	validateMap(input); if (input.generator.id !== 'city-v2' || !plan.v2) throw new Error('City V2 requires its own generator and recipe.');
	if (plan.blocked.length) throw new Error(plan.blocked.join(' '));
	const { cancel, checkpoint } = cooperative(options); cancel();
	const out = structuredClone(input); out.generator.seed = plan.seed; out.generator.v2 = structuredClone(plan.v2);
	const recipe = plan.v2.recipe, aspect = aspectOf(recipe), held = plan.v2.inherited, standalone = held ? undefined : standaloneOf(recipe);
	if (plan.regenerated.includes('urban') && urbanised(plan.v2)) {
		// A whole regeneration replaces old physical layers; preflight its reviewed
		// inputs, not the previous terrain. Strict import checks the new ground later.
		const issue = cityCapabilities(cityCapabilityInput({ generator: out.generator, layers: plan.regenerated.includes('boundary') ? [] : out.layers })).issues.join(' ');
		if (issue) throw new Error(`City generation unavailable: ${issue} Reviewed values were preserved; no map was changed.`);
	}
	for (const kind of CITY_V2_LAYERS) {
		if (!plan.regenerated.includes(kind)) continue;
		options.progress?.(kind); await checkpoint();
		const key = v2LayerKey(plan.seed, plan.v2, kind); let data: V2Simulation | undefined, features: MapFeature[] = [];
		if (kind === 'boundary') { const d = held ? await cityDomain(recipe, held, key, checkpoint, row) : await domain(recipe, key, checkpoint); data = d; features = await areas(d, d.mask.map(v => v > 0 ? 'land' : ''), kind, checkpoint);
            const sourceShore=held?.anchors.find(a=>a.ref.type==='coast')?.geometry;
            if(sourceShore?.shape==='area')features=[{id:'v2-boundary-land',kind:'land',geometry:{type:'multipolygon',polygons:sourceShore.polygons}}];
            if (held && d.mask.some(v => v <= 0)) {
                features = refineCityShores(features,recipe.extent,key,held.anchors.flatMap(a=>a.ref.type==='river'&&a.geometry.shape==='line'?[a.geometry.points]:[]));
                const land = cityLandAreas(features); d.mask = d.mesh.sites.map(p => onCityLand(p, land) ? 1 : -.3);
            }
        }
		else {
			const d = simulation(out, 'boundary', 'domain');
			if (kind === 'elevation') { const own = standalone && recipe.scale === 'city' ? recipe : null, bearing = own && (own.local!.flow !== undefined || own.constraints.landform !== 'island') ? standaloneBearing(own, key) : undefined;
				const e = await elevation(d, recipe, key, checkpoint, held, own ? { spines: [], avoid: () => false, ...(bearing === undefined ? {} : { downhill: bearing }) } : undefined); data = e;
				// The river is carved at the Region heights the stage made, then the whole relief is restated: ranks and falls survive both.
				// An asked-for lake is a basin held to its rim after the river: nothing may lower its rim before drainage fills it.
				if (own) { const land = d.mask.map(v => v > 0), lake = own.constraints.lakes.max ? standaloneLake(d, own, key) : null;
					if (own.local!.river) lowerCourse(d.mesh, e.heights, land, new Set(), standaloneCourse(d, own, key), .013, .012);
					if (lake) await applyDrawnWater(d, e.heights, land, lakeWater(lake), checkpoint);
					e.heights = standaloneRelief(e.heights, d.mask, own, d.mesh.neighbours, lake); }
				features = await areas(d, bands(d, e.heights.map((h, i) => d.mask[i]! > 0 ? elevationBand(h) : '')), kind, checkpoint);
				features.push(...e.ridges.map((points, i): MapFeature => ({ id: `v2-ridge-${i}`, kind: 'ridge', geometry: { type: 'polyline', points } })));
			} else if (kind === 'water') { const inherited=held?cityLakes(d,held,recipe,key):undefined, elevationKey = out.layers.find(l => l.kind === 'elevation')?.generatedWith?.key;
				// The standalone lake is the one the relief was shaped for: drainage takes it whole, as it takes a painted one.
				const lake = standalone && recipe.scale === 'city' && recipe.constraints.lakes.max && elevationKey ? standaloneLake(d, recipe, elevationKey) : null;
				const w = await drainage(d.mesh, d.mask, simulation(out, 'elevation', 'elevation').heights, recipe, key, checkpoint, held, undefined, inherited?.kept, undefined, lake ? lakeWater(lake) : undefined); data = w;
				features = await areas(d, waterLabels(d, w, aspect), kind, checkpoint);
                if(inherited?.features.length)features=[...features.filter(f=>!['lake','salt-lake'].includes(f.kind)),...inherited.features];
                if(held?.anchors.some(a=>a.ref.type==='coast')) {
                    const ocean=clipCityAreas(cityLandAreas(out.layers.find(l=>l.kind==='boundary')!.features),p=>p,true);
                    features=features.filter(f=>!f.kind.startsWith('ocean'));
                    if(ocean.length)features.push({id:'v2-water-ocean-shallow',kind:'ocean-shallow',geometry:{type:'multipolygon',polygons:ocean}});
                }
			} else if (kind === 'rivers') { const w = simulation(out, 'water', 'drainage'), elevationKey = out.layers.find(l => l.kind === 'elevation')?.generatedWith?.key;
				if (standalone?.river && (recipe.scale !== 'city' || !elevationKey)) throw new Error('A standalone river needs its accepted relief. Regenerate the map.');
				const course = standalone?.river && recipe.scale === 'city' ? standaloneCourse(d, recipe, elevationKey!) : null, drawn = course ? standaloneWater(course, d.mask.length) : undefined;
				const rivers = await riverNetwork(d, w, recipe, key, checkpoint, held, undefined, drawn); data = rivers;
                const lakeCells = new Set(w.lakes.flat());
                const lakeSources=new Map<number,number>();
                if (lakeCells.size) {
                    const original=structuredClone(rivers);rivers.paths=[];rivers.flow=[];rivers.mouths=[];rivers.order=[];if(original.lineage)rivers.lineage=[];else delete rivers.lineage;
                    original.paths.forEach((path,j)=>{
                        for(let k=0;k<path.length;) {
                            while(k<path.length&&lakeCells.has(path[k]!))k++;
                            if(k>=path.length)break;
                            const start=k;while(k<path.length&&!lakeCells.has(path[k]!))k++;
                            const reach=path.slice(start,k<path.length?k+1:k);
                            if(reach.length<2)continue;
                            const p=rivers.paths.length;rivers.paths.push(reach);rivers.flow.push(w.accumulation[reach[Math.max(0,reach.length-2)]!]!);rivers.mouths!.push(k<path.length?'basin':original.mouths![j]!);rivers.order!.push(original.order![j]!);rivers.lineage?.push(original.lineage![j]??'');
                            if(start>0)lakeSources.set(p,path[start-1]!);
                        }
                    });
                }
				// An inherited river keeps the class its Region gives it: a great river is not a stream here because this map is small.
				// A watercourse this map adds is a stream at most: the Region shows no river there, and a City never invents one.
				const parentClass = (i: number) => { const id = rivers.lineage?.[i], value = id ? held?.anchors.find(anchor => anchor.ref.id === id)?.attributes?.class : undefined; return typeof value === 'string' ? value : undefined; };
				// The settlement is laid out from the first watercourse, which has to be a river where the Region shows one. A stream can carry as much water through so small a frame and come before it.
				const lead = rivers.paths.findIndex((_, i) => ['river', 'river-major'].includes(parentClass(i) ?? ''));
				if (lead > 0) {
					for (const list of [rivers.paths, rivers.flow, rivers.order, rivers.mouths, rivers.lineage] as (unknown[] | undefined)[]) list?.unshift(...list.splice(lead, 1));
					const sources = [...lakeSources]; lakeSources.clear(); for (const [i, cell] of sources) lakeSources.set(i === lead ? 0 : i < lead ? i + 1 : i, cell);
				}
				const large = (plan.v2.settlement?.statistics.builtUpKm2 ?? 0) > 2 || Math.ceil(recipe.extent.widthKm * 100) * Math.ceil(recipe.extent.heightKm * 100) > 500000;
				features = rivers.paths.map((path, i): MapFeature => {
					const anchor = (large || lakeCells.size || d.mask.some(v=>v<=0)) && rivers.lineage?.[i] ? held?.anchors.find(a => a.ref.type === 'river' && a.ref.id === rivers.lineage![i])?.geometry : undefined;
					const source=lakeSources.get(i),lakeShore=source!==undefined?cityLandAreas(out.layers.find(l=>l.kind==='water')!.features.filter(f=>['lake','salt-lake'].includes(f.kind))):[];
                    const inlet=source!==undefined?cityShoreHit(d.mesh.sites[source]!,d.mesh.sites[path[0]!]!,lakeShore):anchor?.shape === 'line' ? anchor.points[0] : undefined;
                    const points = riverPoints(d, path, inlet);
                    if(rivers.mouths![i]==='frame' && Math.min(...points[points.length-1]!,...points[points.length-1]!.map(v=>1-v))>1e-8) {
                        // A dual cell at a frame corner has two outlet faces.
                        // Averaging their vertices would put the outlet inland.
                        const ring=d.mesh.cells[path[path.length-1]!]!,edges=ring.flatMap((a,k)=>{const b=ring[(k+1)%ring.length]!;return (a[0]===b[0]&&(a[0]===0||a[0]===1)||a[1]===b[1]&&(a[1]===0||a[1]===1))?[[a,b] as const]:[];});
                        edges.sort((a,b)=>Math.hypot(b[0][0]-b[1][0],b[0][1]-b[1][1])-Math.hypot(a[0][0]-a[1][0],a[0][1]-a[1][1]));
                        if(!edges.length)throw new Error('City river has no real frame outlet.');
                        const [a,b]=edges[0]!;points[points.length-1]=[(a[0]+b[0])/2,(a[1]+b[1])/2];
                    }
                    if (['sea', 'basin'].includes(rivers.mouths![i]!) && path.length >= 2) {
                        const shore = rivers.mouths![i] === 'sea' ? cityLandAreas(out.layers.find(l => l.kind === 'boundary')!.features) : cityLandAreas(out.layers.find(l => l.kind === 'water')!.features.filter(f => ['lake', 'salt-lake'].includes(f.kind)));
                        points[points.length - 1] = cityShoreHit(d.mesh.sites[path[path.length - 2]!]!, d.mesh.sites[path[path.length - 1]!]!, shore);
                    }
					// A standalone settlement's own principal river is a river: most of its course is the carved one. Everything else it adds is a stream.
					const carved = drawn && path.filter(c => drawn.corridor[c]).length * 2 > path.length ? 'river' : undefined;
					return { id: `v2-river-${i}`, kind: parentClass(i) ?? carved ?? 'stream', geometry: { type: 'polyline', points }, flow: rivers.flow[i]! };
				});
			} else if (kind === 'climate') { const c = await climate(d, simulation(out, 'elevation', 'elevation'), simulation(out, 'water', 'drainage'), simulation(out, 'rivers', 'rivers'), recipe, key, checkpoint, held); data = c;
				features = await areas(d, bands(d, c.temperature.map((t, i) => d.mask[i]! > 0 ? climateBand(t) : '')), kind, checkpoint);
			} else features = await areas(d, terrainFields(d, simulation(out, 'elevation', 'elevation'), simulation(out, 'water', 'drainage'), simulation(out, 'climate', 'climate'), recipe, key, held).labels, kind, checkpoint);
		}
		const previous = input.layers.find(l => l.kind === kind), layer: MapLayer = { id: previous?.id ?? `layer-${kind}`, kind, revision: (previous?.revision ?? 0) + 1, features,
			generatedWith: { seed: plan.seed, settings: { ...input.generator.settings }, key }, dependsOn: REGION_V2_DEPENDENCIES[kind].map(upstream => { const l = out.layers.find(l => l.kind === upstream)!; return { layerId: l.id, revision: l.revision }; }), ...(data ? { simulation: data } : {}) };
		const index = out.layers.findIndex(l => l.kind === kind); if (index < 0) out.layers.push(layer); else out.layers[index] = layer;
	}
	// A standalone settlement is founded on its ground whenever that ground is made, and its profile is accepted there before streets.
	const found = (off = 0) => {
		const v2 = out.generator.v2!, profile = v2.settlement?.profile, waterfront = v2.village ? v2.village.profile.livelihood === 'fishing' : profile?.pattern === 'waterfront';
		const point = standaloneFounding(out, waterfront, profile && !waterfront ? Math.sqrt(v2.settlement!.statistics.builtUpKm2 / Math.PI) / recipe.extent.heightKm : 0, !v2.village, off);
		if (v2.village) v2.village = { ...v2.village, localPoint: point }; else if (v2.settlement) v2.localPoint = point;
		settle?.(out); cancel();
	}, founded = !!standalone && plan.regenerated.some(kind => kind === 'boundary' || kind === 'elevation' || kind === 'water' || kind === 'rivers');
	if (founded) found();
	// Streets and districts are laid out on the ground as it is accepted now, for the settlement as it is accepted now. A City
	// without a settlement that has districts generates none, and keeps whatever it holds.
	if (reframe) {
		const next = await reframe(out, checkpoint); cancel();
		if (next) return generateCityV2(next, { ...plan, v2: { ...plan.v2, recipe: { ...plan.v2.recipe, extent: next.generator.v2!.recipe.extent }, inherited: next.generator.v2!.inherited, settlement: next.generator.v2!.settlement } }, options);
	}
	if (plan.regenerated.includes('urban') && urbanised(plan.v2)) {
		options.progress?.('urban'); await checkpoint();
		let key = v2LayerKey(plan.seed, out.generator.v2, 'urban');
		// Unsupported geography or failed structure refuses the entire proposal
		// before storage. Old geometry is never retained on regenerated ground.
		const streets = () => generateUrban(out, key, checkpoint, phase => options.progress?.(`urban ${phase}`), undefined, options.signal);
		// Ground clear of the principal river can still hold a stream, and which of its banks the layout can use is known only to the City engine. Where
		// it finds the centre itself on water, the City is founded once more, clear of every watercourse. Every other City keeps its founding point.
		const made = await streets().catch((error: unknown) => {
			if (!founded || !(error instanceof Error) || !error.message.includes('The accepted city-centre is on water.')) throw error;
			found(.0031 + .05 / recipe.extent.heightKm); key = v2LayerKey(plan.seed, out.generator.v2!, 'urban'); return streets();
		});
		const place = (layer: MapLayer) => {
			const index = out.layers.findIndex(l => l.kind === layer.kind); if (index >= 0) { out.layers[index] = layer; return; }
			// A layer an accepted map gains is shown in its views, as a first generation shows every layer.
			out.layers.push(layer); if (input.layers.length) for (const view of out.views) if (!view.visibleLayers.includes(layer.id)) view.visibleLayers.push(layer.id);
		};
		const previous = input.layers.find(l => l.kind === 'urban'), area = input.layers.find(l => l.kind === 'municipal');
		place({ id: previous?.id ?? 'layer-urban', kind: 'urban', revision: (previous?.revision ?? 0) + 1, features: [], generatedWith: { seed: plan.seed, settings: { ...input.generator.settings }, key },
			dependsOn: CITY_V2_DEPENDENCIES.urban.map(upstream => { const l = out.layers.find(l => l.kind === upstream)!; return { layerId: l.id, revision: l.revision }; }), urban: made.urban });
		// The municipal area keeps its identity whatever its boundary becomes; it has no key of its own and follows the urban layer.
		place({ id: area?.id ?? 'layer-municipal', kind: 'municipal', revision: (area?.revision ?? 0) + 1, features: [], dependsOn: [], municipal: { version: 1, id: area?.municipal?.id ?? MUNICIPAL_AREA_ID, role: 'municipal', boundary: made.municipal } });
	}
	if (plan.regenerated.includes('village') && plan.v2.village) {
		options.progress?.('village'); await checkpoint();
		const key = v2LayerKey(plan.seed, out.generator.v2, 'village');
		// The engine reads its request from the document it is given: the plan's seed, salts and Village request.
		const made = await generateVillageLayer(out, phase => options.progress?.(`village ${phase}`), options.signal); cancel();
		const previous = input.layers.find(l => l.kind === 'village'), index = out.layers.findIndex(l => l.kind === 'village');
		const layer: MapLayer = { id: previous?.id ?? 'layer-village', kind: 'village', revision: (previous?.revision ?? 0) + 1, features: [], generatedWith: { seed: plan.seed, settings: { ...input.generator.settings }, key },
			dependsOn: CITY_V2_DEPENDENCIES.village.map(upstream => { const l = out.layers.find(l => l.kind === upstream)!; return { layerId: l.id, revision: l.revision }; }), village: made };
		if (index >= 0) out.layers[index] = layer; else { out.layers.push(layer); if (input.layers.length) for (const view of out.views) if (!view.visibleLayers.includes(layer.id)) view.visibleLayers.push(layer.id); }
	}
	if (plan.placements === 'reset') resetPlacements(out); else reviewWater(out);
	if (!input.layers.length) for (const view of out.views) view.visibleLayers = out.layers.filter(l => l.kind !== 'climate').map(l => l.id);
	cancel(); validateMap(out); return out;
}
