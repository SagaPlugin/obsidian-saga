import { refineClimate } from './maps-v2-climate';
import { influenceCover, influenceGuide, INFLUENCE_COAST, INFLUENCE_CONTINENT_COAST, INFLUENCE_WIDE_DESERT_CURVE, type InfluenceGuide } from '../influence/maps-influence-field';
import { INFLUENCE_COLUMNS, INFLUENCE_ROWS } from '../influence/maps-influence';
import { validateMap, type MapAreas, type MapDocument, type MapFeature, type MapLayer, type MapObject, type MapPoint } from '../maps-model';
import type { GenerationOptions } from './maps-generator';
import type { RegenerationPlan } from '../generation/maps-regeneration';
import { hash, random } from '../maps-primitives';
import { CONTINENT_V2_DEPENDENCIES, CONTINENT_V2_LAYERS, DETAIL_SITES, PROTECTED_SHARE, divisionCount, frameExtent, v2LayerKey, v2LocationPlacementKey, v2SeedKey, type V2Recipe } from './maps-v2-recipe';
import { areasCurrent, areasLayer, dropGeneratedFeatures, regenerateAreas, setAreaCells, type GivenArea } from './maps-v2-areas';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { inlandWaterIssues, withInlandWater } from './maps-v2-inland-water';
import { irregularMesh, signedArea, type Checkpoint } from './maps-v2-mesh';
import { clamp, components, fbm, gradient, hops, relax, smoothstep } from './maps-v2-fields';
import { climateBand, elevationBand, riverClass, REGION_V2_TERRAIN } from './maps-v2-taxonomy';
import { meshHolds, placementIssues, patchClimate } from './maps-v2-patches';
import { toParent, type InheritedGeography } from './maps-continuity';
import { applyDrawnWater, besideLake, withLake, drawnRelief, drawnWater, polygonDomain, areas, aspectOf, bands, cooperative, drainage, elevation, generatedLocations, meetParent, locationGround, resetPlacements, reviewWater, riverKinds, riverLines, riverNetwork, runoff, seaOf, simulation, spacingOf, terrainFields, waterLabels,
	paintOutweighs, type Climate, type Domain, type Drainage, type Elevation, type FixedRelief, type Rivers, type V2Simulation } from './maps-region-v2';
import { takesWaters } from './maps-v2-courses';
import { continueChildAreas, givenAreaCells, placeHandedAreas, receivesAreas } from './maps-natural-areas';
import { nameWaters } from './maps-v2-water-names';
import { asSea, lakeLost, lakesFromSeas, shoreLakes, withHandedShore } from './maps-v2-shore-lake';
import { LAKE_LOST, NO_OUTLET, holdLakes, countryConstraintIssues, frameShare, heldGround, keepRelief, keptAreas, keptGround, steadyAreas, keptRelief, keptWater, linkedDomain, missedExits, openSeas, rankLocations, type Kept } from './maps-country-v2';

/** `continent-v2`: a landmass in its ocean, holding continent-scale physical geography and the Countries and direct Regions
 * that divide it. It runs the physical stage functions every V2 scale runs (`maps-region-v2.ts`) under its own
 * orchestration, and is not a Country with a larger extent:
 * - its footprint is its land. The coast is the border: there is no foreign ground, and the footprint may be several parts
 *   (the mainland and its islands), none of which touches the frame, so it can later be placed whole into a World;
 * - its climate is made of latitude and wind belts across the frame, not of one prevailing wind;
 * - its land is divided completely among Countries and direct Regions in one ownership array (`maps-v2-areas.ts`);
 * - it shows only what matters across a continent (`semanticResolution`): the great rivers, the broad terrain masses, the
 *   major cities, the named ranges, forests, deserts and wetlands, and a few sites;
 * - it can be generated around Country and Region maps that existed first, with the machinery a Country uses for Regions;
 * - it can be generated inside a Continent area of a World (`inherited`): then its footprint, coast, relief, ranges, rivers
 *   and lakes are the World's, its latitude is its area's place on the globe, and it adds what a Continent shows.
 * Pure: no Vault or UI access. */

/** Share of the mesh a Continent's land must at least reach; a smaller landmass is another candidate's failure. */
const MINIMUM_LAND = .07;
/** Degrees of latitude a kilometre north to south spans, on a world the size of ours. */
const KM_PER_DEGREE = 111;

/** One piece of continental crust: an ellipse in the Continent's own plane, where the land spans about -0.8 to 0.8. */
export interface Fragment { x: number; y: number; a: number; b: number; angle: number; }
/** The tectonic skeleton a Continent's shape is built on. A Continent is not a disc: it is crust laid along a line.
 * - **The main fragments** follow a wandering axis, each an ellipse stretched along it, so the bulk is elongated, bent or
 *   pinched where two fragments meet;
 * - **micro-plates** at the margin, stretched outwards, are its peninsulas, and the water between them its gulfs;
 * - **a rift** is one long, even coast where the crust was pulled apart: everything beyond a gently curving line is ocean;
 * - **satellite islands** are fragments left just off the coast, and an **archipelago** is an arc of small islands that
 *   runs on from one end of the axis.
 * Everything is scaled to fit the plane, so no part is cut by the frame. Seeded; the same key gives the same skeleton.
 * A World lays several of these on its globe (`maps-world-v2.ts`). */
