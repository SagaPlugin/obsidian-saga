import { RIVER_WIDTHS, riverWidthAt } from '../landscape/maps-v2-river-widths';
export { RIVER_WIDTHS, riverWidth, riverWidthAt } from '../landscape/maps-v2-river-widths';
import { worldAtlas } from '../landscape/maps-v2-recipe';
import { CITY_BASE_KINDS, cityStructureArt, cityStructureArtSteps } from '../city/rendering/maps-city-structure-art';
import { DEFENCE_KINDS } from '../city/rendering/maps-city-defence-art';
import { cityFabricPathSteps, FABRIC_FAR_PX, prepareCityFabric, type CityFabricProgress, type FabricSummary } from '../city/rendering/maps-city-fabric';
import { AREA_VISIBILITY_OVERLAYS, sameMapData, type MapDocument, type MapFeature, type MapGeometry, type MapPoint } from '../maps-model';
import { seaOf, terrainFields, type V2Simulation } from '../landscape/maps-region-v2';
import type { PhysicalPath } from './maps-render-model';
import { keptDrawing, presentationStamp, type DrawingParts, type KeptDrawing } from './maps-drawing-cache';
import { areasCurrent } from '../landscape/maps-v2-areas';
import { bendOf, type EdgeBend } from '../landscape/maps-v2-edge-field';
import { acceptedOutline, drawnAreas, frameBox } from '../landscape/maps-v2-outlines';
import { inside, meshCorners, type MeshCorners, type PolygonArea, type SimulationMesh } from '../landscape/maps-v2-mesh';
import { cornerValues, fbm, gradient, hops, relax, smoothstep } from '../landscape/maps-v2-fields';
import { ELEVATION_BANDS, REGION_V2_TERRAIN, TERRAIN_SLOPE, regionV2Label } from '../landscape/maps-v2-taxonomy';
import { expandedBiomes } from '../landscape/maps-v2-climate';
import { linkExtent, type ContinuityTransform } from '../landscape/maps-continuity';
import { districtBinding, urbanBlocks, urbanPoint } from '../city/maps-city';
import { countrysidePaths, countrysidePathSteps } from '../city/generation/maps-city-countryside';
import { villagePaths, villagePathSteps, VILLAGE_LAND } from '../village/maps-village-presentation';
import { forestCartographyPaths } from './maps-forest-cartography';
import { MOUNTAIN_TONES, mountainCartographyPaths } from './maps-mountain-cartography';
import { snowDepth, snowField, snowShare } from './maps-climate-cover';
import { contourPath } from './maps-contour-path';

/** Region V2 presentation: every outline here is derived from the accepted document on demand and
 * is never written back. Persisted features and simulation remain the only spatial authority. */
const digits = (v: number) => String(Math.round(v * 1e5) / 1e5), at = (p: MapPoint) => `${digits(p[0])},${digits(p[1])}`;
const middle = (a: MapPoint, b: MapPoint): MapPoint => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], framed = (v: number) => v === 0 || v === 1;
const unit = (v: number) => Math.max(0, Math.min(1, v));
/** Paint generalization within the existing two local / one broad terrain tiers. No persisted state. */
const LANDSCAPE = {
	region: { tone: 1, smooth: 0, marks: 1, size: 1 },
	country: { tone: .9, smooth: 1, marks: .7, size: 1.15 },
	continent: { tone: .78, smooth: 2, marks: .45, size: 1 },
	world: { tone: .68, smooth: 3, marks: .15, size: .8 },
} as const;
function landscapeScale(doc: MapDocument): PhysicalPath['landscape'] {
	return doc.generator.v2 && !doc.generator.v2.imported && doc.scale !== 'city' && doc.scale in LANDSCAPE ? doc.scale : undefined;
}
function stage<K extends V2Simulation['kind']>(doc: Pick<MapDocument,'layers'>, layer: string, kind: K): Extract<V2Simulation, { kind: K }> | undefined {
	const data = doc.layers.find(l => l.kind === layer)?.simulation;
	return data?.kind === kind ? data as Extract<V2Simulation, { kind: K }> : undefined;
}
const aspectOf = (doc: MapDocument) => doc.generator.v2 ? doc.generator.v2.recipe.extent.widthKm / doc.generator.v2.recipe.extent.heightKm : 1;

/** Deterministic value in [-1, 1] for an edge and a slot along it, independent of the edge's direction. */
export function edgeNoise(a: MapPoint, b: MapPoint, slot: number): number {
	const forward = a[0] < b[0] || a[0] === b[0] && a[1] <= b[1], p = forward ? a : b, q = forward ? b : a;
	let h = 2166136261;
	for (const v of [p[0], p[1], q[0], q[1], slot]) h = Math.imul(h ^ Math.round(v * 1e6), 16777619);
	h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
	return (h >>> 0) / 2147483648 - 1;
}
/** A point `t` along a→b pushed sideways by the edge's own noise. Position and normal are taken
 * in the edge's canonical direction, so both areas sharing the edge derive the same point. */
function displaced(a: MapPoint, b: MapPoint, t: number, amount: number, aspect: number, slot: number): MapPoint {
	const forward = a[0] < b[0] || a[0] === b[0] && a[1] <= b[1], p = forward ? a : b, q = forward ? b : a, along = forward ? t : 1 - t;
	const dx = (q[0] - p[0]) * aspect, dy = q[1] - p[1], offset = edgeNoise(a, b, slot + Math.round(along * 100)) * amount;
	return [unit(p[0] + (q[0] - p[0]) * along - dy / aspect * offset), unit(p[1] + (q[1] - p[1]) * along + dx * offset)];
}
/** Closed quadratic B-spline through the controls each ring edge contributes. Vertices on the map
 * frame are doubled, which pins the curve there and keeps the frame straight. */
function ring(points: MapPoint[], controlsOf: (a: MapPoint, b: MapPoint) => MapPoint[], pinAt?: (vertex: MapPoint) => MapPoint | undefined): string {
	const controls: MapPoint[] = [];
	const along = (a: MapPoint, b: MapPoint) => a[0] === b[0] && framed(a[0]) ? 1 : a[1] === b[1] && framed(a[1]) ? 2 : 0;
	points.forEach((a, i) => {
		const before = along(points[(i + points.length - 1) % points.length]!, a), b = points[(i + 1) % points.length]!, after = along(a, b);
		if ((framed(a[0]) || framed(a[1])) && !(before && before === after)) controls.push(a, a);
		else { const pin = pinAt?.(a); if (pin) controls.push(pin, pin); }
		if (!after) controls.push(...controlsOf(a, b));
	});
	return `M${at(middle(controls[controls.length - 1]!, controls[0]!))}${controls.map((p, i) => `Q${at(p)} ${at(middle(p, controls[(i + 1) % controls.length]!))}`).join('')}Z`;
}
/** Edge midpoints as controls: a shared cell edge yields the same control for both neighbouring
 * areas, so their curves coincide and the mesh zigzag averages out. */
export const smoothRing = (points: MapPoint[]): string => ring(points, (a, b) => [middle(a, b)]);
/** The one outline every area of a map is drawn with. Shaping belongs to the cell edge, never to
 * the area: an edge of the coast gets three displaced controls (an irregular shoreline), any other
 * edge one (which averages the mesh zigzag and still wanders). Whatever lies on either side of an
 * edge, land and sea, a lake and its shore, two kinds of cover, therefore meets on the same curve. */
export function outlineOf(doc: MapDocument, pinAt?: (vertex: MapPoint) => MapPoint | undefined): (points: MapPoint[]) => string {
	const handed = handedOn.get(doc); if (handed) return points => rawRing(handed.bend.ring(points, HANDED_STEPS, handed.box));
	const aspect = aspectOf(doc), coast = new Set<string>();
    const physicalShores=new Set<MapPoint[]>();
    if(doc.scale==='city'&&doc.generator.v2?.inherited?.anchors.some(a=>a.ref.type==='coast'||a.ref.type==='lake-body')) {
        // City shore refinement is already physical authority. A second visual
        // displacement would disagree with its docks, outlets and dry routing.
        for(const layer of doc.layers)if(layer.kind==='boundary'||layer.kind==='water')for(const f of layer.features)if(f.geometry.type==='multipolygon')for(const a of f.geometry.polygons)for(const r of [a.outer,...a.holes])physicalShores.add(r);
    }
	const key = (a: MapPoint, b: MapPoint) => a[0] < b[0] || a[0] === b[0] && a[1] <= b[1] ? `${a[0]},${a[1]}|${b[0]},${b[1]}` : `${b[0]},${b[1]}|${a[0]},${a[1]}`;
	for (const layer of doc.layers) if (layer.kind === 'boundary') for (const f of layer.features) if (f.geometry.type === 'multipolygon') for (const area of f.geometry.polygons)
		for (const points of [area.outer, ...area.holes]) points.forEach((a, i) => coast.add(key(a, points[(i + 1) % points.length]!)));
	const d = stage(doc, 'boundary', 'domain');
	if (doc.scale === 'region' && d?.outside?.length) {
		const sea = seaOf(d), corners = meshCorners(d.mesh), shores = new Set<string>();
		corners.rings.forEach((ring, i) => { if (sea[i]) ring.forEach((v, k) => shores.add(key(corners.points[v]!, corners.points[ring[(k + 1) % ring.length]!]!))); });
		for (const edge of coast) if (!shores.has(edge)) coast.delete(edge);
	}
	return points => physicalShores.has(points)?rawRing(points):ring(points, (a, b) => coast.has(key(a, b)) ? [.2, .5, .8].map(t => displaced(a, b, t, t === .5 ? .22 : .15, aspect, 0)) : [displaced(a, b, .5, .12, aspect, 3)], pinAt);
}
/** Where the areas of an imported map must meet. A border's curve is made from its edges' midpoints, so two areas sharing a border only agree
 * between its ends: past the last shared edge each turns its own way. On a generated map's fine mesh that gap is too small to see. An Azgaar cell
 * can be 80 km across, so the curves are held to one point wherever three or more kinds of ground meet: the corner itself inland, or on the coast
 * the point the shoreline's own curve passes through there. A corner two kinds of ground meet at stays free, and so both sides' curves stay one. */
function areaJunctions(doc: MapDocument): ((vertex: MapPoint) => MapPoint | undefined) | undefined {
	const d = stage(doc, 'boundary', 'domain'), held = doc.layers.find(l => l.kind === 'subdivisions')?.areas; if (!d || !held || held.siteCount !== d.mesh.sites.length) return undefined;
	const corners = meshCorners(d.mesh), aspect = aspectOf(doc), size = corners.points.length, sea = (cell: number) => d.mask[cell]! <= 0;
	const overlays = new Array<string>(held.siteCount).fill(''); for (const area of held.semantic) for (const cell of area.cells) overlays[cell] += `|${area.objectId}`;
	const ground = (cell: number) => sea(cell) ? `sea${overlays[cell]!}` : `${held.owner[cell]!}${overlays[cell]!}`;
	const cellOf = new Map<number, number>(); corners.rings.forEach((loop, i) => loop.forEach((a, k) => cellOf.set(a * size + loop[(k + 1) % loop.length]!, i)));
	const from = new Map<number, number>(), to = new Map<number, number>();
	corners.rings.forEach((loop, i) => { if (!sea(i)) loop.forEach((a, k) => { const b = loop[(k + 1) % loop.length]!, other = cellOf.get(b * size + a); if (other !== undefined && sea(other)) { to.set(a, b); from.set(b, a); } }); });
	const pins = new Map<string, MapPoint>();
	corners.cells.forEach((cells, k) => {
		if (new Set(cells.map(ground)).size < 3) return;
		const point = corners.points[k]!, before = from.get(k), after = to.get(k);
		pins.set(`${point[0]},${point[1]}`, before !== undefined && after !== undefined ? middle(displaced(corners.points[before]!, point, .8, .15, aspect, 0), displaced(point, corners.points[after]!, .2, .15, aspect, 0)) : point);
	});
	return vertex => pins.get(`${vertex[0]},${vertex[1]}`);
}
/** A parent as its child is shown it beside its own ground: a private copy of the document, drawn through the edge field its lines are handed down with, inside the child's frame. */
const handedOn = new WeakMap<MapDocument, { bend: EdgeBend; box: readonly [number, number, number, number] }>();
/** Pieces a cell edge and a curve are drawn in there, and the marks that are taken from the parent's own drawing and bent, not derived again. */
const HANDED_STEPS = 4, HANDED_INK = /^(?:relief|rivers|water-ink|lake-ink|continent-ink|terrain-ink)$/u;
/** A drawn path as the points it runs through; null when it holds a command this module does not write. */
function pathPoints(d: string, longest = Infinity, aspect = 1): { points: MapPoint[]; closed: boolean }[] | null {
	const out: { points: MapPoint[]; closed: boolean }[] = []; let run: MapPoint[] = [];
	for (const [, command, rest] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/gu)) {
		if (command === 'Z') { if (out.length) out[out.length - 1]!.closed = true; continue; }
		const n = (rest!.match(/-?\d*\.?\d+(?:e-?\d+)?/gu) ?? []).map(Number), p = (k: number): MapPoint => [n[k * 2]!, n[k * 2 + 1]!], size = command === 'M' || command === 'L' ? 1 : command === 'Q' ? 2 : command === 'C' ? 3 : 0; if (!size || !n.length || n.length % (size * 2)) return null;
		if (command === 'M') { run = [p(0)]; out.push({ points: run, closed: false }); }
		for (let k = command === 'M' ? 1 : 0; k * 2 < n.length; k += size) {
			const a = run[run.length - 1]!, b = p(k + size - 1), length = Math.hypot((b[0] - a[0]) * aspect, b[1] - a[1]), steps = Math.max(size === 1 ? 1 : HANDED_STEPS, Math.min(64, Math.ceil(length / longest)));
			for (let s = 1; s <= steps; s++) { const t = s / steps, u = 1 - t, c = p(k), e = p(k + 1); run.push(size === 1 ? [a[0] * u + b[0] * t, a[1] * u + b[1] * t] : size === 2 ? [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]
				: [u ** 3 * a[0] + 3 * u * u * t * c[0] + 3 * u * t * t * e[0] + t ** 3 * b[0], u ** 3 * a[1] + 3 * u * u * t * c[1] + 3 * u * t * t * e[1] + t ** 3 * b[1]]); }
		}
	}
	return out;
}
const rawRing = (points: MapPoint[]) => `M${points.map(at).join('L')}Z`;
function areaPath(f: MapFeature, shape: (points: MapPoint[]) => string): string {
	return f.geometry.type === 'multipolygon' ? f.geometry.polygons.map(p => shape(p.outer) + p.holes.map(shape).join('')).join('') : '';
}

/** Outlines of {field ≥ level}. The field is piecewise linear over each cell's fan (site value at
 * the centre, shared corner values on the ring), so it is continuous across every cell edge and the
 * contour ignores the cell boundaries. Fill with the even-odd rule. */
