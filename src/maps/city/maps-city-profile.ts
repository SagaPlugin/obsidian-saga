import { random } from '../maps-primitives';
import type { MapDocument } from '../maps-model';
import { cityCapabilities } from './engine/maps-city-lab-profile';

/** The City Profile and the functional settlement model of a City V2 map (`city-v2`).
 *
 * Three things are kept apart. A **draft** (`CityProfileDraft`) is what the author is editing: it lives in the profile
 * dialog and is never stored. The **accepted settlement** (`CitySettlement`) is the profile the author accepted, with the
 * aggregate statistics derived from it and the key of everything those statistics consumed; it is held by the City map's
 * `generator.v2.settlement` and changes only by an explicit accept. **Applied geometry** is the map's layers: no layer key
 * consumes the settlement, so accepting a profile never makes ground stale, and regenerating ground never changes it.
 *
 * Everything here is pure and deterministic: the same seed, roll, environment and population give the same suggestion,
 * and the same accepted inputs the same statistics. Statistics are aggregates only. Nothing in this model is a person, a
 * household record or an assignment of anyone to a building, and the strict shape below has no place to store one. */
export const CITY_RULESET = 1;
const IMPORTANCE = ['minor', 'local', 'regional', 'great'] as const;
/** The choices of every profile parameter that is one of a list, each in rising order where it has one. */
export const CITY_CHOICES = {
	character: ['trading', 'military', 'agricultural', 'administrative', 'religious', 'industrial', 'mixed'],
	prosperity: ['poor', 'modest', 'comfortable', 'wealthy'], trade: ['local', 'regional', 'major', 'hub'],
	food: ['surplus', 'self-sufficient', 'mixed', 'import-dependent'],
	age: ['young', 'established', 'old', 'ancient'], growth: ['organic', 'mixed', 'planned'], pressure: ['declining', 'stable', 'growing', 'booming'],
	wealth: ['even', 'moderate', 'stratified', 'extreme'], civic: IMPORTANCE, religious: IMPORTANCE,
	military: IMPORTANCE, fortifications: ['none', 'light', 'strong', 'citadel'], walls: ['none', 'partial', 'full', 'multiple', 'enclosing'],
	pattern: ['market', 'waterfront', 'fortress', 'institutional', 'planned'], centres: ['one', 'two', 'several'], regularity: ['irregular', 'mixed', 'regular'], districtDensity: ['open', 'moderate', 'dense'],
	suburbs: ['none', 'few', 'extensive'], farmland: ['none', 'sparse', 'extensive'], ruralRoads: ['none', 'few', 'many'], hamlets: ['none', 'few', 'many'],
	fieldSystem: ['automatic', 'open', 'enclosed', 'irrigated', 'terraced'],
	coreShape: ['automatic', 'circular', 'oval', 'square', 'rectangular', 'hexagonal', 'star'],
	theme: ['european', 'desert', 'chinese', 'fantasy', 'classical', 'norse'],
} as const;
export type CityChoiceParameter = keyof typeof CITY_CHOICES;
export const CITY_INDUSTRIES = ['grain', 'livestock', 'fishing', 'shipping', 'timber', 'mining', 'quarrying', 'metalwork', 'textiles', 'leather', 'pottery', 'brewing', 'wine', 'salt', 'crafts', 'learning', 'pilgrimage', 'arms'] as const;
export type CityIndustry = typeof CITY_INDUSTRIES[number];
/** `population` is the City map's own provisional figure: explicit Lore Population, where the City's note has one, is used
 * instead of it and is never written from here. `density` is the people per square kilometre of built-up ground the City is
 * suggested for and `areaKm2` that built-up ground: it follows population and density within the frame's buildable land
 * until the author overrides it. `industries` are one to three, the most important first. `fieldSystem` (Stage 4.5) is how
 * the City's arable is laid out (`maps-city-countryside.ts`). It is the one parameter a profile may lack: a settlement accepted
 * before it existed has none, reads as `automatic` and stays valid and current, and gets one only when its author sets or rerolls it.
 * `coreShape` (generation parameter review) is the outline the author chooses for the City's core. It is optional in the same way and
 * never suggested: a profile without one reads as `automatic` (`coreShapeOf`), and no suggestion or reroll adds it.
 * `theme` is the look of the City's buildings. It is the author's own choice too, and changes only what is drawn: no layer key and no
 * statistic reads it. European is stored as no value at all and a theme is never locked, so a City without one stays readable by every
 * version of Saga that read it before (`themeOf`). */
export type CityProfile = { population: number; density: number; areaKm2: number; industries: CityIndustry[] } & { [K in Exclude<CityChoiceParameter, 'fieldSystem' | 'coreShape' | 'theme'>]: typeof CITY_CHOICES[K][number] } & { fieldSystem?: CityFieldSystem; coreShape?: CityCoreShape; theme?: CityTheme };
export type CityCoreShape = typeof CITY_CHOICES.coreShape[number];
export type CityTheme = typeof CITY_CHOICES.theme[number];
/** Themes with large buildings, walls, squares, docks, hamlets and farms of their own. Any other builds its houses, shops and yards, and is European beyond them. */
export const WHOLE_CITY_THEMES: ReadonlySet<CityTheme> = new Set(['desert', 'chinese', 'fantasy', 'classical', 'norse']);
/** The look a profile asks for: `european` where it names none. */
export function themeOf(profile: Pick<CityProfile, 'theme'> | undefined): CityTheme { return profile?.theme ?? 'european'; }
/** The same profile in another theme. European is stored as no value at all, so the profile is again exactly what it was before a theme was chosen. */
export function withTheme(profile: CityProfile, theme: CityTheme): CityProfile {
	const next = structuredClone(profile); if (theme === 'european') delete next.theme; else next.theme = theme; validateProfile(next); return next;
}
/** The parameters a profile may lack: each reads as `automatic`, a theme as `european`, where it is absent. */
export const OPTIONAL_CITY_PARAMETERS: readonly CityParameter[] = ['fieldSystem', 'coreShape', 'theme'];
/** Chosen by the author alone: no suggestion and no reroll ever sets or changes these. */
export const AUTHORED_CITY_PARAMETERS: readonly CityParameter[] = ['coreShape', 'theme'];
/** The core outline a profile asks for: `automatic` where it names none. */
export function coreShapeOf(profile: Pick<CityProfile, 'coreShape'>): CityCoreShape { return profile.coreShape ?? 'automatic'; }
export type CityFieldSystem = typeof CITY_CHOICES.fieldSystem[number];
/** The field system a profile asks for: `automatic` where it names none. */
export function fieldSystemOf(profile: Pick<CityProfile, 'fieldSystem'>): CityFieldSystem { return profile.fieldSystem ?? 'automatic'; }
export type CityParameter = keyof CityProfile;
/** Every parameter, in the order a suggestion is made: each one is weighed against those before it. */
export const CITY_PARAMETERS: readonly CityParameter[] = ['population', 'character', 'prosperity', 'trade', 'industries', 'age', 'growth', 'pressure', 'wealth', 'civic', 'religious', 'military', 'fortifications', 'walls',
	'density', 'areaKm2', 'pattern', 'coreShape', 'centres', 'regularity', 'districtDensity', 'suburbs', 'farmland', 'ruralRoads', 'hamlets', 'food', 'fieldSystem', 'theme'];
