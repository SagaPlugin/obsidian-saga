import type { MapPoint } from '../maps-model';
import { random } from '../maps-primitives';
import { clamp, hops, smoothstep } from './maps-v2-fields';
import type { SimulationMesh } from './maps-v2-mesh';
import { REGION_V2_TERRAIN } from './maps-v2-taxonomy';
import { meshCorners, signedArea } from './maps-v2-mesh';
import { MAX_LOCATIONS, type LocationCounts, type V2Recipe } from './maps-v2-recipe';

/** Generated child Locations of a Region V2 map. Everything here is a pure reading of the accepted
 * simulation: where people would settle, which physical features stand out, and where a remote
 * place of interest could lie. Nothing is decorative and nothing is stored but the chosen points. */
export const LOCATION_KINDS = ['city', 'village', 'natural-feature', 'site'] as const;
export type LocationKind = typeof LOCATION_KINDS[number];
export interface LocationGround {
	/** Region territorial generation keeps every new Location inside owned land, including sites. Larger scales retain offshore wreck sites. */ offshoreSites?: boolean;
	mesh: SimulationMesh; mask: readonly number[]; /** Cells beyond a linked child's footprint: neither buildable ground nor sea. */ outside?: ReadonlySet<number>; /** Land that a child map from before this one shows: what stands there is that map's to say, and only a city is placed on it. */ reserved?: ReadonlySet<number>; heights: readonly number[]; slope: readonly number[]; /** Cleaned terrain kind per cell, '' for water. */ labels: readonly string[];
	lakes: readonly (readonly number[])[]; /** Cells of large lakes, whose shore carries harbours as a coast does. */ large?: ReadonlySet<number>; accumulation: readonly number[]; /** Total runoff leaving the land. */ runoff: number;
	rivers: readonly (readonly number[])[]; mouths: readonly string[]; aspect: number;
	/** Accepted climate/terrain fields, including local water below mapped river significance. */ moisture: readonly number[]; wetness: readonly number[];
	scale: V2Recipe['scale'];
}
/** How well each kind of ground carries a city and a village; mountains and ice carry neither. */
const GROUND: Readonly<Record<string, readonly [number, number]>> = {
	'grassland': [1, 1], 'savanna': [.8, .9], 'tundra': [.2, .35], 'woodland': [.8, .9], 'broadleaf-forest': [.6, .75], 'conifer-forest': [.5, .7], 'taiga': [.3, .5], 'tropical-forest': [.45, .6], 'tropical-seasonal-forest': [.45, .6], 'temperate-rainforest': [.45, .6], 'tropical-rainforest': [.3, .45],
	'steppe': [.7, .8], 'scrubland': [.5, .65], 'desert': [.12, .2], 'salt-flat': [0, 0], 'hills': [.55, .8], 'highland': [.4, .6], 'alpine-meadow': [.2, .4], 'badlands': [.1, .2],
	'beach': [.5, .6], 'sea-cliff': [.15, .25], 'delta': [.45, .5], 'salt-marsh': [.05, .15], 'marsh': [.05, .15], 'swamp': [.05, .12], 'bog': [.05, .12],
};
/** Per-cell access to water a settlement can use: a river (more for a larger one), the sea or a lake shore. */
function waterAccess(g: LocationGround): { river: number[]; coast: number[]; access: number[] } {
	const n = g.mask.length, near = g.mesh.neighbours, lake = new Set(g.lakes.flat()), flow = new Array<number>(n).fill(0);
	for (const path of g.rivers) for (const i of path) if (g.mask[i]! > 0) flow[i] = Math.max(flow[i]!, .35 + .65 * smoothstep(0, .3, Math.sqrt(g.accumulation[i]! / (g.runoff || 1))));
	const river = flow.map((v, i) => Math.max(v, ...near[i]!.map(j => flow[j]! * .85)));
	const offshore = hops(near, g.mask.map((v, i) => v <= 0 && !g.outside?.has(i) || !!g.large?.has(i))), coast = offshore.map(v => v === 1 ? 1 : v === 2 ? .55 : 0);
	return { river, coast, access: river.map((r, i) => Math.max(r, coast[i]! * .8, near[i]!.some(j => lake.has(j)) ? .6 : 0)) };
}
export interface SettlementSuitability {
	/** All viable ground, with mapped water an advantage. */ city: number[]; village: number[];
	/** The same scores restricted to sites away from mapped water, for diagnostics. */ inlandCity: number[]; inlandVillage: number[];
	/** 0 away from mapped water, up to 1 on a large river; local water is scored separately. */ access: number[];
}
/** Settlement suitability: habitable accessible ground and plausible local water, with a strong
 * mapped-water advantage. Neither a map-frame exit nor low altitude alone makes a good site. */
