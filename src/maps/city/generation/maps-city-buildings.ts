import { apportion, CITY_BUILDING_FUNCTIONS, type CityBuildingFunction, type CityDistrictRole, type CityStatistics } from '../maps-city-profile';
import type { UrbanGeometryV3 } from '../maps-city';
import type { Km } from './maps-city-blocks';

/** Accepted functional allocation per neighbourhood and the frontage/inset geometry of stored blocks. Buildings themselves
 * are the shared engine's derived fabric (`maps-city-fabric.ts`). */
export interface CityFunctions { /** For each of `CITY_BUILDING_FUNCTIONS`, the buildings of every neighbourhood. */ counts: number[][]; /** Housing units of every neighbourhood. */ dwellings: number[]; /** People those hold. */ capacity: number[]; }
/** How strongly a function is drawn to a district of each role, against a district of no particular role. */
const DRAW: Readonly<Record<CityBuildingFunction, Partial<Record<CityDistrictRole, number>> & { other: number }>> = {
	residential: { other: 1 }, workshop: { craft: 4, poor: 1.5, harbour: 1.5, residential: 1, suburb: 1, market: 1, merchant: .6, other: .2 },
	shop: { market: 4, merchant: 3, harbour: 1.2, residential: 1, craft: 1, civic: .8, temple: .6, poor: .5, suburb: .5, other: .2 }, market: { market: 6, merchant: 2, harbour: 1.5, other: .3 },
	warehouse: { harbour: 5, merchant: 3, market: 2, craft: 1.5, other: .3 }, inn: { market: 3, harbour: 2.5, merchant: 2, suburb: 1.2, residential: 1, other: .5 },
	civic: { civic: 6, market: 1.5, citadel: 1.5, merchant: 1, other: .5 }, religious: { temple: 6, residential: 1, poor: 1, other: .6 }, military: { garrison: 6, citadel: 5, other: .2 },
};
/** How strongly a function is drawn to the neighbourhoods a City took first (positive) or last (negative), within its district:
 * the weight of a neighbourhood runs from one plus this at the centre to one less this at the edge. */
const CENTRAL: Partial<Record<CityBuildingFunction, number>> = { shop: .6, market: .8, inn: .4, civic: .6, religious: .2, workshop: -.3, warehouse: -.2 };
/** The accepted statistics' buildings and dwellings on the City's neighbourhoods, or null where the geometry is not drawn
 * for the accepted districts (the urban layer is then stale, and its ground says nothing about them). `groundKm2` is each
 * neighbourhood's actual building ground. Housing follows it between and within districts; other functions retain their
 * role/population weights between districts and their ground/centrality weights within them. */
export function cityFunctions(urban: UrbanGeometryV3, statistics: CityStatistics, groundKm2: readonly number[]): CityFunctions | null {
	const districts = statistics.districts;
    if(urban.districts.some(d=>!districts.some(s=>s.id===d.statistical&&s.role===d.role)))return null;
    const members:number[][]=districts.map(()=>[]);
    urban.neighbourhoods.forEach((hood,h)=>{const d=districts.findIndex(s=>s.id===urban.districts[hood.district]!.statistical);members[d]!.push(h);});
    if(members.some(list=>!list.length))return null;
	const ground = members.map(list => list.reduce((sum, h) => sum + groundKm2[h]!, 0));
	if (!ground.some(area => area > 0)) return null;
	// Within a district a function follows the density gradient (Batch G): neighbourhoods are stored in the order the City grew,
	// and trade, inns and civic buildings are drawn to those it took first, workshops and warehouses to those it took later.
	const last = Math.max(1, urban.neighbourhoods.length - 1), spread = (total: number, weights: readonly number[], lean = 0): number[] => {
		const out = new Array<number>(urban.neighbourhoods.length).fill(0);
		// Cleanup may retain a district's street coverage with no building blocks.
		// Its statistical demand must go to actual buildable ground, never to the
		// first zero-area neighbourhood through apportion's all-zero fallback.
		const available = weights.map((weight, k) => ground[k]! > 0 ? weight : 0);
		apportion(total, available.some(weight => weight > 0) ? available : ground).forEach((share, k) => {
			if (!share) return;
			apportion(share, members[k]!.map(h => groundKm2[h]! * (1 + lean * (1 - 2 * h / last)))).forEach((count, i) => { out[members[k]![i]!] = count; });
		});
		return out;
	};
	// Housing follows the building ground that actually exists. Statistical
	// district populations cannot force most homes onto a small outer quarter
	// while leaving room in the core unused. Other functions retain their roles.
	const counts = CITY_BUILDING_FUNCTIONS.map(kind => spread(statistics.buildings[kind], kind === 'residential' ? ground : districts.map(item => (DRAW[kind][item.role] ?? DRAW[kind].other) * Math.max(1, item.population)), CENTRAL[kind] ?? 0));
	const dwellings = spread(statistics.dwellings, ground);
	return { counts, dwellings, capacity: dwellings.map(count => Math.round(count * statistics.householdSize)) };
}