export function tectonicSkeleton(rng: () => number): { crust: Fragment[]; islands: Fragment[]; rift: { angle: number; offset: number; phase: number } | null } {
	const crust: Fragment[] = [], islands: Fragment[] = [], count = 3 + Math.floor(rng() * 3), length = .8 + rng() * .5, step = length / (count - 1);
	let heading = rng() * Math.PI * 2, x = 0, y = 0;
	for (let k = 0; k < count; k++) {
		const a = step * (.9 + rng() * .45); crust.push({ x, y, a, b: a * (.45 + rng() * .4), angle: heading + (rng() - .5) * .7 });
		heading += (rng() - .5) * 1.1; x += Math.cos(heading) * step; y += Math.sin(heading) * step;
	}
	const main = crust.length, tip = { x, y, heading };
	for (let k = 2 + Math.floor(rng() * 3); k > 0; k--) {
		// A peninsula: a small plate at the edge of a main fragment, stretched away from it.
		const from = crust[Math.floor(rng() * main)]!, out = rng() * Math.PI * 2, a = .18 + rng() * .16, reach = (from.a + from.b) / 2 * .8 + a * .7;
		crust.push({ x: from.x + Math.cos(out) * reach, y: from.y + Math.sin(out) * reach, a, b: a * (.35 + rng() * .3), angle: out + (rng() - .5) * .5 });
	}
	for (let k = Math.floor(rng() * 3); k > 0; k--) {
		// A satellite island: a fragment left behind beyond a narrow strait.
		const from = crust[Math.floor(rng() * main)]!, out = rng() * Math.PI * 2, a = .07 + rng() * .07, reach = (from.a + from.b) / 2 * 1.25 + a + .05;
		islands.push({ x: from.x + Math.cos(out) * reach, y: from.y + Math.sin(out) * reach, a, b: a * (.5 + rng() * .4), angle: rng() * Math.PI });
	}
	if (rng() < .6) {
		// An archipelago: an arc of small islands that carries the axis on beyond its end.
		let ax = tip.x, ay = tip.y, turn = tip.heading; const bend = (rng() - .5) * .5;
		for (let k = 3 + Math.floor(rng() * 3); k > 0; k--) { turn += bend; ax += Math.cos(turn) * .13; ay += Math.sin(turn) * .13; const a = .035 + rng() * .035; islands.push({ x: ax, y: ay, a, b: a * (.5 + rng() * .4), angle: turn }); }
	}
	// Centred on the main crust and scaled so that every part lies inside the plane.
	const all = [...crust, ...islands], cx = crust.slice(0, main).reduce((sum, f) => sum + f.x, 0) / main, cy = crust.slice(0, main).reduce((sum, f) => sum + f.y, 0) / main;
	for (const f of all) { f.x -= cx; f.y -= cy; }
	const reach = (f: Fragment, sin: boolean) => Math.hypot(f.a * (sin ? Math.sin(f.angle) : Math.cos(f.angle)), f.b * (sin ? Math.cos(f.angle) : Math.sin(f.angle)));
	const xs = all.flatMap(f => [f.x - reach(f, false), f.x + reach(f, false)]), ys = all.flatMap(f => [f.y - reach(f, true), f.y + reach(f, true)]), mx = (Math.min(...xs) + Math.max(...xs)) / 2, my = (Math.min(...ys) + Math.max(...ys)) / 2;
	const scale = .9 / Math.max((Math.max(...xs) - Math.min(...xs)) / 2, (Math.max(...ys) - Math.min(...ys)) / 2);
	for (const f of all) { f.x = (f.x - mx) * scale; f.y = (f.y - my) * scale; f.a *= scale; f.b *= scale; }
	const rift = rng() < .7 ? { angle: rng() * Math.PI * 2, offset: .5 + rng() * .3, phase: rng() * 6 } : null;
	return { crust, islands, rift };
}
/** How far inside a fragment a point lies, in the plane's units: positive inside, falling away outside. */
export function inFragment(f: Fragment, u: number, v: number): number {
	const cos = Math.cos(f.angle), sin = Math.sin(f.angle), dx = u - f.x, dy = v - f.y;
	return (1 - Math.hypot((dx * cos + dy * sin) / f.a, (dy * cos - dx * sin) / f.b)) * (f.a + f.b) / 2;
}
/** The Continent's domain: crust laid along a tectonic skeleton (`tectonicSkeleton`), then roughened at every scale. The
 * plane is warped twice over, which shears and twists the fragments so no ellipse survives; five octaves shape gulfs and
 * headlands and four more the shoreline; a rifted coast stays long and even; far northern or southern coasts are cut
 * deeper, as fjords. Land is the Continent; everything else is ocean that reaches the frame. Enclosed water returns to land
 * for hydrology to resolve, and specks of land sink; islands large enough to matter stay and are parts of the footprint.
 * `kx` and `ky` narrow or widen the plane across and down until the land has the proportions the recipe asks for.
 * Around `kept` child maps the field is made first and they are laid into it as they are: their land is land, their sea is
 * sea and is joined to the ocean, and the land reaches out to hold them. `enclosed` says a child's sea has no way out. */
