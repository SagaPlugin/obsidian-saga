import type { UrbanGeometryV3 } from '../maps-city';
import { TERRACE_FROM, TERRACE_LIMIT, type CountrysidePlan } from './maps-city-countryside';
import type { CityProfile } from '../maps-city-profile';
import { Heap, random } from '../../maps-primitives';
import type { Checkpoint } from '../../landscape/maps-v2-mesh';
import { TERRAIN_SLOPE } from '../../landscape/maps-v2-taxonomy';

/** The rural network of a City (Stage 4.5, Batch D): the roads and lanes of its countryside, and the hamlets and
 * farmsteads that stand on them. It is laid out once, when the `urban` layer is generated, on the land-use zones decided
 * just before (`planCountryside`), and stored with the streets as part of the one graph: `ways.rural`, `hamlets`,
 * `farmsteads` and `fords` of `UrbanGeometryV3`. Nothing here is derived again by a reader.
 *
 * **One connected landscape.** Rural ways run along the sides of the furlongs, where the fields already stand back from each
 * other, so a road follows the boundaries of holdings and zones. Where such a side meets an accepted Region road it ends
 * on that road at a junction of its own, which is put into the road's stored nodes; where it meets the City it ends on a
 * corner of the built-up outline, which is a street junction. Every candidate stretch is admitted only if it lies on dry
 * ground outside the streets, crosses no street, road or rural way already known, and keeps clear of them (`clear`), so
 * the network is planar with the street graph by construction and the layout check (`inspectUrban`) only confirms it.
 * A stretch that crosses a stream or a river is a ford and is recorded as one; a great river and standing water are
 * never crossed.
 *
 * **Settlement follows land and distance.** A hamlet stands on a point of the graph where enough farmland lies within
 * walking distance that neither the City nor an earlier hamlet works (`RURAL.landKm2`), preferring an existing road, a
 * crossroads, water and the edge between arable and pasture; its people's fields are then taken, and the next hamlet is
 * placed by what is left. Their number is therefore what the frame's land gives, and the profile's `hamlets` choice
 * decides how nucleated settlement is: `many` shortens the walk, so more and smaller hamlets and fewer farmsteads; `few`
 * the reverse; `none` leaves farmsteads only. Farmsteads fill what is left, farthest from everything first, each on a road.
 * `ruralRoads` decides how much is built: `none` nothing, so settlement stands on the Region's roads alone; `few` a road
 * to each hamlet and to the far edge of the largest arable zones; `many` also lanes to farmsteads off those roads and
 * between neighbouring hamlets.
 *
 * Deterministic: everything is drawn from the plan's `stem`, the layer's own key. Bounded by the furlong lattice
 * (at most a few hundred furlongs whatever the frame) and by `RURAL`. */
export const RURAL = {
	/** How far a hamlet's people walk to their fields, kilometres: fewer, larger hamlets gather more land to each. */
	walkKm: { few: 1.5, many: 1 },
	/** Hamlets stand no nearer each other than this share of that walk. */
	apart: .9,
	/** Farmland a hamlet has within its walk that nobody else works, km²: arable and gardens whole, meadow and pasture at half. The most is the circle of the longer walk. */
	landKm2: [.12, 7.1],
	/** The City works the ground within this of its streets itself: a share of its built-up radius, within bounds, kilometres of going. */
	city: { radii: .75, min: .3, max: 1.2 },
	/** The most hamlets and farmsteads a City map stores, and the most lanes built to farmsteads alone. */
	hamlets: 24, farmsteads: 40, spurs: 12,
	/** Farmsteads stand no nearer each other, a hamlet or the City than this many furlongs, by how nucleated settlement is, and never nearer than `minKm`. */
	farm: { furlongs: { none: 2.2, few: 2.8, many: 3.4 }, minKm: .3 },
	/** A zone of arable of at least this many furlongs has a road to its far edge. */
	largeZone: 10,
	/** What a crossing costs a rural way, in kilometres of level going. A great river is crossed by the Region's roads only. */
	ford: { stream: .15, river: .7 },
} as const;
/** How far from its streets a City of this built-up radius works the ground itself, in kilometres of going. */
export function cityWorkedKm(radiusKm: number): number { return Math.min(RURAL.city.max, Math.max(RURAL.city.min, RURAL.city.radii * radiusKm)); }
/** What a furlong of each use is worth to a hamlet, by the index `Countryside.use` holds: gardens and arable whole, meadow and pasture at half. */
export const RURAL_WORTH: readonly number[] = [0, 0, 1, 1, .5, .5, 0, 0];
const ARABLE = 3, MEADOW = 4, PASTURE = 5, WOOD = 6, ROAD = 0, STREET = 1, LANE = 2, BLOCK = 3, BIG = 4194304;

/** Lays the rural network on `plan` and writes it into `urban`: new points, the junctions it puts on Region roads, and
 * `ways.rural`, `hamlets`, `farmsteads` and `fords`. Everything else of `urban` is left exactly as it is. It yields at
 * `checkpoint` between its steps and inside the long ones, and lays out the same network however it is run. */
