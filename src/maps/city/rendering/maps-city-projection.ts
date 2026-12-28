import type { MapDocument, MapPoint } from '../../maps-model';
import { municipalArea, urbanGeometry, urbanPoint, type UrbanGeometryV3 } from '../maps-city';
import type { Km } from '../generation/maps-city-blocks';
import { areaOf, axis, bands, clip, closes, drawn, fieldSeed, fieldStem, fieldStrip, furlongLattice, furlongSpacing, jitterSite, jitterStep, middle, standBack, type Piece } from '../generation/maps-city-fields';
import { urbanMeshNow } from '../generation/maps-city-mesh';
import { CITY_INSTITUTIONS, type CityInstitution, type CityTheme } from '../maps-city-profile';
import { digest, toParent } from '../../landscape/maps-continuity';
import { signedArea, type PolygonArea } from '../../landscape/maps-v2-mesh';
import { validAreas } from '../../landscape/maps-v2-validation';
import { morphologyOf, morphologyRings, type ProjectedMorphology } from './maps-city-morphology';
import { cityDryLandAreas, cityLandAreas, featureAreas, onCityLand } from '../generation/maps-city-shores';
import { isVillageProjection, validateVillageProjection, villageProjection } from '../../village/maps-village-projection';
import { isVillageMap } from '../../village/maps-village';

/** What a Region shows of a City that has a map of its own (Stage 4; version 2 in Stage 4.5 Batch H): the City's municipal
 * boundary, its built-up ground, its main streets and the longer of its other streets, its walls, a few significant
 * structures and the farmland around it, simplified and stated in the **Region map's own coordinates**, so the Region draws
 * it without reading the City map and a later change of the City's frame replaces it without touching the Region's geography.
 *
 * It is held on the Region's existing binding of that City (`ChildMapBinding.projection`), beside the continuity record,
 * and found only through that binding: by the City's stable identity, never by a title. It is derived from the accepted
 * City map and is no authority: nothing generates from it, it claims no cell and no area of the Region, it is no object,
 * and the City map stays the one place its geometry is decided. It is bounded whatever the City's size (`PROJECTION_BYTES`).
 *
 * **Farmland** is the City's own stored land use, not a second estimate of it: one use and field system for every furlong
 * of the lattice the City's countryside is laid on, with the place of each furlong's site (`ProjectedFarmland`). A Region
 * lays the same furlongs from that and cuts them into fields at its own scale (`farmlandPaths`).
 *
 * `hash` identifies exactly what is projected. The compact morphology is derived from connected real blocks; it holds
 * generalised architectural masses and public reservations, never individual buildings or a second City model. */
export interface CityProjection {
	version: 2; hash: string; municipal: PolygonArea[]; builtUp: PolygonArea[];
	/** Accepted Region roads inside the City and its main streets, most important first. */ streets: MapPoint[][];
	/** The longest runs of its other streets: more of the skeleton, drawn finer. */ secondary: MapPoint[][];
	/** A closed wall ends on the point it begins with; the ground inside one is the walled core. */ walls: MapPoint[][];
	landmarks: { id: string; kind: CityInstitution; point: MapPoint }[];
	/** Null for a City whose layer holds no zones of this frame's lattice, or none that are farmed. */ farmland: ProjectedFarmland | null;
	/** Generalised unions of actual street-facing blocks and public reservations, quantised in a local frame. */
	morphology?: ProjectedMorphology;
}
/** The land use around a City as its Region holds it. `frame` is the City map's frame in the Region's coordinates and `km` its
 * size, from which the furlong lattice follows (`furlongSpacing`: columns and rows are not stored). `cells` is two characters
 * a furlong, row by row: twelve bits of `CODE`, that is what the furlong is used for (`FARMED`, 0 for ground that is not
 * farmed) and where its site was drawn within its square of the lattice, in sixteen steps each way. `hamlets` and `farms`
 * are the stored rural sites, four characters each: a place in the frame in 4,096 steps each way. */
export interface ProjectedFarmland { frame: [number, number, number, number]; km: [number, number]; cells: string; hamlets: string; farms: string; }
/** What a farmed furlong is drawn as, by its number in `cells`: its use, and for arable its field system and, in open
 * fields, the course of the rotation it is in. They are the kinds the City map draws the same furlong with. */
export const FARMED = ['', 'garden', 'field', 'field-2', 'fallow', 'close', 'irrigated', 'terrace', 'meadow', 'pasture'] as const;
/** Retain the original 12 KB structural budget. The owner-approved morphology extension has a 36 KB total ceiling (raised from 32 KB, 2026-11-14);
 * it never buys space by dropping the original geography, roads or farmland. */
