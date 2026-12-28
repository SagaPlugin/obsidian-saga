import { validAreas } from './maps-v2-validation';
import type { PolygonArea } from './maps-v2-mesh';
import { contractOf, isMountainAnchor, isNaturalArea, isRouteAnchor, isSeaDepth, isSettlementAnchor, isUndrawnRiver, projectionHash } from './maps-continuity';
import { validateEdgeField, type EdgeField } from './maps-v2-edge-field';
import { BIOME_CLIMATE_REVISION, BIOME_TERRAIN_REVISION, coverRevision } from './maps-v2-climate';
import type { MapDocument, MapLayerKind, MapPoint } from '../maps-model';
import type { InheritedGeography, ProtectedGeography } from './maps-continuity';
import { urbanInputs, validateSettlement, type CitySettlement } from '../city/maps-city-profile';
import { validateVillageRecord, VILLAGE_ENGINE, type VillageRecord } from '../village/maps-village';
import { influenceKeyPart, INFLUENCE_SCALES, validateInfluence, type InfluenceDrawing } from '../influence/maps-influence';

/** `settlements` holds the generated child Locations (cities, villages, natural features, sites). It was added after
 * the six physical layers: a map made before it simply has no such layer until its locations are generated.
 * `subdivisions` holds the area topology (administrative and semantic areas, `MapAreas`), added later still: it exists
 * only once an area is drawn or divisions are generated. */
export const REGION_V2_LAYERS = ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain', 'settlements', 'subdivisions'] as const;
export const REGION_V2_PHYSICAL_LAYERS = ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain'] as const;
/** A Country V2 map has the same layers. Its areas (Regions) precede its locations, which add generated semantic areas to them. */
export const COUNTRY_V2_LAYERS = ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain', 'subdivisions', 'settlements'] as const;
/** A Continent V2 map generates in the same order: its areas (Countries and direct Regions) precede its locations. */
export const CONTINENT_V2_LAYERS = COUNTRY_V2_LAYERS;
/** And a World V2 map: its areas (Continents) precede its locations. */
export const WORLD_V2_LAYERS = COUNTRY_V2_LAYERS;
/** A City V2 map generates the six physical layers on its Region's ground. Its municipal area is an optional later layer
 * (`maps-city.ts`) and no stage of this list; it has no Locations or administrative Areas layer. */
export const CITY_V2_LAYERS = REGION_V2_PHYSICAL_LAYERS;
/** A City map with an accepted settlement that has districts also generates `urban`: streets, districts, blocks, walls and
 * institutions on that ground (`maps-city-urban.ts`), which delineates its municipal area as well. A City map without one
 * (accepted before profiles existed, or an empty place) has the six physical layers only, as it always did. */
export const CITY_V2_URBAN_LAYERS = [...REGION_V2_PHYSICAL_LAYERS, 'urban'] as const;
export function urbanised(config: Pick<GenerationV2, 'settlement'> | undefined): boolean { return !!config?.settlement?.statistics.districts.length; }
/** A Village map (`maps-village.ts`) generates the same six physical layers and then `village`: its holdings, ways, land use
 * and landmarks, laid out by the Village engine on that ground. */
export const CITY_V2_VILLAGE_LAYERS = [...REGION_V2_PHYSICAL_LAYERS, 'village'] as const;
export type V2Layer = typeof REGION_V2_LAYERS[number];
export interface CountRange { min: number; max: number; }
export const REGION_DETAILS = ['draft', 'standard', 'fine', 'high', 'ultra'] as const;
export type RegionDetail = typeof REGION_DETAILS[number];
/** Sites the hidden mesh aims for at each detail preset. */
export const DETAIL_SITES: Readonly<Record<RegionDetail, number>> = { draft: 1500, standard: 2400, fine: 5000, high: 10000, ultra: 20000 };
/** Location requests: fixed additional points, or settlement reference targets under the explicit size-aware policy. */
export interface LocationCounts { cities: number; villages: number; naturalFeatures: number; sites: number; }
/** Compatibility fallback for recipes written before Locations counts existed; never reinterpret it as new defaults. */
export const DEFAULT_LOCATION_COUNTS: LocationCounts = { cities: 2, villages: 6, naturalFeatures: 4, sites: 4 };
export const MAX_LOCATIONS = 40;
/** Generated administrative divisions of a Region map; 0 generates none. */
export const MAX_DIVISIONS = 100;
/** The fewest hidden-mesh land cells a grown Region or Country division takes, so each has a shape of its own. */
export const MIN_DIVISION_CELLS = 2;
/** How many divisions a Region or Country can grow on `freeLandCells` of land that no kept area holds. Below two cells the land is
 * still divided, a cell to a division, so a completely divided Country never leaves land over. */
export function divisionCapacity(freeLandCells: number): number { return freeLandCells >= MIN_DIVISION_CELLS ? Math.floor(freeLandCells / MIN_DIVISION_CELLS) : freeLandCells; }
export const MAX_COUNTRY_REGIONS = 1600;
export const MAX_CONTINENT_COUNTRIES = 2048;
export function maxDivisions(scale: V2Scale): number { return scale === 'country' ? MAX_COUNTRY_REGIONS : scale === 'continent' ? MAX_CONTINENT_COUNTRIES : scale === 'world' ? MAX_CONTINENTS : MAX_DIVISIONS; }
/** How much of an automatic route network a Region or Country generates. Density changes which destinations take part, how widely
 * candidate links are sought and how much redundancy is kept; it never changes the terrain costs a route is found by. */
export const ROUTE_DENSITIES = ['none', 'sparse', 'normal', 'dense'] as const;
export type RouteDensity = typeof ROUTE_DENSITIES[number];
export interface RegionRecipe {
	version: 1; scale: 'region'; /** The Region itself, the width and height of its land; `extent` is then the map frame around it, which follows from it (`frameExtent`, `PROTECTED_SHARE`). Absent: a map made before, or one whose ground
	 * its parent or an authored boundary fixes. */ size?: { widthKm: number; heightKm: number }; extent: { widthKm: number; heightKm: number }; detail: RegionDetail; locations: LocationCounts; /** Absent: no local Region divisions; size-aware Country/Continent counts. Explicit numbers always retain their meaning. */ divisions?: number;
	/** New Region/Country defaults scale settlement targets with usable physical land. Absent means the stored fixed counts. */ settlementCounts?: 'size-aware';
	/** Region/Country only. Absent, as in every new recipe and every recipe written before automatic routes existed: none. Like
	 * divisions, a network is generated when the author asks for one. */ routes?: RouteDensity;
	constraints: { landform: Landform; mountainRanges: CountRange; rivers: CountRange; lakes: CountRange; /** One inland sea or large lake of the map's own, beside the lakes counted above. A Region, Country or Continent only; absent, none. */ inlandWater?: InlandWater };
	preferences: { ruggedness: number; mountainCoverage: number; ridgeDirection: number; coastDirection: number; wetness: number; riverProminence: number; temperature: number; moisture: number; forest: number; biome: 'balanced' | 'grassland' | 'forest' | 'desert' | 'tundra' };
}
/** The inland water a map can be asked to have (`maps-v2-inland-water.ts`). */
export const INLAND_WATERS = ['sea', 'lake'] as const;
export type InlandWater = typeof INLAND_WATERS[number];
/** Whether a map of this recipe can have an inland water of its own: a linked map has its parent's waters, and an archipelago no body of land for one. */
export const inlandWaterUsed = (recipe: V2Recipe, linked: boolean): boolean => !linked && (recipe.scale === 'region' || recipe.scale === 'country' || recipe.scale === 'continent') && recipe.constraints.landform !== 'archipelago';
/** The inland water generation gives a map. One that existed before its parent makes its own interior, with the large lake it had; its inland sea is part of the outline it keeps. */
export function inlandWaterOf(config: Pick<GenerationV2, 'recipe' | 'inherited'>): InlandWater | undefined { const kind = inlandWaterUsed(config.recipe, !!config.inherited && !config.inherited.first) ? config.recipe.constraints.inlandWater : undefined; return config.inherited && kind === 'sea' ? undefined : kind; }
/** How a map's land lies to the sea. `peninsula` and `archipelago` are for a Region and a Country only; what a seed can make of `coastal` and `unconstrained` is in `maps-v2-coast.ts`. */
export const LANDFORMS = ['landlocked', 'coastal', 'peninsula', 'island', 'archipelago', 'unconstrained'] as const;
export type Landform = typeof LANDFORMS[number];
/** A Country V2 recipe has the Region recipe's shape: both scales run the same physical pipeline and differ in what their
 * orchestration makes of it (`maps-country-v2.ts`). `landform` here is how the Country lies in its frame: `landlocked`
 * borders cut continuous terrain, `coastal` lets part of the border be coast, `island` makes the coast the border.
 * `divisions` is the number of Regions. `size` is the Country itself, the width and height of its land in kilometres, from a
 * small to a very large Country; `extent` is the map frame around it and follows from `size` when the boundary is generated,
 * so the author sets the Country and never the frame. A recipe without `size` was written before it: its extent is the frame. */