/** The parameters as the author reads them. */
export const CITY_PROFILE_GROUPS: readonly { name: string; parameters: readonly CityParameter[] }[] = [
	{ name: 'Size', parameters: ['population', 'density', 'areaKm2'] }, { name: 'Character', parameters: ['character', 'theme'] },
	{ name: 'Economy', parameters: ['prosperity', 'industries', 'trade', 'food'] }, { name: 'Development', parameters: ['age', 'growth', 'pressure'] },
	{ name: 'Society', parameters: ['wealth', 'civic', 'religious'] }, { name: 'Defense', parameters: ['military', 'fortifications', 'walls'] },
	{ name: 'Structure', parameters: ['pattern', 'coreShape', 'centres', 'regularity', 'districtDensity'] }, { name: 'Surroundings', parameters: ['suburbs', 'farmland', 'fieldSystem', 'ruralRoads', 'hamlets'] }];
export const CITY_LIMITS = { population: { min: 1, max: 10000000 }, density: { min: 2000, max: 60000 }, areaKm2: { min: .01, max: 2000 } } as const;
/** A size preset is a band of population and nothing else: it never says whether a place is a City or a Village, which is Lore Kind. */
export const CITY_SIZES = ['small', 'medium', 'large', 'metropolis'] as const;
export type CitySize = typeof CITY_SIZES[number];
const SIZE_FROM = [800, 5000, 25000, 100000, 400000] as const;
export function citySize(population: number): CitySize { return CITY_SIZES[SIZE_FROM.slice(1, 4).filter(from => population >= from).length]!; }
/** A population inside the preset's band, drawn evenly across its orders of magnitude and rounded to two figures. */
export function sizePopulation(size: CitySize, seed: string, roll: number): number {
	const k = CITY_SIZES.indexOf(size), low = SIZE_FROM[k]!, high = SIZE_FROM[k + 1]!, value = low * Math.pow(high / low, random(`${seed}:city-profile-${CITY_RULESET}:size:${roll}`)() * .98), unit = Math.pow(10, Math.floor(Math.log10(value)) - 1);
	return Math.max(low, Math.round(value / unit) * unit);
}
/** What the ground a City stands on says to its profile, as coarse readings: a small change of a sample never changes one. */
export interface CityEnvironment {
	/** Share of the frame that is land. */ land: number; coast: boolean; river: 'none' | 'stream' | 'river' | 'major'; lake: boolean; relief: 'flat' | 'rolling' | 'hilly' | 'mountain';
	temperature: 'cold' | 'temperate' | 'hot'; moisture: 'arid' | 'moderate' | 'wet'; /** Accepted Region routes that reach the frame, at most six. */ roads: number; /** One of them is a Primary road. */ highway: boolean;
	frameKm2: number; /** The frame was sized to hold countryside. */ surroundings: boolean;
}
const mean = (values: readonly number[], otherwise: number) => values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : otherwise;
/** Read from what the Region handed down where the map is linked, so it is the same before and after the City's ground is
 * generated and changes only when the accepted inputs do; a detached City reads its own accepted layers. Bounded: a linked
 * City's fields are the lattice of `cityExtractors`, and no other map is read. */
export function cityEnvironment(doc: Pick<MapDocument, 'generator' | 'layers'>): CityEnvironment {
	const config = doc.generator.v2, recipe = config?.recipe, held = config?.inherited;
	let ground: readonly number[] = [], heights: readonly number[] = [], warm: readonly number[] = [], wet: readonly number[] = [], rivers: string[] = [], lake = false, roads: string[] = [];
	if (held) {
		const field = (type: string): number[] => { const g = held.anchors.find(anchor => anchor.ref.type === type)?.geometry; return g?.shape === 'field' ? g.samples.map(sample => sample.value) : []; };
		ground = field('land'); const relief = field('elevation'); heights = relief.length === ground.length ? relief.filter((_, i) => ground[i]! > 0) : relief;
		warm = field('temperature'); wet = field('moisture'); lake = field('lake').some(v => v > 0)||held.anchors.some(a=>a.ref.type==='lake-body'&&a.geometry.shape==='area');
		rivers = held.anchors.filter(anchor => anchor.ref.type === 'river').map(anchor => String(anchor.attributes?.class ?? 'stream'));
		const seen = new Map<string, string>(); for (const anchor of held.anchors) if (anchor.ref.type === 'road') seen.set(anchor.ref.source.featureId ?? anchor.ref.id, String(anchor.attributes?.class ?? ''));
		roads = [...seen.values()];
	} else {
		const simulation = (kind: string) => doc.layers.find(layer => layer.kind === kind)?.simulation, d = simulation('boundary'), e = simulation('elevation'), c = simulation('climate');
		const mask = d?.kind === 'domain' ? d.mask : []; ground = mask.map(v => v > 0 ? 1 : 0);
		if (e?.kind === 'elevation') heights = e.heights.filter((_, i) => mask[i]! > 0);
		if (c?.kind === 'climate') { warm = c.temperature.filter((_, i) => mask[i]! > 0); wet = c.moisture.filter((_, i) => mask[i]! > 0); }
		rivers = doc.layers.find(layer => layer.kind === 'rivers')?.features.map(feature => feature.kind) ?? [];
		lake = !!doc.layers.find(layer => layer.kind === 'water')?.features.some(feature => feature.kind === 'lake' || feature.kind === 'salt-lake');
	}
	const land = Math.round(mean(ground, 1) * 100) / 100, height = mean(heights, .1), spread = heights.length ? Math.max(...heights) - Math.min(...heights) : 0, t = mean(warm, .5), m = mean(wet, .5);
	return { land, coast: land < .97, river: rivers.includes('river-major') ? 'major' : rivers.includes('river') ? 'river' : rivers.length ? 'stream' : 'none', lake,
		relief: height >= .5 ? 'mountain' : height >= .3 || spread >= .1 ? 'hilly' : height >= .16 || spread >= .04 ? 'rolling' : 'flat',
		temperature: t < .3 ? 'cold' : t < .62 ? 'temperate' : 'hot', moisture: m < .3 ? 'arid' : m < .62 ? 'moderate' : 'wet', roads: Math.min(6, roads.length), highway: roads.includes('primary'),
		frameKm2: recipe ? Math.round(recipe.extent.widthKm * recipe.extent.heightKm * 1000) / 1000 : 12, surroundings: recipe?.scale === 'city' ? recipe.surroundings : true };
}
/** A draft has no statistics and no key: it is what the author is still deciding. `roll` counts the rerolls made from
 * `seed`, so a reroll is repeatable and the next one differs. `locked` values are the author's: no reroll changes them. */
export interface CityProfileDraft { seed: string; roll: number; profile: CityProfile; locked: CityParameter[]; }
interface Context { env: CityEnvironment; people: number; v: CityProfile; }
const NEUTRAL: CityProfile = { population: 5000, density: 11000, areaKm2: .45, industries: ['crafts'], character: 'mixed', prosperity: 'modest', trade: 'regional', food: 'mixed', age: 'established', growth: 'organic', pressure: 'stable',
	wealth: 'moderate', civic: 'local', religious: 'local', military: 'local', fortifications: 'light', walls: 'partial', pattern: 'market', centres: 'one', regularity: 'irregular', districtDensity: 'moderate',
	suburbs: 'few', farmland: 'sparse', ruralRoads: 'few', hamlets: 'few', fieldSystem: 'automatic' };
