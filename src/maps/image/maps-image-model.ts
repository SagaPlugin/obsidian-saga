import type { AtlasJourneyMap } from '../atlas/maps-atlas-journeys';
import type { RouteClass } from '../routes/maps-routes';
import { validAreas, polygonsOverlap } from '../landscape/maps-v2-validation';
import { validMapIcon, validVaultReference, type MapDocument, type MapObject, type MapOwner, type MapPoint, type MapView } from '../maps-model';

/** Stored source modes share identity, never procedural inputs. Computational APIs
 * continue to accept MapDocument (generated); owner storage reads MapRecord. */
export type MapRecord = MapDocument | ImageMapDocument;
export interface MapImageAsset {
	/** Alignment identity changes on replacement, even when the chosen bytes agree. */
	id: string;
	/** Relative to this owner's Maps/Images; moving the owner folder changes no reference. */
	file: string;
	mime: 'image/png' | 'image/jpeg' | 'image/webp';
	width: number;
	height: number;
	bytes: number;
	sha256: string;
}
export interface ImageMapCalibration {
	assetId: string; sha256: string; width: number; height: number;
	from: MapPoint; to: MapPoint; distanceKm: number; kmPerPixel: number;
}
export interface ImageMapRoute {
	id: string; class: RouteClass; points: MapPoint[]; fromObject?: string; toObject?: string;
	sourceAsset: Pick<MapImageAsset, 'id' | 'sha256' | 'width' | 'height'>;
}
export interface ImageMapDocument {
	version: 1; source: 'image'; mapId: string; owner: MapOwner;
	locationPath: string; scale: MapDocument['scale']; settlement?: 'village'; revision: number;
	bounds: MapDocument['bounds']; layers: []; objects: MapDocument['objects'];
	childMaps: MapDocument['childMaps']; views: MapView[];
	image: MapImageAsset; calibration?: ImageMapCalibration; routes?: ImageMapRoute[];
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (v: Record<string, unknown>, allowed: readonly string[]) => Object.keys(v).every(k => allowed.includes(k));
const check: (condition: unknown, message: string) => asserts condition = (condition, message) => { if (!condition) throw new Error(`Map needs repair: ${message}`); };
const stableId = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]+$/u.test(v);
const digest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v);
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const dimension = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
const point = (v: unknown): v is MapPoint => Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1);
export function isImageMap(doc: MapRecord | AtlasJourneyMap): doc is ImageMapDocument { return 'source' in doc && doc.source === 'image'; }
export function isGeneratedMap(doc: MapRecord): doc is MapDocument { return !isImageMap(doc); }
export function validImageFilename(file: unknown): file is string {
	return typeof file === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9 _.-]*\.(?:png|jpe?g|webp)$/iu.test(file)
		&& !file.includes('..') && !file.endsWith(' ') && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/iu.test(file);
}
export function validateImageAsset(value: unknown): asserts value is MapImageAsset {
	check(record(value) && own(value, ['id', 'file', 'mime', 'width', 'height', 'bytes', 'sha256']), 'invalid image reference.');
	check(stableId(value.id) && validImageFilename(value.file) && dimension(value.width) && dimension(value.height) && dimension(value.bytes) && digest(value.sha256), 'invalid image source proof or dimensions.');
	const extension = value.file.split('.').pop()!.toLowerCase();
	check(value.mime === (extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'image/jpeg'), 'image extension and MIME disagree.');
	check(Number.isSafeInteger(value.width * value.height) && Number.isSafeInteger(value.width * value.height * 4), 'unsafe decoded image size.');
}
export function imagePixelDistance(image: Pick<MapImageAsset, 'width' | 'height'>, a: MapPoint, b: MapPoint): number {
	return Math.hypot((b[0] - a[0]) * image.width, (b[1] - a[1]) * image.height);
}
export function validateImageMap(value: unknown): asserts value is ImageMapDocument {
	check(!record(value) || value.annotations === undefined && !(Array.isArray(value.views) && value.views.some(v => record(v) && Array.isArray(v.visibleLayers) && v.visibleLayers.includes('annotations'))), 'retired annotation data was preserved. Back up this map JSON, then explicitly remove annotations and annotation view flags, or regenerate the disposable map.');
	check(record(value) && own(value, ['version', 'source', 'mapId', 'owner', 'locationPath', 'scale', 'settlement', 'revision', 'bounds', 'layers', 'objects', 'childMaps', 'views', 'image', 'calibration', 'routes']), 'unknown image-map fields.');
	check(value.version === 1 && value.source === 'image', 'unsupported image-map mode/version.');
	const ids = new Set<string>(), id = (raw: unknown) => { check(stableId(raw) && !ids.has(raw), 'invalid or duplicate IDs.'); ids.add(raw); }; id(value.mapId);
	check(record(value.owner) && own(value.owner, ['kind', 'id']) && ['project', 'series'].includes(String(value.owner.kind)) && typeof value.owner.id === 'string' && !!value.owner.id, 'invalid owner.');
	check(validVaultReference(value.locationPath) && ['world', 'continent', 'country', 'region', 'city'].includes(String(value.scale))
		&& (value.settlement === undefined || value.scale === 'city' && value.settlement === 'village') && Number.isSafeInteger(value.revision) && Number(value.revision) >= 0, 'invalid image Location, scale or revision.');
	check(record(value.bounds) && own(value.bounds, ['min', 'max']) && JSON.stringify(value.bounds.min) === '[0,0]' && JSON.stringify(value.bounds.max) === '[1,1]', 'bounds must be normalized [0,1].');
	check(Array.isArray(value.layers) && !value.layers.length && Array.isArray(value.objects) && Array.isArray(value.childMaps)
		&& Array.isArray(value.views) && value.views.length > 0, 'invalid image-map collections.');
	validateImageAsset(value.image);
	const lore = new Set<string>(), objects = new Set<string>();
	for (const o of value.objects) {
		check(record(o) && own(o, ['id', 'kind', 'origin', 'geometry', 'lorePath', 'placementState', 'needsAttention', 'areaRole', 'icon']), 'invalid image Location object.'); id(o.id); objects.add(String(o.id));
		check(typeof o.kind === 'string' && !!o.kind && ['generated', 'authored'].includes(String(o.origin)) && ['unplaced', 'pinned'].includes(String(o.placementState)), 'image Locations require manual placement.');
		check(o.areaRole === undefined || o.areaRole === 'administrative' || o.areaRole === 'semantic', 'invalid area role.');
		check(o.placementState === 'unplaced' ? o.geometry === null : record(o.geometry) && (o.areaRole ? own(o.geometry, ['type', 'polygons']) && o.geometry.type === 'multipolygon' && validAreas(o.geometry.polygons) : own(o.geometry, ['type', 'point']) && o.geometry.type === 'point' && point(o.geometry.point)), 'invalid image Location geometry.');
		if (o.lorePath !== undefined) { check(validVaultReference(o.lorePath) && !lore.has(o.lorePath), 'invalid or duplicate Lore binding.'); lore.add(o.lorePath); }
		check(o.icon === undefined || validMapIcon(o.icon), 'invalid pin icon.');
		check(o.needsAttention === undefined || typeof o.needsAttention === 'string', 'invalid attention state.');
	}
	const imageObjects = value.objects as MapObject[];
	const areas = imageObjects.filter(o => o.areaRole !== undefined);
 let vertices = 0;
 for (const object of areas) { const count = object.geometry?.type === 'multipolygon' ? object.geometry.polygons.reduce((n, p) => n + p.outer.length + p.holes.reduce((m, h) => m + h.length, 0), 0) : 0; check(count <= 2048, 'area vertex capacity exceeded.'); vertices += count; }
 check(areas.length <= 1024 && vertices <= 8192, 'authored area capacity exceeded.');
 const adminKinds = value.scale === 'city' ? [] : value.scale === 'world' ? ['continent'] : value.scale === 'continent' ? ['country', 'region'] : ['region'];
 for (const o of areas) check((o.areaRole === 'administrative' ? adminKinds : ['natural-feature', 'site', 'region']).includes(o.kind), 'area Kind does not match its role.');
 const admin = areas.flatMap(o => o.areaRole === 'administrative' && o.geometry?.type === 'multipolygon' ? [o.geometry.polygons] : []);
 for (let i = 0; i < admin.length; i++) for (let j = i+1; j < admin.length; j++) check(!polygonsOverlap(admin[i]!, admin[j]!), 'administrative areas overlap.');
	const bound = new Set<string>();
	for (const b of value.childMaps) {
		check(record(b) && own(b, ['objectId', 'childMapId']) && typeof b.objectId === 'string' && objects.has(b.objectId) && !bound.has(b.objectId), 'invalid image navigation binding.'); bound.add(b.objectId);
		check(b.childMapId === undefined || stableId(b.childMapId) && b.childMapId !== value.mapId, 'invalid child map ID.');
	}
	for (const v of value.views) {
		check(record(v) && own(v, ['id', 'name', 'visibleLayers']) && typeof v.name === 'string' && !!v.name.trim(), 'invalid image view.'); id(v.id);
		check(Array.isArray(v.visibleLayers) && new Set(v.visibleLayers).size === v.visibleLayers.length && v.visibleLayers.every(k => ['pins', 'areas', 'routes'].includes(String(k))), 'invalid image view layers.');
	}

 if(value.routes!==undefined){
  check(Array.isArray(value.routes)&&value.routes.length<=10000,'invalid image routes.');let total=0;
  for(const route of value.routes){
   check(record(route)&&own(route,['id','class','points','fromObject','toObject','sourceAsset']),'invalid image route.');id(route.id);
   check((route.class === 'primary' || route.class === 'secondary' || route.class === 'trail')&&Array.isArray(route.points)&&route.points.length>=2&&route.points.length<=2000&&route.points.every(point),'invalid route geometry/class.');
   const points=route.points;check(!points.some((p,i)=>i>0&&p[0]===points[i-1]![0]&&p[1]===points[i-1]![1]),'route has a zero-length segment.');total+=points.length;check(total<=20000,'route vertex capacity exceeded.');
   for(const key of ['fromObject','toObject'])check(route[key]===undefined||stableId(route[key])&&objects.has(route[key])&&imageObjects.some(o=>o.id===route[key]&&o.areaRole===undefined&&(o.geometry===null||o.geometry?.type==='point')),'invalid route endpoint binding.');
   const source=route.sourceAsset;check(record(source)&&own(source,['id','sha256','width','height'])&&stableId(source.id)&&digest(source.sha256)&&dimension(source.width)&&dimension(source.height),'invalid route alignment proof.');
  }
 }

	if (value.calibration !== undefined) {
		const c = value.calibration, image = value.image;
		check(record(c) && own(c, ['assetId', 'sha256', 'width', 'height', 'from', 'to', 'distanceKm', 'kmPerPixel']) && c.assetId === image.id && c.sha256 === image.sha256 && c.width === image.width && c.height === image.height
			&& point(c.from) && point(c.to) && positive(c.distanceKm) && c.distanceKm <= 1e12 && positive(c.kmPerPixel) && c.kmPerPixel <= 1e12, 'invalid source-bound calibration.');
		const pixels = imagePixelDistance(image, c.from, c.to), expected = c.distanceKm / pixels;
		check(pixels > 0 && positive(expected) && Math.abs(c.kmPerPixel - expected) <= expected * 1e-12, 'calibration does not match its ruler.');
	}
}
