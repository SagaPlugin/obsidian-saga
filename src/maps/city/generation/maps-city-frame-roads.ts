import type { UrbanGeometryV3 } from '../maps-city';
import type { Ground } from './maps-city-urban';
import type { Km } from './maps-city-blocks';
import type { Checkpoint } from '../../landscape/maps-v2-mesh';
import { ringContains } from './maps-city-fields';
import { Heap } from '../../maps-primitives';

/** The ways out of a standalone City (docs/maps-city.md, Standalone Cities and Villages). A standalone City has no parent,
 * so no Region road and no frame entrance; a principal way its own ground gives it may leave the town and stop just beyond
 * it. Each such main street is continued here to the map frame, after the City is built and before its countryside is
 * planned, so fields and rural roads are laid beside it as they are beside a Region road.
 *
 * An end is continued where main rank stops on or beyond the built-up outline (or within `outside` inside it, on its fringe)
 * and no street, as opposed to a lane, already carries on in its direction. It first runs straight on, on its bearing or within
 * 30° of it, until it is clear of the town and every way (the lead, at most `lead`); one whose lead would cross a block or
 * street has not left the town and is left as it is. Where it meets the frame follows from its own course: the bearing on
 * which it leaves (over its last `back` kilometres) aims it, and the cheapest way over the ground decides the rest, with
 * going dearer on slopes and rough ground (`Ground.friction`), streams crossed at a cost, and rivers, standing water, the
 * built-up ground, walls and every other way never crossed. A frame point away from where that bearing meets the frame
 * costs `aim` times the distance, so the road keeps its heading unless the ground turns it. A road may instead end on one
 * laid before it, where that one's frame point is the nearer to its own aim.
 *
 * Nothing of the City changes: no street is added, removed or moved; the continuation is stored as a main street of its
 * own (`urban-street-frame-*`) from the end it continues. Every stretch is checked exactly as stored, and a road that
 * cannot be led soundly is left as it was. Deterministic and drawn from no random stream. Bounded by the routing grid
 * (`cells`). */
export const FRAME_ROADS = {
	/** Routing grid: its cell, kilometres, and the most cells it has (larger frames take larger cells). */
	cell: .025, cells: 120000,
	/** How far back along a main street its leaving bearing is read, and how far at most it runs straight on to leave the town, kilometres. */
	back: .15, lead: .15,
	/** An end beyond the built-up outline, or within this inside it with no block between, kilometres, has left the town. */
	outside: .06,
	/** What a frame point away from the bearing's own costs, per kilometre, and what crossing a stream costs, kilometres of going. */
	aim: 1, stream: .08,
	/** How clear a road keeps of every way and wall it does not join, kilometres, and the longest stretch it is stored in. */
	clear: .004, segment: .12,
} as const;

type Point = [number, number];
const BLOCKED = 1, RIVER = 2, STREAM = 4, TOWN = 8, LAID = 16;

/** Continues the main streets of a standalone City that end beyond its built-up ground to the frame, writing their points
 * and streets into `urban`. Returns how many were continued. */
