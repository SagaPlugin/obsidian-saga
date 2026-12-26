import { landformLimit, type PlacementLimits } from '../landscape/maps-v2-patches';
import { DETAIL_SITES, INLAND_WATERS, inlandWaterUsed, MAX_CONTINENTS, MAX_DIRECT_REGIONS, MAX_LOCATIONS, MAX_WORLD_RANGES, RECIPE_LIMITS, divisionCount, frameExtent, normalizeRecipe, PROTECTED_SHARE, recipeSize, routeDensity, routeDependencies, v2Dependencies, v2LayerKey,
	type CountRange, type GenerationV2, type V2Recipe } from '../landscape/maps-v2-recipe';
import type { MapDocument, MapLayerKind } from '../maps-model';
import { applyStandaloneTerrain, standaloneTerrainRows } from '../landscape/maps-settlement-terrain';

/** The shared logic of the Map configuration dialog (`maps-configuration-modal.ts`): randomization of a recipe draft, the
 * changes and layer consequences its review states, and the derived statistics of a landscape recipe. Nothing here reads or
 * writes a map: the recipe stays the one authority, and every result is a normalized recipe or plain text. */

/** The recipe's own sections in the dialog. `general` is size and character, `geography` the feature ranges (or a standalone
 * settlement's ground), `terrain` the continuous preferences and `counts` Locations, divisions and routes. */
export const RECIPE_SECTIONS = ['general', 'geography', 'terrain', 'counts'] as const;
export type RecipeSection = typeof RECIPE_SECTIONS[number];
/** What the map holds fixed, which randomization never changes: a linked or authored extent, and a linked City's ground. */
export interface RecipeProtection { linked: boolean; boundaryOnly: boolean; /** What existing child maps leave free. */ limits?: PlacementLimits | null; }

/** A small seeded generator (mulberry32). A draft is randomized from a fresh seed; once accepted the values themselves are stored,
 * so generation stays deterministic. Tests pass a fixed seed. */