const level = (v: CityProfile, parameter: CityChoiceParameter): number => (CITY_CHOICES[parameter] as readonly string[]).indexOf(v[parameter] ?? '');
/** Weights of an ordered scale around where the relationships point: the neighbours of the likeliest choice stay plausible. */
const around = (count: number, centre: number, spread = .9): number[] => Array.from({ length: count }, (_, i) => Math.exp(-(((i - centre) / spread) ** 2)));
/** How well the ground feeds a settlement, 0 to 1. */
export const fertile = (e: CityEnvironment): number => (e.relief === 'flat' || e.relief === 'rolling' ? 1 : e.relief === 'hilly' ? .6 : .3) * (e.moisture === 'arid' ? e.river === 'none' ? .3 : .6 : 1) * (e.temperature === 'cold' ? .6 : 1);
const navigable = (e: CityEnvironment): boolean => e.coast || e.lake || e.river === 'river' || e.river === 'major';
const rugged = (e: CityEnvironment): boolean => e.relief === 'hilly' || e.relief === 'mountain';
/** Orders of magnitude of population around a middling town. */
const scale = (people: number): number => Math.log10(Math.max(1, people) / 8000);
/** Weighted relationships, never quotas: every choice a place could have keeps some weight, and geography and climate tilt it. */
const WEIGHTS: { [K in CityChoiceParameter]: (c: Context) => number[] } = {
	character: ({ env: e, people: n }) => [2 + (e.coast ? 2 : 0) + (e.river === 'major' ? 1.5 : e.river === 'river' ? .8 : 0) + (e.highway ? 1 : 0) + Math.min(2, e.roads * .4), 1 + (rugged(e) ? 1.5 : 0) + (e.coast ? .4 : 0),
		(n < 5000 ? 3 : n < 25000 ? 1.5 : .4) * (.3 + 1.4 * fertile(e)), .8 + (n >= 25000 ? 1.6 : 0) + (e.highway ? .6 : 0), .8, .8 + (rugged(e) ? 1.2 : 0) + (e.river !== 'none' ? .4 : 0), 1.5 + (n >= 25000 ? 2 : 0)],
	prosperity: ({ env: e, v }) => around(4, 1.5 + (v.character === 'trading' ? .7 : 0) + (e.coast || e.highway ? .3 : 0) - (e.moisture === 'arid' && e.river === 'none' ? .5 : 0) - (e.temperature === 'cold' ? .3 : 0), 1.1),
	trade: ({ env: e, people: n, v }) => around(4, .9 + (v.character === 'trading' ? .9 : v.character === 'agricultural' ? -.3 : 0) + (e.coast ? .5 : 0) + (e.river === 'major' ? .5 : 0) + (e.highway ? .4 : 0) + Math.min(.6, e.roads * .15) + (v.prosperity === 'wealthy' ? .3 : 0) + scale(n) * .6),
	age: ({ people: n }) => around(4, 1.3 + scale(n) * .6, 1.1),
	growth: ({ v }) => around(3, .7 + (v.age === 'young' ? .6 : v.age === 'established' ? 0 : -.4) + (v.character === 'administrative' || v.character === 'military' ? .5 : 0)),
	pressure: ({ v }) => around(4, 1.4 + (level(v, 'prosperity') - 1.5) * .5 + (v.age === 'young' ? .4 : 0) + (level(v, 'trade') - 1) * .2),
	wealth: ({ people: n, v }) => around(4, 1.2 + (level(v, 'prosperity') - 1.5) * .3 + scale(n) * .5 - (v.character === 'agricultural' ? .5 : 0)),
	civic: ({ people: n, v }) => around(4, .9 + (v.character === 'administrative' ? 1.4 : 0) + scale(n) * .8),
	religious: ({ people: n, v }) => around(4, .9 + (v.character === 'religious' ? 1.6 : 0) + scale(n) * .4 + (level(v, 'age') - 1) * .2),
	military: ({ env: e, people: n, v }) => around(4, .8 + (v.character === 'military' ? 1.6 : 0) + (rugged(e) ? .4 : 0) + (e.coast ? .2 : 0) + scale(n) * .4),
	fortifications: ({ env: e, v }) => around(4, .5 + level(v, 'military') * .8 + (rugged(e) ? .4 : 0) + (level(v, 'age') - 1) * .2),
	// Enclosing walls are an explicit choice, never suggested.
	walls: ({ people: n, v }) => [...around(4, .3 + level(v, 'military') * .5 + level(v, 'fortifications') * .3 + scale(n) * .7 + (level(v, 'age') - 1) * .3), 0],
	// A core outline is the author's own choice, never suggested (`suggest` does not draw it).
	coreShape: () => [1, 0, 0, 0, 0, 0, 0], theme: () => [1, 0, 0, 0, 0, 0],
	// Development along water needs water: without it that pattern has no weight at all.
	pattern: ({ env: e, v }) => [2 + (v.character === 'trading' ? 1.5 : 0) + e.roads * .3, navigable(e) ? 1.5 + (e.coast ? 1.5 : 0) + (e.river === 'major' ? 1 : 0) + (v.industries.some(i => i === 'fishing' || i === 'shipping') ? 1 : 0) : 0,
		.3 + level(v, 'military') * .7 + level(v, 'fortifications') * .5 + (rugged(e) ? .5 : 0), .3 + Math.max(level(v, 'civic'), level(v, 'religious')) * .8, v.growth === 'planned' ? 3 : v.growth === 'mixed' ? .6 : .1],
	centres: ({ env: e, people: n, v }) => around(3, .2 + scale(n) * .7 + (e.river === 'major' || e.river === 'river' ? .3 : 0) - (v.growth === 'planned' ? .2 : 0), .8),
	regularity: ({ env: e, v }) => around(3, .1 + level(v, 'growth') * .9 - (rugged(e) ? .5 : 0), .7),
	districtDensity: ({ v }) => around(3, (v.density - 6000) / 7000, .8),
	suburbs: ({ people: n, v }) => v.walls === 'enclosing' ? [1, 0, 0] : around(3, (level(v, 'walls') >= 2 ? .8 : .2) + (level(v, 'pressure') - 1) * .5 + scale(n) * .5, .8),
	// A frame sized for the City alone holds little countryside to be farmed.
	farmland: ({ env: e, v }) => e.surroundings ? around(3, .4 + fertile(e) * 1.6 + (v.character === 'agricultural' ? .5 : 0), .8) : [6, 1, 0],
	ruralRoads: ({ env: e, v }) => around(3, .3 + level(v, 'farmland') * .6 + Math.min(1, e.roads * .2), .8),
	hamlets: ({ env: e, people: n, v }) => e.surroundings ? around(3, level(v, 'farmland') * .7 + scale(n) * .4, .8) : [6, 1, 0],
	food: ({ env: e, people: n, v }) => around(4, 1.2 + scale(n) * 1.1 - (level(v, 'farmland') - 1) * .7 - (fertile(e) - .6) - (v.character === 'agricultural' ? .8 : 0)),
	// Mostly left to the ground, zone by zone. A named system is suggested only where the ground can take it: irrigation needs water, terraces a slope.
	fieldSystem: ({ env: e, v }) => [7, e.temperature === 'temperate' && !rugged(e) ? .9 + level(v, 'age') * .3 : .2, .6 + (rugged(e) || e.moisture === 'wet' ? .5 : 0) + (v.industries.includes('livestock') ? .5 : 0),
		e.moisture === 'arid' && (e.river !== 'none' || e.lake) ? 2.5 : 0, rugged(e) ? e.relief === 'mountain' ? 1.6 : .8 : 0],
};
const INDUSTRY: Record<CityIndustry, (c: Context) => number> = {
	grain: ({ env: e, v }) => 3 * fertile(e) + (v.character === 'agricultural' ? 2 : 0), livestock: ({ env: e, v }) => 1 + (e.relief === 'rolling' || e.relief === 'hilly' ? 1 : 0) + (v.character === 'agricultural' ? 1 : 0),
	fishing: ({ env: e }) => e.coast ? 3 : e.lake || e.river === 'river' || e.river === 'major' ? 1.5 : 0, shipping: ({ env: e, v }) => (e.coast ? 2 : e.river === 'major' ? 1.2 : 0) * (1 + level(v, 'trade') * .5),
	timber: ({ env: e }) => e.moisture === 'arid' ? .1 : e.moisture === 'wet' ? 2 : 1, mining: ({ env: e }) => e.relief === 'mountain' ? 3 : e.relief === 'hilly' ? 2 : .1, quarrying: ({ env: e }) => rugged(e) ? 1.5 : .3,
	metalwork: ({ v }) => .8 + (v.character === 'industrial' ? 2 : 0) + (v.character === 'military' ? 1 : 0), textiles: ({ v }) => 1.2 + (v.character === 'industrial' ? 1.5 : 0), leather: () => .8,
	pottery: ({ env: e }) => .8 + (e.river !== 'none' ? .4 : 0), brewing: ({ env: e }) => e.temperature === 'hot' ? .3 : .5 + fertile(e), wine: ({ env: e }) => e.temperature === 'cold' ? 0 : (e.relief === 'rolling' || e.relief === 'hilly' ? 1.4 : .6) * (e.moisture === 'wet' ? .5 : 1),
	salt: ({ env: e }) => e.coast || e.moisture === 'arid' ? 1 : .1, crafts: ({ v }) => 1.5 + level(v, 'trade') * .3, learning: ({ people: n, v }) => (n >= 10000 ? .6 : .1) + (v.character === 'administrative' ? 1 : 0) + (v.character === 'religious' ? .8 : 0),
	pilgrimage: ({ v }) => v.character === 'religious' ? 3 : .2, arms: ({ v }) => v.character === 'military' ? 2.5 : .3,
};
function pick(next: () => number, weights: readonly number[]): number {
	const total = weights.reduce((sum, w) => sum + Math.max(0, w), 0); let at = next() * total, last = 0;
	for (let i = 0; i < weights.length; i++) { const w = Math.max(0, weights[i]!); if (w <= 0) continue; last = i; at -= w; if (at < 0) return i; }
	return last;
}
/** The land of a City's frame that can be built on, in square kilometres: what bounds a suggested built-up area. */
export function buildableKm2(env: Pick<CityEnvironment, 'frameKm2' | 'land' | 'relief'>): number { return env.frameKm2 * env.land * (env.relief === 'mountain' ? .5 : env.relief === 'hilly' ? .7 : .9); }
/** The built-up ground this population needs at this density, within the land of the frame that can be built on. */
function suggestedArea({ env, people, v }: Context): number {
	const buildable = buildableKm2(env);
	return Math.min(CITY_LIMITS.areaKm2.max, Math.max(CITY_LIMITS.areaKm2.min, Math.round(Math.min(buildable, Math.max(1, people) / v.density) * 1000) / 1000));
}
type CityChoiceFilter = (parameter: CityParameter, value: string) => boolean;
function draw(parameter: CityParameter, seed: string, roll: number, c: Context, allowed?: CityChoiceFilter): void {
	const next = random(`${seed}:city-profile-${CITY_RULESET}:${parameter}:${roll}`), v = c.v, n = c.people;
	if (parameter === 'population') v.population = sizePopulation(citySize(v.population), seed, roll);
	else if (parameter === 'density') v.density = Math.min(CITY_LIMITS.density.max, Math.max(CITY_LIMITS.density.min, Math.round(11000 * [.85, 1, 1.2, 1.3, 1.25][level(v, 'walls')]! * (n >= 100000 ? 1.25 : n >= 25000 ? 1.1 : n < 3000 ? .75 : 1)
		* (c.env.relief === 'mountain' ? 1.15 : 1) * (v.growth === 'planned' ? .92 : 1) * (.8 + next() * .45) / 100) * 100));
	else if (parameter === 'areaKm2') v.areaKm2 = suggestedArea(c);
	else if (parameter === 'industries') {
		const weights = CITY_INDUSTRIES.map(industry => INDUSTRY[industry](c)), count = n < 3000 ? next() < .6 ? 1 : 2 : n < 25000 ? next() < .7 ? 2 : 3 : next() < .7 ? 3 : 2, chosen: CityIndustry[] = [];
		while (chosen.length < count && weights.some(w => w > 0)) { const k = pick(next, weights); chosen.push(CITY_INDUSTRIES[k]!); weights[k] = 0; }
		v.industries = chosen;
	} else (v as unknown as Record<string, string>)[parameter] = CITY_CHOICES[parameter][pick(next, WEIGHTS[parameter](c).map((w, i) => !allowed || allowed(parameter, CITY_CHOICES[parameter][i]!) ? w : 0))]!;
}
/** The population the profile and its statistics are made for: explicit Lore Population where the City's note has a valid
 * one, otherwise the profile's own provisional figure. Lore always takes precedence and is never written from here. */
