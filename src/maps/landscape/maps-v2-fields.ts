import type { MapPoint } from '../maps-model';
import { random } from '../maps-primitives';

export type Field = (x: number, y: number) => number;
export const clamp = (n: number, min = 0, max = 1): number => Math.max(min, Math.min(max, n));
export const smoothstep = (a: number, b: number, v: number): number => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Seeded lattice gradient noise, roughly [-1, 1]; continuous, so nearby cells stay correlated. */
export function gradientNoise(seed: string): Field {
	const rng = random(seed), perm = Array.from({ length: 256 }, (_, i) => i);
	for (let i = 255; i > 0; i--) { const j = Math.floor(rng() * (i + 1)), swap = perm[i]!; perm[i] = perm[j]!; perm[j] = swap; }
	const angles = perm.map(() => rng() * Math.PI * 2), order = Uint8Array.from(perm), across = Float64Array.from(perm, k => Math.cos(angles[k]!)), down = Float64Array.from(perm, k => Math.sin(angles[k]!));
	// Written out, because the edge field asks for it hundreds of times per point. The order of every operation decides the last digit, and accepted hashes hold it.
	return (x, y) => {
		const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10), left = order[ix & 255]! + iy, right = order[(ix + 1) & 255]! + iy;
		const a = left & 255, b = right & 255, c = (left + 1) & 255, d = (right + 1) & 255;
		const top = (across[a]! * fx + down[a]! * fy) * (1 - u) + (across[b]! * (fx - 1) + down[b]! * fy) * u, bottom = (across[c]! * fx + down[c]! * (fy - 1)) * (1 - u) + (across[d]! * (fx - 1) + down[d]! * (fy - 1)) * u;
		return (top * (1 - v) + bottom * v) * 1.5;
	};
}
/** Fractal sum whose first octave has `frequency` features per map height. */
export function fbm(seed: string, octaves: number, frequency: number, gain = .5): Field {
	const layers = Array.from({ length: octaves }, (_, i) => gradientNoise(`${seed}:${i}`));
	const total = layers.reduce((sum, _, i) => sum + gain ** i, 0);
	return (x, y) => layers.reduce((sum, noise, i) => sum + noise(x * frequency * 2 ** i + i * 17.31, y * frequency * 2 ** i - i * 9.73) * gain ** i, 0) / total;
}

/** Neighbour averaging among `active` cells only, so water never bleeds into land fields. */
export function relax(neighbours: readonly number[][], values: readonly number[], active: readonly boolean[], weight: number, passes: number): number[] {
	let current = [...values];
	for (let pass = 0; pass < passes; pass++) current = current.map((v, i) => {
		if (!active[i]) return v;
		const near = neighbours[i]!.filter(j => active[j]);
		return near.length ? v * (1 - weight) + near.reduce((sum, j) => sum + current[j]!, 0) / near.length * weight : v;
	});
	return current;
}
/** Rank-preserving redistribution: the active cell at quantile u takes `target(u)`. The spatial
 * structure (what is higher, wetter) stays simulated; the recipe decides how much of each there is. */
export function reshape(values: readonly number[], active: readonly boolean[], target: (quantile: number) => number): number[] {
	const order = values.flatMap((_, i) => active[i] ? [i] : []).sort((a, b) => values[a]! - values[b]! || a - b), out = [...values];
	order.forEach((i, rank) => { out[i] = target(order.length > 1 ? rank / (order.length - 1) : .5); });
	return out;
}
/** Least-squares plane through each cell and its neighbours: the field's gradient per unit of
 * `points` space, and its magnitude as slope. One shared definition for classification and relief. */
export function gradient(points: readonly (readonly [number, number])[], neighbours: readonly number[][], values: readonly number[]): { x: number[]; y: number[]; slope: number[] } {
	const x: number[] = [], y: number[] = [], slope: number[] = [];
	for (let i = 0; i < values.length; i++) {
		let xx = 0, xy = 0, yy = 0, xv = 0, yv = 0;
		for (const j of neighbours[i]!) { const dx = points[j]![0] - points[i]![0], dy = points[j]![1] - points[i]![1], dv = values[j]! - values[i]!; xx += dx * dx; xy += dx * dy; yy += dy * dy; xv += dx * dv; yv += dy * dv; }
		const det = xx * yy - xy * xy, gx = Math.abs(det) > 1e-18 ? (xv * yy - yv * xy) / det : 0, gy = Math.abs(det) > 1e-18 ? (yv * xx - xv * xy) / det : 0;
		x.push(gx); y.push(gy); slope.push(Math.hypot(gx, gy));
	}
	return { x, y, slope };
}
/** A corner carries the mean of the cells meeting there, so neighbouring cells share its value and
 * the field is continuous across every cell edge. */