export interface CountryRecipe extends Omit<RegionRecipe, 'scale'> { scale: 'country'; size?: { widthKm: number; heightKm: number }; }
/** A Continent V2 recipe (`maps-continent-v2.ts`). A Continent is a landmass bounded by its coast, so its landform is always
 * `island`: its footprint is its land, in one or several parts. `size` is that land's width and height in kilometres, from a
 * small to a very large Continent, and `extent` the map frame of ocean around it, derived as a Country's is. Its land is
 * divided completely among `divisions` Countries and `regions` direct Regions: Regions whose parent is the Continent itself
 * (a no-man's-land, a wilderness, a forbidden territory), with no Country between. */
export interface ContinentRecipe extends Omit<RegionRecipe, 'scale' | 'routes'> { scale: 'continent'; size?: { widthKm: number; heightKm: number }; regions: number; }
/** A World V2 recipe (`maps-world-v2.ts`). A World is a whole globe on a rectangular atlas (`maps-world-projection.ts`):
 * `extent` is its equatorial circumference by its meridian from pole to pole, so its width is exactly twice its height, and
 * it has no `size`, because nothing lies around it. Its landform is always `island`: land bounded by one ocean. `land` is
 * the share of the globe's true area that is land, and `divisions` the number of Continents its land is divided among. */
export interface WorldRecipe extends Omit<RegionRecipe, 'scale' | 'routes' | 'size'> { scale: 'world'; land: number; /** An imported World only: a rectangle at the distance its source states, measured as a plane, with no atlas, poles or latitude. */ planar?: true; }
/** A City V2 recipe (`maps-city-v2.ts`). A City map is the ground around one settlement of the Region that holds it: `extent`
 * is the physical frame anchored on the City's point, sized from its population when the map is created, and `surroundings`
 * records whether that frame was sized to hold the countryside around the built-up ground as well. Its physical character
 * is the Region's. It keeps the Region recipe's shape for the shared physical stages, but normalization refuses divisions, a
 * settlement count policy and automatic routes on it, and it places no Locations of its own. */
export interface CityRecipe extends Omit<RegionRecipe, 'size' | 'scale' | 'routes'> { scale: 'city'; surroundings: boolean;
	/** A standalone settlement only (Step 7A): a City or Village map generated without a Region, which owns its geography. Its
	 * landform, relief, cover, streams and lakes are this recipe's ordinary fields; `local` holds what they cannot say and marks
	 * the map as standalone. Never beside `inherited`. */ local?: StandaloneTerrain; }
/** The terrain choices of a standalone settlement that the shared recipe fields have no place for. `river` carves one
 * principal river across the frame, which drainage then follows. `flow` is the compass bearing water runs toward, in degrees
 * of the frame (0 east, 90 south); absent, the ground decides. On a coast the sea's side decides instead (`coastDirection`). */
export interface StandaloneTerrain { river: boolean; flow?: number; }
/** The landforms a standalone settlement's own ground supports. */
export const STANDALONE_LANDFORMS = ['landlocked', 'coastal', 'island'] as const;
export type V2Recipe = RegionRecipe | CountryRecipe | ContinentRecipe | WorldRecipe | CityRecipe;
/** The four landscape V2 scales; each has the generator `<scale>-v2`. A City is a V2 scale as well (`city-v2`) but no
 * landscape: it is generated from its Region and is named separately wherever a rule covers it. */
export const V2_SCALES = ['region', 'country', 'continent', 'world'] as const;
export type V2Scale = typeof V2_SCALES[number] | 'city';
/** The author's own width and height where the recipe has them (a Region's, a Country's or a Continent's land). */
export function recipeSize(recipe: V2Recipe): { widthKm: number; heightKm: number } | undefined { return recipe.scale === 'region' || recipe.scale === 'country' || recipe.scale === 'continent' ? recipe.size : undefined; }
/** Administrative target: actual owned land sets new Country/Continent defaults, with literal counts
 * preserved. Continental direct Regions share the area budget, so their ground is not counted twice.
 * Without measured land, returns the minimum target for UI generation eligibility. */
export function divisionCount(recipe: V2Recipe, landKm2 = 0): number {
	const direct = recipe.scale === 'continent' ? recipe.regions : 0;
	const automatic = recipe.scale === 'country' || recipe.scale === 'continent';
	return (recipe.divisions ?? (automatic ? Math.min(maxDivisions(recipe.scale), Math.max(recipe.scale === 'country' || !direct ? 1 : 0,
		Math.round(landKm2 / (recipe.scale === 'country' ? 42500 : 240000)) - direct)) : 0)) + direct;
}
/** Where a map's physical layers came from when they were imported, not generated (`maps-azgaar.ts`). The source file itself is not stored: its
 * hash is its identity. While this is present nothing regenerates those layers; Convert to procedural is the one way out. */
export interface ImportedSource { format: 'azgaar-full-json'; sourceVersion: string; sourceSha256: string; sourceName: string; adapter: 1; }
export const IMPORTED_REFUSAL = 'This map’s geography was imported from Azgaar and cannot be regenerated. Use Convert to procedural to replace it with generated geography.';
/** A salt absent from an earlier file (the locations and areas layers') counts as 0. `inherited` exists only on a
 * linked child (`maps-continuity.ts`): the footprint and parent-visible features its geography is generated inside.
 * `protected` exists only on a map generated around child maps that existed first: what each of them showed of itself at
 * this scale and where it was placed, which every later generation of this map keeps. */
export interface GenerationV2 {
	/** Explicit boundary-only authoring input. No inherited fields/anchors or live physical continuity. */ authoredBoundary?: { polygons: PolygonArea[]; extent: [number, number] };
	recipe: V2Recipe; lockSeed: boolean; /** `routes` is the Routes layer's salt; that layer is no physical stage and is absent from the layer lists above. */ salts: Record<V2Layer, number> & { routes?: number; /** A City map's `urban` layer. */ urban?: number; /** A Village map's `village` layer. */ village?: number }; inherited?: InheritedGeography; protected?: ProtectedGeography[];
	/** A City map only: its accepted City Profile and settlement statistics (`maps-city-profile.ts`). No physical layer key consumes it; the `urban` layer's key holds `urbanInputs` of it. */ settlement?: CitySettlement;
	/** A Village map only, never with `settlement`: its accepted Village request (`maps-village.ts`). Only the `village` layer's key consumes it. */ village?: VillageRecord;
	/** A standalone City map only: where its City was founded on its own ground, normalized to its frame. Generation derives it
	 * whenever that ground is generated (`maps-city-v2.ts`); the urban layer's key consumes it. A standalone Village keeps its
	 * point in its request (`VillageRecord.localPoint`). */ localPoint?: MapPoint;
	/** What the borders and lines this map hands to its child maps are bent with (`maps-v2-edge-field.ts`), from its first link with a refined
	 * border until its boundary is generated again. No layer of this map reads it, so no layer key holds it. */ edgeField?: EdgeField;
	/** An imported map only (`maps-azgaar.ts`). It stays independent: no parent, no child held as fixed ground, seed locked. */ imported?: ImportedSource;
	/** The saved influence drawing (`maps-influence.ts`): an input of the next generation while active. No accepted reader reads it. */ influence?: InfluenceDrawing; }
export const REGION_V2_DEPENDENCIES: Readonly<Record<V2Layer, readonly V2Layer[]>> = {
	boundary: [], elevation: ['boundary'], water: ['boundary', 'elevation'], rivers: ['boundary', 'water'],
	climate: ['boundary', 'elevation', 'water', 'rivers'], terrain: ['boundary', 'elevation', 'water', 'climate'],
	settlements: ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain'],
	// Cell ownership lives on the mesh (boundary); generated divisions grow over relief and drainage.
	subdivisions: ['boundary', 'elevation', 'water'],
};
/** A Continent's areas are political: their borders are read from its rivers and its climate as well (`maps-v2-borders.ts`),
 * so they depend on those layers too. The other scales' divisions grow over relief and drainage alone, as they always did. */
