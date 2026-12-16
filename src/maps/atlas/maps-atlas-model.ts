import { validMapIcon, mapId, decodeMapRecord, validVaultReference, type MapOwner } from '../maps-model';
import { isGeneratedMap, type MapRecord } from '../image/maps-image-model';
import type { RouteClass } from '../routes/maps-routes';
import { geometryMarker } from '../rendering/maps-projection';
import type { PolygonArea } from '../landscape/maps-v2-mesh';
import { polygonsOverlap, validAreas } from '../landscape/maps-v2-validation';

/** The owner's one Geographical Atlas. It is stored beside the owner's other maps but is not a MapRecord: it has no
 * Location or scale of its own, so nothing that draws or generates a map can receive it. Positions are geographic
 * and live here, never in Lore. The basemap supplies pictures only, so nothing here comes from it. */
export interface AtlasFocus {
	/** Longitude, then latitude, in degrees. */
	center: [number, number];
	zoom: number;
	/** West, south, east, north: the viewport the author accepted, not a boundary. West above east crosses the antimeridian. */
	bounds?: [number, number, number, number];
}
export interface AtlasLocation {
	icon?: string;
	/** Stable across renames. */
	id: string;
	lorePath: string;
	/** The Atlas is this Location's primary map. A map the Location already had stays saved, unused, until this is cleared. */
	primary: boolean;
	/** Absent while the Location is Unplaced: its reference and primary choice survive without a position. */
	focus?: AtlasFocus;
}
/** The provider's styles, by name. 3D is its Liberty style tilted, which is how the provider itself offers it. */
export const ATLAS_BASEMAPS = ['positron', 'bright', 'liberty', 'dark', 'fiord', '3d'] as const;
export type AtlasBasemap = typeof ATLAS_BASEMAPS[number];
/** Longitude, then latitude. Authored geometry keeps its longitudes continuous, so one that crosses the date line runs past 180 rather than jumping. */
export type AtlasPoint = [number, number];
export interface AtlasPolygon { outer: AtlasPoint[]; holes: AtlasPoint[][]; }
export const ATLAS_AREA_KINDS = { administrative: ['continent', 'country', 'region'], semantic: ['natural-feature', 'site', 'region'] } as const;
export type AtlasAreaRole = keyof typeof ATLAS_AREA_KINDS;
export interface AtlasArea {
	id: string; role: AtlasAreaRole; kind: string; polygons: AtlasPolygon[];
	/** The Location on this Atlas it outlines, by its stable ID. At most one area per Location. */
	location?: string;
	/** For an area with no Location, which is otherwise titled by its Kind. */
	name?: string;
}
export const ATLAS_ROAD_PROFILES = ['car', 'bike', 'foot'] as const;
export type AtlasRoadProfile = typeof ATLAS_ROAD_PROFILES[number];
/** How a road-following route was asked for. Its saved `points` are the authority: nothing is requested again unless the author edits it. */
export interface AtlasRoads { profile: AtlasRoadProfile; waypoints: AtlasPoint[]; }
export interface AtlasRoute {
	id: string; class: RouteClass; points: AtlasPoint[];
	/** Locations its ends were placed on, by stable ID. One that has since moved leaves the route for review, never snapped. */
	fromLocation?: string; toLocation?: string;
	roads?: AtlasRoads;
}
export const ATLAS_LAYERS = ['pins', 'names', 'areas', 'routes', 'other-books'] as const;
export type AtlasLayer = typeof ATLAS_LAYERS[number];
export interface AtlasView { id: string; name: string; visibleLayers: AtlasLayer[]; }
export interface AtlasDocument {
	version: 1; source: 'atlas'; mapId: string; owner: MapOwner; revision: number; provider: 'openfreemap'; locations: AtlasLocation[];
	/** Absent: follow the Obsidian theme. A picture choice shared by every leaf of this owner, not map data. */
	basemap?: AtlasBasemap;
	areas?: AtlasArea[]; routes?: AtlasRoute[];
	/** Named layer choices. Absent: everything shows. Which one a tab uses belongs to the tab. */
	views?: AtlasView[];
}
export type StoredMap = MapRecord | AtlasDocument;

