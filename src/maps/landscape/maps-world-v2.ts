import { refineClimate } from './maps-v2-climate';
import { influenceCover, influenceGuide, INFLUENCE_CONTINENT_COAST, INFLUENCE_FIRM_GROUND, INFLUENCE_WIDE_DESERT_CURVE, INFLUENCE_WORLD_FOREST_MOISTURE, type InfluenceGuide } from '../influence/maps-influence-field';
import { validateMap, type MapAreas, type MapDocument, type MapFeature, type MapLayer, type MapPoint } from '../maps-model';
import type { GenerationOptions } from './maps-generator';
import type { RegenerationPlan } from '../generation/maps-regeneration';
import { random } from '../maps-primitives';
import { DETAIL_SITES, WORLD_V2_LAYERS, v2Dependencies, v2LayerKey, v2SeedKey, type V2Recipe, type WorldRecipe } from './maps-v2-recipe';
import { dropGeneratedFeatures, regenerateAreas, type GivenArea } from './maps-v2-areas';
import { irregularMesh, signedArea, type Checkpoint } from './maps-v2-mesh';
import { clamp, components, fbm, relax, reshape, smoothstep } from './maps-v2-fields';
import { climateBand, elevationBand, riverClass } from './maps-v2-taxonomy';
import { meshHolds, placementIssues } from './maps-v2-patches';
import { applyDrawnWater, drawnHeights, drawnRelief, drawnWater, areas, aspectOf, bands, cooperative, drainage, elevation, resetPlacements, reviewWater, riverNetwork, riverPoints, runoff, simulation, spacingOf, terrainFields, waterLabels,
	paintOutweighs, type Climate, type Domain, type Elevation, type FixedRelief, type V2Simulation } from './maps-region-v2';
import { countryConstraintIssues, heldGround, keepRelief, keptAreas, keptGround, steadyAreas, keptRelief, keptWater, missedExits, openSeas, type Kept } from './maps-country-v2';
import { continentClimate, continentLocations, inFragment, orogeny, tectonicBelts, tectonicSkeleton, type Fragment } from './maps-continent-v2';
import { WORLD_CLIMATE_LATITUDE, WORLD_POLAR_LAND, WORLD_POLAR_LIMIT, parallelScale, worldLatitude, worldLongitude } from './maps-world-projection';

/** `world-v2`: one whole globe on a rectangular atlas (`maps-world-projection.ts`). It runs the physical stage functions
 * every V2 scale runs under its own orchestration, and is not a larger Continent:
 * - it has no footprint. Its land is several landmasses and island groups in one ocean, laid out on the sphere and only
 *   then drawn on the atlas, so a landmass near a pole is as large as one at the equator and looks wider;
 * - how much of the globe is land is a recipe value, met by the true area of the cells, not by counting them;
 * - latitude is the atlas' own: temperature and the wind belts follow it from pole to pole;
 * - its land is divided completely among Continents, which are semantic areas and not landmasses
 *   (`maps-world-areas.ts`); the ocean belongs to none;
 * - a range is a narrow belt on a landmass, never the landmass: relief is shared out within each landmass, most of which is
 *   lowland and upland of varied cover, and a range is a few hundred kilometres wide whatever the map's cells are;
 * - it shows only what matters across a world: the greatest rivers and ranges, broad terrain, named features, no towns;
 * - no land lies on the seam or near a pole, so nothing straddles the atlas' edge;
 * - it can be generated around Continent maps that existed first, with the machinery a Continent uses for its children.
 * Pure: no Vault or UI access. */

/** Share of the mesh a landmass must reach to count as one of the World's major landmasses. */
const MAJOR_LANDMASS = .004;
const RADIANS = Math.PI / 180;
/** How far inland the sea wets a World's land, in map heights (about 900 km on a globe of our size), and how strongly: the coast of a
 * landmass is wetter than its heart, so a landmass of any size has more than one cover. */
const WORLD_MARITIME = [.045, .34] as const;