export const CONTINENT_V2_DEPENDENCIES: Readonly<Record<V2Layer, readonly V2Layer[]>> = { ...REGION_V2_DEPENDENCIES, subdivisions: ['boundary', 'elevation', 'water', 'rivers', 'climate'], settlements: [...REGION_V2_DEPENDENCIES.settlements, 'subdivisions'] };
/** National cities consume the sizes and ownership of the Country's Regions. */
export const COUNTRY_V2_DEPENDENCIES: Readonly<Record<V2Layer, readonly V2Layer[]>> = { ...REGION_V2_DEPENDENCIES, settlements: [...REGION_V2_DEPENDENCIES.settlements, 'subdivisions'] };
/** A City's urban geometry is laid out on all of its accepted ground: land and water, relief, rivers, and the cover that reads climate. */
export const CITY_V2_DEPENDENCIES: Readonly<Record<V2Layer | 'urban' | 'village', readonly V2Layer[]>> = { ...REGION_V2_DEPENDENCIES, urban: REGION_V2_PHYSICAL_LAYERS, village: REGION_V2_PHYSICAL_LAYERS };
/** What each layer of a V2 map of this scale reads. */
export function v2Dependencies(recipe: Pick<V2Recipe, 'scale'>): Readonly<Record<V2Layer, readonly V2Layer[]>> & { readonly urban?: readonly V2Layer[]; readonly village?: readonly V2Layer[] } { return recipe.scale === 'city' ? CITY_V2_DEPENDENCIES : recipe.scale === 'continent' ? CONTINENT_V2_DEPENDENCIES : recipe.scale === 'country' ? COUNTRY_V2_DEPENDENCIES : REGION_V2_DEPENDENCIES; }
/** What an automatic route network reads: all accepted ground and the Locations placed on it. */
export const ROUTES_V2_DEPENDENCIES: readonly V2Layer[] = ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain', 'settlements'];
/** Country demand additionally consumes accepted Region ownership, never child-map route geometry. */
export function routeDependencies(recipe: Pick<V2Recipe, 'scale'>): readonly V2Layer[] { return recipe.scale === 'country' ? [...ROUTES_V2_DEPENDENCIES, 'subdivisions'] : /* The roads a World handed down lead to places it handed down as well: nothing this map places itself is an input. */ recipe.scale === 'continent' ? ROUTES_V2_DEPENDENCIES.filter(kind => kind !== 'settlements') : ROUTES_V2_DEPENDENCIES; }
/** A Continent has no network of its own, but it lays the roads an imported World hands it whenever its ground is made again, and keeps them after a detach. */
export const holdsHandedRoads = (doc: Partial<Pick<MapDocument, 'scale' | 'generator' | 'layers'>>): boolean => doc.scale === 'continent' && (!!doc.generator?.v2?.inherited?.anchors.some(anchor => isRouteAnchor(anchor.ref.type)) || !!doc.layers?.some(layer => layer.kind === 'routes' && !!layer.generatedWith?.key));
/** Automatic networks are opt-in on Region and Country. */
export function routeDensity(recipe: V2Recipe): RouteDensity { return recipe.scale === 'region' || recipe.scale === 'country' ? recipe.routes ?? 'none' : 'none'; }
export const DEFAULT_REGION_RECIPE: RegionRecipe = {
	version: 1, scale: 'region', size: { widthKm: 290, heightKm: 220 }, extent: { widthKm: 362.5, heightKm: 275 }, detail: 'standard', locations: { cities: 2, villages: 20, naturalFeatures: 8, sites: 8 }, divisions: 0, settlementCounts: 'size-aware',
	constraints: { landform: 'coastal', mountainRanges: { min: 1, max: 2 }, rivers: { min: 2, max: 6 }, lakes: { min: 0, max: 4 } },
	preferences: { ruggedness: .55, mountainCoverage: .22, ridgeDirection: 35, coastDirection: 0, wetness: .55, riverProminence: .55, temperature: .55, moisture: .55, forest: .5, biome: 'balanced' },
};
export const DEFAULT_COUNTRY_RECIPE: CountryRecipe = {
	version: 1, scale: 'country', size: { widthKm: 900, heightKm: 700 }, extent: { widthKm: 1125, heightKm: 875 }, detail: 'standard', locations: { cities: 6, villages: 4, naturalFeatures: 18, sites: 9 }, settlementCounts: 'size-aware',
	constraints: { landform: 'coastal', mountainRanges: { min: 1, max: 3 }, rivers: { min: 3, max: 8 }, lakes: { min: 0, max: 4 } },
	preferences: { ruggedness: .55, mountainCoverage: .22, ridgeDirection: 35, coastDirection: 0, wetness: .55, riverProminence: .55, temperature: .55, moisture: .55, forest: .5, biome: 'balanced' },
};
/** The frame of a City map before one is derived from its City's population; a detached City regenerates as plain local ground. */
export const DEFAULT_CITY_RECIPE: CityRecipe = {
	version: 1, scale: 'city', extent: { widthKm: 4, heightKm: 3 }, detail: 'standard', locations: { cities: 0, villages: 0, naturalFeatures: 0, sites: 0 }, surroundings: true,
	// It adds no lake of its own by default: the lakes it shows are its Region's.
	constraints: { landform: 'landlocked', mountainRanges: { min: 0, max: 0 }, rivers: { min: 0, max: 2 }, lakes: { min: 0, max: 0 } },
	preferences: { ruggedness: .55, mountainCoverage: .22, ridgeDirection: 35, coastDirection: 0, wetness: .55, riverProminence: .55, temperature: .55, moisture: .55, forest: .5, biome: 'balanced' },
};
export const MAX_DIRECT_REGIONS = 12;
export const MAX_CONTINENTS = 12;
/** A World has ranges on several landmasses, so it may ask for more than a single landmass can hold. */
export const MAX_WORLD_RANGES = 12;
export const DEFAULT_CONTINENT_RECIPE: ContinentRecipe = {
	version: 1, scale: 'continent', size: { widthKm: 4800, heightKm: 3600 }, extent: { widthKm: 6000, heightKm: 4500 }, detail: 'standard', locations: { cities: 6, villages: 0, naturalFeatures: 8, sites: 3 }, regions: 2,
	constraints: { landform: 'island', mountainRanges: { min: 1, max: 4 }, rivers: { min: 4, max: 10 }, lakes: { min: 0, max: 5 } },
	preferences: { ruggedness: .55, mountainCoverage: .16, ridgeDirection: 35, coastDirection: 0, wetness: .55, riverProminence: .55, temperature: .55, moisture: .55, forest: .5, biome: 'balanced' },
};
export const DEFAULT_WORLD_RECIPE: WorldRecipe = {
	version: 1, scale: 'world', extent: { widthKm: 40000, heightKm: 20000 }, detail: 'fine', locations: { cities: 0, villages: 0, naturalFeatures: 10, sites: 0 }, divisions: 6, land: .3,
	constraints: { landform: 'island', mountainRanges: { min: 4, max: 8 }, rivers: { min: 4, max: 12 }, lakes: { min: 0, max: 6 } },
	preferences: { ruggedness: .55, mountainCoverage: .14, ridgeDirection: 35, coastDirection: 0, wetness: .55, riverProminence: .55, temperature: .55, moisture: .55, forest: .5, biome: 'balanced' },
};
/** Share of its frame a map's land spans across and down when the frame has to be known before the land is shaped: a Country
 * generated around existing Region maps, whose place in the frame is fixed in kilometres first, and every Region, whose roads, places and
 * Cities stay where they are in kilometres when it is generated again. */
export const PROTECTED_SHARE = .8;
/** The frame a Country of `size` needs when its land spans `share` of the frame: the same proportions, in whole metres down, and a
 * width whose ratio to the height is exactly the size's, because every later stage reads the mesh's aspect from the extent. */
export function frameExtent(size: { widthKm: number; heightKm: number }, share: number): { widthKm: number; heightKm: number } {
	const aspect = size.widthKm / size.heightKm, heightKm = Math.ceil(size.heightKm / share * 1000) / 1000;
	for (const ulps of [0, 1, -1, 2, -2, 3, -3]) { const widthKm = heightKm * aspect * (1 + ulps * Number.EPSILON); if (widthKm / heightKm === aspect) return { widthKm, heightKm }; }
	return { widthKm: heightKm * aspect, heightKm };
}
/** What a scale's recipe may hold. A Country is always divided, so it has at least one Region. */
/** A World's limits are its meridian's and its circumference's: 8,000 to 120,000 km round the equator (ours is about 40,000). */
export const RECIPE_LIMITS = { region: { minKm: 10, maxKm: 3000, minDivisions: 0 }, country: { minKm: 30, maxKm: 8000, minDivisions: 1 }, continent: { minKm: 500, maxKm: 20000, minDivisions: 0 }, world: { minKm: 4000, maxKm: 120000, minDivisions: 1 },
	// A City frame runs from a small settlement's ground to a metropolis with its countryside.
	city: { minKm: .5, maxKm: 80, minDivisions: 0 } } as const;
