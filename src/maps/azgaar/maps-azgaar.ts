import { emptyMap, MAP_NAME_MAX, type MapDocument, type MapFeature, type MapLayer, type MapObject, type MapPoint, type MapScale } from '../maps-model';
import { isImageMap, type MapRecord } from '../image/maps-image-model';
import { areaPolygons } from '../landscape/maps-v2-areas';
import { delaunayFaces, meshFromTriangles, meshRadius, type Checkpoint } from '../landscape/maps-v2-mesh';
import { areas, bands, courseBuilder, flood, riverPoints, runoff, waterLabels, type Climate, type Domain, type Drainage, type Elevation, type Rivers } from '../landscape/maps-region-v2';
import { DEFAULT_CONTINENT_RECIPE, DEFAULT_COUNTRY_RECIPE, DEFAULT_REGION_RECIPE, DEFAULT_WORLD_RECIPE, generationV2, PLANAR_WORLD_MIN_KM, normalizeRecipe, RECIPE_LIMITS, v2Dependencies, v2LayerKey, v2Layers, type ImportedSource, type RegionDetail, type V2Layer, type V2Recipe } from '../landscape/maps-v2-recipe';
import { climateBand, elevationBand, riverClass } from '../landscape/maps-v2-taxonomy';
import { routeLength, validateRouteIntersections, type RouteClass, type RouteEdge, type RouteGraph, type RouteNode } from '../routes/maps-routes';
import { routeGeometryOnGround, routeGround } from '../routes/maps-route-terrain';

/** The Azgaar import adapter: one Full JSON export becomes a normal V2 `MapDocument`, with the marker that keeps its physical
 * layers from being regenerated. Pure and free of Obsidian: it reads no vault, writes no Lore and uses no randomness, so the
 * same bytes and scale give the same document apart from the identity of the map it is applied to. A source it cannot use is
 * refused with a specific reason. Field meanings come from real exports, so the format is treated as unversioned. */
export const AZGAAR_MAX_BYTES = 64 * 1024 * 1024;
const AZGAAR_MAX_SITES = 30000;
const AZGAAR_TESTED_VERSIONS: readonly string[] = ['1.156.0'];
/** An imported map has exactly Azgaar's cells, whatever this says. It is the detail child maps inherit from it, so they begin as finely as they can. */
export const AZGAAR_DEFAULT_DETAIL: RegionDetail = 'ultra';
/** Azgaar's sea level on its 0–100 height scale. */
const SEA_LEVEL = 20;
const KM_PER_MI = 1.609344;
export class AzgaarRefusal extends Error {}
/** The export's distance unit is not one Saga can convert: the author states it in kilometres, and nothing is guessed. */
export class AzgaarUnitNeeded extends AzgaarRefusal { constructor(readonly unit: string) { super(`This map measures distance in “${unit}”. State how many kilometres one ${unit} is.`); } }
const refuse = (message: string): never => { throw new AzgaarRefusal(message); };