/** One landmass or island arc as it is laid on the sphere: a tectonic skeleton (`tectonicSkeleton`) around a centre, as wide as `radius` radians of arc. */
interface Landmass { lon: number; lat: number; radius: number; crust: Fragment[]; islands: Fragment[]; rift: { angle: number; offset: number; phase: number } | null; }
const arcBetween = (lonA: number, latA: number, lonB: number, latB: number) => {
	const a = latA * RADIANS, b = latB * RADIANS, h = Math.sin((b - a) / 2) ** 2 + Math.cos(a) * Math.cos(b) * Math.sin((lonB - lonA) * RADIANS / 2) ** 2;
	return 2 * Math.asin(Math.sqrt(Math.min(1, h)));
};
/** The landmasses of the World that are large enough to matter, largest first: connected land of at least `MAJOR_LANDMASS` of the mesh. */
export function majorLandmasses(d: Domain): number[][] {
	const least = Math.max(8, Math.round(d.mask.length * MAJOR_LANDMASS));
	return components(d.mesh.neighbours, d.mask.map(v => v > 0 ? 'land' : '')).filter(group => group.length >= least).sort((a, b) => b.length - a.length || a[0]! - b[0]!);
}
/** The World's domain: land and ocean over the whole atlas.
 * - Four to seven major landmasses are set down far apart on the sphere, each a tectonic skeleton as a Continent's is,
 *   read in a plane that is true to scale around its own centre; three to five island arcs lie in the open ocean between.
 * - Where two landmasses would run together, a strait is cut between them, so they stay landmasses.
 * - One level is then chosen for the whole field so that the land's true area is the share of the globe the recipe asks for.
 * - Towards the poles land thins out and ends, irregularly, short of `WORLD_POLAR_LAND`; no land lies on the atlas' edge.
 * - A sea the land encloses stays a sea when it is large, and returns to land for hydrology to resolve when it is a pocket.
 * Around `kept` Continent maps the field is made first and they are laid into it as they are: their land is land, their
 * ocean is ocean, and the World's own landmasses keep clear of them. `enclosed` says a kept sea has no way to the ocean. */
