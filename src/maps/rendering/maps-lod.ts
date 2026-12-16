import { areaKind, type MapDocument, type MapGeometry, type MapPoint } from '../maps-model';
import { geometryMarker } from './maps-projection';
import type { MapLocationRow } from './maps-presentation';
import { HANDED_AREA, areasLayer } from '../landscape/maps-v2-areas';
import { semanticResolution } from '../landscape/maps-v2-recipe';

/** Discrete, predictable detail changes; never switch maps or mutate semantic metadata. */
export function mapDetailLevel(zoom: number): number { return zoom >= 8 ? 8 : zoom >= 4 ? 4 : zoom >= 2 ? 2 : 1; }
export function mapVisibleRows(doc: MapDocument, rows: readonly MapLocationRow[], zoom: number, selected = ''): MapLocationRow[] {
	// A Region and a City show every placed local object.
	if (doc.scale === 'region' || doc.scale === 'city') return rows.filter(row => row.object?.geometry);
	if (doc.generator.v2) {
		// A V2 Country, Continent or World: every area, and the points that matter at this zoom. What the author linked, pinned or selected always shows;
		// a generated point shows by its importance, and local places wait for a closer look on a map that covers much ground.
		const level = mapDetailLevel(zoom), coarse = semanticResolution(doc.generator.v2.recipe).coarse, shown = level >= 4 || level >= 2 && coarse < .75 || coarse < .3 ? 3 : 2;
		return rows.filter(row => row.object?.geometry && (row.object.geometry.type !== 'point' || row.key === selected || !!row.path || row.state === 'pinned' || (row.object.importance ?? 1) <= shown));
	}
	const level = mapDetailLevel(zoom), areas = rows.filter(row => row.object?.kind === areaKind(doc.scale) && row.object.geometry);
	const points = rows.filter(row => row.object?.geometry?.type === 'point');
	if (doc.scale === 'world') return [...areas, ...points.filter(row => row.kind === 'Natural feature' && (row.key === selected || row.state === 'pinned'))];
	const budget = doc.scale === 'continent' ? level === 1 ? 12 : level === 2 ? 24 : level === 4 ? 60 : 200 : level === 1 ? 48 : level === 2 ? 100 : 200;
	const ranked = points.filter(row => row.key === selected || level >= (row.kind === 'Village' || row.kind === 'Site' && !!row.path ? doc.scale === 'continent' ? 4 : 2 : 1))
		.map((row, index) => ({ row, index, importance: row.key === selected ? 4 : row.kind === 'City' ? 3 : row.state === 'pinned' || row.path ? 2 : 1 }))
		.sort((a, b) => b.importance - a.importance || a.index - b.index).slice(0, budget);
	return [...areas, ...ranked.map(item => item.row)];
}
/** Whether a map's marks are laid out by what fits: an import, or a child holding the political map its imported parent handed down, whose names would otherwise cover each other. */
export const laidOutByFit = (doc: MapDocument): boolean => !!doc.generator.v2?.imported || !!doc.generator.v2?.inherited?.anchors.some(anchor => anchor.ref.type === HANDED_AREA);
/** The octave of zoom an imported map's marks are laid out for. An import's points are all pinned and may number hundreds, so what shows is decided by what fits on screen. */
export const importedLayoutLevel = (zoom: number): number => 2 ** Math.max(-2, Math.min(4, Math.floor(Math.log2(zoom))));
const LAYOUT_TOP = 16, BUCKET = 128, CHAR = 6.4, LABEL_PAD = 18;
type Box = readonly [number, number, number, number];
const areaMarks = new WeakMap<object, { point: MapPoint; width: number }>();
function areaMark(geometry: MapGeometry): { point: MapPoint; width: number } {
	let mark = areaMarks.get(geometry); if (mark) return mark;
	const xs = geometry.type === 'multipolygon' ? geometry.polygons.flatMap(part => part.outer.map(p => p[0])) : [];
	mark = { point: geometryMarker(geometry)!, width: xs.length ? Math.max(...xs) - Math.min(...xs) : 0 }; areaMarks.set(geometry, mark); return mark;
}
/** The marks of an imported map at one octave: the most important first, each kept only where it does not cover one already kept, so a place too crowded
 * to read waits for a closer look and is never removed. Linked places always show, and the closest octave shows every point. It reads no viewport, so panning changes nothing, and selecting adds the selected mark without moving another. Only `laidOutByFit` maps come here. */