/** The ground width of a way of each class, in metres (Stage 4.5, Batch E): a local street between two blocks, a secondary
 * street between two neighbourhoods, and a main street or Region road. A block stands back from each of its sides by half
 * the width of the way that side lies on, and a way is drawn as wide as it is. */
export const STREET_WIDTH = { lane: 4, street: 6.5, main: 10, road: 10 } as const;
/** Half of each in kilometres, by the class `StreetSides.class` gives: no way, a lane, a street, a main street or road. */
const HALF = [0, STREET_WIDTH.lane / 2000, STREET_WIDTH.street / 2000, STREET_WIDTH.main / 2000] as const;
/** The ways of a City by the two points they run between, for what stands beside them. */
export interface StreetSides {
	/** 0 where no way runs from `a` to `b`, 1 a local street, 2 a secondary street, 3 a main street or a Region road. */ class(a: number, b: number): number;
	/** Half the width of the public way on each side, in kilometres. */ of(nodes: readonly number[]): number[];
}
/** The classes of a City's stored ways. A side of a stored block names two points a way runs between and is found at once. A
 * side of a neighbourhood's ring may have the end of a neighbour's local street on it, which the ring does not name: such a
 * side is followed from point to point along the ways that lie on it. Derived from the layer, never stored. */
export function streetSides(urban: UrbanGeometryV3): StreetSides {
	const K = urban.points.length / 2 + 1, held = new Map<number, number>(), id = (a: number, b: number) => a < b ? a * K + b : b * K + a, P = urban.points;
	const lay = (a: number, b: number, rank: number): void => { const k = id(a, b); if ((held.get(k) ?? 0) < rank) held.set(k, rank); };
	for (let i = 0; i + 1 < urban.ways.lane.length; i += 2) lay(urban.ways.lane[i]!, urban.ways.lane[i + 1]!, 1);
	for (let i = 0; i + 1 < urban.ways.street.length; i += 2) lay(urban.ways.street[i]!, urban.ways.street[i + 1]!, 2);
	for (const street of urban.streets) for (let i = 0; i + 1 < street.nodes.length; i++) lay(street.nodes[i]!, street.nodes[i + 1]!, 3);
	let next: Map<number, number[]> | null = null;
	const beside = (n: number): number[] => {
		if (!next) { next = new Map(); for (const k of held.keys()) { const a = Math.floor(k / K), b = k % K; for (const [p, q] of [[a, b], [b, a]] as const) { const list = next.get(p); if (list) list.push(q); else next.set(p, [q]); } } }
		return next.get(n) ?? []; };
	const rank = (a: number, b: number): number => {
		const direct = held.get(id(a, b)); if (direct !== undefined) return direct;
		// From `a` toward `b` along the ways that lie on the straight line between them; the least of them is the side's class.
		const bx = P[b * 2]!, by = P[b * 2 + 1]!; let least = 3, from = -1, at = a;
		for (let step = 0; step < 64; step++) {
			const ax = P[at * 2]!, ay = P[at * 2 + 1]!, dx = bx - ax, dy = by - ay, far = Math.hypot(dx, dy); let pick = -1, near = Infinity;
			for (const n of beside(at)) { if (n === from) continue; const ex = P[n * 2]! - ax, ey = P[n * 2 + 1]! - ay, on = ex * dx + ey * dy; if (on <= 0 || on > far * far * (1 + 1e-9) || Math.abs(ex * dy - ey * dx) > 3e-6 * far) continue; if (on < near) { near = on; pick = n; } }
			if (pick < 0) return 0; least = Math.min(least, held.get(id(at, pick))!); if (pick === b) return least; from = at; at = pick;
		}
		return 0;
	};
	return { class: rank, of: nodes => nodes.map((a, i) => { const kind = rank(a, nodes[(i + 1) % nodes.length]!); return HALF[kind]!; }) };
}
/** How far a block stands back from a wall it lies against, in kilometres: half the wall and a lane behind it. */
export const WALL_CLEAR = .0075;
/** The sides of a ring of stored points (`StreetSides.of`) with every side that lies along a wall moved back to `WALL_CLEAR`, so
 * that nothing a block is drawn with stands under the wall. A side keeps its sign: one without frontage still has none. */
export function wallSides(urban: UrbanGeometryV3): (nodes: readonly number[], sides: readonly number[]) => number[] {
	const K = urban.points.length / 2 + 1, walled = new Set<number>(), id = (a: number, b: number) => a < b ? a * K + b : b * K + a;
	for (const wall of urban.walls) for (let i = 0; i + (wall.closed ? 0 : 1) < wall.nodes.length; i++) walled.add(id(wall.nodes[i]!, wall.nodes[(i + 1) % wall.nodes.length]!));
	return (nodes, sides) => sides.map((v, i) => walled.has(id(nodes[i]!, nodes[(i + 1) % nodes.length]!)) ? (v < 0 ? -Math.max(-v, WALL_CLEAR) : Math.max(v, WALL_CLEAR)) : v);
}
/** A ring drawn in by `by` kilometres: every side moved inward and cut where it meets the next. A side the move leaves no
 * room for is dropped and its neighbours meet instead, so a ring narrower than twice the distance gives null. Corners a
 * street that ends on a side put there are kept as they lie. Meant for blocks and neighbourhoods, which are convex or
 * nearly so; a ring it cannot draw in cleanly gives null and never a shape with a corner outside the ring. */