export function isoRings(mesh: SimulationMesh, corners: MeshCorners, centre: readonly number[], corner: readonly number[], level: number): MapPoint[][] {
	// Both rounded coordinates in one number: they lie between 0 and 1e7, and the room below keeps a hair outside the map apart.
	const outgoing = new Map<number, { to: number; point: MapPoint }[]>(), key = (p: MapPoint) => (Math.round(p[0] * 1e7) + 2e7) * 6e7 + Math.round(p[1] * 1e7) + 2e7;
	const edge = (a: MapPoint, b: MapPoint) => { const from = key(a), to = key(b); if (from === to) return; const list = outgoing.get(from) ?? []; list.push({ to, point: a }); outgoing.set(from, list); };
	// The crossing is computed from the lexically smaller endpoint, so both triangles sharing an edge get the identical point.
	const cross = (p: MapPoint, fp: number, q: MapPoint, fq: number): MapPoint => {
		if (p[0] > q[0] || p[0] === q[0] && p[1] > q[1]) return cross(q, fq, p, fp);
		const t = (level - fp) / (fq - fp); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
	};
	const onFrame = (a: MapPoint, b: MapPoint) => a[0] === b[0] && framed(a[0]) || a[1] === b[1] && framed(a[1]);
	for (let i = 0; i < centre.length; i++) {
		const around = corners.rings[i]!;
		for (let k = 0; k < around.length; k++) {
			const ka = around[k]!, kb = around[(k + 1) % around.length]!;
			// Most ground lies wholly above or wholly below the level: nothing of it is an outline, but where it ends at the map's frame.
			if (centre[i]! < level ? corner[ka]! < level && corner[kb]! < level : corner[ka]! >= level && corner[kb]! >= level) { if (centre[i]! >= level && onFrame(corners.points[ka]!, corners.points[kb]!)) edge(corners.points[ka]!, corners.points[kb]!); continue; }
			const vertices: MapPoint[] = [mesh.sites[i]!, corners.points[ka]!, corners.points[kb]!], values = [centre[i]!, corner[ka]!, corner[kb]!], inside = values.map(v => v >= level);
			if (!inside.includes(true)) continue;
			// Clip the triangle to the region; keep only iso segments and pieces of the map frame, since interior edges cancel between triangles.
			const outline: { point: MapPoint; boundary: boolean }[] = [];
			for (let e = 0; e < 3; e++) {
				const u = e, v = (e + 1) % 3, frame = e === 1 && onFrame(vertices[1]!, vertices[2]!);
				if (inside[u]) outline.push({ point: vertices[u]!, boundary: frame });
				if (inside[u] !== inside[v]) outline.push({ point: cross(vertices[u]!, values[u]!, vertices[v]!, values[v]!), boundary: inside[u]! ? true : frame });
			}
			outline.forEach((item, j) => { if (item.boundary) edge(item.point, outline[(j + 1) % outline.length]!.point); });
		}
	}
	const rings: MapPoint[][] = [];
	while (outgoing.size) {
		const start = outgoing.keys().next().value!, points: MapPoint[] = []; let current = start, closed = false;
		for (let guard = 0; guard < 100000; guard++) {
			const list = outgoing.get(current); if (!list?.length) break;
			const next = list.pop()!; if (!list.length) outgoing.delete(current);
			points.push(next.point); current = next.to; if (current === start) { closed = true; break; }
		}
		if (closed && points.length >= 3) rings.push(points);
	}
	return rings;
}
/** Contour points arrive several per cell; thinning them keeps the path short without moving the frame. */
function thin(points: MapPoint[], step: number, aspect: number): MapPoint[] {
	const kept: MapPoint[] = [];
	for (const p of points) { const last = kept[kept.length - 1]; if (!last || framed(p[0]) || framed(p[1]) || Math.hypot((p[0] - last[0]) * aspect, p[1] - last[1]) >= step) kept.push(p); }
	return kept;
}
const RELIEF_SHADOWS = [.03, .06, .1, .14, .19, .24, .3, .36, .43, .5] as const, RELIEF_LIGHTS = [.025, .05, .08, .12, .16, .2, .25, .3, .36] as const;
const LIGHT = { x: -.558, y: -.558, z: .614, relief: .35 } as const;
/** Illumination of each land cell from the upper left, relative to flat ground, from the elevation gradient. */
export function hillshade(mesh: SimulationMesh, mask: readonly number[], heights: readonly number[], aspect: number): number[] {
	const g = gradient(mesh.sites.map(([x, y]): MapPoint => [x * aspect, y]), mesh.neighbours, heights), land = mask.map(v => v > 0);
	return relax(mesh.neighbours, heights.map((_, i) => { if (!land[i]) return 0;
		const nx = -g.x[i]! * LIGHT.relief, ny = -g.y[i]! * LIGHT.relief; return (nx * LIGHT.x + ny * LIGHT.y + LIGHT.z) / Math.hypot(nx, ny, 1) - LIGHT.z; }), land, .5, 1);
}
/** Relief from the continuous elevation field: stacked hypsometric tints and hillshade bands. */
function reliefPaths(doc: MapDocument, broad = false): PhysicalPath[] { return drainScene(reliefPathSteps(doc,broad)); }
function* reliefPathSteps(doc: MapDocument, broad = false): Generator<void,PhysicalPath[]> {
	const d = stage(doc, 'boundary', 'domain'), e = stage(doc, 'elevation', 'elevation');
	if (!d || !e || e.heights.length !== d.mesh.sites.length) return [];
	const aspect = aspectOf(doc), corners = meshCorners(d.mesh), step = Math.sqrt(aspect / d.mask.length) * .4;
	const band = (kind: string, centre: number[], level: number): PhysicalPath[] => {
		const shaped = isoRings(d.mesh, corners, centre, cornerValues(corners.cells, centre), level).map(points => thin(points, step, aspect)).filter(points => points.length >= 3).map(smoothRing).join('');
		return shaped ? [{ layer: 'elevation', kind, path: '', shaped, clip: true }] : [];
	};
	const shade = hillshade(d.mesh, d.mask, e.heights, aspect), shadow = shade.map(v => -v);
	const world = doc.scale === 'world', major = (h: number) => smoothstep(.32, .58, h);
	if (world) for (let i = 0; i < shade.length; i++) { shade[i]! *= major(e.heights[i]!); shadow[i]! *= major(e.heights[i]!); }
	// Many faint, sharp-edged levels: the steps stay below what the eye separates, so relief reads as continuous without any blur.
	const tints = ELEVATION_BANDS.flatMap((level, i) => [(level + (ELEVATION_BANDS[i - 1] ?? .04)) / 2, level]);
    const out:PhysicalPath[]=[];
    for(const [i,level]of tints.entries()){yield;if(!world||level>=.38)out.push(...band(`tint-${i+1}`,e.heights,level));}
    for(const [i,level]of (broad?RELIEF_SHADOWS.slice(0,5):RELIEF_SHADOWS).entries()){yield;out.push(...band(`shadow-${i+1}`,shadow,level));}
    for(const [i,level]of (broad?RELIEF_LIGHTS.slice(0,5):RELIEF_LIGHTS).entries()){yield;out.push(...band(`light-${i+1}`,shade,level));}
    return out;
}

/** Pixels per metre from which a City's municipal boundary is drawn as its close reading (`area-near`). */
const MUNICIPAL_NEAR_PX = .35;
/** The most a City's drawn river may leave its stored course, metres: well inside the clearance of its streets and quays. */
const RIVER_EASE = 5;
/** Rivers as tapering curves: a meander knot between every pair of drainage points, Catmull–Rom
 * through all of them (so a tributary still ends exactly on its trunk) and a width that follows
 * the flow accumulated at each reach. */
function riverPaths(doc: MapDocument, features: readonly MapFeature[]): PhysicalPath[] {
	const d = stage(doc, 'boundary', 'domain'), w = stage(doc, 'water', 'drainage'), r = stage(doc, 'rivers', 'rivers'), aspect = aspectOf(doc);
	const n = d?.mask.length ?? 0, current = !!d && !!w && !!r && r.siteCount === n && w.accumulation.length === n && r.paths.length === features.length;
	const maxFlow = Math.max(.001, ...features.map(f => f.flow ?? 0)), groups = new Map<string, PhysicalPath>(), widthAt = current ? riverWidthAt(doc) : null;
	// A City looks at its rivers from a few metres: each course is eased, by `RIVER_EASE` at most, with its ends and every
	// point another river joins it at left where they are. A Village's ground is placed by its rivers, which keep their drawing.
	const near = doc.scale === 'city' && !doc.generator.v2?.village, high = (doc.generator.v2?.recipe.extent.heightKm ?? 1) * 1000, joins = near ? new Set(features.flatMap(f => f.geometry.type === 'polyline' ? [f.geometry.points[0]!, f.geometry.points[f.geometry.points.length - 1]!].map(p => p.join()) : [])) : null;
	const eased = (points: MapPoint[]): MapPoint[] => { let line = points; for (let pass = 0; pass < 3; pass++) line = line.map((p, i) => { if (!i || i === line.length - 1 || joins!.has(points[i]!.join())) return p; const a = line[i - 1]!, b = line[i + 1]!, home = points[i]!, q: MapPoint = [p[0] * .4 + (a[0] + b[0]) * .3, p[1] * .4 + (a[1] + b[1]) * .3], dx = (q[0] - home[0]) * aspect * high, dy = (q[1] - home[1]) * high, far = Math.hypot(dx, dy), most = RIVER_EASE; return far > most ? [home[0] + (q[0] - home[0]) * most / far, home[1] + (q[1] - home[1]) * most / far] : q; }); return line; };
	features.forEach((f, index) => {
		if (f.geometry.type !== 'polyline') return;
		// Maps from the earlier prototype pipeline carry one `river` kind; they keep their relative size classes.
		const size = (f.flow ?? 0) / maxFlow, kind = f.kind === 'river' && !r?.order ? size > .5 ? 'river-major' : size > .2 ? 'river' : 'stream' : f.kind;
		const cells = current ? r.paths[index]! : [], points = near ? eased([...f.geometry.points]) : [...f.geometry.points], last = points.length - 1;
		const inlet = current && doc.scale === 'city' && Math.hypot(points[0]![0] - d.mesh.sites[cells[0]!]![0], points[0]![1] - d.mesh.sites[cells[0]!]![1]) > 1e-8 ? 1 : 0;
		if (current && d.mask[cells[cells.length - 1]!]! <= 0) points[last] = [unit(points[last]![0] * 1.9 - points[last - 1]![0] * .9), unit(points[last]![1] * 1.9 - points[last - 1]![1] * .9)];
		const knots: MapPoint[] = [], widths: number[] = [];
		for (let k = 0; k < points.length; k++) {
			knots.push(points[k]!); if (k === last) break;
			knots.push(displaced(points[k]!, points[k + 1]!, .5, near ? .07 : .2, aspect, 7));
			const width = widthAt ? widthAt(cells[Math.max(0, Math.min(k - inlet, cells.length - 1))]!) : RIVER_WIDTHS[kind === 'river-major' ? 4 : kind === 'river' ? 2 : 0]; widths.push(width, width);
		}
		const p = (i: number) => knots[Math.max(0, Math.min(knots.length - 1, i))]!;
		for (let i = 0; i + 1 < knots.length; i++) {
			const a = knots[i]!, b = knots[i + 1]!, before = p(i - 1), after = p(i + 2), key = `${kind}:${widths[i]}`;
			const group = groups.get(key) ?? { layer: 'rivers', kind, path: '', label: regionV2Label(kind), width: widths[i]!, clip: true }; groups.set(key, group);
			group.path += `${i > 0 && widths[i - 1] === widths[i] ? '' : `M${at(a)}`}C${at([a[0] + (b[0] - before[0]) / 6, a[1] + (b[1] - before[1]) / 6])} ${at([b[0] - (after[0] - a[0]) / 6, b[1] - (after[1] - a[1]) / 6])} ${at(b)}`;
		}
	});
	return [...groups.values()].sort((a, b) => a.width! - b.width! || a.kind.localeCompare(b.kind));
}

/** The rivers of a map as they are drawn: each reach's curve as points and its half width with its banks, normalised (the width in map
 * heights). A settlement's ground cartography keeps to these banks, not to the straighter stored course. */
export function drawnRivers(doc: MapDocument): { points: MapPoint[]; half: number }[] {
	const layer = doc.layers.find(l => l.kind === 'rivers'); if (!layer) return [];
	return cached(doc, 'rivers', () => riverPaths(doc, layer.features)).flatMap(p => p.path.split(/(?=M)/u).flatMap(part => { const v = (part.match(/-?\d*\.?\d+(?:e-?\d+)?/gu) ?? []).map(Number); if (v.length < 8) return [];
		const points: MapPoint[] = [[v[0]!, v[1]!]]; for (let i = 2; i + 5 < v.length; i += 6) { const [a, b] = points[points.length - 1]!; for (const t of [.25, .5, .75, 1]) { const u = 1 - t, at = (o: number, from: number) => u ** 3 * from + 3 * u * u * t * v[i + o]! + 3 * u * t * t * v[i + 2 + o]! + t ** 3 * v[i + 4 + o]!; points.push([at(0, a), at(1, b)]); } }
		return [{ points, half: (p.width! + .0014) / 2 }]; }));
}
/** The shorelines of a map's land and lakes as they are drawn, as closed courses. Where the ground is not refined (a
 * standalone City) the drawn shore wanders some metres from the stored one, and whatever stands in the water follows this one. */
export function drawnShores(doc: MapDocument): MapPoint[][] {
	const paths = cached(doc, 'shores', () => { const outline = outlineOf(doc); return doc.layers.filter(l => l.kind === 'boundary' || l.kind === 'water').flatMap(l => l.features).filter(f => ['land', 'lake', 'salt-lake'].includes(f.kind)).map(f => ({ layer: 'boundary', kind: f.kind, path: areaPath(f, outline) })); });
	return paths.flatMap(p => pathPoints(p.path) ?? []).map(run => run.points);
}
/** Decorative styles are shared by the live SVG and preview harness. Theme variables can tune
 * the inks; inline styles override the ordinary interactive feature rules, never vice versa. */
