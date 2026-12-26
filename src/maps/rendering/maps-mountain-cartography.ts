import { mountainCartographySupported, type MapDocument, type MapPoint } from '../maps-model';
import { fbm, smoothstep } from '../landscape/maps-v2-fields';
import { random } from '../maps-primitives';
import { cartographyFootprint } from './maps-cartography-footprint';
import { dryShare, lushShare, snowDepth, snowField, snowShare } from './maps-climate-cover';
import { contourPath } from './maps-contour-path';
import { type PolygonArea } from '../landscape/maps-v2-mesh';
import type { PhysicalPath } from './maps-render-model';

/** Stacked opaque stone tones, darkest first. Each later tone paints the region at least that bright, so the final
 * colour of every point is its own tone and no seam can open between neighbouring faces. */
export const MOUNTAIN_TONES = 8;
/** The light at which each tone of snow begins, darkest first: as many steps as the stone has over the same faces, so snow keeps every ridge. */
const SNOW_LIGHT = [-Infinity, .32, .43, .53, .62, .74] as const;
/**
 * An illustrated mountain massif inside every placed Mountain area. Like Forest canopy, the artwork is guided by the map and not
 * constructed from it. Every connected part is one mass of rock: it rises from its own edge and from the rivers that cross it,
 * and is carved by the valleys that drain it, so branching valleys, connected ridges and spurs belong to one landform. Worn
 * summits stand along the crest; accepted heights only bias how steeply the ground rises. The surface is viewed obliquely from the
 * south under one low light from the west, and is painted as stacked stone tones. Texture belongs to the form: patches of warm and
 * cool stone, rubble and cracks lie thickest low on the slopes and in the gullies and thin out towards the summits, and the
 * green of the land climbs the hollows in broken patches. The climate of the ground colours that finished form and never shapes it.
 * Nothing is stored, physical data are unchanged and the existing presentation cache owns the result. Hidden or off consumers never call this.
 */
/** What the illustration reads of the accepted ground at a point: its height, whether it is mountain rock, and its climate (a mild one where none is given). */
export interface MountainGround { height: number; rock: boolean; temperature?: number; moisture?: number; }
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
	const steps = (name: string, count: number) => Array.from({ length: count }, (_, i) => `mountain-${name}-${i}`);
	const order = [...steps('foot', 4), 'mountain-hill-shade', 'mountain-hill-light', 'mountain-bare-shade', 'mountain-bare-light', ...steps('tone', MOUNTAIN_TONES), ...steps('dry', 3), ...steps('warm', 2), ...steps('cool', 2), ...steps('scree', 2),
		'mountain-crack-dark', 'mountain-crack-light', ...steps('green', 4), 'mountain-cold', ...steps('snow', SNOW_LIGHT.length)];
	return order.flatMap(kind => merged.has(kind) ? [{ layer: 'cartography', kind, path: merged.get(kind)!.join(''), clipShape: footprint.clipShape }] : []);
}

