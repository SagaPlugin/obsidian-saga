import type { MapDocument, MapPoint } from '../maps-model';
import { inIndexedTerritory, linkedTerritory, onIndexedBorder, routeTerritory } from './maps-route-continuity';
import { ringIndex, type RingIndex } from '../landscape/maps-v2-rings';
import { routeGroundCurrent, routeInputs, routeLength, routesSupported, samePoint, validateRouteIntersections, type RouteClass, type RouteEdge, type RouteGraph, type RouteRole } from './maps-routes';
import { acceptedTerrain, aspectOf, runoff, type V2Simulation } from '../landscape/maps-region-v2';
import { cellLocator, type CellLocator } from '../rendering/maps-v2-area-tools';
import { looseRoads } from '../landscape/maps-continuity';
import { smoothstep } from '../landscape/maps-v2-fields';
import { semanticResolution } from '../landscape/maps-v2-recipe';
import { REGION_V2_TERRAIN, TERRAIN_SLOPE } from '../landscape/maps-v2-taxonomy';
import { random } from '../maps-primitives';

/** The one terrain-routing engine behind automatic generation and manual authoring. Routes are searched over the
 * accepted V2 site/Delaunay graph; accepted route edges are embedded in that search as cheap corridors that may be
 * joined at a junction and never crossed or moved. Nothing here is persisted but the resulting nodes and polylines. */

/** Cost multipliers of a kilometre: an in-run corridor, an accepted generated edge, a Pinned/Authored one. No link
 * costs less than `FLOOR` per kilometre, which keeps the search heuristic admissible. */
export const ROUTE_REUSE = { fresh: .35, generated: .35, pinned: .25 } as const;
const FLOOR = .25, ALONG_RIVER = 8, ESTABLISHED = .15, STRIDE = 2 ** 21;
const linkKey = (a: number, b: number) => a < b ? a * STRIDE + b : b * STRIDE + a;

/** Seeded variation changes preferences, never physical passability or protected geometry. */
export const ROUTE_VARIATION = .18;
export interface RouteSearch { reuse?: boolean; avoid?: ReadonlySet<number>; /** Bound manual exception detours; increase distance preference only as necessary. */ maxKm?: number; directBias?: number; shortest?: boolean; }

export interface RouteGround {
	n: number; sites: readonly MapPoint[]; neighbours: readonly (readonly number[])[]; aspect: number; widthKm: number; heightKm: number;
	/** Mean site spacing, in map heights and in kilometres. */ spacing: number; spacingKm: number;
	/** Land that is neither lake nor foreign ground. */ passable: Uint8Array;
	/** Exact linked territory bounds routes; short gate connectors may reach a foreign mesh cell inside it. */ territory?: RingIndex; borderLand?: Uint8Array;
	/** Minimum explicit exception: cliff (1), water/lake (2), foreign ground (3); zero is ordinary land. */ barrier: Uint8Array;
	/** Cost of a kilometre across the cell: cell slope, wetness, cover, river banks and valley floors. */ factor: Float64Array;
	heights: readonly number[]; slope: readonly number[];
	/** Kilometres a new crossing of this river cell costs, 0 off a river; `major` marks rivers that get a crossing node. */ fee: Float64Array; major: Uint8Array;
	/** What a height gradient per map height counts for as a slope (a World's is gentler); 1 elsewhere. */ steep: number; locator: CellLocator;
}
const grounds = new WeakMap<object, { inputs: unknown[]; ground: RouteGround }>();
/** Derived once per accepted physical simulation and shared by every proposal over it; never stored. */
export function routeGround(doc: MapDocument): RouteGround {
	if (!routesSupported(doc)) throw new Error('Routes require a Region or Country V2 map.');
	if (!routeGroundCurrent(doc)) throw new Error('Terrain routing needs current ground. Regenerate the stale layers first.');
	const data = (kind: string): V2Simulation | undefined => doc.layers.find(l => l.kind === kind)?.simulation;
	const d = data('boundary'), e = data('elevation'), w = data('water'), r = data('rivers'), c = data('climate'), key = doc.layers.find(l => l.kind === 'terrain')?.generatedWith?.key;
	const n = d?.kind === 'domain' ? d.mask.length : 0;
	if (d?.kind !== 'domain' || e?.kind !== 'elevation' || w?.kind !== 'drainage' || r?.kind !== 'rivers' || c?.kind !== 'climate' || !key
		|| e.heights.length !== n || w.receiver.length !== n || r.siteCount !== n || c.moisture.length !== n) throw new Error('Terrain routing needs current ground. Regenerate the stale layers first.');
	const recipe = doc.generator.v2!.recipe, territory = linkedTerritory(doc) ? routeTerritory(doc) : undefined,
		inputs = [e, w, r, c, key, recipe.extent.widthKm, recipe.extent.heightKm, territory], known = grounds.get(d);
	if (known && known.inputs.every((value, i) => value === inputs[i])) return known.ground;
	const bounds = territory && ringIndex(territory), t = acceptedTerrain(doc, d, e, w, c, key), aspect = aspectOf(recipe), spacing = Math.sqrt(aspect / n), spacingKm = spacing * recipe.extent.heightKm;
	const outside = new Set(d.outside ?? []), lake = new Set(w.lakes.flat()), total = runoff(d.mask, w) || 1, near = d.mesh.neighbours;
	const passable = new Uint8Array(n), barrier = new Uint8Array(n), factor = new Float64Array(n), fee = new Float64Array(n), major = new Uint8Array(n);
	for (let i = 0; i < n; i++) { barrier[i] = outside.has(i) || bounds && !inIndexedTerritory(d.mesh.sites[i]!, bounds) ? 3 : d.mask[i]! <= 0 || lake.has(i) ? 2 : t.slope[i]! > 9 ? 1 : 0; passable[i] = barrier[i] === 0 ? 1 : 0; }
	// A river is crossed where a route passes through one of its cells; a greater river costs a longer detour to avoid.
	for (const path of r.paths) for (const i of path) if (passable[i]) {
		const share = Math.min(1, w.accumulation[i]! / total); fee[i] = Math.max(fee[i]!, spacingKm * (2.5 + 14 * smoothstep(0, .3, Math.sqrt(share)))); if (share >= .04) major[i] = 1;
	}
	for (let i = 0; i < n; i++) {
		if (!passable[i]) { factor[i] = 1e6; continue; }
		const label = t.labels[i]!, family = REGION_V2_TERRAIN[label]?.family, slope = Math.min(9, t.slope[i]!), around = near[i]!, dry = t.wetness[i]! < .5;
		// Altitude alone costs nothing: steep, wet and rough ground does, so a dry ridge can beat a marsh and a pass a wall.
		let f = 1 + .5 * (slope / TERRAIN_SLOPE.steep) ** 2 + 1.6 * smoothstep(.4, .8, t.wetness[i]!);
		f += family === 'wetland' ? 1.2 : family === 'ice' ? 3 : family === 'mountain' ? .8 : family === 'forest' ? .25 : label === 'desert' || label === 'badlands' || label === 'beach' ? .25 : 0;
		// A dry gentle river bank and the floor of a valley through rough ground are natural corridors.
		if (!fee[i] && dry && slope < TERRAIN_SLOPE.hilly && around.some(j => fee[j]! > 0)) f *= .88;
		if (dry && around.reduce((sum, j) => sum + e.heights[j]!, 0) / around.length - e.heights[i]! > .012 && around.some(j => t.slope[j]! >= TERRAIN_SLOPE.gentle)) f *= .9;
		// The frame is the edge of the map, not of the land: a road does not run along it.
		if (d.mesh.boundary[i]) f += .6;
		factor[i] = f;
	}
	const ground: RouteGround = { n, sites: d.mesh.sites, neighbours: near, aspect, widthKm: recipe.extent.widthKm, heightKm: recipe.extent.heightKm, spacing, spacingKm, passable, barrier, factor,
		heights: e.heights, slope: t.slope, fee, major, steep: semanticResolution(recipe).slope ?? 1, locator: cellLocator(d.mesh, aspect),
		...(bounds ? { territory: bounds, borderLand: Uint8Array.from(barrier, (b, i) => b === 3 && !lake.has(i) && t.slope[i]! <= 9 ? 1 : 0) } : {}) };
	grounds.set(d, { inputs, ground }); return ground;
}
/** Physical credibility of accepted geometry, including its endpoints. River crossings are allowed;
 * water/foreign ground and extreme cliffs are not. This does not reshape or bless an old input snapshot. */
