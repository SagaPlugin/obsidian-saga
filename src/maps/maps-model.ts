import { validatePartition } from './maps-topology';
import type { GenerationV2 } from './landscape/maps-v2-recipe';
import { DEFAULT_CITY_RECIPE, DEFAULT_CONTINENT_RECIPE, DEFAULT_COUNTRY_RECIPE, DEFAULT_WORLD_RECIPE, generationV2, REGION_V2_LAYERS, REGION_V2_PHYSICAL_LAYERS, V2_SCALES } from './landscape/maps-v2-recipe';
import type { V2Simulation } from './landscape/maps-region-v2';
import type { PolygonArea } from './landscape/maps-v2-mesh';
import { validAreas, validateV2Document } from './landscape/maps-v2-validation';
import { validateAreas } from './landscape/maps-v2-areas';
import { packV2, unpackV2 } from './landscape/maps-v2-pack';
import { validateContinuity, validateInherited, validateProtected, type MapContinuity } from './landscape/maps-continuity';
import { validateRoutes, type RouteGraph } from './routes/maps-routes';
import { validateMunicipal, validateUrban, type MunicipalArea, type UrbanGeometry } from './city/maps-city';
import { validateProjection, type CityProjection } from './city/rendering/maps-city-projection';
import { validateVillage, type VillageLayer } from './village/maps-village';
import type { VillageProjection } from './village/maps-village-projection';
import { isImageMap, validateImageMap, type MapRecord } from './image/maps-image-model';
export interface MapOwner { kind: 'project' | 'series'; id: string; }
/** Presentation overlays a named view can switch on beside its layers. They draw from a layer's data without being one:
 * contour lines read the elevation layer, whether or not its shading is shown. `empty-outside` is a linked child's choice
 * to leave the ground beyond its footprint plain instead of showing its parent map there (parent context is the default,
 * so the choice stored is the exception). `districts` tints a City map's ground by what each district is for, beneath its
 * buildings: it reads the urban layer and derives nothing while off. `forest-cartography` draws only placed Forest
 * semantic areas on procedural Region/Country, independently of Areas visibility; `mountain-cartography` likewise draws
 * placed Mountain semantic areas. `cartography-areas` / `cartography-areas-hidden` show or hide the Forest and Mountain
 * semantic areas themselves (fills, outlines, labels, hit testing) independently of Areas; with neither, those areas follow
 * Areas, as every view saved before the choice existed did (`cartographyAreasShown`). `ground-cartography-hidden` is a City
 * or Village view's choice to leave out its ground cartography, which is drawn unless the view says so. V2 only; absent means none. */
export const MAP_OVERLAYS = ['contours', 'empty-outside', 'districts', 'forest-cartography', 'mountain-cartography', 'cartography-areas', 'cartography-areas-hidden', 'ground-cartography-hidden'] as const;
export type MapOverlay = typeof MAP_OVERLAYS[number];
/** Overlays that only decide which areas are drawn: they never change the physical presentation. */
export const AREA_VISIBILITY_OVERLAYS: readonly MapOverlay[] = ['cartography-areas', 'cartography-areas-hidden'];
/** Whether a view shows Forest and Mountain semantic areas: its explicit choice, else whatever it shows of Areas. */
export function cartographyAreasShown(view: Pick<MapView, 'overlays'>, areasShown: boolean): boolean {
	return view.overlays?.includes('cartography-areas') ? true : view.overlays?.includes('cartography-areas-hidden') ? false : areasShown;
}
/** Cartographic styles a City view can be drawn in (`maps-city-cartography.ts`). Presentation only: a style draws the same
 * derived geometry and never changes or regenerates it. City V2 maps only; absent means `illustrated`. */
export const CITY_CARTOGRAPHY = ['illustrated', 'atlas', 'survey'] as const;
export type CityCartography = typeof CITY_CARTOGRAPHY[number];
export interface MapView { id: string; name: string; visibleLayers: string[]; overlays?: MapOverlay[]; cartography?: CityCartography; }
export type MapPoint = [number, number];
export type MapGeometry = { type: 'point'; point: MapPoint } | { type: 'polyline' | 'polygon'; points: MapPoint[] } | { type: 'multipolygon'; polygons: PolygonArea[] };
export type PlacementState = 'unplaced' | 'generated' | 'pinned';
export interface MapFeature { id: string; kind: string; geometry: MapGeometry; value?: number; climate?: { temperature: number; moisture: number }; flow?: number; /** An imported river's own name. */ name?: string; }
/** What a map-owned name may be: identity stays the ID, so names may repeat. */
export const MAP_NAME_MAX = 120;
export const validMapName = (value: unknown): value is string => typeof value === 'string' && !!value && value === value.trim() && value.length <= MAP_NAME_MAX && !/\p{Cc}/u.test(value);
export interface MapObject { id: string; kind: string; origin: 'generated' | 'authored'; geometry: MapGeometry | null;
	icon?: string; lorePath?: string; placementState: PlacementState; needsAttention?: string;
	/** Image-only authored polygons use the same area roles; generated roles remain cell-owned. */ areaRole?: 'administrative' | 'semantic';
	/** Classification of a V2 object, generated or authored. `importance` is how much the place matters on this map (1 national, 2 regional,
	 * 3 local), whatever Lore kind or population it later gets; `feature` is the physical or built thing it stands for
	 * (`capital`, `port`, `range`, `forest`, `pass`). Both are spatial data: they decide detail and a display label, never Lore. */
	importance?: number; feature?: string;
	/** Provisional map-owned settlement population; explicit Lore Population remains authoritative. */
	generatedPopulation?: number;
	/** A map-owned name, from an import or a Rename. Lore's title wins while the object is linked; the name stays, so Unlink returns to it. */
	name?: string; }
