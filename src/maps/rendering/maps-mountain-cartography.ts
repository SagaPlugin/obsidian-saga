import { mountainCartographySupported, type MapDocument, type MapPoint } from '../maps-model';
import { fbm, smoothstep } from '../landscape/maps-v2-fields';
import { random } from '../maps-primitives';
import { cartographyFootprint } from './maps-cartography-footprint';
import { inside as inside2, type PolygonArea } from '../landscape/maps-v2-mesh';
import type { PhysicalPath } from './maps-render-model';

/** Stacked opaque stone tones, darkest first. Each later tone paints the region at least that bright, so the final
 * colour of every point is its own tone and no seam can open between neighbouring faces. */
export const MOUNTAIN_TONES = 8;
/** A crest of the composition, in lattice units: a ridge line whose flanks fall smoothly from `ha`/`hb` to nothing
 * at `wa`/`wb` beside it. */
interface Crest { a: [number, number]; b: [number, number]; ha: number; hb: number; wa: number; wb: number; }

/**
 * An illustrated mountain massif inside every placed Mountain area. Like Forest canopy, the artwork is guided by
 * the map and not constructed from it: the footprint's shape, accepted heights, stored ridge spines and river
 * courses only bias a composition designed to read as one landform. It is built top-down: a heavily smoothed
 * massif body (rivers act almost as its edge, so watercourses run in valleys); one dominant spine traced along that
 * body's crest with one to three summits; a few secondary ridges into the footprint's large lobes, never crossing
 * another ridge; then warped ridged erosion that adds connected dendritic ridges and gullies high up and fades into
 * the foothills. The surface is viewed obliquely from the south under one west-north-west light; broad slopes are
 * shaded with reduced contrast so ridges and gullies carry the light, and the result is contoured into restrained
 * stone tones over graded foothill washes. Region resolves finer erosion than Country. Nothing is stored, physical
 * data are unchanged and the existing presentation cache owns the result. Hidden or off consumers never call this.
 */
/** What the illustration reads of the accepted ground at a point: its height and whether it is mountain rock. */
export interface MountainGround { height: number; rock: boolean; }
export function mountainCartographyPaths(doc: MapDocument, ground: () => ((p: MapPoint) => MountainGround | null) | null): PhysicalPath[] {
	if (!mountainCartographySupported(doc)) return [];
	const footprint = cartographyFootprint(doc, 'mountain', max => max / 24);
	if (!footprint) return [];
	// Each separate part of the union is its own massif with its own stature, so a range on accepted rock never
	// lends its scale to a separate authored Mountain on lower ground. Kinds are merged across parts afterwards.
	const sample = ground(), merged = new Map<string, string[]>();
	for (const [index, part] of footprint.polygons.entries()) for (const path of composeMassif(doc, part, index, footprint.clipShape, sample)) {
		const list = merged.get(path.kind); if (list) list.push(path.path); else merged.set(path.kind, [path.path]);
	}
	const order = ['mountain-foot-0', 'mountain-foot-1', 'mountain-foot-2', 'mountain-foot-3', 'mountain-hill-shade', 'mountain-hill-light', ...Array.from({ length: MOUNTAIN_TONES }, (_, i) => `mountain-tone-${i}`), 'mountain-green-0', 'mountain-green-1', 'mountain-green-2'];
	return order.flatMap(kind => merged.has(kind) ? [{ layer: 'cartography', kind, path: merged.get(kind)!.join(''), clipShape: footprint.clipShape }] : []);
}