export function routeGeometryOnGround(g: RouteGround, points: readonly MapPoint[], relax = 0): boolean {
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1]!, b = points[i]!, run = Math.hypot((b[0] - a[0]) * g.aspect, b[1] - a[1]), steps = Math.max(1, Math.ceil(run / (g.spacing * .2)));
		let gate: boolean | undefined;
		for (let k = 0; k <= steps; k++) {
			const p: MapPoint = [a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps], cell = g.locator.at(p);
			if (g.territory && relax < 3 && !inIndexedTerritory(p, g.territory)) return false;
			if (!g.passable[cell] && g.barrier[cell]! > relax) {
				gate ??= !!g.territory && run <= g.spacing * 3 && (onIndexedBorder(a, g.territory) || onIndexedBorder(b, g.territory));
				if (!gate || !g.borderLand?.[cell] || !inIndexedTerritory(p, g.territory!)) return false;
			}
			if (g.slope[cell]! > 9 && relax < 1) return false;
		}
	}
	return true;
}

const cross = (a: MapPoint, b: MapPoint, c: MapPoint) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const on = (p: MapPoint, a: MapPoint, b: MapPoint) => Math.abs(cross(a, b, p)) < 1e-12 && p[0] >= Math.min(a[0], b[0]) - 1e-12 && p[0] <= Math.max(a[0], b[0]) + 1e-12 && p[1] >= Math.min(a[1], b[1]) - 1e-12 && p[1] <= Math.max(a[1], b[1]) + 1e-12;
/** How two segments meet, by the rules route validation applies: 0 apart, 1 crossing or overlapping, 2 touching at
 * the single point `at`. */
function contact(p: MapPoint, q: MapPoint, a: MapPoint, b: MapPoint): { kind: 0 | 1 | 2; at?: MapPoint } {
	if (Math.min(p[0], q[0]) > Math.max(a[0], b[0]) + 1e-12 || Math.min(a[0], b[0]) > Math.max(p[0], q[0]) + 1e-12 || Math.min(p[1], q[1]) > Math.max(a[1], b[1]) + 1e-12 || Math.min(a[1], b[1]) > Math.max(p[1], q[1]) + 1e-12) return { kind: 0 };
	if (cross(p, q, a) * cross(p, q, b) < -1e-24 && cross(a, b, p) * cross(a, b, q) < -1e-24) return { kind: 1 };
	const contacts = [p, q].filter(v => on(v, a, b)).concat([a, b].filter(v => on(v, p, q)));
	if (!contacts.length) return { kind: 0 };
	return contacts.every(v => samePoint(v, contacts[0])) ? { kind: 2, at: contacts[0]! } : { kind: 1 };
}
/** A new segment may meet accepted geometry only end to end, at one point. */
const clear = (p: MapPoint, q: MapPoint, a: MapPoint, b: MapPoint): boolean => {
	const met = contact(p, q, a, b); return met.kind === 0 || met.kind === 2 && (samePoint(met.at!, p) || samePoint(met.at!, q)) && (samePoint(met.at!, a) || samePoint(met.at!, b));
};

interface Link { to: number; km: number; cost: number; base: number; }
interface Segment { a: MapPoint; b: MapPoint; va: number; vb: number; }
interface Embedded { edge: RouteEdge; vertices: number[]; /** Per vertex: a vertex of the stored polyline, not a sample between two. */ original: boolean[]; index: Map<number, number>; }

/** The search graph of one proposal: every mesh site, plus a vertex for each route node and for samples along each
 * accepted edge. Mesh links that would cross an accepted edge are closed; a route joins or crosses it through a
 * sample, which becomes a junction. */