export interface MapLayer { id: string; kind: string; revision: number; dependsOn: { layerId: string; revision: number }[]; features: MapFeature[];
	generatedWith?: { seed: string; settings: MapSettings; key?: string }; partition?: MapPartition; simulation?: V2Simulation; areas?: MapAreas; routes?: RouteGraph; municipal?: MunicipalArea; urban?: UrbanGeometry; village?: VillageLayer; }
/** Authoritative area topology of a V2 map, held by its `subdivisions` layer: which cells of the hidden mesh each area
 * object owns. Administrative areas share one `owner` array (a cell has one owner or none, so they cannot overlap and a
 * border has no second copy to drift); semantic areas are independent cell sets that may overlap anything. Every area
 * object's MultiPolygon is derived from its cells (`maps-v2-areas.ts`) and validated against them. */
export interface MapAreas { siteCount: number; /** Per mesh cell: index into `administrative`, or -1 for none. */ owner: number[]; administrative: string[]; semantic: { objectId: string; cells: number[] }[]; }
export interface RegionSettings { cells: number; settlements: number; waterLevel: number; }
export interface CountrySettings extends RegionSettings { regions: number; ruggedness: number; routes: number; }
export interface ContinentSettings extends RegionSettings { countries: number; ruggedness: number; routes: number; latitudeCenter: number; latitudeSpan: number; moisture: number; }
export interface WorldSettings extends RegionSettings { continents: number; landCoverage: number; ruggedness: number; moisture: number; }
export type MapSettings = RegionSettings | CountrySettings | ContinentSettings | WorldSettings;
/** `city` has a V2 generator only (`city-v2`): there is no legacy City map. */
export type MapScale = 'region' | 'country' | 'continent' | 'world' | 'city';
export interface MapPartition { cells: number; childKind: 'region' | 'country' | 'continent'; domain: number[]; areas: { objectId: string; cells: number[] }[]; }
/** Parent object → child map: the only persisted hierarchy authority. `continuity` is the optional cross-scale record of
 * a linked V2 pair (`maps-continuity.ts`); absent, the two maps' geometry is independent, as it always was. `projection`
 * is what a Region shows of a linked City or Village map (`maps-city-projection.ts`, `maps-village-projection.ts`): derived from that map, never an authority. */
export interface ChildMapBinding { objectId: string; childMapId?: string; continuity?: MapContinuity; projection?: CityProjection | VillageProjection; }
export interface MapDocument {
	/** Absence is the established generated mode; image records use MapRecord's other branch. */
	source?: never; image?: never; calibration?: never; routes?: never;
	version: 1; mapId: string; owner: MapOwner; locationPath: string; scale: MapScale; revision: number;
	generator: { id: 'saga-region' | 'saga-country' | 'saga-continent' | 'saga-world' | 'region-v2' | 'country-v2' | 'continent-v2' | 'world-v2' | 'city-v2'; version: 1; seed: string; settings: MapSettings; v2?: GenerationV2 };
	bounds: { min: MapPoint; max: MapPoint }; layers: MapLayer[]; objects: MapObject[];
	childMaps: ChildMapBinding[]; views: MapView[];
}
/** Selective Forest illustration/authoring belongs only to procedural Region and Country V2 maps. */
export function forestCartographySupported(doc: Pick<MapDocument, 'scale' | 'generator'>): boolean {
	return !!doc.generator.v2 && !doc.generator.v2.imported && (doc.scale === 'region' || doc.scale === 'country');
}
/** Mountain illustration/authoring has exactly Forest's source and scale boundary. */
export const mountainCartographySupported = forestCartographySupported;
/** The overlays a new procedural Region/Country view starts with. */
export const CARTOGRAPHY_OVERLAYS: MapOverlay[] = ['forest-cartography', 'mountain-cartography'];
export const REGION_LAYER_KINDS = ['boundary', 'elevation', 'water', 'rivers', 'terrain', 'settlements'] as const;
export type RegionLayerKind = typeof REGION_LAYER_KINDS[number];
export const COUNTRY_LAYER_KINDS = ['boundary', 'elevation', 'water', 'rivers', 'terrain', 'subdivisions', 'settlements', 'routes'] as const;
export const CONTINENT_LAYER_KINDS = ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain', 'subdivisions', 'settlements', 'routes'] as const;
export const WORLD_LAYER_KINDS = ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain', 'subdivisions'] as const;
export const LARGE_SCALE_LAYER_KINDS = [...COUNTRY_LAYER_KINDS, 'climate', 'labels'] as const;
/** `municipal` is a City V2 map's municipal semantic area and `urban` its generated streets and districts (`maps-city.ts`); `village` is a
 * Village map's generated structure (`maps-village.ts`). None is a layer of another scale. */