export async function worldDomain(recipe: WorldRecipe, key: string, checkpoint: Checkpoint, kept?: Kept, drawing?: InfluenceGuide): Promise<{ domain: Domain; enclosed?: boolean }> {
	const aspect = aspectOf(recipe), mesh = await irregularMesh(key, DETAIL_SITES[recipe.detail], aspect, checkpoint, kept?.fixed), n = mesh.sites.length, near = mesh.neighbours, rng = random(key + ':world'), spacing = spacingOf(n, aspect);
	const lat = mesh.sites.map(([, y]) => worldLatitude(y)), lon = mesh.sites.map(([x]) => worldLongitude(x)), weight = mesh.cells.map((cell, i) => Math.abs(signedArea(cell)) * parallelScale(lat[i]!)), whole = weight.reduce((sum, v) => sum + v, 0);
	// Kept Continents are places the World's own land keeps away from, and count towards the landmasses it has.
	const rects = kept?.rects ?? [], taken: [number, number][] = rects.map(([x0, y0, x1, y1]) => [worldLongitude((x0 + x1) / 2 / aspect), worldLatitude((y0 + y1) / 2)]);
	/** A centre for a landmass of `reach` radians: of forty candidates the one farthest from every centre so far. */
	const place = (reach: number): [number, number] => {
		let best: [number, number] = [0, 0], value = -Infinity;
		for (let trial = 0; trial < 40; trial++) {
			const φ = Math.asin((rng() * 2 - 1) * Math.sin(56 * RADIANS)) / RADIANS, half = reach / RADIANS / Math.max(.35, parallelScale(φ)), room = Math.max(10, 172 - half), λ = (rng() * 2 - 1) * room, tie = rng();
			const score = taken.length ? Math.min(...taken.map(([a, b]) => arcBetween(λ, φ, a, b))) : tie;
			if (score > value) { value = score; best = [λ, φ]; }
		}
		taken.push(best); return best;
	};
	// The land the kept Continents bring is land whatever the level. The World's own landmasses are as many and as large as the rest of the recipe's share needs.
	const fixedLand = kept ? [...kept.state].reduce((sum, [i, value]) => sum + (value ? weight[i]! : 0), 0) + kept.other.reduce((sum, i) => sum + weight[i]!, 0) : 0, held = kept ? new Set([...kept.state.keys(), ...kept.other]) : undefined;
	const rest = Math.max(.02, recipe.land - fixedLand / whole), wanted = 4 + Math.floor(rng() * 4), own = Math.max(2, Math.round(wanted * rest / recipe.land)), base = Math.sqrt(4 * rest / (.45 * own));
	const masses: Landmass[] = [];
	for (let k = 0; k < own; k++) { const radius = clamp(base * (.6 + rng() * .55), .22, .72), [λ, φ] = place(radius); masses.push({ lon: λ, lat: φ, radius, ...tectonicSkeleton(random(`${key}:landmass:${k}`)) }); }
	for (let k = 3 + Math.floor(rng() * 3); k > 0; k--) {
		// An island arc in the open ocean: a few islands, each at least a couple of cells of this mesh, along a bending line.
		const radius = .24 + rng() * .14, [λ, φ] = place(radius), unit = spacing * Math.PI / radius, islands: Fragment[] = []; let heading = rng() * Math.PI * 2, x = -Math.cos(heading) * .7, y = -Math.sin(heading) * .7; const bend = (rng() - .5) * .7;
		for (let j = 4 + Math.floor(rng() * 4); j > 0; j--) { const a = unit * (1.1 + rng() * 1.3); islands.push({ x, y, a, b: a * (.55 + rng() * .4), angle: heading }); heading += bend; x += Math.cos(heading) * (a * 2.4 + unit * 2.4); y += Math.sin(heading) * (a * 2.4 + unit * 2.4); }
		masses.push({ lon: λ, lat: φ, radius, crust: [], islands, rift: null });
	}
	const mass = fbm(key + ':mass', 5, 2.4), shore = fbm(key + ':shore', 4, 9), warp = fbm(key + ':warp', 3, 1.4), twist = fbm(key + ':twist', 2, 2.6), edge = fbm(key + ':polar', 3, 3);
	const margin = Math.max(.02, 1.6 * spacing / aspect), clear = spacing * 2.5;
	const raw: number[] = [], limit: number[] = [];
	for (let i = 0; i < n; i++) {
		const [x, y] = mesh.sites[i]!, φ = lat[i]!, scale = parallelScale(φ), steer = drawing ? drawing.land([x, y]) * INFLUENCE_CONTINENT_COAST : 0;
		// Noise is read where the point lies on a map that is true to scale along its own parallel, so its grain is the same at every latitude.
		const nx = 1 + (x - .5) * aspect * scale, qx = twist(nx, y) * .5, qy = twist(nx + 13.7, y - 4.1) * .5;
		let first = -1, second = -1;
		for (const m of masses) {
			const pu = (lon[i]! - m.lon) * RADIANS * scale / m.radius, pv = (m.lat - φ) * RADIANS / m.radius; if (Math.abs(pu) > 1.7 || Math.abs(pv) > 1.7) continue;
			const u = pu + warp(nx + qx, y + qy) * .3, v = pv + warp(nx + qx + 23.9, y + qy - 11.3) * .3;
			let value = -1, coast = 1; for (const f of m.crust) value = Math.max(value, inFragment(f, u, v) * 1.5 + .05);
			if (m.rift) { const cos = Math.cos(m.rift.angle), sin = Math.sin(m.rift.angle), across = u * cos + v * sin - m.rift.offset - Math.sin((v * cos - u * sin) * 2.2 + m.rift.phase) * .06; if (steer <= 0) value = Math.min(value, -across * 1.4); coast = .25 + .75 * smoothstep(0, .3, -across); }
			if (m.crust.length) value += .05 + mass(nx, y) * .4 * coast + shore(nx, y) * .13 * coast;
			for (const f of m.islands) value = Math.max(value, inFragment(f, u, v) * 1.6 + shore(nx, y) * .04);
			if (value > first) { second = first; first = value; } else if (value > second) second = value;
		}
		// Two landmasses that meet are parted by a strait.
		let value = first - Math.max(0, second + .12) * 1.5;
		// Towards the poles the land thins; it ends between 70° and 76°, on an irregular coast.
		value -= smoothstep(52, 80, Math.abs(φ)) * .22;
		value += steer;
		for (const [x0, y0, x1, y1] of rects) { const px = x * aspect, away = Math.hypot(Math.max(x0 - px, 0, px - x1), Math.max(y0 - y, 0, y - y1)); value = Math.min(value, (away - clear) * 6); }
		raw.push(value);
		// The field is the one long loop of this stage: it yields as every stage does, by the shared scheduler.
		if (i % 256 === 255) await checkpoint();
		limit.push(mesh.boundary[i] ? -.1 : Math.min((WORLD_POLAR_LAND - 3 - Math.abs(φ) + clamp(edge(nx, y) * 5, -3, 3)) / 6, (Math.min(x, 1 - x) - margin) * 14));
	}
	await checkpoint();
	// The level is set so that all land together, the kept Continents' and the World's own, is the recipe's share of the globe.
	// Firm and Strong paint outweigh the recipe: its land is land and its sea is sea whatever the level, and the level answers for what's left. Past the recipe's share it rises until nothing unpainted is land. Gentle paint only leans the field, so it gives way.
	const ground = drawing ? mesh.sites.map(p => { const ask = drawing.ground(p); return Math.abs(ask) >= INFLUENCE_FIRM_GROUND ? Math.sign(ask) : 0; }) : undefined;
	const share = (level: number) => { let sum = fixedLand; for (let i = 0; i < n; i++) if (!held?.has(i) && (ground?.[i] ? ground[i]! > 0 && limit[i]! > 0 : Math.min(raw[i]! - level, limit[i]!) > 0)) sum += weight[i]!; return sum / whole; };
	let low = drawing ? -.7 : -.3, high = drawing ? 8 : .5;
	for (let pass = 0; pass < 18; pass++) { const level = (low + high) / 2; if (share(level) > recipe.land) low = level; else high = level; }
	const level = (low + high) / 2, mask = raw.map((value, i) => clamp(Math.min(ground?.[i] ? ground[i] > 0 ? Math.max(value - level, .3) : Math.min(value - level, -.3) : value - level, limit[i]!), -1, 1));
	if (kept) {
		for (const [i, value] of kept.state) mask[i] = value ? mask[i]! > 0 ? mask[i]! : 1 : mask[i]! <= 0 ? mask[i]! : -.3;
		// Ground inside a Continent's frame that the Continent does not show as its own (a border cut there) is the World's land.
		for (const i of kept.other) if (mask[i]! <= 0) mask[i] = 1;
	}
	const fixed = (group: readonly number[]) => !!kept && group.some(i => kept.state.has(i)), pocket = Math.max(6, Math.round(n * .004));
	for (const group of components(near, mask.map(v => v <= 0 ? 'water' : ''))) if (!group.some(i => mesh.boundary[i]) && group.length < pocket && !fixed(group)) for (const i of group) mask[i] = .02;
	for (const group of components(near, mask.map(v => v > 0 ? 'land' : ''))) if (group.length < 2 && !fixed(group) && !(kept && group.some(i => kept.other.includes(i)))) for (const i of group) mask[i] = -.02;
	const made: Domain = { kind: 'domain', mesh, mask, landform: 'island' }, enclosed = kept ? !openSeas(made, kept, aspect, key) : false;
	await checkpoint(); return { domain: made, ...(kept ? { enclosed } : {}) };
}
/** Share of a landmass that is mountain ground (from the mountain front up) where it has a range, for a Mountain coverage of 0 and of 1.
 * About half of it is high mountain. At the default coverage that is 8% of the landmass, 4% of it high. */