export function effectivePopulation(profile: Pick<CityProfile, 'population'>, lorePopulation?: number): number { return explicit(lorePopulation) ? lorePopulation : profile.population; }
const explicit = (lorePopulation?: number): lorePopulation is number => lorePopulation !== undefined && Number.isSafeInteger(lorePopulation) && lorePopulation >= 0;
/** A coherent profile for this ground and population. With `kept`, locked values are kept exactly and so, with `only`, is
 * every parameter but that one. Population is the City's size, not a matter of taste: it is drawn again only when it is
 * the one parameter asked for. The built-up area is no draw at all: unless locked it follows population and density. */
function suggest(seed: string, roll: number, env: CityEnvironment, provisional: number, lorePopulation: number | undefined, kept?: Pick<CityProfileDraft, 'profile' | 'locked'>, only?: CityParameter, allowed?: CityChoiceFilter): CityProfile {
	const v = structuredClone(kept?.profile ?? { ...NEUTRAL, population: Number.isFinite(provisional) ? Math.min(CITY_LIMITS.population.max, Math.max(CITY_LIMITS.population.min, Math.round(provisional))) : NEUTRAL.population }), locked = new Set(kept?.locked ?? []);
	if (only === 'population' && !locked.has('population') && !explicit(lorePopulation)) draw('population', seed, roll, { env, people: v.population, v });
	const c: Context = { env, people: effectivePopulation(v, lorePopulation), v };
	for (const parameter of CITY_PARAMETERS) {
		if (parameter === 'population' || AUTHORED_CITY_PARAMETERS.includes(parameter) || locked.has(parameter)) continue;
		if (parameter === 'areaKm2' || !kept || !only || only === parameter) draw(parameter, seed, roll, c, allowed);
	}
	return v;
}
/** The first suggestion for a City: every parameter free, at roll 0. */
export function suggestProfile(seed: string, env: CityEnvironment, provisional: number, lorePopulation?: number): CityProfileDraft { return { seed, roll: 0, profile: suggest(seed, 0, env, provisional, lorePopulation), locked: [] }; }
/** Every unlocked parameter drawn again, or with `only` that one parameter; locked decisions are never changed. */
export function rerollProfile(draft: CityProfileDraft, env: CityEnvironment, lorePopulation?: number, only?: CityParameter, allowed?: CityChoiceFilter): CityProfileDraft {
	const roll = draft.roll + 1; return { seed: draft.seed, roll, profile: suggest(draft.seed, roll, env, draft.profile.population, lorePopulation, draft, only, allowed), locked: [...draft.locked] };
}
const ordered = (locked: Iterable<CityParameter>): CityParameter[] => { const held = new Set(locked); return CITY_PARAMETERS.filter(parameter => parameter !== 'theme' && held.has(parameter)); };
/** The author's own value: validated, set and locked, so no reroll takes it back. Nothing else is drawn again; only the
 * built-up area follows a new population or density, and only while it is not itself the author's. */