export const PROJECTION_TARGET_BYTES = 12 * 1024;
export const PROJECTION_BYTES = 36 * 1024;
const MOST = { parts: 4, outline: 64, built: 8, footprint: 88, holes: 12, hole: 20, streets: 24, street: 18, secondary: 16, run: 8, walls: 4, wall: 56, landmarks: 8, furlongs: 1024, hamlets: 24, farms: 40 } as const;
// The same total municipal point budget can be concentrated on a complicated
// bank instead of forcing every component into an identical 64-point outline.
const COMPLEX_OUTLINE = 128, MUNICIPAL_POINTS = MOST.parts * MOST.outline;
const HASH = /^cp2-[0-9a-f]{16}$/u, LANDMARK = /^urban-[a-z]+-[1-9]\d*$/u, CODE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', CODED = /^[A-Za-z0-9_-]*$/u;
/** Which significant structures a Region shows first. */
const NOTABLE: readonly CityInstitution[] = ['stronghold', 'hall', 'temple', 'market', 'monastery', 'dock', 'barracks'];
const twelve = (value: number): string => CODE[value >> 6 & 63]! + CODE[value & 63]!, read = (text: string, at: number): number => CODE.indexOf(text[at]!) * 64 + CODE.indexOf(text[at + 1]!);
/** A line with every point left out that lies nearer than `tolerance` to the line through its neighbours that stay. */
function thinned(points: readonly Km[], tolerance: number, chord?: (from: number, to: number) => boolean): Km[] {
	const keep = new Uint8Array(points.length), spans: [number, number][] = [[0, points.length - 1]]; keep[0] = keep[points.length - 1] = 1;
	while (spans.length) {
		const [from, to] = spans.pop()!, a = points[from]!, b = points[to]!, dx = b[0] - a[0], dy = b[1] - a[1], long = dx * dx + dy * dy; let far = -1, most = chord ? -1 : tolerance;
		for (let i = from + 1; i < to; i++) { const p = points[i]!, t = long ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / long)) : 0, d = Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); if (d > most) { most = d; far = i; } }
		if (far > 0 && (most > tolerance || chord && !chord(from, to))) { keep[far] = 1; spans.push([from, far], [far, to]); }
	}
	return points.filter((_, i) => keep[i]);
}
/** A ring thinned as two lines between its first point and the point farthest from it. */
function thinnedRing(ring: readonly Km[], tolerance: number, chord?: (from: number, to: number) => boolean): Km[] {
	let far = 0, most = -1; ring.forEach((p, i) => { const d = Math.hypot(p[0] - ring[0]![0], p[1] - ring[0]![1]); if (d > most) { most = d; far = i; } });
	if (far === 0) return [...ring];
	return [...thinned(ring.slice(0, far + 1), tolerance, chord).slice(0, -1), ...thinned([...ring.slice(far), ring[0]!], tolerance, chord ? (from, to) => chord(from + far, to + far) : undefined).slice(0, -1)];
}

/** Keep simplification chords clear of the other original contour runs. This
 * bounded fallback handles close river-separated development without coarsening
 * one bank through its neighbour. The final projection still proves complete
 * polygon topology and uses exactly the existing point and byte limits. */
function contourThinner(source: readonly PolygonArea[], W: number, H: number): (ring: readonly MapPoint[], tolerance: number) => Km[] {
	type Edge = { a: Km; b: Km; ring: readonly MapPoint[]; k: number };
	const points = new Map<readonly MapPoint[], Km[]>(), buckets = new Map<string, Edge[]>(), pitch = Math.max(W, H) / 64;
	const visit = (a: Km, b: Km, fn: (key: string) => void): void => {
		for (let y = Math.floor(Math.min(a[1], b[1]) / pitch); y <= Math.floor(Math.max(a[1], b[1]) / pitch); y++) for (let x = Math.floor(Math.min(a[0], b[0]) / pitch); x <= Math.floor(Math.max(a[0], b[0]) / pitch); x++) fn(`${x},${y}`);
	};
	for (const area of source) for (const ring of [area.outer, ...area.holes]) {
		const physical = ring.map((p): Km => [p[0] * W, p[1] * H]); points.set(ring, physical);
		physical.forEach((a, k) => { const edge: Edge = { a, b: physical[(k + 1) % physical.length]!, ring, k };
			visit(a, edge.b, key => { const list = buckets.get(key); if (list) list.push(edge); else buckets.set(key, [edge]); }); });
	}
	const same = (a: Km, b: Km): boolean => a[0] === b[0] && a[1] === b[1], cross = (a: Km, b: Km, p: Km): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
	const caches = new Map<readonly MapPoint[], Map<number, boolean>>();
	return (ring, tolerance) => {
		const physical = points.get(ring)!; let cache = caches.get(ring); if (!cache) { cache = new Map(); caches.set(ring, cache); }
		return thinnedRing(physical, tolerance, (from, to) => {
			const key = from * (ring.length + 1) + to, held = cache.get(key); if (held !== undefined) return held;
			const a = physical[from % ring.length]!, b = physical[to % ring.length]!, near = new Set<Edge>();
			visit(a, b, key => { for (const edge of buckets.get(key) ?? []) near.add(edge); });
			const clear = ![...near].some(e => {
				if (e.ring === ring && e.k >= from && e.k < to || same(e.a, a) || same(e.b, a) || same(e.a, b) || same(e.b, b)) return false;
				return cross(a, b, e.a) * cross(a, b, e.b) < 0 && cross(e.a, e.b, a) * cross(e.a, e.b, b) < 0;
			});
			cache.set(key, clear); return clear;
		});
	};
}
type Body = Omit<CityProjection, 'version' | 'hash'>;
const content = (p: Body) => JSON.stringify([p.municipal.map(a => [a.outer, a.holes]), p.builtUp.map(a => [a.outer, a.holes]), p.streets, p.secondary, p.walls, p.landmarks.map(l => [l.id, l.kind, l.point]), p.farmland ? [p.farmland.frame, p.farmland.km, p.farmland.cells, p.farmland.hamlets, p.farmland.farms] : null, ...p.morphology ? [[p.morphology.frame, p.morphology.shapes, p.morphology.roof]] : []]);
const stored = (body: Body): CityProjection => ({ version: 2, hash: `cp2-${digest(content(body))}`, ...body });
/** The City's stored land use as its Region holds it, or null where the layer has none for this frame's lattice. Read from the
 * layer alone: the zones it stores, the key its lattice follows from and its rural sites. The ground is not asked. */