export function settlementSuitability(g: LocationGround): SettlementSuitability {
	const lake = new Set(g.lakes.flat()), water = waterAccess(g), city: number[] = [], village: number[] = [], inlandCity: number[] = [], inlandVillage: number[] = [];
	const localCities = g.scale === 'region' || g.scale === 'country';
	for (let i = 0; i < g.mask.length; i++) {
		const ground = g.mask[i]! > 0 && !g.outside?.has(i) && !lake.has(i) ? GROUND[g.labels[i]!] : undefined;
		if (!ground) { city.push(0); village.push(0); inlandCity.push(0); inlandVillage.push(0); continue; }
		const h = g.heights[i]!, slope = g.slope[i]!, access = water.access[i]!, near = g.mesh.neighbours[i]!;
		const gentle = 1 - smoothstep(.45, 1.8, slope), walkable = 1 - smoothstep(.7, 2.6, slope);
		// Recharge, small drainage and valley floors allow streams/wells even when no major river is drawn.
		const drainage = smoothstep(.0001, .018, g.accumulation[i]! / (g.runoff || 1));
		const valley = near.length ? smoothstep(0, .025, near.reduce((sum, j) => sum + g.heights[j]!, 0) / near.length - h) : 0;
		const local = clamp(.65 * smoothstep(.08, .6, g.moisture[i]!) + .2 * smoothstep(.04, .5, g.wetness[i]!) + .15 * Math.max(drainage, valley));
		const saturation = 1 - .65 * smoothstep(.65, .95, g.wetness[i]!);
		const accessible = near.length ? near.reduce((sum, j) => sum + (g.mask[j]! > 0 && !g.outside?.has(j) && !lake.has(j) ? 1 - smoothstep(.8, 2.6, g.slope[j]!) : 0), 0) / near.length : 0;
		const [x, y] = g.mesh.sites[i]!, edge = Math.min(x * g.aspect, (1 - x) * g.aspect, y, 1 - y);
		// Discourage the rectangular frame, never a genuine coastal site just because it reaches that frame.
		const frame = water.coast[i]! > 0 ? 1 : .35 + .65 * smoothstep(0, .075, edge);
		const oasis = g.labels[i] === 'desert' || g.labels[i] === 'badlands' ? water.river[i]! * .6 : 0;
		const waterBenefit = .6 + .4 * local + .22 * access;
		const mouth = water.coast[i]! >= 1 && water.river[i]! > .35 ? 1.12 : 1;
		const c = Math.max(ground[0], oasis) * gentle * (.75 + .25 * (1 - smoothstep(.3, .85, h))) * waterBenefit * saturation * (.8 + .2 * accessible) * mouth * frame;
		const v = Math.max(ground[1], oasis) * walkable * (.85 + .15 * (1 - smoothstep(.4, .9, h))) * waterBenefit * saturation * (.85 + .15 * accessible) * frame;
		// A wider city margin discourages rectangular-frame sites even when a river reaches it.
		// This changes preference, not habitable area/counts or the existing terrain validity gate.
		const cityFloor = g.scale === 'region' ? .035 : .05;
		const cityFrame = localCities && water.coast[i]! === 0 ? (cityFloor + (1 - cityFloor) * smoothstep(0, g.scale === 'region' ? .18 : .16, edge)) / frame : 1;
		const cityScore = c < .055 ? 0 : c * cityFrame;
		city.push(cityScore); village.push(v < .065 ? 0 : v); inlandCity.push(access > 0 ? 0 : cityScore); inlandVillage.push(access > 0 || v < .065 ? 0 : v);
	}
	return { city, village, inlandCity, inlandVillage, access: water.access };
}
/** Physical size and habitable share of owned ground; detail/site count never substitutes for area. */
function settlementLand(g: LocationGround, recipe: V2Recipe, scores: SettlementSuitability, cells?: readonly number[]): { area: number; usable: number; city: boolean } {
	const km2 = recipe.extent.widthKm * recipe.extent.heightKm, lake = new Set(g.lakes.flat()); let area = 0, usable = 0, city = false;
	for (const i of cells ?? g.mask.keys()) if (g.mask[i]! > 0 && !g.outside?.has(i) && !lake.has(i)) {
		const size = Math.abs(signedArea(g.mesh.cells[i]!)) * km2; area += size; usable += size * clamp(scores.village[i]! / .65); city ||= scores.city[i]! > 0;
	}
	return { area, usable, city };
}
/** Local Region potential: small rural territories can have zero cities, ordinary Regions a few,
 * and very large Regions about ten. Poor habitation reduces, never raises, that potential. */
