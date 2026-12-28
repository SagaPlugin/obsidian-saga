import type { MapDocument } from '../../maps-model';
import { urbanPoint, type UrbanGeometryV3 } from '../maps-city';
import { cityLandAreas } from '../generation/maps-city-shores';
import { drawnShores } from '../../rendering/maps-v2-presentation';
import { along, apart, heading, offsetLine, type Spot } from './maps-city-art-geometry';

/** A City's stored docks as they are drawn. A stored dock runs from a quay street over the shore; where a wall stands between
 * and the dock has no gate of its own, it is drawn from the shore below the wall instead, and a timber landing along the
 * water's edge joins it to its neighbours, one of which has the gate. Every dock stands as far over the drawn water as it was
 * laid out to stand over the stored water. Presentation only, in metres of the map's frame. */
export interface CityDock { a: Spot; b: Spot; /** Metres from `a` at which the deck begins: 0 from the quay street, more below a wall. */ start: number; /** Metres from `a` at which it reaches the drawn water, where that is not the stored shore. */ wet?: number }
export interface CityDocks { docks: CityDock[]; landings: Spot[][] }
/** How far a landing keeps off the shore and past a wall, how long one may be, how much longer than the straight way, and how far
 * it may cut across the shore's bends: as straight as the walls allow. */
const DRAWN = { reach: 45, tip: 8, least: 10 } as const;
const LANDING = { off: 2.6, wall: 4, most: 150, round: 1.9, ease: [14, 8, 2.2] } as const;
const cut = (a: Spot, b: Spot, c: Spot, d: Spot): { t: number; s: number } | null => { const x = b[0] - a[0], y = b[1] - a[1], u = d[0] - c[0], v = d[1] - c[1], den = x * v - y * u; if (Math.abs(den) < 1e-9) return null;
	const t = ((c[0] - a[0]) * v - (c[1] - a[1]) * u) / den, s = ((c[0] - a[0]) * y - (c[1] - a[1]) * x) / den; return t >= 0 && t <= 1 && s >= 0 && s <= 1 ? { t, s } : null; };