const INK = 'var(--saga-map-ink, #423d30)', PAPER = 'var(--saga-map-paper, #fff5d8)', WATER_INK = 'var(--saga-map-water-ink, #305c6a)';
const inkStyles: Record<string, { fill?: string; stroke?: string; opacity: number; width?: number }> = {
	'equator': { stroke: INK, opacity: .28, width: .00065 },
	'contour': { stroke: INK, opacity: .22, width: .00055 },
	'contour-index': { stroke: INK, opacity: .4, width: .001 },
	'hachure': { stroke: INK, opacity: .32, width: .00065 },
	'facet': { fill: INK, opacity: .17 },
	'canopy': { fill: INK, stroke: INK, opacity: .32, width: .00045 },
	'canopy-stand': { fill: '#263f32', opacity: .26 },
	'canopy-light': { stroke: PAPER, opacity: .42, width: .0006 },
	'grass': { stroke: INK, opacity: .24, width: .00055 },
	'scrub': { stroke: INK, opacity: .34, width: .00065 },
	'dune': { stroke: INK, opacity: .3, width: .0007 },
	'dune-light': { stroke: PAPER, opacity: .52, width: .0011 },
	'reed': { stroke: WATER_INK, opacity: .46, width: .00065 },
	'ice': { stroke: WATER_INK, opacity: .3, width: .0006 },
	'rock': { stroke: INK, opacity: .4, width: .00065 },
	'ripple': { stroke: PAPER, opacity: .34, width: .00065 },
	'shore-outer': { stroke: PAPER, opacity: .22, width: .014 },
	'shore-inner': { stroke: PAPER, opacity: .4, width: .006 },
	'shore': { stroke: WATER_INK, opacity: .62, width: .0008 },
	'river-bank': { stroke: PAPER, opacity: .48, width: .003 },
	'river-shallow': { stroke: 'var(--saga-map-shallows, #8dbcc4)', opacity: 1, width: .003 },
	// A City's channel seen from close by: a worn bank, the shallows at its edge and the deeper water along its middle.
	'brook-bank': { stroke: 'var(--saga-map-bank, #7f8a55)', opacity: .8, width: .003 },
	'brook-edge': { stroke: 'var(--saga-map-bank-edge, #4c6a5c)', opacity: .75, width: .003 },
	'river-deep': { stroke: 'var(--color-blue)', opacity: 1, width: .002 },
	// Per-cell tone levels stack, so each opacity is one step of a cell's shift within its kind.
	'tone-lush': { fill: 'var(--saga-map-vegetation-ink, #245242)', opacity: .05 },
	'tone-dry': { fill: 'var(--saga-map-dry-ink, #d9b25a)', opacity: .06 },
	'tone-warm': { fill: 'var(--saga-map-warm-ink, #d08a3e)', opacity: .04 },
	'tone-cool': { fill: 'var(--saga-map-cool-ink, #4f7f9c)', opacity: .04 },
	'tone-light': { fill: '#fff7dd', opacity: .05 },
	'tone-dark': { fill: '#29271f', opacity: .032 },
	'rock-light': { fill: '#fff7dd', opacity: .085 },
	'rock-dark': { fill: '#1f1c16', opacity: .062 },
	'rock-edge': { fill: 'var(--saga-map-rock, #8f8c85)', opacity: .13 },
	// A Continent: the crest lines of its ranges, the snow on their highest ground, and a sparse hill texture.
	'crest': { stroke: INK, opacity: .5, width: .0009 },
	'snow': { fill: '#ffffff', opacity: .72 },
	// A Region or Country in the cold: snow lying on open ground and between the trees, and on their crowns.
	'snow-thin': { fill: '#e3eaea', opacity: .4 },
	'snow-lie': { fill: '#f1f5f2', opacity: .64 },
	'canopy-snow': { stroke: '#f3f7f5', opacity: .7, width: .0007 },
	'hill': { stroke: INK, opacity: .34, width: .0008 },
};
// Cover ink stays darker than cover in both themes. UI text/accent colours inverted
// that relationship; pale paper highlights remain reserved for water and real relief.
const landscapeInk: typeof inkStyles = {
	canopy: { fill: '#263f32', opacity: .24 },
	'canopy-light': { stroke: '#899574', opacity: .16, width: .00045 },
	grass: { stroke: '#536348', opacity: .18, width: .00045 },
	scrub: { stroke: '#655e42', opacity: .28, width: .0006 },
	'tone-lush': { fill: '#365c46', opacity: .115 },
	'tone-dry': { fill: '#c6b184', opacity: .105 },
	'tone-warm': { fill: '#b6a078', opacity: .055 },
	'tone-cool': { fill: '#78968f', opacity: .055 },
	'tone-light': { fill: '#c8c5a5', opacity: .075 },
	'tone-dark': { fill: '#394d3b', opacity: .075 },
};
/** The forest canopy: shadow and trunk, then seven greens for each kind of ground, each close to that ground's own cover colour: the shaded, middle and
 * light leaves of two stands that drift through the forest, and the fine flecks. The floor beneath and the snow above are the same on all ground. */
const CANOPY_SHADE = ['#172e25', '#524b32'], CANOPY_GREENS: Readonly<Record<string, readonly string[]>> = {
	'': ['#2d4632', '#41603d', '#597a47', '#384b2e', '#50663a', '#6a7f46', '#7f945f'],
	cold: ['#28423e', '#3a5c50', '#4e7563', '#2d463f', '#436255', '#587a6a', '#73907e'],
	wet: ['#244631', '#356741', '#487e4e', '#2a4b35', '#3f6943', '#558052', '#6d9961'],
	dry: ['#4a4f31', '#646a3e', '#7f844d', '#4f5136', '#6c6e45', '#878753', '#a0a169'],
};
const CANOPY_OPACITY = [.2, .55, .86, .8, .62, .86, .8, .62, .5], CANOPY_WHOLE: Readonly<Record<string, readonly [string, number]>> = { snow: ['#eef3f1', .86], floor: ['#26402f', .28] };
const STONE = ['#575350', '#635e59', '#726b64', '#847b71', '#978d80', '#aca08f', '#c1b5a1', '#d9cfba'];
const MOUNTAIN_WASH: Readonly<Record<string, readonly [string, number]>> = {
	'mountain-foot-0': ['#56673f', .34], 'mountain-foot-1': ['#56673f', .4], 'mountain-foot-2': ['#5d6844', .5], 'mountain-foot-3': ['#646748', .6],
	'mountain-hill-shade': ['#2c3d27', .3], 'mountain-hill-light': ['#cdd49d', .2], 'mountain-bare-shade': ['#4a4237', .28], 'mountain-bare-light': ['#efe6cc', .22],
	'mountain-warm-0': ['#86694a', .15], 'mountain-warm-1': ['#8b6d4c', .15], 'mountain-cool-0': ['#4e5a63', .2], 'mountain-cool-1': ['#46545f', .2], 'mountain-scree-0': ['#b8ad9a', .16], 'mountain-scree-1': ['#c4b9a5', .2],
	'mountain-crack-dark': ['#3f3a38', .3], 'mountain-crack-light': ['#e2d8c4', .26],
	'mountain-green-0': ['#4f6240', .3], 'mountain-green-1': ['#48603d', .34], 'mountain-green-2': ['#41583a', .36], 'mountain-green-3': ['#3a5136', .4],
	'mountain-dry-0': ['#b98d52', .13], 'mountain-dry-1': ['#b98d52', .13], 'mountain-dry-2': ['#b98d52', .13], 'mountain-cold': ['#66757e', .22],
	'mountain-snow-0': ['#7f929d', 1], 'mountain-snow-1': ['#9aabb4', 1], 'mountain-snow-2': ['#b7c5ca', 1], 'mountain-snow-3': ['#d2dcdd', 1], 'mountain-snow-4': ['#e8eeec', 1], 'mountain-snow-5': ['#fbfcfa', 1],
};
export function cartographyStyle(p: PhysicalPath): string {
	if (p.layer !== 'cartography') return '';
	if (p.kind.startsWith('forest-canopy-')) {
		const [, ground = '', slot = ''] = /^forest-canopy-([a-z]*)-?(\d?)$/u.exec(p.kind) ?? [], n = Number(slot), whole = CANOPY_WHOLE[ground], fill = whole?.[0] ?? (n < 2 ? CANOPY_SHADE[n] : CANOPY_GREENS[ground]?.[n - 2]);
		const opacity = Math.round((whole?.[1] ?? CANOPY_OPACITY[n] ?? 1) * 255) / 255;
		if (fill) return `fill:color-mix(in srgb,${fill} 94%,var(--background-primary));fill-opacity:1;fill-rule:nonzero;stroke:none;opacity:${opacity};pointer-events:none`;
	}
	if (p.kind.startsWith('mountain-')) {
		// Semi-flat relief tones: grey-brown shadow to warm pale lit faces. Opaque tones stack; the foot, the patches of warm and cool stone,
		// rubble, cracks, the green that climbs the slopes and the dry washes lie over them, translucent.
		const tone = p.kind.startsWith('mountain-tone-') ? Number(p.kind.slice('mountain-tone-'.length)) : -1;
		const [fill, opacity] = tone >= 0 && tone < MOUNTAIN_TONES && STONE[tone] ? [STONE[tone], 1] : MOUNTAIN_WASH[p.kind] ?? ['', 0];
		if (fill) return `fill:color-mix(in srgb,${fill} 94%,var(--background-primary));fill-opacity:1;fill-rule:evenodd;stroke:none;opacity:${Math.round(opacity * 255) / 255};pointer-events:none`;
	}
	let ink = inkStyles[p.kind]; if (!ink) return '';
	if (p.landscape) {
		if (landscapeInk[p.kind]) ink = { ...landscapeInk[p.kind]!, opacity: landscapeInk[p.kind]!.opacity * LANDSCAPE[p.landscape].tone };
		if (p.kind === 'canopy-stand' && p.landscape === 'country') ink = { ...ink, opacity: .17 };
		// Match the final 8-bit SVG/PNG alpha steps before stacking. Arbitrary fractional
		// alphas accumulate a visible bias between native SVG and the float16 tile painter.
		ink = { ...ink, opacity: Math.round(ink.opacity * 255) / 255 };
	}
	return `fill:${ink.fill ?? 'none'};fill-opacity:1;stroke:${ink.stroke ?? 'none'};stroke-width:${p.width ?? ink.width ?? 0};stroke-opacity:1;opacity:${ink.opacity};stroke-linecap:round;stroke-linejoin:round;pointer-events:none${p.kind === 'equator' ? ';stroke-dasharray:.001 .004' : ''}`;
}

/** Piecewise-linear sampling of the same shared-corner surface used by isoRings. The small
 * spatial index is derived once; neither the sampling lattice nor a simulation cell is drawn. */
function fieldSampler(mesh: SimulationMesh, corners: MeshCorners, fields: number[][]) {
	const size = 32, bins: number[][] = Array.from({ length: size * size }, () => []);
	const bin = (v: number) => Math.min(size - 1, Math.max(0, Math.floor(v * size)));
	mesh.cells.forEach((ring, i) => {
		const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
		for (let y = bin(Math.min(...ys)); y <= bin(Math.max(...ys)); y++) for (let x = bin(Math.min(...xs)); x <= bin(Math.max(...xs)); x++) bins[y * size + x]!.push(i);
	});
	const values = fields.map(f => cornerValues(corners.cells, f));
	return (p: MapPoint): { cell: number; values: number[] } | undefined => {
		for (const i of bins[bin(p[1]) * size + bin(p[0])]!) {
			const a = mesh.sites[i]!, ring = corners.rings[i]!;
			for (let j = 0; j < ring.length; j++) {
				const k = ring[j]!, l = ring[(j + 1) % ring.length]!, b = corners.points[k]!, c = corners.points[l]!;
				const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
				if (Math.abs(det) < 1e-14) continue;
				const u = ((b[1] - c[1]) * (p[0] - c[0]) + (c[0] - b[0]) * (p[1] - c[1])) / det;
				const v = ((c[1] - a[1]) * (p[0] - c[0]) + (a[0] - c[0]) * (p[1] - c[1])) / det, w = 1 - u - v;
				if (Math.min(u, v, w) >= -1e-8) return { cell: i, values: fields.map((f, n) => u * f[i]! + v * values[n]![k]! + w * values[n]![l]!) };
			}
		}
		return undefined;
	};
}

/** Strip only frame-following curve pieces from an existing shaped outline. No independent
 * shore geometry: these strokes follow exactly the curves that already meet on both sides. */
function shoreInk(path: string): string {
	let previous: MapPoint = [0, 0], out = '';
	for (const match of path.matchAll(/([MQ])([\d.e,\- ]+)/g)) {
		const points = match[2]!.trim().split(' ').map(s => s.split(',').map(Number) as MapPoint), end = points[points.length - 1]!;
		if (match[1] === 'Q') { const control = points[0]!;
			const frame = [0, 1].some(axis => framed(previous[axis]!) && previous[axis] === control[axis] && previous[axis] === end[axis]);
			if (!frame) out += `M${at(previous)}Q${at(control)} ${at(end)}`;
		}
		previous = end;
	}
	return out;
}

/** `inside` for a ring that is asked about every site: edges are sorted into horizontal bands, and a
 * point is tested only against the edges of its own band. Same crossing rule, same answer. */
export function ringTest(ring: readonly MapPoint[]): (p: MapPoint) => boolean {
	if (ring.length <= 32) return p => inside(p, ring);
	let low = Infinity, high = -Infinity; for (const [, y] of ring) { if (y < low) low = y; if (y > high) high = y; }
	const count = Math.min(512, Math.ceil(ring.length / 4)), height = (high - low) / count || 1, band = (y: number) => Math.max(0, Math.min(count - 1, Math.floor((y - low) / height)));
	const bands: number[][] = Array.from({ length: count }, () => []);
	ring.forEach((a, i) => { const b = ring[(i || ring.length) - 1]!; for (let k = band(Math.min(a[1], b[1])); k <= band(Math.max(a[1], b[1])); k++) bands[k]!.push(i); });
	return p => { if (p[1] < low || p[1] > high) return false;
		let result = false;
		for (const i of bands[band(p[1])]!) { const a = ring[i]!, b = ring[(i || ring.length) - 1]!;
			if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) result = !result; }
		return result; };
}
/** Outline of the union of the chosen cells: shared dual edges cancel, so only the border between
 * chosen and other cells remains, and it is shaped by the one edge-keyed outline of the map. */
function cellUnion(corners: MeshCorners, chosen: (cell: number) => boolean, shape: (points: MapPoint[]) => string): string {
	const size = corners.points.length, edges = new Map<number, [number, number]>();
	corners.rings.forEach((ring, i) => { if (chosen(i)) ring.forEach((a, k) => { const b = ring[(k + 1) % ring.length]!; if (!edges.delete(b * size + a)) edges.set(a * size + b, [a, b]); }); });
	const outgoing = new Map<number, number[]>();
	for (const [a, b] of edges.values()) { const list = outgoing.get(a) ?? []; list.push(b); outgoing.set(a, list); }
	let path = '';
	while (outgoing.size) {
		const start = outgoing.keys().next().value!, points: MapPoint[] = []; let current = start, closed = false;
		for (let guard = 0; guard < 100000; guard++) {
			const list = outgoing.get(current); if (!list?.length) break;
			points.push(corners.points[current]!); const next = list.pop()!; if (!list.length) outgoing.delete(current);
			current = next; if (current === start) { closed = true; break; }
		}
		if (closed && points.length >= 3) path += shape(points);
	}
	return path;
}
const TONES = [['tone-lush', 'tone-dry', .05, .25], ['tone-warm', 'tone-cool', .03, .2], ['tone-light', 'tone-dark', .04, .45]] as const, TONE_LEVELS = [.45, 1, 1.6] as const;
/** Tone inside each accepted kind, normalized against that kind's field distribution. Procedural
 * landscapes use moisture/temperature/cover openness, generalized within the same kind at broad
 * scales. No independent cell noise or invented relief. Imported/settlement presentation keeps its
 * original height/grain channels. Each nested level is one compound union; bare rock/ice keep their
 * dedicated relief rather than vegetation inks (the original paint keeps its light/dark channel). */
const BARE = new Set(['mountain', 'ice']);
function cellTones(mesh: SimulationMesh, corners: MeshCorners, labels: readonly string[], channels: readonly (readonly number[])[], shape: (points: MapPoint[]) => string, majorReliefOnly = false, landscape?: PhysicalPath['landscape']): PhysicalPath[] {
	const kinds = new Map<string, number[]>(), out: PhysicalPath[] = [];
	labels.forEach((label, i) => { if (!label) return; const cells = kinds.get(label) ?? []; cells.push(i); kinds.set(label, cells); });
	// Generalize signals within their own cover, not across coasts or biome boundaries.
	const neighbours = landscape ? mesh.neighbours.map((row, i) => row.filter(j => labels[j] === labels[i])) : mesh.neighbours;
	channels.forEach((values, channel) => {
		const [above, below, floor, grain] = TONES[channel]!;
		let score = values.map(() => 0);
		for (const cells of kinds.values()) {
			const mean = cells.reduce((sum, i) => sum + values[i]!, 0) / cells.length, spread = Math.max(landscape ? floor * .6 : floor, Math.sqrt(cells.reduce((sum, i) => sum + (values[i]! - mean) ** 2, 0) / cells.length));
			for (const i of cells) score[i] = (values[i]! - mean) / spread + (landscape ? 0 : edgeNoise(mesh.sites[i]!, mesh.sites[i]!, 31 + channel) * grain);
		}
		if (landscape) score = relax(neighbours, score, labels.map(Boolean), .4, LANDSCAPE[landscape].smooth);
		for (const [kind, side] of [[above, 1], [below, -1]] as const) for (const level of TONE_LEVELS) {
			const path = cellUnion(corners, i => {
				if (!labels[i] || score[i]! * side < level) return false;
				const bare = BARE.has(REGION_V2_TERRAIN[labels[i]]?.family ?? '');
				if (bare && (channel !== 2 || landscape)) return false;
				return channel !== 2 || !majorReliefOnly || !!landscape || channels[2]![i]! >= .46 || bare;
			}, shape);
			if (path) out.push({ layer: 'cartography', kind, path, clip: true });
		}
	});
	return out;
}