function farmlandOf(urban: UrbanGeometryV3, key: string, W: number, H: number, frame: [number, number, number, number]): ProjectedFarmland | null {
	const { spacing, cols, rows, sx, sy } = furlongLattice(key, W, H), held = urban.countryside, count = cols * rows;
	if (held.cols !== cols || held.rows !== rows || held.use.length !== count || held.system.length !== count || count > MOST.furlongs) return null;
	const stem = fieldStem(key); let cells = '', farmed = 0;
	for (let k = 0; k < count; k++) {
		const use = held.use[k]!, system = held.system[k]!, kind = use === 2 ? 1 : use === 3 ? system === 0 ? 2 + fieldSeed(stem, k) % 3 : system === 1 ? 5 : system === 2 ? 6 : 7 : use === 4 ? 8 : use === 5 ? 9 : 0; if (kind) farmed++;
		cells += twelve(kind << 8 | jitterStep(sx[k]!, spacing, k % cols) << 4 | jitterStep(sy[k]!, spacing, Math.floor(k / cols)));
	}
	const place = (sites: readonly { node: number }[], most: number) => sites.slice(0, most).map(site => twelve(Math.round(Math.max(0, Math.min(1, urban.points[site.node * 2]!)) * 4095)) + twelve(Math.round(Math.max(0, Math.min(1, urban.points[site.node * 2 + 1]!)) * 4095))).join('');
	return farmed ? { frame, km: [W, H], cells, hamlets: place(urban.hamlets, MOST.hamlets), farms: place(urban.farmsteads, MOST.farms) } : null;
}
/** The runs of a City's ordinary streets between their junctions, as paths of points: its stored pairs joined end to end. */
function runs(pairs: readonly number[]): { nodes: number[] }[] {
	const beside = new Map<number, number[]>(), link = (a: number, b: number) => { const list = beside.get(a); if (list) list.push(b); else beside.set(a, [b]); };
	for (let i = 0; i + 1 < pairs.length; i += 2) { link(pairs[i]!, pairs[i + 1]!); link(pairs[i + 1]!, pairs[i]!); }
	const K = 1 + Math.max(0, ...beside.keys()), walked = new Set<number>(), out: { nodes: number[] }[] = [];
	for (const start of [...beside.keys()].sort((a, b) => a - b)) { if (beside.get(start)!.length === 2) continue;
		for (const first of beside.get(start)!) { if (walked.has(start * K + first)) continue; const nodes = [start, first]; walked.add(start * K + first); walked.add(first * K + start);
			for (let from = start, at = first; beside.get(at)!.length === 2;) { const list = beside.get(at)!, next = list[0] === from ? list[1]! : list[0]!; if (walked.has(at * K + next)) break; walked.add(at * K + next); walked.add(next * K + at); nodes.push(next); from = at; at = next; }
			out.push({ nodes }); } }
	return out;
}
/** The projection of an accepted City map onto the Region it is linked to, or null for a map that has none: one that is
 * not a City, is detached from its Region, or has no streets and municipal boundary yet. A pure function of the City
 * map's urban/municipal geometry, frame/link and compact accepted palette/density inputs. It never derives buildings. */