export type MapLayerKind = typeof LARGE_SCALE_LAYER_KINDS[number] | 'municipal' | 'urban' | 'village';
export const DEFAULT_REGION_SETTINGS: RegionSettings = { cells: 32, settlements: 24, waterLevel: 0.35 };
export const DEFAULT_COUNTRY_SETTINGS: CountrySettings = { cells: 32, settlements: 24, waterLevel: .3, regions: 8, ruggedness: .55, routes: 1 };
export const DEFAULT_CONTINENT_SETTINGS: ContinentSettings = { cells: 32, settlements: 12, waterLevel: .2, countries: 8, ruggedness: .65, routes: 1, latitudeCenter: 25, latitudeSpan: 90, moisture: .55 };
export const DEFAULT_WORLD_SETTINGS: WorldSettings = { cells: 32, settlements: 0, waterLevel: .2, continents: 5, landCoverage: .6, ruggedness: .6, moisture: .5 };
/** Partition kind is derived from scale, never a second semantic hierarchy. */
export function areaKind(scale: MapScale): MapPartition['childKind'] | null { return scale === 'country' ? 'region' : scale === 'continent' ? 'country' : scale === 'world' ? 'continent' : null; }
export function subdivisionCount(settings: MapSettings): number { return 'regions' in settings ? settings.regions : 'countries' in settings ? settings.countries : 'continents' in settings ? settings.continents : 0; }
export function mapId(prefix = 'map'): string { return `${prefix}-${crypto.randomUUID()}`; }
export function validVaultReference(value: unknown): value is string {
	return typeof value === 'string' && !!value && !/[\\\r\n]/u.test(value) && !value.startsWith('/')
		&& value.split('/').every(part => !!part && part !== '.' && part !== '..') && value.endsWith('.md');
}
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function requireValue(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(`Map needs repair: ${message}`); }
function validPoint(value: unknown): value is MapPoint { return Array.isArray(value) && value.length === 2 && value.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1); }
export function validGeometry(value: unknown): value is MapGeometry {
	if (!record(value)) return false;
	if (value.type === 'point') return validPoint(value.point);
	if (value.type === 'multipolygon') return validAreas(value.polygons);
	return (value.type === 'polygon' || value.type === 'polyline') && Array.isArray(value.points)
		&& value.points.length >= (value.type === 'polygon' ? 3 : 2) && value.points.every(validPoint)
		&& new Set(value.points.map(point => JSON.stringify(point))).size >= (value.type === 'polygon' ? 3 : 2);
}
export function validateRegionSettings(value: unknown): asserts value is RegionSettings {
	requireValue(record(value) && Number.isSafeInteger(value.cells) && Number(value.cells) >= 8 && Number(value.cells) <= 64
		&& Number.isSafeInteger(value.settlements) && Number(value.settlements) >= 0 && Number(value.settlements) <= 200
		&& typeof value.waterLevel === 'number' && value.waterLevel >= 0 && value.waterLevel <= 0.8, 'unsupported Region settings.');
}
export function validateCountrySettings(value: unknown): asserts value is CountrySettings {
	validateRegionSettings(value);
	requireValue(record(value) && Number.isSafeInteger(value.regions) && Number(value.regions) >= 2 && Number(value.regions) <= 24
		&& typeof value.ruggedness === 'number' && Number.isFinite(value.ruggedness) && value.ruggedness >= 0 && value.ruggedness <= 1
		&& typeof value.routes === 'number' && Number.isFinite(value.routes) && value.routes >= 0 && value.routes <= 2, 'unsupported Country settings.');
}
export function validateMapSettings(scale: MapScale, value: unknown): asserts value is MapSettings {
	// A City has no legacy settings of its own: it carries the Region block every document has.
	if (scale === 'region' || scale === 'city') validateRegionSettings(value);
	else if (scale === 'country') validateCountrySettings(value);
	else if (scale === 'continent') validateContinentSettings(value);
	else if (scale === 'world') validateWorldSettings(value);
	else throw new Error('Map needs repair: this scale generator is not implemented; no automatic conversion.');
}
function unit(value: unknown): boolean { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1; }
export function validateContinentSettings(value: unknown): asserts value is ContinentSettings {
	validateRegionSettings(value);
	requireValue(record(value) && Number.isSafeInteger(value.countries) && Number(value.countries) >= 2 && Number(value.countries) <= 24
		&& unit(value.ruggedness) && unit(value.moisture) && typeof value.routes === 'number' && Number.isFinite(value.routes) && value.routes >= 0 && value.routes <= 2
		&& typeof value.latitudeCenter === 'number' && Number.isFinite(value.latitudeCenter) && Math.abs(value.latitudeCenter) <= 75
		&& typeof value.latitudeSpan === 'number' && Number.isFinite(value.latitudeSpan) && value.latitudeSpan >= 10 && value.latitudeSpan <= 150, 'unsupported Continent settings.');
}
export function validateWorldSettings(value: unknown): asserts value is WorldSettings {
	validateRegionSettings(value);
	requireValue(record(value) && value.settlements === 0 && Number.isSafeInteger(value.continents) && Number(value.continents) >= 2 && Number(value.continents) <= 12
		&& typeof value.landCoverage === 'number' && Number.isFinite(value.landCoverage) && value.landCoverage >= .25 && value.landCoverage <= .85
		&& unit(value.ruggedness) && unit(value.moisture), 'unsupported World settings.');
}

