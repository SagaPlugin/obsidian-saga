import type { MapDocument, MapPoint } from '../maps-model';
import { gradientNoise, smoothstep } from './maps-v2-fields';
import type { PolygonArea } from './maps-v2-mesh';

/** The shared edge field of a map that hands ground to child maps (link contract 2). A parent's lines run along its own coarse
 * cells, and a child that repeats them shows those cells. They are not changed one by one: the ground is bent. Every line the
 * parent hands down (borders, coasts, shores, rivers, ridges) goes through one smooth displacement of the parent's own
 * kilometres, so what met still meets, and two siblings compute the same line for their common edge because neither has a say in it.
 *
 * Its inputs are the parent's alone, and it is evaluated at the parent's resolution: a child's cell size or places in here once
 * looked perfect in every single map and left gaps on a seventh of the ground between siblings. It belongs to the extraction side:
 * a child is given finished lines, never the field.
 *
 * What it was made from is stored on the parent with its first link of this contract (`generator.v2.edgeField`) and stays while
 * the parent's boundary stands: read again from the places of the day, it would move accepted borders whenever a city moves. */
export interface EdgeField { version: 1; seed: string; /** Mean cell of the parent, in its own kilometres. */ cellKm: number; /** Places the field leaves alone, normalized: they never change owner. */ pins: MapPoint[]; }
/** Wavelength and amplitude in parent cells. At this strength it never folds over itself; stronger, it does. */
const OCTAVES = [[2.4, .30], [1.2, .15], [.6, .07], [.3, .033], [.15, .015]] as const;
/** Parent cells over which the field rises to full strength around a fixed place. */
const REACH = 1.2;
/** Pieces a cell of an outline is walked in. */
const OUTLINE_STEPS = 16;
const MAX_PINS = 20000;
const snap = (v: number) => Math.round(v * 1e9) / 1e9 + 0;

/** The field this map would be given now. */
export function newEdgeField(doc: MapDocument): EdgeField {
	const d = doc.layers.find(layer => layer.kind === 'boundary')?.simulation, extent = doc.generator.v2?.recipe.extent;
	if (d?.kind !== 'domain' || !extent) throw new Error('Generate this map before its borders are handed to a child map.');
	return { version: 1, seed: doc.mapId, cellKm: Math.sqrt(extent.widthKm * extent.heightKm / d.mask.length),
		pins: doc.objects.flatMap(object => object.geometry?.type === 'point' ? [[object.geometry.point[0], object.geometry.point[1]] as MapPoint] : []) };
}
/** Strict load boundary: nothing is repaired or defaulted. */
export function validateEdgeField(value: unknown): asserts value is EdgeField {
	const v = value as EdgeField | null, at = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1);
	if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(key => !['version', 'seed', 'cellKm', 'pins'].includes(key)) || v.version !== 1 || typeof v.seed !== 'string' || !/^[a-zA-Z0-9_-]+$/u.test(v.seed)
		|| typeof v.cellKm !== 'number' || !Number.isFinite(v.cellKm) || v.cellKm <= 0 || !Array.isArray(v.pins) || v.pins.length > MAX_PINS || !v.pins.every(at)) throw new Error('Map needs repair: V2 invalid edge field.');
}