/** The least and most of the globe that may be land. */
export const WORLD_LAND = { min: .1, max: .6 } as const;
/** The least a planar World's frame may measure per side: the least a Continent can be. Its greatest is any World's. */
export const PLANAR_WORLD_MIN_KM = RECIPE_LIMITS.continent.minKm;
/** Whether a map is a globe on a 2:1 atlas, whose x and y are longitude and latitude. Every other map, a planar World's included, is a plane of uniform kilometres. */
export function worldAtlas(doc: Pick<MapDocument, 'scale'> & { generator?: { v2?: { recipe: V2Recipe } } }): boolean { const recipe = doc.generator?.v2?.recipe; return doc.scale === 'world' && !(recipe?.scale === 'world' && recipe.planar); }
function object(v: unknown): v is Record<string, unknown> { return !!v && typeof v === 'object' && !Array.isArray(v); }
let naming = 'Region';
function fail(message: string): never { throw new Error(`${naming} V2 recipe: ${message}`); }
function numeric(v: unknown, min: number, max: number, label: string): number {
	if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(`${label} must be ${min}–${max}.`); return v;
}
/** Explicit normalized shape and key order. Invalid values are refused, never silently clamped. */
export function normalizeRegionRecipe(value: unknown): RegionRecipe { return normalize(value, 'region') as RegionRecipe; }
export function normalizeCountryRecipe(value: unknown): CountryRecipe { return normalize(value, 'country') as CountryRecipe; }
export function normalizeContinentRecipe(value: unknown): ContinentRecipe { return normalize(value, 'continent') as ContinentRecipe; }
export function normalizeWorldRecipe(value: unknown): WorldRecipe { return normalize(value, 'world') as WorldRecipe; }
export function normalizeCityRecipe(value: unknown): CityRecipe { return normalize(value, 'city') as CityRecipe; }
/** The recipe of whichever V2 scale it names. */
export function normalizeRecipe(value: unknown): V2Recipe { return object(value) && value.scale === 'city' ? normalizeCityRecipe(value) : object(value) && value.scale === 'world' ? normalizeWorldRecipe(value) : object(value) && value.scale === 'continent' ? normalizeContinentRecipe(value) : object(value) && value.scale === 'country' ? normalizeCountryRecipe(value) : normalizeRegionRecipe(value); }
function normalize(value: unknown, scale: V2Scale): V2Recipe {
	naming = scale === 'city' ? 'City' : scale === 'world' ? 'World' : scale === 'continent' ? 'Continent' : scale === 'country' ? 'Country' : 'Region'; const planar = scale === 'world' && object(value) && value.planar === true, limits = planar ? { ...RECIPE_LIMITS.world, minKm: PLANAR_WORLD_MIN_KM } : RECIPE_LIMITS[scale];
	if (!object(value) || value.version !== 1 || value.scale !== scale || !object(value.extent) || !object(value.constraints) || !object(value.preferences)) fail('unsupported recipe contract.');
	const c = value.constraints, p = value.preferences;
	const keys = (v: Record<string, unknown>, allowed: string[], name: string) => { if (Object.keys(v).some(k => !allowed.includes(k))) fail(`unsupported ${name} control; this wave supports ${naming} terrain only.`); };
	keys(value, ['version', 'scale', 'extent', 'detail', 'locations', ...(scale === 'city' ? ['surroundings', 'local'] : ['divisions']), 'constraints', 'preferences', ...(scale === 'region' || scale === 'country' ? ['settlementCounts'] : []), ...(scale === 'region' || scale === 'country' ? ['routes'] : []), ...(scale === 'region' || scale === 'country' || scale === 'continent' ? ['size'] : []), ...(scale === 'continent' ? ['regions'] : []), ...(scale === 'world' ? ['land', ...(planar ? ['planar'] : [])] : [])], 'recipe');
	if (value.settlementCounts !== undefined && value.settlementCounts !== 'size-aware') fail('unsupported settlement count policy.');
	if (scale === 'city' && typeof value.surroundings !== 'boolean') fail('surroundings must be included or left out.');
	const local = value.local === undefined ? undefined : standaloneTerrain(value.local, c.landform);
	// A sized Region's, Country's or Continent's extent is its derived frame, which is larger than its land; the limits are the land's.
	const sized = (scale === 'region' || scale === 'country' || scale === 'continent') && value.size !== undefined, asked = sized ? value.size : value.extent; if (!object(asked)) fail('size needs a width and a height.'); if (sized) keys(asked, ['widthKm', 'heightKm'], 'size');
	keys(value.extent, ['widthKm', 'heightKm'], 'extent'); keys(c, ['landform', 'mountainRanges', 'rivers', 'lakes', ...(scale === 'region' || scale === 'country' || scale === 'continent' ? ['inlandWater'] : [])], 'constraint');
	if (c.inlandWater !== undefined && !(INLAND_WATERS as readonly unknown[]).includes(c.inlandWater)) fail('choose none, an inland sea or a large lake as inland water.');
	keys(p, ['ruggedness', 'mountainCoverage', 'ridgeDirection', 'coastDirection', 'wetness', 'riverProminence', 'temperature', 'moisture', 'forest', 'biome'], 'preference');
	if (!(REGION_DETAILS as readonly string[]).includes(String(value.detail))) fail('choose draft, standard, fine, high or ultra detail.');
	if (!(LANDFORMS as readonly string[]).includes(String(c.landform))) fail('unsupported landform.');
	if ((c.landform === 'peninsula' || c.landform === 'archipelago') && scale !== 'region' && scale !== 'country') fail('only a Region or a Country can be a peninsula or an archipelago.');
	// A Continent is a landmass in its ocean: its coast is its footprint, whatever lies inside it.
	if (scale === 'continent' && c.landform !== 'island') fail('a Continent is bounded by its coast; its landform is island.');
	// A World's land lies in one ocean that reaches every edge of the atlas.
	if (scale === 'world' && c.landform !== 'island') fail('a World’s land is bounded by its ocean; its landform is island.');
	if (!['balanced', 'grassland', 'forest', 'desert', 'tundra'].includes(String(p.biome))) fail('unsupported biome preference.');
	const range = (v: unknown, max: number, name: string): CountRange => {
		if (!object(v)) fail(`${name} needs a minimum and maximum.`);
		keys(v, ['min', 'max'], name);
		const low = numeric(v.min, 0, max, `${name} minimum`), high = numeric(v.max, low, max, `${name} maximum`);
		if (!Number.isInteger(low) || !Number.isInteger(high)) fail(`${name} counts must be integers.`); return { min: low, max: high };
	};
	// A recipe written before locations existed retains its original fixed-count fallback.
	const stored = value.locations, counts = stored === undefined ? { ...DEFAULT_LOCATION_COUNTS } : object(stored) ? stored : fail('location counts must be numbers.');
	keys(counts, ['cities', 'villages', 'naturalFeatures', 'sites'], 'location');
	const amount = (v: unknown, label: string) => { const n = numeric(v, 0, MAX_LOCATIONS, label); if (!Number.isInteger(n)) fail(`${label} must be a whole number.`); return n; };
	const locations: LocationCounts = { cities: amount(counts.cities, 'Cities'), villages: amount(counts.villages, 'Villages'), naturalFeatures: amount(counts.naturalFeatures, 'Natural features'), sites: amount(counts.sites, 'Sites') };
	// Earlier Region recipes without divisions generate none. Earlier valid large-scale recipes
	// always stored a number; only new Country/Continent defaults omit it for size-aware counts.
	const divisions = scale === 'city' ? undefined : value.divisions === undefined && scale !== 'world' ? scale === 'region' ? 0 : undefined : numeric(value.divisions, limits.minDivisions, maxDivisions(scale), scale === 'world' ? 'Continents' : scale === 'continent' ? 'Countries' : scale === 'country' ? 'Regions' : 'Divisions'); if (divisions !== undefined && !Number.isInteger(divisions)) fail('Divisions must be a whole number.');
	const regions = scale === 'continent' ? numeric(value.regions, 0, MAX_DIRECT_REGIONS, 'Direct regions') : 0; if (!Number.isInteger(regions)) fail('Direct regions must be a whole number.');
	if (scale === 'continent' && divisions !== undefined && divisions + regions < 1) fail('a Continent is divided completely: it needs at least one Country or direct Region.');
	const land = scale === 'world' ? numeric(value.land, WORLD_LAND.min, WORLD_LAND.max, 'Land share') : 0;
	// A recipe written before automatic routes keeps no density: it reads as none and is stored back without the key.
	if (value.routes !== undefined && !(ROUTE_DENSITIES as readonly unknown[]).includes(value.routes)) fail('choose none, sparse, normal or dense routes.');
	const dimensions = { widthKm: numeric(asked.widthKm, limits.minKm, limits.maxKm, 'Width (km)'), heightKm: numeric(asked.heightKm, limits.minKm, limits.maxKm, 'Height (km)') };
	if (Math.max(dimensions.widthKm / dimensions.heightKm, dimensions.heightKm / dimensions.widthKm) > 4) fail('extent aspect ratio must not exceed 4:1.');
	// The atlas of a globe: the equator is twice the meridian from pole to pole, exactly, because latitude and longitude are read from it.
	if (scale === 'world' && !planar && dimensions.widthKm !== 2 * dimensions.heightKm) fail('the circumference is exactly twice the height: a World map is a 2:1 atlas.');
	const recipe = { version: 1, scale, ...(sized ? { size: dimensions } : {}), extent: sized ? { widthKm: numeric(value.extent.widthKm, limits.minKm, limits.maxKm * 4, 'Frame width (km)'), heightKm: numeric(value.extent.heightKm, limits.minKm, limits.maxKm * 4, 'Frame height (km)') } : dimensions,
		detail: value.detail as RegionRecipe['detail'], locations, ...(divisions !== undefined ? { divisions } : {}), ...(value.settlementCounts !== undefined ? { settlementCounts: 'size-aware' as const } : {}), ...(value.routes !== undefined ? { routes: value.routes as RouteDensity } : {}), ...(scale === 'continent' ? { regions } : {}), ...(scale === 'world' ? { land, ...(planar ? { planar: true as const } : {}) } : {}), ...(scale === 'city' ? { surroundings: value.surroundings as boolean, ...(local ? { local } : {}) } : {}), constraints: { landform: c.landform as RegionRecipe['constraints']['landform'], mountainRanges: range(c.mountainRanges, scale === 'world' ? MAX_WORLD_RANGES : 6, 'Mountain ranges'), rivers: range(c.rivers, 24, 'Rivers'), lakes: range(c.lakes, 12, 'Lakes'), ...(c.inlandWater !== undefined ? { inlandWater: c.inlandWater as InlandWater } : {}) },
		preferences: { ruggedness: numeric(p.ruggedness, 0, 1, 'Ruggedness'), mountainCoverage: numeric(p.mountainCoverage, 0, 1, 'Mountain coverage'), ridgeDirection: numeric(p.ridgeDirection, 0, 180, 'Ridge direction'), coastDirection: numeric(p.coastDirection, 0, 360, 'Coast direction'), wetness: numeric(p.wetness, 0, 1, 'Wetness'), riverProminence: numeric(p.riverProminence, 0, 1, 'River prominence'), temperature: numeric(p.temperature, 0, 1, 'Temperature'), moisture: numeric(p.moisture, 0, 1, 'Moisture'), forest: numeric(p.forest, 0, 1, 'Forest'), biome: p.biome as RegionRecipe['preferences']['biome'] } } as V2Recipe;
	if (Math.max(recipe.extent.widthKm / recipe.extent.heightKm, recipe.extent.heightKm / recipe.extent.widthKm) > 4) fail('extent aspect ratio must not exceed 4:1.');
	return recipe;
}
/** Strict reading of a standalone settlement's own terrain choices. A coast's water runs to its sea, so it takes no bearing. */
function standaloneTerrain(value: unknown, landform: unknown): StandaloneTerrain {
	if (!object(value) || Object.keys(value).some(k => !['river', 'flow'].includes(k)) || typeof value.river !== 'boolean') fail('standalone terrain needs a river choice.');
	if (!(STANDALONE_LANDFORMS as readonly unknown[]).includes(landform)) fail('a standalone settlement lies inland, on a coast or on an island.');
	if (value.flow !== undefined && (landform === 'coastal' || !Number.isSafeInteger(value.flow) || Number(value.flow) < 0 || Number(value.flow) >= 360)) fail('water flow is a whole bearing from 0 to 359 degrees, and a coast takes the sea’s side instead.');
	return { river: value.river, ...(value.flow !== undefined ? { flow: Number(value.flow) } : {}) };
}
export function generationV2(recipe: unknown = DEFAULT_REGION_RECIPE): GenerationV2 {
	return { recipe: normalizeRecipe(recipe), lockSeed: false, salts: { boundary: 0, elevation: 0, water: 0, rivers: 0, climate: 0, terrain: 0, settlements: 0, subdivisions: 0 } };
}
export function validateGenerationV2(value: unknown): asserts value is GenerationV2 {
	if (!object(value) || typeof value.lockSeed !== 'boolean' || !object(value.salts) || Object.keys(value).some(k => !['recipe', 'lockSeed', 'salts', 'inherited', 'protected', 'settlement', 'village', 'authoredBoundary', 'imported', 'influence', 'localPoint', 'edgeField'].includes(k))) fail('invalid seed lock/salts.');
	const recipe = normalizeRecipe(value.recipe);
	if (value.influence !== undefined) { validateInfluence(value.influence);
		if (!INFLUENCE_SCALES.includes(recipe.scale) || value.imported !== undefined) fail('an influence drawing belongs to an independent generated map of a scale that offers one.');
		if (value.influence.state === 'active' && (value.inherited !== undefined || value.protected !== undefined)) fail('an influence drawing cannot be active while this map shares physical geography.'); }
	if (value.edgeField !== undefined) { validateEdgeField(value.edgeField); if (recipe.scale === 'city') fail('a settlement map hands no border to a child map.'); }
	if (recipe.scale === 'world' && recipe.planar && value.imported === undefined) fail('a planar World is an imported map.');
	if (value.authoredBoundary !== undefined) { const boundary = value.authoredBoundary; if (!object(boundary) || Object.keys(boundary).some(k => !['polygons','extent'].includes(k)) || !validAreas(boundary.polygons) || boundary.polygons.reduce((sum, part) => sum + part.outer.length + part.holes.reduce((n, hole) => n + hole.length, 0), 0) > 2048 || (recipe.scale === 'country' || recipe.scale === 'continent') && recipe.size !== undefined || !Array.isArray(boundary.extent) || boundary.extent.length !== 2 || boundary.extent[0] !== recipe.extent.widthKm || boundary.extent[1] !== recipe.extent.heightKm || value.inherited !== undefined || value.protected !== undefined || recipe.scale === 'world' || recipe.scale === 'city') fail('invalid authored boundary or fixed extent.'); }
	if (value.settlement !== undefined) { if (recipe.scale !== 'city') fail('a City Profile belongs to a City map.'); validateSettlement(value.settlement); }
	if (value.village !== undefined) { if (recipe.scale !== 'city' || value.settlement !== undefined) fail('a Village request belongs to a settlement map without a City Profile.'); validateVillageRecord(value.village); }
	// A standalone settlement owns its ground: it has no parent to inherit from, and one point it was founded at.
	if (recipe.scale === 'city' && recipe.local && (value.inherited !== undefined || value.settlement === undefined && value.village === undefined)) fail('a standalone settlement map holds a City Profile or Village request and inherits no geography.');
	if (value.localPoint !== undefined) { const p = value.localPoint;
		if (!Array.isArray(p) || p.length !== 2 || !p.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)) fail('has an invalid founding point.');
		if (recipe.scale !== 'city' || !recipe.local || value.settlement === undefined) fail('a founding point belongs to a standalone City map.'); }
	if (value.imported !== undefined) { const held = value.imported, text = (v: unknown, max: number) => typeof v === 'string' && !!v.trim() && v.length <= max && !/\p{Cc}/u.test(v);
		if (!object(held) || Object.keys(held).some(k => !['format', 'sourceVersion', 'sourceSha256', 'sourceName', 'adapter'].includes(k)) || held.format !== 'azgaar-full-json' || held.adapter !== 1 || !text(held.sourceVersion, 64) || !text(held.sourceName, 256) || typeof held.sourceSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(held.sourceSha256)) fail('invalid import marker.');
		if (value.lockSeed !== true || value.inherited !== undefined || value.protected !== undefined || value.authoredBoundary !== undefined || value.settlement !== undefined || value.village !== undefined || recipe.scale === 'city') fail('an imported map stays independent, with its seed locked.'); }
	const salts = value.salts;
	if (Object.keys(salts).some(k => k !== 'routes' && !((k === 'urban' || k === 'village') && recipe.scale === 'city') && !(REGION_V2_LAYERS as readonly string[]).includes(k)) || [salts.routes, salts.urban, salts.village].some(salt => salt !== undefined && (!Number.isSafeInteger(salt) || Number(salt) < 0)) || REGION_V2_LAYERS.some(k => (k !== 'settlements' && k !== 'subdivisions' || salts[k] !== undefined) && (!Number.isSafeInteger(salts[k]) || Number(salts[k]) < 0))) fail('invalid layer salts.');
}
/** Internal pipeline revision of `region-v2`. Advancing it marks layers
 * produced by an earlier pipeline stale, so they are regenerated by choice rather than silently mixed. */