export async function continueToFrame(urban: UrbanGeometryV3, g: Ground, checkpoint: Checkpoint = async () => {}): Promise<number> {
	const { W, H } = g, P = urban.points, at = (n: number): Point => [P[n * 2]! * W, P[n * 2 + 1]! * H];
	const segments: [number, number][] = [], seen = new Set<string>(), degree = new Map<number, number>();
	const segment = (a: number, b: number) => { if (a === b) return; const id = a < b ? `${a}:${b}` : `${b}:${a}`; if (seen.has(id)) return; seen.add(id); segments.push([a, b]); degree.set(a, (degree.get(a) ?? 0) + 1); degree.set(b, (degree.get(b) ?? 0) + 1); };
	for (const street of urban.streets) for (let i = 1; i < street.nodes.length; i++) segment(street.nodes[i - 1]!, street.nodes[i]!);
	for (let i = 0; i + 1 < urban.ways.street.length; i += 2) segment(urban.ways.street[i]!, urban.ways.street[i + 1]!);
	const lanes = segments.length; for (let i = 0; i + 1 < urban.ways.lane.length; i += 2) segment(urban.ways.lane[i]!, urban.ways.lane[i + 1]!);
	const main = new Map<number, number[]>();
	for (const street of urban.streets) if (street.class === 'main') for (let i = 1; i < street.nodes.length; i++) for (const [a, b] of [[street.nodes[i - 1]!, street.nodes[i]!], [street.nodes[i]!, street.nodes[i - 1]!]] as const) { const list = main.get(a); if (list) { if (!list.includes(b)) list.push(b); } else main.set(a, [b]); }
	const rings = urban.builtUp.map(area => [area.outer, ...area.holes].map(ring => ring.map((p): Km => [p[0] * W, p[1] * H])));
	const tests = rings.map(area => area.map(ringContains)), inTown = (p: Km) => tests.some(area => area.reduce((inside, test) => test(p) ? !inside : inside, false));
	const ptSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => { const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(px - ax - t * dx, py - ay - t * dy); };
	// The City's blocks: a road leaves through the fringe of the built-up ground, never across a block.
	const blocks: Km[][] = []; for (let b = 0, first = 0; b < urban.sides.length; first += urban.sides[b++]!) blocks.push(urban.blocks.slice(first, first + urban.sides[b]!).map(n => at(n)));
	const bins = new Map<number, number[]>(), bin = (x: number, y: number) => Math.floor(x / .1) * 65536 + Math.floor(y / .1), blockTests = blocks.map(ringContains);
	blocks.forEach((ring, b) => { const xs = ring.map(q => q[0]), ys = ring.map(q => q[1]); for (let x = Math.floor(Math.min(...xs) / .1); x <= Math.floor(Math.max(...xs) / .1); x++) for (let y = Math.floor(Math.min(...ys) / .1); y <= Math.floor(Math.max(...ys) / .1); y++) { const key = x * 65536 + y, list = bins.get(key); if (list) list.push(b); else bins.set(key, [b]); } });
	const inBlock = (p: Km) => (bins.get(bin(p[0], p[1])) ?? []).some(b => blockTests[b]!(p));
	const toOutline = (p: Km) => { let least = Infinity; for (const area of rings) for (const ring of area) for (let i = 0; i < ring.length; i++) { const a = ring[i]!, b = ring[(i + 1) % ring.length]!; least = Math.min(least, ptSeg(p[0], p[1], a[0], a[1], b[0], b[1])); } return least; };
	// The ends: a point of a main street that nothing else reaches, on or beyond the built-up outline, with a bearing it leaves on.
	const ends: { node: number; dir: Point }[] = [];
	for (const [node, next] of [...main].sort((a, b) => a[0] - b[0])) {
		if (next.length !== 1) continue;
		const p = at(node); if (Math.min(p[0], p[1], W - p[0], H - p[1]) < 2 * FRAME_ROADS.cell) continue;
		if (inTown(p) && toOutline(p) > FRAME_ROADS.outside) continue;
		let from = node, here = next[0]!, back = at(here);
		for (let walked = Math.hypot(back[0] - p[0], back[1] - p[1]); walked < FRAME_ROADS.back;) {
			const on = (main.get(here) ?? []).filter(n => n !== from); if (on.length !== 1) break;
			const q = at(on[0]!); walked += Math.hypot(q[0] - back[0], q[1] - back[1]); from = here; here = on[0]!; back = q;
		}
		const dx = p[0] - back[0], dy = p[1] - back[1], long = Math.hypot(dx, dy); if (long < .02) continue;
		// Where main rank ends on a junction, a street (not a lane) that already carries on in its direction is the way out.
		if (degree.get(node)! > 1 && segments.slice(0, lanes).some(([a, b]) => { if (a !== node && b !== node || a === next[0] || b === next[0]) return false; const q = at(a === node ? b : a), l = Math.hypot(q[0] - p[0], q[1] - p[1]); return ((q[0] - p[0]) * dx + (q[1] - p[1]) * dy) / (l * long || 1) > Math.cos(Math.PI / 3); })) continue;
		ends.push({ node, dir: [dx / long, dy / long] });
	}
	if (!ends.length) return 0;
	await checkpoint();
	// The routing grid and what each cell holds.
	const h = Math.max(FRAME_ROADS.cell, Math.sqrt(W * H / FRAME_ROADS.cells)), nx = Math.ceil(W / h), ny = Math.ceil(H / h), N = nx * ny;
	const flag = new Uint8Array(N), cost = new Float32Array(N), owner = new Int16Array(N).fill(-1);
	const cx = (i: number) => (i % nx + .5) * h, cy = (i: number) => (Math.floor(i / nx) + .5) * h, cellOf = (x: number, y: number) => Math.min(ny - 1, Math.max(0, Math.floor(y / h))) * nx + Math.min(nx - 1, Math.max(0, Math.floor(x / h)));
	for (let i = 0; i < N; i++) { const x = cx(i), y = cy(i); if (g.wet(x, y)) flag[i] = BLOCKED; else { const site = g.siteAt(x, y); cost[i] = g.friction(site) * (g.open(site) ? 1 : 2); } if (i % 4096 === 4095) await checkpoint(); }
	// The built-up ground, row by row.
	for (let j = 0; j < ny; j++) { const y = (j + .5) * h;
		for (const area of rings) { const xs: number[] = []; for (const ring of area) for (let i = 0; i < ring.length; i++) { const a = ring[i]!, b = ring[(i + 1) % ring.length]!; if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])); }
			xs.sort((a, b) => a - b); for (let k = 0; k + 1 < xs.length; k += 2) for (let i = Math.max(0, Math.ceil(xs[k]! / h - .5)); i < nx && (i + .5) * h <= xs[k + 1]!; i++) flag[j * nx + i] = flag[j * nx + i]! | TOWN; } }
	const stamp = (a: Km, b: Km, reach: number, bit: number, by = -1): void => {
		for (let j = Math.max(0, Math.floor((Math.min(a[1], b[1]) - reach) / h)); j <= Math.min(ny - 1, Math.floor((Math.max(a[1], b[1]) + reach) / h)); j++) for (let i = Math.max(0, Math.floor((Math.min(a[0], b[0]) - reach) / h)); i <= Math.min(nx - 1, Math.floor((Math.max(a[0], b[0]) + reach) / h)); i++) {
			const k = j * nx + i; if (ptSeg(cx(k), cy(k), a[0], a[1], b[0], b[1]) < reach) { flag[k] = flag[k]! | bit; if (by >= 0 && owner[k]! < 0) owner[k] = by; } } };
	const starts = new Set(ends.map(e => e.node));
	for (const [a, b] of segments) if (!starts.has(a) && !starts.has(b)) stamp(at(a), at(b), .75 * h, BLOCKED);
	for (const wall of urban.walls) for (let i = 0; i < wall.nodes.length - (wall.closed ? 0 : 1); i++) stamp(at(wall.nodes[i]!), at(wall.nodes[(i + 1) % wall.nodes.length]!), .75 * h, BLOCKED);
	for (const river of g.rivers) for (let i = 1; i < river.points.length; i++) stamp(river.points[i - 1]!, river.points[i]!, river.half + (river.stream ? .5 : .75) * h, river.stream ? STREAM : RIVER);
	await checkpoint();
	// Exact tests for a stretch as it would be stored: every way and wall it does not join, water, the town, and the roads laid before it.
	const obstacles: [Km, Km, number, number][] = segments.map(([a, b]) => [at(a), at(b), a, b]);
	for (const wall of urban.walls) for (let i = 0; i < wall.nodes.length - (wall.closed ? 0 : 1); i++) obstacles.push([at(wall.nodes[i]!), at(wall.nodes[(i + 1) % wall.nodes.length]!), -1, -1]);
	const beds = g.rivers.flatMap(river => river.points.slice(1).map((p, i): [Km, Km, number, boolean] => [river.points[i]!, p, river.half, river.stream]));
	const cross = (a: Km, b: Km, c: Km, d: Km) => { const t = (p: Km, q: Km, r: Km) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]); return t(a, b, c) * t(a, b, d) < 0 && t(c, d, a) * t(c, d, b) < 0; };
	const apart = (a: Km, b: Km, c: Km, d: Km) => cross(a, b, c, d) ? 0 : Math.min(ptSeg(a[0], a[1], c[0], c[1], d[0], d[1]), ptSeg(b[0], b[1], c[0], c[1], d[0], d[1]), ptSeg(c[0], c[1], a[0], a[1], b[0], b[1]), ptSeg(d[0], d[1], a[0], a[1], b[0], b[1]));
	const angle = (o: Km, p: Km, q: Km) => { const a = Math.atan2(p[1] - o[1], p[0] - o[0]) - Math.atan2(q[1] - o[1], q[0] - o[0]); return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))); };
	const sound = (line: Km[], start: number, joins: { road: Km[]; index: number } | null): boolean => {
		for (let k = 1; k < line.length; k++) { const a = line[k - 1]!, b = line[k]!;
			for (let s = 0, steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / .005)); s <= steps; s++) { const p: Km = [a[0] + (b[0] - a[0]) * s / steps, a[1] + (b[1] - a[1]) * s / steps];
				if (p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H || g.wet(p[0], p[1])) return false;
				const from = Math.hypot(p[0] - line[0]![0], p[1] - line[0]![1]);
				if (from > .002 && inBlock(p) || k > 1 && inTown(p)) return false; }
			for (const [c, d, half, stream] of beds) if (!stream && apart(a, b, c, d) < half) return false;
			for (const [c, d, m, n] of obstacles) { if (Math.max(c[0], d[0]) < Math.min(a[0], b[0]) - .05 || Math.min(c[0], d[0]) > Math.max(a[0], b[0]) + .05 || Math.max(c[1], d[1]) < Math.min(a[1], b[1]) - .05 || Math.min(c[1], d[1]) > Math.max(a[1], b[1]) + .05) continue;
				if (k === 1 && (m === start || n === start)) { if (angle(a, b, m === start ? d : c) < .35) return false; continue; }
				if (apart(a, b, c, d) < FRAME_ROADS.clear) return false; }
			for (const road of laid) for (let i = 1; i < road.length; i++) { const c = road[i - 1]!, d = road[i]!;
				if (joins && k === line.length - 1 && joins.road === road && i === joins.index) { if (angle(b, a, c) < .35 || angle(b, a, d) < .35) return false; continue; }
				if (apart(a, b, c, d) < FRAME_ROADS.clear) return false; } }
		return true; };
	const laid: Km[][] = [], made: { line: Km[]; start: number }[] = [];
	const dist = new Float64Array(N), back = new Int32Array(N), steps: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];
	for (const end of ends) {
		await checkpoint();
		const p = at(end.node), [ux, uy] = end.dir;
		// Where the leaving bearing meets the frame.
		const ray = Math.min(ux > 0 ? (W - p[0]) / ux : ux < 0 ? -p[0] / ux : Infinity, uy > 0 ? (H - p[1]) / uy : uy < 0 ? -p[1] / uy : Infinity), aim: Km = [p[0] + ux * ray, p[1] + uy * ray];
		// The lead: the road runs straight on, on its bearing or within 30° of it, until it is clear of the town and every way,
		// crossing no block or street on the way. The routing takes it on from there.
		let tip: Km | null = null, dir: Point = end.dir;
		for (const turn of [0, .26, -.26, .52, -.52]) { const u: Point = [ux * Math.cos(turn) - uy * Math.sin(turn), ux * Math.sin(turn) + uy * Math.cos(turn)];
			for (let d = .02; d <= FRAME_ROADS.lead + 1e-9; d += .005) { const q: Km = [p[0] + u[0] * d, p[1] + u[1] * d];
				if (Math.min(q[0], q[1], W - q[0], H - q[1]) < h) break;
				if (inTown(q) || toOutline(q) < .75 * h || flag[cellOf(q[0], q[1])]! & (BLOCKED | RIVER | TOWN | LAID)) continue;
				if (sound([p, q], end.node, null)) tip = q; break; }
			if (tip) { dir = u; break; } }
		if (!tip) continue;
		const start = cellOf(tip[0], tip[1]), lead = tip, near = (k: number) => Math.hypot(cx(k) - lead[0], cy(k) - lead[1]) <= 2 * h;
		// Never back the way it came.
		const open = (k: number) => k === start || !(flag[k]! & (BLOCKED | TOWN | RIVER | LAID)) && (!near(k) || (cx(k) - lead[0]) * dir[0] + (cy(k) - lead[1]) * dir[1] >= 0);
		dist.fill(Infinity); back.fill(-1); dist[start] = 0; const heap = new Heap(); heap.push(0, start); let best = -1, least = Infinity, joined = -1;
		const frameAt = (k: number): Km => { const x = cx(k), y = cy(k), d = [x, W - x, y, H - y], m = d.indexOf(Math.min(...d)); return m === 0 ? [0, y] : m === 1 ? [W, y] : m === 2 ? [x, 0] : [x, H]; };
		for (let item = heap.pop(), work = 0; item; item = heap.pop()) { const [d, k] = item; if (d > dist[k]!) continue; if (d >= least) break; if (++work % 8192 === 0) await checkpoint();
			const i = k % nx, j = Math.floor(k / nx);
			if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) { const f = frameAt(k), score = d + FRAME_ROADS.aim * Math.hypot(f[0] - aim[0], f[1] - aim[1]); if (score < least) { least = score; best = k; joined = -1; } }
			for (const [di, dj] of steps) { const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= nx || b >= ny) continue; const m = b * nx + a;
				// A step between cells passes no cell that is shut to it.
				if (Math.abs(di) === 1 && Math.abs(dj) === 1 && !(open(j * nx + a) && open(b * nx + i))) continue;
				if (Math.abs(di) === 2 && !(open(j * nx + i + Math.sign(di)) && open(b * nx + i + Math.sign(di)))) continue;
				if (Math.abs(dj) === 2 && !(open((j + Math.sign(dj)) * nx + i) && open((j + Math.sign(dj)) * nx + a))) continue;
				const step = Math.hypot(di, dj) * h * (cost[k]! + cost[m]!) / 2 + (flag[m]! & STREAM && !(flag[k]! & STREAM) ? FRAME_ROADS.stream : 0);
				if (flag[m]! & LAID && owner[m]! >= 0 && !near(m)) { const other = made[owner[m]!]!, f = other.line[other.line.length - 1]!, score = d + step + FRAME_ROADS.aim * Math.hypot(f[0] - aim[0], f[1] - aim[1]); if (score < least) { least = score; best = k; joined = owner[m]!; } continue; }
				if (!open(m)) continue;
				if (d + step < dist[m]!) { dist[m] = d + step; back[m] = k; heap.push(d + step, m); } } }
		if (best < 0) continue;
		const cells: number[] = []; for (let k = best; k >= 0; k = back[k]!) cells.push(k); cells.reverse();
		const raw: Km[] = [p, ...cells.map((k): Km => [cx(k), cy(k)])]; raw[1] = tip;
		// Its last point: the frame, or the road it ends on.
		let joins: { at: Km; index: number; other: number } | null = null;
		if (joined < 0) raw.push(frameAt(best));
		else { const other = made[joined]!.line, q = raw[raw.length - 1]!; let index = 1, t = 0, gap = Infinity;
			for (let s = 1; s < other.length; s++) { const a = other[s - 1]!, b = other[s]!, dx = b[0] - a[0], dy = b[1] - a[1], u = Math.max(.1, Math.min(.9, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))), x = a[0] + u * dx, y = a[1] + u * dy, e = Math.hypot(q[0] - x, q[1] - y); if (e < gap) { gap = e; index = s; t = u; } }
			const a = other[index - 1]!, b = other[index]!, j: Km = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; raw.push(j); joins = { at: j, index, other: joined }; }
		// Pulled straight wherever the straight way is as cheap and as clear, then stored in short stretches.
		const lineCost = (a: Km, b: Km): number => { const long = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(long / (h / 3))); let sum = 0, wet = false;
			for (let s = 0; s <= n; s++) { const k = cellOf(a[0] + (b[0] - a[0]) * s / n, a[1] + (b[1] - a[1]) * s / n); if (!open(k) && s > 0 && s < n) return Infinity; if (flag[k]! & STREAM) { if (!wet) sum += FRAME_ROADS.stream; wet = true; } else wet = false; sum += cost[k]! * long / (n + 1); }
			return sum; };
		const along = [0]; for (let s = 1; s < raw.length; s++) along.push(along[s - 1]! + Math.hypot(raw[s]![0] - raw[s - 1]![0], raw[s]![1] - raw[s - 1]![1]) * (cost[cellOf(raw[s]![0], raw[s]![1])]! + cost[cellOf(raw[s - 1]![0], raw[s - 1]![1])]!) / 2);
		const pulled: Km[] = [p, tip]; for (let s = 1; s < raw.length - 1;) { let to = s + 1; for (let e = raw.length - 1; e > s + 1; e--) if (lineCost(raw[s]!, raw[e]!) <= 1.03 * (along[e]! - along[s]!) + .002) { to = e; break; } pulled.push(raw[to]!); s = to; }
		const split = (line: Km[]): Km[] => { const out: Km[] = [line[0]!]; for (let s = 1; s < line.length; s++) { const a = line[s - 1]!, b = line[s]!, n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / FRAME_ROADS.segment); for (let q = 1; q <= n; q++) out.push(q === n ? b : [a[0] + (b[0] - a[0]) * q / n, a[1] + (b[1] - a[1]) * q / n]); } return out; };
		// Stored as the points are: rounded to the millionth of the frame, as the rural network stores its own.
		const stored = (line: Km[]): Km[] => line.map((q, s) => s === 0 ? q : [Math.round(q[0] / W * 1e6) / 1e6 * W, Math.round(q[1] / H * 1e6) / 1e6 * H]);
		let line: Km[] | null = null;
		for (const option of [split(pulled), split(raw)]) { const held = stored(option); if (joins) joins.at = held[held.length - 1]!; if (sound(held, end.node, joins && { road: laid[joins.other]!, index: joins.index })) { line = held; break; } }
		if (!line) continue;
		if (joins) { const road = laid[joins.other]!; road.splice(joins.index, 0, joins.at); made[joins.other]!.line = road; }
		laid.push(line); made.push({ line, start: end.node });
		for (let s = 1; s < line.length; s++) stamp(line[s - 1]!, line[s]!, .75 * h, LAID, made.length - 1);
	}
	// What was laid is stored: its points and one main street for each road.
	const places = new Set<string>(); for (let n = 0; n < P.length / 2; n++) places.add(`${P[n * 2]!.toFixed(11)},${P[n * 2 + 1]!.toFixed(11)}`);
	const index = new Map<Km, number>(), node = (q: Km): number | null => { const held = index.get(q); if (held !== undefined) return held; const x = q[0] / W, y = q[1] / H, id = `${x.toFixed(11)},${y.toFixed(11)}`; if (places.has(id)) return null; places.add(id); const n = P.length / 2; P.push(x, y); index.set(q, n); return n; };
	let count = 0;
	for (const [k, road] of made.entries()) { const nodes = [road.start]; for (const q of road.line.slice(1)) { const n = node(q); if (n === null) break; nodes.push(n); } if (nodes.length !== road.line.length) throw new Error('A road to the frame met a stored point.'); urban.streets.push({ id: `urban-street-frame-${k + 1}`, class: 'main', nodes }); count++; }
	return count;
}