export function regionCityTarget(land: { area: number; usable: number; city: boolean }): number {
	return !land.city || !land.area ? 0 : Math.min(10, Math.round(2 * Math.pow(land.area / 15000, .6) * Math.min(.9, land.usable / land.area / .4)));
}
/** Country representation uses 5/8 of each Region's local target. Largest remainders spread the
 * rounding: a one-city Region contributes zero or one, a three-city Region one or two. */
export function regionalCityTargets(g: LocationGround, recipe: V2Recipe, territories: readonly (readonly number[])[], suitable: SettlementSuitability): number[] {
	const weights = territories.map(cells => regionCityTarget(settlementLand(g, recipe, suitable, cells)) * .625), total = Math.min(MAX_LOCATIONS * 4, Math.round(weights.reduce((sum, value) => sum + value, 0)));
	const sum = weights.reduce((a, b) => a + b, 0), scaled = weights.map(value => sum > total && sum > MAX_LOCATIONS * 4 ? value * total / sum : value), targets = scaled.map(Math.floor);
	const order = scaled.map((value, k) => ({ k, fraction: value - targets[k]! })).sort((a, b) => b.fraction - a.fraction || a.k - b.k);
	for (let left = total - targets.reduce((a, b) => a + b, 0), k = 0; left > 0 && k < order.length; k++, left--) targets[order[k]!.k]!++;
	return targets;
}
/** Automatic counts follow owned physical size and city potential; Fixed recipes keep literal requests. */
export function settlementTargets(g: LocationGround, recipe: V2Recipe, suitable?: SettlementSuitability, territories: readonly (readonly number[])[] = [], roundingKey = ''): LocationCounts {
	const wanted = { ...recipe.locations };
	if (recipe.settlementCounts && (recipe.scale === 'region' || recipe.scale === 'country')) {
		const scores = suitable ?? settlementSuitability(g), land = settlementLand(g, recipe, scores);
		wanted.cities = recipe.scale === 'region' ? regionCityTarget(land) : Math.max(1, territories.length ? regionalCityTargets(g, recipe, territories, scores).reduce((a, b) => a + b, 0) : Math.round(regionCityTarget(land) * .625));
		wanted.villages = recipe.scale === 'region' ? Math.min(MAX_LOCATIONS, Math.round(wanted.cities ? 15 * Math.pow(wanted.cities, .425) : 5 * Math.min(1, land.usable / 1000)))
			: Math.min(6, Math.round(Math.sqrt(wanted.cities) * Math.min(1, land.usable / 10000)));
		wanted.naturalFeatures = wanted.cities * (recipe.scale === 'region' ? 4 : 3);
		wanted.sites = recipe.scale === 'region' ? wanted.naturalFeatures : Math.floor(wanted.cities * 1.5 + random(roundingKey + ':country-sites')());
	}
	if (recipe.scale === 'country') wanted.cities = Math.max(1, wanted.cities);
	return wanted;
}
/** Country coverage uses the accepted administrative cells and their physical habitable area.
 * The requested continent-wide count is a floor; each Country needs one, and larger Countries can support more. */
