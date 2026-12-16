import { DEFAULT_CITY_RECIPE, normalizeCityRecipe, type CityRecipe } from './maps-v2-recipe';

/** The compact terrain recipe of a standalone City or Village map (Step 7A): a few plain choices over the shared recipe
 * fields, plus what only `CityRecipe.local` holds. Each choice writes exact recipe values and is read back from them, so the
 * recipe stays the one authority; values edited elsewhere read as the nearest choice and are kept until this choice changes. */
export type TerrainChoice = 'landform' | 'relief' | 'cover' | 'water' | 'lake' | 'flow';
export interface TerrainRow { key: TerrainChoice; label: string; help: string; options: readonly { value: string; label: string }[]; value: string; }

const RELIEF = { flat: { ruggedness: .05, mountainCoverage: 0, ranges: 0 }, rolling: { ruggedness: .3, mountainCoverage: .05, ranges: 0 }, hilly: { ruggedness: .6, mountainCoverage: .15, ranges: 1 }, rugged: { ruggedness: .9, mountainCoverage: .3, ranges: 1 } } as const;
const COVER = { balanced: .5, grassland: .25, forest: .85, desert: .05, tundra: .3 } as const;
/** Compass bearings of the frame, as `StandaloneTerrain.flow` and `coastDirection` read them: 0 east, 90 south. */
const BEARINGS = [['north', 270], ['north-east', 315], ['east', 0], ['south-east', 45], ['south', 90], ['south-west', 135], ['west', 180], ['north-west', 225]] as const;
const words = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/-/gu, ' ');
const nearestBearing = (degrees: number) => BEARINGS.reduce((best, item) => Math.abs(((item[1] - degrees + 540) % 360) - 180) < Math.abs(((best[1] - degrees + 540) % 360) - 180) ? item : best)[0];