export async function layRural(urban: UrbanGeometryV3, plan: CountrysidePlan, profile: Pick<CityProfile, 'hamlets' | 'ruralRoads'>, checkpoint: Checkpoint = async () => {}): Promise<void> {
	const { W, H, spacing, mesh, g, use } = plan, cells = use.length, P = urban.points, stored = P.length / 2;
	const far = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by), pair = (a: number, b: number) => a < b ? a * BIG + b : b * BIG + a;
	// Points of the graph as this stage reads them, in kilometres: the stored ones it touches and the ones it may add. A new point
	// is stored only if something built here uses it, and a place that already has a stored point is that point.
	const X: number[] = [], Y: number[] = [], ref: number[] = [], fresh = new Map<number, number>(), ofStored = new Map<number, number>(), places = new Map<number, number>(), place = (px: number, py: number) => px * 2097152 + py;
	for (let n = 0; n < stored; n++) places.set(place(Math.round(P[n * 2]! * 1e6), Math.round(P[n * 2 + 1]! * 1e6)), n);
	const own = (n: number): number => { let at = ofStored.get(n); if (at === undefined) { at = X.length; X.push(P[n * 2]! * W); Y.push(P[n * 2 + 1]! * H); ref.push(n); ofStored.set(n, at); } return at; };
	const spot = (x: number, y: number): number => { const px = Math.round(x / W * 1e6), py = Math.round(y / H * 1e6), id = place(px, py), held = places.get(id); if (held !== undefined) return own(held);
		let at = fresh.get(id); if (at === undefined) { at = X.length; X.push(px / 1e6 * W); Y.push(py / 1e6 * H); ref.push(-1); fresh.set(id, at); } return at; };
	// Every stretch of way a rural road may meet, found by the squares it passes through: streets and Region roads first, then
	// each rural stretch as it is admitted. `on` are the junctions put on a stretch of Region road, `along` where each lies on it.
	const sa: number[] = [], sb: number[] = [], kind: number[] = [], on: number[][] = [], along: number[][] = [], squares = new Map<number, number[]>(), slot = (gx: number, gy: number) => (gx + 4096) * 16384 + gy + 4096;
	const stretch = (a: number, b: number, what: number): number => {
		const s = sa.length, steps = Math.max(1, Math.ceil(far(X[a]!, Y[a]!, X[b]!, Y[b]!) / (spacing / 2))); sa.push(a); sb.push(b); kind.push(what); on.push([]); along.push([]);
		for (let q = 0, last = -1; q <= steps; q++) { const k = slot(Math.floor((X[a]! + (X[b]! - X[a]!) * q / steps) / spacing), Math.floor((Y[a]! + (Y[b]! - Y[a]!) * q / steps) / spacing)); if (k === last) continue; last = k; const list = squares.get(k); if (list) list.push(s); else squares.set(k, [s]); }
		return s;
	};
	/** The stretches that pass within a square of a line. */
	const near = (ax: number, ay: number, bx: number, by: number): number[] => { const found = new Set<number>(), steps = Math.max(1, Math.ceil(far(ax, ay, bx, by) / (spacing / 2)));
		for (let q = 0; q <= steps; q++) { const gx = Math.floor((ax + (bx - ax) * q / steps) / spacing), gy = Math.floor((ay + (by - ay) * q / steps) / spacing); for (let i = gx - 1; i <= gx + 1; i++) for (let j = gy - 1; j <= gy + 1; j++) for (const s of squares.get(slot(i, j)) ?? []) found.add(s); }
		return [...found].sort((a, b) => a - b); };
	const known = new Set<number>(), town = new Set<number>(), favoured = new Set<number>(), barred = new Set<number>();
	const streets = (nodes: readonly number[], what: number): void => { for (let i = 0; i + 1 < nodes.length; i++) { const id = pair(nodes[i]!, nodes[i + 1]!); if (known.has(id) || nodes[i] === nodes[i + 1]) continue; known.add(id); stretch(own(nodes[i]!), own(nodes[i + 1]!), what); } };
	for (const street of urban.streets) if (street.class === 'main') { streets(street.nodes, STREET); for (const n of street.nodes) favoured.add(n); }
	for (let i = 0; i + 1 < urban.ways.street.length; i += 2) streets([urban.ways.street[i]!, urban.ways.street[i + 1]!], STREET);
	// A track between two closes of the City's fringe ends at its edge (Batch E): there a road of the countryside joins it as it joins a street.
	const rim = new Set<number>(); for (const area of urban.builtUp) for (const ring of [area.outer, ...area.holes]) for (const p of ring) { const n = places.get(place(Math.round(p[0] * 1e6), Math.round(p[1] * 1e6))); if (n !== undefined) rim.add(n); }
	for (let i = 0; i + 1 < urban.ways.lane.length; i += 2) if (rim.has(urban.ways.lane[i]!) || rim.has(urban.ways.lane[i + 1]!)) streets([urban.ways.lane[i]!, urban.ways.lane[i + 1]!], STREET);
	const citySide = sa.length; for (let s = 0; s < citySide; s++) { town.add(sa[s]!); town.add(sb[s]!); }
	// Large footprints can leave a narrow contour gap around an actual alley.
	// All such streets obstruct rural routing, even when they are not fringe
	// access points. Keep that distinction: blockers are never new town goals.
	if(urban.development.targetHa>200||Math.ceil(W*100)*Math.ceil(H*100)>500000)for(let i=0;i+1<urban.ways.lane.length;i+=2)streets([urban.ways.lane[i]!,urban.ways.lane[i+1]!],BLOCK);
	// A roadside lane (a track to a mine, mill or camp) may run out across the countryside: it obstructs rural
	// routing the same way, and is no new goal for it.
	for (const lane of urban.roadside ?? []) streets(lane.nodes, BLOCK);
	for (const street of urban.streets) if (street.class === 'road') { streets(street.nodes, ROAD); for (const n of street.nodes) favoured.add(n); }
	// A rural road favours a main street, Region road or existing gate. Walls
	// remain physical barriers even across narrow gaps in the developed outline.
	for (const gate of urban.gates) favoured.add(gate.node); for (const wall of urban.walls) if (wall.kind !== 'precinct') for (const n of wall.nodes) if (!favoured.has(n)) barred.add(n);
	const gap = (x: number, y: number, ax: number, ay: number, bx: number, by: number): number => { const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(x - ax - t * dx, y - ay - t * dy); };
	const gapTo = (x: number, y: number, s: number) => gap(x, y, X[sa[s]!]!, Y[sa[s]!]!, X[sb[s]!]!, Y[sb[s]!]!);
	const turn = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
	// Index defensive segments without adding their vertices to the routable
	// graph or consuming additional rural random draws. Check the coordinates
	// that will actually be stored, including the existing rural quantization.
	type Point = [number, number];
	const walls: { a: Point; b: Point; gates: Point[] }[] = [], wallSquares = new Map<number, Set<number>>();
	for (const wall of urban.walls) {
		const gates = urban.gates.filter(g => g.wall === wall.id).map((g): Point => [P[g.node * 2]! * W, P[g.node * 2 + 1]! * H]);
		for (let k = 0; k < wall.nodes.length - (wall.closed ? 0 : 1); k++) {
			const a = wall.nodes[k]!, b = wall.nodes[(k + 1) % wall.nodes.length]!, edge = { a: [P[a * 2]! * W, P[a * 2 + 1]! * H] as Point, b: [P[b * 2]! * W, P[b * 2 + 1]! * H] as Point, gates }, id = walls.length;
			walls.push(edge);
			const steps = Math.max(1, Math.ceil(far(edge.a[0], edge.a[1], edge.b[0], edge.b[1]) / (spacing / 2)));
			for (let q = 0; q <= steps; q++) { const key = slot(Math.floor((edge.a[0] + (edge.b[0] - edge.a[0]) * q / steps) / spacing), Math.floor((edge.a[1] + (edge.b[1] - edge.a[1]) * q / steps) / spacing)); if (!wallSquares.has(key)) wallSquares.set(key, new Set()); wallSquares.get(key)!.add(id); }
		}
	}
	const clearWalls = (p: number, q: number): boolean => {
		const storedPoint = (n: number): Point => ref[n]! >= 0 ? [X[n]!, Y[n]!] : [Math.round(X[n]! / W * 1e6) / 1e6 * W, Math.round(Y[n]! / H * 1e6) / 1e6 * H];
		const [ax, ay] = storedPoint(p), [bx, by] = storedPoint(q), found = new Set<number>(), steps = Math.max(1, Math.ceil(far(ax, ay, bx, by) / (spacing / 2))), tolerance = 2e-7 * Math.max(W, H);
		for (let k = 0; k <= steps; k++) { const gx = Math.floor((ax + (bx - ax) * k / steps) / spacing), gy = Math.floor((ay + (by - ay) * k / steps) / spacing); for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) for (const id of wallSquares.get(slot(x, y)) ?? []) found.add(id); }
		for (const id of found) {
			const { a: [cx, cy], b: [dx, dy], gates } = walls[id]!, den = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
			if (Math.abs(den) < 1e-18) { if (Math.abs(turn(ax, ay, bx, by, cx, cy)) < 1e-18 && Math.abs(turn(ax, ay, bx, by, dx, dy)) < 1e-18 && Math.max(Math.min(ax, bx), Math.min(cx, dx)) <= Math.min(Math.max(ax, bx), Math.max(cx, dx)) + tolerance && Math.max(Math.min(ay, by), Math.min(cy, dy)) <= Math.min(Math.max(ay, by), Math.max(cy, dy)) + tolerance) return false; continue; }
			const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / den, u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / den;
			if (t < 0 || t > 1 || u < 0 || u > 1) continue;
			if (!gates.some(([x, y]) => far(x, y, ax + t * (bx - ax), ay + t * (by - ay)) < tolerance)) return false;
		}
		return true;
	};
	await checkpoint();
	// Rivers as they are accepted: 1 a stream, 2 a river, 3 a great river.
	const rivers: number[] = [], beds = new Map<number, number[]>();
	for (const river of g.rivers) for (let t = 0; t + 1 < river.points.length; t++) { const a = river.points[t]!, b = river.points[t + 1]!, r = rivers.length / 6, reach = river.half + spacing; rivers.push(a[0], a[1], b[0], b[1], river.half, river.stream ? 1 : river.half >= .011 * H ? 3 : 2);
		for (let i = Math.floor((Math.min(a[0], b[0]) - reach) / spacing); i <= Math.floor((Math.max(a[0], b[0]) + reach) / spacing); i++) for (let j = Math.floor((Math.min(a[1], b[1]) - reach) / spacing); j <= Math.floor((Math.max(a[1], b[1]) + reach) / spacing); j++) { const k = slot(i, j), list = beds.get(k); if (list) list.push(r); else beds.set(k, [r]); } }
	const inBed = (x: number, y: number): boolean => (beds.get(slot(Math.floor(x / spacing), Math.floor(y / spacing))) ?? []).some(r => gap(x, y, rivers[r * 6]!, rivers[r * 6 + 1]!, rivers[r * 6 + 2]!, rivers[r * 6 + 3]!) < rivers[r * 6 + 4]!);
	/** The greatest river a line crosses or touches, 0 where it crosses none. */
	const riverAt = (ax: number, ay: number, bx: number, by: number): number => { let most = 0; const tried = new Set<number>(), steps = Math.max(1, Math.ceil(far(ax, ay, bx, by) / (spacing / 2)));
		for (let q = 0; q <= steps; q++) for (const r of beds.get(slot(Math.floor((ax + (bx - ax) * q / steps) / spacing), Math.floor((ay + (by - ay) * q / steps) / spacing))) ?? []) { if (tried.has(r)) continue; tried.add(r);
			const px = rivers[r * 6]!, py = rivers[r * 6 + 1]!, qx = rivers[r * 6 + 2]!, qy = rivers[r * 6 + 3]!;
			if (turn(ax, ay, bx, by, px, py) * turn(ax, ay, bx, by, qx, qy) <= 0 && turn(px, py, qx, qy, ax, ay) * turn(px, py, qx, qy, bx, by) <= 0) most = Math.max(most, rivers[r * 6 + 5]!); }
		return most; };
	// How near a corner of the lattice must lie to a Region road to stand on it, to a street to be its end, and how clear every
	// rural stretch keeps of anything it does not join.
	const snapRoad = Math.max(.004, .06 * spacing), snapTown = Math.max(.006, .1 * spacing), clear = Math.max(.002, .02 * spacing);
	const touches = (s: number, n: number) => sa[s] === n || sb[s] === n || on[s]!.includes(n);
	/** The point of a stretch of Region road a rural way joins at `u` along it: an end of the stretch or a junction already on it where one is near, a new junction otherwise. */
	const junction = (s: number, u: number): number => { const a = sa[s]!, b = sb[s]!, long = far(X[a]!, Y[a]!, X[b]!, Y[b]!); if (u * long < snapRoad) return a; if ((1 - u) * long < snapRoad) return b;
		for (let i = 0; i < on[s]!.length; i++) if (Math.abs(along[s]![i]! - u) * long < snapRoad) return on[s]![i]!;
		const n = spot(X[a]! + (X[b]! - X[a]!) * u, Y[a]! + (Y[b]! - Y[a]!) * u); if (n !== a && n !== b && !on[s]!.includes(n)) { on[s]!.push(n); along[s]!.push(u); } return n; };
	// Where each corner of the furlong lattice is in the graph: a point of its own, a junction on the Region road it lies on, the
	// end of the street it lies against where that end is on the built-up outline or beyond it (a rural way never starts inside
	// the town and runs out through it), or nowhere (-1): off the frame, inside the streets, in water or in a river's bed.
	const edge = (n: number): boolean => rim.has(n) || !plan.inTown(X[n]!, Y[n]!), corners = mesh.x.length, at = new Int32Array(corners).fill(-1);
	for (let c = 0; c < corners; c++) { const x = mesh.x[c]!, y = mesh.y[c]!; if (!(x > 0 && y > 0 && x < W && y < H) || plan.inTown(x, y) || g.wet(x, y) || inBed(x, y)) continue;
		let road = -1, street = -1, toRoad = snapRoad, toStreet = snapTown;
		for (const s of near(x, y, x, y)) { const d = gapTo(x, y, s); if (kind[s] === ROAD) { if (d < toRoad) { toRoad = d; road = s; } } else if (d < toStreet) { toStreet = d; street = s; } }
		if (road >= 0) { const a = sa[road]!, b = sb[road]!, dx = X[b]! - X[a]!, dy = Y[b]! - Y[a]!; at[c] = junction(road, Math.max(0, Math.min(1, ((x - X[a]!) * dx + (y - Y[a]!) * dy) / (dx * dx + dy * dy || 1)))); }
		else if (street >= 0) { const a = sa[street]!, b = sb[street]!, end = far(x, y, X[a]!, Y[a]!) <= far(x, y, X[b]!, Y[b]!) ? a : b; if (far(x, y, X[end]!, Y[end]!) < 2 * snapTown && edge(end)) at[c] = end; }
		else at[c] = spot(x, y);
		if (c % 128 === 127) await checkpoint();
	}
	await checkpoint();
	// The graph a road is routed over. `state` of a stretch: 0 a way that may be built, 1 a rural way that is, 2 a Region road.
	const ea: number[] = [], eb: number[] = [], cost: number[] = [], ford: number[] = [], state: number[] = [], adj: number[][] = [], tried = new Set<number>();
	const link = (p: number, q: number, price: number, crossing: number, built: number): void => { const e = ea.length; ea.push(p); eb.push(q); cost.push(price); ford.push(crossing); state.push(built); (adj[p] ??= []).push(e); (adj[q] ??= []).push(e); };
	const sloped = (x: number, y: number): number => { const k = plan.faceAt(Math.min(W, Math.max(0, x)), Math.min(H, Math.max(0, y))), s = k < 0 ? 0 : plan.slope[k]!; return s >= TERRACE_LIMIT ? 2 : s >= TERRACE_FROM ? .9 : s >= TERRAIN_SLOPE.hilly ? .3 : 0; };
	const useAt = (x: number, y: number): number => { const k = plan.faceAt(Math.min(W, Math.max(0, x)), Math.min(H, Math.max(0, y))); return k < 0 ? 0 : use[k]!; };
	/** Whether a stretch between two points of the graph would cross, overlap or crowd anything already there. */
	const blocked = (p: number, q: number): boolean => { const px = X[p]!, py = Y[p]!, qx = X[q]!, qy = Y[q]!;
		for (const s of near(px, py, qx, qy)) { const a = sa[s]!, b = sb[s]!, ax = X[a]!, ay = Y[a]!, bx = X[b]!, by = Y[b]!, hp = touches(s, p), hq = touches(s, q);
			if (hp && hq || !hp && gap(px, py, ax, ay, bx, by) < clear || !hq && gap(qx, qy, ax, ay, bx, by) < clear) return true;
			if (a !== p && a !== q && gap(ax, ay, px, py, qx, qy) < clear || b !== p && b !== q && gap(bx, by, px, py, qx, qy) < clear) return true;
			if (!hp && !hq && turn(px, py, qx, qy, ax, ay) * turn(px, py, qx, qy, bx, by) < 0 && turn(ax, ay, bx, by, px, py) * turn(ax, ay, bx, by, qx, qy) < 0) return true; }
		return false; };
	/** Admits a stretch of rural way to the graph if the ground and everything already in the graph allow it. */
	const admit = (p: number, q: number): void => {
		if (p < 0 || q < 0 || p === q || tried.has(pair(p, q))) return; tried.add(pair(p, q));
		const px = X[p]!, py = Y[p]!, qx = X[q]!, qy = Y[q]!, long = far(px, py, qx, qy); if (long < 2 * clear || ref[p]! >= 0 && ref[q]! >= 0 && known.has(pair(ref[p]!, ref[q]!))) return;
		// Dry ground outside the streets all the way.
		for (let i = 1, steps = Math.max(2, Math.ceil(long / (spacing / 4))); i < steps; i++) { const x = px + (qx - px) * i / steps, y = py + (qy - py) * i / steps; if (g.wet(x, y) || plan.inTown(x, y)) return; }
		const river = riverAt(px, py, qx, qy); if (river === 3 || !clearWalls(p, q) || blocked(p, q)) return;
		// A way is cheapest along the edge between two uses, where it takes nobody's field, and dearest through wood and rough ground.
		const mx = (px + qx) / 2, my = (py + qy) / 2, nx = -(qy - py) / long * .12 * spacing, ny = (qx - px) / long * .12 * spacing, left = useAt(mx + nx, my + ny), right = useAt(mx - nx, my - ny);
		const ground = left !== right ? .85 : left >= WOOD ? 1.25 : 1;
		stretch(p, q, LANE); link(p, q, long * (1 + sloped(mx, my)) * ground + (river === 1 ? RURAL.ford.stream : river === 2 ? RURAL.ford.river : 0), river, 0);
	};
	/** Where a side of the lattice first runs into a street or a Region road, from its end `(ax, ay)`. */
	const meeting = (ax: number, ay: number, bx: number, by: number, skip: (s: number) => boolean): { t: number; s: number; u: number }[] => { const hits: { t: number; s: number; u: number }[] = [];
		for (const s of near(ax, ay, bx, by)) { if (kind[s] === LANE || kind[s]===BLOCK || skip(s)) continue; const cx = X[sa[s]!]!, cy = Y[sa[s]!]!, ex = X[sb[s]!]! - cx, ey = Y[sb[s]!]! - cy, rx = bx - ax, ry = by - ay, den = rx * ey - ry * ex; if (Math.abs(den) < 1e-15) continue;
			const t = ((cx - ax) * ey - (cy - ay) * ex) / den, u = ((cx - ax) * ry - (cy - ay) * rx) / den; if (t > 0 && t < 1 && u >= 0 && u <= 1) hits.push({ t, s, u }); }
		return hits.sort((a, b) => a.t - b.t || a.s - b.s); };
	// A side that runs into a street ends at the nearer end of that stretch on the City's edge or beyond it, never at one inside the town.
	const joined = (hit: { s: number; u: number }): number => { if (kind[hit.s] === ROAD) return junction(hit.s, hit.u); const [first, other] = hit.u < .5 ? [sa[hit.s]!, sb[hit.s]!] : [sb[hit.s]!, sa[hit.s]!]; return edge(first) ? first : edge(other) ? other : -1; };
	const sides = new Set<number>(); let work = 0;
	for (const ring of mesh.rings) for (let i = 0; i < ring.length; i++) {
		if (++work % 96 === 0) await checkpoint();
		const a = Math.min(ring[i]!, ring[(i + 1) % ring.length]!), b = Math.max(ring[i]!, ring[(i + 1) % ring.length]!), id = a * corners + b; if (sides.has(id)) continue; sides.add(id);
		const p = at[a]!, q = at[b]!; if (p < 0 && q < 0) continue;
		const hits = meeting(mesh.x[a]!, mesh.y[a]!, mesh.x[b]!, mesh.y[b]!, s => p >= 0 && touches(s, p) || q >= 0 && touches(s, q));
		// A side that meets nothing is a way from end to end; one that runs into a road or the City ends there, from either side.
		if (!hits.length) admit(p, q); else { if (p >= 0) admit(p, joined(hits[0]!)); if (q >= 0) admit(q, joined(hits[hits.length - 1]!)); }
	}
	await checkpoint();
	// The Region's roads are ways already: travelled cheaply, and never built again.
	const net = new Uint8Array(X.length);
	for (let s = 0; s < sa.length; s++) { if (kind[s] !== ROAD) continue; const order = on[s]!.map((n, i) => [along[s]![i]!, n] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(item => item[1]), chain = [sa[s]!, ...order, sb[s]!];
		for (let i = 0; i + 1 < chain.length; i++) { link(chain[i]!, chain[i + 1]!, far(X[chain[i]!]!, Y[chain[i]!]!, X[chain[i + 1]!]!, Y[chain[i + 1]!]!) * .45, 0, 2); net[chain[i]!] = 1; net[chain[i + 1]!] = 1; } }
	const N = X.length, inTown = new Uint8Array(N); for (const n of town) { inTown[n] = 1; net[n] = 1; }
	/** What it costs a road to end at a point of the network: nothing on a road or at a favoured place of the City's edge. */
	const ending = (n: number): number => !inTown[n] || favoured.has(ref[n]!) ? 0 : barred.has(ref[n]!) ? 3 * spacing : .5 * spacing;
	const reached = new Uint8Array(N), queue: number[] = []; for (let n = 0; n < N; n++) if (net[n] && adj[n]) { reached[n] = 1; queue.push(n); }
	for (let head = 0; head < queue.length; head++) for (const e of adj[queue[head]!]!) { const m = ea[e] === queue[head] ? eb[e]! : ea[e]!; if (!reached[m]) { reached[m] = 1; queue.push(m); } }
	const reach = new Float64Array(N), back = new Int32Array(N);
	/** The cheapest way from a point to the nearest goal, as its stretches from the goal back. A way that is built already costs a third. */
	const route = (from: number, goal: (n: number) => boolean, through: boolean): number[] | null => {
		reach.fill(Infinity); back.fill(-1); const heap = new Heap(); reach[from] = 0; heap.push(0, from); let best = -1, least = Infinity;
		for (let item = heap.pop(); item; item = heap.pop()) { const [d, n] = item; if (d > reach[n]!) continue; if (d >= least) break;
			if (n !== from && goal(n)) { if (d + ending(n) < least) { least = d + ending(n); best = n; } if (!through) continue; }
			for (const e of adj[n] ?? []) { const m = ea[e] === n ? eb[e]! : ea[e]!, next = d + cost[e]! * (state[e] ? .3 : 1); if (next < reach[m]!) { reach[m] = next; back[m] = e; heap.push(next, m); } } }
		if (best < 0) return null; const path: number[] = []; for (let n = best; n !== from;) { const e = back[n]!; path.push(e); n = ea[e] === n ? eb[e]! : ea[e]!; } return path;
	};
	const built: number[] = [], lay = (path: readonly number[]): void => { for (const e of path) { net[ea[e]!] = 1; net[eb[e]!] = 1; if (state[e] === 0) { state[e] = 1; built.push(e); } } };
	/** Joins a point to the network by a road of its own. */
	const connect = (n: number): boolean => { if (net[n]) return true; const path = route(n, m => net[m] === 1, false); if (!path) return false; lay(path); return true; };
	const roads = profile.ruralRoads, margin = Math.max(.04, .012 * H), draw = random(`${plan.stem}:rural`), jitter = Float64Array.from({ length: N }, () => draw());
	const faceOf = Int32Array.from({ length: N }, (_, n) => plan.faceAt(Math.min(W, Math.max(0, X[n]!)), Math.min(H, Math.max(0, Y[n]!)))), going = (n: number) => faceOf[n]! < 0 ? 0 : plan.access[faceOf[n]!]!;
	// Where settlement may stand: a point of the graph the network reaches, off the City's own edge and inside the frame. Without
	// rural roads that is a point of a Region road.
	const sites: number[] = []; for (let n = 0; n < N; n++) if (reached[n] && !inTown[n] && (roads !== 'none' || net[n]) && X[n]! > margin && Y[n]! > margin && X[n]! < W - margin && Y[n]! < H - margin && Number.isFinite(going(n))) sites.push(n);
	await checkpoint();
	const cityKm = cityWorkedKm(plan.radius), worth = new Float64Array(cells), farmed: number[] = [];
	for (let k = 0; k < cells; k++) { worth[k] = plan.access[k]! > cityKm && plan.access[k]! < Infinity ? plan.km2[k]! * RURAL_WORTH[use[k]!]! : 0; if (worth[k]! > 0) farmed.push(k); }
	const hamlets: number[] = [];
	if (profile.hamlets !== 'none') {
		const walk = RURAL.walkKm[profile.hamlets], apart = RURAL.apart * walk, claimed = new Uint8Array(cells), lists = new Map<number, number[]>(), liking = new Map<number, number>();
		let live = sites.filter(n => going(n) >= cityKm);
		for (const n of live) { lists.set(n, farmed.filter(k => far(plan.at[k]![0], plan.at[k]![1], X[n]!, Y[n]!) <= walk));
			// A hamlet likes a road that is there already, a crossroads, water, and the edge between ploughland and grazing.
			const k = faceOf[n]!, around = k < 0 ? [] : [k, ...plan.beside[k]!], tilled = around.some(m => use[m] === ARABLE), grazed = around.some(m => use[m] === MEADOW || use[m] === PASTURE);
			if (lists.size % 128 === 0) await checkpoint();
			liking.set(n, (net[n] ? 1.25 : 1) * ((adj[n]?.length ?? 0) >= 3 ? 1.1 : 1) * (k >= 0 && plan.water[k] ? 1.15 : 1) * (tilled && grazed ? 1.15 : 1) * (.95 + .1 * jitter[n]!)); }
		while (hamlets.length < RURAL.hamlets) { let pick = -1, most = 0; await checkpoint();
			for (const n of live) { if (hamlets.some(h => far(X[h]!, Y[h]!, X[n]!, Y[n]!) < apart)) continue; let land = 0; for (const k of lists.get(n)!) if (!claimed[k]) land += worth[k]!;
				if (land < RURAL.landKm2[0]) continue; const score = Math.min(land, 2.5) * liking.get(n)!; if (score > most) { most = score; pick = n; } }
			if (pick < 0) break; live = live.filter(n => n !== pick); if (roads !== 'none' && !connect(pick)) continue;
			hamlets.push(pick); for (const k of lists.get(pick)!) claimed[k] = 1; }
	}
	await checkpoint();
	// A road to the far edge of each large zone of arable: the way its harvest comes in.
	if (roads !== 'none') for (const zone of plan.zones.filter(item => item.use === 'arable' && item.cells.length >= RURAL.largeZone).sort((a, b) => b.km2 - a.km2 || a.cells[0]! - b.cells[0]!).slice(0, roads === 'few' ? 2 : 6)) {
		let pick = -1, most = -1; for (const k of zone.cells) for (const c of mesh.rings[k]!) { const n = at[c]!; if (n < 0 || !reached[n] || inTown[n]) continue; const out = plan.far[k]!; if (out > most) { most = out; pick = n; } }
		if (pick >= 0) connect(pick);
	}
	await checkpoint();
	// Neighbouring hamlets have a way between them where the roads they have would take them far round.
	if (roads === 'many') hamlets.forEach((h, i) => { let other = -1, least = 2.2 * RURAL.walkKm[profile.hamlets === 'many' ? 'many' : 'few'];
		hamlets.forEach((o, j) => { const d = far(X[h]!, Y[h]!, X[o]!, Y[o]!); if (j > i && d < least) { least = d; other = o; } }); if (other < 0) return;
		const path = route(h, n => n === other, true), fresh = path ? path.reduce((sum, e) => sum + (state[e] === 0 ? far(X[ea[e]!]!, Y[ea[e]!]!, X[eb[e]!]!, Y[eb[e]!]!) : 0), 0) : 0; if (path && fresh > 0 && fresh <= 1.4 * least) lay(path); });
	await checkpoint();
	// Farmsteads fill the ground no hamlet and no City is near, farthest from everything first, each on a road: one that is there, or
	// with many rural roads a lane of its own.
	const farmsteads: number[] = [], sep = Math.max(RURAL.farm.minKm, RURAL.farm.furlongs[profile.hamlets] * spacing), beside = (n: number): boolean => { for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const kind = useAt(X[n]! + dx * .2 * spacing, Y[n]! + dy * .2 * spacing); if (kind >= ARABLE && kind <= PASTURE) return true; } return false; };
	const pool = sites.filter(n => going(n) >= .8 * sep && !hamlets.includes(n) && beside(n)), room = new Float64Array(N).fill(4 * sep); let spurs = 0;
	for (const n of pool) for (const h of hamlets) room[n] = Math.min(room[n]!, far(X[h]!, Y[h]!, X[n]!, Y[n]!));
	await checkpoint();
	while (farmsteads.length < RURAL.farmsteads) { let pick = -1, most = 0; if (farmsteads.length % 8 === 7) await checkpoint();
		for (const n of pool) { if (room[n]! < sep || !net[n] && (roads !== 'many' || spurs >= RURAL.spurs)) continue; const score = room[n]! * (.85 + .3 * jitter[n]!); if (score > most) { most = score; pick = n; } }
		if (pick < 0) break; const lane = !net[pick]; if (lane && !connect(pick)) { room[pick] = 0; continue; } if (lane) spurs++;
		farmsteads.push(pick); for (const n of pool) room[n] = Math.min(room[n]!, far(X[pick]!, Y[pick]!, X[n]!, Y[n]!)); }
	await checkpoint();
	// What was built is stored: its points, the junctions it put on Region roads, its ways, fords and sites.
	const index = (n: number): number => { if (ref[n]! < 0) { ref[n] = P.length / 2; P.push(Math.round(X[n]! / W * 1e6) / 1e6, Math.round(Y[n]! / H * 1e6) / 1e6); } return ref[n]!; };
	const used = new Set<number>([...built.flatMap(e => [ea[e]!, eb[e]!]), ...hamlets, ...farmsteads]), splits = new Map<number, number[]>();
	urban.ways.rural = built.flatMap(e => [index(ea[e]!), index(eb[e]!)]);
	urban.fords = built.filter(e => ford[e]! > 0).map((e, i) => ({ id: `urban-ford-${i + 1}`, nodes: [index(ea[e]!), index(eb[e]!)] as [number, number] }));
	urban.hamlets = hamlets.map((n, i) => ({ id: `urban-hamlet-${i + 1}`, node: index(n) })); urban.farmsteads = farmsteads.map((n, i) => ({ id: `urban-farmstead-${i + 1}`, node: index(n) }));
	for (let s = 0; s < sa.length; s++) { if (kind[s] !== ROAD) continue; const order = on[s]!.map((n, i) => [along[s]![i]!, n] as const).filter(item => used.has(item[1])).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(item => index(item[1]));
		if (order.length) splits.set(pair(ref[sa[s]!]!, ref[sb[s]!]!), ref[sa[s]!]! < ref[sb[s]!]! ? order : order.reverse()); }
    if (splits.size) {
        const divide = (path: readonly number[], closed = false): number[] => {
            const nodes: number[] = [];
            path.forEach((n, i) => { nodes.push(n); const m = path[i + 1] ?? (closed ? path[0] : undefined), held = m === undefined ? undefined : splits.get(pair(n, m)); if (held) nodes.push(...(n < m! ? held : [...held].reverse())); });
            return nodes;
        };
        for (const street of urban.streets) street.nodes = divide(street.nodes);
        for(const bridge of urban.bridges)bridge.nodes=divide(bridge.nodes);
        for(const quay of urban.quays)quay.nodes=divide(quay.nodes);
        for(const lane of urban.roadside??[])lane.nodes=divide(lane.nodes);
        const dividePairs=(pairs:readonly number[]):number[]=>{const out:number[]=[];for(let i=0;i+1<pairs.length;i+=2){const path=divide([pairs[i]!,pairs[i+1]!]);for(let j=0;j+1<path.length;j++)out.push(path[j]!,path[j+1]!);}return out;};
        urban.ways.street=dividePairs(urban.ways.street);urban.ways.lane=dividePairs(urban.ways.lane);
        // A Region corridor can also bound a real urban face. Inserting its rural
        // junction subdivides that face's side, without changing any ground.
        const blocks: number[] = []; let cursor = 0;
        urban.sides = urban.sides.map(size => { const ring = divide(urban.blocks.slice(cursor, cursor + size), true); cursor += size; blocks.push(...ring); return ring.length; });
        urban.blocks = blocks;
    }
}