/** Bounded, non-interactive compound ink. Semantic kinds come from accepted polygons, never
 * reclassification. Only wetness is re-derived through the existing diagnostic field pipeline.
 * Marks are deliberately sparse: which symbol, its size, lean, stroke weight and whether it is
 * drawn at all follow the sampled fields and a hash of the candidate, never a repeated stamp. */
function terrainInk(doc: MapDocument, detail: boolean): PhysicalPath[] { return drainScene(terrainInkSteps(doc,detail)); }
function terrainInkContext(doc: MapDocument) {
	const d = stage(doc, 'boundary', 'domain'), e = stage(doc, 'elevation', 'elevation'), c = stage(doc, 'climate', 'climate'), w = stage(doc, 'water', 'drainage');
	const terrain = doc.layers.find(l => l.kind === 'terrain'), v2 = doc.generator.v2;
	if (!d || !e || !c || !w || !terrain?.generatedWith?.key || !v2) return null;
	const n = d.mask.length, expanded = expandedBiomes(terrain.generatedWith.key);
	if (e.heights.length !== n || c.moisture.length !== n || w.receiver.length !== n || w.accumulation.length !== n ||
		doc.layers.some(l => l.dependsOn.some(ref => doc.layers.find(other => other.id === ref.layerId)?.revision !== ref.revision))) return null;
	const aspect = aspectOf(doc), corners = meshCorners(d.mesh), outline = outlineOf(doc);
	const fields = terrainFields(d, e, w, c, v2.recipe, terrain.generatedWith.key), wetness = fields.wetness;
	const g = gradient(d.mesh.sites.map(([x, y]): MapPoint => [x * aspect, y]), d.mesh.neighbours, e.heights);
	const total = w.accumulation.reduce((sum, a, i) => sum + (d.mask[i]! > 0 && (w.receiver[i]! < 0 || d.mask[w.receiver[i]!]! <= 0) ? a : 0), 0) || 1;
	const flow = w.accumulation.map(a => smoothstep(.004, .1, a / total));
	const areas = terrain.features.flatMap(f => f.geometry.type === 'multipolygon' ? f.geometry.polygons.map(p => ({ kind: f.kind, polygon: p,
		minX: Math.min(...p.outer.map(p => p[0])), maxX: Math.max(...p.outer.map(p => p[0])), minY: Math.min(...p.outer.map(p => p[1])), maxY: Math.max(...p.outer.map(p => p[1])) })) : []);
	const tests = areas.map(a => ({ outer: ringTest(a.polygon.outer), holes: a.polygon.holes.map(ringTest) }));
	const labels = d.mesh.sites.map(p => areas.find((a, k) => p[0] >= a.minX && p[0] <= a.maxX && p[1] >= a.minY && p[1] <= a.maxY && tests[k]!.outer(p) && !tests[k]!.holes.some(h => h(p)))?.kind ?? '');
	const clips = new Map(terrain.features.map(f => [f.kind, areaPath(f, outline)]));
	// Connected cover, not a second biome classification. The same seeded glades and
	// patch field used by the crowns modulate accepted vegetation/moisture/runoff.
	const vegetation = landscapeScale(doc) ? fields.cells.map(cell => cell?.vegetation ?? 0) : null;
	const local = vegetation && (doc.scale === 'region' || doc.scale === 'country');
	const patches = fbm(`${doc.generator.seed}:cartography`, 3, 9), glades = fbm(`${doc.generator.seed}:glades`, 2, 3.2);
	const stands = local ? d.mesh.sites.map((p, i) => patches(p[0] * aspect, p[1]) + glades(p[0] * aspect, p[1]) * .35 +
		(vegetation[i]! - .5) * .35 + (c.moisture[i]! - .5) * .2 + flow[i]! * .1 - Math.min(.12, Math.hypot(g.x[i]!, g.y[i]!) * .025) -
		(labels[i] === 'woodland' ? .16 : labels[i] === 'tropical-seasonal-forest' ? .06 : 0)) : null;
	const sample = fieldSampler(d.mesh, corners, [e.heights, c.moisture, c.temperature, wetness, g.x, g.y, flow, ...(stands ? [stands] : [])]);
	return { d, e, c, corners, outline, wetness, flow, expanded, aspect, sample, labels, clips,
		vegetation, stands };
}
/** Snow on the cold ground of a Region or Country: ragged patches in one map-space field, thinner beneath trees and on steep
 * ground, with a thin dusting about them. Ice lies under it too, so that only its steep sides are dark. Two compound paths, or none where it is mild. */
function* snowSteps(doc: MapDocument, context: NonNullable<ReturnType<typeof terrainInkContext>>): Generator<void, PhysicalPath[]> {
	const { d, c, aspect, sample, labels } = context, cold = d.mesh.cells.flatMap((_, i) => d.mask[i]! > 0 && snowShare(c.temperature[i]!) > .2 ? [i] : []); if (!cold.length) return [];
	const rows = 250, cols = Math.max(25, Math.min(500, Math.round(rows * aspect))), depth = new Float32Array(cols * rows).fill(-1), lie = snowField(doc);
	const place = (x: number, y: number): MapPoint => [(x - .5) / (cols - 2), (y - .5) / (rows - 2)];
	// Only the ground cold enough to hold snow is read: a mild map with one cold summit pays for that summit alone.
	const near = new Uint8Array(cols * rows), column = (x: number) => x * (cols - 2) + .5, row = (y: number) => y * (rows - 2) + .5;
	for (const i of cold) { const xs = d.mesh.cells[i]!.map(p => column(p[0])), ys = d.mesh.cells[i]!.map(p => row(p[1])), left = Math.max(0, Math.floor(Math.min(...xs))), right = Math.min(cols - 1, Math.ceil(Math.max(...xs)));
		for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(rows - 1, Math.ceil(Math.max(...ys))); y++) near.fill(1, y * cols + left, y * cols + right + 1); }
	for (let j = 0; j < rows; j++) { yield; for (let i = 0; i < cols; i++) {
		if (!near[j * cols + i]) continue;
		const p = place(i, j), s = sample([unit(p[0]), unit(p[1])]); if (!s) continue;
		const label = labels[s.cell]!, family = REGION_V2_TERRAIN[label]?.family, share = snowShare(s.values[2]!) * (family === 'forest' ? .82 : family === 'wetland' ? .7 : 1);
		if (share <= 0) continue;
		depth[j * cols + i] = snowDepth(share, lie(p)) + (family === 'ice' ? .16 : 0) - Math.min(.5, Math.max(0, Math.hypot(s.values[4]!, s.values[5]!) - 1.6) * .07);
	} }
	const thin = contourPath(k => depth[k]! > -1 ? depth[k]! + .13 : -1, cols, rows, place, .25, 3); yield;
	const snow = contourPath(k => depth[k]!, cols, rows, place, .25, 3);
	return [['snow-thin', thin], ['snow-lie', snow]].flatMap(([kind, path]) => path ? [{ layer: 'cartography', kind: kind!, path, clip: true }] : []);
}
function* terrainInkSteps(doc: MapDocument, detail: boolean): Generator<void,PhysicalPath[]> {
	// Both landscape tiers sample identical accepted fields and terrain polygons.
	// Keep that setup in the existing revision-validated presentation entry.
	const entry = doc.scale === 'region' || doc.scale === 'country' ? presentationEntry(doc) : null;
	if (entry && entry.terrainInk === undefined) entry.terrainInk = terrainInkContext(doc);
	const context = entry ? entry.terrainInk : terrainInkContext(doc); if (!context) return [];
	const { d, e, c, corners, outline, wetness, flow, expanded, aspect, sample, labels, clips, vegetation, stands } = context;
	const landscape = landscapeScale(doc), profile = landscape ? LANDSCAPE[landscape] : null;
	const groups = new Map<string, PhysicalPath>();
	// Two stroke weights per ink, chosen by the fields, keep linework from being one even texture.
	const add = (kind: string, mark: string, cover: string, bold = false) => {
		const key = `${cover}:${kind}:${bold}`; let group = groups.get(key);
		if (!group) { group = { layer: 'cartography', kind, path: '', clip: true, clipShape: clips.get(cover), ...(bold ? { width: (inkStyles[kind]?.width ?? 0) * 1.55 } : {}) }; groups.set(key, group); }
		group.path += mark;
	};
	if (!detail && stands) for (const cover of new Set(labels)) {
		if (REGION_V2_TERRAIN[cover]?.family !== 'forest') continue;
		const path = cellUnion(corners, i => d.mask[i]! > 0 && labels[i] === cover && stands[i]! > 0, outline);
		if (path) add('canopy-stand', path, cover);
	}
	const seed = doc.generator.seed, patches = fbm(`${seed}:cartography`, 3, 9), glades = fbm(`${seed}:glades`, 2, 3.2), grain = fbm(`${seed}:grain`, 2, 2.4);
	// Fixed map-space budgets, independent of simulation resolution. Close detail is a second
	// stable population, so existing marks never jump when crossing the LOD threshold.
	for (const pass of [detail ? 1 : 0]) {
		const budget = Math.round((pass ? 10000 : 8000) * (profile?.marks ?? 1)), nx = Math.max(1, Math.min(budget, Math.floor(Math.sqrt(budget * aspect)))), ny = Math.max(1, Math.floor(budget / nx));
		for (let y = 0; y < ny; y++) { yield; for (let x = 0; x < nx; x++) {
			const hash = (slot: number) => (edgeNoise([x / nx, y / ny], [pass + .17, .713], slot) + 1) / 2;
			const p: MapPoint = [(x + .12 + .76 * hash(1)) / nx, (y + .12 + .76 * hash(2)) / ny], s = sample(p);
			if (!s || d.mask[s.cell]! <= 0) continue;
			const cover = labels[s.cell]!, family = REGION_V2_TERRAIN[cover]?.family; if (!family) continue;
			const [height, moisture, temperature, wet, gx, gy, flux] = s.values as [number, number, number, number, number, number, number];
			const slope = Math.hypot(gx, gy), noise = patches(p[0] * aspect, p[1]), pick = hash(13), variant = hash(14);
			const size = (pass ? .0022 : .0041) * (.6 + hash(4) * .85) * (profile?.size ?? 1), flip = hash(5) < .5 ? -1 : 1, lean = grain(p[0] * aspect, p[1]) * 1.1 + (hash(6) - .5) * .5;
			// A mark is drawn in its own frame: turned by `angle`, mirrored or stretched by `stretch`.
			const pen = (angle: number, stretch = 1) => { const cos = Math.cos(angle), sin = Math.sin(angle);
				return (dx: number, dy: number) => at([p[0] + (dx * stretch * cos - dy * sin) / aspect, p[1] + dx * stretch * sin + dy * cos]); };
			const pos = pen(0);
			const tuft = () => {
				const q = pen(lean * .35, flip), r = size * .65, blades = 2 + Math.floor(hash(15) * 3); let mark = '';
				for (let k = 0; k < blades; k++) { const bx = (k / (blades - 1) - .5) * 2 * r; mark += `M${q(bx, 0)}L${q(bx * 1.3 + (hash(18 + k) - .5) * r * .4, -r * (.7 + hash(22 + k) * .8))}`; }
				add('grass', mark, cover, moisture > .6);
			};
			// Hachures descend the measured gradient; tapered shadow facets make ridge flanks
			// and valley walls read at fit scale without inventing peaks or changing elevations.
			if (!pass && slope > .7 && hash(3) < Math.min(.24, slope / 16) && (family === 'mountain' || family === 'upland' || family === 'ice' || family === 'coast')) {
				const length = size * (1.3 + Math.min(2.2, slope / 2.6)), dx = -gx / slope * length, dy = -gy / slope * length, bend = (hash(7) - .5) * .5, bold = slope > TERRAIN_SLOPE.steep;
				add('hachure', `M${pos(-dx * .3, -dy * .3)}Q${pos(dx * .25 - dy * bend, dy * .25 + dx * bend)} ${pos(dx, dy)}`, cover, bold);
				for (const side of [-1, 1]) if (hash(9 + side) < .45) { const reach = .55 + hash(11 + side) * .45;
					add('hachure', `M${pos(-dy * .16 * side, dx * .16 * side)}Q${pos(dx * .4 * reach - dy * .22 * side, dy * .4 * reach + dx * .22 * side)} ${pos(dx * .8 * reach - dy * .27 * side, dy * .8 * reach + dx * .27 * side)}`, cover, bold); }
				if (gx + gy > 0 && hash(16) < .6) add('facet', `M${pos(-dx * .35, -dy * .35)}L${pos(-dy * .32, dx * .32)}L${pos(dx, dy)}Z`, cover);
			}
			if (family === 'forest' || cover === 'swamp' || cover === 'savanna') {
				// Stands thicken with moisture and gathered runoff, thin on slopes and open into seeded glades.
				const base = cover === 'savanna' ? .04 : cover === 'woodland' ? .16 : cover === 'swamp' ? .24 : cover.endsWith('rainforest') ? .4 : cover === 'tropical-seasonal-forest' ? .25 : cover === 'taiga' ? .34 : .3;
				const clustered = !!stands && family === 'forest', coverDensity = clustered ? smoothstep(-.07, .12, s.values[7]!) : 0;
				const density = clustered ? .015 + coverDensity * (doc.scale === 'region' ? .48 : .38) :
					(base + noise * .4 + (moisture - .5) * .3 + flux * .1 - Math.min(.15, slope * .04)) * (glades(p[0] * aspect, p[1]) < -.2 ? .3 : 1);
				if (pick < density) {
					const share = cover === 'taiga' || cover === 'conifer-forest' ? .88 : cover.startsWith('tropical-') || cover === 'swamp' || cover === 'savanna' ? 0 : (1 - smoothstep(.3, .46, temperature)) * .9 + smoothstep(.3, .5, height) * .4;
					const r = size * (.8 + moisture * .35) * (clustered ? 1.3 : 1), q = pen((hash(6) - .5) * .3, flip * (cover.startsWith('tropical-') ? 1.25 : 1)), frosted = !!profile && hash(17) < snowShare(temperature) * .8 - .15, lit = !frosted && hash(17) < (profile ? .23 : .55);
					if (hash(15) < share) {
						add('canopy', variant < .4 ? `M${q(0, -r * 1.7)}L${q(-r, r * .6)}Q${q(0, r)} ${q(r, r * .6)}Z` :
							variant < .75 ? `M${q(0, -r * 1.9)}L${q(-r * .7, -r * .5)}L${q(-r * .3, -r * .5)}L${q(-r, r * .7)}Q${q(0, r)} ${q(r, r * .7)}L${q(r * .3, -r * .5)}L${q(r * .7, -r * .5)}Z` :
							`M${q(0, -r * 2.1)}L${q(-r * .6, r * .6)}Q${q(0, r * .9)} ${q(r * .6, r * .6)}Z`, cover);
						if (frosted) add('canopy-snow', `M${q(-r * .5, -r * .35)}L${q(0, -r * 1.75)}L${q(r * .3, -r * .8)}`, cover);
						if (lit) add('canopy-light', `M${q(0, -r * 1.3)}L${q(-r * .55, r * .3)}`, cover);
					} else {
						const blob = (cx: number, cy: number, k: number) => `M${q(cx - k, cy)}Q${q(cx - k, cy - k * 1.25)} ${q(cx, cy - k * 1.25)}Q${q(cx + k, cy - k * 1.25)} ${q(cx + k, cy)}Q${q(cx + k, cy + k * .8)} ${q(cx, cy + k * .8)}Q${q(cx - k, cy + k * .8)} ${q(cx - k, cy)}Z`;
						add('canopy', variant < .4 ? `M${q(-r, 0)}Q${q(-r * 1.25, -r)} ${q(-r * .35, -r)}Q${q(0, -r * 1.7)} ${q(r * .55, -r)}Q${q(r * 1.5, -r * .55)} ${q(r, r * .3)}Q${q(0, r)} ${q(-r, 0)}Z` :
							variant < .7 ? blob(0, 0, r) : blob(-r * .5, r * .1, r * .75) + blob(r * .45, -r * .25, r * .85), cover);
						if (frosted) add('canopy-snow', `M${q(-r * .75, -r * .5)}Q${q(-r * .4, -r * 1.15)} ${q(r * .3, -r * .95)}`, cover);
						if (lit) add('canopy-light', `M${q(-r * .7, -r * .15)}Q${q(-r * .75, -r * .8)} ${q(-r * .2, -r * .8)}`, cover);
					}
				} else if ((cover === 'savanna' || cover === 'woodland') && slope < 2 && pick > .93 - noise * .06) tuft();
			} else if (cover === 'desert') {
				if (expanded) {
					// Dry ground is not automatically a dune field: sparse broken surface ink.
					if (pick < .075 && slope < TERRAIN_SLOPE.hilly) add('grass', `M${pos(-size, size * .15)}L${pos(-size * .2, 0)}M${pos(size * .3, -size * .25)}L${pos(size, -size * .2)}`, cover);
				} else if (pick < .2 + noise * .2 + (.3 - moisture) * .3) {
					const r = size * (1.2 + hash(15) * 1.3), q = pen(lean * .6, flip);
					if (variant < .6) { add('dune', `M${q(-r, r * .25)}Q${q(-r * .15, -r * .6)} ${q(r, 0)}`, cover, moisture < .12);
						if (hash(17) < .5) add('dune-light', `M${q(-r * .8, r * .55)}Q${q(0, -r * .12)} ${q(r * .7, r * .23)}`, cover);
					} else if (variant < .85) add('dune', `M${q(-r * .7, 0)}Q${q(-r * .2, -r * .3)} ${q(r * .3, 0)}M${q(-r * .2, r * .45)}Q${q(r * .3, r * .15)} ${q(r * .8, r * .45)}`, cover);
					else add('dune', [[-.6, .1], [.1, -.3], [.5, .35]].map(([dx, dy]) => `M${q(dx! * r, dy! * r)}L${q(dx! * r + r * .16, dy! * r)}`).join(''), cover, true);
				}
			} else if (family === 'wetland') {
				if (pick < .2 + wet * .25 + flux * .1) {
					const q = pen((hash(6) - .5) * .25, flip), stalks = 2 + Math.floor(variant * 3);
					let mark = hash(17) < .6 ? `M${q(-size, size * .6)}L${q(size * (.4 + hash(16)), size * .6)}` : '';
					for (let k = 0; k < stalks; k++) { const sx = (k / (stalks - 1) - .5) * size * 1.2; mark += `M${q(sx, size * .4)}L${q(sx + (hash(18 + k) - .5) * size * .6, size * (-.2 - hash(22 + k) * .7))}`; }
					add('reed', mark, cover, wet > .75);
				}
			} else if (family === 'ice') {
				if (pick < .1) { const q = pen(slope > .05 ? Math.atan2(gy, gx) : lean, flip), length = size * (1 + hash(15) * 1.2);
					add('ice', `M${q(0, length)}L${q(0, 0)}L${q(length * .2, -length * .6)}`, cover, slope > 1.5); }
			} else if (family === 'mountain' || family === 'upland' || cover === 'sea-cliff') {
				if (pick < .07 + height * .1 + Math.min(.06, slope * .02)) {
					// Rock marks lie along the contour, across the measured gradient.
					const q = pen(slope > .3 ? Math.atan2(gy, gx) + Math.PI / 2 + (hash(6) - .5) * .6 : lean, flip), bold = height > .6 || slope > TERRAIN_SLOPE.steep;
					add('rock', variant < .45 ? `M${q(-size, size * .3)}L${q(-size * .3, -size * .5)}L${q(size * .3, size * .2)}M${q(size * .45, -size * .2)}L${q(size, size * .4)}` :
						variant < .75 ? `M${q(-size, size * .3)}L${q(-size * .2, -size * .5)}L${q(size * .5, size * .3)}` :
						[[-.7, .2], [0, -.35], [.6, .3]].map(([dx, dy]) => `M${q(dx! * size, dy! * size)}L${q(dx! * size + size * .2, dy! * size)}`).join(''), cover, bold);
				} else if (family === 'upland' && cover !== 'badlands' && slope < 2 && pick > .94 - noise * .06 - moisture * .06) tuft();
			} else if (slope < 2 && pick < (cover === 'beach' || cover === 'salt-flat' ? .1 : cover === 'tundra' ? .08 : .09 + noise * .1 + (moisture - .4) * .14 + flux * .08)) {
				const r = size * .65, q = pen(lean * .35, flip);
				if (cover === 'salt-flat') add('grass', variant < .55 ? `M${q(-r, 0)}L${q(r, 0)}` : `M${q(0, 0)}L${q(-r, -r * .6)}M${q(0, 0)}L${q(r, -r * .5)}M${q(0, 0)}L${q(r * .1, r)}`, cover);
				else if (cover === 'beach' || cover === 'tundra' && variant < .5) add('grass', [[-.8, .2], [.1, -.3], [.7, .25]].map(([dx, dy]) => `M${q(dx! * r, dy! * r)}L${q(dx! * r + r * .25, dy! * r)}`).join(''), cover);
				else if (cover === 'tundra') add('grass', `M${q(-r, 0)}L${q(r * .4, 0)}M${q(r * .1, -r * .5)}L${q(r, -r * .5)}`, cover);
				else if (cover === 'scrubland' || !profile && cover === 'steppe' && variant < .4) add('scrub', `M${q(-r, 0)}Q${q(-r * .9, -r)} ${q(0, -r * .9)}Q${q(r * .9, -r)} ${q(r, 0)}` + (variant < .2 ? `M${q(0, 0)}L${q(0, r * .5)}` : ''), cover, moisture < .25);
				else if (profile && cover === 'steppe') add('grass', `M${q(-r, 0)}L${q(-r * .2, -r * .25)}M${q(r * .2, r * .3)}L${q(r, r * .1)}`, cover);
				else tuft();
			}
		}
	}
	}
	if (detail) return [...groups.values()];
	// Cover openness is vegetation, not illumination. Rock/ice keep their dedicated relief;
	// real slope shading remains in reliefPaths and rockShading.
	const tones = cellTones(d.mesh, corners, labels, [c.moisture.map((m, i) => m * .6 + wetness[i]! * .25 + flow[i]! * .15), c.temperature,
		e.heights.map((h, i) => landscape && vegetation ? -vegetation[i]! - wetness[i]! * .2 - flow[i]! * .15 : h - flow[i]! * .15 - wetness[i]! * .1)], outline, false, landscape);
	const snow = stands ? yield* snowSteps(doc, context) : [];
	return [...rockEdge(d.mesh, corners, labels, aspect, outline), ...tones, ...rockShading(d.mesh, corners, labels, e.heights, hillshade(d.mesh, d.mask, e.heights, aspect), outline), ...snow, ...groups.values()];
}
/** The ink of a Continent. The terrain is the generated terrain: a range is drawn from its own heights, never replaced by a
 * symbol. What a Continent adds to the shared cover tones is the structure a whole range has at this scale:
 * - **rock** is shaded from height and light as on every V2 map, so crests are pale and flanks fall into shadow;
 * - **crest lines** are the drainage divides of the high ground, read from the accepted drainage: every high cell that no
 *   other cell drains into lies on a ridge, and is joined to the higher ridge cell beside it. The lines run up the spurs to
 *   the main crest and break at the saddles, because that is where the generated relief has them;
 * - **snow** lies on the cells that stand above the snowline, which falls with latitude's cold;
 * - **texture** is sparse and only texture: a few low arcs on hill country, clumps in forest, dunes in desert, reeds in
 *   wetland, on a staggered grid in physical space. Mountains carry none, and nothing is added at close zoom.
 * A Region's local marks (hachures, facets, rock ticks, tufts) are not drawn. Derived and bounded; nothing is stored. */
