import type { MapDocument, MapPoint } from '../maps-model';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { aspectOf, importedLabels, relativeRelief, simulation, spacingOf, type Domain } from './maps-region-v2';
import { semanticResolution } from './maps-v2-recipe';
import { REGION_V2_TERRAIN, mountainous, terrainMinimum } from './maps-v2-taxonomy';
import { components, fbm, gradient } from './maps-v2-fields';

/** What a map tells its child maps about its mountains, beside its heights (link contract 2). Heights alone lose them: whether ground counts as
 * mountain is asked over a couple of kilometres or cells, and a child spreads the same rise over many more of its own. So a parent says where it
 * has mountains, how much they rise, and along which lines, and the child raises crests of its own there until it reads as mountain by itself.
 *
 * All of it is read from the parent's relief and lakes alone. Its climate and cover have no part in it, so changing them leaves this as it was,
 * and no child has a say in it, so two neighbours are given the same crests on both sides of their border. */
export interface MountainGuide {
	/** Relative relief of each cell that is mountain ground, 0 for every other. */ strength: number[];
	/** Crest lines through that ground along its ranges, about a cell apart, beside the map's own spines. Normalized. */ crests: MapPoint[][];
}
/** Crests keep this far from each other and from the map's own spines, in cells, and one ends this close to another. */
const APART = .7, MEETS = .45;
/** Cells across which the direction of a range is read. */
const RANGE = 2;
const guides = new WeakMap<object, { water: object; guide: MountainGuide }>();
export function mountainGuide(doc: MapDocument): MountainGuide {
	const d = simulation(doc, 'boundary', 'domain'), e = simulation(doc, 'elevation', 'elevation'), w = simulation(doc, 'water', 'drainage'), cached = guides.get(e); if (cached?.water === w) return cached.guide;
	const recipe = doc.generator.v2!.recipe, aspect = aspectOf(recipe), points = d.mesh.sites.map(([x, y]): MapPoint => [x * aspect, y]), lake = new Set(w.lakes.flat()), beyond = new Set(d.outside ?? []);
	const ground = d.mask.map((v, i) => (v > 0 || beyond.has(i)) && !lake.has(i)), relief = relativeRelief(d, e.heights, ground, recipe), steepness = semanticResolution(recipe).slope ?? 1, falls = gradient(points, d.mesh.neighbours, e.heights);
	// An imported map's mountains are where its own file has them.
	const shown = importedLabels(doc, d), high = ground.map((dry, i) => dry && (shown ? REGION_V2_TERRAIN[shown[i]!]?.family === 'mountain' : mountainous(e.heights[i]!, falls.slope[i]! * steepness, relief[i])));
	if (!shown) closePockets(d, ground.map((dry, i) => dry && !high[i] && e.heights[i]! >= .5 && relief[i]! >= .05), high, terrainMinimum('highland', d.mask.length) * semanticResolution(recipe).mass);
	const strength = high.map((v, i) => v ? Math.round(Math.max(.05, relief[i]!) * 1e3) / 1e3 : 0);
	const guide = { strength, crests: strength.some(v => v > 0) ? crestLines(d, e.heights, e.ridges, strength, points, falls, aspect, `${doc.generator.seed}:crests`) : [] };
	guides.set(e, { water: w, guide }); return guide;
}
/** Small pockets of high broken ground among mountains are mountain on the map as well: its cover is evened out the same way (`mergeSmall`), and a child asks what the map shows. */
function closePockets(d: Domain, pocket: readonly boolean[], high: boolean[], least: number): void {
	const near = d.mesh.neighbours; for (const group of components(near, pocket.map(v => v ? 'pocket' : ''))) {
		if (group.length >= least) continue; const member = new Set(group), beside = group.flatMap(i => near[i]!.filter(j => !member.has(j)));
		if (beside.filter(j => high[j]).length * 2 > beside.length) for (const i of group) high[i] = true;
	}
}
function crestLines(d: Domain, heights: readonly number[], ridges: readonly MapPoint[][], strength: readonly number[], points: readonly MapPoint[], falls: { x: readonly number[]; y: readonly number[] }, aspect: number, seed: string): MapPoint[][] {
	const n = points.length, near = d.mesh.neighbours, cell = spacingOf(n, aspect), locator = cellLocator(d.mesh, aspect), at = (p: Readonly<MapPoint>) => locator.at([p[0] / aspect, p[1]]), wander = fbm(seed, 2, 1 / (cell * 5));
	// Points of every line laid so far, in squares of one cell.
	const laid = new Map<string, MapPoint[]>(), lay = (line: readonly MapPoint[]) => line.forEach((a, k) => { const b = line[k + 1] ?? a, pieces = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (cell / 4)));
		for (let s = 0; s < pieces; s++) { const p: MapPoint = [a[0] + (b[0] - a[0]) * s / pieces, a[1] + (b[1] - a[1]) * s / pieces], key = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`, list = laid.get(key); if (list) list.push(p); else laid.set(key, [p]); } });
	const beside = (p: Readonly<MapPoint>, reach: number) => { const x = Math.floor(p[0] / cell), y = Math.floor(p[1] / cell); for (let j = y - 2; j <= y + 2; j++) for (let i = x - 2; i <= x + 2; i++) for (const q of laid.get(`${i},${j}`) ?? []) if (Math.hypot(q[0] - p[0], q[1] - p[1]) < reach * cell) return true; return false; };
	const spines = ridges.map(line => line.map(([x, y]): MapPoint => [x * aspect, y])); for (const line of spines) lay(line);
	// The direction of a range is the one its slopes face away from: across the crests that stand there, which is what the map shows. Where they face every way it is the long axis of the ground, and beside a spine of the map's own the spine's. Directions are kept as double angles, where opposite ways along one line are the same.
	const along = new Map<number, [number, number]>(), axis = (i: number): [number, number] => {
		let v = along.get(i); if (v) return v;
		const seen = new Set([i]); let ring = [i]; for (let step = 0; step < RANGE; step++) { const next: number[] = []; for (const a of ring) for (const b of near[a]!) if (!seen.has(b) && strength[b]! > 0) { seen.add(b); next.push(b); } ring = next; }
		let x = 0, y = 0, c = 0, s = 0, total = 0; for (const j of seen) { x += points[j]![0]; y += points[j]![1]; const fx = falls.x[j]!, fy = falls.y[j]!; c -= fx * fx - fy * fy; s -= 2 * fx * fy; total += fx * fx + fy * fy; }
		x /= seen.size; y /= seen.size; c /= total || 1; s /= total || 1;
		let long = 0, tilt = 0, size = 0; for (const j of seen) { const dx = points[j]![0] - x, dy = points[j]![1] - y; long += dx * dx - dy * dy; tilt += 2 * dx * dy; size += dx * dx + dy * dy; }
		c += .3 * long / (size || 1); s += .3 * tilt / (size || 1);
		for (const line of spines) line.slice(1).forEach((b, k) => { const a = line[k]!, dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, ((points[i]![0] - a[0]) * dx + (points[i]![1] - a[1]) * dy) / length)), gap = Math.hypot(points[i]![0] - a[0] - t * dx, points[i]![1] - a[1] - t * dy) / cell;
			if (gap < RANGE) { const weight = 1 - gap / RANGE; c += (dx * dx - dy * dy) / length * weight; s += 2 * dx * dy / length * weight; } });
		v = [c, s]; along.set(i, v); return v;
	};
	const heading = (p: Readonly<MapPoint>, i: number) => { const [c, s] = [i, ...near[i]!.filter(j => strength[j]! > 0)].reduce(([a, b], j) => { const v = axis(j); return [a + v[0], b + v[1]] as [number, number]; }, [0, 0] as [number, number]); return Math.atan2(s, c) / 2 + wander(p[0], p[1]) * .7; };
	const out: MapPoint[][] = [], step = cell / 2, order = strength.flatMap((v, i) => v > 0 ? [i] : []).sort((a, b) => heights[b]! - heights[a]! || a - b);
	for (const start of order) {
		const origin = points[start]!; if (beside(origin, APART)) continue;
		const line: MapPoint[] = [origin], first = heading(origin, start);
		for (const way of [0, Math.PI]) {
			let p = origin, turn = first + way;
			for (let k = 0; k < n; k++) {
				const next: MapPoint = [p[0] + Math.cos(turn) * step, p[1] + Math.sin(turn) * step]; if (next[0] < 0 || next[0] > aspect || next[1] < 0 || next[1] > 1) break;
				const i = at(next); if (!(strength[i]! > 0) || beside(next, MEETS) || line.length > 6 && line.some(q => Math.hypot(q[0] - next[0], q[1] - next[1]) < step * .9)) break;
				if (way) line.unshift(next); else line.push(next);
				const own = heading(next, i); turn = Math.cos(own - turn) < 0 ? own + Math.PI : own; p = next;
			}
		}
		// A mountain of a single cell is a crest across that cell.
		if (line.length < 3) { const reach = cell * .42, a: MapPoint = [origin[0] - Math.cos(first) * reach, origin[1] - Math.sin(first) * reach], b: MapPoint = [origin[0] + Math.cos(first) * reach, origin[1] + Math.sin(first) * reach]; line.splice(0, line.length, a, b); }
		lay(line); out.push(line.map(([x, y]): MapPoint => [Math.min(1, Math.max(0, x / aspect)), Math.min(1, Math.max(0, y))]));
	}
	return out;
}