export function seededRandom(seed: number): () => number {
	let state = seed >>> 0;
	return () => { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = <T>(random: () => number, values: readonly T[]): T => values[Math.min(values.length - 1, Math.floor(random() * values.length))]!;
const between = (random: () => number, min: number, max: number, step: number): number => { const steps = Math.round((max - min) / step); return Math.round((min + Math.floor(random() * (steps + 1)) * step) * 1000) / 1000; };
const range = (random: () => number, low: readonly [number, number], spread: number, cap: number): CountRange => { const min = Math.min(cap, between(random, low[0], low[1], 1)); return { min, max: Math.min(cap, min + between(random, 0, spread, 1)) }; };
/** Typical sizes per scale, well inside the recipe limits: a random draft should look like an ordinary map of its scale. */
const SIZE_BANDS = { region: [120, 420], country: [400, 1600], continent: [2500, 8000], world: [20000, 60000] } as const;

/** The recipe with the named sections drawn again inside each value's valid range. Protected inputs (a linked or authored extent,
 * a Continent's or World's island landform, a linked City's inherited ground) are kept, as are the cost and policy choices the
 * author makes deliberately: detail, route density and the Size-aware/Fixed policies. Strictly normalized; it may throw. */
export function randomizeRecipe(recipe: V2Recipe, sections: readonly RecipeSection[], protection: RecipeProtection, random: () => number): V2Recipe {
	let next = structuredClone(recipe);
	const scale = next.scale, c = next.constraints, p = next.preferences, standalone = next.scale === 'city' && !!next.local && !protection.linked;
	const fixedExtent = protection.linked || protection.boundaryOnly;
	if (sections.includes('general')) {
		if (!fixedExtent && scale !== 'city') {
			const [low, high] = SIZE_BANDS[scale], limits = RECIPE_LIMITS[scale], least = protection.limits?.minimum;
			const width = Math.max(limits.minKm, least?.widthKm ?? 0, Math.min(limits.maxKm, between(random, low, high, scale === 'world' ? 1000 : 10)));
			if (next.scale === 'world') next.extent = { widthKm: width, heightKm: width / 2 };
			else {
				const height = Math.max(limits.minKm, least?.heightKm ?? 0, Math.min(limits.maxKm, Math.round(width * between(random, .6, 1.4, .05) / 10) * 10));
				next.size = { widthKm: width, heightKm: height };
			}
		}
		if (scale === 'region' || scale === 'country') {
			// The two special landforms come up half as often, and never within a drawn outline, which is the territory already.
			const special = protection.boundaryOnly ? [] : ['peninsula', 'archipelago'] as const;
			c.landform = pick(random, [...(['landlocked', 'coastal', 'island'] as const).flatMap(form => [form, form]), ...special].filter(form => !landformLimit(protection.limits, form, next)));
		}
		if (!standalone && !(scale === 'city' && protection.linked)) p.biome = pick(random, ['balanced', 'grassland', 'forest', 'desert', 'tundra'] as const);
		if (next.scale === 'world') next.land = between(random, .2, .45, .01);
	}
	if (sections.includes('geography')) {
		if (standalone && next.scale === 'city') {
			// A standalone settlement's ground is a few coupled choices: each is applied through its own rule, never as raw fields.
			for (const key of ['landform', 'relief', 'cover', 'water', 'lake', 'flow'] as const) {
				const row = standaloneTerrainRows(next).find(item => item.key === key)!;
				next = applyStandaloneTerrain(next, key, pick(random, row.options.map(option => option.value)));
			}
		} else if (scale === 'city') {
			// A City adds only minor streams to the ground it was given; its lakes are its Region's.
			next.constraints.rivers = range(random, [0, 1], 2, 24);
		} else {
			const ranges = scale === 'world' ? [2, 5] as const : scale === 'continent' ? [1, 3] as const : [0, 2] as const;
			next.constraints.mountainRanges = range(random, ranges, 2, scale === 'world' ? MAX_WORLD_RANGES : 6);
			next.constraints.rivers = range(random, scale === 'region' ? [1, 4] : [2, 6], 5, 24);
			next.constraints.lakes = range(random, [0, 2], 3, 12);
			// Most maps have no water this large. A value the map does not use is not shown, and so not drawn either.
			if (inlandWaterUsed(next, protection.linked)) { const draw = random(); if (draw < .7) delete next.constraints.inlandWater; else next.constraints.inlandWater = INLAND_WATERS[draw < .85 ? 0 : 1]; }
		}
		// A World's Continents and a Continent's Countries and direct Regions are how its land is divided: its geography.
		if (next.scale === 'world') next.divisions = between(random, 3, Math.min(9, MAX_CONTINENTS), 1);
		else if (next.scale === 'continent') { if (next.divisions !== undefined) next.divisions = between(random, 2, 12, 1); next.regions = between(random, 0, Math.min(3, MAX_DIRECT_REGIONS), 1); }
	}
	if (sections.includes('terrain')) {
		const n = next.preferences;
		n.ruggedness = between(random, .2, .85, .05); n.mountainCoverage = between(random, .05, scale === 'world' ? .22 : .35, .01);
		n.wetness = between(random, .25, .8, .05); n.riverProminence = between(random, .3, .8, .05);
		n.temperature = between(random, .2, .8, .05); n.moisture = between(random, .2, .8, .05); n.forest = between(random, .2, .8, .05);
		// Directions the map does not use are not shown, and so not drawn either.
		if (ridgeDirectionUsed(next, protection.linked)) n.ridgeDirection = between(random, 0, 180, 5);
		if (coastDirectionUsed(next, protection.linked)) n.coastDirection = between(random, 0, 355, 5);
	}
	if (sections.includes('counts') && next.scale !== 'city') {
		if (!('settlementCounts' in next && next.settlementCounts)) next.locations = {
			cities: between(random, next.scale === 'country' ? 1 : 0, next.scale === 'world' ? 0 : 6, 1), villages: between(random, next.scale === 'world' || next.scale === 'continent' ? 0 : 2, next.scale === 'world' || next.scale === 'continent' ? 4 : 20, 1),
			naturalFeatures: between(random, 2, 12, 1), sites: between(random, next.scale === 'world' ? 0 : 2, next.scale === 'world' ? 0 : 10, 1) };
		if (next.scale === 'region') next.divisions = between(random, 0, 6, 1);
		else if (next.scale === 'country' && next.divisions !== undefined) next.divisions = between(random, 2, 16, 1);
		for (const key of ['cities', 'villages', 'naturalFeatures', 'sites'] as const) next.locations[key] = Math.min(MAX_LOCATIONS, next.locations[key]);
	}
	return normalizeRecipe(next);
}

const number = (value: number): string => value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const word = (value: string): string => { const text = value.replace(/([a-z])([A-Z])/gu, '$1 $2').replace(/-/gu, ' ').toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1); };
/** The values a recipe shows, labelled as its controls are, in their order. */
function recipeValues(recipe: V2Recipe): [string, string][] {
	const c = recipe.constraints, p = recipe.preferences, own = recipeSize(recipe) ?? recipe.extent, values: [string, string][] = [];
	const count = (r: CountRange) => r.min === r.max ? String(r.min) : `${r.min}–${r.max}`;
	if (recipe.scale === 'world') values.push(['Circumference', `${number(recipe.extent.widthKm)} km`]);
	else values.push(['Width', `${number(own.widthKm)} km`], ['Height', `${number(own.heightKm)} km`]);
	values.push(['Detail', word(recipe.detail)], ['Landform', word(c.landform)], ['Biome', word(p.biome)]);
	if (recipe.scale === 'world') values.push(['Land share', number(recipe.land)]);
	if (recipe.scale === 'city') { values.push(['Surroundings', recipe.surroundings ? 'Included' : 'Left out']); if (recipe.local) values.push(['River', recipe.local.river ? 'Carved' : 'None'], ['Water flows toward', recipe.local.flow === undefined ? 'Automatic' : `${recipe.local.flow}°`]); }
	values.push(['Mountain ranges', count(c.mountainRanges)], ['Rivers', count(c.rivers)], ['Lakes', count(c.lakes)]);
	if (inlandWaterUsed(recipe, false)) values.push(['Inland water', c.inlandWater === 'sea' ? 'Inland sea' : c.inlandWater === 'lake' ? 'Large lake' : 'None']);
	for (const [key, label] of [['ruggedness', 'Ruggedness'], ['mountainCoverage', 'Mountain coverage'], ['wetness', 'Wetness'], ['riverProminence', 'River prominence'], ['temperature', 'Temperature'], ['moisture', 'Moisture'], ['forest', 'Forest density']] as const)
		values.push([label, `${preferenceReading(key, p[key], recipe.scale)} (${preferenceUnit(key, recipe.scale).show(p[key])}${preferenceUnit(key, recipe.scale).suffix})`]);
	values.push(['Ridge direction', `${p.ridgeDirection}° (${preferenceReading('ridgeDirection', p.ridgeDirection, recipe.scale)})`], ['Coast direction', `${p.coastDirection}° (${preferenceReading('coastDirection', p.coastDirection, recipe.scale)})`]);
	if (recipe.scale !== 'city') {
		const automatic = 'settlementCounts' in recipe && !!recipe.settlementCounts;
		if (recipe.scale === 'region' || recipe.scale === 'country') values.push(['Settlement counts', automatic ? 'Size-aware' : 'Fixed']);
		if (!automatic) values.push(['Cities', String(recipe.locations.cities)], ['Villages', String(recipe.locations.villages)], ['Natural features', String(recipe.locations.naturalFeatures)], ['Sites', String(recipe.locations.sites)]);
		const divisions = recipe.scale === 'world' ? 'Continents' : recipe.scale === 'continent' ? 'Countries' : recipe.scale === 'country' ? 'Regions' : 'Divisions';
		values.push([divisions, recipe.divisions === undefined ? 'Size-aware' : String(recipe.divisions)]);
		if (recipe.scale === 'continent') values.push(['Direct regions', String(recipe.regions)]);
		if (recipe.scale === 'region' || recipe.scale === 'country') values.push(['Routes', word(routeDensity(recipe))]);
	}
	return values;
}
/** One line per changed value, `Label: before → after`, in the controls' order. */
export function recipeChanges(before: V2Recipe, after: V2Recipe): string[] {
	const was = new Map(recipeValues(before)), lines: string[] = [];
	for (const [label, value] of recipeValues(after)) { const old = was.get(label); if (old !== value) lines.push(old === undefined ? `${label}: ${value}` : `${label}: ${old} → ${value}`); }
	return lines;
}
export interface RecipeEffects {
	/** Generated layers whose own inputs the recipe changes: regeneration makes them again. */ changed: MapLayerKind[];
	/** Generated layers that read a changed one and become stale with it. */ dependents: MapLayerKind[];
	/** Layers this map has not generated yet; the recipe applies to them when they are. */ missing: MapLayerKind[];
	/** The author's own size before and after, where it changes. A Country's or Continent's frame follows from it when generated. */ frame: { from: [number, number]; to: [number, number] } | null;
}
/** What a recipe change does to this map's generated layers, read from the same layer keys and dependencies staleness is derived
 * from (`staleLayers`), so the review can never disagree with what the map reports after regeneration. */
export function recipeEffects(doc: MapDocument, recipe: V2Recipe, kinds: readonly MapLayerKind[]): RecipeEffects {
	const config = doc.generator.v2!, proposed: GenerationV2 = { ...config, recipe }, seed = doc.generator.seed;
	const present = new Set(doc.layers.map(layer => layer.kind as MapLayerKind));
	const changed = kinds.filter(kind => present.has(kind) && v2LayerKey(seed, config, kind) !== v2LayerKey(seed, proposed, kind));
	const dependencies = v2Dependencies(recipe) as Readonly<Record<string, readonly MapLayerKind[]>>, reads = (kind: MapLayerKind): readonly MapLayerKind[] => kind === 'routes' ? routeDependencies(recipe) : dependencies[kind] ?? [];
	const stale = new Set<MapLayerKind>(changed); let grew = true;
	while (grew) { grew = false; for (const kind of kinds) if (present.has(kind) && !stale.has(kind) && reads(kind).some(read => stale.has(read))) { stale.add(kind); grew = true; } }
	const before = recipeSize(config.recipe) ?? config.recipe.extent, after = recipeSize(recipe) ?? recipe.extent;
	return { changed, dependents: kinds.filter(kind => stale.has(kind) && !changed.includes(kind)), missing: kinds.filter(kind => !present.has(kind)),
		frame: before.widthKm !== after.widthKm || before.heightKm !== after.heightKm ? { from: [before.widthKm, before.heightKm], to: [after.widthKm, after.heightKm] } : null };
}
/** Read-only figures a landscape recipe implies before anything is generated: its ground, the hidden mesh at its detail and
 * the counts it asks for. Estimates are said to be. */
export function landscapeStatistics(recipe: V2Recipe): [string, string][] {
	const own = recipeSize(recipe) ?? recipe.extent, sites = DETAIL_SITES[recipe.detail], rows: [string, string][] = [];
	// A Region's frame follows from its size alone; a Country's and a Continent's also from the outline they get.
	const extent = recipe.scale === 'region' && recipe.size ? frameExtent(recipe.size, PROTECTED_SHARE) : recipe.extent;
	const globe = recipe.scale === 'world' && !recipe.planar, radius = recipe.extent.widthKm / (2 * Math.PI);
	const area = globe ? 4 * Math.PI * radius * radius : extent.widthKm * extent.heightKm;
	if (globe) rows.push(['Globe', `${number(recipe.extent.widthKm)} km round the equator, ${number(recipe.extent.heightKm)} km pole to pole`], ['Surface', `${number(Math.round(area))} km²`], ['Land', `about ${number(Math.round(area * (recipe.scale === 'world' ? recipe.land : 1)))} km²`]);
	else {
		if (recipeSize(recipe)) rows.push([word(recipe.scale), `${number(own.widthKm)} × ${number(own.heightKm)} km`]);
		rows.push(['Map frame', `${number(extent.widthKm)} × ${number(extent.heightKm)} km${recipe.scale === 'region' ? recipe.size ? ', which follows from the size' : '' : recipeSize(recipe) ? ', derived from the size when the boundary is generated' : ''}`], ['Frame area', `${number(Math.round(area))} km²`]);
	}
	rows.push(['Mesh', `about ${number(sites)} cells at ${word(recipe.detail)} detail`], ['Typical cell', `about ${number(Math.round(Math.sqrt(area / sites) * 10) / 10)} km across`]);
	if (recipe.scale !== 'city') {
		const land = (recipe.scale === 'country' || recipe.scale === 'continent') ? own.widthKm * own.heightKm : 0;
		const label = recipe.scale === 'world' ? 'Continents' : recipe.scale === 'continent' ? 'Countries and direct Regions' : recipe.scale === 'country' ? 'Regions' : 'Divisions';
		rows.push([label, recipe.divisions === undefined ? `about ${number(divisionCount(recipe, land))} (follows the land generated)` : number(divisionCount(recipe))]);
		const automatic = 'settlementCounts' in recipe && !!recipe.settlementCounts, l = recipe.locations;
		rows.push(['Locations', automatic ? 'Size-aware: follows usable land' : `${number(l.cities)} cities, ${number(l.villages)} villages, ${number(l.naturalFeatures)} natural features, ${number(l.sites)} sites`]);
		if (recipe.scale === 'region' || recipe.scale === 'country') rows.push(['Routes', word(routeDensity(recipe))]);
	}
	return rows;
}

/** Whether a recipe's ridge direction steers anything: the ranges a map lays itself. A World's and a Continent's relief is structural, and a
 * linked map's ranges are its parent's, so neither reads it; a standalone settlement lays one only on hilly or rugged ground. */
export function ridgeDirectionUsed(recipe: V2Recipe, linked: boolean): boolean {
	return !linked && recipe.scale !== 'world' && recipe.scale !== 'continent' && recipe.constraints.mountainRanges.max > 0;
}
/** Whether a recipe's coast direction places a coast: only a Region's or Country's own coastal (or unconstrained) ground, and a peninsula, which points there. An island and an
 * archipelago have sea all round, a Continent's and a World's coasts are their land's, a linked map's is its parent's, and a standalone settlement's coast
 * is set by its Geography choice of where the sea lies. */
export function coastDirectionUsed(recipe: V2Recipe, linked: boolean): boolean {
	return !linked && (recipe.scale === 'region' || recipe.scale === 'country') && ['coastal', 'peninsula', 'unconstrained'].includes(recipe.constraints.landform);
}
const band = (value: number, words: readonly string[]) => words[Math.max(0, Math.min(words.length - 1, Math.floor(value * words.length)))]!;
/** Frame bearings, as the recipe reads them: 0 east, 90 south. */
const COMPASS = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'] as const;
const compass = (degrees: number) => COMPASS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8]!;
/** The line ranges run along, named once: east–west, north–south, or a diagonal by its northern end. */
const AXES = ['east–west', 'north-west', 'north–south', 'north-east'] as const;
/** A Continent's middle latitude from its temperature (`maps-continent-v2.ts`: (1 − temperature) × 70°). */
const latitude = (temperature: number) => Math.round((1 - temperature) * 70);
/** How a preference's exact value is shown and typed: a percentage of its range, degrees for a direction, and a Continent's temperature
 * as the latitude of its middle, which is what it sets. `read` turns a typed value back into the stored one. */