export async function continentDomain(recipe: V2Recipe, key: string, checkpoint: Checkpoint, kept?: Kept, drawing?: InfluenceGuide): Promise<{ domain: Domain; share: [number, number]; enclosed?: boolean }> {
	const aspect = aspectOf(recipe), mesh = await irregularMesh(key, DETAIL_SITES[recipe.detail], aspect, checkpoint, kept?.fixed), n = mesh.sites.length, near = mesh.neighbours, rng = random(key + ':continent');
	const mass = fbm(key + ':mass', 5, 1.9), shore = fbm(key + ':shore', 4, 8), warp = fbm(key + ':warp', 3, 1.1), twist = fbm(key + ':twist', 2, 2.3), spacing = spacingOf(n, aspect);
	const skeleton = tectonicSkeleton(rng), latitude = continentLatitude(recipe); let cx = aspect / 2, cy = .5;
	// Land reaches out to a kept child from its land side; on its sea side the ocean is left to come in.
	const given = kept ? new Set([...kept.land, ...kept.other, ...kept.inland]) : undefined, beside = given ? hops(near, mesh.sites.map((_, i) => given.has(i))) : undefined, seaward = kept ? hops(near, mesh.sites.map((_, i) => kept.state.get(i) === 0 && !kept.inland.has(i))) : undefined;
	const minimum = Math.max(3, Math.round(n * .0025));
	// A drawing's steer is the same on every pass, so it is read once per site.
	const steers = drawing ? mesh.sites.map(p => drawing.land(p) * INFLUENCE_CONTINENT_COAST) : null;
	const shaped = (kx: number, ky: number, steered = true): Domain => {
		const mask = mesh.sites.map(([x, y], i) => {
			const px = x * aspect, pu = (px - cx) / (aspect / 2) * kx, pv = (y - cy) / .5 * ky;
			// Domain warping: the plane is displaced by a field that was itself displaced.
			const qx = twist(px, y) * .5, qy = twist(px + 13.7, y - 4.1) * .5, u = pu + warp(px + qx, y + qy) * .34, v = pv + warp(px + qx + 23.9, y + qy - 11.3) * .34;
			// A drawing's steer reads the frame, not the narrowed plane, so painted ground stays where it was painted. It is scaled to a Continent's mask, which is -1 wherever there is no crust.
			const steer = steers && steered ? steers[i]! : 0;
			let value = -1; for (const f of skeleton.crust) value = Math.max(value, inFragment(f, u, v) * 1.5 + .05);
			let coast = 1;
			if (skeleton.rift) {
				// A rifted margin: beyond the line there is no crust, and the coast along it is drawn with little noise.
				const cos = Math.cos(skeleton.rift.angle), sin = Math.sin(skeleton.rift.angle), across = u * cos + v * sin - skeleton.rift.offset - Math.sin((v * cos - u * sin) * 2.2 + skeleton.rift.phase) * .06;
				// Painted land has its crust whatever the skeleton says: a rift across it would cut it in a straight line.
				if (steer <= 0) value = Math.min(value, -across * 1.4); coast = .25 + .75 * smoothstep(0, .3, -across);
			}
			// Fjords: a coast in the far north or south is cut deeper and finer.
			const cold = smoothstep(52, 68, Math.abs(latitude(y)));
			value += .07 + mass(px, y) * .42 * coast + shore(px, y) * (.1 + .1 * cold) * coast;
			for (const f of skeleton.islands) value = Math.max(value, inFragment(f, u, v) * 1.6 + shore(px, y) * .04);
			if (beside && beside[i]! < seaward![i]!) value = beside[i]! <= 2 ? Math.max(value, .5) : value + .45 * Math.exp(-((beside[i]! * spacing / .1) ** 2));
			value += steer;
			return clamp(Math.min(value, (Math.min(x, 1 - x, y, 1 - y) - .04) * 8), -1, 1);
		});
		if (kept) {
			for (const [i, value] of kept.state) mask[i] = value ? mask[i]! > 0 ? mask[i]! : 1 : mask[i]! <= 0 ? mask[i]! : -.3;
			// Ground inside a child's frame that the child does not show as its own (a Country's neighbours, a border cut there) is the Continent's land.
			for (const i of kept.other) if (mask[i]! <= 0) mask[i] = 1;
		}
		const fixed = (group: readonly number[]) => !!kept && group.some(i => kept.state.has(i));
		for (const group of components(near, mask.map(v => v <= 0 ? 'water' : ''))) if (!group.some(i => mesh.boundary[i]) && !fixed(group)) for (const i of group) mask[i] = .02;
		for (const group of components(near, mask.map(v => v > 0 ? 'land' : ''))) if (group.length < minimum && !fixed(group) && !(kept && group.some(i => kept.other.includes(i)))) for (const i of group) mask[i] = -.02;
		return { kind: 'domain', mesh, mask, landform: 'island' };
	};
	let kx = 1, ky = 1, made = shaped(kx, ky), share = frameShare(made);
	if (kept) {
		// Around kept children the frame was fixed beforehand, so the land is widened or narrowed to span its share of it across and down.
		const bounded = (k: number) => Math.max(.5, Math.min(4, k));
		for (let pass = 0; pass < 8 && share[0] > 0 && share[1] > 0 && Math.max(Math.abs(share[0] / PROTECTED_SHARE - 1), Math.abs(share[1] / PROTECTED_SHARE - 1)) > .015; pass++) {
			await checkpoint();
			kx = bounded(kx * share[0] / PROTECTED_SHARE); ky = bounded(ky * share[1] / PROTECTED_SHARE); made = shaped(kx, ky); share = frameShare(made);
		}
	} else {
		const proportion = async () => { for (let pass = 0; pass < 5 && share[0] > 0 && share[1] > 0 && Math.abs(share[0] / share[1] - 1) > .015; pass++) {
			await checkpoint();
			if (share[0] > share[1]) kx *= share[0] / share[1]; else ky *= share[1] / share[0];
			made = shaped(kx, ky); share = frameShare(made);
		} };
		await proportion();
		// Paint outweighs the recipe (owner's decision): where painted Sea takes most of the land the recipe's Continent would have, that
		// Continent, unpainted, moves to where it fits best away from painted Sea and the frame, nearest the middle among equals,
		// and is made smaller only if it fits nowhere. It stays where it was when that leaves it no more land. The search reads the
		// drawing's grid, so it costs the same at every detail.
		const sea: MapPoint[] = []; if (drawing) for (let y = 0; y < INFLUENCE_ROWS; y += 2) for (let x = 0; x < INFLUENCE_COLUMNS; x += 2) { const p: MapPoint = [(x + .5) / INFLUENCE_COLUMNS, (y + .5) / INFLUENCE_ROWS]; if (drawing.ground(p) < 0) sea.push([p[0] * aspect, p[1]]); }
		const landOf = (domain: Domain) => domain.mask.reduce((sum, v) => sum + (v > 0 ? 1 : 0), 0); if (sea.length) await checkpoint();
		const dry = sea.length ? shaped(1, 1, false) : null;
		if (dry && landOf(made) < landOf(dry) / 2) {
			const extent = (axis: 0 | 1) => dry.mesh.sites.reduce((most, p, i) => dry.mask[i]! > 0 ? Math.max(most, Math.abs(axis ? p[1] - cy : p[0] * aspect - cx)) : most, .05);
			const [hx, hy] = [extent(0), extent(1)], margin = .05, stay = { made, share, kx, ky, cx, cy }; let fit = -1;
			for (let gy = 1; gy < 12; gy++) for (let gx = 1; gx < 16; gx++) {
				const px = aspect * gx / 16, y = gy / 12; let room = Math.min((px - margin) / hx, (aspect - px - margin) / hx, (y - margin) / hy, (1 - y - margin) / hy);
				for (const [sx, sy] of sea) room = Math.min(room, Math.hypot((sx - px) / hx, (sy - y) / hy));
				if (room > fit + 1e-9 || room > fit - 1e-9 && Math.hypot(px - aspect / 2, y - .5) < Math.hypot(cx - aspect / 2, cy - .5)) { fit = room; cx = px; cy = y; }
			}
			kx = ky = Math.min(4, Math.max(1, 1 / fit)); await checkpoint(); made = shaped(kx, ky); share = frameShare(made); await proportion();
			if (landOf(made) <= landOf(stay.made)) ({ made, share, kx, ky, cx, cy } = stay);
		}
	}
	const enclosed = kept ? !openSeas(made, kept, aspect, key) : false;
	await checkpoint(); return { domain: made, share: kept ? frameShare(made) : share, ...(kept ? { enclosed } : {}) };
}
/** The latitude, in degrees, of each row of the map: north is up. The frame's height in kilometres is the span, and the
 * recipe's temperature sets where its middle lies, from the equator (1) to the far north (0). A Continent tall enough
 * reaches across the equator; below it the same belts run the other way round. */
export function continentLatitude(recipe: V2Recipe, held?: InheritedGeography, kept?: Kept): (y: number) => number {
	// Inside a World the latitude is not the recipe's to say: it is where the Continent's area lies on the globe, south of the equator as well.
	if (held?.latitude) { const [north, south] = held.latitude; return y => north + (south - north) * y; }
	const span = recipe.extent.heightKm / KM_PER_DEGREE;
	let centre = (1 - recipe.preferences.temperature) * 70;
	// Existing children constrain the broad latitude tendency as well as their own
	// protected cells, so a cold enclave can propagate through a later World placement.
	const signatures = (kept?.patches ?? []).flatMap(patch => {
		const c = patchClimate(patch.layout.patch); if (!c) return [];
		return c.samples.map(s => (1 - s.warmth) * 78 - (.5 - toParent(patch.layout.transform, s.point)[1]) * span);
	});
	if (signatures.length) centre = clamp(signatures.reduce((sum, v) => sum + v, 0) / signatures.length, 0, 80);
	return y => Math.max(-90, Math.min(90, centre + (.5 - y) * span));
}
/** Continental climate. Temperature follows latitude and height. Moisture is carried by the wind belt of each latitude:
 * easterly trades below 30°, westerlies between 30° and 60°, polar easterlies beyond, each cell taking what its upwind
 * neighbours hold, gaining on rising ground and drying in the lee of higher ground. The belts' own character is added:
 * wet near the equator, dry under the subtropical highs. The recipe then sets the spread, keeping the ranks.
 * `latitude` is the latitude of each row where the recipe does not say it (a Continent inside a World, a World itself), and
 * `warmth` is added to every temperature (a World warmer or colder than ours). `maritime` is how far inland, in map heights,
 * the sea still wets the land, and how strongly: on a World a map height is the whole meridian, so the sea's reach is a small
 * part of it and the heart of a great landmass is dry. */