function continentInk(doc: MapDocument): PhysicalPath[] {
	const d = stage(doc, 'boundary', 'domain'), e = stage(doc, 'elevation', 'elevation'), c = stage(doc, 'climate', 'climate'), w = stage(doc, 'water', 'drainage'), terrain = doc.layers.find(l => l.kind === 'terrain');
	const n = d?.mask.length ?? 0;
	if (!d || !e || !c || !w || !terrain || e.heights.length !== n || c.moisture.length !== n || w.receiver.length !== n || doc.layers.some(l => l.dependsOn.some(ref => doc.layers.find(other => other.id === ref.layerId)?.revision !== ref.revision))) return [];
	const aspect = aspectOf(doc), corners = meshCorners(d.mesh), outline = outlineOf(doc), sample = fieldSampler(d.mesh, corners, [e.heights]);
	const expanded = expandedBiomes(terrain.generatedWith?.key ?? '');
	const areas = terrain.features.flatMap(f => f.geometry.type === 'multipolygon' ? f.geometry.polygons.map(p => ({ kind: f.kind, outer: ringTest(p.outer), holes: p.holes.map(ringTest),
		minX: Math.min(...p.outer.map(q => q[0])), maxX: Math.max(...p.outer.map(q => q[0])), minY: Math.min(...p.outer.map(q => q[1])), maxY: Math.max(...p.outer.map(q => q[1])) })) : []);
	const coverAt = (p: MapPoint) => areas.find(a => p[0] >= a.minX && p[0] <= a.maxX && p[1] >= a.minY && p[1] <= a.maxY && a.outer(p) && !a.holes.some(h => h(p)))?.kind ?? '';
	const labels = d.mesh.sites.map((p, i) => d.mask[i]! > 0 ? coverAt(p) : ''), rock = labels.map(label => REGION_V2_TERRAIN[label]?.family === 'mountain');
	const landscape = landscapeScale(doc), profile = landscape ? LANDSCAPE[landscape] : null;
	const fields = landscape && terrain.generatedWith?.key ? terrainFields(d, e, w, c, doc.generator.v2!.recipe, terrain.generatedWith.key) : null;
	const tones = fields ? [fields.cells.map((cell, i) => c.moisture[i]! * .6 + fields.wetness[i]! * .25 + smoothstep(.004, .1, cell?.flux ?? 0) * .15), c.temperature,
		fields.cells.map((cell, i) => BARE.has(REGION_V2_TERRAIN[labels[i]!]?.family ?? '') ? e.heights[i]! : -(cell?.vegetation ?? 0) - fields.wetness[i]! * .2)] : [c.moisture, c.temperature, e.heights];
	const out: PhysicalPath[] = [...rockEdge(d.mesh, corners, labels, aspect, outline), ...cellTones(d.mesh, corners, labels, tones, outline, doc.scale === 'world', landscape),
		...rockShading(d.mesh, corners, labels, e.heights, hillshade(d.mesh, d.mask, e.heights, aspect), outline)];
	// Snow: high ground that is cold enough, as whole cells of the terrain.
	const snow = cellUnion(corners, i => d.mask[i]! > 0 && e.heights[i]! >= .66 + c.temperature[i]! * .22, outline); if (snow) out.push({ layer: 'cartography', kind: 'snow', path: snow, clip: true });
	// Crest lines: the divides of the high ground. A cell nothing drains into is on a ridge; it is joined to the higher ridge cell beside it.
	const fed = new Array<boolean>(n).fill(false); w.receiver.forEach(j => { if (j >= 0) fed[j] = true; });
	const ridge = d.mask.map((v, i) => v > 0 && !fed[i] && (rock[i]! || e.heights[i]! >= .44)), crests = ['', ''];
	for (let i = 0; i < n; i++) {
		if (!ridge[i]) continue; let up = -1; for (const j of d.mesh.neighbours[i]!) if (ridge[j] && e.heights[j]! > e.heights[i]! && (up < 0 || e.heights[j]! > e.heights[up]!)) up = j;
		if (up < 0) continue; const a = d.mesh.sites[i]!, b = d.mesh.sites[up]!, bend = displaced(a, b, .5, .18, aspect, 53);
		crests[e.heights[up]! >= .62 ? 1 : 0] += `M${at(a)}Q${at(bend)} ${at(b)}`;
	}
	if (crests[0]) out.push({ layer: 'cartography', kind: 'crest', path: crests[0], clip: true });
	if (crests[1]) out.push({ layer: 'cartography', kind: 'crest', path: crests[1], clip: true, width: (inkStyles.crest?.width ?? 0) * 1.7 });
	// Sparse texture on a staggered grid, 3.4% of the map's height apart: never on a range, which is drawn from its own relief.
	const groups = new Map<string, PhysicalPath>(), add = (kind: string, mark: string) => { let group = groups.get(kind); if (!group) { group = { layer: 'cartography', kind, path: '', clip: true }; groups.set(kind, group); } group.path += mark; };
	const pitch = .034, rows = Math.round(1 / (pitch * .82)), columns = Math.round(aspect / pitch);
	for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
		const hash = (slot: number) => (edgeNoise([column / columns, row / rows], [.611, .293], slot) + 1) / 2;
		const p: MapPoint = [(column + (row % 2 ? .5 : 0) + .15 + hash(1) * .7) / columns, (row + .15 + hash(2) * .7) / rows], s = sample(p); if (!s || d.mask[s.cell]! <= 0) continue;
		const cover = labels[s.cell]!, family = REGION_V2_TERRAIN[cover]?.family; if (!family || family === 'mountain') continue;
		if (profile && hash(19) > profile.marks) continue;
		const pos = (dx: number, dy: number) => at([p[0] + dx / aspect, p[1] + dy]);
		if (family === 'upland') { if (hash(4) < .45) { const r = pitch * (.16 + hash(5) * .08); add('hill', `M${pos(-r, r * .3)}Q${pos(-r * .1, -r * 1.1)} ${pos(r, r * .3)}`); } }
		else if (family === 'forest' || cover === 'swamp') {
			const density = cover === 'woodland' ? .25 : cover === 'tropical-seasonal-forest' ? .35 : cover === 'temperate-rainforest' || cover === 'tropical-rainforest' ? .6 : .5;
			if (hash(4) < density) { const r = pitch * (.1 + hash(5) * .05);
				if (cover === 'taiga' || cover === 'conifer-forest') add('canopy', `M${pos(0, -r * 1.9)}L${pos(-r * .9, r * .7)}L${pos(r * .9, r * .7)}Z`);
				else add('canopy', `M${pos(-r, 0)}Q${pos(-r, -r * 1.3)} ${pos(0, -r * 1.3)}Q${pos(r, -r * 1.3)} ${pos(r, 0)}Q${pos(r, r * .8)} ${pos(0, r * .8)}Q${pos(-r, r * .8)} ${pos(-r, 0)}Z` + (hash(6) < .5 ? `M${pos(r * .5, r * .3)}Q${pos(r * .5, -r * .7)} ${pos(r * 1.3, -r * .7)}Q${pos(r * 2.1, -r * .7)} ${pos(r * 2.1, r * .3)}Q${pos(r * 1.3, r)} ${pos(r * .5, r * .3)}Z` : '')); }
		} else if (cover === 'desert' || cover === 'salt-flat') { if (hash(4) < .4) { const r = pitch * (.22 + hash(5) * .12); add(expanded ? 'grass' : 'dune', expanded ? `M${pos(-r, r * .15)}L${pos(r, 0)}` : `M${pos(-r, r * .25)}Q${pos(-r * .15, -r * .6)} ${pos(r, 0)}`); } }
		else if (family === 'wetland') { if (hash(4) < .45) { const r = pitch * .2; add('reed', `M${pos(-r, r * .3)}L${pos(r, r * .3)}M${pos(-r * .4, r * .3)}L${pos(-r * .55, -r * .5)}M${pos(r * .3, r * .3)}L${pos(r * .45, -r * .6)}`); } }
	}
	return [...out, ...['canopy', 'dune', 'grass', 'reed', 'hill'].flatMap(kind => { const group = groups.get(kind); return group ? [group] : []; })];
}
/** The terrain ink's plants and landforms: what a ground cartography draws itself. */
const TERRAIN_GLYPHS: ReadonlySet<string> = new Set(['canopy', 'canopy-light', 'canopy-stand', 'dune', 'dune-light', 'grass', 'reed', 'hill', 'scrub', 'ice', 'rock']);
const ROCK_LEVELS = [.35, .8, 1.3, 1.8, 2.4] as const;
/** Bare rock is shaded with the cover itself, whether or not the relief layer is shown: a cell is
 * lighter the higher it stands within its range and the more it faces the light, darker low on the
 * flanks and on faces turned away. Crests therefore read as a pale line and slopes fall into shadow
 * towards the valleys, from the real height and gradient, never from the outline of the area. */