/** One connected part of the Mountain footprint, composed as one massif on its own bounded lattice. */
function composeMassif(doc: MapDocument, part: PolygonArea, partIndex: number, clipShape: string, sample: ((p: MapPoint) => MountainGround | null) | null): PhysicalPath[] {
	const extent = doc.generator.v2!.recipe.extent, regional = doc.scale === 'region', W = extent.widthKm, Hk = extent.heightKm;
	const polygons = [part], inFootprint = (p: MapPoint) => inside2(p, part.outer) && !part.holes.some(h => inside2(p, h));
	// A bounded lattice over the footprint's own box, in kilometres; its ceiling bounds work and path size.
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const polygon of polygons) for (const [x, y] of polygon.outer) { minX = Math.min(minX, x * W); maxX = Math.max(maxX, x * W); minY = Math.min(minY, y * Hk); maxY = Math.max(maxY, y * Hk); }
	const boxKm = Math.max(maxX - minX, maxY - minY);
	if (!(boxKm > 0)) return [];
	const g = Math.max(regional ? .09 : .7, boxKm / (regional ? 220 : 220), Math.sqrt((maxX - minX) * (maxY - minY) / 60000));
	const cols = Math.ceil((maxX - minX) / g) + 3, rows = Math.ceil((maxY - minY) / g) + 3, x0 = minX - g, y0 = minY - g, n = cols * rows;
	const at = (i: number, j: number): MapPoint => [(x0 + i * g) / W, (y0 + j * g) / Hk];
	const inside = new Uint8Array(n), clear = new Float32Array(n);
	for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) if (inFootprint(at(i, j))) inside[j * cols + i] = 1;
	// The massif's silhouette is the accepted mountain rock inside the footprint, lightly smoothed, so the
	// illustration and the native terrain present the same mountain; the rest of the area stays ordinary ground.
	// An area with little or no rock (an authored Mountain on lower ground) is illustrated across its footprint.
	const height = new Float32Array(n), rock = new Float32Array(n);
	let footprintCount = 0, rockCount = 0;
	for (let k = 0; k < n; k++) if (inside[k]) { const v = sample?.(at(k % cols, Math.floor(k / cols))); height[k] = v?.height ?? 0; footprintCount++; if (v?.rock) { rock[k] = 1; rockCount++; } }
	// Stature: an area on accepted mountain rock is a full massif; one with little or no rock (an authored Mountain
	// on lower ground) is drawn as hills with modest rocky tops, never an invented great range.
	const rocky = rockCount >= Math.max(40, footprintCount * .12);
	const stature = rocky ? 1 : Math.min(1, rockCount / Math.max(1, footprintCount * .12)) * .5;
	if (rocky) {
		const smooth = blur(rock, cols, rows, Math.max(1, Math.round(Math.sqrt(rockCount) * .025)), 2);
		const area = Uint8Array.from(inside);
		for (let k = 0; k < n; k++) inside[k] = inside[k] && smooth[k]! >= .35 ? 1 : 0;
		// Small enclosed gaps in the rock read as puddles in the illustration; fill them, keeping large valleys.
		const seen = new Uint8Array(n); let total = 0; for (let k = 0; k < n; k++) total += inside[k]!;
		for (let start = 0; start < n; start++) {
			if (inside[start] || seen[start] || !area[start]) continue;
			const hole = [start]; seen[start] = 1; let open = false;
			for (let q = 0; q < hole.length; q++) {
				const k = hole[q]!, i = k % cols, j = Math.floor(k / cols);
				for (const m of [i > 0 ? k - 1 : -1, i + 1 < cols ? k + 1 : -1, j > 0 ? k - cols : -1, j + 1 < rows ? k + cols : -1]) {
					if (m < 0) { open = true; continue; }
					if (inside[m] || seen[m]) continue;
					if (!area[m]) { open = true; continue; }
					seen[m] = 1; hole.push(m);
				}
			}
			if (!open && hole.length < total * .08) for (const k of hole) inside[k] = 1;
		}
	}
	// Clearance to the silhouette's edge, in kilometres, from an exact lattice distance transform.
	const toEdge = distanceField(cols, rows, k => !inside[k]);
	let reach = 0;
	for (let k = 0; k < n; k++) if (inside[k]) { clear[k] = Math.max(0, (toEdge[k]! - .5) * g); reach = Math.max(reach, clear[k]!); }
	if (!(reach > g * 2)) return [];
	const seed = `${doc.generator.seed}:${partIndex}`, rng = random(`${seed}:mountain-massif`), reachCells = reach / g;

	// Guidance: accepted heights, normalized within the area. They bias the composition; they never draw it.
	const guide = new Float32Array(n);
	let low = Infinity, high = -Infinity;
	for (let k = 0; k < n; k++) if (inside[k]) { const v = height[k]!; guide[k] = v; low = Math.min(low, v); high = Math.max(high, v); }
	for (let k = 0; k < n; k++) guide[k] = inside[k] && high - low > 1e-6 ? (guide[k]! - low) / (high - low) : 0;
	// Stored ridge spines that cross the area attract the dominant spine a little.
	const ridgeNear = new Uint8Array(n), elevation = doc.layers.find(l => l.kind === 'elevation')?.simulation;
	let ridged = false;
	const mark = (target: Uint8Array, a: MapPoint, b: MapPoint, onlyInside: boolean) => {
		const steps = Math.ceil(Math.hypot((b[0] - a[0]) * W, (b[1] - a[1]) * Hk) / (g * .5)) + 1;
		for (let s = 0; s <= steps; s++) {
			const i = Math.round(((a[0] + (b[0] - a[0]) * s / steps) * W - x0) / g), j = Math.round(((a[1] + (b[1] - a[1]) * s / steps) * Hk - y0) / g);
			if (i >= 0 && j >= 0 && i < cols && j < rows && (!onlyInside || inside[j * cols + i])) { target[j * cols + i] = 1; ridged ||= onlyInside; }
		}
	};
	if (elevation?.kind === 'elevation') for (const ridge of elevation.ridges) for (let r = 0; r + 1 < ridge.length; r++) mark(ridgeNear, ridge[r]!, ridge[r + 1]!, true);
	const ridgeDistance = ridged ? distanceField(cols, rows, k => ridgeNear[k] === 1) : null;

	// Rivers divide the massif as valleys: the body treats a watercourse almost like the footprint's edge.
	const wet = new Uint8Array(n);
	for (const f of doc.layers.find(l => l.kind === 'rivers')?.features ?? []) if (f.geometry.type === 'polyline') for (let r = 0; r + 1 < f.geometry.points.length; r++) mark(wet, f.geometry.points[r]!, f.geometry.points[r + 1]!, false);
	const riverDistance = wet.some(Boolean) ? distanceField(cols, rows, k => wet[k] === 1) : null;
	// 1. The massif body: the footprint's clearance, heavily smoothed so small bays and spikes of the outline do not
	// steer the composition. Its crest is where the dominant spine wants to run.
	// Where the accepted relief is high within the footprint, the massif is full; where it falls away, the
	// footprint becomes foothills. Smoothed first, so terrain guides the silhouette without drawing it.
	const relief = blur(guide, cols, rows, Math.max(1, Math.round(reachCells * .12)), 2);
	const body = blur(Float32Array.from(clear, (v, k) => inside[k] ? Math.min(v, riverDistance ? riverDistance[k]! * g * 1.6 + reach * .15 : v) / reach * (1 - .2 + .2 * smoothstep(.25, .7, relief[k]!)) : 0), cols, rows, Math.max(1, Math.round(reachCells * .3)), 3);
	let bodyMax = 0; for (let k = 0; k < n; k++) if (inside[k]) bodyMax = Math.max(bodyMax, body[k]!);
	const score = new Float32Array(n);
	for (let k = 0; k < n; k++) if (inside[k]) score[k] = body[k]! / bodyMax + .22 * guide[k]! + (ridgeDistance ? .12 * Math.max(0, 1 - ridgeDistance[k]! / (reachCells * .8)) : 0);
	const smoothScore = blur(score, cols, rows, Math.max(1, Math.round(reachCells * .12)), 2);
	const bilinear = (field: Float32Array, x: number, y: number) => {
		const i = Math.floor(x), j = Math.floor(y); if (i < 0 || j < 0 || i + 1 >= cols || j + 1 >= rows) return 0;
		const fx = x - i, fy = y - j, k = j * cols + i;
		return (field[k]! * (1 - fx) + field[k + 1]! * fx) * (1 - fy) + (field[k + cols]! * (1 - fx) + field[k + cols + 1]! * fx) * fy;
	};
	const bodyAt = (x: number, y: number) => bilinear(body, x, y) / bodyMax;
	/** Follows the crest of the smoothed score from a start, turning gently, until the body runs out. */
	const trace = (x: number, y: number, heading: number, stop: number, target?: [number, number]) => {
		const line: [number, number][] = [[x, y]], step = Math.max(1, reachCells * .18), turn = .14;
		for (let s = 0; s < 400; s++) {
			let best = -Infinity, bestAngle = heading;
			for (let c = -3; c <= 3; c++) {
				const angle = heading + c * turn / 3, nx = x + Math.cos(angle) * step, ny = y + Math.sin(angle) * step;
				let v = bilinear(smoothScore, nx, ny) - Math.abs(c) * .004;
				if (target) v -= Math.hypot(target[0] - nx, target[1] - ny) / reachCells * .06;
				if (v > best) { best = v; bestAngle = angle; }
			}
			heading = bestAngle; x += Math.cos(heading) * step; y += Math.sin(heading) * step;
			if (bodyAt(x, y) < stop) break;
			// A crest never curls back on itself.
			if (line.slice(0, -3).some(q => Math.hypot(q[0] - x, q[1] - y) < step * 2.5)) break;
			line.push([x, y]);
			if (target && Math.hypot(target[0] - x, target[1] - y) < step) break;
		}
		return line;
	};
	const lengthOf = (line: readonly [number, number][]) => line.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - line[i]![0], p[1] - line[i]![1]), 0);
	// 2. The dominant spine: from the strongest point of the body along its principal direction, both ways.
	let start = 0; for (let k = 0; k < n; k++) if (inside[k] && smoothScore[k]! > smoothScore[start]!) start = k;
	let sx = 0, sy = 0, sw = 0, xx = 0, xy = 0, yy = 0;
	for (let k = 0; k < n; k++) if (inside[k]) { const w = body[k]!; sx += (k % cols) * w; sy += Math.floor(k / cols) * w; sw += w; }
	const cx = sx / sw, cy = sy / sw;
	for (let k = 0; k < n; k++) if (inside[k]) { const w = body[k]!, dx = k % cols - cx, dy = Math.floor(k / cols) - cy; xx += w * dx * dx; xy += w * dx * dy; yy += w * dy * dy; }
	const axis = .5 * Math.atan2(2 * xy, xx - yy), x1 = start % cols, y1 = Math.floor(start / cols), spineStop = .22;
	const spine = smoothLine([...trace(x1, y1, axis + Math.PI, spineStop).reverse(), ...trace(x1, y1, axis, spineStop).slice(1)], 3);
	const spineLength = lengthOf(spine);

	// Summits along the spine: one to three, where the accepted ground is high, with a seeded lean.
	const summits: { s: number; size: number }[] = [], summitCount = Math.max(1, Math.min(3, Math.round(spineLength / (reachCells * 2.4))));
	const stations = spine.map((p, i) => ({ s: lengthOf(spine.slice(0, i + 1)), v: bilinear(guide, p[0], p[1]) + bodyAt(p[0], p[1]) * .8 + rng() * .25 }));
	for (let c = 0; c < summitCount; c++) {
		let best: { s: number; v: number } | undefined;
		for (const station of stations) if (summits.every(m => Math.abs(m.s - station.s) > spineLength / (summitCount + 1)) && (!best || station.v > best.v)) best = station;
		if (best) summits.push({ s: best.s, size: c === 0 ? 1 : .82 + rng() * .1 });
	}
	const peak = reach * .62 * (.4 + (1 - .4) * stature);
	const crestHeight = (p: [number, number], s: number) => {
		let rise = 0; for (const m of summits) rise = Math.max(rise, m.size * Math.exp(-(((s - m.s) / (reachCells * 1.3)) ** 2)));
		return peak * (.5 + (1 - .5) * rise) * Math.pow(Math.min(1, bodyAt(p[0], p[1]) / .75), .6);
	};
	const crests: Crest[] = [], bones: [number, number][][] = [];
	// Which ridge holds each lattice node: a later ridge stops where it meets another, so no two ridges cross.
	const owner = new Int32Array(n).fill(-1), claim = Math.max(1, Math.round(reachCells * .07));
	const own = (line: readonly [number, number][], id: number) => { for (const [x, y] of densify(line, .5)) for (let j = Math.round(y) - claim; j <= Math.round(y) + claim; j++) for (let i = Math.round(x) - claim; i <= Math.round(x) + claim; i++) if (i >= 0 && j >= 0 && i < cols && j < rows && owner[j * cols + i]! < 0) owner[j * cols + i] = id; };
	const ownerAt = (x: number, y: number) => { const i = Math.round(x), j = Math.round(y); return i >= 0 && j >= 0 && i < cols && j < rows ? owner[j * cols + i]! : -1; };
	const addLine = (line: readonly [number, number][], height: (p: [number, number], s: number) => number, width: (t: number) => number) => {
		let s = 0; const total = lengthOf(line) || 1;
		for (let i = 0; i + 1 < line.length; i++) {
			const a = line[i]!, b = line[i + 1]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]);
			crests.push({ a, b, ha: height(a, s), hb: height(b, s + l), wa: width(s / total), wb: width((s + l) / total) }); s += l;
		}
		own(line, bones.length); bones.push([...line]);
	};
	addLine(spine, crestHeight, () => reachCells * 1.15);

	// 3. Secondary ridges into the footprint's large lobes, each rising from the main structure: a few, never a network.
	const stamped = new Uint8Array(n);
	const stamp = (line: readonly [number, number][]) => { for (const [x, y] of densify(line, .5)) { const i = Math.round(x), j = Math.round(y); if (i >= 0 && j >= 0 && i < cols && j < rows) stamped[j * cols + i] = 1; } };
	stamp(spine);
	const secondaryLimit = Math.max(1, Math.min((regional ? 5 : 4), 1 + Math.round(spineLength / (reachCells * 2.2))));
	for (let r = 0; r < secondaryLimit; r++) {
		const away = distanceField(cols, rows, k => stamped[k] === 1);
		let target = -1, best = 0;
		for (let k = 0; k < n; k++) if (inside[k] && away[k]! > reachCells * 1.25) { const v = body[k]! / bodyMax * Math.min(away[k]! / reachCells, 2.5); if (v > best) { best = v; target = k; } }
		if (target < 0) break;
		const tx = target % cols, ty = Math.floor(target / cols);
		let root = spine[0]!, rootDistance = Infinity;
		for (const line of bones) for (const p of line) { const d = Math.hypot(p[0] - tx, p[1] - ty); if (d < rootDistance) { rootDistance = d; root = p; } }
		const traced = trace(root[0], root[1], Math.atan2(ty - root[1], tx - root[0]), .14, [tx, ty]), cut = traced.findIndex((q, i) => i > 2 && ownerAt(q[0], q[1]) >= 0);
		const kept = cut > 0 ? traced.slice(0, cut) : traced, last = kept[kept.length - 1]!;
		stamped[target] = 1;
		if (Math.hypot(last[0] - tx, last[1] - ty) < reachCells * .5 && kept.length >= 3) {
			// A branch of the main structure, rising from it and falling away towards its lobe.
			const branch = smoothLine(kept, 2), rootHeight = crestHeight(root, Infinity) * .85, total = lengthOf(branch);
			addLine(branch, (p, s) => rootHeight * (1 - .4 * s / total) * Math.pow(Math.min(1, bodyAt(p[0], p[1]) / .6), .6), t => reachCells * .9 * (1 - .2 * t));
			stamp(branch); continue;
		}
		// A lobe beyond a valley carries a ridge of its own along its crest, lower than the main spine.
		let heading = 0, along = -Infinity;
		for (let a = 0; a < Math.PI; a += Math.PI / 12) { let v = 0; for (const d of [-2, -1, 1, 2]) v += bilinear(smoothScore, tx + Math.cos(a) * d * reachCells * .2, ty + Math.sin(a) * d * reachCells * .2); if (v > along) { along = v; heading = a; } }
		const ridge = smoothLine([...trace(tx, ty, heading + Math.PI, spineStop).reverse(), ...trace(tx, ty, heading, spineStop).slice(1)], 3);
		const clipped = ridge.filter(q => ownerAt(q[0], q[1]) < 0);
		if (lengthOf(clipped) < reachCells * .6) continue;
		addLine(clipped, p => crestHeight(p, Infinity) * .85, () => reachCells * .9);
		stamp(clipped);
	}

	// 4. The illustrated surface: massif body, smooth union of crests, eroded detail, river valleys and a soft foot.
	const bucket = Math.max(4, Math.round(reachCells * .5)), bcols = Math.ceil(cols / bucket) + 1, index = new Map<number, number[]>();
	crests.forEach((c, id) => {
		const r = Math.max(c.wa, c.wb);
		for (let y = Math.floor((Math.min(c.a[1], c.b[1]) - r) / bucket); y <= Math.floor((Math.max(c.a[1], c.b[1]) + r) / bucket); y++)
			for (let x = Math.floor((Math.min(c.a[0], c.b[0]) - r) / bucket); x <= Math.floor((Math.max(c.a[0], c.b[0]) + r) / bucket); x++) {
				const key = y * bcols + x, list = index.get(key); if (list) list.push(id); else index.set(key, [id]);
			}
	});
	const undulation = fbm(`${seed}:mountain-undulation`, 3, 1), footNoise = fbm(`${seed}:mountain-foot`, 2, 1);
	const eroded = fbm(`${seed}:mountain-eroded`, 1, 1), warpA = fbm(`${seed}:mountain-warp-a`, 2, .5), warpB = fbm(`${seed}:mountain-warp-b`, 2, .5);
	const north = new Float32Array(n);
	for (let i = 0; i < cols; i++) { let open = 0; for (let j = 0; j < rows; j++) { const k = j * cols + i; open = inside[k] ? open + 1 : 0; north[k] = Math.max(0, open - .5) * g; } }
	const lift = .8, softness = peak * .14, spineScale = .2 + (1 - .2) * stature, knolls = fbm(`${seed}:mountain-knolls`, 2, 1);
	const surface = new Float32Array(n);
	for (let k = 0; k < n; k++) {
		if (!inside[k]) continue;
		const x = k % cols, y = Math.floor(k / cols);
		let h = peak * .15 * Math.pow(body[k]! / bodyMax, .9);
		// Hills: several rounded knolls across the area instead of one dominant crest.
		if (stature < 1) { const q = Math.max(0, knolls(x * g / (reach * .5), y * g / (reach * .5)) + .1); h += peak * 2.2 * (1 - stature) * q * q * Math.min(1, body[k]! / bodyMax * 2.5); }
		for (const id of index.get(Math.floor(y / bucket) * bcols + Math.floor(x / bucket)) ?? []) {
			const c = crests[id]!, dx = c.b[0] - c.a[0], dy = c.b[1] - c.a[1], l2 = dx * dx + dy * dy;
			const t = l2 ? Math.max(0, Math.min(1, ((x - c.a[0]) * dx + (y - c.a[1]) * dy) / l2)) : 0, d = Math.hypot(x - c.a[0] - t * dx, y - c.a[1] - t * dy), w = c.wa + (c.wb - c.wa) * t;
			if (d >= w) continue;
			const v = (c.ha + (c.hb - c.ha) * t) * (1 - d / w) * spineScale;
			// Smooth union: neighbouring crests merge through rounded saddles, not intersecting facets.
			const gap = Math.abs(h - v); h = Math.max(h, v) + (gap < softness ? (softness - gap) ** 2 / (4 * softness) : 0);
		}
		// Eroded detail: warped ridged noise forms connected dendritic ridges and gullies on the composed massif,
		// strongest high up and fading into the foothills.
		{
			const scale = reach * (regional ? .6 : .3), u = x * g / scale, v = y * g / scale, wu = u + .45 * warpA(u, v), wv = v + .45 * warpB(u, v);
			let r = 0, amp = 1, total = 0;
			for (let o = 0; o < (regional ? 3 : 3); o++) { const f = 2 ** o, q = 1 - Math.abs(eroded(wu * f + o * 13.1, wv * f - o * 7.7)) * 2.2; r += amp * q; total += amp; amp *= .45; }
			h += peak * (regional ? .3 : .4) * (.9 + (1 - .9) * stature) * (r / total - .3) * Math.sqrt(Math.min(1, h / (peak * .15)));
		}
		h += peak * .02 * undulation(x * g / (reach * .5), y * g / (reach * .5)) * Math.min(1, h / peak * 2);
		if (riverDistance) h *= .85 + (1 - .85) * smoothstep(reachCells * .04, reachCells * .55, riverDistance[k]!);
		const margin = clear[k]! / reach - .04 - .05 * footNoise(x * g / (reach * .5), y * g / (reach * .5));
		h *= smoothstep(0, (regional ? .2 : .3), margin);
		surface[k] = Math.max(0, h);
	}
	for (let k = 0; k < n; k++) surface[k] = inside[k] ? Math.min(surface[k]!, north[k]! * .92 / lift) : 0;

	// 5. Restrained shading under one light from the west-north-west, the same for every massif: broad faces, mid
	// stone tones, crests only a little brighter.
	const azimuth = Math.PI * 1.12, elevationAngle = .62, lx = Math.cos(azimuth) * Math.cos(elevationAngle), ly = Math.sin(azimuth) * Math.cos(elevationAngle), lz = Math.sin(elevationAngle);
	// Form is shaded at two scales: the massif's overall slope is muted so one flank never becomes a single slab,
	// and the ridges and gullies on it carry most of the light and shade.
	const broad = blur(surface, cols, rows, Math.max(1, Math.round(reachCells * .18)), 3);
	const shaped = Float32Array.from(surface, (v, k) => broad[k]! * .8 + (v - broad[k]!) * 1.8);
	const value = (i: number, j: number) => shaped[Math.max(0, Math.min(rows - 1, j)) * cols + Math.max(0, Math.min(cols - 1, i))]!;
	// Faces are shaded as steeper than they are lifted, the illustrator's vertical exaggeration.
	const steep = 2.5;
	const shade = new Float32Array(n), level = new Float32Array(n);
	for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
		const k = j * cols + i; if (!inside[k]) continue;
		const hx = steep * (value(i + 1, j) - value(i - 1, j)) / (2 * g), hy = steep * (value(i, j + 1) - value(i, j - 1)) / (2 * g), length = Math.hypot(hx, hy, 1);
		// Painterly faces: a soft split between lit and shaded faces, never black, each brightening towards its crest.
		const turn = (-hx * lx - hy * ly + lz) / length - lz, side = Math.tanh(turn / .22);
		shade[k] = .55 + .35 * side + .28 * (surface[k]! / peak - .45);
		level[k] = surface[k]! / peak;
	}
	// Floating horizon, near rows first: farther ground shows only above what is drawn in front of it.
	const screenShade = new Float32Array(n).fill(NaN), screenLevel = new Float32Array(n).fill(NaN);
	for (let i = 0; i < cols; i++) {
		let horizon = rows, previous: { y: number; s: number; l: number } | null = null;
		for (let j = rows - 1; j >= 0; j--) {
			const k = j * cols + i; if (!inside[k]) { previous = null; continue; }
			const y = j - surface[k]! * lift / g, s = shade[k]!, l = level[k]!;
			if (y < horizon) {
				const bottom = previous ? horizon : Math.min(horizon, j + 1);
				for (let r = Math.max(0, Math.ceil(y)); r < Math.min(rows, bottom); r++) {
					const f = previous && previous.y > y ? Math.max(0, Math.min(1, (previous.y - r) / (previous.y - y))) : 1, target = r * cols + i;
					screenShade[target] = previous ? previous.s + (s - previous.s) * f : s; screenLevel[target] = previous ? previous.l + (l - previous.l) * f : l;
				}
				horizon = y; previous = { y, s, l };
			} else previous = null;
		}
	}
	// Hills keep green slopes: stone shows only on their higher, rockier tops.
	const foot = .005 + (1 - stature) * .45, footField = (k: number) => Number.isNaN(screenLevel[k]!) ? -1 : (screenLevel[k]! - foot) * 4;
	const thresholds = [-Infinity, .2, .32, .43, .53, .62, .72, .83];
	const out: PhysicalPath[] = [];
	const emit = (kind: string, field: (k: number) => number) => { const path = contourPath(field, cols, rows, (x, y) => [(x0 + x * g) / W, (y0 + y * g) / Hk], .35, 10); if (path) out.push({ layer: 'cartography', kind, path, clipShape }); };
	// Graded washes carry the stone into the surrounding ground: one over the whole silhouette, so native rock never
	// shows past the illustration, then one following the smoothed massif body and two low on its slopes.
	if (stature >= 1) emit('mountain-foot-0', k => inside[k] ? 1 : -1);
	if (stature >= 1) [-1, .02, .05].forEach((t, i) => emit(`mountain-foot-${i + 1}`, k => Number.isNaN(screenLevel[k]!) ? -1 : t < 0 ? body[k]! / bodyMax - .1 : (screenLevel[k]! - t) * 4));
	thresholds.forEach((t, tone) => emit(`mountain-tone-${tone}`, tone === 0 ? footField : k => Number.isNaN(screenShade[k]!) ? -1 : Math.min(screenShade[k]! - t, footField(k))));
	// Foothills take on the surrounding green, so the massif meets forests and grass without a hard rim.
	for (const [t, kind] of [[.24 + (.9 - .24) * (1 - stature), 'mountain-green-0'], [.14 + (.7 - .14) * (1 - stature), 'mountain-green-1'], [.07 + (.5 - .07) * (1 - stature), 'mountain-green-2']] as const) emit(kind, k => Number.isNaN(screenLevel[k]!) ? -1 : Math.min(t - screenLevel[k]!, footField(k) + .05, stature < 1 ? 1 : (reach * .3 - clear[k]!) / reach));
	// Hills below the stone line: translucent green light and shade on their rounded slopes.
	if (stature < 1) {
		const hill = (k: number) => Number.isNaN(screenLevel[k]!) ? -1 : Math.min(screenLevel[k]! - .03, foot + .02 - screenLevel[k]!);
		emit('mountain-hill-shade', k => Math.min(hill(k), .46 - screenShade[k]!));
		emit('mountain-hill-light', k => Math.min(hill(k), screenShade[k]! - .62));
	}
	return out;
}