export function countryCityTargets(g: LocationGround, recipe: V2Recipe, territories: readonly (readonly number[])[], suitable: SettlementSuitability): number[] {
	const km2 = recipe.extent.widthKm * recipe.extent.heightKm;
	const weights = territories.map(cells => cells.reduce((sum, i) => sum + Math.abs(signedArea(g.mesh.cells[i]!)) * clamp(suitable.city[i]! / .65), 0) * km2);
	const sizeTarget = weights.reduce((sum, area) => sum + Math.max(1, Math.round(Math.pow(area / (900 * 700 * .55), .35))), 0);
	const total = Math.max(territories.length, Math.min(MAX_LOCATIONS, Math.max(recipe.locations.cities, sizeTarget))), targets = territories.map(() => 1);
	for (let count = targets.length; count < total; count++) {
		let best = -1, value = -1;
		for (let k = 0; k < weights.length; k++) { const score = weights[k]! / (targets[k]! + 1); if (score > value && weights[k]! > 0) { value = score; best = k; } }
		if (best < 0) break; targets[best]!++;
	}
	return targets;
}
/** Proposal-only constraints over the same owned simulation cells, never stored as another placement/continuity system. */
export interface CityPlacementArea { cells: ReadonlySet<number>; count: number; /** National representation at continental resolution, even when no ordinary city site is resolved. */ minimum?: number; }
/** Soft interior preference over the actual owned footprint and each allocated city territory.
 * Multi-source mesh distance is computed once for the whole placement, with margins relative to
 * each territory's physical area. Coast and river sites stay viable; this never sets count signals. */
export function cityInteriorWeights(g: LocationGround, areas: readonly CityPlacementArea[]): number[] {
	const owned = g.mask.map((v, i) => v > 0 && !g.outside?.has(i)), owner = g.mask.map(() => -1), size = new Map<number, number>();
	areas.forEach((area, k) => { for (const i of area.cells) owner[i] = k; });
	for (let i = 0; i < owned.length; i++) if (owned[i]) size.set(owner[i]!, (size.get(owner[i]!) ?? 0) + Math.abs(signedArea(g.mesh.cells[i]!)) * g.aspect);
	// Measure border-cell sites against their actual exposed Voronoi edges. At coarse continental
	// detail an entire Country may consist of border cells: a constant hop-zero score would miss
	// the better inset sites. Deep interiors extend this distance with the existing mesh-hop field.
	const border = g.mask.map(() => Infinity), corners = meshCorners(g.mesh), edges = new Map<number, number>(), n = corners.points.length;
	const edgeDistance = (cell: number, a: number, b: number) => {
		if (!owned[cell]) return;
		const p = g.mesh.sites[cell]!, from = corners.points[a]!, to = corners.points[b]!, dx = (to[0] - from[0]) * g.aspect, dy = to[1] - from[1];
		const x = (p[0] - from[0]) * g.aspect, y = p[1] - from[1], t = clamp((x * dx + y * dy) / (dx * dx + dy * dy || 1));
		border[cell] = Math.min(border[cell]!, Math.hypot(x - t * dx, y - t * dy));
	};
	corners.rings.forEach((ring, i) => { for (let k = 0; k < ring.length; k++) {
		const a = ring[k]!, b = ring[(k + 1) % ring.length]!, key = Math.min(a, b) * n + Math.max(a, b), other = edges.get(key);
		if (other === undefined) edges.set(key, i);
		else { edges.delete(key); if (owned[i] !== owned[other] || owner[i] !== owner[other]) { edgeDistance(i, a, b); edgeDistance(other, a, b); } }
	} });
	for (const [key, i] of edges) edgeDistance(i, Math.floor(key / n), key % n);
	const depth = hops(g.mesh.neighbours, owned.map((v, i) => !v || Number.isFinite(border[i])));
	const spacing = Math.sqrt(g.aspect / owned.length);
	return depth.map((d, i) => owned[i] ? .02 + .98 * smoothstep(0, .4 * Math.sqrt(size.get(owner[i]!)!), Number.isFinite(border[i]) ? border[i]! : (d + .35) * spacing) ** 2 : 0);
}
/** Points for the requested number of each kind, using suitability, seeded choices and spacing. `occupied` are placements that stay
 * (pinned and authored points), which new ones keep clear of. Fewer points come back when the land
 * cannot take more. Continental Country minima may use the coarse dry-land fallback below. */