/** Strict v1 boundary. Nothing is repaired, regenerated, or discarded during load. */
export function validateMap(value: unknown): asserts value is MapDocument {
	if (value && typeof value === 'object' && ('annotations' in value || 'views' in value && Array.isArray(value.views) && value.views.some(view => view && typeof view === 'object' && 'annotations' in view))) throw new Error('Map needs repair: retired annotation data was preserved. Back up this map JSON, then explicitly remove annotations and annotation view flags, or regenerate the disposable map.');
	requireValue(record(value), 'expected a JSON object.');
	requireValue(value.source === undefined && value.image === undefined && value.calibration === undefined && value.routes === undefined, 'image fields cannot accompany generated geography.');
	requireValue(value.version === 1, 'unsupported schema version; no automatic migration.');
	const ids = new Set<string>();
	const id = (raw: unknown) => { requireValue(typeof raw === 'string' && /^[a-zA-Z0-9_-]+$/u.test(raw) && !ids.has(raw), 'invalid or duplicate IDs.'); ids.add(raw); };
	id(value.mapId);
	requireValue(record(value.owner) && ['project', 'series'].includes(String(value.owner.kind)) && typeof value.owner.id === 'string' && !!value.owner.id, 'invalid owner.');
	requireValue(validVaultReference(value.locationPath) && ['region', 'country', 'continent', 'world', 'city'].includes(String(value.scale)) && Number.isSafeInteger(value.revision) && Number(value.revision) >= 0, 'invalid Location, scale or revision (unsupported scales require repair).');
	requireValue(record(value.generator) && (value.scale !== 'city' && value.generator.id === `saga-${String(value.scale)}` || ((V2_SCALES as readonly unknown[]).includes(value.scale) || value.scale === 'city') && value.generator.id === `${String(value.scale)}-v2`) && value.generator.version === 1 && typeof value.generator.seed === 'string', 'unsupported generator or scale mismatch.');
	const v2 = value.generator.id === 'region-v2' || value.generator.id === 'country-v2' || value.generator.id === 'continent-v2' || value.generator.id === 'world-v2' || value.generator.id === 'city-v2';
	requireValue(v2 || value.generator.v2 === undefined, 'V2 inputs require an explicit V2 generator.');
	validateMapSettings(value.scale as MapScale, value.generator.settings);
	requireValue(record(value.bounds) && JSON.stringify(value.bounds.min) === '[0,0]' && JSON.stringify(value.bounds.max) === '[1,1]', 'bounds must be normalized [0,1].');
	requireValue(Array.isArray(value.layers) && Array.isArray(value.objects) && Array.isArray(value.childMaps) && Array.isArray(value.views) && value.views.length, 'missing map collections.');
	const layers = new Map<string, number>(), kinds = new Set<string>();
	for (const layer of value.layers as unknown[]) {
		requireValue(record(layer), 'invalid layer.'); id(layer.id);
		const allowed = value.scale === 'city' ? [...REGION_V2_PHYSICAL_LAYERS, 'municipal', 'urban', 'village'] : v2 ? [...REGION_V2_LAYERS, ...(value.scale === 'region' || value.scale === 'country' || record(value.generator.v2) && (value.generator.v2.imported !== undefined && (value.scale === 'continent' || value.scale === 'world') || value.scale === 'continent' && value.generator.v2.inherited !== undefined) || v2 && value.scale === 'continent' && record(layer.generatedWith) && layer.kind === 'routes' ? ['routes'] : [])] : value.scale === 'region' ? REGION_LAYER_KINDS : value.scale === 'country' ? COUNTRY_LAYER_KINDS : value.scale === 'continent' ? CONTINENT_LAYER_KINDS : WORLD_LAYER_KINDS;
		requireValue(v2 || layer.simulation === undefined && layer.areas === undefined, 'V2 simulation and area topology require an explicit V2 generator.');
		requireValue(layer.municipal === undefined || value.scale === 'city' && layer.kind === 'municipal', 'a municipal area belongs to a City map’s municipal layer.');
		requireValue(layer.urban === undefined || value.scale === 'city' && layer.kind === 'urban', 'urban geometry belongs to a City map’s urban layer.');
		requireValue(layer.village === undefined || value.scale === 'city' && layer.kind === 'village', 'Village geometry belongs to a Village map’s village layer.');
		requireValue(typeof layer.kind === 'string' && (allowed as readonly string[]).includes(layer.kind) && !kinds.has(layer.kind), 'invalid/duplicate layer kind.'); kinds.add(layer.kind);
		requireValue(Number.isSafeInteger(layer.revision) && Number(layer.revision) > 0 && Array.isArray(layer.dependsOn) && Array.isArray(layer.features), 'invalid layer revision/dependencies.');
		layers.set(String(layer.id), Number(layer.revision));
		if (layer.generatedWith !== undefined) {
			requireValue(record(layer.generatedWith) && typeof layer.generatedWith.seed === 'string', 'invalid generation inputs.'); validateMapSettings(value.scale as MapScale, layer.generatedWith.settings);
		}
		for (const feature of layer.features as unknown[]) { requireValue(record(feature), 'invalid feature.'); id(feature.id); requireValue(typeof feature.kind === 'string' && validGeometry(feature.geometry), 'invalid feature geometry.');
			if (feature.value !== undefined) requireValue(layer.kind === 'elevation' && unit(feature.value), 'invalid elevation sample.');
			if (feature.flow !== undefined) requireValue(v2 && layer.kind === 'rivers' && typeof feature.flow === 'number' && Number.isFinite(feature.flow) && feature.flow > 0, 'invalid river flow.');
			if (feature.climate !== undefined) requireValue(layer.kind === 'climate' && record(feature.climate) && unit(feature.climate.temperature) && unit(feature.climate.moisture), 'invalid climate sample.');
			if (feature.name !== undefined) requireValue(v2 && layer.kind === 'rivers' && validMapName(feature.name), 'invalid feature name.');
			if (value.scale === 'world') requireValue(atlasGeometry(feature.geometry, v2), 'unsupported World seam-crossing geometry.'); }
	}
	for (const layer of value.layers as Record<string, unknown>[]) {
		const dependencies = new Set<string>();
		for (const dependency of layer.dependsOn as unknown[]) {
			requireValue(record(dependency) && typeof dependency.layerId === 'string' && layers.has(dependency.layerId) && dependency.layerId !== layer.id
				&& !dependencies.has(dependency.layerId) && Number.isSafeInteger(dependency.revision) && Number(dependency.revision) > 0
				&& Number(dependency.revision) <= layers.get(dependency.layerId)!, 'invalid layer reference.');
			dependencies.add(dependency.layerId);
		}
	}
	const visiting = new Set<string>(), visited = new Set<string>();
	const visit = (layerId: string) => {
		requireValue(!visiting.has(layerId), 'cyclic layer dependencies.'); if (visited.has(layerId)) return;
		visiting.add(layerId); const layer = (value.layers as MapLayer[]).find(item => item.id === layerId)!;
		for (const dependency of layer.dependsOn) visit(dependency.layerId); visiting.delete(layerId); visited.add(layerId);
	}; for (const layerId of layers.keys()) visit(layerId);
	const objects = new Set<string>(), lore = new Set<string>();
	for (const object of value.objects as unknown[]) {
		requireValue(record(object) && object.areaRole === undefined, 'invalid generated object/area role.'); id(object.id); objects.add(String(object.id));
		requireValue(typeof object.kind === 'string' && ['generated', 'authored'].includes(String(object.origin)) && ['unplaced', 'generated', 'pinned'].includes(String(object.placementState)), 'invalid placement.');
		requireValue(object.placementState === 'unplaced' ? object.geometry === null : validGeometry(object.geometry), 'invalid placement geometry.');
		if (value.scale === 'world' && object.geometry) requireValue(atlasGeometry(object.geometry as MapGeometry, v2), 'unsupported World seam-crossing geometry.');
		if (object.lorePath !== undefined) { requireValue(validVaultReference(object.lorePath) && !lore.has(object.lorePath), 'duplicate/invalid Lore binding.'); lore.add(object.lorePath); }
		if (object.icon !== undefined) requireValue(validMapIcon(object.icon), 'invalid pin icon.');
		if (object.needsAttention !== undefined) requireValue(typeof object.needsAttention === 'string', 'invalid attention state.');
		if (object.importance !== undefined) requireValue(v2 && Number.isInteger(object.importance) && Number(object.importance) >= 1 && Number(object.importance) <= 3, 'invalid generated importance.');
		if (object.generatedPopulation !== undefined) requireValue(v2 && Number.isSafeInteger(object.generatedPopulation) && Number(object.generatedPopulation) >= 0, 'invalid generated settlement population.');
		if (object.feature !== undefined) requireValue(v2 && typeof object.feature === 'string' && /^[a-z]+(?:-[a-z]+)*$/u.test(object.feature), 'invalid generated feature.');
		if (object.name !== undefined) requireValue(v2 && validMapName(object.name), 'invalid object name.');
	}
	for (const layer of value.layers as MapLayer[]) if (layer.partition !== undefined) {
		requireValue(value.scale !== 'region' && layer.kind === 'subdivisions', 'partition is only supported on large-scale subdivisions.');
		validatePartition(layer.partition, value as unknown as MapDocument);
	}
	if (value.scale !== 'region' && !v2) for (const object of value.objects as MapObject[]) if (object.kind === areaKind(value.scale as MapScale) && object.geometry) {
		requireValue((value.layers as MapLayer[]).find(layer => layer.kind === 'subdivisions')?.partition?.areas.some(area => area.objectId === object.id), 'topology area has no cell ownership.');
	}
	const bound = new Set<string>();
	for (const binding of value.childMaps as unknown[]) {
		requireValue(record(binding) && typeof binding.objectId === 'string' && objects.has(binding.objectId) && !bound.has(binding.objectId), 'invalid child binding.');
		bound.add(binding.objectId); if (binding.childMapId !== undefined) requireValue(typeof binding.childMapId === 'string' && /^[a-zA-Z0-9_-]+$/u.test(binding.childMapId) && binding.childMapId !== value.mapId, 'invalid child map ID.');
		if (binding.projection !== undefined) validateProjection(binding, value.scale);
		if (binding.continuity !== undefined) { requireValue(v2, 'cross-scale continuity requires a V2 generator.'); validateContinuity(binding, value.mapId as string, Number(value.revision)); }
	}
	for (const view of value.views as unknown[]) {
		requireValue(record(view), 'invalid view.'); id(view.id);
		requireValue(typeof view.name === 'string' && !!view.name.trim() && Array.isArray(view.visibleLayers)
			&& new Set(view.visibleLayers).size === view.visibleLayers.length && view.visibleLayers.every(layer => typeof layer === 'string' && layers.has(layer)), 'invalid named view.');
		requireValue(view.overlays === undefined || v2 && Array.isArray(view.overlays) && new Set(view.overlays).size === view.overlays.length
			&& view.overlays.every(overlay => (MAP_OVERLAYS as readonly unknown[]).includes(overlay))
			&& !(view.overlays.includes('cartography-areas') && view.overlays.includes('cartography-areas-hidden'))
			&& (!view.overlays.includes('ground-cartography-hidden') || value.scale === 'city'), 'invalid view overlays.');
		requireValue(view.cartography === undefined || v2 && value.scale === 'city' && (CITY_CARTOGRAPHY as readonly unknown[]).includes(view.cartography), 'invalid view cartographic style.');
	}
	validateRoutes(value as unknown as MapDocument, id);
	validateMunicipal(value as unknown as MapDocument, id);
	validateUrban(value as unknown as MapDocument, id);
	validateVillage(value as unknown as MapDocument, id);
	if (v2) {
		validateV2Document(value as unknown as MapDocument); validateAreas(value as unknown as MapDocument);
		const config = (value as unknown as MapDocument).generator.v2!;
		if (config.inherited !== undefined) validateInherited(config.inherited, value.mapId as string, [config.recipe.extent.widthKm, config.recipe.extent.heightKm]);
		if (config.protected !== undefined) { requireValue(config.recipe.scale !== 'region' && config.recipe.scale !== 'city', 'existing child maps can be protected on a Country, Continent or World V2 map only.'); validateProtected(config.protected, value.mapId as string); }
		requireValue(config.recipe.scale !== 'world' || config.inherited === undefined, 'a World has no parent map to inherit from.');
		// A bind path that forgets to put a drawing to sleep fails here rather than replaying it on bound ground.
		requireValue(config.influence?.state !== 'active' || !(value.childMaps as MapDocument['childMaps']).some(binding => binding.continuity?.mode === 'linked' || binding.projection), 'an influence drawing cannot be active beside a linked child.');
	}
}
export function parseMap(content: string): MapDocument { const value: unknown = JSON.parse(content); unpackV2(value); validateMap(value); return value; }
/** Universal storage boundary. Generated computational entry points retain parseMap's strict narrower contract. */
export function parseMapRecord(content: string): MapRecord {
	return decodeMapRecord(JSON.parse(content) as unknown);
}
/** The universal reader already parsed its source discriminator. Keep one strict decode/validation path. */
export function decodeMapRecord(value: unknown): MapRecord {
	if (record(value) && value.source === 'image') { validateImageMap(value); return value; }
	unpackV2(value); validateMap(value); return value;
}
export function serializeMapRecord(doc: MapRecord): string {
	if (!isImageMap(doc)) return serializeMap(doc);
	validateImageMap(doc); return JSON.stringify(doc, null, 2) + '\n';
}
/** Exact comparison of plain map data, including key order and IEEE signed zero. This proves reuse,
 * never replaces validation; equal layer revisions alone do not prove that geometry is unchanged. */