export function cityProjection(child: MapDocument): CityProjection | null {
	const t = child.generator.v2?.inherited?.transform, urban = urbanGeometry(child), area = municipalArea(child);
	if (child.scale !== 'city' || !t || !urban || !area?.boundary.length) return null;
	const W = t.childKm[0], H = t.childKm[1], km = (p: Readonly<MapPoint>): Km => [p[0] * W, p[1] * H], sizeOf = (ring: readonly Km[]) => Math.abs(signedArea(ring as MapPoint[]));
	// Into the Region's coordinates at the precision it stores, without two points that became one.
	const onParent = (p: readonly [number, number]): MapPoint => toParent(t, [p[0], p[1]]).map(v => Math.round(Math.max(0, Math.min(1, v)) * 1e6) / 1e6) as MapPoint;
	const placed = (points: readonly Km[], closed: boolean): MapPoint[] => {
		const out: MapPoint[] = [];
		for (const p of points) { const q = onParent([p[0] / W, p[1] / H]); if (!out.length || out[out.length - 1]![0] !== q[0] || out[out.length - 1]![1] !== q[1]) out.push(q); }
		if (closed && out.length > 1 && out[0]![0] === out[out.length - 1]![0] && out[0]![1] === out[out.length - 1]![1]) out.pop();
		return out;
	};
	const built = urban.builtUp.reduce((sum, part) => sum + sizeOf(part.outer.map(km)), 0), fine = Math.max(.003, .012 * Math.sqrt(built));
	const ringOf = (ring: readonly MapPoint[], most: number, tolerance: number, thin?: (ring: readonly MapPoint[], tolerance: number) => Km[]): MapPoint[] => { let out = ring.map(km); for (let step = tolerance; out.length > most && step < 1e3; step *= 1.5) out = thin ? thin(ring, step) : thinnedRing(ring.map(km), step); return thin && out.length > most ? [] : placed(out.length > most ? out.slice(0, most) : out, true); };
    const physicalHoldings=urban.components?cityDryLandAreas(child):[],water=cityLandAreas(child.layers.find(l=>l.kind==='water')?.features.filter(f=>['lake','salt-lake'].includes(f.kind))??[]);
    const required=(source:readonly PolygonArea[])=>new Set(urban.components?.map(c=>{
        const candidates=source.filter(a=>a.outer.some(p=>onCityLand(p,[physicalHoldings[c.land]!]))).sort((a,b)=>sizeOf(b.outer.map(km))-sizeOf(a.outer.map(km)));
        if(!candidates[0])throw new Error('City projection has no footprint for a separated developed holding.');return candidates[0];
    })??[]);
    const wetHole=(h:MapPoint[])=>water.some(a=>a.outer.some(p=>onCityLand(p,[{outer:h,holes:[]}])));
	// Below the Region's resolution: a part smaller than a square twice the simplification tolerance on a side cannot be
	// drawn as a polygon there (a terminal site at a roadside lane's end, a small detached cluster). Like parts beyond the
	// part limit it is not projected; a required separated holding always is.
	const below = (part: PolygonArea): boolean => sizeOf(part.outer.map(km)) < (2 * fine) ** 2;
	const areas = (all: readonly PolygonArea[], parts: number, most: number, holes: number, constrained = false): PolygonArea[] => {
        const held = required(all), source = all.filter(part => held.has(part) || !below(part)), keep=required(source);
		const ordered = source.map(part => ({ part, size: sizeOf(part.outer.map(km)) })).sort((a, b) => Number(keep.has(b.part))-Number(keep.has(a.part))||b.size-a.size).slice(0, parts);
		const thin = constrained ? contourThinner(ordered.map(({ part }) => part), W, H) : undefined;
		// A simplified outline can cross itself or its neighbour; a coarser one cannot for long, and the largest part alone never does.
		for (let tolerance = fine; tolerance < fine * 40; tolerance *= 2) {
			const out = ordered.map(({ part, size }) => ({ outer: ringOf(part.outer, most, tolerance, thin), holes: part.holes.filter(hole => wetHole(hole)||sizeOf(hole.map(km)) >= .04 * size).sort((a,b)=>Number(wetHole(b))-Number(wetHole(a))).slice(0, holes).map(hole => ringOf(hole, MOST.hole, tolerance, thin)).filter(hole => thin || hole.length >= 3) })).filter(item => item.outer.length >= 3);
			if ((water.length || urban.components) && out.length !== ordered.length) continue;
			if (most === COMPLEX_OUTLINE && out.reduce((sum, a) => sum + a.outer.length, 0) > MUNICIPAL_POINTS) continue;
			if (out.length && validAreas(out)) return out;
			const plain = out.map(item => ({ outer: item.outer, holes: [] as MapPoint[][] })); if (!water.length && plain.length && validAreas(plain)) return plain;
			if (!water.length && !urban.components && plain.length && validAreas([plain[0]!])) return [plain[0]!];
		}
		return [];
	};
	// The parts of the built-up ground stay parts: where a river or an arm of the sea divides the City, the water shows between them.
	let municipal = areas(area.boundary, MOST.parts, MOST.outline, 0);
	if (!municipal.length && (water.length || urban.components)) municipal = areas(area.boundary, MOST.parts, COMPLEX_OUTLINE, 0);
	if (!municipal.length && (water.length || urban.components)) municipal = areas(area.boundary, MOST.parts, COMPLEX_OUTLINE, 0, true);
	let builtUp = areas(urban.builtUp, MOST.built, MOST.footprint, water.length?MOST.holes:3);
	if (!builtUp.length && (water.length || urban.components)) builtUp = areas(urban.builtUp, MOST.built, MOST.footprint, water.length?MOST.holes:3, true);
    if((water.length||urban.components)&&(!municipal.length||!builtUp.length))throw new Error('City projection cannot preserve its developed geography. No map was changed.');
    if(!municipal.length)return null;
    if(urban.components && (municipal.length<urban.components.length||builtUp.length<urban.components.length))throw new Error('City projection cannot preserve every separated developed holding within its existing bounds. No map was changed.');
	const lineOf = (nodes: readonly number[], most: number, closed = false): MapPoint[] => { const points = (closed ? [...nodes, nodes[0]!] : nodes).map(n => km(urbanPoint(urban, n))); let out = points; for (let step = fine; out.length > most && step < 1e3; step *= 1.5) out = thinned(points, step); return placed(out, false); };
	const lengthOf = (nodes: readonly number[]): number => { let sum = 0; for (let i = 1; i < nodes.length; i++) { const a = km(urbanPoint(urban, nodes[i - 1]!)), b = km(urbanPoint(urban, nodes[i]!)); sum += Math.hypot(b[0] - a[0], b[1] - a[1]); } return sum; };
	/** The longest of a kind, in their stored order. */
	const longest = <T extends { nodes: number[] }>(items: readonly T[], most: number): T[] => { const chosen = new Set(items.map((item, i) => [lengthOf(item.nodes), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, most).map(item => item[1])); return items.filter((_, i) => chosen.has(i)); };
	const primary = urban.streets.flatMap(street=>street.nodes.slice(1).flatMap((n,i)=>[street.nodes[i]!,n]));
	const streets = longest(runs(primary), MOST.streets).map(street => lineOf(street.nodes, MOST.street)).filter(line => line.length >= 2);
	// More of the skeleton: the longest runs of the streets that are neither a Region road nor a main street, where they are long enough to read.
	const secondary = longest(runs(urban.ways.street).filter(run => lengthOf(run.nodes) >= 12 * fine), MOST.secondary).map(run => lineOf(run.nodes, MOST.run)).filter(line => line.length >= 2);
	// Keep each actual defensive run, including separately defended precincts.
	// Open courses retain their endpoints and never acquire a filled core.
	const walls = longest(urban.walls, MOST.walls).map(wall => lineOf(wall.nodes, MOST.wall, wall.closed)).filter(line => line.length >= 2);
	const landmarks = NOTABLE.flatMap(kind => urban.institutions.filter(item => item.kind === kind)).slice(0, MOST.landmarks).map(item => { const ring = item.nodes.map(n => km(urbanPoint(urban, n)));
		return { id: item.id, kind: item.kind, point: placed([[ring.reduce((sum, p) => sum + p[0], 0) / ring.length, ring.reduce((sum, p) => sum + p[1], 0) / ring.length]], false)[0]! }; });
	const key = child.layers.find(layer => layer.kind === 'urban')?.generatedWith?.key, extent = child.generator.v2?.recipe.extent, low = onParent([0, 0]), high = onParent([1, 1]);
	const farmland = key && extent && high[0] > low[0] && high[1] > low[1] ? farmlandOf(urban, key, extent.widthKm, extent.heightKm, [low[0], low[1], high[0], high[1]]) : null;
	// Whatever the City, the projection stays inside its bound: what is given up first is the finest of what it shows.
	const body: Body = { municipal, builtUp, streets, secondary, walls, landmarks, farmland }, over = () => JSON.stringify(stored(body)).length > PROJECTION_TARGET_BYTES;
	while (over() && body.secondary.length) body.secondary.pop();
	while (over() && body.streets.length > 4) body.streets.pop();
	while (over() && body.builtUp.length > (urban.components?.length??1)) body.builtUp.pop();
	if (over()) body.farmland = null;
    if(over())throw new Error('City projection exceeds its 12 KB bound without dropping protected developed holdings. No map was changed.');
	const context = child.layers.flatMap(layer => layer.features.flatMap(f => ['lake', 'salt-lake', 'marsh'].includes(f.kind) ? featureAreas(f).map(area => ({ kind: f.kind === 'marsh' ? 4 : 5, area })) : []));
	// Boundary holes are genuine open water too, even where there is no separate water feature.
	for (const a of cityLandAreas(child.layers.find(layer => layer.kind === 'boundary')?.features ?? [])) for (const hole of a.holes) context.push({ kind: 5, area: { outer: hole, holes: [] } });
	const morphology = morphologyOf(urban, W, H, onParent, PROJECTION_BYTES - JSON.stringify(stored(body)).length - 20, context);
	if (morphology) body.morphology = morphology;
	if (JSON.stringify(stored(body)).length > PROJECTION_BYTES) throw new Error('City projection exceeds its 36 KB morphology bound. No map was changed.');
	return stored(body);
}
/** Strict load boundary of a binding's projection: exact fields, bounded sizes, valid geometry inside the map, and a hash
 * that is the hash of what it holds. Nothing is repaired; whether it still agrees with the City map is not asked here. A
 * projection of the version before this one is refused, with its own message: nothing is migrated (owner decision 9.6). */
export function validateProjection(binding: Record<string, unknown>, scale: unknown): void {
	// A Village's projection is its own schema (`maps-village-projection.ts`), on the same binding.
	if (isVillageProjection(binding.projection)) { validateVillageProjection(binding, scale); return; }
	const fail = (message: string): never => { throw new Error(`Map needs repair: City projection ${message}`); }, p = binding.projection as Record<string, unknown> | null;
	const point = (v: unknown): v is MapPoint => Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1);
	const lines = (v: unknown, most: number, longest: number): v is MapPoint[][] => Array.isArray(v) && v.length <= most && v.every(line => Array.isArray(line) && line.length >= 2 && line.length <= longest + 1 && line.every(point));
	if (scale !== 'region' || typeof binding.childMapId !== 'string') fail('belongs to a City bound to a Region map.');
	if (p && typeof p === 'object' && !Array.isArray(p) && p.version === 1) fail('was made before a City’s farmland was shown on its Region. Delete this Region map and its City maps and generate them again.');
	const keys = p && typeof p === 'object' && !Array.isArray(p) ? Object.keys(p).sort().join() : '';
	if (!p || typeof p !== 'object' || Array.isArray(p) || keys !== 'builtUp,farmland,hash,landmarks,municipal,secondary,streets,version,walls' && keys !== 'builtUp,farmland,hash,landmarks,morphology,municipal,secondary,streets,version,walls' || p.version !== 2 || typeof p.hash !== 'string' || !HASH.test(p.hash)) fail('has an unsupported shape.');
	const value = p as unknown as CityProjection;
	if (JSON.stringify(value).length > PROJECTION_BYTES) fail('is larger than a projection may be.');
	const bounded = (areas: readonly PolygonArea[], parts: number, most: number) => areas.length <= parts && areas.every(area => area.outer.length <= most && area.holes.length <= MOST.holes && area.holes.every(hole => hole.length <= MOST.hole));
	if (!validAreas(value.municipal) || !bounded(value.municipal, MOST.parts, COMPLEX_OUTLINE) || value.municipal.reduce((sum,a)=>sum+a.outer.length,0)>MUNICIPAL_POINTS || !Array.isArray(value.builtUp) || value.builtUp.length && (!validAreas(value.builtUp) || !bounded(value.builtUp, MOST.built, MOST.footprint))) fail('has an invalid outline.');
	if (!lines(value.streets, MOST.streets, MOST.street) || !lines(value.secondary, MOST.secondary, MOST.run) || !lines(value.walls, MOST.walls, MOST.wall)) fail('has invalid streets or walls.');
	if (!Array.isArray(value.landmarks) || value.landmarks.length > MOST.landmarks || !value.landmarks.every(item => !!item && typeof item === 'object' && Object.keys(item).sort().join() === 'id,kind,point' && typeof item.id === 'string' && LANDMARK.test(item.id) && (CITY_INSTITUTIONS as readonly unknown[]).includes(item.kind) && point(item.point))
		|| new Set(value.landmarks.map(item => item.id)).size !== value.landmarks.length) fail('has invalid landmarks.');
	const land = value.farmland as unknown;
	if (land !== null) {
		const f = land as Record<string, unknown>, text = (v: unknown, unit: number, most: number): v is string => typeof v === 'string' && CODED.test(v) && v.length % unit === 0 && v.length <= most * unit;
		if (!f || typeof f !== 'object' || Array.isArray(f) || Object.keys(f).sort().join() !== 'cells,farms,frame,hamlets,km') fail('has invalid farmland.');
		const frame = f.frame, size = f.km;
		if (!Array.isArray(frame) || frame.length !== 4 || !point([frame[0], frame[1]]) || !point([frame[2], frame[3]]) || !(frame[2] > frame[0]) || !(frame[3] > frame[1])) fail('has invalid farmland.');
		if (!Array.isArray(size) || size.length !== 2 || !size.every(v => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1000)) fail('has invalid farmland.');
		const [W, H] = size as [number, number], spacing = furlongSpacing(W, H), count = (Math.ceil(W / spacing) + 2) * (Math.ceil(H / spacing) + 2);
		if (count > MOST.furlongs || !text(f.cells, 2, MOST.furlongs) || f.cells.length !== count * 2 || !text(f.hamlets, 4, MOST.hamlets) || !text(f.farms, 4, MOST.farms)) fail('has invalid farmland.');
		const cells = f.cells as string; let farmed = 0; for (let k = 0; k < count; k++) { const kind = read(cells, k * 2) >> 8; if (kind >= FARMED.length) fail('has invalid farmland.'); if (kind) farmed++; }
		if (!farmed) fail('has invalid farmland.');
	}
	if ('morphology' in value) { const m = value.morphology as unknown as Record<string, unknown>, frame = m?.frame;
		if (!m || typeof m !== 'object' || Array.isArray(m) || Object.keys(m).sort().join() !== 'frame,roof,shapes' || !Number.isInteger(m.roof) || (m.roof as number) < 0 || (m.roof as number) > 63 || typeof m.shapes !== 'string' || !m.shapes.length
			|| !Array.isArray(frame) || frame.length !== 4 || !point([frame[0], frame[1]]) || !point([frame[2], frame[3]]) || !(frame[2] > frame[0]) || !(frame[3] > frame[1]) || !morphologyRings(m.shapes)) fail('has invalid morphology.'); }
	if (value.hash !== `cp2-${digest(content(value))}`) fail('does not match its hash.');
}
/** The Region with what its linked City map projects now, on the binding of that City: set, replaced, or removed where the
 * City map projects nothing. The same document when the binding already holds exactly that. Nothing else of the Region is
 * read or changed. */