export function preferenceUnit(key: Exclude<PreferenceKey, 'biome'>, scale: V2Recipe['scale']): { kind: 'percent' | 'degrees' | 'latitude'; name: string; suffix: string; min: number; max: number; step: number; show(value: number): number; read(shown: number): number } {
	if (key === 'ridgeDirection' || key === 'coastDirection') return { kind: 'degrees', name: 'degrees', suffix: '°', min: 0, max: key === 'ridgeDirection' ? 180 : 355, step: 5, show: v => Math.round(v), read: n => n };
	if (key === 'temperature' && scale === 'continent') return { kind: 'latitude', name: 'latitude of its middle, in degrees', suffix: '° lat.', min: 0, max: 70, step: 1, show: latitude, read: n => 1 - n / 70 };
	return { kind: 'percent', name: 'percent', suffix: '%', min: 0, max: 100, step: key === 'mountainCoverage' ? 1 : 5, show: v => Math.round(v * 100), read: n => n / 100 };
}
export type PreferenceKey = keyof V2Recipe['preferences'];
/** What a continuous preference means at this value, in words a reader can judge: how rugged, how wet, which way the ranges run, where the
 * sea lies. A Continent's temperature places its middle latitude (`maps-continent-v2.ts`: (1 − temperature) × 70°). */