export function importedMapLayout(doc: MapDocument, rows: readonly MapLocationRow[], level: number, fit: number, aspect: number, selected = ''): { rows: MapLocationRow[]; labels: { row: MapLocationRow; point: MapPoint }[] } {
	const scale = fit * level, font = .014 * fit, administrative = new Set(areasLayer(doc)?.areas?.administrative), placed = new Map<number, Box[]>();
	const span = (box: Box, visit: (key: number) => boolean | void) => { for (let y = Math.floor(box[1] / BUCKET); y <= Math.floor(box[3] / BUCKET); y++) for (let x = Math.floor(box[0] / BUCKET); x <= Math.floor(box[2] / BUCKET); x++) if (visit(y * 1048576 + x)) return true; return false; };
	const free = (box: Box) => !span(box, key => placed.get(key)?.some(o => box[0] < o[2] && o[0] < box[2] && box[1] < o[3] && o[1] < box[3]));
	const take = (box: Box) => { span(box, key => { const held = placed.get(key); if (held) held.push(box); else placed.set(key, [box]); }); };
	const rank = (row: MapLocationRow) => row.path ? 0 : row.object!.geometry!.type !== 'point' ? administrative.has(row.key) ? 2 : 4 : row.object!.importance === 1 ? 1 : row.object!.importance === 2 ? 3 : 5;
	const ordered = rows.map((row, index) => ({ row, index, rank: rank(row) })).sort((a, b) => a.rank - b.rank || (b.row.object!.generatedPopulation ?? 0) - (a.row.object!.generatedPopulation ?? 0) || a.index - b.index);
	const shown = new Set<string>(), labels = new Map<string, MapPoint>(), titled = (row: MapLocationRow) => !!row.path || !!row.object!.name;
	for (const { row, rank: order } of ordered) {
		const geometry = row.object!.geometry!, forced = order === 0;
		if (geometry.type !== 'point') {
			const { point, width } = areaMark(geometry), label = row.title.length * .56 * font, x = point[0] * aspect * scale, y = point[1] * scale, box: Box = [x - label / 2, y - font, x + label / 2, y + font * .4];
			shown.add(row.key);
			if (titled(row) && (forced || (order === 2 || width * aspect * scale >= label) && free(box))) { take(box); labels.set(row.key, point); }
			continue;
		}
		const x = geometry.point[0] * aspect * scale, y = geometry.point[1] * scale, pin: Box = [x - 11, y - 38, x + 11, y + 5];
		if (!forced && level < LAYOUT_TOP && !free(pin)) continue;
		take(pin); shown.add(row.key); if (!titled(row)) continue;
		const box: Box = [x + 14, y - 38, x + 14 + Math.min(60, row.title.length) * CHAR + LABEL_PAD, y - 16];
		if (forced || free(box)) { take(box); labels.set(row.key, geometry.point); }
	}
	const chosen = rows.find(row => row.key === selected);
	if (chosen?.object?.geometry) { shown.add(chosen.key); if (titled(chosen)) labels.set(chosen.key, geometryMarker(chosen.object.geometry)!); }
	return { rows: rows.filter(row => shown.has(row.key)), labels: rows.flatMap(row => { const point = labels.get(row.key); return point ? [{ row, point }] : []; }) };
}
/** Lightweight label rectangles in this map's coordinates. Labels remain derived; no label registry. */
export function mapLabels(doc: MapDocument, rows: readonly MapLocationRow[], viewport: { x: number; y: number; width: number; height: number }, selected = ''): { row: MapLocationRow; point: MapPoint }[] {
	const candidates = rows.filter(row => row.object?.geometry && (row.path || row.object.kind === areaKind(doc.scale)));
	// Region: every linked or named point, and a V2 area that is linked, named or selected (an area's name is its only mark on the map). Only a map descended from an import holds names here.
	if (doc.scale === 'region' || doc.generator.v2) return rows.filter(row => row.object?.geometry && ((row.path || row.object.name || row.key === selected) && row.object.geometry.type === 'multipolygon' || (row.path || row.object.name) && row.object.geometry.type === 'point')).map(row => ({ row, point: geometryMarker(row.object!.geometry)! }));
	const placed: { row: MapLocationRow; point: MapPoint }[] = [], rectangles: { x: number; y: number; width: number; height: number }[] = [];
	const sorted = [...candidates].sort((a, b) => Number(b.key === selected) - Number(a.key === selected)
		|| Number(b.object!.kind === areaKind(doc.scale)) - Number(a.object!.kind === areaKind(doc.scale)));
	for (const row of sorted) {
		const point = geometryMarker(row.object!.geometry)!;
		if (point[0] < viewport.x || point[0] > viewport.x + viewport.width || point[1] < viewport.y || point[1] > viewport.y + viewport.height) continue;
		const rectangle = { x: point[0] + .011 * viewport.width, y: point[1] - .012 * viewport.height,
			width: Math.max(4, Math.min(60, row.title.length)) * .0075 * viewport.width, height: .019 * viewport.height };
		if (rectangles.some(other => rectangle.x < other.x + other.width && other.x < rectangle.x + rectangle.width && rectangle.y < other.y + other.height && other.y < rectangle.y + rectangle.height)) continue;
		rectangles.push(rectangle); placed.push({ row, point });
	}
	return placed;
}