function rockShading(mesh: SimulationMesh, corners: MeshCorners, labels: readonly string[], heights: readonly number[], shade: readonly number[], shape: (points: MapPoint[]) => string): PhysicalPath[] {
	const rock = labels.map(label => REGION_V2_TERRAIN[label]?.family === 'mountain'), cells = rock.flatMap((v, i) => v ? [i] : []), out: PhysicalPath[] = [];
	if (!cells.length) return out;
	const mean = cells.reduce((sum, i) => sum + heights[i]!, 0) / cells.length, spread = Math.max(.03, Math.sqrt(cells.reduce((sum, i) => sum + (heights[i]! - mean) ** 2, 0) / cells.length));
	const score = heights.map((h, i) => rock[i] ? (h - mean) / spread * .7 + shade[i]! * 5 + edgeNoise(mesh.sites[i]!, mesh.sites[i]!, 41) * .2 : 0);
	for (const [kind, side] of [['rock-light', 1], ['rock-dark', -1]] as const) for (const level of ROCK_LEVELS) {
		const path = cellUnion(corners, i => rock[i]! && score[i]! * side >= level, shape);
		if (path) out.push({ layer: 'cartography', kind, path, clip: true });
	}
	return out;
}
/** A range does not end at a hard line: the ground next to bare rock takes a little of its grey, in
 * one to three steps of whole cells that fade outwards. Sharp geometry, so it softens the contrast
 * without the out-of-focus look a blur filter gives. */
function rockEdge(mesh: SimulationMesh, corners: MeshCorners, labels: readonly string[], aspect: number, shape: (points: MapPoint[]) => string): PhysicalPath[] {
	const rock = labels.map(label => REGION_V2_TERRAIN[label]?.family === 'mountain'); if (!rock.includes(true)) return [];
	const away = hops(mesh.neighbours, rock), steps = Math.max(1, Math.min(3, Math.round(.02 / Math.sqrt(aspect / labels.length)))), out: PhysicalPath[] = [];
	for (let step = steps; step >= 1; step--) { const path = cellUnion(corners, i => !!labels[i] && !rock[i] && away[i]! <= step, shape); if (path) out.push({ layer: 'cartography', kind: 'rock-edge', path, clip: true }); }
	return out;
}

function contourInk(doc: MapDocument): PhysicalPath[] { return drainScene(contourInkSteps(doc)); }
function* contourInkSteps(doc: MapDocument): Generator<void,PhysicalPath[]> {
	const d = stage(doc, 'boundary', 'domain'), e = stage(doc, 'elevation', 'elevation'); if (!d || !e || d.mask.length !== e.heights.length) return [];
	const corners = meshCorners(d.mesh), values = cornerValues(corners.cells, e.heights), paths = ['', ''];
	// Every fourth line is a heavier index contour, so height can be counted and not only sensed.
	for (let step = 0, level = .12; level < .9; step++, level += .055) { yield; paths[step % 4 === 3 ? 1 : 0] += isoRings(d.mesh, corners, e.heights, values, level)
		.map(p => thin(p, .003, aspectOf(doc))).filter(p => p.length >= 3).map(p => shoreInk(smoothRing(p))).join(''); }
	return [{ layer: 'cartography', kind: 'contour', path: paths[0]!, clip: true }, ...(paths[1] ? [{ layer: 'cartography', kind: 'contour-index', path: paths[1], clip: true }] : [])];
}

function waterInk(doc: MapDocument, lakes: boolean): PhysicalPath[] { return drainScene(waterInkSteps(doc,lakes)); }
function* waterInkSteps(doc: MapDocument, lakes: boolean): Generator<void,PhysicalPath[]> {
	const outline = outlineOf(doc), aspect = aspectOf(doc), out: PhysicalPath[] = [];
	const areas = doc.layers.filter(l => l.kind === 'water').flatMap(l => l.features).filter(f => f.kind.endsWith('lake') === lakes);
	for (const f of areas) {
		const clipShape = areaPath(f, outline); if (!clipShape) continue;
		let ripples = '';
		// Reuse a compound population clipped by accepted water bands. Open water is quiet;
		// shallows get more short wavelets. This implies no unmodelled lake depth.
		const density = f.kind === 'ocean-deep' ? .1 : f.kind === 'ocean' ? .2 : .45;
		const nx = Math.max(1, Math.min(3000, Math.floor(Math.sqrt(3000 * aspect)))), ny = Math.max(1, Math.floor(3000 / nx));
		for (let y = 0; y < ny; y++) { yield; for (let x = 0; x < nx; x++) {
			const noise = (slot: number) => edgeNoise([x / nx, y / ny], [.317, .917], slot);
			if ((noise(1) + 1) / 2 > density) continue;
			const px = (x + .5 + noise(2) * .4) / nx, py = (y + .5 + noise(3) * .4) / ny;
			if (f.geometry.type !== 'multipolygon' || !f.geometry.polygons.some(p => inside([px, py], p.outer) && !p.holes.some(h => inside([px, py], h)))) continue;
			const r = (.002 + (noise(4) + 1) * .002) / aspect;
			ripples += `M${at([px - r, py])}Q${at([px, py - .001])} ${at([px + r, py])}`;
		}
		}
		if (lakes) {
            const high=doc.scale==='city'?doc.generator.v2?.recipe.extent.heightKm:undefined;
            for (const [kind, width, km] of [['shore-outer', .008, .04], ['shore-inner', .0035, .015], ['shore', .0007, .0025]] as const) out.push({ layer: 'cartography', kind, width:high?km/high:width, path: shoreInk(clipShape), clipShape });
        }
		if (ripples) out.push({ layer: 'cartography', kind: 'ripple', path: ripples, clipShape });
	}
	if (!lakes) {
		const path = shoreInk(regionV2Land(doc));
		// A City's frame is a few kilometres: its shore inks are sized on the ground, a narrow band of shallows and not a share of the frame.
		const high = doc.scale === 'city' ? doc.generator.v2?.recipe.extent.heightKm : undefined;
		if (path) for (const [kind, km] of [['shore-outer', .04], ['shore-inner', .015], ['shore', .0025]] as const) out.push({ layer: 'cartography', kind, path, ...(high ? { width: km / high } : {}) });
	}
	return out;
}

function drainScene(steps:Generator<void,PhysicalPath[]>):PhysicalPath[] {let item;do{item=steps.next();}while(!item.done);return item.value;}
function urbanPaths(doc: MapDocument): PhysicalPath[] { return cityStructureArt(doc); }
/** The `districts` overlay of a City map: each district's ground as one compound path, a faint tint by what the district is for
 * over its stored structural blocks; open spaces are left clear. Derived only while a view shows the overlay. */
function districtPaths(doc: MapDocument): PhysicalPath[] {
	const urban = doc.layers.find(l => l.kind === 'urban')?.urban; if (!urban) return [];
	const held = urbanBlocks(urban), bound = districtBinding(doc), ring = (nodes: readonly number[]) => nodes.map(n => urbanPoint(urban, n));
	const fills = urban.districts.map(() => '');
	held.rings.forEach((nodes, b) => { fills[held.district[b]!] += rawRing(ring(nodes)); });
	return urban.districts.map((district, k) => {
		const accepted = bound.state === 'current' ? bound.districts.find(item => item.id === district.statistical) : undefined, name = district.role[0]!.toUpperCase() + district.role.slice(1);
		return { layer: 'urban', kind: `district-${district.role}`, path: fills[k]!, label: accepted ? `${name} district · about ${accepted.population.toLocaleString()} people` : `${name} district` };
	});
}
export interface PhysicalRun { layer: string; clip: boolean; clipShape?: string; paths: PhysicalPath[]; }
/** Consecutive paths of one layer and clip state mount together, so every authoritative outline of a layer lies beneath all of its shaped copies. */
export function regionV2Runs(paths: readonly PhysicalPath[]): PhysicalRun[] {
	const runs: PhysicalRun[] = [];
	for (const path of paths) { const last = runs[runs.length - 1]; if (last && last.layer === path.layer && last.clip === !!path.clip && last.clipShape === path.clipShape) last.paths.push(path); else runs.push({ layer: path.layer, clip: !!path.clip, clipShape: path.clipShape, paths: [path] }); }
	return runs;
}

/** `kept` is the drawing every copy of the same file text shares; its parts are then this entry's own. The terrain sampler refers to the document and is never shared. */
interface PresentationEntry extends DrawingParts { stamp: string; kept?: KeptDrawing; terrainInk?: ReturnType<typeof terrainInkContext>; }
const drawingParts = (): DrawingParts => ({ entries: new Map(), areas: new Map(), lines: new Map() });
const derived = new WeakMap<MapDocument, PresentationEntry>();
function presentationEntry(doc: MapDocument): PresentationEntry {
	const stamp = presentationStamp(doc); let entry = derived.get(doc);
	if (entry?.stamp !== stamp) { const kept = keptDrawing(doc, stamp); entry = kept ? { stamp, entries: kept.entries, areas: kept.areas, lines: kept.lines, kept } : { stamp, ...drawingParts() }; derived.set(doc, entry); }
	return entry;
}
/** A composition stands on its fragments, and a child's context takes both from here: the oldest composition goes first. */
const FRAGMENT = /^(?:land|relief|contours|rivers|context-areas|(?:water|lake|continent|terrain)-ink(?:-close)?|(?:mountain|forest)-cartography(?::\w+)?)$/u;
function cached(doc: MapDocument, key: string, build: () => PhysicalPath[]): PhysicalPath[] {
	const entry = presentationEntry(doc);
	let paths = entry.entries.get(key); if (!paths) {
		paths = build();
		const landscape = landscapeScale(doc); if (landscape) for (const path of paths) path.landscape = landscape;
		if (entry.entries.size >= 24) entry.entries.delete([...entry.entries.keys()].find(name => !FRAGMENT.test(name)) ?? entry.entries.keys().next().value!);
		entry.entries.set(key, paths); entry.kept?.grown();
	}
	return paths;
}
/** Inspect existing fabric without starting or retaining another preparation. */
export function preparedCityFabricSummary(doc: MapDocument): Readonly<FabricSummary> | null {
	const entry = derived.get(doc);
	return entry?.stamp === presentationStamp(doc) ? entry.entries.get('fabric')?.find(path => path.fabric)?.fabric?.data.summary ?? null : null;
}
function cityFragments(doc:MapDocument,visible:readonly string[],overlays:readonly string[]):[string,(doc:MapDocument)=>Generator<void,PhysicalPath[]>][] {
    const shown=(kind:string)=>doc.layers.some(l=>l.kind===kind&&visible.includes(l.id));
    const fragments:[string,(doc:MapDocument)=>Generator<void,PhysicalPath[]>][]=[];
    // The ground cartography is drawn with the countryside it stands among, unless the view hides it (`ground-cartography-hidden`).
    const art=!overlays.includes('ground-cartography-hidden');
    if(shown('urban'))fragments.push(['urban',cityStructureArtSteps],[art?'countryside:art':'countryside',d=>countrysidePathSteps(d,art)],['fabric',cityFabricPathSteps]);
    if(shown('village'))fragments.push([art?'village:art':'village',d=>villagePathSteps(d,art)]);
    if(shown('terrain'))fragments.push(['terrain-ink',d=>terrainInkSteps(d,false)],['terrain-ink-close',d=>terrainInkSteps(d,true)]);
    if(shown('water'))fragments.push(['water-ink',d=>waterInkSteps(d,false)],['lake-ink',d=>waterInkSteps(d,true)]);
    if(shown('elevation'))fragments.push(['relief',d=>reliefPathSteps(d)]);
    if(overlays.includes('contours'))fragments.push(['contours',contourInkSteps]);
    return fragments;
}
export function cityPresentationReady(doc:MapDocument,visible:readonly string[]=doc.views[0]?.visibleLayers??[],overlays:readonly string[]=doc.views[0]?.overlays??[]):boolean {
    const entry=derived.get(doc);return entry?.stamp===presentationStamp(doc)&&cityFragments(doc,visible,overlays).every(([key])=>entry.entries.has(key));
}
/** Prime existing scene fragments with complete atomic results. No work is
 * started for an inactive consumer; the caller checks visibility and identity
 * at each yield. Readiness checks the actual bounded cache, never a marker that
 * could outlive an evicted fragment. Cancellation publishes no partial paths. */
export async function prepareCityPresentation(doc:MapDocument,checkpoint:()=>Promise<void>,visible:readonly string[]=doc.views[0]?.visibleLayers??[],overlays:readonly string[]=doc.views[0]?.overlays??[],signal?:AbortSignal,progress?:(text:string,completed:number,total:number,batches?:CityFabricProgress)=>void):Promise<void> {
    if(doc.scale!=='city')return;
    const fragments=cityFragments(doc,visible,overlays),held=(key:string)=>{const entry=derived.get(doc);return entry?.stamp===presentationStamp(doc)&&entry.entries.has(key);};
    // The building fabric derives in its own disposable worker alongside the other fragments; it publishes only complete.
    const stop=new AbortController(),abort=()=>stop.abort();
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)stop.abort();
    const check=async()=>{if(stop.signal.aborted)throw new Error('City scene preparation cancelled');await checkpoint();if(stop.signal.aborted)throw new Error('City scene preparation cancelled');};
    const completed=new Set(fragments.filter(([key])=>held(key)).map(([key])=>key));
    const labels:Readonly<Record<string,string>>={urban:'streets and landmarks',village:'village holdings and fields','village:art':'village and its land',countryside:'countryside','countryside:art':'countryside and ground','terrain-ink':'terrain','terrain-ink-close':'terrain detail','water-ink':'water','lake-ink':'lakes',relief:'relief',contours:'contours'};
    let work:CityFabricProgress|undefined;
    const report=(text:string)=>{if(!stop.signal.aborted)progress?.(text,completed.size,fragments.length,work);};
    report(doc.generator.v2?.village ? 'Preparing village map' : 'Preparing city map');
    const fabricStamp=presentationStamp(doc),fabric=fragments.some(([key])=>key==='fabric')&&!held('fabric')?prepareCityFabric(doc,check,stop.signal,batches=>{work=batches;report('Preparing buildings');}):null;
    fabric?.catch(()=>undefined);
    try {
        for(const [key,build]of fragments) {
            if(key==='fabric'||held(key))continue;
            report(`Preparing ${labels[key]??key}`);
            const stamp=presentationStamp(doc),steps=build(doc);
            try {
                let item;do{await check();item=steps.next();}while(!item.done);
                await check();if(stamp!==presentationStamp(doc))throw new Error('City scene changed during preparation');
                cached(doc,key,()=>item.value);
                completed.add(key);report(`Prepared ${labels[key]??key}`);
            } finally { steps.return([]); }
        }
        if(fabric) {
            report('Preparing buildings');
            const value=await fabric;
            await check();if(fabricStamp!==presentationStamp(doc))throw new Error('City scene changed during preparation');
            cached(doc,'fabric',()=>value);
            completed.add('fabric');report('City map ready');
        }
        await check();
    } finally { signal?.removeEventListener('abort',abort);stop.abort(); }
    const stamp=presentationStamp(doc);
    if(derived.get(doc)?.stamp!==stamp)derived.set(doc,{stamp,...drawingParts()});
}
/** The derived coastline, which confines land cover, relief and rivers. Empty before generation. */
export function regionV2Land(doc: MapDocument): string {
	if (doc.generator.v2?.authoredBoundary) return doc.generator.v2.authoredBoundary.polygons.map(p => rawRing(p.outer) + p.holes.map(rawRing).join('')).join('');
	return cached(doc, 'land', () => { const outline = outlineOf(doc);
		return doc.layers.filter(l => l.kind === 'boundary').flatMap(l => l.features).map(f => ({ layer: 'boundary', kind: f.kind, path: areaPath(f, outline) })); }).map(p => p.path).join('');
}
const areaOutlines = new WeakMap<MapDocument, { revision: number; shape: (points: MapPoint[]) => string; around?: { key: string; paths: Map<string, string> } }>();
/** Carry derived paths between unchanged accepted review snapshots after a guarded write. Callers keep the
 * source snapshot unchanged while it is displayed. A reload reuses only the drawing of the same file text (`maps-drawing-cache.ts`).
 * Only document revision, hierarchy, named views and seed/Profile locks may differ; compare all other data exactly, not just
 * layer revisions. Visible layers, overlays and LOD retain their existing per-composition cache keys. */