/** Separable box blur repeated `passes` times (close to Gaussian); outside the lattice counts as zero. */
function blur(field: Float32Array, cols: number, rows: number, radius: number, passes: number): Float32Array<ArrayBuffer> {
	let a: Float32Array<ArrayBuffer> = Float32Array.from(field), b: Float32Array<ArrayBuffer> = new Float32Array(field.length);
	const span = 2 * radius + 1;
	for (let p = 0; p < passes; p++) {
		for (let j = 0; j < rows; j++) {
			let sum = 0; for (let i = 0; i <= radius && i < cols; i++) sum += a[j * cols + i]!;
			for (let i = 0; i < cols; i++) { b[j * cols + i] = sum / span; const inn = i + radius + 1, out = i - radius; sum += (inn < cols ? a[j * cols + inn]! : 0) - (out >= 0 ? a[j * cols + out]! : 0); }
		}
		[a, b] = [b, a];
		for (let i = 0; i < cols; i++) {
			let sum = 0; for (let j = 0; j <= radius && j < rows; j++) sum += a[j * cols + i]!;
			for (let j = 0; j < rows; j++) { b[j * cols + i] = sum / span; const inn = j + radius + 1, out = j - radius; sum += (inn < rows ? a[inn * cols + i]! : 0) - (out >= 0 ? a[out * cols + i]! : 0); }
		}
		[a, b] = [b, a];
	}
	return a;
}
/** Moving-average smoothing of an open polyline that keeps its two ends. */
function smoothLine(line: readonly [number, number][], passes: number): [number, number][] {
	let out = line.map(p => [p[0], p[1]] as [number, number]);
	for (let p = 0; p < passes; p++) out = out.map((q, i) => i === 0 || i === out.length - 1 ? q : [(out[i - 1]![0] + 2 * q[0] + out[i + 1]![0]) / 4, (out[i - 1]![1] + 2 * q[1] + out[i + 1]![1]) / 4]);
	return out;
}
/** Resamples a polyline at roughly `step` lattice units. */
function densify(line: readonly [number, number][], step: number): [number, number][] {
	const out: [number, number][] = [];
	for (let i = 0; i + 1 < line.length; i++) { const a = line[i]!, b = line[i + 1]!, count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)); for (let s = 0; s < count; s++) out.push([a[0] + (b[0] - a[0]) * s / count, a[1] + (b[1] - a[1]) * s / count]); }
	if (line.length) out.push(line[line.length - 1]!);
	return out;
}

