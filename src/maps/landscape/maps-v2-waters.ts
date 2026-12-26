import type { MapDocument, MapPoint } from '../maps-model';
import { areaCells, areaPolygons, largeLakes } from './maps-v2-areas';
import type { AnchorSource, ContinuityCrossing } from './maps-continuity';
import type { EdgeBend } from './maps-v2-edge-field';
import { fbm } from './maps-v2-fields';
import { inside, signedArea, type PolygonArea } from './maps-v2-mesh';
import { holdsPoint } from './maps-v2-outlines';
import { keptRings, ringIndex } from './maps-v2-rings';
import { aspectOf, runoff, simulation } from './maps-region-v2';
import { validAreas } from './maps-v2-validation';
import { riverWidthAt, undrawnWidth } from './maps-v2-river-widths';

/** What a map tells its child maps about its water (link contract 2): its rivers with the water they carry, the rivers it does not draw but whose
 * water crosses a border, and its lakes with a natural shore.
 *
 * Everything here comes from the parent alone, like its edge field, so two neighbours are told the same of what crosses their border. */

/** One river of the parent, drawn or not, as it lies on its children: a point for each cell of its course, with the flow and the height there. */
interface Course { id: string; type: 'river' | 'undrawn-river'; featureId?: string; attributes: Record<string, number | string>; points: MapPoint[]; flow: number[]; heights: number[]; /** As this map draws it, in map heights; what it does not draw, as it would. */ widths: number[]; /** It ends in the sea. */ coastal?: true; }
/** An undrawn stream is handed down where it carries a tenth of the water that falls on a usual child of this scale, by its land in square kilometres: enough to be a river there. It never
 * takes more than `UNDRAWN` of all the map's water. A large Continent has far more Countries than a small one, so a share alone would leave their borders without a river. */
const UNDRAWN = .004, USUAL = .1, USUAL_LAND: Partial<Record<MapDocument['scale'], number>> = { continent: 7e5, country: 3.5e4 };
function undrawnShare(parent: MapDocument): number {
	const d = simulation(parent, 'boundary', 'domain'), { widthKm, heightKm } = parent.generator.v2!.recipe.extent, usual = USUAL_LAND[parent.scale], beyond = new Set(d.outside ?? []); if (!usual) return UNDRAWN;
	const land = d.mask.reduce((sum, v, i) => sum + (v > 0 || beyond.has(i) ? Math.abs(signedArea(d.mesh.cells[i]!)) : 0), 0) * widthKm * heightKm; return Math.min(UNDRAWN, USUAL * usual / (land || 1));
}
/** A river that leaves an area and is back after so many cells of the parent has not left it. A stretch shorter than `NICK` inside an area is no river of it. */
const EXCURSION = 1.6, NICK = .35;
const known = new WeakMap<object, { of: readonly unknown[]; bend: EdgeBend; courses: Course[] }>();