export function reuseRegionV2Presentation(before: MapDocument, after: MapDocument): boolean {
	const entry = derived.get(before);
	if (!before.generator.v2 || !after.generator.v2 || !entry || entry.stamp !== presentationStamp(before)) return false;
	// Geometry-only edits keep their original derivation cost: do not walk all fields looking for reuse.
	if (sameMapData(before.views, after.views) && sameMapData(before.childMaps, after.childMaps) && before.generator.v2.lockSeed === after.generator.v2.lockSeed && sameMapData(before.generator.v2.settlement?.locked, after.generator.v2.settlement?.locked)
		&& sameMapData([before.generator.v2.village?.locked, before.generator.v2.village?.roll], [after.generator.v2.village?.locked, after.generator.v2.village?.roll])) return false;
	const inputs = (doc: MapDocument) => ({ ...doc, revision: 0, childMaps: [], views: [], generator: { ...doc.generator, v2: { ...doc.generator.v2!, lockSeed: false,
		...(doc.generator.v2!.settlement ? { settlement: { ...doc.generator.v2!.settlement, locked: [] } } : {}),
		...(doc.generator.v2!.village ? { village: { ...doc.generator.v2!.village, locked: [], roll: 0 } } : {}) } } });
	if (!sameMapData(inputs(before), inputs(after))) return false;
	// The accepted file is a new text with a drawing of its own; the lines that follow from links or names are not carried into it.
	const next = presentationEntry(after); for (const [key, paths] of entry.entries) next.entries.set(key, paths); next.kept?.grown();
	// Parent context reads the map's inherited transform, which the comparison above proved equal, and the parent document,
	// which the entry names and every lookup compares again: carried here, it is reused only against that same parent.
	const context = contexts.get(before); if (context) contexts.set(after, context);
	const outline = areaOutlines.get(before);
	if (outline?.revision === (before.layers.find(l => l.kind === 'boundary')?.revision ?? 0)) areaOutlines.set(after, { ...outline });
	return true;
}
/** Parent context of a linked child (the halo): what its parent map shows of the ground beyond the child's footprint, drawn
 * through the link's transform. `paths` and `areas` are the parent's own derived presentation, in the parent's coordinates;
 * `matrix` is the SVG transform that places them in the child's, and `land` the parent's coastline for its clipped paths.
 * `stroke` scales a stroke width given in child map heights to the parent's coordinates beneath that matrix. */
export interface ParentContext { matrix: string; land: string; paths: PhysicalPath[]; areas: string; stroke: number; }
/** Marks a parent draws at its own reading distance (texture, contour and shore ink). Under a child's magnification they
 * would be coarse noise; the context keeps the parent's ground, water, relief shading, rivers and borders. */
const CONTEXT_FINE: ReadonlySet<string> = new Set(['contour', 'contour-index', 'ripple', 'shore', 'shore-inner', 'shore-outer', 'canopy', 'canopy-stand', 'dune', 'reed', 'hill', 'crest', 'ridge', 'footprint']);
/** The parent's own drawing where its child has a refined border: the same paths, bent as that border was, so a coast or a river runs on across it. Cover, coast and
 * shores are drawn again along the bent cell edges; relief, rivers and tones are the parent's finished marks, moved. */
function handedContext(parent: MapDocument, t: ContinuityTransform, visible: readonly string[]): Pick<ParentContext, 'paths' | 'land' | 'areas'> {
	// The ground is kept with the parent's own drawing, and like it carried over a save that changed only bindings or views. The lines of its areas follow from its links, so they are kept for this very file text alone.
	const name = `handed:${JSON.stringify(t)}`, [land, ...paths] = cached(parent, `${name}:${visible.join('|')}`, () => { const made = handedGround(parent, t, visible); return [{ layer: 'boundary', kind: 'handed-land', path: made.land }, ...made.paths]; });
	const { lines, kept } = presentationEntry(parent);
	let areas = lines.get(name); if (areas === undefined) { areas = handedAreas(parent, t); if (lines.size >= 24) lines.delete(lines.keys().next().value!); lines.set(name, areas); kept?.grown(); }
	return { paths, land: land!.path, areas };
}
const handedBox = (parent: MapDocument, t: ContinuityTransform) => { const cell = Math.sqrt(1 / (stage(parent, 'boundary', 'domain')?.mask.length ?? 1)), frame = frameBox(t); return { cell, box: [frame[0] - cell, frame[1] - cell, frame[2] + cell, frame[3] + cell] as const }; };
function handedGround(parent: MapDocument, t: ContinuityTransform, visible: readonly string[]): Pick<ParentContext, 'paths' | 'land'> {
	const bend = bendOf(parent), aspect = aspectOf(parent), { cell, box } = handedBox(parent, t);
	const entry = presentationEntry(parent), own: PresentationEntry = { stamp: entry.stamp, ...drawingParts() }, copy = { ...parent }; regionV2Paths(parent, visible, 1);
	const known = new Map<string, string>(), moved = (d: string): string => {
		if (!/[QC]/u.test(d)) return d; let made = known.get(d); if (made !== undefined) return made;
		const runs = pathPoints(d, cell * Math.sqrt(aspect) / 2, aspect); made = runs ? runs.filter(({ points }) => points.some(p => p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3])).map(({ points, closed }) => `M${points.map(p => at(bend.sketch(p))).join('L')}${closed ? 'Z' : ''}`).join('') : d;
		known.set(d, made); return made;
	};
	const ink = (path: PhysicalPath): PhysicalPath => ({ ...path, path: moved(path.path), ...(path.shaped ? { shaped: moved(path.shaped) } : {}), ...(path.clipShape ? { clipShape: moved(path.clipShape) } : {}) });
	for (const [key, paths] of entry.entries) if (HANDED_INK.test(key)) own.entries.set(key, paths.filter(path => !CONTEXT_FINE.has(path.kind)).map(ink));
	handedOn.set(copy, { bend, box }); derived.set(copy, own);
	// The parent's own border is one of the area lines below, at a width made for this map; its stroke would be magnified with the ground.
	const paths = regionV2Paths(copy, visible, 1).filter(path => !CONTEXT_FINE.has(path.kind) && path.kind !== 'border');
	return { paths, land: regionV2Land(copy) };
}
function handedAreas(parent: MapDocument, t: ContinuityTransform): string {
	const bend = bendOf(parent), { box } = handedBox(parent, t), topology = parent.layers.find(layer => layer.kind === 'subdivisions')?.areas;
	const rings = (polygons: readonly PolygonArea[]) => polygons.map(area => rawRing(area.outer) + area.holes.map(rawRing).join('')).join('');
	return (topology?.administrative ?? []).map(id => { const line = acceptedOutline(parent, id), g = parent.objects.find(object => object.id === id)?.geometry; return line ? rings(line.polygons) : g?.type === 'multipolygon' ? g.polygons.map(area => rawRing(bend.ring(area.outer, HANDED_STEPS, box)) + area.holes.map(hole => rawRing(bend.ring(hole, HANDED_STEPS, box))).join('')).join('') : ''; }).join('');
}
const contexts = new WeakMap<MapDocument, { parent: MapDocument; stamp: string; key: string; value: ParentContext | null }>();
/** The context for `child` beneath `parent`, or null when there is none to show truthfully: the child inherits nothing from
 * this map, has no ground beyond its footprint, is not this area's linked child, or the two maps no longer stand in the
 * recorded transform (the link then needs review, and the margin stays plain until it is synchronized).
 *
 * Derived and never stored: nothing of the parent enters the child document, and the child's own paths are not changed. The
 * transform is the link's own (`inherited.transform`), so beneath a World the parent is measured along the child frame's
 * middle parallel (`linkExtent`), never by the atlas' width. `kinds` are the layer kinds the child's view shows; the
 * parent's layers of those kinds are drawn, so a view hides context with the layer it belongs to.
 *
 * The parent's paths come from its own presentation cache and are derived once per parent document; this result is kept
 * per child and compared against the parent's identity and stamp on every call. */
export function regionV2Context(child: MapDocument, parent: MapDocument | null, kinds: readonly string[]): ParentContext | null {
	const held = child.generator.v2?.inherited; if (!parent || !held) return null;
	const stamp = presentationStamp(parent), key = kinds.join('|'), known = contexts.get(child);
	if (known && known.parent === parent && known.stamp === stamp && known.key === key) return known.value;
	const keep = (value: ParentContext | null) => { contexts.set(child, { parent, stamp, key, value }); return value; };
	const d = stage(child, 'boundary', 'domain'), binding = parent.childMaps.find(item => item.objectId === held.parentObjectId), record = binding?.continuity, t = held.transform;
	if (!d?.outside?.length || !parent.generator.v2 || held.parentMapId !== parent.mapId || binding?.childMapId !== child.mapId || record?.mode !== 'linked' || !sameMapData(record.transform, t)) return keep(null);
	const measured = linkExtent(parent, t); if (!measured || measured[0] !== t.parentKm[0] || measured[1] !== t.parentKm[1]) return keep(null);
	// Areas and places are not physical ground: neighbouring areas are drawn as outlines below, and no parent place is shown as if it were the child's.
	const visible = parent.layers.filter(layer => kinds.includes(layer.kind) && layer.kind !== 'subdivisions' && layer.kind !== 'settlements').map(layer => layer.id);
	const sx = t.parentKm[0] / t.childKm[0], sy = t.parentKm[1] / t.childKm[1], matrix = `matrix(${sx} 0 0 ${sy} ${-t.originKm[0] / t.childKm[0]} ${-t.originKm[1] / t.childKm[1]})`;
	if (held.outline) return keep({ matrix, stroke: 1 / sy, ...handedContext(parent, t, visible) });
	const paths = cached(parent, `context:${visible.join('|')}`, () => regionV2Paths(parent, visible, 1).filter(path => !CONTEXT_FINE.has(path.kind)));
	const areas = cached(parent, 'context-areas', () => { const topology = parent.layers.find(layer => layer.kind === 'subdivisions')?.areas;
		return [{ layer: 'subdivisions', kind: 'context-area', path: (topology?.administrative ?? []).map(id => { const g = parent.objects.find(object => object.id === id)?.geometry; return g ? regionV2AreaPath(parent, g) : ''; }).join('') }]; })[0]!.path;
	return keep({ matrix, land: regionV2Land(parent), paths, areas, stroke: 1 / sy });
}
/** An area object as it is drawn: its authoritative rings shaped by the map's one edge-keyed outline, so the border
 * between two areas, and an area's stretch of coast, is the same curve the cover beside it is drawn with. Derived on
 * demand; the stored MultiPolygon stays the geometry everything else reads. */
export function regionV2AreaPath(doc: MapDocument, geometry: MapGeometry, /** The area, where a map generated around existing child maps draws it with their own borders. */ objectId?: string): string {
	if (geometry.type !== 'multipolygon') return '';
	// Kept only for a stored map's own areas: a proposed border is another geometry and is shaped each time.
	const entry = objectId ? presentationEntry(doc) : undefined, kept = entry?.kept && doc.objects.find(object => object.id === objectId)?.geometry === geometry ? entry.kept : undefined;
	let path = kept?.areas.get(objectId!); if (path === undefined) { path = shapedArea(doc, geometry, objectId); if (kept) { kept.areas.set(objectId!, path); kept.grown(); } }
	return path;
}
function shapedArea(doc: MapDocument, geometry: Extract<MapGeometry, { type: 'multipolygon' }>, objectId?: string): string {
	const revision = doc.layers.find(l => l.kind === 'boundary')?.revision ?? 0; let entry = areaOutlines.get(doc);
	if (entry?.revision !== revision) { entry = { revision, shape: outlineOf(doc, doc.generator.v2?.imported ? areaJunctions(doc) : undefined) }; areaOutlines.set(doc, entry); }
	const shape = entry.shape;
	if (objectId && doc.generator.v2?.protected?.length && areasCurrent(doc)) {
		const key = `${doc.layers.find(l => l.kind === 'subdivisions')?.revision ?? 0}:${doc.generator.v2.protected.map(block => block.projectionHash).join()}`;
		// A border the clipper cannot join is drawn along the cells, as every other area is.
		if (entry.around?.key !== key) { let areas = new Map<string, PolygonArea[]>(); try { areas = drawnAreas(doc, points => pathPoints(shape(points))?.[0]?.points.slice(0, -1) ?? points); } catch { /* Drawn as before. */ } entry.around = { key, paths: new Map([...areas].map(([id, polygons]) => [id, polygons.map(area => rawRing(area.outer) + area.holes.map(rawRing).join('')).join('')])) }; }
		const own = entry.around.paths.get(objectId); if (own) return own;
	} return geometry.polygons.map(p => shape(p.outer) + p.holes.map(shape).join('')).join('');
}
/** A map's inland water among its derived paths: the shaped shores of its lakes (their exact cells lie beneath the cover and are
 * not drawn again), rivers and their banks, in the order they lie. A Region draws them again
 * above the farmland a City projects onto it (`farmlandPaths`), so no field covers them; the sea needs none of this, because that
 * farmland is confined to the Region's land (`regionV2Land`). The sea's depths are no outline of it: they run on beneath the land. */
export function regionV2Water(paths: readonly PhysicalPath[]): PhysicalPath[] { return paths.filter(path => path.layer === 'rivers' || path.kind === 'river-bank' || path.layer === 'water' && !!path.shaped && !path.path && !path.kind.startsWith('ocean')); }
/** Presentation-only shaping, relief and semantic LOD. Everything is sharp vector geometry: an
 * area's authoritative outline fills the exact tiling and its shaped copy, sharing every noisy
 * edge with its neighbours, is painted above it. One path per semantic kind (rivers per
 * class and width), so the taxonomy, never the simulation resolution, bounds the DOM count.
 * Paint order: sea, ocean depth, land (only when cover does not hide it), land cover, relief,
 * climate tint, rivers, lakes, ridges. `overlays` are a view's presentation overlays (`MAP_OVERLAYS`). */