export class RouteNet {
	readonly ground: RouteGround;
	readonly nodeVertex = new Map<string, number>(); readonly vertexNode = new Map<number, string>();
	/** Link → the accepted edge it runs along; interior vertex → that edge. */
	readonly along = new Map<number, string>(); readonly sample = new Map<number, string>(); readonly embedded = new Map<string, Embedded>();
	/** New links accepted in this proposal: later journeys are drawn onto them. */
	readonly usage = new Map<number, number>();
	searches = 0; expansions = 0; /** Deterministic bound on all search work of the proposal. */ limit = Infinity;
	private readonly extraPoints: MapPoint[] = []; private readonly links = new Map<number, Link[]>(); private readonly blocked = new Set<number>();
	private readonly segments: Segment[] = []; private readonly grid = new Map<number, number[]>(); private readonly crossed: Uint8Array;
	/** Accepted proposal paths use this local index only to keep later off-mesh connectors from crossing them. */
	private readonly committedGrid = new Map<number, Segment[]>();
	private readonly meshOpen = new Map<number, boolean>();
	private distance = new Float64Array(0); private previous = new Int32Array(0); private mark = new Uint32Array(0); private closed = new Uint32Array(0); private stamp = 0;
	private readonly preference: Float64Array;

	/** `reuse` gives the corridor discount of an accepted edge, or null to leave it out (an edge being rerouted). */
	constructor(doc: MapDocument, graph: RouteGraph, reuse: (edge: RouteEdge) => number | null,
		private readonly choices: { key?: string; reuseFloor?: number; /** Explicit manual exceptions only. */ relax?: number } = {}) {
		const accepted = routeGround(doc), relax = choices.relax ?? 0;
		const g = this.ground = relax ? { ...accepted, passable: Uint8Array.from(accepted.barrier, b => b <= relax ? 1 : 0),
			slope: accepted.slope.map(s => Math.min(9, s)),
			factor: Float64Array.from(accepted.factor, (f, i) => accepted.barrier[i] ? [0, 12, 24, 48][accepted.barrier[i]]! : f) } : accepted;
		this.crossed = new Uint8Array(g.n);
		const rng = random(`routes:${choices.key ?? ''}`);
		this.preference = Float64Array.from({ length: g.n }, () => choices.key === undefined ? 1 : 1 + ROUTE_VARIATION * (2 * rng() - 1));
		for (const node of graph.nodes) { const v = this.vertexAt(node.point); this.nodeVertex.set(node.id, v); if (!this.vertexNode.has(v)) this.vertexNode.set(v, node.id); }
		// A handed road offers no place to join nearer to its ends than elsewhere: a bypass there would run through the town's own City map (contract 2).
		const above = doc.generator.v2?.inherited?.parentMapId, given = above !== undefined && looseRoads(doc, above);
		for (const edge of graph.edges) {
			const factor = reuse(edge); if (factor === null) continue; const whole = given && edge.lineage?.mapId === above ? Math.floor : Math.ceil;
			const vertices = [this.nodeVertex.get(edge.from)!], original = [true], last = edge.points.length - 1;
			for (let i = 1; i <= last; i++) {
				const a = edge.points[i - 1]!, b = edge.points[i]!, pieces = Math.max(1, whole(Math.hypot((b[0] - a[0]) * g.aspect, b[1] - a[1]) / (g.spacing * .75)));
				for (let k = 1; k < pieces; k++) { vertices.push(this.vertexAt([a[0] + (b[0] - a[0]) * k / pieces, a[1] + (b[1] - a[1]) * k / pieces])); original.push(false); }
				vertices.push(i === last ? this.nodeVertex.get(edge.to)! : this.vertexAt(b)); original.push(true);
			}
			const index = new Map<number, number>(); vertices.forEach((v, k) => { index.set(v, k); if (k && k < vertices.length - 1) this.sample.set(v, edge.id); });
			this.embedded.set(edge.id, { edge, vertices, original, index });
			for (let k = 1; k < vertices.length; k++) {
				const u = vertices[k - 1]!, v = vertices[k]!; if (u === v) continue;
				const km = this.km(u, v); this.link(u, v, km, km * Math.max(FLOOR, factor), this.groundCost(u, v)); this.along.set(linkKey(u, v), edge.id);
				const segment = { a: this.point(u), b: this.point(v), va: u, vb: v }, id = this.segments.push(segment) - 1;
				for (const square of this.squares(segment.a, segment.b)) { const list = this.grid.get(square); if (list) list.push(id); else this.grid.set(square, [id]); }
			}
		}
		// A mesh link that meets an accepted edge anywhere but at a shared vertex is closed.
		for (const s of this.segments) {
			const middle: MapPoint = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2], reach = Math.hypot((s.b[0] - s.a[0]) * g.aspect, s.b[1] - s.a[1]) / 2 + g.spacing * 3;
			for (const i of g.locator.within(middle, reach)) for (const j of g.neighbours[i]!) {
				const key = linkKey(i, j); if (this.blocked.has(key) || this.along.has(key)) continue;
				const met = contact(g.sites[i]!, g.sites[j]!, s.a, s.b); if (met.kind === 0) continue;
				const shared = i === s.va || i === s.vb ? g.sites[i]! : j === s.va || j === s.vb ? g.sites[j]! : undefined;
				if (!(shared && met.kind === 2 && samePoint(met.at!, shared))) this.blocked.add(key);
			}
		}
		// Every vertex off the mesh reaches the sites around it over open ground.
		for (let x = 0; x < this.extraPoints.length; x++) {
			const v = g.n + x, p = this.extraPoints[x]!, cell = g.locator.at(p);
			// A node on water or foreign ground is no terrain destination; a kept edge across it is still joined along its length.
			const gate = !!g.territory && !!g.borderLand?.[cell] && onIndexedBorder(p, g.territory);
			if (!g.passable[cell] && !this.sample.has(v) && !gate) continue;
			for (const t of gate ? g.locator.within(p, g.spacing * 3) : [cell, ...g.neighbours[cell]!]) {
				if (!g.passable[t]) continue;
				const q = g.sites[t]!; if (!this.open(p, q, v, t)) continue;
			if (!routeGeometryOnGround(g, [p, q]) || !Number.isFinite(this.lineCost(p, q))) continue;
			const km = this.km(v, t), from = g.passable[cell] ? cell : t;
				this.link(v, t, km, km * ((g.factor[from]! + g.factor[t]!) / 2 + this.grade(from, t)));
			}
		}
	}
	get size(): number { return this.ground.n + this.extraPoints.length; }
	point(v: number): MapPoint { return v < this.ground.n ? this.ground.sites[v]! : this.extraPoints[v - this.ground.n]!; }
	km(u: number, v: number): number { const a = this.point(u), b = this.point(v); return Math.hypot((b[0] - a[0]) * this.ground.widthKm, (b[1] - a[1]) * this.ground.heightKm); }
	/** A point that is a site is that site; any other point gets a vertex of its own. */
	private vertexAt(p: MapPoint): number {
		const g = this.ground, cell = g.locator.at(p); if (samePoint(g.sites[cell]!, p)) return cell;
		this.extraPoints.push([p[0], p[1]]); return g.n + this.extraPoints.length - 1;
	}
	private link(u: number, v: number, km: number, cost: number, base = cost): void {
		for (const [a, b] of [[u, v], [v, u]] as const) { const list = this.links.get(a); if (list) list.push({ to: b, km, cost, base }); else this.links.set(a, [{ to: b, km, cost, base }]); }
	}
	private preferenceOf(v: number): number { return this.preference[v < this.ground.n ? v : this.ground.locator.at(this.point(v))]!; }
	private groundCost(u: number, v: number): number {
		const g = this.ground, a = g.locator.at(this.point(u)), b = g.locator.at(this.point(v));
		return this.km(u, v) * ((g.factor[a]! + g.factor[b]!) / 2 + this.grade(a, b));
	}
	private squares(a: MapPoint, b: MapPoint): number[] {
		const g = this.ground, size = g.spacing * 2, out: number[] = [];
		const x0 = Math.floor(Math.min(a[0], b[0]) * g.aspect / size), x1 = Math.floor(Math.max(a[0], b[0]) * g.aspect / size), y0 = Math.floor(Math.min(a[1], b[1]) / size), y1 = Math.floor(Math.max(a[1], b[1]) / size);
		for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push(y * 65536 + x);
		return out;
	}
	/** Accepted segments near a new one. */
	private near(a: MapPoint, b: MapPoint): Segment[] {
		const seen = new Set<number>(), out: Segment[] = [];
		for (const square of this.squares(a, b)) for (const id of this.grid.get(square) ?? []) if (!seen.has(id)) { seen.add(id); out.push(this.segments[id]!); }
		return out;
	}
	/** A connector may touch accepted geometry only at the vertices it joins. */
	private open(p: MapPoint, q: MapPoint, u: number, v: number): boolean {
		for (const s of this.near(p, q)) {
			const met = contact(p, q, s.a, s.b); if (met.kind === 0) continue;
			if (met.kind === 2 && ((u === s.va || u === s.vb) && samePoint(met.at!, p) || (v === s.va || v === s.vb) && samePoint(met.at!, q))) continue;
			return false;
		}
		return true;
	}
	private openCommitted(u: number, v: number): boolean {
		if (!this.committedGrid.size) return true;
		const p = this.point(u), q = this.point(v), seen = new Set<Segment>();
		for (const square of this.squares(p, q)) for (const s of this.committedGrid.get(square) ?? []) {
			if (seen.has(s)) continue; seen.add(s);
			const met = contact(p, q, s.a, s.b); if (met.kind === 0) continue;
			if (met.kind === 2 && ((u === s.va || u === s.vb) && samePoint(met.at!, p) || (v === s.va || v === s.vb) && samePoint(met.at!, q))) continue;
			return false;
		}
		return true;
	}
	/** Whether a new segment keeps clear of every accepted edge, meeting one only end to end. */
	clearOfAccepted(p: MapPoint, q: MapPoint): boolean { return this.near(p, q).every(s => clear(p, q, s.a, s.b)); }
	/** Nonlinear cost of climbing along a link, per kilometre. */
	private grade(a: number, b: number): number {
		const g = this.ground, pa = g.sites[a]!, pb = g.sites[b]!, run = Math.hypot((pb[0] - pa[0]) * g.aspect, pb[1] - pa[1]); if (!run) return 0;
		return Math.min(50, 1.4 * (Math.abs(g.heights[b]! - g.heights[a]!) / run * g.steep / TERRAIN_SLOPE.hilly) ** 2);
	}
	/** Cost of the mesh link a → b: distance, ground, climb, the river entered and the corridor already there. */
	private cost(a: number, b: number, key: number, reuse = true): number {
		const g = this.ground; let f = (g.factor[a]! + g.factor[b]!) / 2 + this.grade(a, b);
		if (g.fee[a]! > 0 && g.fee[b]! > 0) f *= ALONG_RIVER;
		const used = reuse && this.usage.has(key), km = this.km(a, b);
		return km * Math.max(FLOOR, f * (this.preference[a]! + this.preference[b]!) / 2 * (used ? this.choices.reuseFloor ?? ROUTE_REUSE.fresh : 1)) + (g.fee[b]! > 0 && !(g.fee[a]! > 0) ? g.fee[b]! * (used || this.crossed[b] ? ESTABLISHED : 1) : 0);
	}
	private each(v: number, forbidden: ReadonlySet<number> | undefined, visit: (to: number, cost: number, km: number) => void, search: RouteSearch = {}): void {
		const g = this.ground;
		if (v < g.n && g.passable[v]) for (const j of g.neighbours[v]!) {
			if (!g.passable[j] || search.avoid?.has(j)) continue;
			const key = linkKey(v, j); if (this.blocked.has(key) || this.along.has(key) || forbidden?.has(key)) continue;
			let open = this.meshOpen.get(key);
			if (open === undefined) { open = Number.isFinite(this.lineCost(g.sites[v]!, g.sites[j]!)); this.meshOpen.set(key, open); }
			if (!open) continue;
			visit(j, this.cost(v, j, key, search.reuse !== false), this.km(v, j));
		}
		for (const link of this.links.get(v) ?? []) {
			if (!Number.isFinite(link.cost) || search.avoid?.has(link.to)) continue;
			const key = linkKey(v, link.to); if (forbidden?.has(key)) continue;
			if (!this.along.has(key) && !this.usage.has(key) && !this.openCommitted(v, link.to)) continue;
			const used = this.along.has(key) || this.usage.has(key);
			const cost = search.reuse === false ? link.base : used && this.choices.reuseFloor !== undefined ? Math.min(link.cost, link.base * this.choices.reuseFloor) : this.usage.has(key) && !this.along.has(key) ? link.cost * ROUTE_REUSE.fresh : link.cost;
			visit(link.to, Math.max(link.km * FLOOR, cost * (this.preferenceOf(v) + this.preferenceOf(link.to)) / 2), link.km);
		}
	}
	private prepare(): void {
		if (this.distance.length < this.size) { this.distance = new Float64Array(this.size); this.previous = new Int32Array(this.size); this.mark = new Uint32Array(this.size); this.closed = new Uint32Array(this.size); this.stamp = 0; }
		this.stamp++; this.searches++;
	}
	private spend(): void { if (++this.expansions > this.limit) throw new Error('Route search exhausted its deterministic work budget. Lower the route density or map detail. No output was committed.'); }
	/** Cheapest path between two vertices, or null when no land joins them. Equal costs resolve by vertex index. */
	find(source: number, target: number, forbidden?: ReadonlySet<number>, search: RouteSearch = {}): number[] | null {
		// Off-mesh connectors are alternatives, not accepted corridors. Two such alternatives can cross
		// before either is committed; reject that link and search again instead of returning a self-crossing path.
		let excluded = forbidden;
		for (;;) {
			const path = this.search(source, target, excluded, search); if (!path) return null;
			const conflict = this.crossingLink(path); if (conflict === null) return path;
			excluded = new Set([...(excluded ?? []), conflict]);
		}
	}
	/** Explicit/local routing may share a corridor, but cannot buy a large detour with its discount or rough-ground costs.
	 * Find the shortest physically valid walk first, then favour easier terrain within a small distance allowance. */
	findDirect(source: number, target: number, forbidden?: ReadonlySet<number>, search: RouteSearch = {}): number[] | null {
		const km = (path: readonly number[]) => path.slice(1).reduce((sum, v, i) => sum + this.km(path[i]!, v), 0);
		const shortest = this.find(source, target, forbidden, { ...search, reuse: false, shortest: true });
		if (!shortest || search.maxKm !== undefined && km(shortest) > search.maxKm) return null;
		const maxKm = Math.min(search.maxKm ?? Infinity, km(shortest) * 1.15 + this.ground.spacingKm * .5);
		for (const directBias of [1, 4, 16]) {
			const path = this.find(source, target, forbidden, { ...search, shortest: false, maxKm, directBias });
			if (path && km(path) <= maxKm) return path;
		}
		return shortest;
	}
	private crossingLink(path: readonly number[]): number | null {
		const index = new Map<number, Segment[]>();
		for (let i = 1; i < path.length; i++) {
			const segment: Segment = { va: path[i - 1]!, vb: path[i]!, a: this.point(path[i - 1]!), b: this.point(path[i]!) }, seen = new Set<Segment>();
			for (const square of this.squares(segment.a, segment.b)) for (const other of index.get(square) ?? []) {
				if (seen.has(other)) continue; seen.add(other);
				const met = contact(segment.a, segment.b, other.a, other.b);
				if (met.kind === 0 || met.kind === 2 && segment.va === other.vb && samePoint(met.at!, segment.a)) continue;
				const candidates = [segment, other].filter(s => !this.along.has(linkKey(s.va, s.vb)));
				const reject = candidates.find(s => s.va >= this.ground.n || s.vb >= this.ground.n) ?? candidates[0];
				if (!reject) throw new Error('Accepted route corridors conflict. Review their geometry before routing.');
				return linkKey(reject.va, reject.vb);
			}
			for (const square of this.squares(segment.a, segment.b)) { const list = index.get(square); if (list) list.push(segment); else index.set(square, [segment]); }
		}
		return null;
	}
	private search(source: number, target: number, forbidden?: ReadonlySet<number>, search: RouteSearch = {}): number[] | null {
		if (source === target) return null;
		this.prepare(); const { distance, previous, mark, closed, stamp } = this, heap = new Heap(), goal = this.point(target), g = this.ground;
		const ahead = (v: number) => { const p = this.point(v); return Math.hypot((p[0] - goal[0]) * g.widthKm, (p[1] - goal[1]) * g.heightKm) * FLOOR; };
		distance[source] = 0; previous[source] = -1; mark[source] = stamp; heap.push(ahead(source), source);
		while (heap.size) {
			const v = heap.pop(); if (closed[v] === stamp) continue; closed[v] = stamp;
			if (v === target) { const path = [v]; for (let at = previous[v]!; at >= 0; at = previous[at]!) path.push(at); return path.reverse(); }
			this.spend(); const base = distance[v]!;
			this.each(v, forbidden, (to, cost) => {
				if (search.maxKm !== undefined && this.km(source, to) + this.km(to, target) > search.maxKm) return;
				if (search.shortest) cost = this.km(v, to);
				else if (search.directBias) cost += this.km(v, to) * search.directBias;
				if (closed[to] === stamp) return; const next = base + cost;
				if (mark[to] !== stamp || next < distance[to]!) { mark[to] = stamp; distance[to] = next; previous[to] = v; heap.push(next + ahead(to), to); }
			}, search);
		}
		return null;
	}
	/** Records a path's new links, so later journeys reuse them, and its river crossings as established. */
	commit(path: readonly number[]): void {
		const g = this.ground;
		for (let i = 1; i < path.length; i++) {
			const u = path[i - 1]!, v = path[i]!, key = linkKey(u, v); if (this.along.has(key)) continue;
			if (!this.usage.has(key)) {
				const s: Segment = { a: this.point(u), b: this.point(v), va: u, vb: v };
				for (const square of this.squares(s.a, s.b)) { const list = this.committedGrid.get(square); if (list) list.push(s); else this.committedGrid.set(square, [s]); }
				// Mesh links are planar already. Only a new off-mesh connector can cross one; close its local crossings once.
				if (u >= g.n || v >= g.n) {
					const middle: MapPoint = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2], reach = Math.hypot((s.b[0] - s.a[0]) * g.aspect, s.b[1] - s.a[1]) / 2 + g.spacing * 2;
					for (const at of g.locator.within(middle, reach)) for (const to of g.neighbours[at]!) if (at < to && !clear(g.sites[at]!, g.sites[to]!, s.a, s.b)) this.blocked.add(linkKey(at, to));
				}
			}
			this.usage.set(key, (this.usage.get(key) ?? 0) + 1);
		}
		for (const v of path) if (v < g.n && g.fee[v]! > 0) this.crossed[v] = 1;
	}
	keys(path: readonly number[]): number[] { return path.slice(1).map((v, i) => linkKey(path[i]!, v)); }
	/** Length of the shortest way between two vertices over corridors that already exist; Infinity when they are not joined. */
	networkKm(source: number, target: number): number {
		this.prepare(); const { distance, mark, closed, stamp } = this, heap = new Heap(), g = this.ground;
		distance[source] = 0; mark[source] = stamp; heap.push(0, source);
		while (heap.size) {
			const v = heap.pop(); if (closed[v] === stamp) continue; closed[v] = stamp; if (v === target) return distance[v]!;
			this.spend(); const base = distance[v]!;
			const visit = (to: number, km: number) => { if (closed[to] !== stamp && (mark[to] !== stamp || base + km < distance[to]!)) { mark[to] = stamp; distance[to] = base + km; heap.push(base + km, to); } };
			if (v < g.n) for (const j of g.neighbours[v]!) if (this.usage.has(linkKey(v, j))) visit(j, this.km(v, j));
			for (const link of this.links.get(v) ?? []) { if (!Number.isFinite(link.cost)) continue; const key = linkKey(v, link.to); if (this.usage.has(key) || this.along.has(key)) visit(link.to, link.km); }
		}
		return Infinity;
	}
	/** One search from every source at once: the pairs whose cost regions touch, each with the cost and length of the
	 * cheapest way between them through that border. This is the sparse candidate set; no pair is searched on its own. */
	neighbourPairs(sources: readonly number[]): { a: number; b: number; cost: number; km: number }[] {
		this.prepare(); const { distance, mark, closed, stamp } = this, heap = new Heap(), owner = new Int32Array(this.size).fill(-1), length = new Float64Array(this.size);
		sources.forEach((v, k) => { if (owner[v]! >= 0) return; owner[v] = k; distance[v] = 0; mark[v] = stamp; heap.push(0, v); });
		while (heap.size) {
			const v = heap.pop(); if (closed[v] === stamp) continue; closed[v] = stamp; this.spend();
			const base = distance[v]!;
			this.each(v, undefined, (to, cost, km) => {
				if (closed[to] === stamp) return;
				if (mark[to] !== stamp || base + cost < distance[to]!) { mark[to] = stamp; distance[to] = base + cost; owner[to] = owner[v]!; length[to] = length[v]! + km; heap.push(base + cost, to); }
			});
		}
		const pairs = new Map<number, { a: number; b: number; cost: number; km: number }>();
		for (let v = 0; v < this.size; v++) {
			if (closed[v] !== stamp) continue;
			this.each(v, undefined, (to, cost, km) => {
				if (closed[to] !== stamp || owner[to] === owner[v]) return;
				const a = Math.min(owner[v]!, owner[to]!), b = Math.max(owner[v]!, owner[to]!), key = a * 65536 + b, total = distance[v]! + cost + distance[to]!, known = pairs.get(key);
				if (!known || total < known.cost) pairs.set(key, { a, b, cost: total, km: length[v]! + km + length[to]! });
			});
		}
		return [...pairs.values()].sort((x, y) => x.a - y.a || x.b - y.b);
	}
	/** Ground cost of a straight segment, as a shortcut is judged: Infinity over water, foreign ground or a river it
	 * does not already cross at one of its ends. */
	lineCost(p: MapPoint, q: MapPoint): number {
		// Cost samples are midpoints; accepted-geometry validation also samples ends.
		// Use its verdict before searching/smoothing so a narrow territorial indentation
		// cannot be crossed between cost samples and produce an immediately invalid route.
		if (!routeGeometryOnGround(this.ground, [p, q])) return Infinity;
		const g = this.ground, run = Math.hypot((q[0] - p[0]) * g.aspect, q[1] - p[1]), steps = Math.max(8, Math.ceil(run / (g.spacing * .2))), ends = [g.locator.at(p), g.locator.at(q)];
		const km = Math.hypot((q[0] - p[0]) * g.widthKm, (q[1] - p[1]) * g.heightKm) / steps; let cost = 0;
		for (let k = 0; k < steps; k++) {
			// Check sample boundaries too: a short crossing of a river-cell corner can fall
			// between the midpoint samples. Keep the existing midpoint cost integration.
			const boundary = k / steps, at = g.locator.at([p[0] + (q[0] - p[0]) * boundary, p[1] + (q[1] - p[1]) * boundary]);
			if (!ends.includes(at) && g.fee[at]! > 0 && !this.choices.relax) return Infinity;
			const t = (k + .5) / steps, cell = g.locator.at([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
			if (!g.passable[cell] && !g.borderLand?.[cell] || !ends.includes(cell) && g.fee[cell]! > 0 && !this.choices.relax) return Infinity;
			cost += km * ((g.passable[cell] ? g.factor[cell]! : 1) + Math.min(50, .9 * (g.slope[cell]! / TERRAIN_SLOPE.hilly) ** 2));
		}
		return cost;
	}
}
/** Binary heap of (priority, vertex); equal priorities pop the lower vertex first. */
class Heap {
	private readonly keys: number[] = []; private readonly values: number[] = [];
	get size(): number { return this.keys.length; }
	private before(i: number, j: number): boolean { return this.keys[i]! < this.keys[j]! || this.keys[i] === this.keys[j] && this.values[i]! < this.values[j]!; }
	private swap(i: number, j: number): void { const k = this.keys[i]!, v = this.values[i]!; this.keys[i] = this.keys[j]!; this.values[i] = this.values[j]!; this.keys[j] = k; this.values[j] = v; }
	push(key: number, value: number): void {
		let i = this.keys.push(key) - 1; this.values.push(value);
		while (i > 0) { const parent = (i - 1) >> 1; if (!this.before(i, parent)) break; this.swap(i, parent); i = parent; }
	}
	pop(): number {
		const top = this.values[0]!, last = this.keys.length - 1; this.swap(0, last); this.keys.pop(); this.values.pop();
		for (let i = 0; ;) { const left = i * 2 + 1, right = left + 1; let best = i;
			if (left < last && this.before(left, best)) best = left; if (right < last && this.before(right, best)) best = right;
			if (best === i) break; this.swap(i, best); i = best; }
		return top;
	}
}

export interface RouteAssembly {
	origin: RouteEdge['origin']; placementState: RouteEdge['placementState']; /** Marks authored edges whose shape the engine found. */ routed: boolean;
	/** Give river crossings and passes nodes of their own (generation); authoring keeps them as fixed vertices only. */ roles: boolean;
	classOf: (path: number) => RouteClass; node: () => string; edge: () => string;
	/** Edges taken out of the graph for rerouting that connections still name: their ends orient those walks. */ removed?: readonly { id: string; from: string; to: string }[];
}
export interface AssembledRoutes { /** Per path: its ordered walk of edge IDs. */ walks: string[][]; /** From-side-first replacements of accepted corridors split by this assembly. */ splitWalks: Map<string, string[]>; /** New edges, with the raw mesh polyline each was simplified from. */ created: string[]; rawVertices: number; vertices: number; /** True when simplification was abandoned for the raw mesh paths. */ fallback: boolean; }

/** Turns searched paths into graph topology: shared stretches become one edge, convergence and divergence a junction,
 * an accepted edge joined part-way is split at a junction without changing its shape, and each new chain is
 * simplified into a validated physical polyline. Mutates `graph`; the caller validates the whole proposal. */
export function assembleRoutes(doc: MapDocument, graph: RouteGraph, net: RouteNet, paths: readonly (readonly number[])[], style: RouteAssembly): AssembledRoutes {
	const g = net.ground, fresh = new Map<number, number[]>(), owner = new Map<number, number>(), keyed = new Set<number>();
	paths.forEach((path, k) => {
		keyed.add(path[0]!); keyed.add(path[path.length - 1]!);
		for (let i = 1; i < path.length; i++) {
			const u = path[i - 1]!, v = path[i]!, key = linkKey(u, v); if (net.along.has(key) || owner.has(key)) continue;
			owner.set(key, k); for (const [a, b] of [[u, v], [v, u]] as const) { const list = fresh.get(a); if (list) list.push(b); else fresh.set(a, [b]); }
		}
	});
	const pass = (v: number, list: readonly number[]) => v < g.n && list.every(u => u < g.n && g.heights[u]! < g.heights[v]!) && g.heights[v]! >= .34 && g.neighbours[v]!.filter(j => g.heights[j]! > g.heights[v]! + .02).length >= 2;
	const roles = new Map<number, RouteRole>();
	for (const [v, list] of fresh) {
		if (net.vertexNode.has(v) || net.sample.has(v) || list.length !== 2) keyed.add(v);
		else if (style.roles && g.major[v]) { keyed.add(v); roles.set(v, 'crossing'); }
		else if (style.roles && pass(v, list)) { keyed.add(v); roles.set(v, 'pass'); }
	}
	// Chains of new links between keyed vertices, found in vertex order so identical inputs give identical edges.
	const chains: { vertices: number[]; owner: number }[] = [], walked = new Set<number>();
	for (const v of [...keyed].sort((a, b) => a - b)) for (const w of [...(fresh.get(v) ?? [])].sort((a, b) => a - b)) {
		if (walked.has(linkKey(v, w))) continue;
		const vertices = [v, w]; walked.add(linkKey(v, w));
		for (let before = v, at = w; !keyed.has(at);) { const next = fresh.get(at)!.find(u => u !== before)!; walked.add(linkKey(at, next)); vertices.push(next); before = at; at = next; }
		const first = owner.get(linkKey(v, w))!;
		// A loop back to its own start is two edges through its middle: an edge joins two different nodes.
		if (vertices[0] === vertices[vertices.length - 1]) { const middle = vertices.length >> 1; keyed.add(vertices[middle]!); chains.push({ vertices: vertices.slice(0, middle + 1), owner: first }, { vertices: vertices.slice(middle), owner: first }); }
		else chains.push({ vertices, owner: first });
	}
	// Nodes: accepted nodes as they are, a junction where an accepted edge is joined, a new node on the mesh elsewhere.
	const nodeOf = new Map<number, string>(), splits = new Map<string, number[]>();
	for (const v of [...keyed].sort((a, b) => a - b)) {
		const known = net.vertexNode.get(v); if (known) nodeOf.set(v, known);
		if (!known && !fresh.has(v)) continue;
		const edgeId = net.sample.get(v);
		if (edgeId) { const list = splits.get(edgeId) ?? []; list.push(net.embedded.get(edgeId)!.index.get(v)!); splits.set(edgeId, list); continue; }
		if (known) continue;
		const id = style.node(); graph.nodes.push({ id, role: roles.get(v) ?? 'junction', point: [...net.point(v)] as MapPoint }); nodeOf.set(v, id);
	}
	const ends = new Map([...graph.edges, ...(style.removed ?? [])].map(edge => [edge.id, { from: edge.from, to: edge.to }])), pieces = new Map<string, { bounds: number[]; ids: string[] }>();
	for (const edgeId of [...splits.keys()].sort()) {
		const held = net.embedded.get(edgeId)!, edge = held.edge, base = structuredClone(edge), bounds = [0, ...[...new Set(splits.get(edgeId))].sort((a, b) => a - b), held.vertices.length - 1], ids: string[] = [];
		const nodes = bounds.map((at, k) => { if (k === 0) return base.from; if (k === bounds.length - 1) return base.to;
			// A Location can stand exactly on an accepted interior mesh vertex. Split there
			// through its existing node so a reused walk actually ends at that Location.
			const known = nodeOf.get(held.vertices[at]!); if (known) return known;
			const id = style.node(); graph.nodes.push({ id, role: 'junction', point: [...net.point(held.vertices[at]!)] as MapPoint }); nodeOf.set(held.vertices[at]!, id); return id; });
		for (let k = 0; k + 1 < bounds.length; k++) {
			const from = bounds[k]!, to = bounds[k + 1]!, points = held.vertices.slice(from, to + 1).flatMap((v, i, list) => i === 0 || i === list.length - 1 || held.original[from + i] ? [[...net.point(v)] as MapPoint] : []);
			// The from-side keeps the accepted ID; shape, class, protection and consumed inputs are unchanged.
			const piece = k === 0 ? edge : { ...structuredClone(base), id: style.edge() };
			piece.from = nodes[k]!; piece.to = nodes[k + 1]!; piece.points = points; piece.lengthKm = routeLength(doc, points);
			if (k) graph.edges.push(piece); ids.push(piece.id);
		}
		pieces.set(edgeId, { bounds, ids });
	}
	if (pieces.size) for (const connection of graph.connections) {
		let at = connection.from; const walk: string[] = [];
		for (const id of connection.edgeIds) { const end = ends.get(id)!, forward = end.from === at, split = pieces.get(id)?.ids; walk.push(...(split ? forward ? split : [...split].reverse() : [id])); at = forward ? end.to : end.from; }
		connection.edgeIds = walk;
	}
	// Simplify each chain against the accepted geometry and every other chain as it currently stands.
	const raw = chains.map(chain => chain.vertices.map(v => [...net.point(v)] as MapPoint)), shapes = raw.map(points => points);
	const free = (p: MapPoint, q: MapPoint, self: number) => net.clearOfAccepted(p, q) && shapes.every((points, k) => k === self || points.every((b, i) => i === 0 || clear(p, q, points[i - 1]!, b)));
	chains.forEach((chain, c) => {
		const points = raw[c]!, last = points.length - 1, locked = chain.vertices.map((v, i) => i === 0 || i === last || v < g.n && g.fee[v]! > 0), sums = [0];
		for (let i = 1; i <= last; i++) { const cost = net.lineCost(points[i - 1]!, points[i]!); sums.push(sums[i - 1]! + (Number.isFinite(cost) ? cost : routeLength(doc, [points[i - 1]!, points[i]!]) * 4)); }
		// Collapse mesh zigzags only: a straight line replaces the vertices it passes within most of a cell of, on comparable
		// ground. A bend the search made around a slope, a marsh or water is wider than that and stays.
		const kept = [0], near = (i: number, j: number) => { const a = points[i]!, b = points[j]!, x = (b[0] - a[0]) * g.aspect, y = b[1] - a[1], run = Math.hypot(x, y) || 1;
			for (let k = i + 1; k < j; k++) if (Math.abs(((points[k]![0] - a[0]) * g.aspect) * y - (points[k]![1] - a[1]) * x) / run > g.spacing * .7) return false; return true; };
		for (let i = 0; i < last;) {
			let reach = i + 1; while (reach < last && !locked[reach] && reach - i < 24) reach++;
			let j = reach; for (; j > i + 1; j--) if (near(i, j) && net.lineCost(points[i]!, points[j]!) <= (sums[j]! - sums[i]!) * 1.08 && free(points[i]!, points[j]!, c)) break;
			kept.push(j); i = j;
		}
		// Round the remaining corners where the cut stays on valid ground; fixed vertices and gentle bends are left.
		let line = kept.map(i => points[i]!), fixed = kept.map(i => locked[i]!), out: MapPoint[] = [], held: boolean[] = [];
		for (let round = 0; round < 2; round++) {
		out = [line[0]!]; held = [true];
		for (let k = 1; k + 1 < line.length; k++) {
			const u = line[k - 1]!, v = line[k]!, w = line[k + 1]!, ax = (v[0] - u[0]) * g.aspect, ay = v[1] - u[1], bx = (w[0] - v[0]) * g.aspect, by = w[1] - v[1], la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
			const q: MapPoint = [v[0] + (u[0] - v[0]) * .25, v[1] + (u[1] - v[1]) * .25], r: MapPoint = [v[0] + (w[0] - v[0]) * .25, v[1] + (w[1] - v[1]) * .25];
			if (fixed[k] || out.length > 1500 || la < g.spacing * .5 || lb < g.spacing * .5 || (ax * bx + ay * by) / (la * lb) > .97 || !Number.isFinite(net.lineCost(q, r)) || !free(q, r, c)) { out.push(v); held.push(fixed[k]!); }
			else { out.push(q, r); held.push(false, false); }
		}
		out.push(line[line.length - 1]!); held.push(true); line = out; fixed = held;
		}
		shapes[c] = out.filter((p, i) => i === 0 || !samePoint(p, out[i - 1]));
	});
	const created: string[] = [], chainEdge = new Map<number, string>(), made: RouteEdge[] = [];
	chains.forEach((chain, c) => {
		const from = nodeOf.get(chain.vertices[0]!)!, to = nodeOf.get(chain.vertices[chain.vertices.length - 1]!)!, points = shapes[c]!, id = style.edge();
		const edge: RouteEdge = { id, from, to, points, lengthKm: routeLength(doc, points), class: style.classOf(chain.owner), origin: style.origin, placementState: style.placementState,
			inputs: routeInputs(doc, { ...graph, nodes: graph.nodes.filter(node => node.id === from || node.id === to) }), ...(style.routed ? { routedByTerrain: true as const } : {}) };
		graph.edges.push(edge); made.push(edge); created.push(id);
		for (let i = 1; i < chain.vertices.length; i++) chainEdge.set(linkKey(chain.vertices[i - 1]!, chain.vertices[i]!), id);
	});
	// The raw mesh paths never cross one another or an accepted edge; they stand in if a simplified shape does.
	let fallback = made.some(edge => !routeGeometryOnGround(g, edge.points));
	try { validateRouteIntersections(graph); }
	catch { fallback = true; }
	if (fallback) made.forEach((edge, c) => { edge.points = raw[c]!; edge.lengthKm = routeLength(doc, edge.points); });
	const walks = paths.map(path => {
		const walk: string[] = [];
		for (let i = 1; i < path.length; i++) {
			const u = path[i - 1]!, v = path[i]!, key = linkKey(u, v), accepted = net.along.get(key); let id = chainEdge.get(key);
			if (accepted) { const split = pieces.get(accepted), held = net.embedded.get(accepted)!, at = Math.min(held.index.get(u)!, held.index.get(v)!);
				id = split ? split.ids[split.bounds.findIndex((bound, k) => k + 1 < split.bounds.length && at >= bound && at < split.bounds[k + 1]!)]! : accepted; }
			if (id && walk[walk.length - 1] !== id) walk.push(id);
		}
		return walk;
	});
	return { walks, splitWalks: new Map([...pieces].map(([id, p]) => [id, p.ids])), created, rawVertices: raw.reduce((sum, points) => sum + points.length, 0), vertices: made.reduce((sum, edge) => sum + edge.points.length, 0), fallback };
}