export function placeLocations(g: LocationGround, counts: Readonly<Record<LocationKind, number>>, key: string, occupied: readonly MapPoint[] = [], suitable = settlementSuitability(g), cityAreas: readonly CityPlacementArea[] = [], interiorWeights?: number[]): Record<LocationKind, MapPoint[]> {
	const rng = random(key), near = g.mesh.neighbours, sites = g.mesh.sites, lake = new Set(g.lakes.flat());
	const land = g.mask.map((v, i) => v > 0 && !lake.has(i)), free = (i: number) => !g.reserved?.has(i), open = g.reserved ? land.map((v, i) => v && free(i)) : land, family = (i: number) => REGION_V2_TERRAIN[g.labels[i]!]?.family ?? '';
	const apart = (a: MapPoint, b: MapPoint) => Math.hypot((a[0] - b[0]) * g.aspect, a[1] - b[1]);
	const placed: { kind: LocationKind | 'kept'; point: MapPoint }[] = occupied.map(point => ({ kind: 'kept', point }));
	const out: Record<LocationKind, MapPoint[]> = { 'city': [], 'village': [], 'natural-feature': [], 'site': [] };
	const weightedCities = g.scale === 'region' || g.scale === 'country' || g.scale === 'continent';
	const interior = weightedCities && (counts.city || cityAreas.some(area => area.count || area.minimum)) ? interiorWeights ?? cityInteriorWeights(g, cityAreas) : undefined;
	let citiesByWater = 0, inlandCities = 0;
	/** Takes `cell` when it keeps `own` distance from its own kind and `other` from everything else. */
	const take = (kind: LocationKind, cell: number, own: number, other: number): boolean => {
		if (g.offshoreSites === false && g.mask[cell]! <= 0) return false;
		const point = sites[cell]!;
		if (placed.some(item => apart(item.point, point) < (item.kind === kind ? own : other))) return false;
		placed.push({ kind, point }); out[kind].push(point); return true;
	};
	/** Best-scoring cells first, with a seeded shuffle among near-equals; spacing relaxes only when the count cannot be met. */
	const ranked = (kind: LocationKind, score: readonly number[], count: number, own: number, other: number) => {
		const order = score.flatMap((v, i) => v > 0 ? [{ i, v: v * (.8 + rng() * .4) }] : []).sort((a, b) => b.v - a.v || a.i - b.i);
		for (const ease of [1, .75, .55, .4, .28]) { for (const { i } of order) { if (out[kind].length >= count) return; take(kind, i, own * ease, Math.min(other, own * ease)); } }
	};
	// Re-score candidates against the settlements already chosen. A fine river/coastal corridor can
	// still carry several places, but comparable inland corridors become attractive before it fills.
	const settlements = (kind: 'city' | 'village', scores: readonly number[], count: number, own: number, cells?: ReadonlySet<number>) => {
		if (!count) return;
		// Significance is a count/ranking decision, not an absolute second city-score gate on villages.
		const variedCities = kind === 'city' && weightedCities;
		// A seeded weighted race lets good inland land compete from the first city in each Region,
		// rather than a narrow shuffle always handing the first pick to the highest river/coast score.
		// The relative quality band must read the weighted preference too. Comparing raw water/terrain
		// scores first would discard viable interior candidates before the border weights could act.
		const order = scores.flatMap((v, i) => v > 0 && (!cells || cells.has(i)) ? [{ i, terrain: v, v: variedCities ? v * interior![i]! * (suitable.access[i] === 0 ? 3 : 1) : v * (.8 + rng() * .4), race: variedCities ? -Math.log(Math.max(1e-12, rng())) : 1 }] : []);
		const quality = order.reduce((best, candidate) => Math.max(best, candidate.v), 0), terrainQuality = order.reduce((best, candidate) => Math.max(best, candidate.terrain), 0);
		const nearest = order.map(({ i }) => placed.reduce((distance, item) => Math.min(distance, apart(item.point, sites[i]!)), Infinity));
		const same = order.map(({ i }) => placed.reduce((distance, item) => item.kind === kind ? Math.min(distance, apart(item.point, sites[i]!)) : distance, Infinity));
		const selected = new Set<number>();
		// Country calls this once per Region. Earlier Regions still contribute to city diversity.
		let byWater = variedCities ? citiesByWater : 0, inland = variedCities ? inlandCities : 0;
		for (const ease of cells && g.scale === 'continent' ? [1, .75, .55, .4, .28, .01, 1e-8] : [1, .75, .55, .4, .28]) while (out[kind].length < count) {
			let best = -1, score = -1;
			for (let k = 0; k < order.length; k++) {
				if (selected.has(k) || nearest[k]! < Math.min(.05, own * ease) || same[k]! < own * ease || variedCities && g.scale !== 'continent' && ease > .28 && order[k]!.terrain < terrainQuality * .25 * ease && order[k]!.v < quality * .1 * ease) continue;
				const candidate = order[k]!;
				const diversity = .3 + .7 * smoothstep(0, own * 2, nearest[k]!);
				// A repeatedly chosen mapped-water corridor competes with inland local-water sites.
				// This is a soft preference: poor hinterland never wins solely to fill an inland quota.
				const context = suitable.access[candidate.i]! > 0 ? 1 - (variedCities ? .65 : .35) * smoothstep(0, 2, byWater - inland) : 1;
				// Stronger suitability still wins more often. Relax the relative quality preference
				// with existing spacing passes when geography cannot otherwise meet the target.
				const value = candidate.v * diversity * context / candidate.race;
				if (value > score) { score = value; best = k; }
			}
			if (best < 0) break;
			selected.add(best); const point = sites[order[best]!.i]!;
			if (!take(kind, order[best]!.i, own * ease, Math.min(.05, own * ease))) continue;
			if (suitable.access[order[best]!.i]! > 0) byWater++; else inland++;
			for (let k = 0; k < order.length; k++) { const distance = apart(point, sites[order[k]!.i]!); nearest[k] = Math.min(nearest[k]!, distance); same[k] = Math.min(same[k]!, distance); }
		}
		if (variedCities) { citiesByWater = byWater; inlandCities = inland; }
	};
	let fallback: number[] | undefined;
	const citySpacing = g.scale === 'country' && cityAreas.length ? .24 * Math.sqrt(6 / Math.max(6, counts.city)) : .24;
	const localCitySpacing = (cells: ReadonlySet<number> | undefined, count: number) => {
		let area = 0;
		for (const i of cells ?? g.mask.keys()) if (land[i] && !g.outside?.has(i)) area += Math.abs(signedArea(g.mesh.cells[i]!)) * g.aspect;
		return Math.min(citySpacing, .45 * Math.sqrt(area / Math.max(1, count)));
	};
	for (const area of cityAreas) {
		const start = out.city.length, spacing = localCitySpacing(area.cells, area.count);
		settlements('city', suitable.city, start + area.count, spacing, area.cells);
		if (g.scale === 'continent' && out.city.length < start + (area.minimum ?? 0)) {
			// A Country must have a city representation. Its coarse cell may not resolve the local
			// valley/buildable pocket: prefer its least steep, dry, locally watered owned land.
			// This fallback fills only the mandatory first city, never water/lakes/foreign ground or extra city targets.
			fallback ??= g.mask.map((v, i) => v > 0 && !g.outside?.has(i) && !lake.has(i)
				? (.1 + clamp(g.moisture[i]!) * .2 + suitable.village[i]! + suitable.access[i]! * .1) / (1 + g.slope[i]! ** 2 + g.wetness[i]! * 2) : 0);
			settlements('city', fallback, start + area.minimum!, spacing, area.cells);
		}
	}
	if (g.scale !== 'country' || !cityAreas.length) settlements('city', suitable.city, counts.city, weightedCities ? localCitySpacing(undefined, counts.city) : citySpacing);
	settlements('village', g.reserved ? suitable.village.map((v, i) => free(i) ? v : 0) : suitable.village, counts.village, g.scale === 'country' ? .16 : .11);

	// Natural features are the physical things a traveller would name, taken in turn from each kind the map really has.
	const summit = open.flatMap((v, i) => v && g.heights[i]! >= .5 && near[i]!.every(j => g.heights[j]! <= g.heights[i]!) ? [i] : []).sort((a, b) => g.heights[b]! - g.heights[a]! || a - b);
	// A large lake is named apart (`maps-v2-water-names.ts`), and rivers that meet or end out on it are no place of their own.
	const lakes = g.lakes.filter(cells => !cells.some(i => g.large?.has(i))).sort((a, b) => b.length - a.length).map(cells => { const cx = cells.reduce((s, i) => s + sites[i]![0], 0) / cells.length, cy = cells.reduce((s, i) => s + sites[i]![1], 0) / cells.length;
		return cells.reduce((best, i) => apart(sites[i]!, [cx, cy]) < apart(sites[best]!, [cx, cy]) ? i : best, cells[0]!); });
	const byFlow = g.rivers.map((path, p) => ({ path, mouth: g.mouths[p], flow: g.accumulation[path[Math.max(0, path.length - 2)]!]! })).sort((a, b) => b.flow - a.flow);
	const mouths = byFlow.filter(r => r.mouth === 'sea' || r.mouth === 'basin').map(r => r.path[r.mouth === 'sea' ? Math.max(0, r.path.length - 2) : r.path.length - 1]!);
	const confluences = byFlow.filter(r => r.mouth === 'confluence').map(r => r.path[r.path.length - 1]!);
	// A fall or gorge: the steepest reach of a river well above the lowland.
	const falls = byFlow.flatMap(r => { const reach = r.path.filter(i => land[i] && g.heights[i]! > .25).sort((a, b) => g.slope[b]! - g.slope[a]! || a - b)[0]; return reach !== undefined && g.slope[reach]! > 1.5 ? [reach] : []; });
	const cliffs = open.flatMap((v, i) => v && g.labels[i] === 'sea-cliff' ? [i] : []).sort((a, b) => g.slope[b]! - g.slope[a]! || a - b);
	const wetlands = open.flatMap((v, i) => v && family(i) === 'wetland' ? [i] : []).sort((a, b) => g.accumulation[b]! - g.accumulation[a]! || a - b);
	const ice = open.flatMap((v, i) => v && family(i) === 'ice' ? [i] : []).sort((a, b) => g.heights[b]! - g.heights[a]! || a - b);
	const flats = open.flatMap((v, i) => v && g.labels[i] === 'salt-flat' ? [i] : []);
	const groups = [summit, lakes, mouths, cliffs, falls, confluences, wetlands, ice, flats].map(list => g.large ? list.filter(i => !g.large!.has(i)) : list).map(list => g.reserved ? list.filter(free) : list).filter(list => list.length), cursor = groups.map(() => 0);
	for (const spacing of [.09, .06, .04]) for (let round = 0; out['natural-feature'].length < counts['natural-feature'] && groups.some((list, k) => cursor[k]! < list.length); round++)
		for (let k = 0; k < groups.length && out['natural-feature'].length < counts['natural-feature']; k++)
			// Each kind offers its next few best candidates per round, so one crowded summit does not use up the whole list.
			for (let tries = 0; tries < 4 && cursor[k]! < groups[k]!.length; tries++) if (take('natural-feature', groups[k]![cursor[k]!++]!, spacing, .03)) break;
	for (let k = 0; k < cursor.length; k++) cursor[k] = 0;

	// Sites lie away from the settlements, on any ground a place of interest could stand on, and now and then just offshore.
	const homes = [...out.city, ...out.village], remote = (i: number) => homes.length ? clamp(Math.min(...homes.map(point => apart(point, sites[i]!))) / .25) : 1;
	const offshore = hops(near, g.mask.map(v => v > 0)), shallows = g.mask.map((v, i) => v <= 0 && !g.outside?.has(i) && offshore[i]! >= 1 && offshore[i]! <= 2 && !g.mesh.boundary[i]);
	const wet = g.offshoreSites !== false && shallows.includes(true) ? Math.round(counts.site * .15) : 0;
	const siteSpacing = .09 * Math.sqrt(MAX_LOCATIONS / Math.max(MAX_LOCATIONS, counts.site));
	ranked('site', open.map((v, i) => !v ? 0 : (.35 + .65 * remote(i)) * (family(i) === 'ice' ? .25 : family(i) === 'mountain' ? g.heights[i]! > .75 ? .15 : .45 : family(i) === 'wetland' ? .5 : 1) * (g.slope[i]! > 4 ? .3 : 1) * (g.mesh.boundary[i] ? .5 : 1)), counts.site - wet, siteSpacing, .05);
	if (g.offshoreSites !== false) ranked('site', shallows.map((v, i) => v ? .5 + remote(i) * .5 : 0), counts.site, siteSpacing, .05);
	return out;
}