export function sameMapData(before: unknown, after: unknown): boolean {
	if (Object.is(before, after)) return true;
	if (!before || !after || typeof before !== 'object' || typeof after !== 'object' || Array.isArray(before) !== Array.isArray(after)) return false;
	if (Array.isArray(before) && Array.isArray(after) && before.length !== after.length) return false;
	const a = before as Record<string, unknown>, b = after as Record<string, unknown>, keys = Object.keys(a), other = Object.keys(b);
	return keys.length === other.length && keys.every((key, i) => key === other[i] && sameMapData(a[key], b[key]));
}
/** Whether a proposal changes what an import brought: its physical layers, seed or recipe. Every save of an imported map passes this. */
export function importedGroundChanged(before: MapDocument, after: MapDocument): boolean {
	const ground = (doc: MapDocument) => doc.layers.filter(layer => (REGION_V2_PHYSICAL_LAYERS as readonly string[]).includes(layer.kind));
	const was = ground(before), now = ground(after);
	return before.generator.seed !== after.generator.seed || !sameMapData(before.generator.v2?.recipe, after.generator.v2?.recipe) || !sameMapData(before.generator.v2?.imported, after.generator.v2?.imported)
		|| was.length !== now.length || was.some((layer, i) => layer.kind !== now[i]!.kind || layer.revision !== now[i]!.revision || !sameMapData(layer.simulation, now[i]!.simulation) || !sameMapData(layer.features, now[i]!.features));
}
/** The same JSON, with every array that holds only numbers and nested arrays (coordinates, mesh and
 * field samples) on one line. Indenting each number costs two thirds of a Region V2 file. */