/** A new standalone settlement's recipe: inland, rolling, balanced cover, a few streams and no lake, water running where the ground leads. */
export function standaloneRecipe(): CityRecipe {
	return normalizeCityRecipe({ ...structuredClone(DEFAULT_CITY_RECIPE), local: { river: false },
		constraints: { landform: 'landlocked', mountainRanges: { min: 0, max: 0 }, rivers: { min: 1, max: 2 }, lakes: { min: 0, max: 0 } },
		preferences: { ...DEFAULT_CITY_RECIPE.preferences, ruggedness: RELIEF.rolling.ruggedness, mountainCoverage: RELIEF.rolling.mountainCoverage } });
}
export function standaloneTerrainRows(recipe: CityRecipe): TerrainRow[] {
	const c = recipe.constraints, p = recipe.preferences, coast = c.landform === 'coastal', local = recipe.local ?? { river: false };
	const relief = p.ruggedness < .18 ? 'flat' : p.ruggedness < .45 ? 'rolling' : p.ruggedness < .75 ? 'hilly' : 'rugged';
	const flow = coast ? nearestBearing((p.coastDirection + 180) % 360) : local.flow === undefined ? 'automatic' : nearestBearing(local.flow);
	return [
		{ key: 'landform', label: 'Landform', help: 'Inland ground, a coast along one side of the map, or an island the map surrounds with sea.', value: c.landform === 'landlocked' ? 'inland' : coast ? 'coast' : 'island',
			options: [{ value: 'inland', label: 'Inland' }, { value: 'coast', label: 'Coast' }, { value: 'island', label: 'Island' }] },
		{ key: 'relief', label: 'Relief', help: 'How much the ground rises and falls across the map, from a level plain to rugged hill country. Steeper ground is built on last.', value: relief,
			options: Object.keys(RELIEF).map(value => ({ value, label: words(value) })) },
		{ key: 'cover', label: 'Ground cover', help: 'The climate and vegetation the ground leans toward: fields and woods in balance, open grassland, forest, dry desert or cold tundra.', value: p.biome,
			options: Object.keys(COVER).map(value => ({ value, label: words(value) })) },
		{ key: 'water', label: 'Watercourses', help: 'None, a few streams where the ground drains, or one river carved across the map, which drainage then follows. A river is the settlement’s own; it comes from no other map.', value: local.river ? 'river' : c.rivers.max ? 'streams' : 'none',
			options: [{ value: 'none', label: 'None' }, { value: 'streams', label: 'Streams' }, { value: 'river', label: 'River' }] },
		{ key: 'lake', label: 'Lake', help: 'Whether the ground holds one lake of its own, where its relief leaves a basin.', value: c.lakes.max ? 'one' : 'none',
			options: [{ value: 'none', label: 'None' }, { value: 'one', label: 'One lake' }] },
		{ key: 'flow', label: coast ? 'Sea lies to the' : 'Water flows toward', help: coast ? 'The side of the map the sea lies on. Rivers and streams run down to it.' : c.landform === 'island' ? 'The way a river runs to the sea from the middle of the island. Automatic lets the ground decide; streams run to every shore.' : 'The way the ground falls and water runs across the map. Automatic lets the ground decide.', value: flow,
			options: [...(coast ? [] : [{ value: 'automatic', label: 'Automatic' }]), ...BEARINGS.map(([value]) => ({ value, label: words(value) }))] },
	];
}
/** The recipe with one choice applied. Strictly normalized: an unsupported combination is refused, never repaired. */
export function applyStandaloneTerrain(recipe: CityRecipe, key: TerrainChoice, value: string): CityRecipe {
	const next = structuredClone(recipe), c = next.constraints, p = next.preferences, local = next.local = { ...(next.local ?? { river: false }) };
	const bearing = BEARINGS.find(item => item[0] === value)?.[1];
	if (key === 'landform') {
		const was = c.landform, flow = was === 'coastal' ? (p.coastDirection + 180) % 360 : local.flow;
		c.landform = value === 'coast' ? 'coastal' : value === 'island' ? 'island' : 'landlocked';
		// A coast's water runs to its sea: the bearing becomes the sea's side, and back again.
		if (c.landform === 'coastal') { if (flow !== undefined) p.coastDirection = (flow + 180) % 360; delete local.flow; }
		else if (was === 'coastal' && flow !== undefined) local.flow = flow;
	} else if (key === 'relief') { const r = RELIEF[value as keyof typeof RELIEF]; if (!r) throw new Error('Choose a supported relief.'); p.ruggedness = r.ruggedness; p.mountainCoverage = r.mountainCoverage; c.mountainRanges = { min: r.ranges, max: r.ranges }; }
	else if (key === 'cover') { const forest = COVER[value as keyof typeof COVER]; if (forest === undefined) throw new Error('Choose a supported ground cover.'); p.biome = value as CityRecipe['preferences']['biome']; p.forest = forest; }
	else if (key === 'water') { local.river = value === 'river'; c.rivers = value === 'none' ? { min: 0, max: 0 } : value === 'river' ? { min: 0, max: 2 } : { min: 1, max: 2 }; }
	else if (key === 'lake') c.lakes = value === 'one' ? { min: 1, max: 1 } : { min: 0, max: 0 };
	else if (c.landform === 'coastal') { if (bearing === undefined) throw new Error('Choose the side the sea lies on.'); p.coastDirection = (bearing + 180) % 360; }
	else if (bearing === undefined) delete local.flow; else local.flow = bearing;
	return normalizeCityRecipe(next);
}

export interface StandaloneTerrainReview {
	title: string; kind: 'City' | 'Village'; recipe: CityRecipe;
	/** The frame this recipe gives, and why it cannot be generated, where it cannot. */ assess: (recipe: CityRecipe) => { frameKm: readonly [number, number]; issue: string };
	/** A City chooses whether its frame holds its countryside; a Village's follows its Surroundings parameter. */ surroundings?: boolean;
}