interface SourceCell { p: [number, number]; g: number; h: number; f: number; biome: number; state: number; province: number; }
interface SourceFeature { type: string; group: string; height: number | undefined; name: string; }
interface SourceRiver { index: number; cells: number[]; discharge: number; name: string; }
interface SourcePlace { index: number; x: number; y: number; cell: number; name: string; }
interface SourceBurg extends SourcePlace { group: string; capital: boolean; port: boolean; population: number; }
interface SourceRoute { index: number; group: string; name: string; points: { x: number; y: number; cell: number }[]; }
interface Source {
	version: string; name: string; seed: string; width: number; height: number; unit: string; distanceScale: number; people: number;
	cells: SourceCell[]; features: SourceFeature[]; biomes: string[]; temperature: number[]; precipitation: number[];
	states: number[]; provinces: number[]; names: { state: Map<number, string>; province: Map<number, string> }; burgs: SourceBurg[]; rivers: SourceRiver[]; roads: SourceRoute[]; markers: SourcePlace[]; zones: { index: number; cells: number[]; name: string }[];
	mountainHeight: number; snowTemperature: number; defaultRelief: boolean;
	dropped: { seaRoutes: number; journeys: number; cultures: number; religions: number; markerNotes: number };
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const index = (v: unknown, length: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < length;
const present = (v: unknown): boolean => record(v) && !v.removed;
const text = (v: unknown): string => typeof v === 'string' ? v : '';
const list = (v: unknown): unknown[] => Array.isArray(v) ? v as unknown[] : [];
/** A name as a map may hold it. A source name is optional: anything but text is no name, and identity never rests on one. */
const nameOf = (...parts: unknown[]): string => parts.map(part => typeof part === 'string' ? part : '').join(' ').replace(/\p{Cc}/gu, ' ').trim().slice(0, MAP_NAME_MAX).trim();
/** A collection's live entries with their source IDs. Index 0 of burgs and provinces is a placeholder, whatever it holds. */
function live(collection: unknown[], skipFirst: boolean): [number, Record<string, unknown>][] { return collection.flatMap((item, i): [number, Record<string, unknown>][] => (!skipFirst || i > 0) && present(item) ? [[i, item as Record<string, unknown>]] : []); }

/** Strict reading of the export. Anything out of range or dangling refuses here, before any geometry is made. */
function readSource(value: unknown): Source {
	if (!record(value) || !record(value.info) || !record(value.settings) || !record(value.pack) || !record(value.grid) || !Array.isArray(value.pack.cells) || !Array.isArray(value.grid.cells))
		refuse('This is not an Azgaar Full JSON export: choose Export, then Full JSON, in Azgaar. .map, GeoJSON and SVG exports are not supported.');
	const { info, settings, pack, grid } = value as { info: Record<string, unknown>; settings: Record<string, unknown>; pack: Record<string, unknown>; grid: Record<string, unknown> };
	const width = info.width, height = info.height, distanceScale = settings.distanceScale;
	if (!finite(width) || width <= 0 || !finite(height) || height <= 0) refuse('The export’s map dimensions are not positive numbers.');
	if (!finite(distanceScale) || distanceScale <= 0) refuse('The export’s distance scale is not a positive number.');
	const unit = settings.distanceUnit; if (typeof unit !== 'string' || !unit.trim()) refuse('The export names no distance unit.');
	if (typeof info.seed !== 'string' && !finite(info.seed)) refuse('The export has no seed.');
	const w = width as number, h = height as number, rawCells = pack.cells as unknown[], rawGrid = grid.cells as unknown[];
	if (rawCells.length > AZGAAR_MAX_SITES) refuse(`This map has ${rawCells.length.toLocaleString()} cells, more than the ${AZGAAR_MAX_SITES.toLocaleString()} a Saga map can hold. It is not thinned to fit: lower the cell density in Azgaar.`);
	if (rawCells.length < 3) refuse('This map has too few cells.');
	const rawFeatures = list(pack.features), rawBiomes = list(pack.biomes), rawStates = list(pack.states), rawProvinces = list(pack.provinces), rawBurgs = list(pack.burgs);
	const features: SourceFeature[] = rawFeatures.map(item => record(item) ? { type: String(item.type), group: text(item.group), height: finite(item.height) ? item.height : undefined, name: nameOf(item.name) } : { type: '', group: '', height: undefined, name: '' });
	const biomes = rawBiomes.map(item => record(item) ? String(item.name) : '');
	const stateIds = new Set(live(rawStates, false).map(([i]) => i)), provinceIds = new Set(live(rawProvinces, true).map(([i]) => i)), burgIds = new Set(live(rawBurgs, true).map(([i]) => i));
	const temperature: number[] = [], precipitation: number[] = [], sites = new Set<string>();
	const cells = rawCells.map((item, i): SourceCell => {
		const bad = (what: string): never => refuse(`Cell ${i} has ${what}.`);
		if (!record(item) || !Array.isArray(item.p) || item.p.length !== 2 || !finite(item.p[0]) || !finite(item.p[1])) bad('no site');
		const c = item as Record<string, unknown>, p = c.p as [number, number];
		if (p[0] < 0 || p[0] > w || p[1] < 0 || p[1] > h) bad('a site outside the map');
		const site = `${p[0]},${p[1]}`; if (sites.has(site)) bad('the same site as another cell'); sites.add(site);
		if (!finite(c.h) || c.h < 0 || c.h > 100) bad('a height out of range');
		if (!index(c.f, features.length) || !features[c.f]!.type) bad('a missing feature');
		if (!index(c.biome, biomes.length)) bad('a missing biome');
		if (!index(c.g, rawGrid.length)) bad('a missing climate cell');
		const climate = rawGrid[c.g as number]; if (!record(climate) || !finite(climate.temp) || !finite(climate.prec)) refuse(`Cell ${i} has no temperature or precipitation. The export’s grid climate is required.`);
		temperature.push((climate as { temp: number }).temp); precipitation.push((climate as { prec: number }).prec);
		for (const neighbour of list(c.c)) if (!index(neighbour, rawCells.length)) bad('a neighbour outside the map');
		const state = c.state ?? 0, province = c.province ?? 0, burg = c.burg ?? 0;
		if (state !== 0 && !stateIds.has(state as number)) bad('a state that does not exist');
		if (province !== 0 && !provinceIds.has(province as number)) bad('a province that does not exist');
		if (burg !== 0 && !burgIds.has(burg as number)) bad('a settlement that does not exist');
		return { p, g: c.g as number, h: c.h as number, f: c.f as number, biome: c.biome as number, state: state as number, province: province as number };
	});
	const place = (i: number, item: Record<string, unknown>, what: string): SourcePlace => {
		if (!finite(item.x) || !finite(item.y) || item.x < 0 || item.x > w || item.y < 0 || item.y > h) refuse(`${what} ${i} lies outside the map.`);
		if (!index(item.cell, cells.length)) refuse(`${what} ${i} lies on a cell that does not exist.`);
		return { index: i, x: item.x as number, y: item.y as number, cell: item.cell as number, name: nameOf(item.name) };
	};
	const rate = settings.populationRate, urbanization = settings.urbanization;
	if (!finite(rate) || rate < 0 || !finite(urbanization) || urbanization < 0) refuse('The export’s population settings are not numbers.');
	const burgs = live(rawBurgs, true).map(([i, item]): SourceBurg => {
		if (!finite(item.population) || item.population < 0) refuse(`Settlement ${i} has no population.`);
		return { ...place(i, item, 'Settlement'), group: text(item.group), capital: !!item.capital, port: !!item.port, population: item.population as number };
	});
	const rivers = list(pack.rivers).flatMap((item, k): SourceRiver[] => {
		if (!present(item)) return []; const r = item as Record<string, unknown>, id = finite(r.i) ? r.i : k;
		// A last cell of -1 is a river running off the frame.
		const held = Array.isArray(r.cells) ? r.cells as unknown[] : null, leaves = held?.[held.length - 1] === -1, stated = leaves ? held.slice(0, -1) : held;
		if (!stated || !stated.every(cell => index(cell, cells.length))) refuse(`River ${id} runs through a cell that does not exist.`);
		if (!finite(r.discharge) || r.discharge <= 0) refuse(`River ${id} has no discharge.`);
		// A repeated last cell is an artefact of a cropped map; a river that comes back to a cell further up its course is a loop.
		const course = (stated as number[]).filter((cell, i, all) => i === 0 || cell !== all[i - 1]); if (new Set(course).size !== course.length) refuse(`River ${id} is cyclic: it returns to a cell it has left.`);
		return [{ index: id, cells: course, discharge: r.discharge as number, name: nameOf(r.name, nameOf(r.name) && r.type) }];
	});
	const relief = record(settings.options) && record(settings.options.map) && record(settings.options.map.relief) ? list(settings.options.map.relief.rules).filter(record) : [];
	const icons = (rule: Record<string, unknown>) => record(rule.icons) ? Object.keys(rule.icons) : [], bound = (range: unknown, key: 'min' | 'max') => record(range) && finite(range[key]) ? range[key] : undefined;
	const mountainRules = relief.filter(rule => icons(rule).some(name => name.startsWith('mount'))), mountainHeight = mountainRules.flatMap(rule => { const v = bound(rule.height, 'min'); return v === undefined ? [] : [v]; });
	const snow = mountainRules.flatMap(rule => { const v = bound(rule.temperature, 'max'); return v === undefined ? [] : [v]; });
	const markers = list(pack.markers), journeys = list(pack.journeys), cultures = live(list(pack.cultures), true), religions = live(list(pack.religions), true), routes = list(pack.routes).filter(present) as Record<string, unknown>[];
	const seaRoute = (route: Record<string, unknown>) => String(route.group).startsWith('sea');
	// A route's points are its own positions: not a cell's site, and in a cropped export not always next to each other.
	const roads = routes.filter(route => !seaRoute(route)).map((route, k): SourceRoute => {
		const id = finite(route.i) ? route.i : k; if (!Array.isArray(route.points)) refuse(`Road ${id} holds no points.`);
		const points = (route.points as unknown[]).map(item => {
			if (!Array.isArray(item) || !finite(item[0]) || !finite(item[1]) || item[0] < 0 || item[0] > w || item[1] < 0 || item[1] > h) refuse(`Road ${id} has a point outside the map.`);
			const at = item as unknown[]; if (!index(at[2], cells.length)) refuse(`Road ${id} runs through a cell that does not exist.`);
			return { x: at[0] as number, y: at[1] as number, cell: at[2] as number };
		});
		const name = nameOf(route.name);
		return { index: id, group: text(route.group), name: /^unnamed( route)?$/iu.test(name) ? '' : name, points };
	});
	return { version: text(info.version), name: typeof info.mapName === 'string' ? info.mapName : '', seed: String(info.seed), width: w, height: h, unit: unit as string, distanceScale: distanceScale as number, people: (rate as number) * (urbanization as number),
		cells, features, biomes, temperature, precipitation, states: [...stateIds].filter(i => i !== 0), provinces: [...provinceIds], burgs, rivers, roads,
		names: { state: new Map(live(rawStates, false).map(([i, item]) => [i, nameOf(item.fullName) || nameOf(item.name)])), province: new Map(live(rawProvinces, true).map(([i, item]) => [i, nameOf(item.fullName) || nameOf(item.name)])) },
		markers: markers.flatMap((item, k) => present(item) ? [place(finite((item as Record<string, unknown>).i) ? (item as { i: number }).i : k, item as Record<string, unknown>, 'Marker')] : []),
		zones: list(pack.zones).flatMap((item, k) => { if (!present(item)) return []; const z = item as Record<string, unknown>, id = finite(z.i) ? z.i : k;
			if (!Array.isArray(z.cells) || !z.cells.every(cell => index(cell, cells.length))) refuse(`Zone ${id} holds a cell that does not exist.`);
			return [{ index: id, cells: [...new Set(z.cells as number[])].sort((a, b) => a - b), name: nameOf(z.name) }]; }),
		mountainHeight: mountainHeight.length ? Math.min(...mountainHeight) : 71, snowTemperature: snow.length ? Math.max(...snow) : -1, defaultRelief: !mountainHeight.length,
		dropped: { seaRoutes: routes.filter(seaRoute).length, journeys: journeys.length, cultures: cultures.length, religions: religions.length, markerNotes: markers.filter(item => record(item) && !!item.note).length } };
}

const isLake = (s: Source, cell: SourceCell) => s.features[cell.f]!.type === 'lake';
const isGround = (cell: SourceCell) => cell.h >= SEA_LEVEL;
function kmPerPixel(s: Source, kmPerUnit?: number): number {
	const unit = s.unit.trim().toLowerCase();
	if (unit === 'km') return s.distanceScale;
	if (unit === 'mi') return s.distanceScale * KM_PER_MI;
	if (kmPerUnit === undefined) throw new AzgaarUnitNeeded(s.unit);
	if (!finite(kmPerUnit) || kmPerUnit <= 0) refuse('Kilometres per unit must be a positive number.');
	return s.distanceScale * kmPerUnit;
}
interface Measured { frame: [number, number]; land: [number, number]; }
function measure(s: Source, km: number): Measured {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const cell of s.cells) if (isGround(cell) || isLake(s, cell)) { x0 = Math.min(x0, cell.p[0]); x1 = Math.max(x1, cell.p[0]); y0 = Math.min(y0, cell.p[1]); y1 = Math.max(y1, cell.p[1]); }
	if (x1 < x0) refuse('This map has no land.');
	return { frame: [s.width * km, s.height * km], land: [(x1 - x0) * km, (y1 - y0) * km] };
}
const AZGAAR_KINDS = [['region', 'Region'], ['country', 'Country'], ['continent', 'Continent'], ['world', 'World']] as const;
type AzgaarScale = typeof AZGAAR_KINDS[number][0];
const aspectFits = (size: readonly [number, number]) => Math.max(size[0] / size[1], size[1] / size[0]) <= 4;
const within = (size: readonly [number, number], min: number, max: number) => size[0] >= min && size[0] <= max && size[1] >= min && size[1] <= max;
/** The physical rules of a scale, from `RECIPE_LIMITS`: a Region's or World's frame, or a Country's or Continent's land and the frame around it. An imported
 * World is a plane at the distance approved in Azgaar, so neither the atlas's 2:1 proportion nor its poles apply to it (`WorldRecipe.planar`). */
function fits(scale: AzgaarScale, size: Measured): boolean {
	if (!aspectFits(size.frame)) return false;
	if (scale === 'world') return within(size.frame, PLANAR_WORLD_MIN_KM, RECIPE_LIMITS.world.maxKm);
	const limits = RECIPE_LIMITS[scale];
	if (scale === 'region') return within(size.frame, limits.minKm, limits.maxKm);
	return aspectFits(size.land) && within(size.land, limits.minKm, limits.maxKm) && within(size.frame, limits.minKm, limits.maxKm * 4);
}
const km = (size: readonly [number, number]) => `${size.map(v => Math.round(v * 10) / 10).map(v => v.toLocaleString()).join(' × ')} km`;
function scaleRefusal(scale: MapScale, size: Measured): string | null {
	const fitting = AZGAAR_KINDS.filter(([kind]) => fits(kind, size)).map(([, label]) => label), named = fitting.length ? `It fits a Location of Kind ${fitting.join(' or ')}.` : 'It fits no Location Kind Saga can import.';
	const held = `Its frame is ${km(size.frame)} and its land ${km(size.land)}, the distance approved in Azgaar, and it is never rescaled.`;
	if (scale === 'city') return 'A City or Village map is created from its Region and cannot be imported.';
	return fits(scale, size) ? null : `This map does not fit a ${AZGAAR_KINDS.find(([kind]) => kind === scale)![1]}. ${held} ${named}`;
}

/** Who may receive an import: an independent map still empty of every kind of content. */
export function azgaarTargetRefusal(doc: MapRecord, maps: readonly MapRecord[] = []): string | null {
	if (isImageMap(doc)) return 'Azgaar import needs an empty generated map, and this one is an image map.';
	const v2 = doc.generator.v2;
	if (!v2 || doc.scale === 'city') return 'Azgaar import needs an empty Region, Country, Continent or World map.';
	if (doc.layers.length || doc.objects.length) return 'Azgaar import applies only to an empty map, and this one already has content. Nothing was changed.';
	if (v2.influence) return 'Azgaar import applies only to an empty map, and this one holds an influence drawing. Clear the drawing first. Nothing was changed.';
	if (doc.childMaps.length || v2.inherited || v2.protected?.length || v2.authoredBoundary) return 'Azgaar import applies only to an independent map, and this one has a linked parent, child or boundary. Nothing was changed.';
	if (maps.some(map => map.childMaps.some(binding => binding.childMapId === doc.mapId))) return 'Azgaar import applies only to an independent map, and another map holds this one as its child. Nothing was changed.';
	return null;
}

/** What biome names become. Customized biomes are matched by name and an unknown one is reported, never mapped silently. */
const BIOME_COVER: Readonly<Record<string, string>> = { 'Hot desert': 'desert', 'Cold desert': 'steppe', 'Savanna': 'savanna', 'Grassland': 'grassland', 'Tropical seasonal forest': 'tropical-seasonal-forest', 'Temperate deciduous forest': 'broadleaf-forest', 'Tropical rainforest': 'tropical-rainforest', 'Temperate rainforest': 'temperate-rainforest', 'Taiga': 'taiga', 'Tundra': 'tundra', 'Glacier': 'glacier', 'Wetland': 'marsh' };
const UNKNOWN_COVER = 'grassland';
/** Normalized climate tendencies of a kind of cover, so that child maps read the climate their ground was imported with. */
const COVER_CLIMATE: Readonly<Record<string, readonly [number, number]>> = { 'desert': [.55, .1], 'steppe': [.42, .24], 'savanna': [.72, .42], 'grassland': [.45, .36], 'tropical-seasonal-forest': [.68, .6], 'broadleaf-forest': [.48, .7], 'tropical-rainforest': [.78, .85], 'temperate-rainforest': [.5, .86], 'taiga': [.28, .6], 'tundra': [.12, .3], 'glacier': [.03, .4], 'marsh': [.45, .9], 'mountain': [.4, .5], 'alpine': [.15, .5] };
/** Azgaar's default group names are singular or plural depending on its version. */
const BURG_GROUPS: Readonly<Record<string, { kind: string; importance: number }>> = { 'capital': { kind: 'city', importance: 1 }, 'city': { kind: 'city', importance: 2 }, 'town': { kind: 'city', importance: 3 }, 'village': { kind: 'village', importance: 3 }, 'hamlet': { kind: 'village', importance: 3 }, 'fort': { kind: 'site', importance: 3 }, 'monastery': { kind: 'site', importance: 3 }, 'caravanserai': { kind: 'site', importance: 3 }, 'trading_post': { kind: 'site', importance: 3 } };
const FEATURE_WORDS: Readonly<Record<string, string>> = { 'ocean': 'Ocean', 'lake': 'Lake', 'island': 'Island' };
const singular = (group: string) => { const name = group.trim().toLowerCase().replace(/[\s-]+/gu, '_'); return name.endsWith('ies') ? `${name.slice(0, -3)}y` : name.endsWith('s') ? name.slice(0, -1) : name; };

export interface AzgaarReport {
	name: string; version: string; scale: string; frameKm: [number, number]; landKm: [number, number];
	kept: { label: string; count: number }[]; approximated: string[]; dropped: string[]; warnings: string[];
}
export interface AzgaarImport { document: MapDocument; report: AzgaarReport; }
export interface AzgaarOptions { sha256: string; fileName: string; kmPerUnit?: number; }
/** The same proposal with another detail for its child maps: only the recipe and the layer keys that read it change. */
export function azgaarWithDetail(document: MapDocument, detail: RegionDetail): MapDocument {
	const v2 = document.generator.v2; if (!v2?.imported) throw new AzgaarRefusal('This proposal is not an import.');
	const config = { ...v2, recipe: { ...v2.recipe, detail } };
	return { ...document, generator: { ...document.generator, v2: config }, layers: document.layers.map(layer => layer.kind === 'routes' ? layer : ({ ...layer, generatedWith: { ...layer.generatedWith!, key: v2LayerKey(document.generator.seed, config, layer.kind as V2Layer) } })) };
}

/** The rivers on Saga's mesh, largest first. A step that skips cells, as a cropped or resampled export's do, is joined along the
 * mesh by the same course builder inherited rivers use; a river ends where it meets the sea or a larger river's course, so one
 * cell never has two successors. Every adjacent step of a source river stays exactly as it is. */
function riverCourses(s: Source, domain: Domain, sea: readonly boolean[]): { paths: number[][]; flow: number[]; names: string[]; joined: number; dropped: number } {
	const near = domain.mesh.neighbours, free = new Set(domain.mesh.sites.flatMap((_, i) => sea[i] ? [] : [i])), taken = new Set<number>(), paths: number[][] = [], flow: number[] = [], names: string[] = [];
	let joined = 0, dropped = 0;
	for (const river of [...s.rivers].sort((a, b) => b.discharge - a.discharge || a.index - b.index)) {
		if (river.cells.length < 2 || taken.has(river.cells[0]!)) { dropped++; continue; }
		const { chain, add } = courseBuilder(domain.mesh, free); let steps = 0;
		for (const cell of river.cells) {
			const before = chain[chain.length - 1];
			if (before !== undefined && !near[before]!.includes(cell)) steps++;
			// A join runs over the free land between two cells, and reaches a stem or the sea only as the cell it was going to.
			const stem = taken.has(cell), open = stem || sea[cell]!; if (open) free.add(cell);
			add(cell); if (open) free.delete(cell);
			if (open) break;
		}
		const course = chain;
		if (course.length < 2) { dropped++; continue; }
		joined += steps; paths.push(course); flow.push(river.discharge); names.push(river.name);
		for (const cell of course.slice(0, -1)) { taken.add(cell); free.delete(cell); }
	}
	return { paths, flow, names, joined, dropped };
}
/** A lake's cells take the owner of the land around them, so an inland lake is not a hole in its area: the majority of the owners
 * beside the lake, the lowest ID on a tie. A lake nothing owns the shore of stays unowned. */
function withLakes(owners: readonly number[], lakes: readonly number[][], near: readonly number[][]): number[] {
	const out = [...owners];
	for (const lake of lakes) {
		const held = new Set(lake), counts = new Map<number, number>();
		for (const cell of lake) for (const j of near[cell]!) if (!held.has(j) && owners[j]! > 0) counts.set(owners[j]!, (counts.get(owners[j]!) ?? 0) + 1);
		const chosen = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0]; if (chosen !== undefined) for (const cell of lake) out[cell] = chosen;
	}
	return out;
}
const ROUTE_GROUPS: Readonly<Record<string, RouteClass>> = { 'road': 'primary', 'trail': 'trail' };
const CLASS_RANK: Readonly<Record<RouteClass, number>> = { primary: 0, secondary: 1, trail: 2 };
/** Why an imported road may stand where Saga would not route one. Accepted as drawn, like a forced route, so it asks for no review. */
const ROUTE_EXCEPTION = 'Kept as drawn in Azgaar, over ground Saga reads as impassable.';
interface RouteLink { a: number; b: number; class: RouteClass; name: string; }
const linkKeyOf = (a: number, b: number) => a < b ? `${a}:${b}` : `${b}:${a}`;
/** Azgaar's routes are lists of points that share cells and pass through burgs: this makes them one graph. A step between two cells is one link, whichever
 * routes use it: the strongest class holds it, and the name is the first of that class's routes to have one. Where links meet without sharing a vertex, as a
 * cropped export's long steps can, they are divided at a new vertex, because a graph has no crossing without a junction. A node is any end, fork or burg, and any
 * point where the class or name changes. Pure, and ordered by source index, so the same export always gives the same IDs. */