export function withProjection(parent: MapDocument, objectId: string, child: MapDocument | null): MapDocument {
	const binding = parent.childMaps.find(item => item.objectId === objectId), linked = !!child && binding?.childMapId === child.mapId && binding.continuity?.mode === 'linked' && parent.scale === 'region';
	const next = linked ? isVillageMap(child) ? villageProjection(child) : cityProjection(child) : null; if (!binding || binding.projection?.hash === next?.hash) return parent;
	const out = structuredClone(parent), held = out.childMaps.find(item => item.objectId === objectId)!;
	if (next) held.projection = next; else delete held.projection;
	return out;
}
/** Urban geometry, local physical context and placement affect the structural summary. City presentation settings do not redraw its parent. */
export function projectionInputsChanged(before: MapDocument, after: MapDocument): boolean {
	const stamp = (doc: MapDocument) => JSON.stringify([doc.layers.filter(layer => ['urban', 'municipal', 'village', 'boundary', 'water', 'terrain'].includes(layer.kind)).map(layer => [layer.id, layer.revision]), doc.generator.v2?.inherited?.transform ?? null]);
	return after.scale === 'city' && stamp(before) !== stamp(after);
}
export type ProjectionKind = 'municipal' | 'built' | 'core' | 'secondary' | 'street-case' | 'street' | 'wall-case' | 'wall' | 'landmark';
/** A projection's City as a Region draws it: at most nine compound paths, in the Region's own coordinates and in the order
 * they lie. `core` is the ground inside each closed wall, a tone of its own on the built-up ground: the walled town against
 * its suburbs. Casings repeat only the actual courses: simplified bends do not imply towers or gates. */