const MOUNTAIN_SHARE = [.03, .39] as const;
/** The ranges of a World: their crest lines, the landmass each lies on (its lowest cell) and how strong each is, from an
 * old, worn range (0.45) to a young one (up to 1). */
export interface WorldBelts { lines: MapPoint[][]; landmass: number[]; strength: number[]; }
/** The mountain belts of a World. Each major landmass has its own (`tectonicBelts`: a cordillera along a coast, a collision
 * belt along a spine, each long and curving). The ranges the recipe asks for go one to each landmass, largest first, before
 * any landmass has two, so that no great landmass is left without relief while another is all ranges. About a third of
 * them are old ranges. */
export async function worldBelts(d: Domain, recipe: V2Recipe, key: string, wanted: number, avoid?: (p: MapPoint) => boolean, checkpoint: Checkpoint = async () => {}): Promise<WorldBelts> {
	const pieces = majorLandmasses(d), seats = pieces.map(() => 0), out: WorldBelts = { lines: [], landmass: [], strength: [] }; if (!pieces.length || wanted < 1) return out;
	for (let seat = 0; seat < wanted; seat++) {
		let best = pieces.findIndex((_, k) => !seats[k]);
		if (best < 0) { best = 0; pieces.forEach((piece, k) => { if (piece.length / (seats[k]! + 1) > pieces[best]!.length / (seats[best]! + 1)) best = k; }); }
		seats[best]!++;
	}
	const age = random(key + ':age');
	for (const [k, piece] of pieces.entries()) { const count = seats[k]; for (const line of count ? await tectonicBelts(d, recipe, `${key}:landmass:${k}`, count, avoid, piece, checkpoint) : []) { const old = age() < .35, young = .85 + age() * .15; out.lines.push(line); out.landmass.push(piece[0]!); out.strength.push(old ? .45 : young); } }
	return out;
}
/** Shares the relief out within each landmass. The shared elevation stage ranks every land cell of the map together, which
 * on a World gave all the high ground to the landmasses that had a range and left the others flat: whole Continents of
 * mountain beside whole Continents of plain. Here each landmass keeps its own shape (what is higher stays higher) and has
 * its own distribution: mostly lowland, rising through upland to a mountain front, and above that front only the share a
 * range accounts for. A landmass without a range has no mountain ground at all. An old range tops out low. */