export function editProfile(draft: CityProfileDraft, parameter: CityParameter, value: unknown, env: CityEnvironment, lorePopulation?: number): CityProfileDraft {
	const profile = { ...structuredClone(draft.profile), [parameter]: structuredClone(value) }; validateProfile(profile);
	// European is no value: the profile is again exactly what it was before a theme was chosen.
	if (profile.theme === 'european') delete profile.theme;
	const next = { seed: draft.seed, roll: draft.roll, profile, locked: ordered([...draft.locked, parameter]) };
	return { ...next, profile: suggest(next.seed, next.roll, env, profile.population, lorePopulation, next, 'areaKm2') };
}
/** Locks a value as it is, or frees it for the next reroll. A freed built-up area follows population and density again at once. */
export function lockParameter(draft: CityProfileDraft, parameter: CityParameter, locked: boolean, env: CityEnvironment, lorePopulation?: number): CityProfileDraft {
	const next = { seed: draft.seed, roll: draft.roll, profile: structuredClone(draft.profile), locked: ordered(locked ? [...draft.locked, parameter] : draft.locked.filter(item => item !== parameter)) };
	return { ...next, profile: suggest(next.seed, next.roll, env, next.profile.population, lorePopulation, next, 'areaKm2') };
}

/** Aggregate estimates of an accepted profile. Counts and shares only: a district has a population and no inhabitants, a
 * building function a number of buildings and no occupants. Statistics do not depend on what the map draws. */