const REGION_V2_PIPELINE = 5;
/** `country-v2` has its own revision: its keys never equal a Region's, whatever the two recipes hold. */
const COUNTRY_V2_PIPELINE = 1;
const CONTINENT_V2_PIPELINE = 1;
const WORLD_V2_PIPELINE = 1;
const CITY_V2_PIPELINE = 1;
/** Revision of the urban stage alone: advancing it makes accepted streets and districts stale and leaves City ground current. */
const URBAN_REVISION = 'urban-lab-1';
/** How an independent Region gets its outline: from the neighbours laid out around it, and before that from a circle stretched to its frame. */
const TERRITORY_REVISION = 'territory-relief-2', EARLIER_TERRITORY = 'territory-relief-1';
/** Coasts that differ from one another, on an independent Region, and the outline of a Country, which was a circle stretched to its frame before. An inland Region has no coast and keeps the revision above. */
const COAST_REVISION = 'territory-relief-3', COUNTRY_TERRITORY = 'country-territory-2';
/** An island Country's coast is fitted to the size asked for; before, it could be far smaller. */
const ISLAND_SPAN = 'island-span-1';
/** A Country or Continent divided around existing child maps counts them among its areas; before, it divided the land that was left as if they were holes. */
const DIVISION_REVISION = 'kept-neighbours-1', EARLIER_DIVISION = 'kept-holes';
/** The rules a stored layer was made by, where a map made by earlier ones keeps them and is not stale for it. */
function madeBy(kind: string, key: string): string | undefined {
	return kind === 'terrain' ? coverRevision(key) ?? undefined : kind === 'boundary' ? [COAST_REVISION, COUNTRY_TERRITORY].some(mark => key.includes(`"${mark}"`)) ? undefined : [TERRITORY_REVISION, ISLAND_SPAN].find(mark => key.includes(`"${mark}"`)) ?? EARLIER_TERRITORY : kind === 'subdivisions' && !key.includes(`"${DIVISION_REVISION}"`) ? EARLIER_DIVISION : undefined;
}
/** Whether a City's ground holds a sea or a lake: as its Region handed it down, or as its own recipe asks where it stands alone. */
export function byStandingWater(config: GenerationV2): boolean {
	const { recipe: r, inherited: held } = config; if (r.scale !== 'city') return false;
	if (!held) return !!r.local && (r.constraints.landform !== 'landlocked' || r.constraints.lakes.max > 0);
	return held.anchors.some(({ ref, geometry: g }) => ref.type === 'coast' || ref.type === 'lake-body' && g.shape === 'area' || g.shape === 'field' && (ref.type === 'land' ? g.samples.some(s => s.value <= 0) : ref.type === 'lake' && g.samples.some(s => s.value > 0)));
}
/** Only consumed recipe values enter each local key. Dependencies are separately revision guarded. */
export function v2LayerKey(seed: string, config: GenerationV2, kind: MapLayerKind, /** The rules a stored layer was made by (`madeBy`); absent, today's. */ made?: string): string {
	const r = config.recipe, p = r.preferences, c = r.constraints, cover = kind === 'terrain' && made || BIOME_TERRAIN_REVISION;
	const values: Record<V2Layer | 'routes' | 'urban' | 'village', unknown> = {
		// A sized Country's boundary is made for the Country's size; the frame is its output, not an input.
		// A Continent's far northern and southern coasts are cut as fjords, so its coast also reads where its latitude lies.
		// A World's land is laid out for its atlas and its share of land; how many Continents divide it is the areas' to say.
		boundary: r.scale === 'world' ? [r.extent, r.detail, r.land] : r.scale === 'continent' ? [r.size ?? r.extent, r.detail, p.temperature, r.size ? 'sized' : 'framed'] : r.scale === 'country' && r.size ? [r.size, r.detail, c.landform, p.coastDirection, 'sized'] : r.scale === 'region' && r.size ? [r.size, r.extent, r.detail, c.landform, p.coastDirection, 'sized'] : [r.extent, r.detail, c.landform, p.coastDirection],
		// Structural relief consumes physical footprint as well as mesh detail (via Boundary).
		// Local markers preserve earlier accepted geography until explicit regeneration.
		elevation: [c.mountainRanges, p.ruggedness, p.mountainCoverage, p.ridgeDirection, r.extent, 'structural-relief-1'],
		water: [c.lakes, p.wetness], rivers: [c.rivers, p.riverProminence, 'headwaters'],
		// Local Climate/Terrain revisions stale cover and its dependents; accepted upstream
		// physical geography keeps its keys until explicitly changed. Presets shape continuous climate.
		climate: [p.temperature, p.moisture, p.wetness, p.biome, r.extent, BIOME_CLIMATE_REVISION], terrain: p.biome === 'balanced' ? [p.forest, p.biome] : [p.forest, p.biome, 'biome-range', p.moisture, p.temperature],
		// Settlement-only revision: accepted geography keeps its keys. Size-aware targets consume the physical frame.
		settlements: [r.locations ?? DEFAULT_LOCATION_COUNTS, r.scale === 'country' ? 'regional-centres-7' : r.scale === 'region' ? 'settlement-density-6' : r.scale === 'continent' ? 'country-centres-2' : 'habitable-2', 'cross-scale-settlements-1', ...(r.settlementCounts ? [r.settlementCounts, r.extent] : r.scale === 'continent' ? [r.extent] : [])], subdivisions: r.scale === 'continent' ? [r.divisions ?? 'size-aware', r.regions, r.extent, 'child-frames-1'] : r.scale === 'world' ? [r.divisions, r.extent, 'child-frames-1'] : r.scale === 'country' && r.divisions === undefined ? ['size-aware', r.extent] : [r.divisions ?? 0],
		// Seeded alternatives and city-oriented demand change Routes only; physical layer keys stay unchanged.
		routes: [routeDensity(r), r.scale === 'country' ? 'country-network-1' : 'network-4'],
		// A City's streets and districts consume the accepted settlement's layout inputs and the frame they are laid out in, never the whole profile.
		urban: [URBAN_REVISION, config.settlement ? urbanInputs(config.settlement) : null, r.extent, ...(config.localPoint ? [config.localPoint] : [])],
		// A Village's structure consumes its accepted request (profile and population reading) and the frame it is laid out in.
		village: [VILLAGE_ENGINE, config.village ? [config.village.profile, config.village.population, config.village.detailSalt ?? 0, ...(config.village.localPoint ? [config.village.localPoint] : [])] : null, r.extent],
	};
	// Only the affected City street layouts become stale; preserve the frozen random namespace and all physical keys.
	if (kind === 'urban' && config.settlement && ['full', 'partial', 'multiple'].includes(config.settlement.profile.walls)) values.urban = [...values.urban as unknown[], 'inner-town-wall-access-1'];
	// Arterials (2026-11-13): inherited roads join the City's own principal network at its edge instead of meeting in the market.
	// Revision 2 (2026-11-14): main streets laid toward roads, led on to the City's edge, and main rank kept to the market.
	if (kind === 'urban' && config.settlement && config.inherited?.anchors.some(anchor => anchor.ref.type === 'road')) values.urban = [...values.urban as unknown[], 'city-arterials-2'];
	// Walls across water (2026-11-14): a defensive course may cross a stream or river, so every fortified layout is laid out again.
	if (kind === 'urban' && config.settlement && (config.settlement.profile.walls !== 'none' || config.settlement.profile.fortifications !== 'none')) values.urban = [...values.urban as unknown[], 'walls-across-water-1'];
	if (kind === 'urban' && config.settlement && config.settlement.profile.fortifications !== 'none' && !config.inherited?.anchors.some(anchor => anchor.ref.type === 'road')) values.urban = [...values.urban as unknown[], 'roadless-fortified-access-1'];
	if (kind === 'urban') values.urban = [...values.urban as unknown[], 'city-clustered-demand-2'];
	// Town bridges (2026-11-14): a City bridges the streams that run through it and grows on both banks. The key cannot see
	// whether a City's ground has a stream, so every City layout is stale once; one without a stream regenerates as it was.
	if (kind === 'urban') values.urban = [...values.urban as unknown[], 'town-bridges-1'];
	// Standalone roads to the frame (2026-11-15): a standalone City's main streets that leave the town run on to the frame.
	if (kind === 'urban' && config.settlement && r.scale === 'city' && r.local && !config.inherited) values.urban = [...values.urban as unknown[], 'standalone-frame-roads-1'];
	// Docks by size and trade (2026-12-27): a City by a sea or lake is laid out with as many docks as it needs. Every other City keeps its key.
	if (kind === 'urban' && byStandingWater(config)) values.urban = [...values.urban as unknown[], 'harbour-docks-1'];
	if (kind === 'terrain') values.terrain = [values.terrain, r.extent, 'relative-relief-1', cover];
	if (kind === 'settlements' && !config.imported && (r.scale === 'region' || r.scale === 'country')) values.settlements = [ ...(values.settlements as unknown[]), 'localized-forests-1' ];
	// A standalone settlement's relief is restated for its frame and may carry its own river and lake basin: its relief and the water that
	// follows consume those choices. Every other map's keys are exactly what they were.
	if (r.scale === 'city' && r.local && (kind === 'elevation' || kind === 'water' || kind === 'rivers')) values[kind] = [values[kind], 'standalone-2', r.local, c.landform, p.coastDirection, c.lakes];
	if (kind === 'climate' && r.scale === 'world') values.climate = [values.climate, 'world-belts-1'];
	// Fit an independent Country's coast around wholly inland children. Earlier accepted boundaries remain stored;
	// this local revision makes the changed coast and its dependents stale until explicit regeneration.
	if (kind === 'boundary' && r.scale === 'country' && !config.inherited && c.landform !== 'landlocked' && config.protected?.length
		&& config.protected.every(patch => !patch.anchors.some(anchor => anchor.ref.type === 'land' && anchor.geometry.shape === 'field' && anchor.geometry.samples.some(sample => sample.value === 0)))) values.boundary = [values.boundary, 'inland-coast-1'];
	if (kind === 'boundary' && r.scale === 'country' && r.size && (c.landform === 'island' || c.landform === 'unconstrained') && !config.inherited && !config.protected?.length && !config.authoredBoundary && !config.imported && made !== EARLIER_TERRITORY) values.boundary = [values.boundary, ISLAND_SPAN];
	// A Country bounded by its coast has no outline of its own, and a drawn, imported or inherited one is given. Existing Countries keep theirs.
	if (kind === 'boundary' && r.scale === 'country' && c.landform !== 'island' && !config.inherited && !config.authoredBoundary && !config.imported && !made) values.boundary = [values.boundary, COUNTRY_TERRITORY];
	if (kind === 'water' && config.inherited) values.water = [values.water, 'inherited-courses-1'];
	if (kind === 'water' && config.protected?.length) values.water = [values.water, 'kept-outlets-1'];
	// Protected fine-scale cities represent their Region even where coarse suitability cannot resolve their pocket.
	if (kind === 'settlements' && r.scale === 'country' && r.settlementCounts && config.protected?.length) values.settlements = [values.settlements, 'kept-city-1', ...(!config.imported ? ['forest-kept-placement-1'] : [])];
	// An independent Region's territorial boundary consumes its initial physical scaffold as well
	// as its coast. Layer salts are deliberately absent: selective physical rerolls never reshape territory.
	if (r.scale === 'region' && !config.inherited) values.boundary = [values.boundary, c.mountainRanges, c.lakes, c.rivers,
		p.ruggedness, p.mountainCoverage, p.ridgeDirection, p.wetness, p.riverProminence,
		// A drawn outline, an imported one and an island's coast are not made from neighbours.
		config.authoredBoundary || config.imported || c.landform === 'island' ? EARLIER_TERRITORY : made ?? (c.landform === 'landlocked' ? TERRITORY_REVISION : COAST_REVISION)];
	if (kind === 'subdivisions' && (r.scale === 'country' || r.scale === 'continent') && config.protected?.length && made !== EARLIER_DIVISION) values.subdivisions = [values.subdivisions, DIVISION_REVISION];
	// A linked child's physical layers also consume what it inherits. An unlinked map's keys are exactly what they were.
	// Under contract 2 the ground makes room for the places it was handed, but they are no part of its key: a site added on the parent makes no ground stale and gives a locked seed no other.
	const held = config.inherited, inherited = held && (['boundary', 'elevation', 'water', 'rivers'] as readonly string[]).includes(kind) ? [['inherited', held.footprintHash, held.continuityRevision, held.anchors.filter(anchor => !['temperature', 'moisture'].includes(anchor.ref.type) && (kind === 'elevation' || !isMountainAnchor(anchor.ref.type)) && (kind !== 'boundary' || !isUndrawnRiver(anchor.ref.type)) && (kind === 'water' || !isSeaDepth(anchor.ref.type)) && !isRouteAnchor(anchor.ref.type) && !isSettlementAnchor(anchor.ref.type) && !isNaturalArea(anchor.ref.type) && !anchor.attributes?.settled).map(anchor => anchor.ref.hash), ...(held.outlineHash ? [held.outlineHash] : []), ...(held.first ? ['own-interior-1'] : [])]]
		// A Continent generated inside a World takes its latitude from where its area lies there, which its climate reads.
		// Streets meet the Region roads a City was handed and start from its own point: the one layer that consumes those anchors.
		: held && (kind === 'urban' || kind === 'village') ? [['settlement-anchors', held.anchors.filter(anchor => isSettlementAnchor(anchor.ref.type)).map(anchor => anchor.ref.hash)]]
		: held && kind === 'climate' ? [['climate-envelope', held.latitude ?? null, held.anchors.filter(anchor => ['temperature', 'moisture'].includes(anchor.ref.type)).map(anchor => anchor.ref.hash), ...(held.first ? ['own-interior-1'] : [])]] : [];
	// A map generated around existing child maps consumes what they show and where they lie: its ground, its water and the areas that are theirs.
	// Climate consumes the full signature. Country/Continent physical keys keep their
	// pre-climate projection hash; climate-only refresh cannot reroll accepted geography.
	// World retains its established full projection hash contract. A block of contract 2 is read in another way, which its mark says, and on every
	// scale its climate is an input of Climate alone and its mountains of Elevation alone.
	const kept = config.protected?.length && ((['boundary', 'elevation', 'water', 'rivers', 'subdivisions'] as readonly string[]).includes(kind) || kind === 'climate') ? [['protected', config.protected.map(patch => contractOf(patch) >= 2 ? [patch.objectId, patch.offsetKm, projectionHash(patch.childKm, patch.footprint, patch.anchors.filter(anchor => !isRouteAnchor(anchor.ref.type) && (kind === 'climate' || !['temperature', 'moisture'].includes(anchor.ref.type)) && (kind === 'elevation' || !isMountainAnchor(anchor.ref.type)))), 'goes-on-2'] : [patch.objectId, patch.offsetKm, kind === 'climate' || r.scale === 'world' ? projectionHash(patch.childKm, patch.footprint, patch.anchors.filter(anchor => !isRouteAnchor(anchor.ref.type))) : projectionHash(patch.childKm, patch.footprint, patch.anchors.filter(anchor => !['temperature', 'moisture'].includes(anchor.ref.type) && !isRouteAnchor(anchor.ref.type)))])]] : [];
	return JSON.stringify([...(r.scale === 'city' ? ['city-v2', CITY_V2_PIPELINE] : r.scale === 'world' ? ['world-v2', WORLD_V2_PIPELINE] : r.scale === 'continent' ? ['continent-v2', CONTINENT_V2_PIPELINE] : r.scale === 'country' ? ['country-v2', COUNTRY_V2_PIPELINE] : ['region-v2', REGION_V2_PIPELINE]), seed, kind, config.salts[kind as V2Layer | 'routes' | 'urban' | 'village'] ?? 0, values[kind as V2Layer | 'routes' | 'urban' | 'village'], ...inherited, ...kept, ...(kind === 'boundary' && config.protected?.some(patch => patch.sea) ? [['inland-seas-1', config.protected.flatMap(patch => patch.sea ? [patch.sea === 'lake' ? `${patch.objectId}:lake` : patch.objectId] : [])]] : []), ...(kind === 'boundary' && !config.inherited && inlandWaterOf(config) ? [['inland-water-1', inlandWaterOf(config)]] : []), ...(kind === 'boundary' && config.authoredBoundary ? [['authored-boundary-1', config.authoredBoundary]] : []), ...(config.imported ? [['imported', config.imported.format, config.imported.adapter, config.imported.sourceSha256]] : []), ...(kind === 'routes' && (held?.anchors.some(a => isRouteAnchor(a.ref.type)) || config.protected?.some(p => p.anchors.some(a => isRouteAnchor(a.ref.type)))) ? [['route-continuity-1', held?.anchors.filter(a => isRouteAnchor(a.ref.type)).map(a => a.ref.hash) ?? [], config.protected?.map(p => [p.childMapId, p.offsetKm, p.anchors.filter(a => isRouteAnchor(a.ref.type)).map(a => a.ref.hash)]) ?? []]] : []), ...influenceKeyPart(config.influence, kind, !!config.authoredBoundary)]);
}
/** The key a stored layer is held against. Terrain keeps the cover rules it was made by, an independent Region its outline and a map around existing child maps its division: earlier rules are no reason to call a map, or the streets and routes on it, out of date. */
export function v2CurrentKey(seed: string, config: GenerationV2, layer: { kind: string; generatedWith?: { key?: string } }): string {
	return v2LayerKey(seed, config, layer.kind as MapLayerKind, madeBy(layer.kind, layer.generatedWith?.key ?? ''));
}
/** A layer's key as its random streams read it. A drawing identifies a layer's inputs but must never reseed them: an edit keeps its seed's coast, mesh and noise, so revisions can be compared.
 * So with the rules of an outline: a locked seed keeps its mesh and coast under new ones.
 * So with the depth of the parent's sea, which says how the water is drawn: a locked seed keeps its lakes, and the rivers that follow from them.
 * So with the inland water a recipe asks for: the same seed gives the same map, with that water in it. And whether a child map's sea closes as an inland sea or as a large lake: its place and shape are the same. */