export function worldRelief(d: Domain, e: Elevation, recipe: V2Recipe, belts: WorldBelts, drawn?: FixedRelief): void {
	const near = d.mesh.neighbours, land = d.mask.map(v => v > 0), p = recipe.preferences, foot = .14 + p.ruggedness * .3, top = Math.min(1, .62 + p.ruggedness * .3 + p.mountainCoverage * .08);
	const lowland = (u: number) => .02 + (foot - .02) * u ** (1.9 - p.ruggedness * .9);
	let heights = e.heights;
	for (const piece of components(near, land.map(v => v ? 'land' : ''))) {
		if (piece.length < 6) continue;
		const member = d.mask.map(() => false); for (const i of piece) member[i] = true;
		const strong = belts.landmass.reduce((most, cell, k) => cell === piece[0] ? Math.max(most, belts.strength[k]!) : most, 0);
		const share = strong ? clamp(MOUNTAIN_SHARE[0] + p.mountainCoverage * (MOUNTAIN_SHARE[1] - MOUNTAIN_SHARE[0]), Math.min(.3, 4 / piece.length), .3) : 0, painted = drawn?.massif ? piece.filter(i => drawn.massif![i]! > .3).length / piece.length * .95 : 0, summit = .46 + (top - .46) * strong * strong;
		// Painted Mountains need as much mountain ground as was painted.
		const room = strong ? Math.min(.6, Math.max(share, painted)) : 0;
		heights = reshape(heights, member, u => { if (!room) return lowland(u);
			const v = u / (1 - room); return v <= .85 ? lowland(v / .85) : v <= 1 ? foot + (.46 - foot) * ((v - .85) / .15) ** 1.2 : .46 + (summit - .46) * ((u - 1 + room) / room) ** 1.3; });
	}
	e.heights = relax(near, heights, land, .25, 1).map((h, i) => land[i] ? clamp(h, .015, 1) : h);
	// Sharing the relief out would undo painted Highlands and Lowlands.
	if (drawn?.relief) e.heights = drawnHeights(e.heights, drawn.relief, land);
}
/** World climate: latitude is the atlas' own, from pole to pole, and the wind belts and their character are a Continent's
 * (`continentClimate`), with the sea's reach inland at a World's scale. The recipe's Temperature warms or cools the whole globe. On the land of a Continent map that existed
 * first the climate is what that map shows of itself, so the World's cover there is the Continent's. */
export async function worldClimate(d: Domain, out: MapDocument, recipe: V2Recipe, key: string, checkpoint: Checkpoint, kept?: Kept): Promise<Climate> {
	const c = await continentClimate(d, simulation(out, 'elevation', 'elevation'), simulation(out, 'water', 'drainage'), simulation(out, 'rivers', 'rivers'), recipe, key, checkpoint, worldLatitude, (recipe.preferences.temperature - .55) * .5, WORLD_MARITIME);
	// Bring boreal/arctic transitions onto the land already generated here. Dry
	// subtropics flank the humid equator; longitude still follows maritime supply,
	// prevailing winds and accepted relief, not an imposed biome mask.
	for (let i = 0; i < d.mask.length; i++) {
		const latitude = Math.abs(worldLatitude(d.mesh.sites[i]![1]));
		c.temperature[i] = clamp(c.temperature[i]! - latitude * (1 / WORLD_CLIMATE_LATITUDE - 1 / 78));
		c.moisture[i] = clamp(c.moisture[i]! - .18 * Math.exp(-(((latitude - 27) / 11) ** 2)));
		if (i % 256 === 255) await checkpoint();
	}
	// A broad humid landmass loses part of its available moisture downwind.
	// The loss follows physical width and supply, never a target share of open cover.
	for (const piece of components(d.mesh.neighbours, d.mask.map(v => v > 0 ? 'land' : ''))) {
		if (piece.length < 40) continue;
		let west = 1, east = 0, humidity = 0;
		for (const i of piece) { const [x] = d.mesh.sites[i]!; west = Math.min(west, x); east = Math.max(east, x); humidity += c.moisture[i]! / piece.length; }
		const loss = humidity * .3 * smoothstep(.05, .2, east - west);
		for (const i of piece) { const latitude = Math.abs(worldLatitude(d.mesh.sites[i]![1])), westerly = latitude >= 30 && latitude < 60, across = (d.mesh.sites[i]![0] - west) / (east - west || 1); c.moisture[i] = clamp(c.moisture[i]! - loss * smoothstep(.25, .95, westerly ? across : 1 - across)); }
		await checkpoint();
	}
	await refineClimate(d, simulation(out, 'elevation', 'elevation'), c, recipe, checkpoint, out.generator.v2?.inherited, kept);
	return c;
}
export function worldConstraintIssues(doc: MapDocument, regenerated: readonly string[] = WORLD_V2_LAYERS): string[] {
	const d = simulation(doc, 'boundary', 'domain'), issues: string[] = [];
	if (!d.mask.some(v => v > 0)) return ['no land'];
	if (regenerated.includes('boundary')) {
		if (d.mesh.boundary.some((frame, i) => frame && d.mask[i]! > 0)) issues.push('no land may lie on the edge of the atlas');
		if (d.mesh.sites.some(([, y], i) => d.mask[i]! > 0 && Math.abs(worldLatitude(y)) > WORLD_POLAR_LIMIT)) issues.push('no land may lie at a pole');
		// A drawing may ask for one great landmass: the painting outweighs the recipe's shape of a World.
			if (majorLandmasses(d).length < 2 && doc.generator.v2!.influence?.state !== 'active') issues.push('a World has more than one major landmass');
	}
	// A World's ranges are counted as the crest lines it has, old ranges among them, and a landmass too small for a belt has none: the
	// recipe's count is what is asked for, and one range is the least a World that asks for any must show.
	const e = simulation(doc, 'elevation', 'elevation');
	if (regenerated.includes('elevation') && doc.generator.v2!.recipe.constraints.mountainRanges.min >= 1 && !e.ridges.length) issues.push('no mountain range could be laid on this land');
	return [...issues, ...countryConstraintIssues(doc, regenerated.filter(kind => kind !== 'boundary')).filter(issue => !issue.startsWith('mountain ranges:'))];
}