/** One connected part of the Mountain footprint, composed as one massif on its own bounded lattice. */
function composeMassif(doc: MapDocument, part: PolygonArea, partIndex: number, clipShape: string, sample: ((p: MapPoint) => MountainGround | null) | null): PhysicalPath[] {
	const extent = doc.generator.v2!.recipe.extent, regional = doc.scale === 'region', W = extent.widthKm, Hk = extent.heightKm;
	// A bounded lattice over the footprint's own box, in kilometres; its ceiling bounds work and path size.
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const [x, y] of part.outer) { minX = Math.min(minX, x * W); maxX = Math.max(maxX, x * W); minY = Math.min(minY, y * Hk); maxY = Math.max(maxY, y * Hk); }
	const boxKm = Math.max(maxX - minX, maxY - minY);
	if (!(boxKm > 0)) return [];
	const g = Math.max(regional ? .09 : .7, boxKm / 340, Math.sqrt((maxX - minX) * (maxY - minY) / 90000));
	const cols = Math.ceil((maxX - minX) / g) + 3, rows = Math.ceil((maxY - minY) / g) + 3, x0 = minX - g, y0 = minY - g, n = cols * rows;
	const at = (i: number, j: number): MapPoint => [(x0 + i * g) / W, (y0 + j * g) / Hk];
	const inside = new Uint8Array(n), clear = new Float32Array(n);
	// The area row by row, by where its outline and its holes cross each row: the same ground as asking for every point.
	for (let j = 0; j < rows; j++) {
		const y = at(0, j)[1], crossings: number[] = [];
		for (const ring of [part.outer, ...part.holes]) for (let q = 0, p = ring.length - 1; q < ring.length; p = q++) { const a = ring[q]!, b = ring[p]!; if ((a[1] > y) !== (b[1] > y)) crossings.push((a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) * W); }
		crossings.sort((a, b) => a - b);
		for (let c = 0; c + 1 < crossings.length; c += 2) for (let i = Math.max(0, Math.ceil((crossings[c]! - x0) / g)); i < cols && x0 + i * g < crossings[c + 1]!; i++) inside[j * cols + i] = 1;
	}
	// The massif's silhouette is the accepted mountain rock inside the footprint, lightly smoothed, so the
	// illustration and the native terrain present the same mountain; the rest of the area stays ordinary ground.
	// An area with little or no rock (an authored Mountain on lower ground) is illustrated across its footprint.
	const height = new Float32Array(n), rock = new Float32Array(n), warmth = new Float32Array(n).fill(.5), damp = new Float32Array(n).fill(.5);
	let footprintCount = 0, rockCount = 0;
	// The ground is read at every second point both ways, which is still finer than its cells, and shared by the points between.
	const take = (k: number, v: MountainGround | null | undefined) => { height[k] = v?.height ?? 0; warmth[k] = v?.temperature ?? .5; damp[k] = v?.moisture ?? .5; rock[k] = v?.rock ? 1 : 0; };
	const known = new Uint8Array(n);
	for (let j = 0; j < rows; j += 2) for (let i = 0; i < cols; i += 2) {
		const k = j * cols + i; if (!(inside[k] || (i + 1 < cols && inside[k + 1]) || (j + 1 < rows && (inside[k + cols] || (i + 1 < cols && inside[k + cols + 1]))) || (i > 0 && inside[k - 1]) || (j > 0 && inside[k - cols]))) continue;
		const v = sample?.(at(i, j)); if (v) { take(k, v); known[k] = 1; }
	}
	for (let k = 0; k < n; k++) if (inside[k]) {
		const i = k % cols, j = Math.floor(k / cols), odd = i % 2, low = j % 2;
		if (odd || low) {
			const a = k - odd - low * cols, b = Math.min(a + 2 * odd, a - (a % cols) + cols - 1), c = a + 2 * low * cols, d = c + b - a;
			if (d < n && known[a] && known[b] && known[c] && known[d]) { for (const field of [height, warmth, damp]) field[k] = (field[a]! + field[b]! + field[c]! + field[d]!) / 4; rock[k] = rock[a]!; }
			else take(k, sample?.(at(i, j)));
		} else if (!known[k]) take(k, sample?.(at(i, j)));
		footprintCount++; if (rock[k]) rockCount++;
	}
	for (let k = 0; k < n; k++) if (!inside[k]) rock[k] = 0;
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
	// The size of one mountain, in lattice steps: bounded by the map, so that a very wide massif is a range of mountains and not one of them.
	const size = Math.max(5, Math.min(reachCells * 1.5, Math.max(W, Hk) * (regional ? .075 : .05) / g));

	// Guidance: accepted heights, normalized within the area. They bias the composition; they never draw it.
	const guide = new Float32Array(n);
	let low = Infinity, high = -Infinity;
	for (let k = 0; k < n; k++) if (inside[k]) { const v = height[k]!; guide[k] = v; low = Math.min(low, v); high = Math.max(high, v); }
	for (let k = 0; k < n; k++) guide[k] = inside[k] && high - low > 1e-6 ? (guide[k]! - low) / (high - low) : 0;
	// The map's rivers run through the massif in valleys of their own.
	const wet = new Uint8Array(n);
	const mark = (a: MapPoint, b: MapPoint) => {
		const steps = Math.ceil(Math.hypot((b[0] - a[0]) * W, (b[1] - a[1]) * Hk) / (g * .5)) + 1;
		for (let s = 0; s <= steps; s++) {
			const i = Math.round(((a[0] + (b[0] - a[0]) * s / steps) * W - x0) / g), j = Math.round(((a[1] + (b[1] - a[1]) * s / steps) * Hk - y0) / g);
			if (i >= 0 && j >= 0 && i < cols && j < rows) wet[j * cols + i] = 1;
		}
	};
	for (const f of doc.layers.find(l => l.kind === 'rivers')?.features ?? []) if (f.geometry.type === 'polyline') for (let r = 0; r + 1 < f.geometry.points.length; r++) mark(f.geometry.points[r]!, f.geometry.points[r + 1]!);
	const riverDistance = wet.some(Boolean) ? distanceField(cols, rows, k => wet[k] === 1) : null;

	// 1. One mass of rock, carved by the valleys that drain it. Hard and soft rock, and a little the accepted heights, decide how steeply it rises.
	const facet = Math.max(4, reachCells * .1), relief = blur(guide, cols, rows, Math.max(1, Math.round(reachCells * .12)), 2);
	const hard = fbm(`${seed}:mountain-hard`, 2, 1), bent = fbm(`${seed}:mountain-bent`, 2, 1), rise = new Float32Array(n), carved = new Float32Array(n);
	for (let k = 0; k < n; k++) if (inside[k]) {
		const i = k % cols, j = Math.floor(k / cols);
		carved[k] = Math.min(clear[k]! / g, riverDistance ? riverDistance[k]! * 1.6 : Infinity);
		rise[k] = Math.max(.35, .9 + .2 * relief[k]! + hard(i / size * 1.1, j / size * 1.1) + .5 * bent(i / facet * .8, j / facet * .8));
	}
	carveValleys(carved, inside, wet, rise, cols, rows, facet * facet, rng);
	let form = blur(carved, cols, rows, 1, 1);

	// 2. Worn summits along the crest, the highest ground first, with saddles between them.
	const ranked: { k: number; v: number }[] = [], summits: { x: number; y: number; size: number }[] = [], swell = new Float32Array(n);
	for (let j = 2; j < rows - 2; j += 2) for (let i = 2; i < cols - 2; i += 2) {
		const k = j * cols + i, v = form[k]!;
		if (inside[k] && v > size * .16 && [-2, 2, -2 * cols, 2 * cols, -2 * cols - 2, -2 * cols + 2, 2 * cols - 2, 2 * cols + 2].every(o => v >= form[k + o]! * .93)) ranked.push({ k, v: v * (.75 + .5 * rng()) });
	}
	ranked.sort((a, b) => b.v - a.v || a.k - b.k);
	for (const { k } of ranked) {
		const x = k % cols, y = Math.floor(k / cols), space = size * .7 * (.75 + .6 * rng());
		if (summits.length < 80 && summits.every(t => Math.hypot(t.x - x, t.y - y) > space)) summits.push({ x, y, size: .7 + .3 * rng() });
	}
	const spread = size * .45, far = spread * 3.5;
	for (const t of summits) for (let j = Math.max(0, Math.floor(t.y - far)); j <= Math.min(rows - 1, t.y + far); j++) for (let i = Math.max(0, Math.floor(t.x - far)); i <= Math.min(cols - 1, t.x + far); i++) {
		const k = j * cols + i, d = Math.hypot(t.x - i, t.y - j) / spread; if (inside[k] && d < 3.5) swell[k] = Math.max(swell[k]!, t.size * 1.06 / Math.cosh(d * 1.15));
	}
	form = form.map((v, k) => v * (.57 + .645 * swell[k]!));

	// 3. Broken slopes: crags, ledges and gullies, rough in some places and calmer in others, and calmest near the summits.
	const cragA = fbm(`${seed}:mountain-crag-a`, 4, 1, .62), cragB = fbm(`${seed}:mountain-crag-b`, 3, 1, .6), calm = fbm(`${seed}:mountain-calm`, 2, 1), bendA = fbm(`${seed}:mountain-bend-a`, 2, 1), bendB = fbm(`${seed}:mountain-bend-b`, 2, 1);
	const crag = new Float32Array(n); let highest = 0;
	for (let k = 0; k < n; k++) if (inside[k]) {
		const u = k % cols / size * 2.6, v = Math.floor(k / cols) / size * 2.6, wu = u + .55 * bendA(u, v), wv = v + .55 * bendB(u, v), base = form[k]!; highest = Math.max(highest, base);
		crag[k] = ((1 - Math.abs(cragA(wu, wv)) * 2.4) * .6 + cragB(wu * 2.7, wv * 2.1) * .75 - .2) * (.55 + .75 * smoothstep(-.35, .4, calm(u * .45, v * .45))) * (1.25 - .28 * smoothstep(.12, .6, base / size));
		form[k] = Math.max(0, base + size * .085 * crag[k]! * Math.min(1, base / (size * .2)));
	}

	// 4. The surface, never higher than the rock behind it, so that no summit is cut off by the outline. An area without rock of its own
	// is hills: the same form at a fraction of the height, with rounded knolls across it.
	const lift = .88, stand = .2 + .8 * stature, peak = Math.max(1, highest * 1.08) * g * stand, surface = new Float32Array(n), own = new Float32Array(n), knolls = fbm(`${seed}:mountain-knolls`, 2, 1);
	for (let i = 0; i < cols; i++) {
		let open = 0;
		for (let j = 0; j < rows; j++) {
			const k = j * cols + i; if (!inside[k]) { open = 0; continue; }
			open++; let h = form[k]! * 1.08 * g * stand;
			if (stature < 1) { const q = Math.max(0, knolls(i * g / (reach * .5), j * g / (reach * .5)) + .1); h += peak * 2.2 * (1 - stature) * q * q * Math.min(1, clear[k]! / reach * 2.5); }
			surface[k] = Math.min(h, open * g * .97 / lift);
			// How high a place is on its own mountain: a low range beside a high one still has stone on its tops.
			own[k] = Math.min(1, stature * (.45 * h / peak + .6 * (1 - Math.exp(-h / (size * g * .3 * stand)))) + (1 - stature) * h / (peak * 1.25));
		}
	}

	// 5. One low light from the west and a little from the front. The whole side of a ridge is light or dark, and the rock on it varies that.
	const lattice = (field: Float32Array, i: number, j: number) => field[Math.max(0, Math.min(rows - 1, j)) * cols + Math.max(0, Math.min(cols - 1, i))]!;
	// The low slopes of hills take the light as clearly as steep rock does.
	const flat = .1 + .22 * stature, broad = blur(surface, cols, rows, Math.max(1, Math.round(facet * .5)), 2), near = blur(surface, cols, rows, Math.max(1, Math.round(facet * .7)), 2);
	const light = (field: Float32Array, i: number, j: number) => { const x = (lattice(field, i + 1, j) - lattice(field, i - 1, j)) / (2 * g), y = (lattice(field, i, j + 1) - lattice(field, i, j - 1)) / (2 * g); return Math.tanh((x * .95 + y * .5) / Math.hypot(x, y, flat) * 1.45); };
	const shade = new Float32Array(n), steepness = new Float32Array(n), hollows = new Float32Array(n);
	for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
		const k = j * cols + i; if (!inside[k]) continue;
		shade[k] = .46 + .25 * light(surface, i, j) + .17 * light(broad, i, j) + .32 * (own[k]! - .45) + .1 * crag[k]!;
		steepness[k] = 1 - 1 / Math.hypot(1.5 * (lattice(surface, i + 1, j) - lattice(surface, i - 1, j)) / (2 * g), 1.5 * (lattice(surface, i, j + 1) - lattice(surface, i, j - 1)) / (2 * g), 1);
		// Lower than the ground around it: the gullies and hollows between the spurs.
		hollows[k] = Math.max(-1, Math.min(1, (near[k]! - surface[k]!) / (size * g * .05)));
	}
	// Floating horizon, near rows first: farther ground shows only above what is drawn in front of it.
	const screenShade = new Float32Array(n).fill(NaN), screenLevel = new Float32Array(n).fill(NaN), screenSteep = new Float32Array(n), screenHollow = new Float32Array(n);
	for (let i = 0; i < cols; i++) {
		let horizon = rows, previous: { y: number; s: number; l: number; e: number } | null = null;
		for (let j = rows - 1; j >= 0; j--) {
			const k = j * cols + i; if (!inside[k]) { previous = null; continue; }
			const y = j - surface[k]! * lift / g, s = shade[k]!, l = own[k]!, e = steepness[k]!;
			if (y < horizon) {
				const bottom = previous ? horizon : Math.min(horizon, j + 1);
				for (let r = Math.max(0, Math.ceil(y)); r < Math.min(rows, bottom); r++) {
					const f = previous && previous.y > y ? Math.max(0, Math.min(1, (previous.y - r) / (previous.y - y))) : 1, target = r * cols + i;
					screenShade[target] = previous ? previous.s + (s - previous.s) * f : s; screenLevel[target] = previous ? previous.l + (l - previous.l) * f : l; screenSteep[target] = previous ? previous.e + (e - previous.e) * f : e; screenHollow[target] = hollows[k]!;
				}
				horizon = y; previous = { y, s, l, e };
			} else previous = null;
		}
	}
	// Hills keep green slopes: stone shows only on their higher, rockier tops.
	const across = (k: number) => k % cols / size, down = (k: number) => Math.floor(k / cols) / size;
	const footEdge = fbm(`${seed}:mountain-foot`, 4, 2, .7), foot = .05 + (1 - stature) * .56, stoned = new Float32Array(n);
	for (let k = 0; k < n; k++) stoned[k] = Number.isNaN(screenLevel[k]!) ? -1 : (screenLevel[k]! - foot - (.06 + .16 * (1 - stature)) * footEdge(across(k), down(k))) * 4;
	const thresholds = [-Infinity, .2, .32, .43, .53, .62, .72, .83];
	const out: PhysicalPath[] = [];
	const emit = (kind: string, field: (k: number) => number) => { const path = contourPath(field, cols, rows, (x, y) => [(x0 + x * g) / W, (y0 + y * g) / Hk], .3, 3, 5); if (path) out.push({ layer: 'cartography', kind, path, clipShape }); };
	// The foot of the range fades into the land in broken steps. The first covers the whole silhouette, so that native rock never shows past the illustration.
	const ragged = fbm(`${seed}:mountain-foot-edge`, 3, 3), footReach = Math.min(reach, size * g) * .32;
	if (stature >= 1) [0, .22, .5, .85].forEach((t, i) => emit(`mountain-foot-${i}`, k => !inside[k] ? -1 : i ? clear[k]! / footReach - t + .22 * ragged(across(k), down(k)) : 1));
	thresholds.forEach((t, tone) => emit(`mountain-tone-${tone}`, tone === 0 ? k => stoned[k]! : k => Number.isNaN(screenShade[k]!) ? -1 : Math.min(screenShade[k]! - t, stoned[k]!)));
	// The climate is the ground's own at the place a face is drawn, so the massif agrees with the land around it. In a mild
	// one every share below is neutral and the stone is drawn as it is.
	const snow = new Float32Array(n), dry = new Float32Array(n), lush = new Float32Array(n), fall = snowField(doc);
	let snowy = false, arid = false;
	// Steep is what is steep on this massif: a Country's broad ranges and a Region's single one bare the same share of rock.
	const faces: number[] = []; for (let k = 0; k < n; k += 3) if (screenSteep[k]! > 0) faces.push(screenSteep[k]!);
	faces.sort((a, b) => a - b); const gentle = faces[Math.floor(faces.length * .45)] ?? 0, sheer = Math.max(gentle + .02, faces[Math.floor(faces.length * .95)] ?? 1);
	for (let k = 0; k < n; k++) if (inside[k]) {
		const share = snowShare(warmth[k]!); dry[k] = dryShare(damp[k]!, warmth[k]!); lush[k] = lushShare(damp[k]!, warmth[k]!);
		// Snow follows the form: it gathers on the tops first and on every face the light reaches, and the dark side of each ridge
		// stays rock, the steeper the barer. The drifts of the ground only roughen its edge, so they never hide a ridge.
		const lit = screenLevel[k]! > .02 ? screenShade[k]! : .6;
		snow[k] = share > .2 ? snowDepth(share, fall(at(k % cols, Math.floor(k / cols))) * .4) + .34 * share + .5 * ((screenLevel[k]! || 0) - .3) * (1 - share * .7) - .8 * (1 - smoothstep(.14, .4, lit)) - .24 * smoothstep(gentle, sheer, screenSteep[k]!) : -1;
		snowy ||= snow[k]! > 0; arid ||= dry[k]! > .2;
	}
	const stone = (k: number) => stature >= 1 ? inside[k] ? 1 : -1 : stoned[k]!;
	if (arid) [.2, .45, .7].forEach((t, i) => emit(`mountain-dry-${i}`, k => Math.min((dry[k]! - t) * 4, stone(k))));
	// 6. Texture that belongs to the form. Each field is read once and drawn at a few depths. `worn` is where rubble and cracks gather: low on the slopes
	// and in the gullies. The summits stay clean rock. Dry country has less of the cool stone and the cracks, which would read as spots there.
	const hueA = fbm(`${seed}:mountain-hue-a`, 4, 1, .6), hueB = fbm(`${seed}:mountain-hue-b`, 4, 1, .6), crackA = fbm(`${seed}:mountain-crack-a`, 3, 1, .6), crackB = fbm(`${seed}:mountain-crack-b`, 3, 1, .6), growth = fbm(`${seed}:mountain-growth`, 5, 3.4, .66);
	const warm = new Float32Array(n).fill(-1), cool = new Float32Array(n).fill(-1), scree = new Float32Array(n).fill(-1), dark = new Float32Array(n).fill(-1), pale = new Float32Array(n).fill(-1), green = new Float32Array(n).fill(-1);
	for (let k = 0; k < n; k++) if (inside[k]) {
		const x = across(k), y = down(k), shown = !Number.isNaN(screenLevel[k]!), high = shown ? screenLevel[k]! : 0, lit = shown ? screenShade[k]! : .5, parched = dry[k]!, snowed = snowShare(warmth[k]!);
		if (Math.min(stone(k), stoned[k]!) > 0) {
			const low = 1 - smoothstep(.35, .95, high), hollow = screenHollow[k]!, worn = low * .75 + hollow * .45, crack = (f: typeof hueA, u: number, v: number) => 1 - Math.abs(f(x * u, y * v)) * 5;
			warm[k] = hueA(x * 1.5, y * 2.25) * .8 + .45 * low + .2 * (lit - .5);
			cool[k] = hueB(x * 1.3, y * 1.95) * .7 + .9 * (.5 - lit) + .25 * hollow - .5 * parched;
			scree[k] = hueB(x * 4, y * 6) * .9 + .65 * worn + .06 + .15 * lit - .3 * parched;
			dark[k] = crack(crackA, 7, 3.6) - .74 + .4 * worn + .35 * hueB(x * 2, y * 2) - .22 * parched;
			pale[k] = crack(crackB, 6.4, 3.8) - .8 + .22 * worn + .6 * (lit - .5);
		}
		// The green of the land climbs the hollows and the shaded sides and breaks into patches on its way up: higher in hot, wet country, and not where
		// the land is dry or under snow. Hills are the land's own colour, so there it lies only in patches that never reach their edge.
		green[k] = (stature >= 1 ? .57 - high * 1.25 : Math.min(0, clear[k]! / footReach - .9) * .8 - .1) + growth(x, y * 1.5) * .85 + .35 * (.5 - lit) + .35 * lush[k]! - 2.4 * Math.max(0, Math.max(parched, snowed) - .25);
	}
	([['warm', warm, [.3, .55]], ['cool', cool, [.3, .52]], ['scree', scree, [.5, .72]], ['green', green, [.12, .3, .48, .66]]] as const).forEach(([name, field, depths]) => depths.forEach((t, i) => emit(`mountain-${name}-${i}`, k => field[k]! - t)));
	emit('mountain-crack-dark', k => dark[k]!); emit('mountain-crack-light', k => pale[k]!);
	// Hills below the stone line: translucent light and shade on their rounded slopes, green where the land is.
	if (stature < 1) {
		const hill = (k: number) => Number.isNaN(screenLevel[k]!) ? -1 : Math.min(screenLevel[k]! - .03, foot + .02 - screenLevel[k]!), bare = (k: number) => (Math.max(dry[k]!, snowShare(warmth[k]!)) - .45) * 9;
		emit('mountain-hill-shade', k => Math.min(hill(k), .46 - screenShade[k]!, -bare(k)));
		emit('mountain-hill-light', k => Math.min(hill(k), screenShade[k]! - .62, -bare(k)));
		emit('mountain-bare-shade', k => Math.min(hill(k), .46 - screenShade[k]!, bare(k)));
		emit('mountain-bare-light', k => Math.min(hill(k), screenShade[k]! - .62, bare(k)));
	}
	// Bare rock among snow is cold rock, and the snow is shaded by the same light as the stone beneath it. The foot, which no face covers, is level snow.
	if (snowy) emit('mountain-cold', k => Math.min((snowShare(warmth[k]!) - .4) * 4, stone(k)));
	if (snowy) SNOW_LIGHT.forEach((t, i) => emit(`mountain-snow-${i}`, k => Math.min(snow[k]!, stone(k), i === 0 ? 1 : (screenLevel[k]! > .02 ? screenShade[k]! : .6) - t)));
	return out;
}

