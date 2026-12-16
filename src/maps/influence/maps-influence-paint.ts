import { INFLUENCE_CELLS, INFLUENCE_COLUMNS, INFLUENCE_ROWS } from './maps-influence';
import type { MapPoint } from '../maps-model';

/** Painting on the influence grid. Pure and bounded by the grid: a gesture's cost is the cells under it, whatever its length. */
const cellX = (x: number) => (x + .5) / INFLUENCE_COLUMNS, cellY = (y: number) => (y + .5) / INFLUENCE_ROWS;
/** The largest number of cells a gesture touches: round in physical aspect, whatever the frame's shape. */
export function paintInfluenceStroke(cells: Uint8Array, points: readonly MapPoint[], radius: number, aspect: number, value: number): void {
	const line = points.length > 1 ? points : points.length ? [points[0]!, points[0]!] : [];
	line.slice(1).forEach((b, k) => {
		const a = line[k]!, dx = (b[0] - a[0]) * aspect, dy = b[1] - a[1], span = dx * dx + dy * dy, rx = radius / aspect;
		const x0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - rx) * INFLUENCE_COLUMNS)), x1 = Math.min(INFLUENCE_COLUMNS - 1, Math.ceil((Math.max(a[0], b[0]) + rx) * INFLUENCE_COLUMNS));
		const y0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - radius) * INFLUENCE_ROWS)), y1 = Math.min(INFLUENCE_ROWS - 1, Math.ceil((Math.max(a[1], b[1]) + radius) * INFLUENCE_ROWS));
		for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
			const px = (cellX(x) - a[0]) * aspect, py = cellY(y) - a[1], t = span ? Math.max(0, Math.min(1, (px * dx + py * dy) / span)) : 0;
			if (Math.hypot(px - t * dx, py - t * dy) <= radius) cells[y * INFLUENCE_COLUMNS + x] = value;
		}
	});
}
/** The silhouette of a hand-drawn loop: everything it crosses or encloses, however often it overlaps itself. Whatever can't be reached from outside the frame without crossing the line is inside, so an overlap never cancels. */
export function paintInfluenceLoop(cells: Uint8Array, ring: readonly MapPoint[], value: number): void {
	if (ring.length < 3) return;
	const columns = INFLUENCE_COLUMNS + 2, rows = INFLUENCE_ROWS + 2, state = new Uint8Array(columns * rows);
	const gridX = (x: number) => Math.max(0, Math.min(INFLUENCE_COLUMNS - 1, Math.floor(x * INFLUENCE_COLUMNS))) + 1, gridY = (y: number) => Math.max(0, Math.min(INFLUENCE_ROWS - 1, Math.floor(y * INFLUENCE_ROWS))) + 1;
	ring.forEach((a, k) => { const b = ring[(k + 1) % ring.length]!, steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]) * INFLUENCE_COLUMNS, Math.abs(b[1] - a[1]) * INFLUENCE_ROWS) * 2));
		for (let s = 0; s <= steps; s++) state[gridY(a[1] + (b[1] - a[1]) * s / steps) * columns + gridX(a[0] + (b[0] - a[0]) * s / steps)] = 1; });
	// Four-way flood from the padding: a line sampled this finely is at least eight-connected, so nothing leaks through it.
	const stack = [0]; state[0] = 2;
	while (stack.length) { const i = stack.pop()!, x = i % columns, y = (i - x) / columns;
		for (const j of [x > 0 ? i - 1 : -1, x < columns - 1 ? i + 1 : -1, y > 0 ? i - columns : -1, y < rows - 1 ? i + columns : -1]) if (j >= 0 && !state[j]) { state[j] = 2; stack.push(j); } }
	for (let y = 0; y < INFLUENCE_ROWS; y++) for (let x = 0; x < INFLUENCE_COLUMNS; x++) if (state[(y + 1) * columns + x + 1] !== 2) cells[y * INFLUENCE_COLUMNS + x] = value;
}
/** The outline of every cell holding `value`, as an even-odd path in frame coordinates. Each corner is cut at its edges' middles, so a stair of grid cells draws as a straight sharp diagonal: no pixel steps and no blur. */
export function influenceOutline(cells: Uint8Array, value: number): string {
	const on = (x: number, y: number) => x >= 0 && y >= 0 && x < INFLUENCE_COLUMNS && y < INFLUENCE_ROWS && cells[y * INFLUENCE_COLUMNS + x] === value;
	// Directed edges with the painted side on the right, keyed by where they start. A corner point can start two.
	const next = new Map<number, number[]>(), node = (x: number, y: number) => y * (INFLUENCE_COLUMNS + 1) + x, add = (a: number, b: number) => { const list = next.get(a); if (list) list.push(b); else next.set(a, [b]); };
	for (let y = 0; y < INFLUENCE_ROWS; y++) for (let x = 0; x < INFLUENCE_COLUMNS; x++) {
		if (cells[y * INFLUENCE_COLUMNS + x] !== value) continue;
		if (!on(x, y - 1)) add(node(x, y), node(x + 1, y));
		if (!on(x + 1, y)) add(node(x + 1, y), node(x + 1, y + 1));
		if (!on(x, y + 1)) add(node(x + 1, y + 1), node(x, y + 1));
		if (!on(x - 1, y)) add(node(x, y + 1), node(x, y));
	}
	const point = (n: number): MapPoint => { const x = n % (INFLUENCE_COLUMNS + 1); return [x / INFLUENCE_COLUMNS, (n - x) / (INFLUENCE_COLUMNS + 1) / INFLUENCE_ROWS]; };
	const number = (v: number) => String(Math.round(v * 1e5) / 1e5);
	let path = '';
	for (const start of [...next.keys()].sort((a, b) => a - b)) {
		while (next.get(start)?.length) {
			const loop = [start]; let at = next.get(start)!.pop()!;
			while (at !== start) { loop.push(at); const out = next.get(at); if (!out?.length) break; at = out.pop()!; }
			const middles = loop.map((n, k) => { const a = point(n), b = point(loop[(k + 1) % loop.length]!); return `${number((a[0] + b[0]) / 2)},${number((a[1] + b[1]) / 2)}`; });
			path += `M${middles.join('L')}Z`;
		}
	}
	return path;
}
export const emptyInfluenceCells = () => new Uint8Array(INFLUENCE_CELLS);