export function v2SeedKey(seed: string, config: GenerationV2, kind: MapLayerKind): string {
	const { influence: _input, ...stored } = config, dry = stored.recipe.scale === 'country' && stored.recipe.constraints.landform === 'landlocked';
	const given: typeof stored = stored.protected?.some(patch => patch.sea === 'lake') ? { ...stored, protected: stored.protected.map(({ sea, ...patch }) => sea && !(dry && sea === 'lake') ? { ...patch, sea: 'inland' } : patch) } : stored, held = given.inherited, own = inlandWaterOf(given) ? { ...given, recipe: { ...given.recipe, constraints: { ...given.recipe.constraints, inlandWater: undefined } } as V2Recipe } : given;
	return v2LayerKey(seed, held?.anchors.some(anchor => isSeaDepth(anchor.ref.type)) ? { ...own, inherited: { ...held, anchors: held.anchors.filter(anchor => !isSeaDepth(anchor.ref.type)) } } : own, kind, kind === 'boundary' ? EARLIER_TERRITORY : undefined);
}
export function isRegionV2(doc: Pick<MapDocument, 'generator'>): boolean { return doc.generator.id === 'region-v2'; }
/** Version the additional settlement metadata without changing established independent placement streams. */
export function v2LocationPlacementKey(key: string): string {
	if (!key.startsWith('[')) return key;
	const parts = JSON.parse(key) as unknown[];
	if (parts[3] === 'settlements' && Array.isArray(parts[5])) {
		// Protected Countries wrap these values in kept-city metadata. Forest metadata
		// must not reseed their points; preserve the wrapper's established namespace.
		const withoutForests = (values: readonly unknown[]): unknown[] => values.filter(value => value !== 'localized-forests-1' && value !== 'forest-kept-placement-1').map(value => Array.isArray(value) ? withoutForests(value) : value);
		parts[5] = withoutForests(parts[5].filter(value => value !== 'cross-scale-settlements-1'));
	}
	return JSON.stringify(parts);
}
/** Frame safety versions accepted Areas metadata, but compatible literal-count geography retains
 * its established seeded growth. Refinement consumes this same stream only where a frame cannot fit. */