/** The field ready to use. Points are the parent's normalized coordinates unless a name says kilometres. */
export interface EdgeBend {
	/** The displacement at a place, in kilometres: where a child's place reads the parent is that place plus this. */ shift(xKm: number, yKm: number): [number, number];
	/** Where a place of the parent lies on the child. */ put(p: Readonly<MapPoint>): MapPoint;
	/** The same within a few hundredths of a cell, for marks that are only drawn. */ sketch(p: Readonly<MapPoint>): MapPoint;
	/** Where a place of the child reads the parent. */ look(p: Readonly<MapPoint>): MapPoint;
	/** One closed ring of cell edges as it lies on the child. An edge is walked from its lower end whatever the ring's direction, so both its owners get identical points. A drawing asks for fewer `steps` per cell, and leaves what lies outside `box` as it is. */ ring(points: readonly MapPoint[], steps?: number, box?: readonly [number, number, number, number]): MapPoint[];
	outline(polygons: readonly PolygonArea[]): PolygonArea[];
	/** An open course: only its own points move. Walked as finely as a border, it wanders more than a river of the child can follow, and leaves its line. */ line(points: readonly MapPoint[]): MapPoint[];
}
export function edgeBend(field: EdgeField, widthKm: number, heightKm: number): EdgeBend {
	const cell = field.cellKm, reach = REACH * cell, columns = Math.floor(widthKm / reach) + 3, pins = new Map<number, [number, number][]>();
	// The first layer of an `fbm` of one octave: its noise alone.
	const octaves = OCTAVES.map(([l, a], k) => ({ l: l * cell, a: a * cell, x: gradientNoise(`${field.seed}:edge:${k}:x:0`), y: gradientNoise(`${field.seed}:edge:${k}:y:0`) }));
	// Each place stands in all nine squares it can be near, so a lookup is one square's. Places lie on the map, and only points on it are asked for.
	for (const pin of field.pins) { const p: [number, number] = [pin[0] * widthKm, pin[1] * heightKm], gx = Math.floor(p[0] / reach), gy = Math.floor(p[1] / reach); for (let j = gy; j <= gy + 2; j++) for (let i = gx; i <= gx + 2; i++) { const key = j * columns + i, list = pins.get(key); if (list) list.push(p); else pins.set(key, [p]); } }
	const shift = (x: number, y: number): [number, number] => {
		// The map's own frame is never bent: nothing may leave the map.
		let damp = smoothstep(0, cell, Math.min(x, widthKm - x, y, heightKm - y)); if (!damp) return [0, 0];
		const beside = pins.get((Math.floor(y / reach) + 1) * columns + Math.floor(x / reach) + 1); let near = 1;
		if (beside) for (const p of beside) near = Math.min(near, smoothstep(.1 * cell, reach, Math.hypot(p[0] - x, p[1] - y)));
		damp *= near; if (!damp) return [0, 0];
		let dx = 0, dy = 0; for (const o of octaves) { dx += o.x(x / o.l + 11.3, y / o.l + 4.7) * o.a; dy += o.y(x / o.l - 7.9, y / o.l + 21.1) * o.a; }
		return [dx * damp, dy * damp];
	};
	/** The inverse of `look`, by damped iteration: the field is well below folding, so it settles on the one place that reads from here. */
	const settle = (x: number, y: number, rounds = 24): [number, number] => { let a = x, b = y; for (let k = 0; k < rounds; k++) { const e = shift(a, b); if (!k && !e[0] && !e[1]) break; a = a * .4 + (x - e[0]) * .6; b = b * .4 + (y - e[1]) * .6; } return [a, b]; };
	const place = (p: Readonly<MapPoint>): MapPoint => { const q = settle(p[0] * widthKm, p[1] * heightKm); return [Math.min(1, Math.max(0, snap(q[0] / widthKm))), Math.min(1, Math.max(0, snap(q[1] / heightKm)))]; };
	// A place is asked for by every child beside it.
	const placed = new Map<number, Map<number, MapPoint>>(), put = (p: Readonly<MapPoint>): MapPoint => { let row = placed.get(p[0]); if (!row) placed.set(p[0], row = new Map<number, MapPoint>()); let q = row.get(p[1]); if (!q) { q = place(p); row.set(p[1], q); } return [q[0], q[1]]; };
	// Corners by number, and the edges walked from each: a text key per edge cost as much as reading the answer.
	const corners = new Map<number, Map<number, number>>(), chains = new Map<number, Map<number, MapPoint[]>>(); let known = 0;
	const corner = (p: Readonly<MapPoint>): number => { let row = corners.get(p[0]); if (!row) corners.set(p[0], row = new Map<number, number>()); let id = row.get(p[1]); if (id === undefined) row.set(p[1], id = known++); return id; };
	const walk = (p: Readonly<MapPoint>, q: Readonly<MapPoint>, steps: number): MapPoint[] => {
		const flip = p[0] > q[0] || p[0] === q[0] && p[1] > q[1], [a, b] = flip ? [q, p] : [p, q], from = corner(a) * 64 + steps, to = corner(b); let row = chains.get(from); if (!row) chains.set(from, row = new Map<number, MapPoint[]>()); let chain = row.get(to);
		if (!chain) {
			const pieces = Math.max(1, Math.ceil(Math.hypot((a[0] - b[0]) * widthKm, (a[1] - b[1]) * heightKm) / (cell / steps)));
			chain = Array.from({ length: pieces + 1 }, (_, k): MapPoint => place([a[0] + (b[0] - a[0]) * k / pieces, a[1] + (b[1] - a[1]) * k / pieces])); row.set(to, chain);
		}
		return flip ? [...chain].reverse() : chain;
	};
	const ring: EdgeBend['ring'] = (points, steps = OUTLINE_STEPS, box) => points.flatMap((p, i): MapPoint[] => { const q = points[(i + 1) % points.length]!;
		if (box && (Math.max(p[0], q[0]) < box[0] || Math.min(p[0], q[0]) > box[2] || Math.max(p[1], q[1]) < box[1] || Math.min(p[1], q[1]) > box[3])) return [[p[0], p[1]]];
		return walk(p, q, steps).slice(0, -1).map((r): MapPoint => [r[0], r[1]]); });
	return { shift, put, ring, sketch: p => { const q = settle(p[0] * widthKm, p[1] * heightKm, 4); return [q[0] / widthKm, q[1] / heightKm]; }, look: p => { const e = shift(p[0] * widthKm, p[1] * heightKm); return [p[0] + e[0] / widthKm, p[1] + e[1] / heightKm]; },
		outline: polygons => polygons.map(area => ({ outer: ring(area.outer), holes: area.holes.map(hole => ring(hole)) })),
		line: points => points.map(put) };
}

/** The field a map bends its lines with: the stored one, or the one its first link would store. */
export function edgeFieldOf(doc: MapDocument): EdgeField { return doc.generator.v2?.edgeField ?? newEdgeField(doc); }
const RECENT = 4, recent: { key: string; bend: EdgeBend }[] = [];
/** That field ready to use. A bend is a function of the field and the map's size alone, and one action reads the same parent through several
 * copies of it, so the last few are kept by exactly that content, with the lines already walked. */
export function bendOf(doc: MapDocument): EdgeBend {
	const extent = doc.generator.v2!.recipe.extent, field = edgeFieldOf(doc), key = JSON.stringify([extent.widthKm, extent.heightKm, field]), at = recent.findIndex(item => item.key === key);
	const item = at < 0 ? { key, bend: edgeBend(field, extent.widthKm, extent.heightKm) } : recent.splice(at, 1)[0]!;
	recent.unshift(item); recent.length = Math.min(recent.length, RECENT); return item.bend;
}