/** No Vault/UI access. Accepted upstream simulation is consumed verbatim for selective rerolls. */
export async function generateWorldV2(input: MapDocument, plan: RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	validateMap(input); if (input.generator.id !== 'world-v2' || input.scale !== 'world' || !plan.v2 || plan.v2.recipe.scale !== 'world') throw new Error('World V2 requires the World scale, generator and recipe.');
	if (plan.v2.inherited) throw new Error('A World is the whole geography and has no parent map. No output was committed.');
	if (plan.blocked.length) throw new Error(plan.blocked.join(' '));
	// Continent maps that existed first are fixed ground. A place they cannot have is refused before anything is generated: nothing is moved, scaled or reshaped to fit.
	const given = plan.v2.protected ?? [], unfit = placementIssues(plan.v2.recipe, given);
	if (unfit.length) throw new Error(`${unfit.join(' ')} No output was committed.`);
	const { cancel, checkpoint } = cooperative(options); cancel(); let lastIssues: string[] = [], waived: MapDocument | undefined;
	// Generated named features belong to the locations stage and to one mesh: they go when either is replaced.
	const replace = plan.regenerated.includes('boundary') || plan.regenerated.includes('settlements'), source = replace ? structuredClone(input) : input; if (replace) dropGeneratedFeatures(source, false, !plan.regenerated.includes('boundary'));
	candidates: for (let attempt = 0; attempt < 4; attempt++) {
		let out = structuredClone(source); out.generator.seed = plan.seed; out.generator.v2 = structuredClone(plan.v2);
		const recipe = out.generator.v2.recipe as WorldRecipe, reset = plan.placements === 'reset', aspect = aspectOf(recipe), drawing = influenceGuide(plan.v2.influence, aspect); let kept: Kept | undefined, enclosed = false, missed: string[] = [];
		/** The kept Continents on the mesh this World has; a mesh made before they were placed does not hold their cells. */
		const keptOn = (d: Domain): Kept | undefined => {
			if (!given.length) return undefined; kept ??= heldGround(recipe, given, d);
			if (!meshHolds(d.mesh, aspect, kept.fixed)) throw new Error('This World’s mesh was made before its existing Continent maps were placed. Regenerate the World as a whole. No output was committed.');
			return kept;
		};
		const givenAreas = (d: Domain): GivenArea[] => { const around = keptOn(d); return around ? keptAreas(out, d, around, source) : []; };
		for (const kind of WORLD_V2_LAYERS) {
			if (!plan.regenerated.includes(kind)) continue;
			// Paint can take all of a candidate's land; the next candidate's coast may lie elsewhere.
			if (kind === 'elevation' && drawing && !simulation(out, 'boundary', 'domain').mask.some(v => v > 0)) { lastIssues = ['the drawing leaves no land']; continue candidates; }
			options.progress?.(`${kind}${attempt ? ` (candidate ${attempt + 1}/4)` : ''}`); await checkpoint();
			// A drawing is identified in `key` but never seeds a stream: an edit keeps this seed's mesh, coast and noise.
			const key = v2LayerKey(plan.seed, plan.v2, kind), rngKey = `${v2SeedKey(plan.seed, plan.v2, kind)}:attempt:${attempt}`; let data: V2Simulation | undefined, features: MapFeature[] = [], topology: MapAreas | undefined;
			if (kind === 'boundary') {
				if (given.length) kept = keptGround(recipe, given, steadyAreas(input));
				const { domain: d, enclosed: shut } = await worldDomain(recipe, rngKey, checkpoint, kept, drawing ?? undefined); data = d; enclosed = !!shut; features = await areas(d, d.mask.map(v => v > 0 ? 'land' : ''), kind, checkpoint);
			} else {
				const d = simulation(out, 'boundary', 'domain'), around = keptOn(d);
				if (kind === 'elevation') {
					// The ranges are tectonic belts read from each landmass, given to the shared relief stage as its crests: it makes no range of its own.
					const spines = around ? keptRelief(around, d, aspect, true, rngKey) : undefined, range = recipe.constraints.mountainRanges, draw = random(rngKey + ':ranges'), asked = range.min + Math.floor(draw() * (range.max - range.min + 1));
					// Painted ranges stand for the recipe's belts, Strong ones for all above its minimum, and the belts keep off them. Water waits for the finished relief, because `orogeny` still moves ground.
					const painted: FixedRelief | undefined = drawing ? { ...drawnRelief(drawing, d, recipe, rngKey, plan.seed), water: undefined } : undefined, drawnSpines = painted?.spines ?? [];
					const own = await worldBelts(d, recipe, rngKey, painted ? Math.max(asked - (painted.claims ?? 0), range.min - drawnSpines.length) : asked, drawing ? p => drawing.massif([p[0] / aspect, p[1]]) > .1 : spines?.relief.avoid, checkpoint);
					// A painted range belongs to the landmass under its middle, which then has mountain ground to share out.
					const onLand = d.mask.flatMap((v, i) => v > 0 ? [i] : []), lowest = new Map<number, number>(); for (const piece of components(d.mesh.neighbours, d.mask.map(v => v > 0 ? 'land' : ''))) for (const i of piece) lowest.set(i, piece[0]!);
					const seat = (points: readonly MapPoint[]) => { const [mx, my] = points[Math.floor(points.length / 2)]!; return lowest.get(onLand.reduce((best, i) => { const q = d.mesh.sites[i]!, b = d.mesh.sites[best]!; return (q[0] - mx) ** 2 + (q[1] - my) ** 2 < (b[0] - mx) ** 2 + (b[1] - my) ** 2 ? i : best; }, onLand[0]!))!; };
					const belts: WorldBelts = drawnSpines.length ? { lines: [...drawnSpines.map(spine => spine.points), ...own.lines], landmass: [...drawnSpines.map(spine => seat(spine.points)), ...own.landmass], strength: [...drawnSpines.map(spine => spine.strength ?? 1), ...own.strength] } : own;
					const relief: FixedRelief = { ...painted, spines: [...(spines?.relief.spines ?? []), ...drawnSpines, ...own.lines.map(points => ({ points, extend: [false, false] as [boolean, boolean] }))], avoid: spines?.relief.avoid ?? (() => false), scale: .45 };
					const e = await elevation(d, { ...recipe, constraints: { ...recipe.constraints, mountainRanges: { min: 0, max: 0 } } }, rngKey, checkpoint, undefined, relief); data = e;
					worldRelief(d, e, recipe, belts, painted); await orogeny(d, e, recipe, rngKey, belts.lines, worldLatitude, { strength: belts.strength }, checkpoint);
					if (drawing) await applyDrawnWater(d, e.heights, d.mask.map(v => v > 0), drawnWater(drawing, d, recipe, plan.seed), checkpoint);
					if (around && spines) { await keepRelief(d, e, around, aspect, true, rngKey, checkpoint); e.lineage = e.ridges.map((_, k) => spines.ids[k] ?? ''); }
					features = await areas(d, bands(d, e.heights.map((h, i) => d.mask[i]! > 0 ? elevationBand(h) : '')), kind, checkpoint);
					features.push(...e.ridges.map((points, i): MapFeature => ({ id: `v2-ridge-${i}`, kind: 'ridge', geometry: { type: 'polyline', points } })));
				} else if (kind === 'water') { const heights = simulation(out, 'elevation', 'elevation').heights, w = await drainage(d.mesh, d.mask, heights, recipe, rngKey, checkpoint, undefined, undefined, around ? keptWater(d, around, heights, aspect) : undefined, undefined, drawing ? drawnWater(drawing, d, recipe, plan.seed) : undefined); data = w;
					features = await areas(d, waterLabels(d, w, aspect), kind, checkpoint);
				} else if (kind === 'rivers') { const water = simulation(out, 'water', 'drainage'), courses = around ? keptWater(d, around, simulation(out, 'elevation', 'elevation').heights, aspect) : undefined, rivers = await riverNetwork(d, water, recipe, rngKey, checkpoint, undefined, courses, drawing ? drawnWater(drawing, d, recipe, plan.seed) : undefined); data = rivers;
					if (courses && plan.regenerated.includes('water')) missed = missedExits(courses, rivers);
					const total = runoff(d.mask, water) || 1;
					// A river a Continent map projected is one the World shows: it is never classed below a river here.
					const classed = (i: number) => { const own = riverClass(rivers.flow[i]! / total, rivers.order![i]!); return rivers.lineage?.[i] && own === 'stream' ? 'river' : own; };
					features = rivers.paths.map((path, i) => ({ id: `v2-river-${i}`, kind: classed(i), geometry: { type: 'polyline', points: riverPoints(d, path) }, flow: rivers.flow[i]! }));
				} else if (kind === 'climate') { const raw = await worldClimate(d, out, recipe, rngKey, checkpoint, around), c = drawing ? { ...raw, ...influenceCover(drawing, d.mesh.sites, d.mask, raw, INFLUENCE_WORLD_FOREST_MOISTURE, INFLUENCE_WIDE_DESERT_CURVE) } : raw; data = c;
					features = await areas(d, bands(d, c.temperature.map((t, i) => d.mask[i]! > 0 ? climateBand(t) : '')), kind, checkpoint);
				} else if (kind === 'terrain') features = await areas(d, terrainFields(d, simulation(out, 'elevation', 'elevation'), simulation(out, 'water', 'drainage'), simulation(out, 'climate', 'climate'), recipe, key).labels, kind, checkpoint);
				else if (kind === 'subdivisions') {
					// The Continents: kept areas exactly, generated ones regrown over all the land they leave. The key carries no candidate number.
					const result = regenerateAreas(source, out, key, reset, plan.regenerated.includes('boundary'), givenAreas(d));
					out.childMaps = out.childMaps.filter(binding => out.objects.some(object => object.id === binding.objectId));
					if (result === 'skip' || result === 'retain') continue;
					topology = result;
				} else { continentLocations(out, key, reset, options.locationInputs, !plan.regenerated.includes('boundary')); out.childMaps = out.childMaps.filter(binding => out.objects.some(object => object.id === binding.objectId)); }
			}
			const previous = source.layers.find(l => l.kind === kind), layer: MapLayer = { id: previous?.id ?? `layer-${kind}`, kind, revision: (previous?.revision ?? 0) + 1, features,
				generatedWith: { seed: plan.seed, settings: { ...input.generator.settings }, key }, dependsOn: v2Dependencies(recipe)[kind].map(upstream => { const l = out.layers.find(l => l.kind === upstream)!; return { layerId: l.id, revision: l.revision }; }), ...(data ? { simulation: data } : {}), ...(topology ? { areas: topology } : {}) };
			const index = out.layers.findIndex(l => l.kind === kind); if (index < 0) out.layers.push(layer); else out.layers[index] = layer;
			if (index < 0 && input.layers.length) for (const view of out.views) if (!view.visibleLayers.includes(layer.id)) view.visibleLayers.push(layer.id);
		}
		lastIssues = worldConstraintIssues(out, plan.regenerated);
		if (enclosed) lastIssues.push('the sea of an existing Continent map is shut in by land and cannot reach this World’s ocean; move it in the placement step of Regenerate world');
		if (missed.length) lastIssues.push('a river of an existing Continent map does not leave that map’s ground where its own map has it leave');
		// Paint outweighs a recipe minimum it leaves no room for, but only once no candidate meets the whole recipe.
		if (lastIssues.length) { if (drawing && lastIssues.every(paintOutweighs)) waived ??= out; if (attempt < 3 || !waived) continue; out = waived; }
		if (reset) resetPlacements(out, new Set([...given.map(patch => patch.objectId), ...options.locationInputs ?? []])); else reviewWater(out);
		// One geography, two readings: the physical view shows the ground, the political view the Continents on plain land.
		if (!input.layers.length) out.views.forEach((view, k) => { view.visibleLayers = out.layers.filter(l => l.kind !== 'climate' && (k !== 1 || l.kind !== 'elevation' && l.kind !== 'terrain')).map(l => l.id); });
		cancel(); validateMap(out); return out;
	}
	throw new Error(`World V2 constraints could not be satisfied after 4 deterministic candidates: ${lastIssues.join('; ')}. Reduce the constraints or change the seed/detail. No output was committed.`);
}