/** Marching squares on a lattice field (inside where ≥ 0), stitched into closed rings. Lattice borders count as
 * outside, so every ring closes. Saddles follow the cell's mean. Rings are simplified to `tolerance` cells. */
function contourPath(field: (k: number) => number, cols: number, rows: number, place: (x: number, y: number) => MapPoint, tolerance: number, minimumArea = 6): string {
	const values = new Float32Array(cols * rows);
	for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) values[j * cols + i] = i <= 0 || j <= 0 || i >= cols - 1 || j >= rows - 1 ? -1 : field(j * cols + i);
	// Edge keys: horizontal edge (i,j)-(i+1,j) is 2*(j*cols+i); vertical edge (i,j)-(i,j+1) is 2*(j*cols+i)+1.
	const next = new Int32Array(2 * cols * rows).fill(-1), px = new Float32Array(2 * cols * rows), py = new Float32Array(2 * cols * rows), starts: number[] = [];
	const cross = (key: number, i: number, j: number, horizontal: boolean) => {
		const a = values[j * cols + i]!, b = horizontal ? values[j * cols + i + 1]! : values[(j + 1) * cols + i]!, t = a / (a - b);
		px[key] = horizontal ? i + t : i; py[key] = horizontal ? j : j + t;
		return key;
	};
	const corners = [0, 0, 0, 0], inn = [false, false, false, false], edges = [0, 0, 0, 0], entries: number[] = [], exits: number[] = [];
	const link = (from: number, to: number) => { next[from] = to; starts.push(from); };
	for (let j = 0; j + 1 < rows; j++) for (let i = 0; i + 1 < cols; i++) {
		corners[0] = values[j * cols + i]!; corners[1] = values[j * cols + i + 1]!; corners[2] = values[(j + 1) * cols + i + 1]!; corners[3] = values[(j + 1) * cols + i]!;
		let count = 0; for (let c = 0; c < 4; c++) { inn[c] = corners[c]! >= 0; if (inn[c]) count++; }
		if (count === 0 || count === 4) continue;
		// Clockwise (y down) edges: top, right, bottom, left; each joins corner e and e+1.
		entries.length = 0; exits.length = 0;
		for (let e = 0; e < 4; e++) { const a = inn[e]!, b = inn[(e + 1) % 4]!; if (!a && b) entries.push(e); else if (a && !b) exits.push(e); }
		const key = (e: number) => e === 0 ? cross(2 * (j * cols + i), i, j, true) : e === 1 ? cross(2 * (j * cols + i + 1) + 1, i + 1, j, false) : e === 2 ? cross(2 * ((j + 1) * cols + i), i, j + 1, true) : cross(2 * (j * cols + i) + 1, i, j, false);
		for (let e = 0; e < 4; e++) edges[e] = inn[e] !== inn[(e + 1) % 4] ? key(e) : -1;
		// A segment enters across an edge going from outside to inside clockwise and leaves at the next edge going
		// from inside to outside, keeping the inside on its right. Saddles pair by the cell's mean.
		if (entries.length === 1) { link(edges[entries[0]!]!, edges[exits[0]!]!); continue; }
		const centre = (corners[0] + corners[1] + corners[2] + corners[3]) / 4 >= 0;
		for (const e of entries) {
			const following = exits.find(x => (x - e + 4) % 4 === 1)!, other = exits.find(x => x !== following)!;
			link(edges[e]!, edges[centre ? other : following]!);
		}
	}
	const parts: string[] = [], seen = new Uint8Array(2 * cols * rows), number = (x: number) => String(Math.round(x * 1e6) / 1e6);
	for (const start of starts) {
		if (seen[start]) continue;
		const ring: [number, number][] = []; let key = start;
		while (key >= 0 && !seen[key]) { seen[key] = 1; ring.push([px[key]!, py[key]!]); key = next[key]!; }
		if (ring.length < 3) continue;
		// Speckles of a cell or two are noise, not landform: leave them to the tone beneath.
		let area = 0; for (let i = 0; i < ring.length; i++) { const a = ring[i]!, b = ring[(i + 1) % ring.length]!; area += a[0] * b[1] - b[0] * a[1]; }
		if (Math.abs(area) / 2 < minimumArea) continue;
		const kept = chaikin(simplify(ring, tolerance));
		if (kept.length < 3) continue;
		parts.push(`M${kept.map(([x, y]) => place(x, y).map(number).join(',')).join('L')}Z`);
	}
	return parts.join('');
}