/** The rivers of a map as its children get them. Kept with the drainage they were read from. */
function coursesOf(parent: MapDocument, bend: EdgeBend): Course[] {
	const d = simulation(parent, 'boundary', 'domain'), e = simulation(parent, 'elevation', 'elevation'), w = simulation(parent, 'water', 'drainage'), r = simulation(parent, 'rivers', 'rivers'), features = parent.layers.find(layer => layer.kind === 'rivers')!.features;
	const of = [d, e, r, features], cached = known.get(w); if (cached?.bend === bend && cached.of.every((item, k) => item === of[k])) return cached.courses;
	const drawnWidth = riverWidthAt(parent)!, total = runoff(d.mask, w), courses: Course[] = [], drawn = new Set<number>(), at = (list: readonly number[], path: readonly number[], points: number) => Array.from({ length: points }, (_, k) => list[path[Math.min(k, path.length - 1)]!]!);
	features.forEach((feature, i) => {
		const path = r.paths[i], g = feature.geometry; if (g.type !== 'polyline' || !path?.length) return;
		// What it carries is read along its own course. The cell under a point of its line can be a dry one beside it. Its last cell may be the sea or a greater river: until there it is itself.
		const flow = at(w.accumulation, path, g.points.length); if (path.length > 1) for (let k = path.length - 1; k < flow.length; k++) flow[k] = Math.min(flow[k]!, w.accumulation[path[path.length - 2]!]!);
		// Whatever a World shows is a river at least on its Continents.
		courses.push({ id: `river-${i}`, type: 'river', featureId: feature.id, attributes: { class: parent.scale === 'world' && feature.kind === 'stream' ? 'river' : feature.kind, order: r.order?.[i] ?? 1, runoff: total }, points: bend.line(g.points), flow, heights: at(e.heights, path, g.points.length), widths: g.points.map((_, k) => drawnWidth(path[Math.min(k, Math.max(0, path.length - 2))]!)) });
		for (const cell of path) drawn.add(cell);
	});
	for (const path of undrawn(d.mask, new Set(d.outside ?? []), w, drawn, undrawnShare(parent) * total))
		courses.push({ id: `undrawn-${path[path.length - 2]}`, type: 'undrawn-river', ...(d.mask[path[path.length - 1]!]! <= 0 && !d.outside?.includes(path[path.length - 1]!) ? { coastal: true as const } : {}), attributes: { class: 'river', order: 1, runoff: total }, points: bend.line(path.map(i => d.mesh.sites[i]!)), flow: path.map((i, k) => w.accumulation[k === path.length - 1 ? path[k - 1]! : i]!), heights: path.map(i => e.heights[i]!), widths: path.map((_, k) => undrawnWidth(w.accumulation[path[Math.min(k, Math.max(0, path.length - 2))]!]! / total)) });
	known.set(w, { of, bend, courses }); return courses;
}
/** The trunks of all the water the map does not draw, from where each carries `least` down to the river, lake or sea it ends in. They follow from the drainage alone, whatever
 * areas lie on it: were they chosen by the areas, dividing one of them anew would change what its neighbours were handed. Greatest first; one that joins another ends there. */
function undrawn(mask: readonly number[], foreign: ReadonlySet<number>, w: { receiver: number[]; accumulation: number[] }, drawn: ReadonlySet<number>, least: number): number[][] {
	const free = (i: number) => (mask[i]! > 0 || foreign.has(i)) && !drawn.has(i) && w.accumulation[i]! >= least, donors: number[][] = mask.map(() => []), used = new Set<number>(), greater = (a: number, b: number) => w.accumulation[b]! - w.accumulation[a]! || a - b;
	w.receiver.forEach((j, i) => { if (j >= 0 && free(i)) donors[j]!.push(i); });
	return mask.flatMap((_, i) => free(i) ? [i] : []).sort(greater).flatMap((end): number[][] => {
		if (used.has(end)) return []; const path = [end]; used.add(end);
		for (let at = end; ;) { const next = donors[at]!.filter(i => !used.has(i)).sort(greater)[0]; if (next === undefined) break; path.unshift(next); used.add(next); at = next; }
		if (w.receiver[end]! >= 0) path.push(w.receiver[end]!); return path.length >= 2 ? [path] : [];
	});
}