/** Web Mercator's limit. Anything beyond it cannot be drawn where it says it is. */
export const ATLAS_MAX_LATITUDE = 85.051129;
export const ATLAS_MAX_ZOOM = 22;
export const ATLAS_MAX_LOCATIONS = 10000;
export const ATLAS_MAX_AREAS = 1024, ATLAS_MAX_AREA_VERTICES = 2048, ATLAS_MAX_TOTAL_AREA_VERTICES = 8192;
export const ATLAS_MAX_ROUTES = 10000, ATLAS_MAX_ROUTE_POINTS = 2000, ATLAS_MAX_TOTAL_ROUTE_POINTS = 20000, ATLAS_MAX_ROAD_WAYPOINTS = 25, ATLAS_MAX_VIEWS = 64;
const check: (condition: unknown, message: string) => asserts condition = (condition, message) => { if (!condition) throw new Error(`Atlas needs repair: ${message}`); };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (v: Record<string, unknown>, allowed: readonly string[]) => Object.keys(v).every(key => allowed.includes(key));
const stableId = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]+$/u.test(v);
const degrees = (v: unknown, limit: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit;
const edge = (v: unknown): v is number => degrees(v, 180);
const longitude = (v: unknown): v is number => edge(v) && v !== 180;
const latitude = (v: unknown): v is number => degrees(v, ATLAS_MAX_LATITUDE);

export function isAtlasMap(document: StoredMap): document is AtlasDocument { return 'source' in document && document.source === 'atlas'; }
export function isAtlasBasemap(value: unknown): value is AtlasBasemap { return (ATLAS_BASEMAPS as readonly unknown[]).includes(value); }
function validateFocus(value: unknown): asserts value is AtlasFocus {
	check(record(value) && own(value, ['center', 'zoom', 'bounds']), 'invalid focus.');
	const { center, zoom, bounds } = value;
	check(Array.isArray(center) && center.length === 2 && longitude(center[0]) && latitude(center[1]), 'a center needs a normalized longitude and a supported latitude, in that order.');
	check(typeof zoom === 'number' && Number.isFinite(zoom) && zoom >= 0 && zoom <= ATLAS_MAX_ZOOM, 'invalid focus zoom.');
	if (bounds === undefined) return;
	check(Array.isArray(bounds) && bounds.length === 4 && edge(bounds[0]) && latitude(bounds[1]) && edge(bounds[2]) && latitude(bounds[3]) && bounds[1] < bounds[3] && bounds[0] !== bounds[2], 'invalid focus bounds.');
	const [west, south, east, north] = bounds as number[] as [number, number, number, number], [lng, lat] = center as [number, number];
	check(lat >= south && lat <= north && (west < east ? lng >= west && lng <= east : lng >= west || lng <= east), 'a focus center must lie inside its bounds.');
}
const pathPoint = (v: unknown): v is AtlasPoint => Array.isArray(v) && v.length === 2 && degrees(v[0], 540) && latitude(v[1]);
/** A path runs continuously: a jump of half the world is a date line crossed the wrong way, not a road. */
const continuous = (points: readonly AtlasPoint[]) => points.every((p, i) => !i || Math.abs(p[0] - points[i - 1]![0]) < 180);
const validRingShape = (ring: unknown): ring is AtlasPoint[] => Array.isArray(ring) && ring.length >= 3 && ring.every(pathPoint) && continuous(ring) && Math.abs(ring[0]![0] - ring.at(-1)![0]) < 180;
/** Web Mercator's unit square, the plane the map is drawn in. x runs past 0 and 1 where a shape crosses the date line. */
export const atlasMercator = ([lng, lat]: readonly [number, number]): [number, number] => [(lng + 180) / 360, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2];
export const atlasFromMercator = ([x, y]: readonly [number, number]): AtlasPoint => [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI];
/** A square around these shapes, as the unit plane Saga's polygon tools work in. At street zoom the whole world's plane would round small rings away. */
export function atlasPlane(polygons: readonly AtlasPolygon[], extra: readonly AtlasPoint[] = [], margin = 0): { into: (p: readonly [number, number]) => [number, number]; out: (p: readonly [number, number]) => AtlasPoint; scale: number } {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	const see = (p: readonly [number, number]) => { const [x, y] = atlasMercator(p); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
	for (const polygon of polygons) polygon.outer.forEach(see);
	extra.forEach(see);
	const side = Math.max(x1 - x0, y1 - y0, 1e-9) + margin * 2, scale = 1 / (side * 1.1), ox = (x0 + x1) / 2 - side * .55, oy = (y0 + y1) / 2 - side * .55;
	return { scale, into: p => { const [x, y] = atlasMercator(p); return [(x - ox) * scale, (y - oy) * scale]; }, out: ([x, y]) => atlasFromMercator([x / scale + ox, y / scale + oy]) };
}
const planar = (plane: ReturnType<typeof atlasPlane>, polygons: readonly AtlasPolygon[]): PolygonArea[] => polygons.map(p => ({ outer: p.outer.map(plane.into), holes: p.holes.map(h => h.map(plane.into)) }));
export const atlasAreaVertices = (polygons: readonly AtlasPolygon[]) => polygons.reduce((n, p) => n + p.outer.length + p.holes.reduce((m, h) => m + h.length, 0), 0);
/** Rings, holes and self-crossings, by the same validator as every other map's areas. */
export function atlasPolygonsValid(polygons: readonly AtlasPolygon[]): boolean { return validAreas(planar(atlasPlane(polygons), polygons)); }
function validateArea(area: Record<string, unknown>, locations: ReadonlySet<string>): void {
	check(own(area, ['id', 'role', 'kind', 'polygons', 'location', 'name']) && (area.role === 'administrative' || area.role === 'semantic'), 'invalid area.');
	check((ATLAS_AREA_KINDS[area.role] as readonly unknown[]).includes(area.kind), 'area Kind does not match its role.');
	check(area.location === undefined || typeof area.location === 'string' && locations.has(area.location), 'an area names a Location that is not on the Atlas.');
	check(area.name === undefined || typeof area.name === 'string' && !!area.name.trim() && area.name.length <= 200, 'invalid area name.');
	const polygons = area.polygons;
	check(Array.isArray(polygons) && polygons.length > 0 && polygons.every(p => record(p) && own(p, ['outer', 'holes']) && validRingShape(p.outer) && Array.isArray(p.holes) && p.holes.every(validRingShape)), 'invalid area geometry.');
	check(atlasAreaVertices(polygons as AtlasPolygon[]) <= ATLAS_MAX_AREA_VERTICES, 'area vertex capacity exceeded.');
	check(atlasPolygonsValid(polygons as AtlasPolygon[]), 'an area crosses itself or has a hole outside it.');
}
function validateRoute(route: Record<string, unknown>, locations: ReadonlySet<string>): void {
	check(own(route, ['id', 'class', 'points', 'fromLocation', 'toLocation', 'roads']) && (route.class === 'primary' || route.class === 'secondary' || route.class === 'trail'), 'invalid route.');
	const points = route.points;
	check(Array.isArray(points) && points.length >= 2 && points.length <= ATLAS_MAX_ROUTE_POINTS && points.every(pathPoint) && continuous(points), 'invalid route geometry.');
	const path: AtlasPoint[] = points;
	check(!path.some((p, i) => i > 0 && p[0] === path[i - 1]![0] && p[1] === path[i - 1]![1]), 'a route has a zero-length segment.');
	for (const key of ['fromLocation', 'toLocation']) check(route[key] === undefined || typeof route[key] === 'string' && locations.has(route[key]), 'a route names a Location that is not on the Atlas.');
	if (route.roads === undefined) return;
	const roads = route.roads;
	check(record(roads) && own(roads, ['profile', 'waypoints']) && (ATLAS_ROAD_PROFILES as readonly unknown[]).includes(roads.profile) && Array.isArray(roads.waypoints) && roads.waypoints.length >= 2 && roads.waypoints.length <= ATLAS_MAX_ROAD_WAYPOINTS && roads.waypoints.every(pathPoint), 'invalid road request.');
	let from = 0;
	for (const waypoint of roads.waypoints) {
		const at = path.findIndex((p, i) => i >= from && p[0] === waypoint[0] && p[1] === waypoint[1]);
		check(at >= 0, 'a road route has lost one of its waypoints.'); from = at;
	}
}
export function validateAtlas(value: unknown): asserts value is AtlasDocument {
	check(record(value) && own(value, ['version', 'source', 'mapId', 'owner', 'revision', 'provider', 'locations', 'basemap', 'areas', 'routes', 'views']), 'unknown Atlas fields.');
	check(value.version === 1 && value.source === 'atlas' && value.provider === 'openfreemap', 'unsupported Atlas version or provider.');
	check(stableId(value.mapId) && Number.isSafeInteger(value.revision) && Number(value.revision) >= 0, 'invalid Atlas identity or revision.');
	check(value.basemap === undefined || isAtlasBasemap(value.basemap), 'unknown basemap style.');
	check(record(value.owner) && own(value.owner, ['kind', 'id']) && ['project', 'series'].includes(String(value.owner.kind)) && typeof value.owner.id === 'string' && !!value.owner.id, 'invalid owner.');
	check(Array.isArray(value.locations) && value.locations.length <= ATLAS_MAX_LOCATIONS, 'invalid or too many Locations.');
	const ids = new Set<string>(), paths = new Set<string>();
	for (const item of value.locations as unknown[]) {
		check(record(item) && own(item, ['id', 'lorePath', 'primary', 'focus', 'icon']), 'invalid Location reference.');
		check(item.icon === undefined || validMapIcon(item.icon), 'invalid pin icon.');
		check(stableId(item.id) && !ids.has(item.id), 'invalid or duplicate Location reference IDs.'); ids.add(item.id);
		check(validVaultReference(item.lorePath) && !paths.has(item.lorePath), 'invalid or duplicate Location paths.'); paths.add(item.lorePath);
		check(typeof item.primary === 'boolean', 'invalid primary choice.');
		if (item.focus !== undefined) validateFocus(item.focus);
	}
	const fresh = (id: unknown) => { check(stableId(id) && !ids.has(id), 'invalid or duplicate IDs.'); ids.add(id); }, locations: ReadonlySet<string> = new Set(ids);
	if (value.areas !== undefined) {
		check(Array.isArray(value.areas) && value.areas.length <= ATLAS_MAX_AREAS, 'invalid or too many areas.');
		const outlined = new Set<string>(); let vertices = 0;
		for (const area of value.areas as unknown[]) {
			check(record(area), 'invalid area.'); fresh(area.id); validateArea(area, locations);
			if (typeof area.location === 'string') { check(!outlined.has(area.location), 'a Location has two areas.'); outlined.add(area.location); }
			vertices += atlasAreaVertices(area.polygons as AtlasPolygon[]);
		}
		check(vertices <= ATLAS_MAX_TOTAL_AREA_VERTICES, 'total area vertex capacity exceeded.');
		// Portugal holds Alentejo, so only administrative areas of one Kind must not overlap.
		const administrative = (value.areas as AtlasArea[]).filter(area => area.role === 'administrative');
		for (let i = 0; i < administrative.length; i++) for (let j = i + 1; j < administrative.length; j++) {
			const a = administrative[i]!, b = administrative[j]!; if (a.kind !== b.kind) continue;
			const plane = atlasPlane([...a.polygons, ...b.polygons]);
			check(!polygonsOverlap(planar(plane, a.polygons), planar(plane, b.polygons)), 'administrative areas of one Kind overlap.');
		}
	}
	if (value.routes !== undefined) {
		check(Array.isArray(value.routes) && value.routes.length <= ATLAS_MAX_ROUTES, 'invalid or too many routes.');
		let points = 0;
		for (const route of value.routes as unknown[]) { check(record(route), 'invalid route.'); fresh(route.id); validateRoute(route, locations); points += (route.points as unknown[]).length; }
		check(points <= ATLAS_MAX_TOTAL_ROUTE_POINTS, 'total route vertex capacity exceeded.');
	}
	if (value.views !== undefined) {
		check(Array.isArray(value.views) && value.views.length > 0 && value.views.length <= ATLAS_MAX_VIEWS, 'invalid views.');
		for (const view of value.views as unknown[]) {
			check(record(view) && own(view, ['id', 'name', 'visibleLayers']) && typeof view.name === 'string' && !!view.name.trim(), 'invalid view.'); fresh(view.id);
			check(Array.isArray(view.visibleLayers) && new Set(view.visibleLayers).size === view.visibleLayers.length && view.visibleLayers.every(layer => (ATLAS_LAYERS as readonly unknown[]).includes(layer)), 'invalid view layers.');
		}
	}
}
/** The universal storage boundary. Every other reader keeps parseMapRecord, which refuses an Atlas. */
export function parseStoredMap(content: string): StoredMap {
	const value: unknown = JSON.parse(content);
	if (record(value) && value.source === 'atlas') { validateAtlas(value); return value; }
	return decodeMapRecord(value);
}
export function serializeAtlas(document: AtlasDocument): string { validateAtlas(document); return JSON.stringify(document, null, 2) + '\n'; }
export function emptyAtlas(owner: MapOwner): AtlasDocument {
	return { version: 1, source: 'atlas', mapId: mapId('atlas'), owner: { kind: owner.kind, id: owner.id }, revision: 0, provider: 'openfreemap', locations: [] };
}

/** One Location's position from a renderer camera. A camera can sit past the date line or show more than the world, so its
 * longitudes wrap and an unusable viewport is left out. Rounding keeps stored bytes small, at about a centimetre. */
const wrapped = (lng: number) => ((lng + 180) % 360 + 360) % 360 - 180;
const rounded = (value: number, places: number) => Number(value.toFixed(places));
export function atlasFocusFromCamera(center: readonly [number, number], zoom: number, bounds?: readonly [number, number, number, number]): AtlasFocus {
	const focus: AtlasFocus = { center: [rounded(wrapped(center[0]), 7), rounded(center[1], 7)], zoom: rounded(zoom, 3) };
	if (focus.center[0] === 180) focus.center[0] = -180;
	if (bounds && bounds[2] - bounds[0] < 360) {
		const west = rounded(wrapped(bounds[0]), 7), wrappedEast = rounded(wrapped(bounds[2]), 7), east = wrappedEast === -180 ? 180 : wrappedEast;
		const south = rounded(Math.max(bounds[1], -ATLAS_MAX_LATITUDE), 7), north = rounded(Math.min(bounds[3], ATLAS_MAX_LATITUDE), 7);
		if (west !== east && south < north) focus.bounds = [west, south, east, north];
	}
	validateFocus(focus);
	return focus;
}
/** The map frame a Location gets on opening its map, before any source fills it. Choosing the Atlas replaces it outright. */
export function isUnusedMapFrame(document: MapRecord): boolean {
	return isGeneratedMap(document) && !document.layers.length && !document.objects.length && !document.childMaps.length && !document.generator.v2?.inherited && !document.generator.v2?.imported && !document.generator.v2?.influence;
}
/** A position as the camera to open it with. */
export function atlasCameraOf(focus: AtlasFocus): { center: [number, number]; zoom: number; bounds?: [number, number, number, number] } {
	return { center: [...focus.center], zoom: focus.zoom, ...(focus.bounds ? { bounds: [...focus.bounds] } : {}) };
}
/** A camera remembered in workspace layout. The layout is not a Saga authority, so a bad one is ignored, not repaired. */
export function atlasFocusFromState(value: unknown): AtlasFocus | undefined {
	try { validateFocus(value); return value; } catch { return undefined; }
}
/** How a leaf's camera leans in 3D. It belongs to the leaf, so it is never part of a stored position. */
export interface AtlasTilt { pitch: number; bearing: number; }
export const ATLAS_MAX_PITCH = 60;
export function atlasTiltFromState(value: unknown): AtlasTilt | undefined {
	if (!record(value) || !own(value, ['pitch', 'bearing'])) return undefined;
	const { pitch, bearing } = value;
	return typeof pitch === 'number' && pitch >= 0 && pitch <= ATLAS_MAX_PITCH && degrees(bearing, 180) ? { pitch, bearing } : undefined;
}
export function atlasLocation(document: AtlasDocument, lorePath: string): AtlasLocation | undefined { return document.locations.find(item => item.lorePath === lorePath); }
/** A new reference, or a new position for the existing one, whose identity is kept. */
export function withAtlasPlacement(document: AtlasDocument, lorePath: string, focus: AtlasFocus, primary: boolean): AtlasDocument {
	const existing = atlasLocation(document, lorePath);
	const location: AtlasLocation = { ...(existing ?? {}), id: existing?.id ?? mapId('location'), lorePath, primary, focus };
	return { ...document, locations: existing ? document.locations.map(item => item === existing ? location : item) : [...document.locations, location] };
}
/** Null goes back to following the Obsidian theme, which stores nothing. */
export function withAtlasBasemap(document: AtlasDocument, basemap: AtlasBasemap | null): AtlasDocument {
	const { basemap: _replaced, ...kept } = document;
	return basemap ? { ...kept, basemap } : kept;
}
export function withAtlasPrimary(document: AtlasDocument, lorePath: string, primary: boolean): AtlasDocument {
	if (!atlasLocation(document, lorePath)) throw new Error('This Location is not on the Atlas.');
	return { ...document, locations: document.locations.map(item => item.lorePath === lorePath ? { ...item, primary } : item) };
}
/** The nearest copy of a longitude to another, so a path continues across the date line rather than jumping back round the world. */
export const atlasContinue = (from: number, lng: number): number => lng + 360 * Math.round((from - lng) / 360);
export const atlasRounded = ([lng, lat]: readonly [number, number]): AtlasPoint => [rounded(lng, 7), rounded(Math.max(-ATLAS_MAX_LATITUDE, Math.min(ATLAS_MAX_LATITUDE, lat)), 7)];
/** Whether two points are one place, whichever copy of the world each is written on. */
export const atlasSamePlace = (a: readonly [number, number], b: readonly [number, number]): boolean => a[1] === b[1] && rounded(wrapped(a[0]), 7) === rounded(wrapped(b[0]), 7);
const EARTH_KM = 6371.0088, radians = (d: number) => d * Math.PI / 180;
/** Great-circle length on a sphere of the mean Earth radius: an estimate, within about half a percent of the ellipsoid. */
export function atlasLengthKm(points: readonly (readonly [number, number])[]): number {
	let km = 0;
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1]!, b = points[i]!, dLat = radians(b[1] - a[1]), dLng = radians(b[0] - a[0]);
		const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a[1])) * Math.cos(radians(b[1])) * Math.sin(dLng / 2) ** 2;
		km += 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
	}
	return km;
}
const ringKm2 = (ring: readonly AtlasPoint[]) => Math.abs(ring.reduce((sum, a, i) => { const b = ring[(i + 1) % ring.length]!; return sum + radians(b[0] - a[0]) * (2 + Math.sin(radians(a[1])) + Math.sin(radians(b[1]))); }, 0)) * EARTH_KM * EARTH_KM / 2;
/** Spherical polygon area, holes removed. The same estimate as `atlasLengthKm`. */
export const atlasAreaKm2 = (polygons: readonly AtlasPolygon[]): number => polygons.reduce((sum, p) => sum + ringKm2(p.outer) - p.holes.reduce((n, h) => n + ringKm2(h), 0), 0);
/** A camera framing these points: the ordinary stored shape, with a zoom for a leaf that can't fit by bounds. */
export function atlasFrameOf(points: readonly AtlasPoint[]): AtlasFocus {
	const lngs = points.map(p => p[0]), lats = points.map(p => p[1]), west = Math.min(...lngs), east = Math.max(...lngs), south = Math.min(...lats), north = Math.max(...lats);
	const padX = Math.max((east - west) * .1, .002), padY = Math.max((north - south) * .1, .002), span = Math.max(east - west + padX * 2, (north - south + padY * 2) * 1.4);
	return atlasFocusFromCamera([(west + east) / 2, (south + north) / 2], Math.max(0, Math.min(ATLAS_MAX_ZOOM, Math.log2(360 / span) + .6)), [west - padX, Math.max(-ATLAS_MAX_LATITUDE, south - padY), east + padX, Math.min(ATLAS_MAX_LATITUDE, north + padY)]);
}
/** A route's ends fix to Locations standing exactly there; anything else is free. */
export function atlasBindRoute(document: AtlasDocument, route: AtlasRoute): AtlasRoute {
	const { fromLocation: _from, toLocation: _to, ...free } = route, at = (point: AtlasPoint) => document.locations.find(item => item.focus && atlasSamePlace(item.focus.center, point))?.id;
	const from = at(route.points[0]!), to = at(route.points.at(-1)!);
	return { ...free, ...(from ? { fromLocation: from } : {}), ...(to ? { toLocation: to } : {}) };
}
/** False once an end's Location has moved or gone. The route stays as drawn, for the author to review. */
export function atlasRouteCurrent(document: { locations: readonly AtlasLocation[] }, route: AtlasRoute): boolean {
	const holds = (id: string | undefined, point: AtlasPoint) => { if (!id) return true; const focus = document.locations.find(item => item.id === id)?.focus; return !!focus && atlasSamePlace(focus.center, point); };
	return holds(route.fromLocation, route.points[0]!) && holds(route.toLocation, route.points.at(-1)!);
}
/** An edit starts from what it read, so a change made meanwhile in another tab refuses rather than being overwritten. */
function unchanged<T extends { id: string }>(items: readonly T[] | undefined, id: string, expected: T | null): void {
	const current = items?.find(item => item.id === id) ?? null;
	if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error('This changed in another tab while it was being edited. Cancel and review it.');
}
/** A refused edit isn't damage, so it says what is wrong with the edit rather than asking for repair. */
function acceptable(document: AtlasDocument): AtlasDocument {
	try { validateAtlas(document); return document; }
	catch (error) { throw new Error(`This can't be saved: ${(error instanceof Error ? error.message : String(error)).replace('Atlas needs repair: ', '')}`); }
}
const replaced = <T extends { id: string }>(items: readonly T[] | undefined, item: T): T[] => items?.some(other => other.id === item.id) ? items.map(other => other.id === item.id ? item : other) : [...(items ?? []), item];
/** An emptied collection stores nothing, as a document that never had one. */
function withCollection<K extends 'areas' | 'routes'>(document: AtlasDocument, key: K, items: NonNullable<AtlasDocument[K]>): AtlasDocument { const { [key]: _old, ...kept } = document; return (items.length ? { ...kept, [key]: items } : kept) as AtlasDocument; }
export function withAtlasArea(document: AtlasDocument, area: AtlasArea, expected: AtlasArea | null): AtlasDocument { unchanged(document.areas, area.id, expected); return acceptable({ ...document, areas: replaced(document.areas, area) }); }
export function withoutAtlasArea(document: AtlasDocument, area: AtlasArea): AtlasDocument { unchanged(document.areas, area.id, area); return withCollection(document, 'areas', (document.areas ?? []).filter(item => item.id !== area.id)); }
export function withAtlasRoute(document: AtlasDocument, route: AtlasRoute, expected: AtlasRoute | null): AtlasDocument { unchanged(document.routes, route.id, expected); return acceptable({ ...document, routes: replaced(document.routes, atlasBindRoute(document, route)) }); }
export function withoutAtlasRoute(document: AtlasDocument, route: AtlasRoute): AtlasDocument { unchanged(document.routes, route.id, route); return withCollection(document, 'routes', (document.routes ?? []).filter(item => item.id !== route.id)); }
/** The role an area has once its Kind comes from a Location's Lore. Null: no area can have this Kind, such as a City or Village. */
export function atlasAreaRoleOf(kind: string, preferred?: AtlasAreaRole): AtlasAreaRole | null {
	const fits = (role: AtlasAreaRole) => (ATLAS_AREA_KINDS[role] as readonly string[]).includes(kind);
	if (preferred && fits(preferred)) return preferred;
	return fits('administrative') ? 'administrative' : fits('semantic') ? 'semantic' : null;
}
/** Lore's Kind names, as area Kinds are written. */
export const atlasAreaKind = (loreKind: string): string => loreKind.trim().toLowerCase().replace(/\s+/gu, '-');
/** Where a Location with only an outline stands: a point inside the shape, framed by it. */
export function atlasFocusInside(polygons: readonly AtlasPolygon[]): AtlasFocus {
	const plane = atlasPlane(polygons), marker = geometryMarker({ type: 'multipolygon', polygons: polygons.map(polygon => ({ outer: polygon.outer.map(plane.into), holes: polygon.holes.map(hole => hole.map(plane.into)) })) });
	const frame = atlasFrameOf(polygons.flatMap(polygon => polygon.outer)), center = marker ? atlasRounded(plane.out(marker)) : frame.center;
	return atlasFocusFromCamera(center, frame.zoom, frame.bounds);
}
/** Links a drawn area to a Location, adding the Location to the Atlas if it isn't there. Its Kind comes from Lore, which owns it. A Location
 * with no pin is given one inside the outline, because an outline alone shows no name. One already placed keeps its position. */
