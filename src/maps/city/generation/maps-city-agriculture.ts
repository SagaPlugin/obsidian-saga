import { fertile, fieldSystemOf, type CityEnvironment, type CityFieldSystem, type CityProfile, type CityStatistics } from '../maps-city-profile';

/** What a City's countryside must supply (Stage 4.5, Batch C): the agricultural hinterland of an accepted settlement, by use.
 *
 * It is **derived, never stored**: a pure function of the accepted statistics, the profile and the coarse readings of the
 * ground, with no draw of its own, so the same accepted settlement always has the same hinterland and no settlement goes
 * stale for it. The accepted `food` statistics stay the authority for grain and farmland: this only restates them by use
 * and adds what they do not hold (pasture, woodland, gardens, waste). Every figure is an aggregate.
 *
 * `AGRICULTURE` is the one table of ranges. They are premodern European and Mediterranean orders of magnitude, checked
 * against published figures where those could be found (Agricultural range provenance in MAPS_TESTING_AND_ACCEPTANCE.md lists the
 * sources and what stayed unverified), and every derived figure lies inside its range. */
export const AGRICULTURE = {
	/** Grain equivalent a head a year, kilograms. Bare subsistence baskets hold about 170 to 195 kg; a diet of mostly bread rises toward 300. */
	grainKg: [170, 300],
	/** Grain harvested per hectare sown, net of seed, tonnes. Medieval English wheat ran near 0.55 net (about 0.75 gross); poor ground falls toward 0.3, irrigated ground reaches above 1. */
	netYield: [.3, 1.2],
	/** Share of the arable that lies fallow each year: none where water and manure allow, a third in three fields, a half in two. */
	fallow: [0, .5],
	/** Meadow and pasture per hectare of arable. */
	pasture: [.3, 1.5],
	/** Managed woodland a head for fuel and timber, hectares. London about 1300 burned roughly 1.4 to 1.8 tonnes of wood a head. */
	woodlandHa: [.2, .8],
	/** Gardens and orchards a head near the City, square metres. */
	gardenM2: [20, 80],
	/** Share of a hinterland that is none of these: roads, water, settlement, rock and rough ground. */
	waste: [.08, .2],
} as const;
/** How arable is laid out, without the profile's `automatic`: what a zone of fields actually has. */
export type FieldSystem = Exclude<CityFieldSystem, 'automatic'>;
export const FIELD_SYSTEMS: readonly FieldSystem[] = ['open', 'enclosed', 'irrigated', 'terraced'];
/** The share of each system's arable that lies fallow: three fields on temperate ground and two where summers are dry,
 * convertible closes, watered plots that rest little, and terraces between the two. */
export function fallowShare(system: FieldSystem, env: Pick<CityEnvironment, 'temperature' | 'moisture'>): number {
	return system === 'open' ? env.temperature === 'hot' || env.moisture === 'arid' ? .5 : 1 / 3 : system === 'enclosed' ? .25 : system === 'irrigated' ? .1 : .3;
}
const within = (value: number, range: readonly [number, number]) => Math.min(range[1], Math.max(range[0], value));
const water = (env: Pick<CityEnvironment, 'river' | 'lake'>) => env.river !== 'none' || env.lake;
const steep = (env: Pick<CityEnvironment, 'relief'>) => env.relief === 'hilly' || env.relief === 'mountain';
/** The system most of a City's arable has, from the coarse readings: the named one where the ground can take it at all
 * (irrigation needs water, terraces a slope), otherwise what climate, relief, age and settlement pattern give. One
 * countryside may still mix systems zone by zone (`maps-city-countryside.ts`); this is the one its demand is reckoned by. */