const EDGE = 2e-9;
interface Stop { point: MapPoint; flow: number; width: number; height: number; /** Kilometres along the course. */ km: number; /** Direction of travel here, in physical space. */ direction: MapPoint; }
interface Run { stops: Stop[]; enters: boolean; leaves: boolean; /** It leaves on the last piece of the course, where that ends. */ ends?: boolean; }
/** The stretches of a course an area holds, each whole: one that runs along the border belongs to both sides, and a short way over it and back does not part a river. */
function runsOf(course: Course, polygons: readonly PolygonArea[], km: readonly [number, number], cellKm: number): Run[] {
	const rings = keptRings(polygons) ?? ringIndex(polygons), runs: Run[] = []; let current: Run | null = null, travelled = 0;
	for (let i = 0; i + 1 < course.points.length; i++) {
		const p = course.points[i]!, q = course.points[i + 1]!, dx = q[0] - p[0], dy = q[1] - p[1], length = Math.hypot(dx * km[0], dy * km[1]); if (!length) continue;
		const from = travelled, direction: MapPoint = [dx * km[0] / length, dy * km[1] / length], stop = (t: number): Stop => ({ point: t === 0 ? p : t === 1 ? q : [p[0] + dx * t, p[1] + dy * t], flow: course.flow[i]!, width: course.widths[i]!, height: course.heights[i]! + (course.heights[i + 1]! - course.heights[i]!) * t, km: from + length * t, direction });
		const stops = [0, ...rings.cuts(p, q, false), 1]; travelled += length;
		for (let k = 0; k + 1 < stops.length; k++) {
			if (stops[k + 1]! <= stops[k]!) continue; const t = (stops[k]! + stops[k + 1]!) / 2, middle: MapPoint = [p[0] + dx * t, p[1] + dy * t], held = rings.holds(middle) || rings.touches(middle, EDGE, false);
			if (held) { if (!current) { current = { stops: [stop(stops[k]!)], enters: i > 0 || k > 0, leaves: false }; runs.push(current); } current.stops.push(stop(stops[k + 1]!)); }
			else if (current) { current.leaves = true; current.ends = i === course.points.length - 2; current = null; }
		}
	}
	// The way between two stretches is taken along where it is short. It lies outside the area, and the child shows it there.
	const joined: Run[] = []; for (const run of runs) {
		const last = joined[joined.length - 1], end = last?.stops[last.stops.length - 1], start = run.stops[0]!;
		if (last && end && start.km - end.km <= EXCURSION * cellKm) { let gone = 0; const between = course.points.flatMap((point, i): Stop[] => { if (i) { const a = course.points[i - 1]!; gone += Math.hypot((point[0] - a[0]) * km[0], (point[1] - a[1]) * km[1]); } return gone > end.km + 1e-9 && gone < start.km - 1e-9 ? [{ point, flow: course.flow[i]!, width: course.widths[i]!, height: course.heights[i]!, km: gone, direction: start.direction }] : []; }); last.stops.push(...between, ...run.stops); last.leaves = run.leaves; last.ends = run.ends; }
		else joined.push({ ...run, stops: [...run.stops] });
	}
	return joined.filter(run => !(run.enters && run.leaves && run.stops[run.stops.length - 1]!.km - run.stops[0]!.km < NICK * cellKm));
}
/** The rivers an area hands down, in the parent's coordinates: with their flow where they begin and wherever they cross its border. */
export function riverSources(parent: MapDocument, bend: EdgeBend, outline: readonly PolygonArea[], km: readonly [number, number], near: (line: readonly MapPoint[]) => boolean, held: (p: MapPoint) => MapPoint): AnchorSource[] {
	const cellKm = Math.sqrt(km[0] * km[1] / simulation(parent, 'boundary', 'domain').mask.length);
	return coursesOf(parent, bend).flatMap(course => near(course.points) ? runsOf(course, outline, km, cellKm).flatMap((run, k): AnchorSource[] => {
		// An undrawn river matters to an area only where it comes from another or goes on into one.
		if (course.type === 'undrawn-river' && !run.enters && !(run.leaves && !(course.coastal && run.ends))) return [];
		const points: MapPoint[] = []; for (const { point } of run.stops) { const p = held(point), last = points[points.length - 1]; if (!last || last[0] !== p[0] || last[1] !== p[1]) points.push(p); } if (points.length < 2) return [];
		const first = run.stops[0]!, last = run.stops[run.stops.length - 1]!, crossing = (stop: Stop, entering: boolean): ContinuityCrossing => ({ point: held(stop.point), direction: stop.direction, entering, attributes: { flow: stop.flow, elevation: stop.height } });
		const crossings = [...(run.enters ? [crossing(first, true)] : []), ...(run.leaves ? [crossing(last, false)] : [])];
		return [{ id: `${course.id}-${k}`, type: course.type, layerKind: 'rivers', ...(course.featureId ? { featureId: course.featureId } : {}), attributes: { ...course.attributes, flow: first.flow, flowEnd: last.flow, width: first.width, widthEnd: last.width }, geometry: { shape: 'line', points }, ...(crossings.length ? { crossings } : {}) }];
	}) : []);
}