function compactJson(value: unknown, indent = ''): string {
	const inner = indent + '  ', nested = (v: unknown): boolean => Array.isArray(v) ? v.some(nested) : record(v);
	if (Array.isArray(value)) return value.length && value.some(nested) ? `[\n${value.map(v => inner + compactJson(v, inner)).join(',\n')}\n${indent}]` : JSON.stringify(value);
	if (!record(value)) return JSON.stringify(value) ?? 'null';
	const entries = Object.entries(value).filter(([, v]) => v !== undefined);
	return entries.length ? `{\n${entries.map(([key, v]) => `${inner}${JSON.stringify(key)}: ${compactJson(v, inner)}`).join(',\n')}\n${indent}}` : '{}';
}
/** V1 documents keep their exact established bytes. Region V2 persists simulation data, which is written
 * in its stored form (`maps-v2-pack.ts`) with compact arrays. */
export function serializeMap(doc: MapDocument): string { validateMap(doc); return (doc.generator.v2 ? compactJson(packV2(doc)) : JSON.stringify(doc, null, 2)) + '\n'; }
/** Legacy Region constructor, retained for V1 compatibility and the other V1 scale factories. */
export function emptyRegion(owner: MapOwner, locationPath: string, seed: string): MapDocument {
	return { version: 1, mapId: mapId(), owner, locationPath, scale: 'region', revision: 0,
		generator: { id: 'saga-region', version: 1, seed, settings: { ...DEFAULT_REGION_SETTINGS } }, bounds: { min: [0, 0], max: [1, 1] },
		layers: [], objects: [], childMaps: [], views: [{ id: mapId('view'), name: 'Default', visibleLayers: [] }] };
}
export function emptyCountry(owner: MapOwner, locationPath: string, seed: string): MapDocument {
	const doc = emptyRegion(owner, locationPath, seed); doc.scale = 'country';
	doc.generator = { id: 'saga-country', version: 1, seed, settings: { ...DEFAULT_COUNTRY_SETTINGS } };
	doc.views = [{ id: mapId('view'), name: 'Physical', visibleLayers: [] }, { id: mapId('view'), name: 'Political', visibleLayers: [] }]; return doc;
}
/** A World atlas has no wrap semantics: long seam-like edges require explicit repair. A V1 World has no MultiPolygons; a V2
 * World's are outlines of mesh cells, which cannot span the atlas, and its land is kept off the seam by its domain. */