export function projectionPaths(p: CityProjection): { kind: ProjectionKind; path: string }[] {
	const ring = (points: readonly MapPoint[]) => `M${points.map(q => q.join(',')).join('L')}Z`, line = (points: readonly MapPoint[]) => `M${points.map(q => q.join(',')).join('L')}`, area = (list: readonly PolygonArea[]) => list.map(a => ring(a.outer) + a.holes.map(ring).join('')).join('');
	const closed = p.walls.filter(wall => wall.length > 3 && wall[0]![0] === wall[wall.length - 1]![0] && wall[0]![1] === wall[wall.length - 1]![1]);
	// Equal winding with nonzero fill makes nested/overlapping defensive cores a union, rather than punching a false open area.
	const cores = closed.map(wall => { const points = wall.slice(0, -1); return ring(signedArea(points) < 0 ? points.reverse() : points); }).join('');
	const streets = p.streets.map(line).join(''), walls = p.walls.map(line).join('');
	return ([['municipal', area(p.municipal)], ['built', area(p.builtUp)], ['core', cores], ['secondary', p.secondary.map(line).join('')], ['street-case', streets], ['street', streets], ['wall-case', walls], ['wall', walls], ['landmark', p.landmarks.map(l => `M${l.point.join(',')}h0`).join('')]] as const).filter(item => item[1]).map(([kind, path]) => ({ kind, path }));
}
/** Structural masses appear only when a City is large enough to read as a miniature. */
export const FABRIC_LOD = { enter: .0024, leave: .0019, spanEnter: .30, spanLeave: .24 } as const;
const outlineBox = (p: CityProjection): [number, number, number, number] | null => { let x0 = 1, y0 = 1, x1 = 0, y1 = 0; for (const part of p.builtUp) for (const [x, y] of part.outer) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null; };
export function fabricGrain(p: CityProjection, aspect: number): number { const box = outlineBox(p); return box && p.morphology ? Math.max((box[2] - box[0]) * aspect, box[3] - box[1]) / 40 : 0; }
export interface ProjectionTexturePath { family: number; tone: 0; path: string }
export interface ProjectionTexture { paths: ProjectionTexturePath[]; count: number; gap: number }
const textureDrawn = new WeakMap<CityProjection, ProjectionTexture>();
/** Decode and place the held real block groups. Aspect does not change their geography. No synthetic fallback. */
export function projectionTexture(p: CityProjection, _aspect: number): ProjectionTexture {
 const held = textureDrawn.get(p); if (held) return held;
 const out: ProjectionTexture = { paths: [], count: 0, gap: 0 }, m = p.morphology;
 if (m) {
  const [x0, y0, x1, y1] = m.frame, paths = ['', '', '', '', '', '', '', ''];
  for (const { kind, ring } of morphologyRings(m.shapes) ?? []) {
   paths[kind] += 'M' + ring.map(q => `${Number((x0 + q[0] * (x1 - x0)).toPrecision(9))},${Number((y0 + q[1] * (y1 - y0)).toPrecision(9))}`).join('L') + 'Z'; out.count++;
  }
  out.paths = paths.flatMap((path, family) => path ? [{ family, tone: 0 as const, path }] : []);
  out.gap = Math.max(x1 - x0, y1 - y0) / 1100;
 }
 textureDrawn.set(p, out); return out;
}
/** The tone of a City's roofs seen from its Region: tile, or the earth of the theme its own map names. */
export function projectionRoofTone(p: CityProjection, _aspect: number, theme: CityTheme = 'european'): string { const coverage = (p.morphology?.roof ?? 32) / 63, [open, roof] = theme === 'desert' ? [[226, 198, 144], [166, 114, 58]] : theme === 'chinese' ? [[213, 206, 186], [108, 114, 116]] : theme === 'fantasy' ? [[214, 212, 194], [82, 116, 138]] : theme === 'classical' ? [[232, 222, 200], [190, 86, 56]] : theme === 'norse' ? [[222, 208, 176], [96, 74, 56]] : [[222, 206, 170], [185, 132, 105]]; return `rgb(${open.map((v, i) => Math.round(v + (roof[i]! - v) * coverage)).join(', ')})`; }
/** How large a projection is on its Region: the longer side of its municipal boundary's box, in map heights. */
export function projectionSpan(p: CityProjection, aspect: number): number {
	let x0 = 1, y0 = 1, x1 = 0, y1 = 0; for (const part of p.municipal) for (const [x, y] of part.outer) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
	return Math.max(0, (x1 - x0) * aspect, y1 - y0);
}
/** How large one furlong of a projection's farmland is on its Region, in map heights: what decides how finely it is drawn. */
export function farmlandGrain(land: ProjectedFarmland): number { return furlongSpacing(land.km[0], land.km[1]) / land.km[1] * (land.frame[3] - land.frame[1]); }
/** A view of a Region shows a City's fields as furlongs in the tone of their use while one is narrower than `enter` of the
 * view's height, and cut into fields once it is wider (and until it is narrower than `leave` again). */