/** Carves a rising mass of rock into connected valleys and ridges. Water drains from every place to the edge of the rock or to a river
 * of the map; the more ground drains through a place the gentler it runs, so valleys branch inwards and ridges stay between
 * them. Ground that drains less than `facet` lattice cells keeps a whole slope. A few rounds of the same steps settle the
 * form; work is linear in the lattice. `height` starts as the distance to where water leaves, in lattice steps, and is replaced. */
function carveValleys(height: Float32Array, inside: Uint8Array, wet: Uint8Array, rise: Float32Array, cols: number, rows: number, facet: number, rng: () => number): void {
	const n = cols * rows, around = [-1, 1, -cols, cols, -cols - 1, -cols + 1, cols - 1, cols + 1], length = new Float32Array(n * 8), jx = new Float32Array(n), jy = new Float32Array(n);
	// Places stand a little off the lattice, so that no valley follows its rows.
	for (let k = 0; k < n; k++) { jx[k] = k % cols + (rng() - .5) * .8; jy[k] = Math.floor(k / cols) + (rng() - .5) * .8; }
	const nodes: number[] = [];
	for (let k = 0; k < n; k++) if (inside[k] && !wet[k]) { nodes.push(k); for (let o = 0; o < 8; o++) { const m = k + around[o]!; length[k * 8 + o] = Math.hypot(jx[k]! - jx[m]!, jy[k]! - jy[m]!) || 1; } } else height[k] = 0;
	const receiver = new Int32Array(n).fill(-1), first = new Int32Array(n), next = new Int32Array(n), order = new Int32Array(n), area = new Float32Array(n), run = new Float32Array(n);
	for (let round = 0; round < 10; round++) {
		first.fill(-1); area.fill(1);
		for (const k of nodes) {
			let best = 0, to = -1, l = 1;
			for (let o = 0; o < 8; o++) { const m = k + around[o]!, d = length[k * 8 + o]!, drop = (height[k]! - height[m]!) / d; if (drop > best) { best = drop; to = m; l = d; } }
			receiver[k] = to; run[k] = l; if (to >= 0) { next[k] = first[to]!; first[to] = k; }
		}
		// Every place after the one it drains to.
		let count = 0;
		for (let k = 0; k < n; k++) if (receiver[k]! < 0 && first[k]! >= 0) order[count++] = k;
		for (let q = 0; q < count; q++) for (let c = first[order[q]!]!; c >= 0; c = next[c]!) order[count++] = c;
		for (let q = count - 1; q >= 0; q--) { const k = order[q]!, to = receiver[k]!; if (to >= 0) area[to] = area[to]! + area[k]!; }
		for (let q = 0; q < count; q++) {
			const k = order[q]!, to = receiver[k]!; if (to < 0) continue;
			const target = height[to]! + run[k]! * rise[k]! / Math.sqrt(1 + area[k]! / facet);
			height[k] = Math.max(height[to]! + 1e-4, round ? height[k]! * .35 + target * .65 : target);
		}
	}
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