const offOf = (p: Spot, a: Spot, b: Spot): number => { const l = apart(a, b), d = heading(a, b), s = Math.max(0, Math.min(l, (p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1])); return apart(p, along(a, d, s)); };
/** The same course with every corner that lies within `ease` metres of the straight way left out. */
function eased(line: readonly Spot[], ease: number): Spot[] {
	if (line.length < 3) return [...line];
	const a = line[0]!, b = line[line.length - 1]!, d = heading(a, b), l = apart(a, b); let far = 0, at = 0;
	for (let i = 1; i < line.length - 1; i++) { const p = line[i]!, s = Math.max(0, Math.min(l, (p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1])), off = apart(p, along(a, d, s)); if (off > far) { far = off; at = i; } }
	return far <= ease ? [a, b] : [...eased(line.slice(0, at + 1), ease).slice(0, -1), ...eased(line.slice(at), ease)];
}
export function cityDocks(doc: MapDocument, u: UrbanGeometryV3, W: number, H: number): CityDocks {
	if (!u.harbours.length) return { docks: [], landings: [] };
	const metres = (p: readonly number[]): Spot => [p[0]! * (W * 1000), p[1]! * (H * 1000)], at = (n: number): Spot => metres(urbanPoint(u, n)), docks: CityDock[] = [];
	for (const h of u.harbours) for (let i = 0; i + 1 < h.piers.length; i += 2) docks.push({ a: at(h.piers[i]!), b: at(h.piers[i + 1]!), start: 0 });
	const drawn = drawnShores(doc).map(line => line.map(metres));
	const walls = u.walls.flatMap(w => { const ring = w.nodes.map(at); return ring.slice(0, w.closed ? ring.length : -1).map((p, i): [Spot, Spot] => [p, ring[(i + 1) % ring.length]!]); });
	const gates = u.gates.filter(g => g.kind === 'water').map(g => at(g.node));
	const shores = doc.layers.flatMap(l => l.kind === 'boundary' ? cityLandAreas(l.features) : l.kind === 'water' ? cityLandAreas(l.features.filter(f => f.kind === 'lake' || f.kind === 'salt-lake')) : []).flatMap(p => [p.outer, ...p.holes]).map(ring => { const line = ring.map(metres), from = [0]; line.forEach((p, i) => from.push(from[i]! + apart(p, line[(i + 1) % line.length]!))); return { line, from }; });
	// Where each dock leaves the shore, along which shoreline; and which docks a wall cuts off from the quay.
	const roots: { dock: CityDock; shore: number; s: number }[] = [];
	for (const dock of docks) { const { a, b } = dock, l = apart(a, b); let wall = -1; for (const [p, q] of walls) { const hit = cut(a, b, p, q); if (hit) wall = Math.max(wall, hit.t * l); }
		let root: { shore: number; s: number; t: number } | null = null;
		shores.forEach(({ line, from }, k) => { for (let i = 0; i < line.length; i++) { const p = line[i]!, q = line[(i + 1) % line.length]!; if (Math.max(p[0], q[0]) < Math.min(a[0], b[0]) || Math.min(p[0], q[0]) > Math.max(a[0], b[0]) || Math.max(p[1], q[1]) < Math.min(a[1], b[1]) || Math.min(p[1], q[1]) > Math.max(a[1], b[1])) continue; const hit = cut(a, b, p, q); if (hit && (!root || hit.t < root.t)) root = { shore: k, s: from[i]! + hit.s * apart(p, q), t: hit.t }; } });
		if (!root) continue; const { shore, s, t } = root as { shore: number; s: number; t: number }; roots.push({ dock, shore, s });
		const d = heading(a, b), root0 = t * l, far = along(a, d, l + DRAWN.reach + DRAWN.tip), cuts: number[] = [];
		for (const line of drawn) for (let i = 1; i < line.length; i++) { const hit = cut(a, far, line[i - 1]!, line[i]!); if (hit) cuts.push(hit.t * (l + DRAWN.reach + DRAWN.tip)); }
		const edge = cuts.filter(v => Math.abs(v - root0) <= DRAWN.reach).sort((p, q) => Math.abs(p - root0) - Math.abs(q - root0))[0];
		if (edge !== undefined && Math.abs(edge - root0) > .5) { const next = Math.min(Infinity, ...cuts.filter(v => v > edge + .5)), end = Math.min(edge + l - root0, next - DRAWN.tip); if (end - edge >= DRAWN.least) { dock.b = along(a, d, end); dock.wet = edge; } }
		if (wall >= 0 && !gates.some(g => { const x = (g[0] - a[0]) * d[0] + (g[1] - a[1]) * d[1]; return x > 0 && x < l && apart(g, along(a, d, x)) < 1; })) dock.start = Math.max(wall + LANDING.wall, t * l - 3); }
	const landings: Spot[][] = [];
	for (let k = 0; k < shores.length; k++) { const list = roots.filter(r => r.shore === k).sort((p, q) => p.s - q.s), { line, from } = shores[k]!, whole = from[line.length]!; if (list.length < 2) continue;
		for (let i = 0; i < list.length; i++) { const p = list[i]!, q = list[(i + 1) % list.length]!; if (p === q || !p.dock.start && !q.dock.start || list.length === 2 && i) continue;
			let s0 = p.s, s1 = q.s; if (s1 <= s0) s1 += whole; if (list.length === 2 && s1 - s0 > whole / 2) { s0 = q.s; s1 = p.s + (p.s < q.s ? whole : 0); }
			const spot = (s: number): Spot => { const v = s % whole; let j = 0; while (j + 1 < line.length && from[j + 1]! <= v) j++; const a = line[j]!, b = line[(j + 1) % line.length]!; return along(a, heading(a, b), v - from[j]!); };
			if (s1 - s0 > LANDING.most || s1 - s0 > apart(spot(s0), spot(s1)) * LANDING.round) continue;
			const shore = [spot(s0)]; for (let turn = 0; turn < 2; turn++) for (let j = 0; j < line.length; j++) { const s = from[j]! + turn * whole; if (s > s0 + .5 && s < s1 - .5) shore.push(line[j]!); } shore.push(spot(s1));
			const out = heading(p.dock.a, p.dock.b), courses = LANDING.ease.map(ease => { const way = eased(shore, ease), first = heading(way[0]!, way[1]!); return offsetLine(way, (first[0] * out[1] - first[1] * out[0] > 0 ? 1 : -1) * LANDING.off); });
			const clear = courses.find(course => !course.slice(1).some((b, j) => walls.some(([c, d]) => cut(course[j]!, b, c, d) || Math.min(offOf(c, course[j]!, b), offOf(d, course[j]!, b)) < 3.4)));
			if (clear) landings.push(clear); } }
	return { docks, landings };
}