export function preferenceReading(key: Exclude<PreferenceKey, 'biome'>, value: number, scale: V2Recipe['scale']): string {
	switch (key) {
		case 'ruggedness': return band(value, ['Smooth', 'Gentle', 'Moderate', 'Rugged', 'Very rugged']);
		case 'mountainCoverage': return value < .05 ? 'Almost none' : value < .12 ? 'Little' : value < .22 ? 'Moderate' : value < .35 ? 'Much' : 'Mostly mountainous';
		case 'wetness': return band(value, ['Arid', 'Dry', 'Moderate', 'Wet', 'Very wet']);
		case 'riverProminence': return band(value, ['Faint', 'Minor', 'Moderate', 'Prominent', 'Dominant']);
		case 'temperature': { if (scale !== 'continent') return band(value, ['Frigid', 'Cold', 'Cool', 'Temperate', 'Warm', 'Hot', 'Tropical']);
			// The latitude itself is the exact value beside it; the word is the climate that latitude gives.
			const at = latitude(value); return at < 15 ? 'Tropical' : at < 30 ? 'Subtropical' : at < 45 ? 'Temperate' : at < 60 ? 'Cool' : 'Subpolar'; }
		case 'moisture': return band(value, ['Arid', 'Dry', 'Moderate', 'Humid', 'Very humid']);
		case 'forest': return band(value, ['Bare', 'Sparse', 'Moderate', 'Dense', 'Very dense']);
		case 'ridgeDirection': return `Run ${AXES[Math.round(value / 45) % 4]}`;
		case 'coastDirection': return `Sea to the ${compass(value + 180)}`;
	}
}
