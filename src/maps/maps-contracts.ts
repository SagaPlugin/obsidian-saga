import { COUNTRY_LAYER_KINDS, REGION_LAYER_KINDS, CONTINENT_LAYER_KINDS, WORLD_LAYER_KINDS, DEFAULT_COUNTRY_SETTINGS, DEFAULT_REGION_SETTINGS, DEFAULT_CONTINENT_SETTINGS, DEFAULT_WORLD_SETTINGS, validateCountrySettings, validateRegionSettings, validateContinentSettings, validateWorldSettings, type MapDocument, type MapScale, type MapSettings, type MapLayerKind } from './maps-model';

export interface ScaleContract {
	scale: MapScale; locationKind: string; generatorId: string; generatorVersion: 1;
	available: boolean; layers: readonly MapLayerKind[]; childKind: string;
	defaults: MapSettings | null; validateSettings: (value: unknown) => void;
	importance: 'detailed' | 'major' | 'continental' | 'global';
	representation: 'normalized-local' | 'rectangular-atlas';
	dependencies: Readonly<Partial<Record<MapLayerKind, readonly MapLayerKind[]>>>;
	entryPoint: 'generateRegion' | 'generateCountry' | 'generateContinent' | 'generateWorld' | 'generateCityV2' | null;
}
export const REGION_DEPENDENCIES: Readonly<Record<typeof REGION_LAYER_KINDS[number], readonly typeof REGION_LAYER_KINDS[number][]>> = {
	boundary: [], elevation: [], water: ['elevation'], rivers: ['elevation'], terrain: ['elevation'], settlements: ['water', 'rivers', 'terrain'],
} as const;
/** Climate consumes accepted height/water/river cells; terrain classifies their climate samples. */
export const CONTINENT_DEPENDENCIES = {
	boundary: [], elevation: ['boundary'], water: ['elevation'], rivers: ['elevation', 'water'], climate: ['elevation', 'water', 'rivers'],
	terrain: ['elevation', 'water', 'climate'], subdivisions: ['boundary'], settlements: ['terrain'], routes: ['settlements', 'terrain'],
} as const;
export const WORLD_DEPENDENCIES = {
	boundary: [], elevation: ['boundary'], water: ['elevation'], rivers: ['elevation', 'water'], climate: ['elevation', 'water', 'rivers'],
	terrain: ['elevation', 'water', 'climate'], subdivisions: ['boundary'],
} as const;
export const COUNTRY_DEPENDENCIES = {
	boundary: [], elevation: ['boundary'], water: ['elevation'], rivers: ['elevation', 'water'], terrain: ['elevation', 'water', 'rivers'],
	subdivisions: ['boundary'], settlements: ['terrain'], routes: ['settlements', 'terrain'],
} as const;
/** Contracts select independent orchestration modules; unavailable scales never fall through to Region. */
export const MAP_SCALE_CONTRACTS: Readonly<Record<MapScale, ScaleContract>> = {
	region: { scale: 'region', locationKind: 'Region', generatorId: 'saga-region', generatorVersion: 1, available: true,
		layers: REGION_LAYER_KINDS, childKind: 'Region', defaults: DEFAULT_REGION_SETTINGS, validateSettings: validateRegionSettings, importance: 'detailed', representation: 'normalized-local', dependencies: REGION_DEPENDENCIES, entryPoint: 'generateRegion' },
	country: { scale: 'country', locationKind: 'Country', generatorId: 'saga-country', generatorVersion: 1, available: true,
		layers: COUNTRY_LAYER_KINDS, childKind: 'Region', defaults: DEFAULT_COUNTRY_SETTINGS, validateSettings: validateCountrySettings, importance: 'major', representation: 'normalized-local', dependencies: COUNTRY_DEPENDENCIES, entryPoint: 'generateCountry' },
	continent: { scale: 'continent', locationKind: 'Continent', generatorId: 'saga-continent', generatorVersion: 1, available: true,
		layers: CONTINENT_LAYER_KINDS, childKind: 'Country', defaults: DEFAULT_CONTINENT_SETTINGS, validateSettings: validateContinentSettings, importance: 'continental', representation: 'normalized-local', dependencies: CONTINENT_DEPENDENCIES, entryPoint: 'generateContinent' },
	world: { scale: 'world', locationKind: 'World', generatorId: 'saga-world', generatorVersion: 1, available: true,
		layers: WORLD_LAYER_KINDS, childKind: 'Continent', defaults: DEFAULT_WORLD_SETTINGS, validateSettings: validateWorldSettings, importance: 'global', representation: 'rectangular-atlas', dependencies: WORLD_DEPENDENCIES, entryPoint: 'generateWorld' },
	// A City has a V2 generator only, is generated from the Region that holds it (`maps-city-v2.ts`) and holds no child maps.
	city: { scale: 'city', locationKind: 'City', generatorId: 'city-v2', generatorVersion: 1, available: true,
		// Its layers and their dependencies are V2's own (`mapLayerKinds`, `mapDependencies`), read when a document asks for them.
		layers: ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain'], childKind: '', defaults: DEFAULT_REGION_SETTINGS, validateSettings: validateRegionSettings, importance: 'detailed', representation: 'normalized-local', dependencies: {}, entryPoint: 'generateCityV2' },
};
export function scaleForLocation(kind: unknown): MapScale | null {
	return Object.values(MAP_SCALE_CONTRACTS).find(contract => contract.available && contract.locationKind === kind)?.scale ?? null;
}
export function mapLayerKinds(doc: Pick<MapDocument, 'scale'> & Partial<Pick<MapDocument, 'generator' | 'layers'>>): readonly MapLayerKind[] { return doc.generator?.id === 'city-v2' ? doc.generator.v2?.village ? CITY_V2_VILLAGE_LAYERS : urbanised(doc.generator.v2) ? CITY_V2_URBAN_LAYERS : CITY_V2_LAYERS : doc.generator?.id === 'world-v2' ? WORLD_V2_LAYERS : doc.generator?.id === 'continent-v2' ? holdsHandedRoads(doc) ? CONTINENT_V2_ROUTED_LAYERS : CONTINENT_V2_LAYERS : doc.generator?.id === 'country-v2' ? COUNTRY_V2_ROUTED_LAYERS : doc.generator?.id === 'region-v2' ? REGION_V2_ROUTED_LAYERS : MAP_SCALE_CONTRACTS[doc.scale].layers; }
/** Every V2 scale reads its layers the same way; only the order they are generated in differs. */
export function mapDependencies(doc: MapDocument): ScaleContract['dependencies'] { return doc.generator.id === 'region-v2' || doc.generator.id === 'country-v2' || doc.generator.id === 'continent-v2' && mapLayerKinds(doc).includes('routes') ? { ...v2Dependencies(doc.generator.v2!.recipe), routes: routeDependencies(doc.generator.v2!.recipe) } : doc.generator.v2 ? v2Dependencies(doc.generator.v2.recipe) : MAP_SCALE_CONTRACTS[doc.scale].dependencies; }
import { holdsHandedRoads, CITY_V2_LAYERS, CITY_V2_URBAN_LAYERS, CITY_V2_VILLAGE_LAYERS, urbanised, CONTINENT_V2_LAYERS, COUNTRY_V2_LAYERS, REGION_V2_LAYERS, routeDependencies, WORLD_V2_LAYERS, v2Dependencies } from './landscape/maps-v2-recipe';
/** Region/Country V2 regenerable layers: its physical stages, Locations and Areas, then the automatic route network that reads
 * them. Routes are generated by `maps-route-generation.ts`, after the physical generator, and are no stage of it. */
const REGION_V2_ROUTED_LAYERS: readonly MapLayerKind[] = [...REGION_V2_LAYERS, 'routes'];

const COUNTRY_V2_ROUTED_LAYERS: readonly MapLayerKind[] = [...COUNTRY_V2_LAYERS, 'routes'];
const CONTINENT_V2_ROUTED_LAYERS: readonly MapLayerKind[] = [...CONTINENT_V2_LAYERS, 'routes'];