export function cornerValues(cells: readonly number[][], values: readonly number[]): number[] {
	return cells.map(touching => touching.reduce((sum, i) => sum + values[i]!, 0) / (touching.length || 1));
}
/** Multi-source breadth-first hop count; unreachable cells stay Infinity. */
export function hops(neighbours: readonly number[][], source: readonly boolean[]): number[] {
	const distance = source.map(s => s ? 0 : Infinity), queue = distance.flatMap((v, i) => v === 0 ? [i] : []);
	for (let k = 0; k < queue.length; k++) for (const j of neighbours[queue[k]!]!) if (distance[j] === Infinity) { distance[j] = distance[queue[k]!]! + 1; queue.push(j); }
	return distance;
}
/** Connected same-label cell groups in first-index order. Empty labels are outside every group. */
export function components(neighbours: readonly number[][], labels: readonly string[]): number[][] {
	const seen = labels.map(label => !label), groups: number[][] = [];
	for (let start = 0; start < labels.length; start++) {
		if (seen[start]) continue;
		const group = [start]; seen[start] = true;
		for (let k = 0; k < group.length; k++) for (const j of neighbours[group[k]!]!) if (!seen[j] && labels[j] === labels[start]) { seen[j] = true; group.push(j); }
		groups.push(group);
	}
	return groups;
}
/** A cell with fewer than two like neighbours adopts the label most of its neighbours share. */
export function majority(neighbours: readonly number[][], labels: readonly string[], adoptable: (label: string, cell: number) => boolean): string[] {
	return labels.map((label, i) => {
		if (!label) return label;
		const near = neighbours[i]!.filter(j => labels[j]), tally = new Map<string, number>();
		if (near.filter(j => labels[j] === label).length >= 2) return label;
		for (const j of near) tally.set(labels[j]!, (tally.get(labels[j]!) ?? 0) + 1);
		const best = [...tally].filter(([other]) => other !== label && adoptable(other, i)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
		return best && best[1] >= Math.max(2, Math.ceil(near.length / 2)) ? best[0] : label;
	});
}
/** Groups below their label's minimum join the neighbour sharing the most weighted border.
 * `affinity` 0 forbids a merge, so physically constrained labels never absorb unqualified cells;
 * `similarity` weighs each shared border by how alike the two cells physically are. */
export function mergeSmall(neighbours: readonly number[][], labels: readonly string[], minimum: (label: string) => number, affinity: (from: string, to: string) => number,
	similarity: (cell: number, neighbour: number) => number = () => 1, adoptable: (label: string, cell: number) => boolean = () => true): string[] {
	const out = [...labels];
	for (let pass = 0; pass < 8; pass++) {
		const small = components(neighbours, out).filter(group => group.length < minimum(out[group[0]!]!)).sort((a, b) => a.length - b.length || a[0]! - b[0]!);
		let changed = false;
		for (const group of small) {
			const label = out[group[0]!]!, tally = new Map<string, number>();
			for (const i of group) for (const j of neighbours[i]!) { const other = out[j]!; if (other && other !== label) tally.set(other, (tally.get(other) ?? 0) + affinity(label, other) * similarity(i, j)); }
			const best = [...tally].filter(([target, score]) => score > 0 && group.every(i => adoptable(target, i))).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
			if (best) { for (const i of group) out[i] = best[0]; changed = true; }
		}
		if (!changed) break;
	}
	return out;
}

/** Scattered samples of an inherited field, looked up in physical-aspect space through a grid. */
export function sampler(samples: readonly { point: MapPoint; value: number }[], aspect: number): { nearest(p: MapPoint): number; blend(p: MapPoint): number; /** The `k` nearest samples and how far they are, nearest first. */ near(p: MapPoint, k: number): { i: number; d: number }[] } {
	const size = Math.sqrt(aspect / samples.length) * 1.5, columns = Math.max(1, Math.ceil(aspect / size)), rows = Math.max(1, Math.ceil(1 / size)), squares: number[][] = Array.from({ length: columns * rows }, () => []);
	const column = (x: number) => Math.max(0, Math.min(columns - 1, Math.floor(x / size))), row = (y: number) => Math.max(0, Math.min(rows - 1, Math.floor(y / size)));
	samples.forEach((s, i) => squares[row(s.point[1]) * columns + column(s.point[0] * aspect)]!.push(i));
	/** The `k` nearest samples, nearest first: squares in growing rings until the ring reached is farther than the k-th found. */
	const near = (p: MapPoint, k: number): { i: number; d: number }[] => {
		const x = p[0] * aspect, y = p[1], cx = column(x), cy = row(y), found: { i: number; d: number }[] = [], order = (a: { i: number; d: number }, b: { i: number; d: number }) => a.d - b.d || a.i - b.i;
		for (let r = 0; r <= Math.max(columns, rows); r++) {
			for (let gy = cy - r; gy <= cy + r; gy++) for (let gx = cx - r; gx <= cx + r; gx++) {
				if (gx < 0 || gy < 0 || gx >= columns || gy >= rows || Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;
				for (const i of squares[gy * columns + gx]!) found.push({ i, d: Math.hypot(samples[i]!.point[0] * aspect - x, samples[i]!.point[1] - y) });
			}
			if (found.length >= k && found.sort(order)[k - 1]!.d <= r * size) break;
		}
		return found.sort(order).slice(0, k);
	};
	return { near, nearest: p => samples[near(p, 1)[0]!.i]!.value, blend: p => {
		const list = near(p, 4); if (list[0]!.d < 1e-9) return samples[list[0]!.i]!.value;
		let sum = 0, weight = 0; for (const { i, d } of list) { sum += samples[i]!.value / (d * d); weight += 1 / (d * d); } return sum / weight;
	} };
}
/** Samples beside a place that a `surface` reads, and those its slope at one sample is taken from. */
const SURFACE_NEAR = 12, SURFACE_SLOPE = 8;
/** The same samples as one smooth surface: every sample carries the slope of the ground around it, and those planes are blended with
 * weights that fade to nothing at the farthest sample read. It passes through the samples as `blend` does, but a slope stays a slope
 * between them, where `blend` leaves a flat step around each sample that water then stands on. */
export function surface(samples: readonly { point: MapPoint; value: number }[], aspect: number): (p: MapPoint) => number {
	const read = sampler(samples, aspect), slopes = new Array<[number, number] | undefined>(samples.length);
	const slopeAt = (i: number): [number, number] => slopes[i] ??= (() => {
		const { point: [x, y], value } = samples[i]!, near = read.near(samples[i]!.point, SURFACE_SLOPE + 1).filter(item => item.i !== i && item.d > 1e-9); if (near.length < 2) return [0, 0] as [number, number];
		let xx = 0, xy = 0, yy = 0, xv = 0, yv = 0;
		for (const { i: j, d } of near) { const w = 1 / (d * d), dx = (samples[j]!.point[0] - x) * aspect, dy = samples[j]!.point[1] - y, dv = samples[j]!.value - value; xx += w * dx * dx; xy += w * dx * dy; yy += w * dy * dy; xv += w * dx * dv; yv += w * dy * dv; }
		// Samples in one line say nothing about the slope across it: there it is level.
		const level = .02 * (xx + yy), det = (xx + level) * (yy + level) - xy * xy; return [(xv * (yy + level) - yv * xy) / det, (yv * (xx + level) - xv * xy) / det] as [number, number];
	})();
	return p => {
		const near = read.near(p, SURFACE_NEAR + 1); if (near[0]!.d < 1e-9) return samples[near[0]!.i]!.value;
		const reach = near.length > SURFACE_NEAR ? near[SURFACE_NEAR]!.d : near[near.length - 1]!.d * 1.5; let sum = 0, weight = 0;
		for (const { i, d } of near) { if (d >= reach) continue; const w = ((reach - d) / (reach * d)) ** 2, [sx, sy] = slopeAt(i), s = samples[i]!; sum += w * (s.value + sx * (p[0] - s.point[0]) * aspect + sy * (p[1] - s.point[1])); weight += w; }
		return weight ? sum / weight : samples[near[0]!.i]!.value;
	};
}
/** A change to a field, less its own mean around each sample the field came from: it varies the ground between the samples and moves none of
 * them, so nothing drifts however many maps hand it on. */
export function centred(sites: readonly MapPoint[], active: readonly boolean[], change: readonly number[], samples: readonly { point: MapPoint; value: number }[], aspect: number): number[] {
	const read = sampler(samples, aspect), sums = samples.map(() => 0), counts = samples.map(() => 0);
	sites.forEach((p, i) => { if (!active[i]) return; const k = read.near(p, 1)[0]!.i; sums[k]! += change[i]!; counts[k]!++; });
	const means = samples.flatMap((s, k) => counts[k] ? [{ point: s.point, value: sums[k]! / counts[k] }] : []); if (!means.length) return [...change];
	const mean = sampler(means, aspect); return change.map((v, i) => active[i] ? v - mean.blend(sites[i]!) : v);
}
