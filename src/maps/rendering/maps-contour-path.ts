import type { MapPoint } from '../maps-model';

/** Marching squares on a lattice field (inside where ≥ 0), stitched into closed rings. Lattice borders count as
 * outside, so every ring closes. Saddles follow the cell's mean. Rings are simplified to `tolerance` cells and written with
 * `digits` decimals of the map. */
export function contourPath(field: (k: number) => number, cols: number, rows: number, place: (x: number, y: number) => MapPoint, tolerance: number, minimumArea = 6, digits = 6): string {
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
	const scale = 10 ** digits, parts: string[] = [], seen = new Uint8Array(2 * cols * rows), number = (x: number) => String(Math.round(x * scale) / scale);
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