/** Removes ring points closer than `tolerance` to the chord of their kept neighbours. */
function simplify(ring: readonly [number, number][], tolerance: number): [number, number][] {
	const out: [number, number][] = [];
	for (let i = 0; i < ring.length; i++) {
		const a = out.length ? out[out.length - 1]! : ring[ring.length - 1]!, p = ring[i]!, b = ring[(i + 1) % ring.length]!;
		const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
		const d = length ? Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / length : Math.hypot(p[0] - a[0], p[1] - a[1]);
		if (d >= tolerance) out.push(p);
	}
	return out;
}

/** One corner-cutting pass: removes the lattice's stair steps while keeping crests and folds crisp at map scale. */
function chaikin(ring: readonly [number, number][]): [number, number][] {
	const out: [number, number][] = [];
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
		out.push([a[0] * .75 + b[0] * .25, a[1] * .75 + b[1] * .25], [a[0] * .25 + b[0] * .75, a[1] * .25 + b[1] * .75]);
	}
	return out;
}

/** Exact Euclidean distance (in lattice steps) from every node to the nearest `source` node: two separable passes of
 * the lower-envelope transform. Linear in the lattice size; no source gives infinity. */
function distanceField(cols: number, rows: number, source: (k: number) => boolean): Float32Array {
	const big = 1e20, squared = new Float64Array(cols * rows), line = new Float64Array(Math.max(cols, rows)), result = new Float64Array(Math.max(cols, rows));
	const v = new Int32Array(Math.max(cols, rows)), z = new Float64Array(Math.max(cols, rows) + 1);
	const pass = (length: number) => {
		let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
		for (let q = 1; q < length; q++) {
			let s = ((line[q]! + q * q) - (line[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
			while (s <= z[k]!) { k--; s = ((line[q]! + q * q) - (line[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!); }
			k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
		}
		k = 0;
		for (let q = 0; q < length; q++) { while (z[k + 1]! < q) k++; result[q] = (q - v[k]!) ** 2 + line[v[k]!]!; }
	};
	for (let i = 0; i < cols; i++) { for (let j = 0; j < rows; j++) line[j] = source(j * cols + i) ? 0 : big; pass(rows); for (let j = 0; j < rows; j++) squared[j * cols + i] = result[j]!; }
	const out = new Float32Array(cols * rows);
	for (let j = 0; j < rows; j++) { for (let i = 0; i < cols; i++) line[i] = squared[j * cols + i]!; pass(cols); for (let i = 0; i < cols; i++) out[j * cols + i] = result[i]! >= big ? Infinity : Math.sqrt(result[i]!); }
	return out;
}