export function atlasGeometry(geometry: MapGeometry, v2 = false): boolean {
	if (geometry.type === 'point') return true;
	if (geometry.type === 'multipolygon') return v2;
	return geometry.points.every((point, i) => i === 0 && geometry.type === 'polyline' || Math.abs(point[0] - geometry.points[(i + geometry.points.length - 1) % geometry.points.length]![0]) <= .5);
}
export function emptyContinent(owner: MapOwner, locationPath: string, seed: string): MapDocument {
	const doc = emptyCountry(owner, locationPath, seed); doc.scale = 'continent';
	doc.generator = { id: 'saga-continent', version: 1, seed, settings: { ...DEFAULT_CONTINENT_SETTINGS } }; return doc;
}
export function emptyWorld(owner: MapOwner, locationPath: string, seed: string): MapDocument {
	const doc = emptyCountry(owner, locationPath, seed); doc.scale = 'world';
	doc.generator = { id: 'saga-world', version: 1, seed, settings: { ...DEFAULT_WORLD_SETTINGS } }; return doc;
}
/** A City or Village primary that has no source yet: opened from its Location like any new map, it holds nothing generated, linked or
 * imported, so generating it, importing an image or choosing the Atlas replaces it whole while keeping its identity. */
export function isEmptySettlementMap(doc: { source?: string; scale: MapScale; layers: readonly unknown[]; childMaps: readonly unknown[]; generator?: Pick<MapDocument['generator'], 'id' | 'v2'> }): boolean {
	const v2 = doc.generator?.v2;
	return doc.source !== 'image' && doc.scale === 'city' && doc.generator?.id === 'city-v2' && !doc.layers.length && !doc.childMaps.length && !!v2 && !v2.inherited && !v2.imported && !v2.settlement && !(v2.recipe.scale === 'city' && v2.recipe.local);
}
export function emptyMap(scale: MapScale, owner: MapOwner, locationPath: string, seed: string): MapDocument {
	// A City has no V1 constructor: it starts from the Region skeleton and takes its own generator below.
	const factories = { region: emptyRegion, country: emptyCountry, continent: emptyContinent, world: emptyWorld, city: emptyRegion };
	if (!factories[scale]) throw new Error('Unsupported map scale; no automatic conversion.');
	const doc = factories[scale](owner, locationPath, seed);
	// Creation only. Parsing/opening/regenerating an accepted V1 never passes this factory.
	if (scale === 'region') doc.generator = { ...doc.generator, id: 'region-v2', v2: generationV2() };
	// A new Country is V2 as well; an accepted `saga-country` map keeps its generator until it is upgraded explicitly.
	if (scale === 'country') doc.generator = { ...doc.generator, id: 'country-v2', v2: generationV2(DEFAULT_COUNTRY_RECIPE) };
	// And a new Continent; `emptyContinent` stays the explicit V1 constructor.
	if (scale === 'continent') doc.generator = { ...doc.generator, id: 'continent-v2', v2: generationV2(DEFAULT_CONTINENT_RECIPE) };
	// And a new World; `emptyWorld` stays the explicit V1 constructor.
	if (scale === 'world') doc.generator = { ...doc.generator, id: 'world-v2', v2: generationV2(DEFAULT_WORLD_RECIPE) };
	if (scale === 'city') { doc.scale = 'city'; doc.generator = { ...doc.generator, id: 'city-v2', v2: generationV2(DEFAULT_CITY_RECIPE) }; }
	if (forestCartographySupported(doc)) for (const view of doc.views) view.overlays = [...CARTOGRAPHY_OVERLAYS];
	return doc;
}
/** A Region, Country, Continent or World primary as opening its Location left it: nothing generated, placed, linked, imported or drawn, and
 * the recipe it began with. Only such a map is filled as a child map (`replaceEmpty`), so nothing an author made can be lost. */
export function isEmptyLandscapeMap(doc: MapRecord): boolean {
	return !isImageMap(doc) && doc.scale !== 'city' && !doc.layers.length && !doc.objects.length && !doc.childMaps.length
		&& sameMapData(doc.generator, emptyMap(doc.scale, doc.owner, doc.locationPath, doc.generator.seed).generator);
}

/** Stored icon identity only; never SVG/markup or a remote asset. */
export const validMapIcon = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9-]{0,79}$/u.test(value);