export function regionV2Paths(doc: MapDocument, visible: readonly string[], zoom: number, overlays: readonly string[] = []): PhysicalPath[] {
	// Which areas a view shows is drawn by the view itself; it never changes the physical presentation or its cache key.
	if (overlays.some(overlay => (AREA_VISIBILITY_OVERLAYS as readonly string[]).includes(overlay))) overlays = overlays.filter(overlay => !(AREA_VISIBILITY_OVERLAYS as readonly string[]).includes(overlay));
	return cached(doc, `${visible.join('|')}:${overlays.join('|')}:${zoom >= 2}`, () => {
		// A World is drawn as a Continent is: from its generated terrain, with the structure a range has at that scale and no closer population of marks.
		const outline = outlineOf(doc), exact = handedOn.has(doc) ? outline : rawRing, out: PhysicalPath[][] = Array.from({ length: 12 }, () => []), continental = doc.generator.v2?.recipe.scale === 'continent' || doc.generator.v2?.recipe.scale === 'world';
		// Cover generated on this land outline hides it completely; land painted beneath would only bleed its colour along the coast.
		const boundary = doc.layers.find(l => l.kind === 'boundary'), terrain = doc.layers.find(l => l.kind === 'terrain');
		const covered = !!boundary && !!terrain && visible.includes(terrain.id) && terrain.dependsOn.some(ref => ref.layerId === boundary.id && ref.revision === boundary.revision);
		const named = (layer: string, kind: string, rest: Partial<PhysicalPath> & { path: string }): PhysicalPath => ({ layer, kind, label: regionV2Label(kind), ...rest });
		let shoreline = -1, waterline = -1;
		for (const layer of doc.layers) {
			if (!visible.includes(layer.id)) continue;
			const areas = layer.features.filter(f => f.geometry.type === 'multipolygon');
			if (layer.kind === 'boundary') {
				// A linked child: the parent's other land is not this map's ground. It is plain paper above the sea and its ink, meeting
				// this map's land on the same shaped edge. A border that still runs along the parent's cells (contract 1) is drawn over everything as a
				// fine line, because this map's own edge cannot follow it; a refined one is this map's edge, and is drawn as a border is.
				const d = layer.simulation?.kind === 'domain' ? layer.simulation : undefined, held = doc.generator.v2?.inherited;
				if (d?.outside?.length) { const beyond = new Set(d.outside); out[2]!.push({ layer: 'boundary', kind: 'outside', label: 'Outside this map’s area', path: cellUnion(meshCorners(d.mesh), i => beyond.has(i), outline) }); }
				if (doc.generator.v2?.authoredBoundary) out[11]!.push({ layer: 'boundary', kind: 'footprint', path: regionV2Land(doc) });
				if (held && !held.outline) out[11]!.push({ layer: 'boundary', kind: 'footprint', path: held.footprint.map(area => rawRing(area.outer) + area.holes.map(rawRing).join('')).join('') });
				if (!covered) out[2]!.push(...areas.map(f => named('boundary', f.kind, { path: areaPath(f, outline) })));
				// A Country is drawn with its border: the outline of its land, on the curve its coast and its neighbours' ground share.
				if (doc.generator.v2?.recipe.scale === 'country' || doc.scale === 'region' && (!held || held.outline) && d?.outside?.length) out[11]!.push(...areas.map(f => ({ layer: 'boundary', kind: 'border', path: areaPath(f, outline) })));
				// A Continent is its coast; only where it ends on another's land is that a border.
				else if (held?.outline && d?.outside?.length && doc.scale === 'continent') { const beyond = new Set(d.outside), clipShape = cellUnion(meshCorners(d.mesh), i => beyond.has(i), outline); out[11]!.push(...areas.map(f => ({ layer: 'boundary', kind: 'border', path: areaPath(f, outline), clipShape }))); }
			}
			else if (layer.kind === 'water') {
				const ocean = areas.filter(f => f.kind.startsWith('ocean'));
				if (ocean.length) out[0]!.push(named('water', 'sea', { path: 'M0,0L1,0L1,1L0,1Z' }));
				out[1]!.push(...ocean.map(f => named('water', f.kind, { path: areaPath(f, exact), shaped: areaPath(f, outline) })));
				// A lake fills its exact cells beneath the cover and its shaped shore above it, so neither a gap nor a straight cell edge shows.
				const lakes = areas.filter(f => !f.kind.startsWith('ocean'));
				out[1]!.push(...lakes.map(f => named('water', f.kind, { path: areaPath(f, exact) }))); out[7]!.push(...lakes.map(f => named('water', f.kind, { path: '', shaped: areaPath(f, outline) })));
				out[1]!.push(...cached(doc, 'water-ink', () => waterInk(doc, false))); out[8]!.push(...cached(doc, 'lake-ink', () => waterInk(doc, true)));
			} else if (layer.kind === 'terrain') {
				out[3]!.push(...areas.map(f => named('terrain', f.kind, { path: areaPath(f, exact), shaped: areaPath(f, outline), clip: true })));
				// A Continent has its own generalised symbols and no closer population of local marks.
				if (continental) out[5]!.push(...cached(doc, 'continent-ink', () => continentInk(doc)));
				// A City's or a Village's ground cartography covers its whole frame, so the terrain's own glyphs are left out where it is drawn. Hidden, a
				// map is what it was before it had one: the glyphs, for a Village without the reeds.
				else { const village = !!doc.generator.v2?.village, kind = village ? 'village' : 'urban';
					const drawn = doc.scale === 'city' && !overlays.includes('ground-cartography-hidden') && doc.layers.some(l => l.kind === kind && visible.includes(l.id)) && (village ? cached(doc, 'village:art', () => villagePaths(doc, true)) : cached(doc, 'countryside:art', () => countrysidePaths(doc, true))).some(p => p.ground);
					// A City's forest ground is grass beneath its trees, so a wood is its trees and never the outline of its terrain.
					if (drawn && !village) out[3]!.push(...areas.filter(f => REGION_V2_TERRAIN[f.kind]?.family === 'forest').map(f => ({ layer: 'urban', kind: 'ground-clearing', path: areaPath(f, outline), clip: true })));
					const glyphs = (paths: PhysicalPath[]) => drawn ? paths.filter(p => !TERRAIN_GLYPHS.has(p.kind)) : village ? paths.filter(p => p.kind !== 'reed') : paths;
					out[5]!.push(...glyphs(cached(doc, 'terrain-ink', () => terrainInk(doc, false))));
					if (zoom >= 2) out[5]!.push(...glyphs(cached(doc, 'terrain-ink-close', () => terrainInk(doc, true)))); }
			}
			else if (layer.kind === 'elevation') {
				out[4]!.push(...cached(doc, 'relief', () => reliefPaths(doc, continental)));
			} else if (layer.kind === 'climate') out[5]!.push(...areas.map(f => named('climate', f.kind, { path: areaPath(f, outline), clip: true })));
			else if (layer.kind === 'rivers') { const rivers = cached(doc, 'rivers', () => riverPaths(doc, layer.features));
				const town = doc.scale === 'city' && !doc.generator.v2?.village && !!doc.generator.v2, px = 1 / (1000 * (doc.generator.v2?.recipe.extent.heightKm ?? 1));
				if (town) for (const p of rivers) out[6]!.push({ layer: 'cartography', kind: 'brook-bank', path: p.path, width: p.width! + 3 * px, clip: true });
				if (town) for (const p of rivers) out[6]!.push({ layer: 'cartography', kind: 'brook-edge', path: p.path, width: p.width! + .9 * px, clip: true });
				out[6]!.push(...town ? [] : rivers.map(p => ({ layer: 'cartography', kind: 'river-bank', path: p.path, width: p.width! + .0014, clip: true })), ...rivers);
				// Every reach's shallows before any deep water, so a wider reach is not capped by its edge where a narrower one runs into it.
				if (town) { const small = rivers.filter(p => p.width! < 28 * px); for (const [kind, share] of [['river-shallow', 1], ['river-deep', .7]] as const) for (const p of small) out[6]!.push({ layer: 'cartography', kind, path: p.path, width: p.width! * share, clip: true }); }
				// On a City a river of some width has its shallows along both banks and deeper water down its middle: two more strokes of the
				// one stored course, above it and never a hit target.
				const high = doc.scale === 'city' ? doc.generator.v2?.recipe.extent.heightKm : undefined, shallows = high ? .008 / high : 0;
				if (shallows) for (const p of rivers) if (p.width! > shallows * 3.5) out[6]!.push({ layer: 'cartography', kind: 'river-shallow', path: p.path, width: p.width!, clip: true }, { layer: 'cartography', kind: 'river-deep', path: p.path, width: p.width! - shallows * 1.5, clip: true });
			}
			// A City: its streets and districts above its ground and water, and its municipal boundary as a line around them. The boundary is
			// drawn rounded; the stored outline, which follows the blocks, stays the geometry everything else reads.
			// The countryside lies beneath the City it surrounds and is shown and hidden with it. The district tint is an overlay of the
			// view: it lies on the built-up ground, which is the City's first path, and beneath everything built on it.
			else if (layer.kind === 'urban') { const urban = cached(doc, 'urban', () => urbanPaths(doc)), tint = overlays.includes('districts') ? cached(doc, 'urban-districts', () => districtPaths(doc)) : [];
				// Walls and towers lie above the building fabric: a block's own ground (a plain wall runs through the strip between
				// its lanes) would otherwise paint over the wall at building detail. Plots keep clear of every wall course.
				const base = cached(doc, 'urban-base', () => urban.filter(p => CITY_BASE_KINDS.has(p.kind))), walls = cached(doc, 'urban-defences', () => urban.filter(p => DEFENCE_KINDS.has(p.kind))), ground = cached(doc, 'urban-ground', () => urban.filter(p => !CITY_BASE_KINDS.has(p.kind) && !DEFENCE_KINDS.has(p.kind)));
				// At a distant reading the principal ways are drawn again above the fabric, on the same path data and unlabelled, so
				// the City's main routes read through the mass of its roofs; closer, the fabric stands clear of them anyway.
				const high = doc.generator.v2?.recipe.extent.heightKm ?? 1, principal = cached(doc, 'urban-principal', () => ground.filter(p => /^structure-(casing-)?(main|road)$/u.test(p.kind) || p.kind === 'structure-bridge').map(p => ({ layer: p.layer, kind: p.kind, path: p.path, ...(p.width ? { width: p.width } : {}), ...(p.surface ? { surface: p.surface } : {}), range: [0, FABRIC_FAR_PX * high * 1000] as [number, number] })));
				// The land lies beneath the water that runs through it: fields, grass and the town's worn verges first, then the rivers and lakes (a wall or lane at a lake's
				// edge stands on ground of its own),
				// then what stands on the banks (crowns, reeds) and everything built.
				const land = overlays.includes('ground-cartography-hidden') ? cached(doc, 'countryside', () => countrysidePaths(doc)) : cached(doc, 'countryside:art', () => countrysidePaths(doc, true)), grown = (p: PhysicalPath) => p.ground?.part === 'fine' || p.ground?.part === 'mass' || !!p.fabric || /^(?:ford|farm|hamlet)$/u.test(p.kind);
				out[9]!.push(...land.filter(p => !grown(p)), ...base.filter(p => p.kind === 'structure-verge-worn')); shoreline = out[9]!.length; out[9]!.push(...tint, ...base.filter(p => p.kind !== 'structure-verge-worn')); waterline = out[9]!.length;
				out[9]!.push(...land.filter(grown), ...ground, ...cached(doc, 'fabric', () => drainScene(cityFabricPathSteps(doc))), ...walls, ...principal); }
			// A Village: its fields and commons above the ground's cover and ink and beneath its rivers and lakes; its holdings, ways
			// and buildings above the water, where a way crosses a stream by its ford or the Region's bridge.
			else if (layer.kind === 'village') { const art = !overlays.includes('ground-cartography-hidden'), key = art ? ':art' : '', all = cached(doc, `village${key}`, () => villagePaths(doc, art));
				out[5]!.push(...cached(doc, `village-land${key}`, () => all.filter(p => VILLAGE_LAND.has(p.kind)))); out[9]!.push(...cached(doc, `village-built${key}`, () => all.filter(p => !VILLAGE_LAND.has(p.kind)))); }
			else if (layer.kind === 'municipal' && layer.municipal?.boundary.length) { const path = layer.municipal.boundary.map(area => smoothRing(area.outer) + area.holes.map(smoothRing).join('')).join(''), high = doc.scale === 'city' ? doc.generator.v2?.recipe.extent.heightKm : undefined;
				// On a City the boundary's close reading is a kind of its own on the same path data, which a cartographic style may leave to
				// the worn ground at the edge of the town (`styles.css`).
				if (high) out[10]!.push({ layer: 'municipal', kind: 'area', label: 'Municipal boundary', path, range: [0, MUNICIPAL_NEAR_PX * high * 1000] }, { layer: 'municipal', kind: 'area-near', label: 'Municipal boundary', path, range: [MUNICIPAL_NEAR_PX * high * 1000, Infinity] });
				else out[10]!.push({ layer: 'municipal', kind: 'area', label: 'Municipal boundary', path }); }
		}
		// Mountains lie beneath the canopy, so trees can stand on their lower slopes where the two meet.
		if (overlays.includes('mountain-cartography')) out[5]!.push(...cached(doc, 'mountain-cartography', () => mountainCartographyPaths(doc, () => {
			const entry = presentationEntry(doc); entry.terrainInk ??= terrainInkContext(doc); const context = entry.terrainInk;
			if (!context) return null;
			return p => { const value = context.sample(p); if (!value) return null; const label = context.labels[value.cell]!;
				return { height: value.values[0]!, moisture: value.values[1]!, temperature: value.values[2]!, rock: REGION_V2_TERRAIN[label]?.family === 'mountain' || label === 'glacier' }; };
		})));
		if (overlays.includes('forest-cartography')) out[5]!.push(...cached(doc, `forest-cartography:${zoom >= 2}`, () => forestCartographyPaths(doc, zoom >= 2, () => {
			const entry = presentationEntry(doc); entry.terrainInk ??= terrainInkContext(doc); const context = entry.terrainInk;
			if (!context) return null;
			return p => { const value = context.sample(p); if (!value) return null; const i = value.cell;
				return { moisture: context.c.moisture[i]!, temperature: context.c.temperature[i]!, vegetation: context.vegetation?.[i] ?? .6, slope: Math.hypot(value.values[4]!, value.values[5]!), kind: context.labels[i]! }; };
		})));
		// Elevation linework is an overlay of its own: contour lines, and the range spines at close zoom, read the
		// elevation layer whether or not its shading is shown.
		const elevation = overlays.includes('contours') ? doc.layers.find(l => l.kind === 'elevation') : undefined;
		if (elevation) {
			out[4]!.push(...cached(doc, 'contours', () => contourInk(doc)));
			if (zoom >= 2) { const ridges = elevation.features.filter(f => f.kind === 'ridge' && f.geometry.type === 'polyline').map(f => f.geometry.type === 'polyline' ? `M${f.geometry.points.map(at).join('L')}` : '').join('');
				if (ridges) out[9]!.push(named('elevation', 'ridge', { path: ridges })); }
		}
		if (waterline >= 0) { const [rivers, lakes, ink] = out.splice(6, 3, [], [], []); out[9]!.splice(waterline, 0, ...rivers!); out[9]!.splice(shoreline, 0, ...lakes!, ...ink!); }
		if (worldAtlas(doc) && boundary && visible.includes(boundary.id)) out[11]!.push({ layer: 'cartography', kind: 'equator', path: 'M0,0.5L1,0.5' });
		return out.flat();
	});
}