export interface CityStatistics {
	population: number; households: number; householdSize: number; /** Housing units, and the people they hold. */ dwellings: number; housingCapacity: number; builtUpKm2: number; /** People per square kilometre of built-up ground. */ density: number;
	/** Functional districts the City is estimated to have, before any is drawn. Their populations sum to the City's. */
	districts: { id: string; role: CityDistrictRole; population: number; households: number; prosperity: CityProfile['prosperity'] }[];
	workforce: number; /** Workers by broad occupation; they sum to the workforce. */ occupations: Record<CityOccupation, number>; industries: { id: CityIndustry; workers: number }[];
	requirements: { commercial: { markets: number; shops: number; workshops: number; warehouses: number; inns: number }; civic: { halls: number; courts: number; schools: number; granaries: number; wells: number };
		religious: { shrines: number; temples: number; monasteries: number }; military: { garrison: number; barracks: number; strongholds: number; gates: number; towers: number } };
	/** Grain equivalent a year, the farmland that grows it, and how much of it the City's own countryside supplies. */
	food: { grainTonnes: number; farmlandKm2: number; localShare: number; importTonnes: number; surplusTonnes: number };
	/** Estimated buildings by function. */ buildings: Record<CityBuildingFunction, number>;
}
export const CITY_DISTRICT_ROLES = ['market', 'harbour', 'citadel', 'temple', 'civic', 'merchant', 'garrison', 'craft', 'residential', 'poor', 'suburb'] as const;
export type CityDistrictRole = typeof CITY_DISTRICT_ROLES[number];
export const CITY_OCCUPATIONS = ['agriculture', 'crafts', 'trade', 'labour', 'services', 'administration', 'clergy', 'military'] as const;
export type CityOccupation = typeof CITY_OCCUPATIONS[number];
export const CITY_BUILDING_FUNCTIONS = ['residential', 'workshop', 'shop', 'market', 'warehouse', 'inn', 'civic', 'religious', 'military'] as const;
export type CityBuildingFunction = typeof CITY_BUILDING_FUNCTIONS[number];
/** Whole numbers in the proportions of `weights` that sum to `total` exactly. */
export function apportion(total: number, weights: readonly number[]): number[] {
	const sum = weights.reduce((a, w) => a + Math.max(0, w), 0); if (!weights.length) return [];
	if (!(sum > 0) || total <= 0) return weights.map((_, i) => i === 0 ? Math.max(0, total) : 0);
	const exact = weights.map(w => Math.max(0, w) / sum * total), out = exact.map(Math.floor); let left = total - out.reduce((a, v) => a + v, 0);
	for (const i of exact.map((v, k) => [v - Math.floor(v), k] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(item => item[1])) { if (left <= 0) break; out[i]!++; left--; }
	return out;
}
/** What the statistics consume of a profile. Layout decisions (growth, regularity, centres, rural roads, hamlets) and the
 * suggested density are not among them: changing one never makes accepted statistics stale. */
const STATISTICS_INPUTS: readonly CityParameter[] = ['areaKm2', 'character', 'prosperity', 'industries', 'trade', 'food', 'pressure', 'wealth', 'civic', 'religious', 'military', 'fortifications', 'walls', 'pattern', 'districtDensity', 'suburbs', 'farmland'];
/** The dependency key of accepted statistics: the ruleset, the settlement's own seed, the population they are for, the
 * profile values they read and the readings of the ground they read. Equal keys mean equal statistics. */
export function settlementKey(seed: string, profile: CityProfile, population: number, env: CityEnvironment): string {
	return JSON.stringify(['city-settlement', CITY_RULESET, seed, population, STATISTICS_INPUTS.map(parameter => profile[parameter]), [env.coast, env.lake, env.river, env.relief, env.temperature, env.moisture, env.roads]]);
}
/** Plausible ranges and weighted distributions. Each quantity varies on its own named stream of the seed, so one changed
 * input moves what depends on it and leaves every other estimate where it was. */
export function cityStatistics(seed: string, profile: CityProfile, population: number, env: CityEnvironment): CityStatistics {
	const n = Math.max(0, Math.round(population)), v = profile, stream = (name: string) => random(`${seed}:city-statistics-${CITY_RULESET}:${name}`), vary = (name: string, low: number, high: number) => low + (high - low) * stream(name)();
	const P = level(v, 'prosperity'), T = level(v, 'trade'), C = level(v, 'civic'), R = level(v, 'religious'), M = level(v, 'military'), W = level(v, 'walls'), F = level(v, 'fortifications');
	const householdSize = Math.round(vary('household', 4.2, 5.2) * 10) / 10, households = n ? Math.max(1, Math.round(n / householdSize)) : 0;
	// A shrinking place has empty houses; a booming one more households than homes.
	const dwellings = households ? Math.max(1, Math.round(households * (1 + [.12, .05, .02, -.03][level(v, 'pressure')]! + vary('vacancy', -.01, .01)))) : 0;
	const workforce = Math.round(n * vary('workforce', .42, .5));
	const share: Record<CityOccupation, number> = { agriculture: Math.max(.03, .12 + level(v, 'farmland') * .06 + (v.character === 'agricultural' ? .18 : 0) - Math.max(0, scale(n)) * .04), crafts: .2 + (v.character === 'industrial' ? .1 : 0),
		trade: .1 + T * .03 + (v.character === 'trading' ? .06 : 0), labour: .16, services: .14 + P * .015, administration: .02 + C * .012 + (v.character === 'administrative' ? .03 : 0),
		clergy: .015 + R * .01 + (v.character === 'religious' ? .03 : 0), military: .01 + M * .012 + (v.character === 'military' ? .04 : 0) };
	const workers = apportion(workforce, CITY_OCCUPATIONS.map(key => share[key] * vary(`occupation:${key}`, .9, 1.1)));
	const occupations = Object.fromEntries(CITY_OCCUPATIONS.map((key, i) => [key, workers[i]!])) as Record<CityOccupation, number>;
	const employed = apportion(Math.round((occupations.crafts + occupations.agriculture + occupations.trade) * vary('industry', .35, .5)), v.industries.map((id, i) => [3, 2, 1.3][i]! * vary(`industry:${id}`, .85, 1.15)));
	// Districts: the pattern names the core, and what the City is weighs the rest. Roles a City has one of are used once.
	const count = n ? Math.min(12, Math.max(1, Math.round(1 + Math.log2(Math.max(1, n / 2500))))) : 0, roles: CityDistrictRole[] = [], next = stream('districts');
	const core: CityDistrictRole = v.pattern === 'waterfront' ? 'harbour' : v.pattern === 'fortress' ? 'citadel' : v.pattern === 'institutional' ? R > C ? 'temple' : 'civic' : 'market';
	const offered: Record<CityDistrictRole, number> = { market: 2, harbour: navigable(env) ? 2 : 0, citadel: F >= 2 ? 1.5 : 0, temple: R >= 1 ? 1 + R * .5 : 0, civic: C >= 1 ? 1 + C * .5 : 0, merchant: T >= 1 ? 1 + T * .6 : 0, garrison: M >= 2 ? 1.2 : 0,
		craft: 1.5, residential: 3, poor: level(v, 'wealth') >= 2 || P === 0 ? 1.5 : 0, suburb: level(v, 'suburbs') >= 1 && v.walls !== 'enclosing' ? 1.5 : 0 };
	if (count) roles.push(core);
	while (roles.length < count) roles.push(CITY_DISTRICT_ROLES[pick(next, CITY_DISTRICT_ROLES.map(role => role !== 'residential' && role !== 'craft' && roles.includes(role) ? 0 : offered[role]))]!);
	const weight: Record<CityDistrictRole, number> = { market: .9, harbour: .8, citadel: .3, temple: .5, civic: .5, merchant: .7, garrison: .4, craft: 1, residential: 1.2, poor: 1.4, suburb: .9 };
	const standing: Record<CityDistrictRole, number> = { market: .5, harbour: 0, citadel: 1, temple: 0, civic: 1, merchant: 1, garrison: 0, craft: 0, residential: 0, poor: -2, suburb: -1 };
	const people = apportion(n, roles.map((role, i) => weight[role] * vary(`district:${i}`, .8, 1.2))), homes = apportion(households, people);
	const districts = roles.map((role, i) => ({ id: `district-${i + 1}`, role, population: people[i]!, households: homes[i]!, prosperity: CITY_CHOICES.prosperity[Math.min(3, Math.max(0, Math.round(P + standing[role] + vary(`standing:${i}`, -.4, .4))))]! }));
	const trading = 1 + T * .35, sacred = .6 + R * .4, governed = .6 + C * .4, some = n ? 1 : 0, perimeterKm = 2 * Math.sqrt(Math.PI * v.areaKm2);
	const requirements: CityStatistics['requirements'] = {
		commercial: { markets: some * Math.max(1, Math.round(n / 9000 * trading)), shops: Math.round(n / (150 - P * 20) * (1 + T * .1)), workshops: Math.round(occupations.crafts / vary('workshop', 3.5, 5)),
			warehouses: Math.round(n / 3000 * trading * (v.industries.includes('shipping') ? 1.5 : 1)), inns: n >= 300 ? Math.max(1, Math.round(n / 2200 * trading)) : 0 },
		civic: { halls: some * (Math.max(1, Math.round(n / 30000 * governed)) + (C >= 3 ? 1 : 0)), courts: some * (Math.round(n / 25000 * governed) + (C >= 2 ? 1 : 0)), schools: Math.round(n / 15000 * governed * (v.industries.includes('learning') ? 2 : 1)),
			granaries: some * Math.max(1, Math.round(n / 8000)), wells: Math.round(n / 300) },
		religious: { shrines: Math.round(n / 800 * sacred), temples: some * (Math.round(n / 6000 * sacred) + (R >= 1 ? 1 : 0)), monasteries: some * (R >= 2 ? Math.max(1, Math.round(n / 40000 * sacred)) : 0) },
		military: { garrison: occupations.military, barracks: Math.ceil(occupations.military / 200), strongholds: some * (F >= 3 ? 2 : F >= 2 ? 1 : 0), gates: some * (W ? Math.max(2, Math.min(8, env.roads + (W >= 2 ? 2 : 0))) : 0),
			towers: some * Math.round(perimeterKm / .15 * [0, .5, 1, 1.6, 1.2][W]!) },
	};
	// About a quarter of a tonne of grain a head a year, on ground that yields more where it is fertile, a third of it fallow.
	const grainTonnes = Math.round(n * .25), farmlandKm2 = Math.round(grainTonnes / (35 + 45 * fertile(env)) * 1.5 * 10) / 10, kind = level(v, 'food');
	const localShare = kind === 0 ? 1 : Math.round(Math.min(1, Math.max(0, [1, .95, .6, .25][kind]! + vary('food', -.05, .05))) * 100) / 100;
	const food = { grainTonnes, farmlandKm2, localShare, importTonnes: Math.round(grainTonnes * (1 - localShare)), surplusTonnes: kind === 0 ? Math.round(grainTonnes * vary('surplus', .1, .3)) : 0 };
	const { commercial, civic, religious, military } = requirements;
	const buildings: Record<CityBuildingFunction, number> = { residential: Math.ceil(dwellings / [1.1, 1.6, 2.6][level(v, 'districtDensity')]!), workshop: commercial.workshops, shop: commercial.shops, market: commercial.markets, warehouse: commercial.warehouses, inn: commercial.inns,
		civic: civic.halls + civic.courts + civic.schools + civic.granaries, religious: religious.shrines + religious.temples + religious.monasteries, military: military.barracks + military.strongholds };
	return { population: n, households, householdSize, dwellings, housingCapacity: Math.round(dwellings * householdSize), builtUpKm2: v.areaKm2, density: Math.round(n / v.areaKm2), districts, workforce, occupations,
		industries: v.industries.map((id, i) => ({ id, workers: employed[i]! })), requirements, food, buildings };
}

/** The accepted profile of a City map with its statistics, held by `generator.v2.settlement`. `seed` is the settlement's
 * own: a new map seed regenerates ground and leaves accepted demographics as they are. `key` is `settlementKey` of what
 * `statistics` were derived from, so a later change of Lore Population or of the accepted ground is seen by comparison and
 * shown for review; nothing is recomputed, repaired or migrated on open. */
export interface CitySettlement extends CityProfileDraft { version: 1; ruleset: 1; key: string; statistics: CityStatistics; }
/** A draft accepted for this ground and population: the one place a settlement record is made. */
export function acceptSettlement(draft: CityProfileDraft, env: CityEnvironment, lorePopulation?: number): CitySettlement {
	validateProfile(draft.profile); const population = effectivePopulation(draft.profile, lorePopulation);
	return { version: 1, ruleset: CITY_RULESET, seed: draft.seed, roll: draft.roll, profile: structuredClone(draft.profile), locked: ordered(draft.locked), key: settlementKey(draft.seed, draft.profile, population, env), statistics: cityStatistics(draft.seed, draft.profile, population, env) };
}
/** The settlement a new City map begins with: the first suggestion for its ground, accepted as it is and free to edit. */
export function initialSettlement(seed: string, doc: Pick<MapDocument, 'generator' | 'layers'>, provisional: number, lorePopulation?: number): CitySettlement {
	const env = cityEnvironment(doc), capabilities = cityCapabilities({});
	// Keep the accepted initial recommendation and its downstream density/area
	// draws stable. The editor offers every implemented option for explicit review.
	const profile = suggest(seed, 0, env, provisional, lorePopulation, undefined, undefined, (key, value) => !capabilities.optionIssue(key, value) && (key!=='pattern'||value==='market') && (key!=='centres'||value==='one') && (key!=='walls'||value==='none'||value==='full'));
	return acceptSettlement({ seed, roll: 0, profile, locked: [] }, env, lorePopulation);
}
export interface SettlementReview { /** `none`: the map has no accepted profile yet. `review`: its statistics were derived from other inputs than it has now. */ state: 'none' | 'current' | 'review'; population: number; /** The population is Lore's. */ explicit: boolean; reasons: string[]; }
/** Whether a City map's accepted statistics still stand for its population and ground. Derived by comparison, never stored. */
export function settlementReview(doc: Pick<MapDocument, 'generator' | 'layers'>, lorePopulation?: number): SettlementReview {
	const held = doc.generator.v2?.settlement, fromLore = explicit(lorePopulation);
	if (!held) return { state: 'none', population: fromLore ? lorePopulation : 0, explicit: fromLore, reasons: [] };
	const population = effectivePopulation(held.profile, lorePopulation), reasons: string[] = [];
	if (held.statistics.population !== population) reasons.push(`The population is now ${population.toLocaleString()}${fromLore ? ', from the City’s Location note' : ''}; the accepted statistics are for ${held.statistics.population.toLocaleString()}.`);
	else if (held.key !== settlementKey(held.seed, held.profile, population, cityEnvironment(doc))) reasons.push('The ground the accepted statistics were derived from has changed.');
	return { state: reasons.length ? 'review' : 'current', population, explicit: fromLore, reasons };
}

/** Significant institutions a City's urban geometry places, each a count: the accepted requirements, bounded to what a map
 * keeps as individual structures. `dock` is how many the City would have where it stands on navigable water. */
export const CITY_INSTITUTIONS = ['market', 'hall', 'temple', 'monastery', 'stronghold', 'barracks', 'dock'] as const;
export type CityInstitution = typeof CITY_INSTITUTIONS[number];
export function institutionDemand(statistics: CityStatistics): Record<CityInstitution, number> {
	const { commercial, civic, religious, military } = statistics.requirements;
	return { market: Math.min(4, commercial.markets), hall: Math.min(3, civic.halls), temple: Math.min(6, religious.temples), monastery: Math.min(2, religious.monasteries), stronghold: Math.min(2, military.strongholds),
		barracks: Math.min(3, military.barracks), dock: statistics.population ? Math.min(4, Math.max(1, Math.round(commercial.warehouses / 8))) : 0 };
}
/** Urban layout dependency inputs. Age allocates historical development; pressure redistributes later expansion/infill;
 * suburbs shape the periphery; district density controls grain; growth surveys actual grown quarters; pattern organizes
 * their foundation. Regularity orders unsurveyed streets. Fortifications set towers, the glacis and intramural grain;
 * Character gives the layout gentle hints. Accepted statistical dependencies stay independent. */
/** `coreShape` joins these through `urbanInputs` only where a profile names an outline, so a City without one keeps its key. */
export const URBAN_INPUTS: readonly CityParameter[] = ['pattern', 'centres', 'regularity', 'districtDensity', 'walls', 'suburbs', 'pressure', 'growth', 'age', 'fortifications', 'character'];
/** The revision of the shared Lab engine's layout rules. Raising it makes every City's urban layer stale, so a layout made
 * by an earlier engine is regenerated rather than kept as if it were current. */
export const CITY_ENGINE_REVISION = 'parameters-1';
/** What the stored countryside consumes of a profile (Stage 4.5, Batch D): how much is cultivated and how it is settled and
 * reached, and what the hinterland's demand reads beyond the statistics (`hinterlandDemand`): prosperity for gardens and
 * fuel, the industries for pasture and fuel. `fieldSystem` is read through `fieldSystemOf`, so a profile without one keys
 * as `automatic` does. */
export const COUNTRYSIDE_INPUTS: readonly CityParameter[] = ['farmland', 'ruralRoads', 'hamlets', 'prosperity', 'industries'];
/** The part of an accepted settlement the City map's `urban` layer key holds (`v2LayerKey`): the layout decisions, the
 * built-up area, the districts to be drawn with their roles and populations, the institutions to be placed, and what the
 * countryside stored with the streets is decided from: its choices, and the people and food figures its zones are
 * proportioned by. An accept that changes none of these leaves the generated layer current; one that does makes it stale,
 * and nothing is generated until the author regenerates it. */
export function urbanInputs(settlement: CitySettlement): unknown[] {
	const statistics = settlement.statistics, demand = institutionDemand(statistics), food = statistics.food;
	const inputs: unknown[] = [settlement.ruleset, URBAN_INPUTS.map(parameter => settlement.profile[parameter]), statistics.builtUpKm2, statistics.districts.map(district => [district.id, district.role, district.population]), CITY_INSTITUTIONS.map(kind => demand[kind]),
		[COUNTRYSIDE_INPUTS.map(parameter => settlement.profile[parameter]), fieldSystemOf(settlement.profile), statistics.population, food.grainTonnes, food.localShare, food.surplusTonnes]];
	inputs.push(['city-engine', CITY_ENGINE_REVISION]);
	if (coreShapeOf(settlement.profile) !== 'automatic') inputs.push(['core-shape', coreShapeOf(settlement.profile)]);
	return inputs;
}

/** What a City's streets were laid out for, read back from the inputs their key holds, or null where they say nothing of it. */
export function urbanNeed(inputs: unknown): { population: number; builtUpKm2: number; suburbs?: CityProfile['suburbs']; farmland?: CityProfile['farmland']; hamlets?: CityProfile['hamlets'] } | null {
	if (!Array.isArray(inputs) || !Array.isArray(inputs[1]) || typeof inputs[2] !== 'number' || !Array.isArray(inputs[5]) || !Array.isArray(inputs[5][0]) || typeof inputs[5][2] !== 'number') return null;
	const own = inputs[1] as unknown[], around = inputs[5][0] as unknown[];
	return { population: inputs[5][2], builtUpKm2: inputs[2], suburbs: own[URBAN_INPUTS.indexOf('suburbs')] as CityProfile['suburbs'], farmland: around[COUNTRYSIDE_INPUTS.indexOf('farmland')] as CityProfile['farmland'], hamlets: around[COUNTRYSIDE_INPUTS.indexOf('hamlets')] as CityProfile['hamlets'] };
}

function object(v: unknown): v is Record<string, unknown> { return !!v && typeof v === 'object' && !Array.isArray(v); }
function fail(message: string): never { throw new Error(`Map needs repair: City profile ${message}`); }
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
/** Exactly these fields, each valid: an unknown field is refused, so a settlement can hold nothing but its aggregates. */
function fields(value: unknown, checks: Record<string, (v: unknown) => boolean>, name: string): void {
	const keys = Object.keys(checks);
	if (!object(value) || Object.keys(value).length !== keys.length || keys.some(key => !(key in value) || !checks[key]!(value[key]))) fail(`has an unsupported ${name}.`);
}
const counts = (keys: readonly string[], name: string) => (v: unknown): boolean => { fields(v, Object.fromEntries(keys.map(key => [key, whole])), name); return true; };
/** Strict: every parameter present and one of its choices or within its limits. Nothing is clamped or defaulted. `fieldSystem`,
 * `coreShape` and `theme` alone may be absent, as they are on every profile accepted before they existed; present, each is one of its choices like any other. */
export function validateProfile(value: unknown): asserts value is CityProfile {
	const required = CITY_PARAMETERS.filter(parameter => !OPTIONAL_CITY_PARAMETERS.includes(parameter));
	if (!object(value) || Object.keys(value).length !== required.length + OPTIONAL_CITY_PARAMETERS.filter(parameter => parameter in value).length || required.some(parameter => !(parameter in value))) fail('has an unsupported set of parameters.');
	for (const [parameter, choices] of Object.entries(CITY_CHOICES)) if ((!OPTIONAL_CITY_PARAMETERS.includes(parameter as CityParameter) || parameter in value) && !(choices as readonly unknown[]).includes(value[parameter])) fail(`has an unsupported ${parameter}.`);
	if (!whole(value.population) || value.population < CITY_LIMITS.population.min || value.population > CITY_LIMITS.population.max) fail(`population must be a whole number from ${CITY_LIMITS.population.min} to ${CITY_LIMITS.population.max.toLocaleString()}.`);
	if (!amount(value.density) || value.density < CITY_LIMITS.density.min || value.density > CITY_LIMITS.density.max) fail(`density must be ${CITY_LIMITS.density.min.toLocaleString()}–${CITY_LIMITS.density.max.toLocaleString()} people per km².`);
	if (!amount(value.areaKm2) || value.areaKm2 < CITY_LIMITS.areaKm2.min || value.areaKm2 > CITY_LIMITS.areaKm2.max) fail(`built-up area must be ${CITY_LIMITS.areaKm2.min}–${CITY_LIMITS.areaKm2.max.toLocaleString()} km².`);
	const industries = value.industries;
	if (!Array.isArray(industries) || industries.length < 1 || industries.length > 3 || new Set(industries).size !== industries.length || industries.some(industry => !(CITY_INDUSTRIES as readonly unknown[]).includes(industry))) fail('needs one to three different major industries.');
}
/** Strict load boundary of `generator.v2.settlement`. Shape only: whether the statistics still stand is `settlementReview`'s to say. */
export function validateSettlement(value: unknown): asserts value is CitySettlement {
	if (!object(value) || Object.keys(value).some(key => !['version', 'ruleset', 'seed', 'roll', 'profile', 'locked', 'key', 'statistics'].includes(key)) || value.version !== 1 || value.ruleset !== CITY_RULESET
		|| typeof value.seed !== 'string' || !value.seed || !whole(value.roll) || typeof value.key !== 'string' || !value.key) fail('has an unsupported shape.');
	validateProfile(value.profile);
	const locked = value.locked;
	if (!Array.isArray(locked) || JSON.stringify(locked) !== JSON.stringify(CITY_PARAMETERS.filter(parameter => parameter !== 'theme' && locked.includes(parameter)))) fail('has invalid locks.');
	const prosperity = CITY_CHOICES.prosperity as readonly unknown[], listed = (v: unknown, check: (item: unknown) => void): boolean => { if (!Array.isArray(v) || v.length > 64) return false; v.forEach(check); return true; };
	fields(value.statistics, {
		population: whole, households: whole, householdSize: amount, dwellings: whole, housingCapacity: whole, builtUpKm2: amount, density: whole, workforce: whole,
		districts: v => listed(v, item => fields(item, { id: id => typeof id === 'string' && /^district-[1-9]\d*$/u.test(id), role: role => (CITY_DISTRICT_ROLES as readonly unknown[]).includes(role), population: whole, households: whole, prosperity: p => prosperity.includes(p) }, 'district')),
		occupations: counts(CITY_OCCUPATIONS, 'set of occupations'), industries: v => listed(v, item => fields(item, { id: id => (CITY_INDUSTRIES as readonly unknown[]).includes(id), workers: whole }, 'industry')),
		requirements: v => { fields(v, { commercial: counts(['markets', 'shops', 'workshops', 'warehouses', 'inns'], 'commercial requirement'), civic: counts(['halls', 'courts', 'schools', 'granaries', 'wells'], 'civic requirement'),
			religious: counts(['shrines', 'temples', 'monasteries'], 'religious requirement'), military: counts(['garrison', 'barracks', 'strongholds', 'gates', 'towers'], 'military requirement') }, 'set of requirements'); return true; },
		food: v => { fields(v, { grainTonnes: whole, farmlandKm2: amount, localShare: share => amount(share) && share <= 1, importTonnes: whole, surplusTonnes: whole }, 'food estimate'); return true; },
		buildings: counts(CITY_BUILDING_FUNCTIONS, 'set of building functions'),
	}, 'set of statistics');
}