function azgaarRouteGraph(s: Source, placed: MapDocument): { graph: RouteGraph; used: number; empty: number; crossings: number; unknown: Map<string, number> } {
	const vertices: MapPoint[] = [], bound = new Map<number, string>(), byPoint = new Map<string, number>(), byCell = new Map<number, number>(), burgAt = new Map<number, SourceBurg>(), unknown = new Map<string, number>();
	for (const burg of s.burgs) if (!burgAt.has(burg.cell)) burgAt.set(burg.cell, burg);
	const vertex = (point: MapPoint): number => { const key = point.join(','), known = byPoint.get(key); if (known !== undefined) return known; vertices.push(point); byPoint.set(key, vertices.length - 1); return vertices.length - 1; };
	const ofCell = (cell: number, x: number, y: number): number => {
		const known = byCell.get(cell); if (known !== undefined) return known;
		const burg = burgAt.get(cell), at = vertex(burg ? [burg.x / s.width, burg.y / s.height] : [x / s.width, y / s.height]); byCell.set(cell, at);
		if (burg && !bound.has(at)) bound.set(at, `az-burg-${burg.index}`);
		return at;
	};
	const classOf = (route: SourceRoute): RouteClass => ROUTE_GROUPS[singular(route.group)] ?? 'secondary';
	const links = new Map<string, RouteLink>();
	const add = (a: number, b: number, routeClass: RouteClass, name: string) => {
		if (a === b) return; const key = linkKeyOf(a, b), held = links.get(key);
		if (!held) links.set(key, { a, b, class: routeClass, name }); else if (CLASS_RANK[routeClass] < CLASS_RANK[held.class]) { held.class = routeClass; held.name = name || held.name; } else if (!held.name) held.name = name;
	};
	let used = 0, empty = 0;
	for (const route of [...s.roads].sort((p, q) => CLASS_RANK[classOf(p)] - CLASS_RANK[classOf(q)] || p.index - q.index)) {
		if (!ROUTE_GROUPS[singular(route.group)]) unknown.set(route.group || '(none)', (unknown.get(route.group || '(none)') ?? 0) + 1);
		const walk = route.points.map(p => ofCell(p.cell, p.x, p.y)); let moved = false;
		walk.slice(1).forEach((to, i) => { if (to !== walk[i]) { moved = true; add(walk[i]!, to, classOf(route), route.name); } });
		if (moved) used++; else empty++;
	}
	// Division at contacts, by the rules route validation applies. A new vertex can only be met by links already crossing there, so this settles quickly.
	const cross = (a: MapPoint, b: MapPoint, c: MapPoint) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
	const on = (p: MapPoint, a: MapPoint, b: MapPoint) => Math.abs(cross(a, b, p)) < 1e-12 && p[0] >= Math.min(a[0], b[0]) - 1e-12 && p[0] <= Math.max(a[0], b[0]) + 1e-12 && p[1] >= Math.min(a[1], b[1]) - 1e-12 && p[1] <= Math.max(a[1], b[1]) + 1e-12;
	let crossings = 0;
	for (let pass = 0; pass < 8; pass++) {
		const list = [...links.values()].sort((p, q) => Math.min(vertices[p.a]![0], vertices[p.b]![0]) - Math.min(vertices[q.a]![0], vertices[q.b]![0])), cuts = new Map<RouteLink, Set<number>>();
		const cut = (link: RouteLink, at: number) => { const held = cuts.get(link); if (held) held.add(at); else cuts.set(link, new Set([at])); };
		for (let i = 0; i < list.length; i++) {
			const p = list[i]!, a = vertices[p.a]!, b = vertices[p.b]!, right = Math.max(a[0], b[0]) + 1e-12, low = Math.min(a[1], b[1]) - 1e-12, high = Math.max(a[1], b[1]) + 1e-12;
			for (let j = i + 1; j < list.length; j++) {
				const q = list[j]!, c = vertices[q.a]!, d = vertices[q.b]!; if (Math.min(c[0], d[0]) > right) break;
				if (Math.min(c[1], d[1]) > high || Math.max(c[1], d[1]) < low) continue;
				for (const v of [q.a, q.b]) if (v !== p.a && v !== p.b && on(vertices[v]!, a, b)) cut(p, v);
				for (const v of [p.a, p.b]) if (v !== q.a && v !== q.b && on(vertices[v]!, c, d)) cut(q, v);
				if (p.a === q.a || p.a === q.b || p.b === q.a || p.b === q.b) continue;
				const one = cross(a, b, c), two = cross(a, b, d), three = cross(c, d, a), four = cross(c, d, b);
				if (one * two < -1e-24 && three * four < -1e-24) { const t = three / (three - four), at = vertex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); crossings++; cut(p, at); cut(q, at); }
			}
		}
		if (!cuts.size) break;
		for (const [link, held] of cuts) {
			const a = vertices[link.a]!, along = (v: number) => Math.hypot(vertices[v]![0] - a[0], vertices[v]![1] - a[1]), chain = [link.a, ...[...held].sort((p, q) => along(p) - along(q)), link.b];
			links.delete(linkKeyOf(link.a, link.b)); chain.slice(1).forEach((to, k) => add(chain[k]!, to, link.class, link.name));
		}
	}
	const incident = new Map<number, RouteLink[]>(); for (const link of links.values()) for (const v of [link.a, link.b]) { const held = incident.get(v); if (held) held.push(link); else incident.set(v, [link]); }
	const nodes: RouteNode[] = [], edges: RouteEdge[] = [], nodeIds = new Map<number, string>(), forced = new Set<number>();
	const isNode = (v: number) => { const held = incident.get(v)!; return forced.has(v) || bound.has(v) || held.length !== 2 || held[0]!.class !== held[1]!.class || held[0]!.name !== held[1]!.name; };
	const nodeOf = (v: number): string => {
		const known = nodeIds.get(v); if (known) return known; const id = `az-route-node-${nodes.length}`, objectId = bound.get(v); nodeIds.set(v, id);
		nodes.push({ id, role: objectId ? 'location' : incident.get(v)!.length > 2 ? 'junction' : 'waypoint', point: [...vertices[v]!], ...(objectId ? { objectId } : {}) }); return id;
	};
	const order = [...incident.keys()].sort((a, b) => a - b);
	// A closed chain has one end at both sides, which an edge cannot: a point halfway round becomes a node, and a ring with no node at all gets one first.
	const walkAll = (): { chain: number[]; link: RouteLink }[] => {
		const seen = new Set<RouteLink>(), chains: { chain: number[]; link: RouteLink }[] = [];
		const walk = (start: number, first: RouteLink) => {
			const chain = [start]; let at = start, link = first;
			for (;;) { seen.add(link); at = link.a === at ? link.b : link.a; chain.push(at); if (isNode(at)) break; link = incident.get(at)!.find(next => next !== link)!; }
			chains.push({ chain, link: first });
		};
		for (const v of order) if (isNode(v)) for (const link of incident.get(v)!) if (!seen.has(link)) walk(v, link);
		for (const v of order) for (const link of incident.get(v)!) if (!seen.has(link)) { forced.add(v); walk(v, link); }
		return chains;
	};
	let chains = walkAll();
	for (let pass = 0; pass < 2 && chains.some(({ chain }) => chain[0] === chain[chain.length - 1]); pass++) { for (const { chain } of chains) if (chain[0] === chain[chain.length - 1]) forced.add(chain[chain.length >> 1]!); chains = walkAll(); }
	for (const { chain, link } of chains) {
		const from = nodeOf(chain[0]!), to = nodeOf(chain[chain.length - 1]!), points = chain.map(v => [...vertices[v]!] as MapPoint), locations = [chain[0]!, chain[chain.length - 1]!].flatMap(v => { const objectId = bound.get(v); return objectId ? [{ objectId, point: [...vertices[v]!] as MapPoint }] : []; });
		// No layer references: nothing can change an imported map's ground while it holds these roads, and they make up most of a graph's storage.
		edges.push({ id: `az-route-${edges.length}`, from, to, points, lengthKm: routeLength(placed, points), class: link.class, origin: 'authored', placementState: 'pinned', inputs: { layers: [], locations }, ...(link.name ? { name: link.name } : {}) });
	}
	return { graph: { version: 1, nodes, edges, connections: [] }, used, empty, crossings, unknown };
}