export function insetRing(ring: readonly Km[], by: number | readonly number[]): Km[] | null { return drawnIn(ring, by)?.ring ?? null; }
/** `insetRing` with, for every side of the ring it gives, the side of the ring it was given that it was moved from. `by` is
 * one distance for every side or a distance for each; a side moved by nothing stays where it is. */
const held = (ring: readonly Km[], p: Km): boolean => { let result = false; const n = ring.length;
	for (let i = 0, j = n - 1; i < n; j = i++) { const a = ring[i]!, b = ring[j]!, dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
		// A corner on the ring's own edge is in it: a side moved by nothing stays where it is.
		if (Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) < 1e-7) return true; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < dx * (p[1] - a[1]) / dy + a[0]) result = !result; }
	return result; };
function drawnIn(ring: readonly Km[], by: number | readonly number[]): { ring: Km[]; from: number[] } | null {
	let twice = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; const n = ring.length; if (n < 3) return null;
	for (let i = 0; i < n; i++) { const a = ring[i]!, b = ring[(i + 1) % n]!; twice += a[0] * b[1] - b[0] * a[1]; if (a[0] < x0) x0 = a[0]; if (a[0] > x1) x1 = a[0]; if (a[1] < y0) y0 = a[1]; if (a[1] > y1) y1 = a[1]; }
	if (Math.abs(twice) < 1e-12) return null;
	// Each side as the line it is moved to: a point of it and its direction.
	const turn = twice >= 0 ? 1 : -1; let lines: number[][] = [];
	for (let i = 0; i < n; i++) { const a = ring[i]!, b = ring[(i + 1) % n]!, length = Math.hypot(b[0] - a[0], b[1] - a[1]), move = typeof by === 'number' ? by : by[i] ?? 0; if (length < 1e-9) continue;
		const tx = (b[0] - a[0]) / length, ty = (b[1] - a[1]) / length; lines.push([a[0] - ty * turn * move, a[1] + tx * turn * move, tx, ty, b[0] - ty * turn * move, b[1] + tx * turn * move, i]); }
	for (let pass = 0; pass < 6; pass++) {
		const m = lines.length, out: Km[] = []; if (m < 3) return null;
		for (let i = 0; i < m; i++) { const p = lines[(i + m - 1) % m]!, q = lines[i]!, cross = p[2]! * q[3]! - p[3]! * q[2]!;
			// Two sides in one line meet where the first ends; two that run back along each other leave nothing between them.
			if (Math.abs(cross) < 1e-6) { if (p[2]! * q[2]! + p[3]! * q[3]! < 0) return null; out.push([p[4]!, p[5]!]); continue; }
			const t = ((q[0]! - p[0]!) * q[3]! - (q[1]! - p[1]!) * q[2]!) / cross; out.push([p[0]! + p[2]! * t, p[1]! + p[3]! * t]); }
		const kept = lines.filter((line, i) => { const a = out[i]!, b = out[(i + 1) % m]!; return (b[0] - a[0]) * line[2]! + (b[1] - a[1]) * line[3]! > 1e-9; });
		if (kept.length < m) { lines = kept; continue; }
		let inner = 0; for (let i = 0; i < m; i++) { const a = out[i]!, b = out[(i + 1) % m]!; if (a[0] < x0 - 1e-12 || a[0] > x1 + 1e-12 || a[1] < y0 - 1e-12 || a[1] > y1 + 1e-12 || !held(ring, a)) return null; inner += a[0] * b[1] - b[0] * a[1]; }
		// Concave street faces can leave a crossing offset even when every vertex is
		// inside. Reject crossing edges and edges which cut across an outside notch.
		const crosses = (a: Km,b: Km,c: Km,d: Km): boolean => {
			const side = (p: Km,q: Km,r: Km) => (q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
			return side(a,b,c)*side(a,b,d)<-1e-18 && side(c,d,a)*side(c,d,b)<-1e-18;
		};
		for(let i=0;i<m;i++) {
			const a=out[i]!,b=out[(i+1)%m]!;
			if(!held(ring,[(a[0]+b[0])/2,(a[1]+b[1])/2])) return null;
			for(let j=i+2;j<m;j++) if(!(i===0&&j===m-1)&&crosses(a,b,out[j]!,out[(j+1)%m]!)) return null;
			for(let j=0;j<n;j++) if(crosses(a,b,ring[j]!,ring[(j+1)%n]!)) return null;
		}
		return inner * turn > 0 && Math.abs(inner) < Math.abs(twice) ? { ring: out, from: lines.map(line => line[6]!) } : null;
	}
	return null;
}