export async function continentClimate(d: Domain, e: Elevation, w: Drainage, rivers: Rivers, recipe: V2Recipe, key: string, checkpoint: Checkpoint, latitude: (y: number) => number = continentLatitude(recipe), offset = 0, maritime: readonly [number, number] = [.12, .2]): Promise<Climate> {
	const aspect = aspectOf(recipe), n = d.mask.length, land = d.mask.map(v => v > 0), sites = d.mesh.sites, near = d.mesh.neighbours, p = recipe.preferences;
	const wet = new Set([...w.lakes.flat(), ...rivers.paths.flat()]), sea = seaOf(d), water = hops(near, sea.map((v, i) => v || wet.has(i))).map(v => v * spacingOf(n, aspect));
	const drift = fbm(key + ':moisture', 3, 1.6), warmth = fbm(key + ':temperature', 2, 1.2), temperature: number[] = [], moisture: number[] = [];
	const degrees = sites.map(([, y]) => latitude(y)), wind = degrees.map(lat => { const a = Math.abs(lat); return a < 30 || a >= 60 ? -1 : 1; });
	// Each belt is walked from its upwind side: westerlies from the west, easterlies from the east.
	const transport = sites.map((_, i) => i).sort((a, b) => wind[a]! - wind[b]! || (sites[a]![0] - sites[b]![0]) * wind[a]! || a - b);
	for (const i of transport) {
		const [x, y] = sites[i]!, px = x * aspect, h = e.heights[i]!, lat = Math.abs(degrees[i]!), from = near[i]!.filter(j => (sites[j]![0] - x) * wind[i]! < 0 && moisture[j] !== undefined);
		const upwind = from.length ? from.reduce((sum, j) => sum + moisture[j]!, 0) / from.length : p.moisture;
		const lift = from.length ? Math.max(0, h - from.reduce((sum, j) => sum + e.heights[j]!, 0) / from.length) : 0, shadow = from.length ? Math.max(0, Math.max(...from.map(j => e.heights[j]!)) - h) : 0;
		temperature[i] = clamp(1 - lat / 78 - h * .38 + warmth(px, y) * .05 + offset);
		moisture[i] = clamp(p.moisture * .4 + upwind * .42 + Math.exp(-water[i]! / maritime[0]) * maritime[1] + p.wetness * .1 + lift * .9 - shadow * 1.4 - h * .1 + drift(px, y) * .28
			+ Math.exp(-((lat / 11) ** 2)) * .24 - Math.exp(-(((lat - 27) / 10) ** 2)) * .26 + Math.exp(-(((lat - 50) / 13) ** 2)) * .08);
	}
	await checkpoint();
	const humid = relax(near, moisture, land, .35, 2);
	return { kind: 'climate', temperature: relax(near, temperature, land, .5, 1).map(v => clamp(v)), moisture: relax(near, humid, land, .3, 1).map(v => clamp(v)) };
}
export function continentConstraintIssues(doc: MapDocument, regenerated: readonly string[] = CONTINENT_V2_LAYERS): string[] {
	const d = simulation(doc, 'boundary', 'domain'), n = d.mask.length, land = d.mask.filter(v => v > 0).length, issues: string[] = [];
	if (!land) return ['no land'];
	if (regenerated.includes('settlements')) for (const id of missingCountryCities(doc)) issues.push(`Country ${id} has no valid city site; change its geography or placement constraints`);
	// A linked child's footprint, coast, ranges, rivers and lakes are its World's; the recipe's counts only shape what it adds.
	if (doc.generator.v2!.inherited) return issues;
	if (regenerated.includes('boundary') && !doc.generator.v2!.authoredBoundary) {
		if (land < n * MINIMUM_LAND) issues.push('the Continent is too small for its frame');
		if (d.mesh.boundary.some((frame, i) => frame && d.mask[i]! > 0)) issues.push('the Continent must lie inside its frame');
		issues.push(...inlandWaterIssues(doc.generator.v2!, d));
	}
	// The counts of ranges, rivers and lakes are read as a Country reads them: what a child map that existed first brought with it is not the
	// Continent's own. As with rivers, the ranges it shows of its children count towards the least it must show: a Continent built around
	// the mountains of its Countries has its mountain systems, and its own relief keeps out of their ground.
	const kept = simulation(doc, 'elevation', 'elevation').lineage?.filter(Boolean).length ?? 0, least = doc.generator.v2!.recipe.constraints.mountainRanges.min;
	return [...issues, ...countryConstraintIssues(doc, regenerated.filter(kind => kind !== 'boundary')).filter(issue => { const made = /^mountain ranges: produced (\d+),/u.exec(issue); return !made || Number(made[1]) + kept < least || Number(made[1]) >= least; })];
}
/** Coverage is derived from canonical ownership and placed city points, never another political/coordinate system. */
export function missingCountryCities(doc: MapDocument): string[] {
	const d = simulation(doc, 'boundary', 'domain'), topology = areasLayer(doc)?.areas;
	if (!topology) return [];
	const locator = cellLocator(d.mesh, aspectOf(doc.generator.v2!.recipe)), lake = new Set(simulation(doc, 'water', 'drainage').lakes.flat()), represented = new Set<number>();
	for (const object of doc.objects) if (object.kind === 'city' && object.geometry?.type === 'point' && !object.needsAttention) {
		const cell = locator.at(object.geometry.point), owner = topology.owner[cell]!;
		if (owner >= 0 && d.mask[cell]! > 0 && !lake.has(cell)) represented.add(owner);
	}
	return topology.administrative.filter((id, owner) => doc.objects.find(object => object.id === id)?.kind === 'country' && !represented.has(owner));
}
/** The mountain belts of a Continent, as crest lines its relief is built around. Ranges are not scattered: they are belts.
 * - A **cordillera** runs parallel to a coast, a few cells inland, as where ocean floor is pushed under the land;
 * - a **collision belt** runs deep inland along the spine of the landmass, as where two pieces of crust met.
 * They alternate, the first by seed, each long and gently curving, and each keeps clear of the others. They are read from
 * the accepted land itself, so an elevation reroll needs nothing but the boundary layer. `avoid` is ground a belt keeps out
 * of (child maps that existed first). `landmass` is the connected land the belts are read from where a map has several (a
 * World); absent, the largest. */