export const FARMLAND_LOD = { enter: .02, leave: .016 } as const;
const farmed = new WeakMap<ProjectedFarmland, [FarmlandPath[] | undefined, FarmlandPath[] | undefined]>();
export interface FarmlandPath { kind: 'cleared' | Exclude<typeof FARMED[number], ''> | 'orchard' | 'hamlet' | 'farm'; path: string; }
/** A projection's farmland as a Region draws it, in the Region's own coordinates: the City's furlongs laid again from their
 * stored sites, each on cleared ground in the tone of its use and, `close` up, cut into fields the way the City map cuts it,
 * at a Region's scale: an open field in half as many strips, a close halved once, garden plots twice the size. The cuts are
 * texture; which furlong is farmed, how, and in what course of the rotation is the City's own. Hamlets and farmsteads are a
 * mark each. At most thirteen compound paths; derived once a level and kept with the projection it was derived from. */
export function farmlandPaths(land: ProjectedFarmland, close: boolean): FarmlandPath[] {
	const kept = farmed.get(land) ?? [undefined, undefined], known = kept[close ? 1 : 0]; if (known) return known;
	const [W, H] = land.km, [x0, y0, x1, y1] = land.frame, spacing = furlongSpacing(W, H), cols = Math.ceil(W / spacing) + 2, rows = Math.ceil(H / spacing) + 2, count = cols * rows, out: FarmlandPath[] = [];
	if (land.cells.length === count * 2) {
		const sx: number[] = [], sy: number[] = [], kinds: number[] = [];
		for (let k = 0; k < count; k++) { const value = read(land.cells, k * 2); kinds.push(value >> 8); sx.push(jitterSite(value >> 4 & 15, spacing, k % cols)); sy.push(jitterSite(value & 15, spacing, Math.floor(k / cols))); }
		const mesh = urbanMeshNow(sx, sy, .12 * spacing), digits = (v: number) => String(Math.round(v * 1e7) / 1e7), point = (p: Km) => `${digits(x0 + p[0] / W * (x1 - x0))},${digits(y0 + p[1] / H * (y1 - y0))}`, whole = (ring: readonly Km[]) => `M${ring.map(point).join('L')}Z`;
		const paths: Record<string, string> = {}, add = (kind: string, ring: readonly Km[]) => { paths[kind] = (paths[kind] ?? '') + whole(ring); }, strip = 2 * fieldStrip(spacing), least = .12 * strip * strip, sound = (plot: Piece) => Math.abs(areaOf(plot)) >= least;
		for (let k = 0; k < count; k++) {
			const kind = FARMED[kinds[k]!]; if (!kind) continue;
			let ring: Piece | null = mesh.rings[k]!.map((n): Km => [mesh.x[n]!, mesh.y[n]!]); if (ring.length < 3) continue; const face = ring;
			for (const [nx, ny, c] of [[1, 0, 0], [0, 1, 0], [-1, 0, W], [0, -1, H]] as const) ring = ring && clip(ring, nx, ny, c);
			if (!ring || Math.abs(areaOf(ring)) < 1e-7) continue; add('cleared', ring);
			const piece = standBack(ring, face, .05 * spacing); if (!piece) continue;
			if (!close || kind === 'meadow' || kind === 'pasture') { add(kind, piece); continue; }
			const [ux, uy] = axis(face);
			if (kind === 'garden') { let n = 0; for (const plots of bands(piece, ux, uy, 1.6 * strip, .1 * strip)) for (const plot of bands(plots, -uy, ux, 2 * strip, .1 * strip)) if (sound(plot)) add(drawn(`${land.cells.length}:${k}:${n++}`) < .3 ? 'orchard' : 'garden', plot); }
			else if (kind === 'close') { for (const plot of closes(piece, `region-close:${k}`, 0, 1)) if (sound(plot)) { const [mx, my] = middle(plot); add(kind, plot.map((p): Km => [mx + (p[0] - mx) * .92, my + (p[1] - my) * .92])); } }
			else if (kind === 'irrigated') { for (const plots of bands(piece, ux, uy, 2.2 * strip, .16 * strip)) for (const plot of bands(plots, -uy, ux, 3.2 * strip, .1 * strip)) if (sound(plot)) add(kind, plot); }
			// The ground's fall is the City map's to know: a Region draws terraces across the furlong's long way.
			else if (kind === 'terrace') { for (const plot of bands(piece, -uy, ux, .8 * strip, .14 * strip)) if (sound(plot)) add(kind, plot); }
			else for (const plot of bands(piece, ux, uy, strip, .1 * strip)) if (sound(plot)) add(kind, plot);
		}
		for (const kind of ['cleared', 'pasture', 'meadow', 'fallow', 'field', 'field-2', 'close', 'irrigated', 'terrace', 'garden', 'orchard'] as const) if (paths[kind]) out.push({ kind, path: paths[kind] });
	}
	const marks = (text: string) => { let path = ''; for (let i = 0; i + 3 < text.length; i += 4) path += `M${Math.round((x0 + read(text, i) / 4095 * (x1 - x0)) * 1e7) / 1e7},${Math.round((y0 + read(text, i + 2) / 4095 * (y1 - y0)) * 1e7) / 1e7}h0`; return path; };
	const farms = marks(land.farms), hamlets = marks(land.hamlets); if (farms) out.push({ kind: 'farm', path: farms }); if (hamlets) out.push({ kind: 'hamlet', path: hamlets });
	kept[close ? 1 : 0] = out; farmed.set(land, kept); return out;
}