/** A lake of up to so many cells is a symbol on the parent: it says that a lake is there, not how large it is. */
const SYMBOL = 6;
/** Squares a cell is divided into to draw a shore. */
const GRAIN = 8;
/** The natural lake inside a symbol: around the middles of its cells, through which its rivers run, 35 to 70% of its ground, with an uneven shore. In the parent's own coordinates. */
function naturalShore(parent: MapDocument, lake: readonly number[], seed: string): PolygonArea[] {
	const { mesh } = simulation(parent, 'boundary', 'domain'), aspect = aspectOf(parent.generator.v2!.recipe), cell = Math.sqrt(aspect / mesh.sites.length), outline = areaPolygons(mesh, lake), at = (p: Readonly<MapPoint>): MapPoint => [p[0] * aspect, p[1]], member = new Set(lake);
	const edges = outline.flatMap(area => [area.outer, ...area.holes]).flatMap(ring => ring.map((p, k): [MapPoint, MapPoint] => [at(p), at(ring[(k + 1) % ring.length]!)])), bones = lake.flatMap((i): [MapPoint, MapPoint][] => [[at(mesh.sites[i]!), at(mesh.sites[i]!)], ...mesh.neighbours[i]!.filter(j => j > i && member.has(j)).map((j): [MapPoint, MapPoint] => [at(mesh.sites[i]!), at(mesh.sites[j]!)])]);
	const away = (p: MapPoint, lines: readonly (readonly [MapPoint, MapPoint])[]) => { let best = Infinity; for (const [a, b] of lines) { const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))); best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)); } return best; };
	const xs = edges.flatMap(([a]) => a[0]), ys = edges.flatMap(([a]) => a[1]), step = cell / GRAIN, x0 = Math.min(...xs) - step, y0 = Math.min(...ys) - step, columns = Math.ceil((Math.max(...xs) - x0) / step) + 2, rows = Math.ceil((Math.max(...ys) - y0) / step) + 2;
	const uneven = fbm(`${seed}:shore`, 3, 1 / (cell * .9)), value = new Float64Array(columns * rows), wet: number[] = [];
	for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
		const p: MapPoint = [x0 + x * step, y0 + y * step]; if (!outline.some(area => inside([p[0] / aspect, p[1]], area.outer) && !area.holes.some(hole => inside([p[0] / aspect, p[1]], hole)))) continue;
		const shore = away(p, edges), q = shore / (shore + away(p, bones) || 1), v = Math.max(1e-6, q + uneven(p[0], p[1]) * 1.1 * q * (1 - q)); value[y * columns + x] = v; wet.push(v);
	}
	const share = Math.max(.35, Math.min(.7, .4 + .045 * lake.length + uneven(x0 + 7.3, y0 - 2.1) * .12)), cut = Math.floor(wet.length * share), /* Between two of the values, never one of them: a shore through a corner of a square would touch itself there. */ level = (wet.sort((a, b) => b - a)[cut]! + (wet[cut + 1] ?? 0)) / 2, high = (x: number, y: number) => value[y * columns + x]! > level;
	// The shore as a ring of points on the squares' sides (marching squares), walked with the water on one side.
	const next = new Map<string, { to: string; point: MapPoint }>(), side = (ax: number, ay: number, bx: number, by: number) => { const a = value[ay * columns + ax]!, b = value[by * columns + bx]!, t = (level - a) / (b - a || 1); return { key: `${ax + bx},${ay + by}`, point: [x0 + (ax + (bx - ax) * t) * step, y0 + (ay + (by - ay) * t) * step] as MapPoint }; };
	for (let y = 0; y + 1 < rows; y++) for (let x = 0; x + 1 < columns; x++) {
		const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]] as const, wetAt = corners.map(([a, b]) => high(a, b)), out: ReturnType<typeof side>[] = [], back: ReturnType<typeof side>[] = [];
		corners.forEach(([ax, ay], k) => { const [bx, by] = corners[(k + 1) % 4]!; if (wetAt[k] === wetAt[(k + 1) % 4]) return; (wetAt[k] ? out : back).push(side(ax, ay, bx, by)); });
		out.forEach((from, k) => { const to = back[k]!; next.set(from.key, { to: to.key, point: from.point }); });
	}
	let best: MapPoint[] = []; const seen = new Set<string>();
	for (const start of next.keys()) { if (seen.has(start)) continue; const ring: MapPoint[] = []; for (let key = start; !seen.has(key) && next.has(key);) { seen.add(key); const item = next.get(key)!; ring.push([item.point[0] / aspect, item.point[1]]); key = item.to; } if (ring.length > 3 && Math.abs(signedArea(ring)) > Math.abs(signedArea(best.length ? best : [[0, 0], [0, 0], [0, 0]]))) best = ring; }
	return best.length > 3 ? [{ outer: best, holes: [] }] : [];
}
const shores = new WeakMap<object, Map<number, PolygonArea[]>>();
/** The level of each large lake of a map, by its place among the lakes: its own, or the part it holds of one its parent has. An ordinary lake has none: its child shows its shore alone. */
function lakeLevels(parent: MapDocument): Map<number, number> {
	const d = simulation(parent, 'boundary', 'domain'), own = new Set(d.lake), { heights } = simulation(parent, 'elevation', 'elevation'), w = simulation(parent, 'water', 'drainage'), beyond = new Set(d.outside ?? []), handed = new Map((parent.generator.v2?.inherited?.anchors ?? []).flatMap(anchor => typeof anchor.attributes?.level === 'number' ? [[anchor.ref.id, anchor.attributes.level] as const] : []));
	// Its own stands as high as the lowest of its shore. Water that backs up from farther down is no part of that.
	const level = (lake: readonly number[]) => { const member = new Set(lake), stands = w.filled[lake[0]!]!; /* One that is the sea of a child map lies as low as that map's shore. */ if (stands < .035) return stands; return Math.max(.035, Math.min(w.filled[lake[0]!]!, ...lake.flatMap(i => d.mesh.neighbours[i]!.flatMap(j => !member.has(j) && (d.mask[j]! > 0 || beyond.has(j)) ? [heights[j]!] : [])))); };
	return new Map(largeLakes(parent).map(k => [k, own.has(w.lakes[k]![0]!) ? level(w.lakes[k]!) : handed.get(w.lineage![k]!)!]));
}
/** The lakes an area hands down. One that lies across its border is handed whole to both sides, so they share one shore; each child takes the part on its own land. */
export function lakeSources(parent: MapDocument, objectId: string, bend: EdgeBend, outline: readonly PolygonArea[], shaped: (polygons: PolygonArea[]) => PolygonArea[]): AnchorSource[] {
	const { mesh } = simulation(parent, 'boundary', 'domain'), w = simulation(parent, 'water', 'drainage'), own = new Set(areaCells(parent, objectId)), terminal = new Set(w.terminal ?? []), beside = new Set([...own].flatMap(i => mesh.neighbours[i]!)), made = shores.get(w) ?? new Map<number, PolygonArea[]>(), levels = lakeLevels(parent); shores.set(w, made);
	return w.lakes.flatMap((lake, k): AnchorSource[] => {
		if (!lake.some(i => own.has(i) || beside.has(i))) return [];
		const symbol = lake.length <= SYMBOL && !levels.has(k); let natural = symbol ? made.get(k) : undefined; if (!natural && symbol) { natural = naturalShore(parent, lake, `${parent.generator.seed}:lake:${lake[0]}`); made.set(k, natural); }
		const bent = natural?.length ? natural.map(area => ({ outer: area.outer.map(p => bend.put(p)), holes: [] })) : [], polygons = shaped(validAreas(bent) ? bent : bend.outline(areaPolygons(mesh, lake)));
		// A lake beside the area matters to it only where its shore reaches over the border.
		if (!validAreas(polygons) || !lake.some(i => own.has(i)) && !polygons.some(area => area.outer.some(p => holdsPoint(outline, p)))) return [];
		return [{ id: `lake-${k}`, type: 'lake', layerKind: 'water', featureId: `lake-${k}`, geometry: { shape: 'area', polygons }, attributes: { salt: terminal.has(k) ? 1 : 0, ...(levels.has(k) ? { level: levels.get(k)! } : {}) } }];
	});
}
/** A child map that existed first is handed none of its parent's lakes but the one that is its own sea there: all of that water inside its map, up to its own shore. */
export function shoreLakeSources(parent: MapDocument, objectId: string, water: (cells: readonly number[]) => PolygonArea[]): AnchorSource[] {
	const { mesh } = simulation(parent, 'boundary', 'domain'), w = simulation(parent, 'water', 'drainage'), levels = lakeLevels(parent), beside = new Set((areaCells(parent, objectId) ?? []).flatMap(i => [i, ...mesh.neighbours[i]!]));
	return w.lakes.flatMap((lake, k): AnchorSource[] => { if (!levels.has(k) || w.lineage?.[k] || !lake.some(i => beside.has(i))) return [];
		const polygons = water(lake); return validAreas(polygons) ? [{ id: `lake-${k}`, type: 'lake', layerKind: 'water', featureId: `lake-${k}`, geometry: { shape: 'area', polygons }, attributes: { salt: 0, level: levels.get(k)! } }] : []; });
}