export async function tectonicBelts(d: Domain, recipe: V2Recipe, key: string, wanted: number, avoid: (p: MapPoint) => boolean = () => false, landmass?: readonly number[], checkpoint: Checkpoint = async () => {}): Promise<MapPoint[][]> {
	const mesh = d.mesh, n = d.mask.length, near = mesh.neighbours, aspect = aspectOf(recipe), spacing = spacingOf(n, aspect), rng = random(key + ':belts'), land = d.mask.map(v => v > 0);
	const main = new Set(landmass ?? components(near, land.map(v => v ? 'land' : '')).reduce<number[]>((best, piece) => piece.length > best.length ? piece : best, []));
	if (main.size < 12 || wanted < 1) return [];
	const coast = hops(near, d.mask.map(v => v <= 0)), at = (i: number): MapPoint => [mesh.sites[i]![0] * aspect, mesh.sites[i]![1]], extent = Math.sqrt(main.size) * spacing;
	const smoothCoast = relax(near, coast.map(v => Number.isFinite(v) ? v : 0), land, .65, 4), direction = gradient(mesh.sites.map((_, i) => at(i)), near, smoothCoast);
	// Land that is small on its map has room for fewer belts.
	wanted = Math.min(wanted, Math.max(1, Math.round(extent / .2)));
	// A belt keeps a few cells clear of ground it must avoid, so its foot does not stand against a child map's edge.
	const clear = hops(near, mesh.sites.map((_, i) => avoid(at(i))));
	const usable = (i: number) => main.has(i) && !mesh.boundary[i] && clear[i]! > 4, taken = new Array<number>(n).fill(Infinity), belts: MapPoint[][] = [];
	/** Walks from `start` both ways along `heading`, each step to the neighbour that best keeps the direction and `prefers`. */
	const trace = (start: number, heading: number, steps: number, prefers: (i: number) => number): number[] => {
		const line = [start], seen = new Set(line);
		for (const turn of [0, Math.PI]) {
			let dx = Math.cos(heading + turn), dy = Math.sin(heading + turn), here = start;
			for (let k = 0; k < steps; k++) {
				const [hx, hy] = at(here); let best = -1, value = -Infinity;
				for (const j of near[here]!) { if (seen.has(j) || !usable(j) || taken[j]! < 4) continue; const [jx, jy] = at(j), length = Math.hypot(jx - hx, jy - hy) || 1, along = ((jx - hx) * dx + (jy - hy) * dy) / length;
					if (along < .15) continue; const score = along + prefers(j); if (score > value) { value = score; best = j; } }
				if (best < 0) break;
				const [bx, by] = at(best), length = Math.hypot(bx - hx, by - hy) || 1; dx = dx * .75 + (bx - hx) / length * .25; dy = dy * .75 + (by - hy) / length * .25; const norm = Math.hypot(dx, dy) || 1; dx /= norm; dy /= norm;
				seen.add(best); if (turn) line.unshift(best); else line.push(best); here = best;
			}
		}
		return line;
	};
	const depth = Math.max(2, Math.min(6, Math.round(.07 / spacing)));
	const compression = rng() < .65; let side = rng() * Math.PI * 2;
	for (let attempt = 0; belts.length < wanted && attempt < wanted * 3; attempt++) {
		await checkpoint();
		// Some crust has only interior uplift. A coast is not automatically an active margin.
		const cordillera = compression && rng() < .65;
		const steps = Math.round(extent * (.3 + rng() * .25) / spacing), free = [...main].filter(i => usable(i) && taken[i]! >= 6).sort((a, b) => a - b); if (!free.length) break;
		let line: number[];
		if (cordillera) {
			// The coast that faces `side`: start at the cell of the belt's depth that lies farthest that way, and follow the coast.
			const band = free.filter(i => coast[i] === depth); if (!band.length) continue;
			const start = band.reduce((best, i) => at(i)[0] * Math.cos(side) + at(i)[1] * Math.sin(side) > at(best)[0] * Math.cos(side) + at(best)[1] * Math.sin(side) ? i : best, band[0]!);
			const tangent = Math.atan2(direction.y[start]!, direction.x[start]!) + Math.PI / 2;
			line = trace(start, tangent + (rng() - .5) * .4, steps, i => -Math.abs(smoothCoast[i]! - depth) * .22); side += 1.9 + rng() * 1.2;
		} else {
			// The spine of the land: start where the sea is farthest, and keep to ground far from it.
			const start = free.reduce((best, i) => coast[i]! > coast[best]! ? i : best, free[0]!), deepest = coast[start]! || 1;
			line = trace(start, rng() * Math.PI, steps, i => coast[i]! / deepest * .5);
		}
		if (line.length < 5) continue;
		const marks = hops(near, land.map((_, i) => line.includes(i))); for (let i = 0; i < n; i++) if (marks[i]! < taken[i]!) taken[i] = marks[i]!;
		belts.push(line.filter((_, k) => k % 2 === 0 || k === line.length - 1).map(i => [...mesh.sites[i]!] as MapPoint));
	}
	return belts;
}
/** Continental geomorphic finish of the shared structural surface. It never raises a second
 * uniform crest or applies mountain noise across unrelated high ground. Latitude-dependent
 * weathering gently incises flanks; bounded slope relaxation leaves Water as drainage authority. */
export async function orogeny(d: Domain, e: Elevation, recipe: V2Recipe, key: string, belts: readonly MapPoint[][], latitude: (y: number) => number = continentLatitude(recipe), world?: { strength: readonly number[] }, checkpoint: Checkpoint = async () => {}): Promise<void> {
	const mesh = d.mesh, n = d.mask.length, aspect = aspectOf(recipe), spacing = spacingOf(n, aspect), land = d.mask.map(v => v > 0), h = e.heights;
	const width = world ? Math.max(.014, spacing * 1.3) : Math.max(.05, spacing * 2.5), lines = belts.map(line => line.map(([x, y]): MapPoint => [x * aspect, y]));
	const weathering = fbm(key + ':weathering', 2, Math.min(2, 1 / (spacing * 8)));
	for (let i = 0; i < n; i++) {
		if (i % 64 === 0) await checkpoint();
		if (!land[i]) continue; const px = mesh.sites[i]![0] * aspect, py = mesh.sites[i]![1];
		// The nearest belt, and which side of it this cell lies on.
		let best = Infinity, toward = 0;
		for (const line of lines) for (let k = 0; k + 1 < line.length; k++) {
			const a = line[k]!, b = line[k + 1]!, dx = b[0] - a[0], dy = b[1] - a[1], t = clamp(((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1)), away = Math.hypot(px - a[0] - dx * t, py - a[1] - dy * t);
			if (away < best) { best = away; toward = px - a[0] - dx * t; }
		}
		if (best < width * 4) {
			// Trades and polar winds blow from the east, westerlies from the west: the lee is downwind of the crest.
			const lat = Math.abs(latitude(py)), wind = lat < 30 || lat >= 60 ? -1 : 1, lee = toward * wind > 0, reach = best / width;
			h[i] = h[i]! - (lee ? .008 : .02) * Math.exp(-((reach - 1.1) ** 2) * 2) * (.8 + weathering(px, py) * .2) * smoothstep(.2, .5, h[i]!);
		}
	}
	// What a slope holds is a fall per distance, so the fall between two cells that rock holds grows with the cells.
	const talus = spacing * 6;
	for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n; i++) {
		if (i % 128 === 0) await checkpoint();
		if (!land[i]) continue; let low = -1; for (const j of mesh.neighbours[i]!) if (land[j] && (low < 0 || h[j]! < h[low]!)) low = j;
		if (low < 0) continue; const drop = h[i]! - h[low]!; if (drop > talus) { const moved = (drop - talus) * .25; h[i] = h[i]! - moved; h[low] = h[low]! + moved; }
	}
	for (let i = 0; i < n; i++) if (land[i]) h[i] = clamp(h[i]!, .015, 1);
}
/** Named terrain masses of a Continent. A feature a continent names (a range, a forest, a desert) is a region of its own,
 * on the scale of a Country and generally smaller, not the whole of a biome: each is grown from the heart of a mass of one
 * cover to a size between a quarter and a little over half of an average Country, mostly inside that cover and a little
 * way across its edge where the ground beside it is nearer than the far end of the mass. A large mass gives two. They
 * overlay the Countries and Regions and own nothing. Returns how many were made. */