export function v2AreaGrowthKey(seed: string, config: GenerationV2): string {
	const key = v2LayerKey(seed, config, 'subdivisions', EARLIER_DIVISION), r = config.recipe;
	if (r.divisions === undefined || r.scale !== 'continent' && r.scale !== 'world') return key;
	const parts = JSON.parse(key) as unknown[];
	parts[5] = r.scale === 'continent' ? [r.divisions, r.regions] : [r.divisions];
	return JSON.stringify(parts);
}
/** Stored pipeline order: a Region's Locations metadata precedes Areas, with Forest/point allocation after topology is ready;
 * every larger scale's Areas precede its Locations. */
export function v2Layers(recipe: Pick<V2Recipe, 'scale'>): readonly V2Layer[] { return recipe.scale === 'city' ? CITY_V2_LAYERS : recipe.scale === 'region' ? REGION_V2_LAYERS : COUNTRY_V2_LAYERS; }
/** How a map's physical extent sets what is significant enough to become a persisted semantic object. The fields, the mesh
 * and the detail preset are the same at any extent; a map that covers more ground keeps only larger rivers and terrain
 * masses and spans more latitude. A Region reads every value as it always did, so its output is unchanged. `coarse` runs
 * from 0 at about 300 km (Region scale) to 1 at about 3,000 km. */