const groupCells = (owners: readonly number[]) => { const groups = new Map<number, number[]>(); owners.forEach((owner, cell) => { if (owner > 0) { const held = groups.get(owner); if (held) held.push(cell); else groups.set(owner, [cell]); } }); return groups; };

/** The whole conversion. It holds no state and touches no map: the caller reviews the result and applies it through guarded storage. */
export async function azgaarProposal(value: unknown, base: MapDocument, options: AzgaarOptions, checkpoint: Checkpoint): Promise<AzgaarImport> {
	const s = readSource(value), perPixel = kmPerPixel(s, options.kmPerUnit), size = measure(s, perPixel), refusal = scaleRefusal(base.scale, size); if (refusal) refuse(refusal);
	const scale = base.scale as AzgaarScale, n = s.cells.length, warnings: string[] = [], approximated: string[] = [];
	if (!AZGAAR_TESTED_VERSIONS.includes(s.version)) warnings.push(`Azgaar version ${s.version || 'unknown'} has not been tested; the checks above still passed.`);
	if (s.defaultRelief) warnings.push('The export has no relief rules: mountains were read at Azgaar’s default height.');
	const land = s.cells.map(cell => isGround(cell) || isLake(s, cell)), sea = land.map(v => !v), heights = s.cells.map(cell => { const h = isGround(cell) ? cell.h : isLake(s, cell) ? s.features[cell.f]!.height ?? cell.h : SEA_LEVEL; return Math.max(0, Math.min(1, (h - SEA_LEVEL) / 80)); });
	const extent = { widthKm: size.frame[0], heightKm: size.frame[1] }, aspect = extent.widthKm / extent.heightKm;
	const sites = s.cells.map((cell): MapPoint => [cell.p[0] / s.width, cell.p[1] / s.height]);
	const triangles = await delaunayFaces(sites.map(([x, y]): MapPoint => [x * aspect, y]), meshRadius(n, aspect), aspect, checkpoint), mesh = meshFromTriangles(sites, triangles, aspect);
	await checkpoint();
	// The recipe describes the map and generates nothing: its values are what validation and layer keys read.
	const defaults = scale === 'world' ? DEFAULT_WORLD_RECIPE : scale === 'continent' ? DEFAULT_CONTINENT_RECIPE : scale === 'country' ? DEFAULT_COUNTRY_RECIPE : DEFAULT_REGION_RECIPE, landform = scale === 'world' || scale === 'continent' || !mesh.boundary.some((b, i) => b && land[i]) ? 'island' : sea.some(Boolean) ? 'coastal' : 'landlocked';
	const draft: Record<string, unknown> = { ...defaults, extent, detail: AZGAAR_DEFAULT_DETAIL, locations: { cities: 0, villages: 0, naturalFeatures: 0, sites: 0 }, constraints: { landform, mountainRanges: { min: 0, max: 6 }, rivers: { min: 0, max: 24 }, lakes: { min: 0, max: 12 } } };
	delete draft.settlementCounts; if (scale === 'world') draft.planar = true; else delete draft.divisions; if (scale === 'country' || scale === 'continent') draft.size = { widthKm: size.land[0], heightKm: size.land[1] }; if (scale === 'continent') draft.regions = 0;
	const recipe: V2Recipe = normalizeRecipe(draft), imported: ImportedSource = { format: 'azgaar-full-json', sourceVersion: s.version || 'unknown', sourceSha256: options.sha256, sourceName: (s.name.trim() || options.fileName).replace(/\p{Cc}/gu, ' ').slice(0, 256), adapter: 1 };
	const config = { ...generationV2(recipe), lockSeed: true, imported };
	const mask = land.map(v => v ? 1 : 0), domain: Domain = { kind: 'domain', mesh, mask, landform };
	const elevation: Elevation = { kind: 'elevation', heights, ridges: [] };

	const lakeCells = new Map<number, number[]>(); s.cells.forEach((cell, i) => { if (!isGround(cell) && isLake(s, cell)) { const held = lakeCells.get(cell.f); if (held) held.push(i); else lakeCells.set(cell.f, [i]); } });
	const lakeIds = [...lakeCells.keys()], lakes = lakeIds.map(f => lakeCells.get(f)!), terminal = lakeIds.flatMap((f, k) => ['salt', 'dry'].includes(s.features[f]!.group) ? [k] : []);
	const courses = riverCourses(s, domain, sea), forced = new Array<number>(n).fill(-1);
	for (const path of courses.paths) path.slice(0, -1).forEach((cell, k) => { forced[cell] = path[k + 1]!; });
	if (courses.joined) approximated.push(`${courses.joined} river step${courses.joined === 1 ? ' skips' : 's skip'} cells in the export and ${courses.joined === 1 ? 'was' : 'were'} joined along Saga’s mesh.`);
	if (courses.dropped) warnings.push(`${courses.dropped} river${courses.dropped === 1 ? ' has' : 's have'} no course of its own to keep and ${courses.dropped === 1 ? 'was' : 'were'} left out.`);
	// Drainage ends at the sea, the frame or a salt or dry lake, except where a river is held to run on through.
	const sinks = new Set(terminal.map(k => lakes[k]![0]!)), roots = mask.map((v, i) => forced[i]! < 0 && (v <= 0 || mesh.boundary[i]! || sinks.has(i)));
	const drained = await flood(mesh, mask, heights, checkpoint, roots, forced);
	if (drained.order.length !== n) refuse('The rivers of this map form a loop: their cells do not drain anywhere.');
	const wet = s.cells.reduce((sum, _, i) => sum + (land[i] ? s.precipitation[i]! : 0), 0) / Math.max(1, land.filter(Boolean).length) || 1, gathered = new Array<number>(n).fill(0);
	s.cells.forEach((_, i) => { if (land[i]) gathered[i] = Math.max(.05, s.precipitation[i]! / wet); });
	// Runoff is measured to fit its stored range, so a river's share of it stays true however many cells the map has.
	const fit = Math.min(1, 100 / gathered.reduce((sum, v) => sum + v, 0));
	const accumulation = gathered.map(v => v * fit); for (let k = n - 1; k >= 0; k--) { const i = drained.order[k]!, to = drained.receiver[i]!; if (to >= 0) accumulation[to]! += accumulation[i]!; }
	const water: Drainage = { kind: 'drainage', filled: drained.filled, receiver: drained.receiver, accumulation: accumulation.map(a => Math.min(100, a)), order: drained.order, lakes, ...(terminal.length ? { terminal } : {}) };
	await checkpoint();

	const belongs = new Map<number, number>(), { paths, flow } = courses, lakeSet = new Set(lakes.flat());
	const mouths = paths.map((path, p) => { const last = path[path.length - 1]!; return sea[last] ? 'sea' as const : lakeSet.has(last) ? 'basin' as const : paths.some((other, q) => q !== p && other.includes(last)) ? 'confluence' as const : mesh.boundary[last] ? 'frame' as const : 'basin' as const; });
	const inland = mouths.filter((mouth, p) => mouth === 'basin' && !lakeSet.has(paths[p]![paths[p]!.length - 1]!)).length; if (inland) warnings.push(`${inland} river${inland === 1 ? ' ends' : 's end'} on dry land inside the map.`);
	paths.forEach((path, p) => { for (const cell of mouths[p] === 'confluence' || mouths[p] === 'sea' ? path.slice(0, -1) : path) if (!belongs.has(cell)) belongs.set(cell, p); });
	const order = new Array<number>(paths.length).fill(0), orderOf = (p: number): number => {
		if (order[p]) return order[p]; order[p] = 1; let best = 1, count = 0;
		for (let q = 0; q < paths.length; q++) if (q !== p && mouths[q] === 'confluence' && belongs.get(paths[q]![paths[q]!.length - 1]!) === p) { const v = orderOf(q); if (v > best) { best = v; count = 1; } else if (v === best) count++; }
		order[p] = count > 1 ? best + 1 : best; return order[p];
	};
	paths.forEach((_, p) => orderOf(p));
	const rivers: Rivers = { kind: 'rivers', siteCount: n, paths, flow, order, mouths }, total = runoff(mask, water) || 1;
	const riverFeatures = paths.map((path, p): MapFeature => ({ id: `v2-river-${p}`, kind: riverClass(water.accumulation[path[Math.max(0, path.length - 2)]!]! / total, order[p]!), geometry: { type: 'polyline', points: riverPoints(domain, path) }, flow: flow[p]!, ...(courses.names[p] ? { name: courses.names[p] } : {}) }));

	const unknownBiomes = new Map<string, number>();
	const cover = s.cells.map((cell, i) => {
		if (!isGround(cell)) return '';
		if (cell.h >= s.mountainHeight) return s.temperature[i]! <= s.snowTemperature ? 'alpine' : 'mountain';
		const name = s.biomes[cell.biome]!, known = BIOME_COVER[name]; if (known) return known;
		unknownBiomes.set(name, (unknownBiomes.get(name) ?? 0) + 1); return UNKNOWN_COVER;
	});
	for (const [name, cells] of unknownBiomes) warnings.push(`Biome “${name}” is not one Saga knows: its ${cells} cell${cells === 1 ? ' is' : 's are'} shown as grassland.`);
	const fallback = (i: number): [number, number] => [Math.max(0, Math.min(1, (s.temperature[i]! + 10) / 50)), Math.max(0, Math.min(1, (s.precipitation[i]! / 25) ** .35))];
	const tendency = s.cells.map((_, i) => COVER_CLIMATE[cover[i]!] ?? fallback(i));
	const climate: Climate = { kind: 'climate', temperature: tendency.map(v => v[0]), moisture: tendency.map(v => v[1]) };
	approximated.push('Climate is stored as the tendencies of each cell’s cover, not converted temperatures.');

	// The political map at this scale. A World's landmasses large enough to be a Continent are its Continents, and everything political lies over them.
	// A Continent's states are its Countries, with provinces over them. Below that, provinces divide the map where it has them.
	const reach = new Map<number, [number, number, number, number]>(); s.cells.forEach(cell => { if (!isGround(cell)) return; const box = reach.get(cell.f); if (!box) reach.set(cell.f, [cell.p[0], cell.p[1], cell.p[0], cell.p[1]]); else { box[0] = Math.min(box[0], cell.p[0]); box[1] = Math.min(box[1], cell.p[1]); box[2] = Math.max(box[2], cell.p[0]); box[3] = Math.max(box[3], cell.p[1]); } });
	const continental = (f: number) => { const box = reach.get(f); return !!box && (box[2] - box[0]) * perPixel >= RECIPE_LIMITS.continent.minKm && (box[3] - box[1]) * perPixel >= RECIPE_LIMITS.continent.minKm; };
	const landmassOf = scale === 'world' ? withLakes(s.cells.map(cell => isGround(cell) && continental(cell.f) ? cell.f : 0), lakes, mesh.neighbours) : [];
	const stateOf = withLakes(s.cells.map(cell => cell.state), lakes, mesh.neighbours), provinceOf = withLakes(s.cells.map(cell => cell.province), lakes, mesh.neighbours);
	const stateCells = groupCells(stateOf), provinceCells = groupCells(provinceOf), hasProvinces = provinceCells.size > 0;
	const world = scale === 'world', adminIsState = scale === 'continent' || !hasProvinces, adminKind = world ? 'continent' : scale === 'continent' ? 'country' : 'region', adminOf = world ? landmassOf : adminIsState ? stateOf : provinceOf, admin = groupCells(adminOf), prefix = world ? 'landmass' : adminIsState ? 'state' : 'province';
	const overlays: { id: string; cells: number[] }[] = [], objects: MapObject[] = [], named = (name: string | undefined) => name ? { name } : {};
	const area = (id: string, kind: string, cells: readonly number[], name?: string): MapObject => ({ id, kind, origin: 'authored', placementState: 'pinned', geometry: { type: 'multipolygon', polygons: areaPolygons(mesh, cells) }, ...named(name) });
	const adminName = (id: number) => world ? s.features[id]!.name : adminIsState ? s.names.state.get(id) : s.names.province.get(id);
	const adminIds = [...admin.keys()].sort((a, b) => a - b), adminIndex = new Map(adminIds.map((id, k) => [id, k])), administrative = adminIds.map(id => `az-${prefix}-${id}`);
	const owner = adminOf.map((id, cell) => land[cell] && id > 0 ? adminIndex.get(id)! : -1);
	for (const id of adminIds) objects.push(area(`az-${prefix}-${id}`, adminKind, admin.get(id)!, adminName(id)));
	await checkpoint();
	const layered: [string, Map<number, number[]>, Map<number, string>][] = world ? [['state', stateCells, s.names.state], ['province', provinceCells, s.names.province]] : scale === 'continent' ? [['province', provinceCells, s.names.province]] : hasProvinces && stateCells.size > 1 ? [['state', stateCells, s.names.state]] : [];
	for (const [overlayPrefix, overlaid, names] of layered) for (const id of [...overlaid.keys()].sort((a, b) => a - b)) { const cells = overlaid.get(id)!; overlays.push({ id: `az-${overlayPrefix}-${id}`, cells }); objects.push(area(`az-${overlayPrefix}-${id}`, 'region', cells, names.get(id))); }
	for (const zone of s.zones) if (zone.cells.length) { overlays.push({ id: `az-zone-${zone.index}`, cells: zone.cells }); objects.push(area(`az-zone-${zone.index}`, 'region', zone.cells, zone.name)); }
	await checkpoint();
	const undivided = owner.reduce((sum, k, cell) => sum + (k < 0 && land[cell] ? 1 : 0), 0);
	if (world) approximated.push('Landmasses of at least 500 km each way become Continents. States and provinces lie over them as overlays.');
	if (undivided && adminIds.length) warnings.push(world ? `${undivided.toLocaleString()} land cell${undivided === 1 ? ' lies' : 's lie'} on islands too small to be a Continent. They belong to none.` : `${undivided.toLocaleString()} land cell${undivided === 1 ? ' belongs' : 's belong'} to no ${adminKind}, as in the export. It stays undivided.`);
	if (lakes.length && adminIds.length) approximated.push('Lakes join the area around them.');

	const point = (x: number, y: number): MapPoint => [x / s.width, y / s.height], unknownGroups = new Map<string, number>(), settled = { city: 0, village: 0, site: 0 } as Record<string, number>;
	for (const burg of s.burgs) {
		const known = BURG_GROUPS[singular(burg.group)]; if (!known && !burg.capital) unknownGroups.set(burg.group || '(none)', (unknownGroups.get(burg.group || '(none)') ?? 0) + 1);
		const kind = burg.capital ? 'city' : known?.kind ?? 'site', population = Math.round(burg.population * s.people), feature = burg.capital ? 'capital' : burg.port ? 'port' : undefined; settled[kind]!++;
		objects.push({ id: `az-burg-${burg.index}`, kind, origin: 'authored', placementState: 'pinned', geometry: { type: 'point', point: point(burg.x, burg.y) }, importance: burg.capital ? 1 : known?.importance ?? 3, ...(feature ? { feature } : {}), ...(Number.isSafeInteger(population) ? { generatedPopulation: population } : {}), ...named(burg.name) });
	}
	for (const [group, count] of unknownGroups) warnings.push(`Settlement group “${group}” is not one Saga knows: ${count} settlement${count === 1 ? ' is' : 's are'} placed as a Site.`);
	const markers = s.markers.map((marker): MapObject => ({ id: `az-marker-${marker.index}`, kind: isGround(s.cells[marker.cell]!) ? 'site' : 'natural-feature', origin: 'authored', placementState: 'pinned', geometry: { type: 'point', point: point(marker.x, marker.y) }, importance: 3, ...named(marker.name) }));
	objects.push(...markers);
	// A sea, lake or island is a named mass, which at every scale is a natural-feature point: Saga's water and cover features are merged by kind and hold no single lake. A landmass that is a World's Continent already has its name.
	const bodies = new Map<number, number[]>(); s.cells.forEach((cell, i) => { const held = bodies.get(cell.f); if (held) held.push(i); else bodies.set(cell.f, [i]); });
	const masses = [...bodies].sort((a, b) => a[0] - b[0]).flatMap(([f, cells]): MapObject[] => {
		const body = s.features[f]!, word = FEATURE_WORDS[body.type]; if (!word || !body.name || world && continental(f)) return [];
		const x = cells.reduce((sum, i) => sum + s.cells[i]!.p[0], 0) / cells.length, y = cells.reduce((sum, i) => sum + s.cells[i]!.p[1], 0) / cells.length, centre = cells.reduce((best, i) => Math.hypot(s.cells[i]!.p[0] - x, s.cells[i]!.p[1] - y) < Math.hypot(s.cells[best]!.p[0] - x, s.cells[best]!.p[1] - y) ? i : best, cells[0]!);
		return [{ id: `az-feature-${f}`, kind: 'natural-feature', origin: 'authored', placementState: 'pinned', geometry: { type: 'point', point: point(s.cells[centre]!.p[0], s.cells[centre]!.p[1]) }, importance: body.type === 'ocean' ? 2 : 3, ...named(nameOf(body.name, word)) }];
	});
	objects.push(...masses);

	const features: Record<V2Layer, () => Promise<MapFeature[]>> = {
		boundary: () => areas(domain, mask.map(v => v > 0 ? 'land' : ''), 'boundary', checkpoint),
		elevation: () => areas(domain, bands(domain, heights.map((h, i) => land[i] ? elevationBand(h) : '')), 'elevation', checkpoint),
		water: () => areas(domain, waterLabels(domain, water, aspect), 'water', checkpoint),
		rivers: () => Promise.resolve(riverFeatures),
		climate: () => areas(domain, bands(domain, climate.temperature.map((t, i) => land[i] ? climateBand(t) : '')), 'climate', checkpoint),
		// Cover is the author's, so nothing small is merged away.
		terrain: () => areas(domain, cover, 'terrain', checkpoint),
		settlements: () => Promise.resolve([]), subdivisions: () => Promise.resolve([]),
	};
	const simulations: Partial<Record<V2Layer, MapLayer['simulation']>> = { boundary: domain, elevation, water, rivers, climate };
	const document = emptyMap(scale, base.owner, base.locationPath, s.seed); document.mapId = base.mapId; document.revision = base.revision; document.generator.v2 = config;
	const dependencies = v2Dependencies(recipe), layers: MapLayer[] = [];
	for (const kind of v2Layers(recipe)) {
		layers.push({ id: `layer-${kind}`, kind, revision: 1, dependsOn: dependencies[kind].map(upstream => ({ layerId: `layer-${upstream}`, revision: 1 })), features: await features[kind](),
			generatedWith: { seed: s.seed, settings: { ...document.generator.settings }, key: v2LayerKey(s.seed, config, kind) }, ...(simulations[kind] ? { simulation: simulations[kind] } : {}), ...(kind === 'subdivisions' ? { areas: { siteCount: n, owner, administrative, semantic: overlays.map(item => ({ objectId: item.id, cells: item.cells })) } } : {}) });
		await checkpoint();
	}
	document.layers = layers; document.objects = objects;
	// Roads go on the finished ground, because what they cross is read from it. They stay as drawn: a stretch Saga could not route is accepted, not moved or left out.
	let roadCount = 0, roadNames = 0;
	if (s.roads.length) {
		const { graph, used, empty, crossings, unknown } = azgaarRouteGraph(s, document);
		for (const [group, count] of unknown) warnings.push(`Route group “${group}” is not one Saga knows: ${count} route${count === 1 ? ' is' : 's are'} shown as secondary.`);
		if (empty) warnings.push(`${empty} road${empty === 1 ? ' has' : 's have'} no course of ${empty === 1 ? 'its' : 'their'} own and ${empty === 1 ? 'was' : 'were'} left out.`);
		if (crossings) approximated.push(`${crossings} road crossing${crossings === 1 ? '' : 's'} without a shared point became junction${crossings === 1 ? '' : 's'}.`);
		const vertexTotal = graph.edges.reduce((sum, edge) => sum + edge.points.length, 0);
		if (graph.nodes.length > 10000 || graph.edges.length > 10000 || vertexTotal > 20000 || graph.edges.some(edge => edge.points.length > 2000)) refuse(`This map’s roads make ${graph.edges.length.toLocaleString()} stretches and ${vertexTotal.toLocaleString()} points, more than a Saga map can hold. They are not thinned to fit.`);
		try { validateRouteIntersections(graph); } catch { refuse('This map’s roads cross in a way that could not be made into junctions.'); }
		if (graph.edges.length) {
			await checkpoint();
			const ground = routeGround(document); let flagged = 0;
			for (const edge of graph.edges) if (!routeGeometryOnGround(ground, edge.points)) { edge.terrainException = ROUTE_EXCEPTION; flagged++; }
			if (flagged) approximated.push(`${flagged} stretch${flagged === 1 ? '' : 'es'} of road cross${flagged === 1 ? 'es' : ''} ground Saga reads as too steep or as water, and ${flagged === 1 ? 'is' : 'are'} kept as drawn.`);
			layers.push({ id: 'layer-routes', kind: 'routes', revision: 1, dependsOn: [], features: [], routes: graph });
			roadCount = used; roadNames = graph.edges.filter(edge => edge.name).length;
		}
	}
	// The readings a generated map opens with: the physical view shows the ground, a political view the areas and places on plain land.
	document.views = base.views.map((view, k) => ({ ...view, visibleLayers: layers.filter(layer => layer.kind !== 'climate' && (k !== 1 || layer.kind !== 'elevation' && layer.kind !== 'terrain')).map(layer => layer.id) }));
	const { seaRoutes, journeys, cultures, religions, markerNotes } = s.dropped;
	const dropped = [seaRoutes ? `${seaRoutes} sea route${seaRoutes === 1 ? '' : 's'}: Saga has no sea routes yet.` : '', journeys ? `${journeys} journey${journeys === 1 ? '' : 's'}: Saga journeys belong to Timeline Events.` : '', cultures ? `${cultures} culture${cultures === 1 ? '' : 's'}` : '', religions ? `${religions} religion${religions === 1 ? '' : 's'}` : '', markerNotes ? `${markerNotes} marker note${markerNotes === 1 ? '' : 's'}` : '', 'Diplomacy, campaigns and military.'].filter(Boolean);
	const report: AzgaarReport = { name: imported.sourceName, version: s.version, scale: AZGAAR_KINDS.find(([kind]) => kind === scale)![1], frameKm: size.frame, landKm: size.land, approximated, dropped, warnings,
		kept: [{ label: 'Cells', count: n }, { label: 'Land cells', count: land.filter(Boolean).length }, { label: 'Rivers', count: paths.length }, { label: 'Lakes', count: lakes.length }, { label: world ? 'Continents' : adminKind === 'country' ? 'Countries' : 'Regions', count: adminIds.length },
			{ label: 'Overlays', count: overlays.length }, { label: 'Cities and towns', count: settled.city! }, { label: 'Villages', count: settled.village! }, { label: 'Sites', count: settled.site! + markers.filter(o => o.kind === 'site').length }, { label: 'Natural features', count: markers.filter(o => o.kind === 'natural-feature').length + masses.length }, { label: 'Roads and trails', count: roadCount }, { label: 'Names', count: objects.filter(o => o.name).length + riverFeatures.filter(f => f.name).length + roadNames }].filter(item => item.count) };
	return { document, report };
}