function continentFeatures(out: MapDocument, key: string, limit: number, sameMesh: boolean): number {
	if (limit <= 0 || !areasCurrent(out)) return 0;
	const d = simulation(out, 'boundary', 'domain'), g = locationGround(out), near = d.mesh.neighbours, n = d.mask.length, recipe = out.generator.v2!.recipe, aspect = aspectOf(recipe);
	const size = d.mesh.cells.map(cell => Math.abs(signedArea(cell))), land = g.mask.map(v => v > 0), total = land.reduce((sum, v, i) => sum + (v ? size[i]! : 0), 0), country = total / Math.max(1, areasLayer(out)?.areas.administrative.length ?? divisionCount(recipe));
	const family = (i: number) => REGION_V2_TERRAIN[g.labels[i]!]?.family ?? '', rng = random(key + ':features'), rough = d.mask.map(() => .8 + rng() * .4);
	const apart = (a: number, b: number) => Math.hypot((d.mesh.sites[a]![0] - d.mesh.sites[b]![0]) * aspect, d.mesh.sites[a]![1] - d.mesh.sites[b]![1]);
	const held = new Set((areasLayer(out)?.areas.semantic ?? []).flatMap(area => area.cells)), given = givenAreaCells(out, sameMesh);
	/** A compact part of a mass around `core`, of about `target` area. */
	const part = (member: readonly boolean[], core: number, target: number): number[] => {
		const cost = new Array<number>(n).fill(Infinity), done = new Array<boolean>(n).fill(false), heap: number[] = [core], cells: number[] = []; cost[core] = 0; let area = 0;
		const less = (a: number, b: number) => cost[a]! < cost[b]! || cost[a] === cost[b] && a < b;
		const push = (v: number) => { let i = heap.length; heap.push(v); while (i > 0) { const p = (i - 1) >> 1; if (!less(v, heap[p]!)) break; heap[i] = heap[p]!; i = p; } heap[i] = v; };
		const pop = () => { const first = heap[0]!, last = heap.pop()!; if (heap.length) { let i = 0; while (i * 2 + 1 < heap.length) { let j = i * 2 + 1; if (j + 1 < heap.length && less(heap[j + 1]!, heap[j]!)) j++; if (!less(heap[j]!, last)) break; heap[i] = heap[j]!; i = j; } heap[i] = last; } return first; };
		while (heap.length && area < target) {
			const i = pop(); if (done[i]) continue; done[i] = true; cells.push(i); area += size[i]!;
			// Ground of another cover costs more than three times as much, so the area keeps to its own and only laps over the edge.
			for (const j of near[i]!) { if (done[j] || !land[j] || held.has(j)) continue; const next = cost[i]! + apart(i, j) * rough[j]! * (member[j] ? 1 : 3.4); if (next < cost[j]!) { cost[j] = next; push(j); } }
		}
		return cells.sort((a, b) => a - b);
	};
	const candidates = (feature: string, member: (i: number) => boolean): { feature: string; cells: number[]; area: number }[][] => components(near, land.map((v, i) => v && !given.has(i) && member(i) ? feature : ''))
		.map(cells => ({ cells, area: cells.reduce((sum, i) => sum + size[i]!, 0) })).filter(mass => mass.area >= total * .012).sort((a, b) => b.area - a.area || a.cells[0]! - b.cells[0]!).map(mass => {
			const inside = d.mask.map(() => false); for (const i of mass.cells) inside[i] = true;
			const target = country * (.25 + rng() * .3); if (mass.area <= target * 1.3) return [{ feature, cells: [...mass.cells].sort((a, b) => a - b), area: mass.area }];
			// The heart of the mass: the cell farthest from its edge. A second feature starts as far from the first as the mass allows.
			const depth = hops(near, inside.map(v => !v)), core = mass.cells.reduce((best, i) => depth[i]! > depth[best]! || depth[i] === depth[best] && i < best ? i : best, mass.cells[0]!), first = part(inside, core, target), list = [first];
			if (mass.area > target * 3) { const from = hops(near, d.mask.map((_, i) => first.includes(i))), other = mass.cells.reduce((best, i) => from[i]! * Math.min(4, depth[i]!) > from[best]! * Math.min(4, depth[best]!) ? i : best, mass.cells[0]!);
				if (from[other]! > 4) { const second = part(inside, other, country * (.25 + rng() * .3)).filter(i => !first.includes(i)); if (second.length >= 3) list.push(second); } }
			return list.map(cells => ({ feature, cells, area: cells.reduce((sum, i) => sum + size[i]!, 0) }));
		});
	const islands = components(near, land.map(v => v ? 'land' : '')).map(cells => ({ feature: 'island', cells: cells.sort((a, b) => a - b), area: cells.reduce((sum, i) => sum + size[i]!, 0) })).sort((a, b) => b.area - a.area).slice(1).filter(mass => mass.area >= total * .006 && mass.area <= country * .8);
	const groups = [candidates('range', i => g.heights[i]! >= .46).flat(), candidates('forest', i => family(i) === 'forest').flat(), candidates('desert', i => ['desert', 'salt-flat', 'badlands'].includes(g.labels[i]!)).flat(), candidates('wetland', i => family(i) === 'wetland').flat(), islands];
	const stamp = hash(key).toString(16); let made = 0;
	for (let round = 0; made < limit && groups.some(list => round < list.length); round++) for (const list of groups) {
		const mass = list[round]; if (!mass || made >= limit || mass.cells.filter(i => held.has(i)).length * 4 > mass.cells.length) continue;
		let id = `generated-feature-${stamp}-${made}`; for (let suffix = 1; out.objects.some(o => o.id === id); suffix++) id = `generated-feature-${stamp}-${made}-${suffix}`;
		// An outline that would touch itself at a corner is left out rather than forced.
		try { setAreaCells(out, { objectId: id, cells: mass.cells, create: { role: 'semantic', kind: 'natural-feature' } }); } catch { continue; }
		for (const i of mass.cells) held.add(i);
		const share = mass.area / total; Object.assign(out.objects.find(o => o.id === id)!, { origin: 'generated', placementState: 'generated', importance: share >= .06 ? 1 : share >= .03 ? 2 : 3, feature: mass.feature }); made++;
	}
	return made;
}
/** The locations stage: the Continent's named terrain masses first, then the few points that matter across a continent.
 * About a third of its cities are its great cities (importance 1); the others, and the natural features and sites, rank
 * below them as on a Country. Kept objects are kept exactly. No population is read, invented or written. A World runs the
 * same stage with its own counts, which ask for no cities. */
export function continentLocations(out: MapDocument, key: string, reset: boolean, locationInputs?: ReadonlySet<string>, sameMesh = false): MapObject[] {
	key = v2LocationPlacementKey(key);
	const wanted = out.generator.v2!.recipe.locations, ground = reset || !receivesAreas(out) ? null : locationGround(out), given = ground ? placeHandedAreas(out, ground) + continueChildAreas(out, ground) : 0, most = Math.ceil(wanted.naturalFeatures / 2), made = reset ? 0 : Math.min(given, most) + continentFeatures(out, key, Math.max(0, most - given), sameMesh);
	out.objects = generatedLocations(out, key, reset, { ...wanted, naturalFeatures: wanted.naturalFeatures - made }, locationInputs);
	if (reset) return out.objects;
	const fresh = out.objects.filter(o => o.kind === 'city' && o.geometry?.type === 'point' && o.origin === 'generated' && o.placementState === 'generated' && o.importance === undefined), great = Math.max(1, Math.ceil(fresh.length / 3));
	for (const object of fresh) { const order = /^generated-[a-z-]+-[0-9a-f]+-(\d+)$/u.exec(object.id); if (order && Number(order[1]) < great) { object.importance = 1; object.feature = 'metropolis'; } }
	rankLocations(out, key, 'metropolis'); nameWaters(out, key, reset);
	return out.objects;
}