export interface SemanticResolution { /** A World or a City: what a height gradient per map height counts for as a slope. Its map height is the meridian, so the fall between two cells that is a cliff on a Continent is a gentle rise there. Absent: 1. */ slope?: number; coarse: number; /** Multiplier of the smallest runoff a stream needs to be a river. */ river: number; /** Of its shortest length. */ reach: number; /** Of the smallest terrain mass. */ mass: number; /** Temperature change across the map's height. */ latitude: number; }
export function semanticResolution(recipe: Pick<V2Recipe, 'scale' | 'extent'> & { size?: { widthKm: number; heightKm: number } }): SemanticResolution {
	if (recipe.scale === 'region') return { coarse: 0, river: 1, reach: 1, mass: 1, latitude: .1 };
	// A City reads its ground as finely as a Region does. Its map height is a few kilometres, so the same fall per map height is
	// a far steeper slope on the ground: slopes are restated against a Region's nominal 180 km, and latitude does not vary across it.
	if (recipe.scale === 'city') return { coarse: 0, river: 1, reach: 1, mass: 1, latitude: 0, slope: 180 / recipe.extent.heightKm };
	// A World is the coarsest reading there is, at any circumference: only the greatest rivers of each landmass and the broadest
	// terrain masses persist. Its runoff is shared among several landmasses, so a river is measured against less of it than a
	// Continent's, and a length on its atlas is already thousands of kilometres. Latitude is the atlas' own (`maps-world-v2.ts`).
	// The smallest terrain mass is a share of the whole mesh, and a World's land is under a third of it, in several landmasses: a larger
	// share made every landmass one cover, by merging away the varied ground the fields had made. A mass of four cells at Fine is still
	// more than half a million square kilometres.
	if (recipe.scale === 'world') return { coarse: 1, river: 2.5, reach: 1, mass: .1, latitude: 1, slope: .35 };
	if (recipe.scale === 'continent') {
		// A Continent shows only what matters across a continent, whatever its size: `broad` runs from 0 at about 1,500 km to 1 at
		// about 12,000 km, and a larger one emphasizes broader structures instead of multiplying local detail.
		const land = recipe.size ?? recipe.extent, broad = Math.max(0, Math.min(1, Math.log(Math.sqrt(land.widthKm * land.heightKm) / 1500) / Math.log(8)));
		return { coarse: .75 + .25 * broad, river: 3 + 3 * broad, reach: 1.6 + .5 * broad, mass: 1.4 + 1.2 * broad, latitude: Math.max(.1, Math.min(.85, recipe.extent.heightKm / 1000 * .12)) };
	}
	// The Country's own size where the recipe has it; latitude runs across the whole frame.
	const ground = recipe.size ?? recipe.extent, coarse = Math.max(0, Math.min(1, Math.log(Math.sqrt(ground.widthKm * ground.heightKm) / 300) / Math.log(10)));
	return { coarse, river: 1 + 2 * coarse, reach: 1 + .6 * coarse, mass: 1 + 2.5 * coarse, latitude: Math.max(.03, Math.min(.6, recipe.extent.heightKm / 1000 * .15)) };
}
export type PhysicalCalibration = { type: 'planar'; widthKm: number; heightKm: number } | { type: 'sphere'; radiusKm: number };
export function distanceProvider(calibration: PhysicalCalibration): { distance: (a: MapPoint, b: MapPoint) => number; length: (points: readonly MapPoint[]) => number } {
	const values = calibration.type === 'planar' ? [calibration.widthKm, calibration.heightKm] : [calibration.radiusKm];
	if (values.some(v => !Number.isFinite(v) || v <= 0)) throw new Error('Physical calibration must be positive and finite.');
	const distance = (a: MapPoint, b: MapPoint): number => {
		if (calibration.type === 'planar') return Math.hypot((b[0] - a[0]) * calibration.widthKm, (b[1] - a[1]) * calibration.heightKm);
		const latA = (.5 - a[1]) * Math.PI, latB = (.5 - b[1]) * Math.PI;
		const h = Math.sin((latB - latA) / 2) ** 2 + Math.cos(latA) * Math.cos(latB) * Math.sin((b[0] - a[0]) * Math.PI) ** 2;
		return 2 * calibration.radiusKm * Math.asin(Math.sqrt(Math.min(1, h)));
	};
	return { distance, length: points => points.slice(1).reduce((sum, p, i) => sum + distance(points[i]!, p), 0) };
}