export function dominantFieldSystem(profile: Pick<CityProfile, 'fieldSystem' | 'age' | 'hamlets' | 'industries'>, env: CityEnvironment): FieldSystem {
	const asked = fieldSystemOf(profile);
	if (asked === 'open' || asked === 'enclosed' || asked === 'irrigated' && water(env) || asked === 'terraced' && steep(env)) return asked;
	if (env.moisture === 'arid' && water(env)) return 'irrigated';
	if (env.relief === 'mountain') return 'terraced';
	// Open fields belong to old, nucleated settlement on temperate ground that is not broken; closes to everything else.
	return env.temperature === 'temperate' && !steep(env) && env.moisture !== 'wet' && !(profile.age === 'young' && profile.hamlets !== 'many') && profile.industries[0] !== 'livestock' ? 'open' : 'enclosed';
}
export const LAND_USES = ['gardens', 'arable', 'pasture', 'woodland', 'waste'] as const;
export type LandUse = typeof LAND_USES[number];
/** The hinterland of a settlement. `km2` is the land each use takes of what the City's own countryside supplies (the
 * accepted `localShare` of its grain, and all of its fuel, pasture and gardens, which do not travel); `pasture` is meadow
 * and pasture together. `radiusKm` is the circle that much land would fill around the City at the land share of its ground. */
export interface HinterlandDemand {
	grainKg: number; netYield: number; system: FieldSystem; fallow: number; pasturePerArable: number; woodlandHa: number; gardenM2: number; waste: number;
	km2: Record<LandUse, number>; totalKm2: number; radiusKm: number;
}
const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
export function hinterlandDemand(statistics: Pick<CityStatistics, 'population' | 'food'>, profile: Pick<CityProfile, 'fieldSystem' | 'age' | 'hamlets' | 'industries' | 'prosperity'>, env: CityEnvironment): HinterlandDemand {
	const n = statistics.population, food = statistics.food, system = dominantFieldSystem(profile, env), fallow = within(fallowShare(system, env), AGRICULTURE.fallow);
	const grainKg = within(n > 0 ? food.grainTonnes * 1000 / n : 250, AGRICULTURE.grainKg);
	// The yield the accepted farmland was reckoned at (`cityStatistics`), a third more where the arable is watered.
	const netYield = within((.35 + .45 * fertile(env)) * (system === 'irrigated' ? 1.3 : 1), AGRICULTURE.netYield);
	const pasturePerArable = within((env.temperature === 'cold' ? 1.1 : env.temperature === 'hot' ? .45 : .6) + (env.moisture === 'wet' ? .2 : env.moisture === 'arid' ? -.15 : 0) + (steep(env) ? .2 : 0) + (profile.industries.includes('livestock') ? .3 : 0), AGRICULTURE.pasture);
	const hungry = profile.industries.filter(industry => industry === 'metalwork' || industry === 'pottery' || industry === 'brewing' || industry === 'salt' || industry === 'mining' || industry === 'arms').length;
	const woodlandHa = within((env.temperature === 'cold' ? .6 : env.temperature === 'hot' ? .25 : .4) + hungry * .05 + (profile.prosperity === 'wealthy' ? .05 : 0), AGRICULTURE.woodlandHa);
	const gardenM2 = within({ poor: 25, modest: 40, comfortable: 55, wealthy: 75 }[profile.prosperity] + (env.temperature === 'hot' ? 5 : 0), AGRICULTURE.gardenM2);
	const waste = within({ flat: .08, rolling: .11, hilly: .15, mountain: .2 }[env.relief], AGRICULTURE.waste);
	// Tonnes over tonnes a hectare is hectares sown; a hundred of them a square kilometre.
	const arable = (food.grainTonnes * food.localShare + food.surplusTonnes) / netYield / 100 / (1 - fallow), gardens = n * gardenM2 / 1e6, pasture = arable * pasturePerArable, woodland = n * woodlandHa / 100;
	const used = gardens + arable + pasture + woodland, totalKm2 = used / (1 - waste);
	return { grainKg: round(grainKg, 1), netYield: round(netYield, 3), system, fallow: round(fallow, 3), pasturePerArable: round(pasturePerArable), woodlandHa: round(woodlandHa), gardenM2: round(gardenM2, 0), waste,
		km2: { gardens: round(gardens, 3), arable: round(arable), pasture: round(pasture), woodland: round(woodland), waste: round(totalKm2 - used) }, totalKm2: round(totalKm2), radiusKm: round(Math.sqrt(totalKm2 / (Math.PI * Math.max(.2, env.land))), 1) };
}