/** No Vault/UI access. Accepted upstream simulation is consumed verbatim for selective rerolls. */
export async function generateContinentV2(input: MapDocument, plan: RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	validateMap(input); if (input.generator.id !== 'continent-v2' || input.scale !== 'continent' || !plan.v2 || plan.v2.recipe.scale !== 'continent') throw new Error('Continent V2 requires the Continent scale, generator and recipe.');
	if (plan.blocked.length) throw new Error(plan.blocked.join(' '));
	// Country and Region maps that existed first are fixed ground. A place they cannot have is refused before anything is generated: nothing is moved, scaled or reshaped to fit.
	const given = plan.v2.protected ?? [], unfit = placementIssues(plan.v2.recipe, given);
	if (unfit.length) throw new Error(`${unfit.join(' ')} No output was committed.`);
	const { cancel, checkpoint } = cooperative(options); cancel(); let lastIssues: string[] = [], waived: MapDocument | undefined;
	// Generated terrain masses belong to the locations stage and to one mesh: they go when either is replaced.
	const replace = plan.regenerated.includes('boundary') || plan.regenerated.includes('settlements'), source = replace ? structuredClone(input) : input; if (replace) dropGeneratedFeatures(source, false, !plan.regenerated.includes('boundary'));
	candidates: for (let attempt = 0; attempt < 4; attempt++) {
		let out = structuredClone(source); out.generator.seed = plan.seed; out.generator.v2 = structuredClone(plan.v2);
		// The recipe of the output: the boundary stage writes the frame's extent into it, and every later stage reads it there.
		const recipe = out.generator.v2.recipe, reset = plan.placements === 'reset'; let kept: Kept | undefined, enclosed = false, missed: string[] = [];
		// A Continent that is a linked child of a World area is generated inside that area: the footprint is the mask, the extent is
		// fixed, and coast, relief, ranges, rivers and lakes are the World's, as for any linked child. Its latitude is its area's place
		// on the globe. It still divides its land completely into Countries and direct Regions and places what matters across a continent.
		const held = plan.v2.inherited, drawing = influenceGuide(plan.v2.influence, aspectOf(recipe), !!plan.v2.authoredBoundary);
		/** The kept children on the mesh this Continent has; a mesh made before they were placed does not hold their cells. */
		const keptOn = (d: Domain): Kept | undefined => {
			if (!given.length) return undefined; kept ??= heldGround(recipe, given, d);
			if (!meshHolds(d.mesh, aspectOf(recipe), kept.fixed)) throw new Error('This Continent’s mesh was made before its existing child maps were placed. Regenerate the Continent as a whole. No output was committed.');
			return kept;
		};
		const givenAreas = (d: Domain): GivenArea[] => { const around = keptOn(d); return around ? keptAreas(out, d, around, source) : []; };
		for (const kind of CONTINENT_V2_LAYERS) {
			if (!plan.regenerated.includes(kind)) continue;
			// Paint can take all of a candidate's land; the next candidate's coast may lie elsewhere.
			if (kind === 'elevation' && drawing && !simulation(out, 'boundary', 'domain').mask.some(v => v > 0)) { lastIssues = ['the drawing leaves no land']; continue candidates; }
			options.progress?.(`${kind}${attempt ? ` (candidate ${attempt + 1}/4)` : ''}`); await checkpoint();
			// A drawing is identified in `key` but never seeds a stream: an edit keeps this seed's mesh, coast and noise.
			const config = kind === 'settlements' || kind === 'subdivisions' || kind === 'elevation' || kind === 'terrain' || kind === 'climate' ? out.generator.v2 : plan.v2, key = v2LayerKey(plan.seed, config, kind), rngKey = `${v2SeedKey(plan.seed, config, kind)}:attempt:${attempt}`; let data: V2Simulation | undefined, features: MapFeature[] = [], topology: MapAreas | undefined;
			if (kind === 'boundary') {
				// `size` is the Continent the author asked for, coast to coast. The frame of ocean around it follows from how much of the
				// frame the land spans. Around kept children the frame stays at its first size: their place in it is fixed in kilometres.
				const size = recipe.scale === 'continent' && !held && !plan.v2.authoredBoundary ? recipe.size : undefined; if (size) recipe.extent = frameExtent(size, PROTECTED_SHARE);
				if (given.length) kept = keptGround(recipe, given, steadyAreas(input));
				const { domain: closed, share, enclosed: shut } = plan.v2.authoredBoundary ? { domain: await polygonDomain(recipe, plan.v2.authoredBoundary.polygons, rngKey, checkpoint, drawing ? { bias: p => drawing.land(p) * INFLUENCE_COAST } : undefined), share: [0, 0] as [number, number], enclosed: false } : held ? { domain: await linkedDomain(recipe, held, rngKey, checkpoint, kept), share: [0, 0] as [number, number], enclosed: false } : await continentDomain(recipe, rngKey, checkpoint, kept, drawing ?? undefined), laid = lakesFromSeas(closed, kept); if (!shut && lakeLost(laid, kept)) { lastIssues = [LAKE_LOST]; continue candidates; }
				const d = withInlandWater(withHandedShore(laid, held), plan.v2, aspectOf(recipe), rngKey, drawing, kept ? new Set([...kept.shown, ...kept.other, ...kept.inland]) : undefined); data = d; enclosed = !!shut; features = await areas(d, d.mask.map(v => v > 0 ? 'land' : ''), kind, checkpoint);
				if (size && share[0] > 0 && !given.length) recipe.extent = frameExtent(size, Math.max(share[0], share[1]));
			} else {
				const d = simulation(out, 'boundary', 'domain'), around = keptOn(d), aspect = aspectOf(recipe);
				// A lake that is the sea of a child map makes its shore as a sea does, and is held at its level afterwards.
				const shore = shoreLakes(d, around, held), shown = asSea(d, shore);
				if (kind === 'elevation') {
					// The ranges are tectonic belts read from the land, given to the shared relief stage as its crests: it makes no range of its own.
					// Inside a World the ranges are the World's: its crests are the spines, its heights the ground, and no belt is read or raised here.
					const spines = around ? keptRelief(around, shown, aspect, false, rngKey) : undefined, range = recipe.constraints.mountainRanges, draw = random(rngKey + ':ranges'), asked = range.min + Math.floor(draw() * (range.max - range.min + 1));
					// Painted ranges stand for the recipe's belts, Strong ones for all above its minimum, and the belts keep off them. Water waits for the finished relief, because `orogeny` still moves ground.
					const painted: FixedRelief | undefined = drawing ? { ...drawnRelief(drawing, shown, recipe, rngKey, plan.seed), water: undefined } : undefined, drawnSpines = painted?.spines ?? [];
					// A Continent that existed before its World makes its own ranges again, on its own ground.
					const from = held?.first ? undefined : held, lakeside = besideLake(shown, aspect), clear = drawing ? (p: MapPoint) => drawing.massif([p[0] / aspect, p[1]]) > .1 : spines?.relief.avoid, belts = from ? [] : await tectonicBelts(shown, recipe, rngKey, painted ? Math.max(asked - (painted.claims ?? 0), range.min - drawnSpines.length) : asked, lakeside ? p => lakeside(p) || !!clear?.(p) : clear, undefined, checkpoint);
					const relief: FixedRelief = { ...painted, spines: [...(spines?.relief.spines ?? []), ...drawnSpines, ...belts.map(points => ({ points, extend: [false, false] as [boolean, boolean] }))], avoid: spines?.relief.avoid ?? (() => false) };
					const e = await elevation(shown, { ...recipe, constraints: { ...recipe.constraints, mountainRanges: { min: 0, max: 0 } } }, rngKey, checkpoint, from, relief); data = e;
					if (!from) await orogeny(shown, e, recipe, rngKey, [...drawnSpines.map(spine => spine.points), ...belts], continentLatitude(recipe), undefined, checkpoint);
						const given = withLake(drawing ? drawnWater(drawing, shown, recipe, plan.seed) : undefined, shown); if (given) await applyDrawnWater(shown, e.heights, shown.mask.map(v => v > 0), given, checkpoint);
					if (held?.first) await meetParent(shown, e, recipe, held, checkpoint);
					// Inherited crests come first, then the spines of child maps that existed first.
					if (around && spines) { const inherited = e.lineage ?? []; await keepRelief(shown, e, around, aspect, false, rngKey, checkpoint); e.lineage = e.ridges.map((_, k) => inherited[k] ?? spines.ids[k - inherited.length] ?? ''); }
					if (!holdLakes(d, shown, shore, e.heights, around, held, aspect, rngKey)) { lastIssues = [NO_OUTLET]; continue candidates; }
					features = await areas(d, bands(d, e.heights.map((h, i) => d.mask[i]! > 0 ? elevationBand(h) : '')), kind, checkpoint);
					features.push(...e.ridges.map((points, i): MapFeature => ({ id: `v2-ridge-${i}`, kind: 'ridge', geometry: { type: 'polyline', points } })));
				} else if (kind === 'water') { const heights = simulation(out, 'elevation', 'elevation').heights, w = await drainage(d.mesh, d.mask, heights, recipe, rngKey, checkpoint, held, held ? d.outside : undefined, around ? keptWater(shown, around, heights, aspect) : undefined, undefined, withLake(drawing ? drawnWater(drawing, d, recipe, plan.seed) : undefined, d)); data = w;
					features = await areas(d, waterLabels(d, w, aspect, held), kind, checkpoint);
				} else if (kind === 'rivers') { const water = simulation(out, 'water', 'drainage'), courses = around ? keptWater(shown, around, simulation(out, 'elevation', 'elevation').heights, aspect) : undefined, rivers = await riverNetwork(d, water, recipe, rngKey, checkpoint, held, courses, drawing ? drawnWater(drawing, d, recipe, plan.seed) : undefined); data = rivers;
					// A course is given to the drainage, so this holds by construction; it is checked where that drainage was made now.
					if (courses && plan.regenerated.includes('water')) missed = missedExits(courses, rivers);
					const total = runoff(d.mask, water) || 1;
					// A river a child map projected is one the Continent shows: it is never classed below a river here.
					// An inherited river keeps the class its World gives it, as on any linked child.
					const handed = (i: number) => { const id = rivers.lineage?.[i], value = id ? held?.anchors.find(anchor => anchor.ref.id === id)?.attributes?.class : undefined; return typeof value === 'string' ? value : undefined; };
					const classed = (i: number) => { const own = riverClass(rivers.flow[i]! / total, rivers.order![i]!); return handed(i) ?? (rivers.lineage?.[i] && own === 'stream' ? 'river' : own); };
					const kinds = takesWaters(held) ? riverKinds(d, rivers, total, held) : classed, lines = riverLines(d, rivers, aspect, held); features = rivers.paths.map((_, i) => ({ id: `v2-river-${i}`, kind: kinds(i), geometry: { type: 'polyline', points: lines[i]! }, flow: rivers.flow[i]! }));
				} else if (kind === 'climate') { const raw = await continentClimate(d, simulation(out, 'elevation', 'elevation'), simulation(out, 'water', 'drainage'), simulation(out, 'rivers', 'rivers'), recipe, rngKey, checkpoint, continentLatitude(recipe, held, around)); await refineClimate(d, simulation(out, 'elevation', 'elevation'), raw, recipe, checkpoint, held, around, simulation(out, 'water', 'drainage'), simulation(out, 'rivers', 'rivers')); const c = drawing ? { ...raw, ...influenceCover(drawing, d.mesh.sites, d.mask, raw, undefined, INFLUENCE_WIDE_DESERT_CURVE) } : raw; data = c;
					features = await areas(d, bands(d, c.temperature.map((t, i) => d.mask[i]! > 0 ? climateBand(t) : '')), kind, checkpoint);
				} else if (kind === 'terrain') features = await areas(d, terrainFields(d, simulation(out, 'elevation', 'elevation'), simulation(out, 'water', 'drainage'), simulation(out, 'climate', 'climate'), recipe, key).labels, kind, checkpoint);
				else if (kind === 'subdivisions') {
					// Countries and direct Regions: kept areas exactly, generated ones regrown over all the land they leave. The key carries no candidate number.
					const result = regenerateAreas(source, out, key, reset, plan.regenerated.includes('boundary'), givenAreas(d));
					out.childMaps = out.childMaps.filter(binding => out.objects.some(object => object.id === binding.objectId));
					if (result === 'skip' || result === 'retain') continue;
					topology = result;
				} else { continentLocations(out, key, reset, options.locationInputs, !plan.regenerated.includes('boundary')); out.childMaps = out.childMaps.filter(binding => out.objects.some(object => object.id === binding.objectId)); }
			}
			const previous = source.layers.find(l => l.kind === kind), layer: MapLayer = { id: previous?.id ?? `layer-${kind}`, kind, revision: (previous?.revision ?? 0) + 1, features,
				generatedWith: { seed: plan.seed, settings: { ...input.generator.settings }, key }, dependsOn: CONTINENT_V2_DEPENDENCIES[kind].map(upstream => { const l = out.layers.find(l => l.kind === upstream)!; return { layerId: l.id, revision: l.revision }; }), ...(data ? { simulation: data } : {}), ...(topology ? { areas: topology } : {}) };
			const index = out.layers.findIndex(l => l.kind === kind); if (index < 0) out.layers.push(layer); else out.layers[index] = layer;
			if (index < 0 && input.layers.length) for (const view of out.views) if (!view.visibleLayers.includes(layer.id)) view.visibleLayers.push(layer.id);
		}
		lastIssues = continentConstraintIssues(out, reset ? plan.regenerated.filter(kind => kind !== 'settlements') : plan.regenerated);
		if (enclosed) lastIssues.push('the sea of an existing child map is shut in by the land of another existing child map and cannot reach this Continent’s ocean; move one of them in the placement step of Regenerate continent');
		if (missed.length) lastIssues.push('a river of an existing child map does not leave that map’s ground where its own map has it leave');
		// Paint outweighs a recipe minimum it leaves no room for, but only once no candidate meets the whole recipe.
		if (lastIssues.length) { if (drawing && lastIssues.every(paintOutweighs)) waived ??= out; if (attempt < 3 || !waived) continue; out = waived; }
		if (reset) resetPlacements(out, new Set([...given.map(patch => patch.objectId), ...options.locationInputs ?? []])); else reviewWater(out);
		// One geography, two readings: the physical view shows the ground, the political view the Countries, direct Regions and places on plain land.
		if (!input.layers.length) out.views.forEach((view, k) => { view.visibleLayers = out.layers.filter(l => l.kind !== 'climate' && (k !== 1 || l.kind !== 'elevation' && l.kind !== 'terrain')).map(l => l.id); });
		cancel(); validateMap(out); return out;
	}
	throw new Error(`Continent V2 constraints could not be satisfied after 4 deterministic candidates: ${lastIssues.join('; ')}. Reduce the constraints or change the seed/detail. No output was committed.`);
}