export function withAtlasAreaLink(document: AtlasDocument, area: AtlasArea, lorePath: string, loreKind: string): AtlasDocument {
	unchanged(document.areas, area.id, area);
	const kind = atlasAreaKind(loreKind), role = atlasAreaRoleOf(kind, area.role), title = lorePath.replace(/\.md$/u, '').split('/').pop() ?? lorePath;
	if (!role) throw new Error(loreKind ? `${title} is a ${loreKind}, which can't have an area. Areas belong to Continents, Countries, Regions, Natural features and Sites.` : `${title} has no Kind yet. Set one in its Lore panel, then link it.`);
	const existing = atlasLocation(document, lorePath);
	if (existing && document.areas?.some(item => item.location === existing.id)) throw new Error(`${title} already has an area. Edit or remove that one first.`);
	const location: AtlasLocation = existing ?? { id: mapId('location'), lorePath, primary: false }, focus = location.focus ?? atlasFocusInside(area.polygons);
	const { name: _name, ...kept } = area;
	return acceptable({ ...document, locations: existing ? document.locations.map(item => item === existing ? { ...item, focus } : item) : [...document.locations, { ...location, focus }], areas: replaced(document.areas, { ...kept, kind, role, location: location.id }) });
}
/** The outline stays, under the note's name; the Location stays on the Atlas. */
export function withAtlasAreaUnlinked(document: AtlasDocument, area: AtlasArea): AtlasDocument {
	unchanged(document.areas, area.id, area);
	const location = document.locations.find(item => item.id === area.location), { location: _gone, ...kept } = area;
	return acceptable({ ...document, areas: replaced(document.areas, { ...kept, name: area.name ?? location?.lorePath.replace(/\.md$/u, '').split('/').pop() ?? `${area.kind} area` }) });
}
/** Changes a view's layers, or adds one with these layers. The first view is what a tab shows until it chooses. */
export function withAtlasView(document: AtlasDocument, view: AtlasView): AtlasDocument { return { ...document, views: replaced(document.views, view) }; }
/** Forgets the position; the reference and its primary choice stay, so a later placement keeps the same ID. */
export function withAtlasUnplaced(document: AtlasDocument, lorePath: string): AtlasDocument {
	if (!atlasLocation(document, lorePath)) throw new Error('This Location is not on the Atlas.');
	return { ...document, locations: document.locations.map(item => { if (item.lorePath !== lorePath) return item; const { focus: _dropped, ...kept } = item; return kept; }) };
}
export function withoutAtlasLocation(document: AtlasDocument, lorePath: string): AtlasDocument {
	if (!atlasLocation(document, lorePath)) throw new Error('This Location is not on the Atlas.');
	const gone = atlasLocation(document, lorePath)!.id, title = lorePath.replace(/\.md$/u, '').split('/').pop() ?? lorePath;
	// Authored shapes outlive the reference: an area keeps its outline and the name it had, and a route simply stops being fixed to it.
	const areas = document.areas?.map(area => { if (area.location !== gone) return area; const { location: _gone, ...kept } = area; return { ...kept, name: area.name ?? title }; });
	const routes = document.routes?.map(route => { const { fromLocation, toLocation, ...free } = route; return { ...free, ...(fromLocation && fromLocation !== gone ? { fromLocation } : {}), ...(toLocation && toLocation !== gone ? { toLocation } : {}) }; });
	return { ...document, locations: document.locations.filter(item => item.lorePath !== lorePath), ...(areas ? { areas } : {}), ...(routes ? { routes } : {}) };
}
