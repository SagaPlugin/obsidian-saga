import type { MapPoint } from '../maps-model';
import { isUndrawnRiver, territoryOf, type InheritedAnchor, type InheritedGeography } from './maps-continuity';
import { clamp, components, fbm, hops } from './maps-v2-fields';
import { inside, type SimulationMesh } from './maps-v2-mesh';
import { dryStands, handedStands } from './maps-v2-places';
import { ringIndex } from './maps-v2-rings';
import { courseBuilder, courseCells, nearestCell, riverPoints, shownAsSea, spacingOf, type Domain } from './maps-region-v2';
import { handedLevel, lakeBodies } from './maps-v2-shore-lake';

/** How the rivers a parent hands down run on its child (link contract 2). The child gets each as a line with fixed places: where it crosses the border,
 * where another river joins it, where it ends and what it touches on the way. Between those it is free to wander over the child's cells within half a cell of
 * the parent. The way is a function of the child's mesh and the handed line alone, so every stage that needs it finds the same one. */

/** Whether a map takes its parent's rivers and lakes this way. A map that existed before its parent keeps its own, and a settlement's ground is read as it always was. */
export const takesWaters = (held: InheritedGeography | null | undefined): held is InheritedGeography => !!held?.outline && !held.first;
export const isRiverAnchor = (type: string): boolean => type === 'river' || isUndrawnRiver(type);

export interface HandedCourse {
	id: string; anchor: InheritedAnchor; /** Land cells from its first to its last, each beside the next. */ chain: number[];
	/** The cell just beyond the border or in the sea that it leaves by. */ exit?: number;
	/** Stretches that lie beyond the border: the two cells between which its line runs outside, and which points of the line those are. */ abroad: { from: number; to: number; a: number; b: number }[];
	/** Flow where it begins and where it leaves, in the parent's units. */ from: number; to?: number; enters: boolean;
}
const made = new WeakMap<readonly number[], { anchors: readonly InheritedAnchor[]; courses: HandedCourse[]; lakes: HandedLake[] }>();
/** Mean distance between two of the parent's cells on this map, in map heights. */
export function parentSpacing(held: InheritedGeography, aspect: number): number {
	const relief = held.anchors.find(anchor => anchor.ref.type === 'elevation')?.geometry; return Math.sqrt(aspect / Math.max(1, relief?.shape === 'field' ? relief.samples.length : 1));
}
const key = (p: Readonly<MapPoint>) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;

export function handedCourses(mesh: SimulationMesh, aspect: number, mask: readonly number[], outside: readonly number[] | undefined, held: InheritedGeography, /** The large lake this map keeps of its own (`Domain.lake`). */ own?: readonly number[]): HandedCourse[] {
	const cached = made.get(mask); if (cached?.anchors === held.anchors) return cached.courses;
	const land = mask.map(v => v > 0), beyond = new Set(outside ?? []), near = mesh.neighbours, sites = mesh.sites, away = (i: number, p: Readonly<MapPoint>) => Math.hypot((sites[i]![0] - p[0]) * aspect, sites[i]![1] - p[1]);
	// Pairs of a land cell and the cell beside it across the border: a crossing takes the pair that lies nearest to it, so the river always reaches the cell it leaves by.
	const pairs = land.flatMap((v, i) => v ? near[i]!.flatMap(j => land[j] ? [] : [[i, j] as const]) : []), gate = (p: MapPoint, dry: boolean): { cell: number; other: number; away: number } | null => pairs.reduce<{ cell: number; other: number; away: number } | null>((best, [i, j]) => { if (dry !== beyond.has(j)) return best; const d = away(i, p) + away(j, p); return !best || d < best.away ? { cell: i, other: j, away: d } : best; }, null);
	const ground = territoryOf(held), rings = ground.flatMap(area => [area.outer, ...area.holes]), within = (p: MapPoint) => ground.some(area => inside(p, area.outer) && !area.holes.some(hole => inside(p, hole)));
	const onBorder = (p: MapPoint) => rings.some(ring => ring.some((a, k) => { const b = ring[(k + 1) % ring.length]!, dx = b[0] - a[0], dy = b[1] - a[1], t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)); return Math.abs(p[0] - a[0] - t * dx) < 1e-7 && Math.abs(p[1] - a[1] - t * dy) < 1e-7; }));
	const foreign = land.map(v => !v), every = sites.map(() => true);
	// By what it carries at its greatest, which is mostly where it ends: read at its start, a tributary that enters with more water would be laid first and the main river would end in it.
	const strength = (anchor: InheritedAnchor) => Math.max(Number(anchor.attributes?.flow ?? 0), Number(anchor.attributes?.flowEnd ?? 0), ...(anchor.crossings ?? []).map(item => Number(item.attributes?.flow ?? 0)));
	const list = held.anchors.filter(anchor => isRiverAnchor(anchor.ref.type) && anchor.geometry.shape === 'line')
		// What the parent draws comes first: there an undrawn river ends in a drawn one, never the other way round.
		.sort((a, b) => Number(isUndrawnRiver(a.ref.type)) - Number(isUndrawnRiver(b.ref.type)) || strength(b) - strength(a) || (a.ref.id < b.ref.id ? -1 : 1));
	const ends = new Set(list.flatMap(({ geometry: g }) => g.shape === 'line' ? [key(g.points[0]!), key(g.points[g.points.length - 1]!)] : [])), lakes = held.anchors.flatMap(({ ref, geometry: g }) => ref.type === 'lake' && g.shape === 'area' ? g.polygons : []);
	const spacing = spacingOf(sites.length, aspect), wide = Math.max(parentSpacing(held, aspect) * .5, spacing * 1.3), courses: HandedCourse[] = [], taken = new Set<number>(), stands = handedStands(mesh, aspect, mask, held, parentSpacing(held, aspect));
	for (const anchor of list) {
		const g = anchor.geometry; if (g.shape !== 'line') continue;
		const line = g.points, entry = anchor.crossings?.find(item => item.entering), leaving = anchor.crossings?.find(item => !item.entering), from = entry ? gate(entry.point, true) : null, last = line.length - 1;
		// What lies a cell past the crossing says whether it goes on over land or ends in the sea.
		const past: MapPoint | null = leaving ? [clamp(leaving.point[0] + leaving.direction[0] * spacing / aspect), clamp(leaving.point[1] + leaving.direction[1] * spacing)] : null, onto = past ? beyond.has(nearestCell(mesh, aspect, past, foreign)) : false, to = leaving ? gate(leaving.point, onto) ?? gate(leaving.point, !onto) : null;
		/** Places the river keeps to, as the cell there and how far along the line it is. */
		const fixed: { cell: number; at: number }[] = []; line.forEach((p, at) => {
			const end = at === 0 || at === last, on = nearestCell(mesh, aspect, p, every), hugs = !land[on], stand = stands.find(item => item.river?.id === anchor.ref.id && item.river.at === at);
			if (!end && !hugs && !stand && !ends.has(key(p)) && !lakes.some(area => inside(p, area.outer)) && !onBorder(p)) return;
			const cell = stand && !(at === 0 && from) && !(at === last && to) ? stand.cell : at === 0 && from ? from.cell : at === last && to ? to.cell : land[on] ? on : nearestCell(mesh, aspect, p, land); if (cell >= 0 && fixed[fixed.length - 1]?.cell !== cell) fixed.push({ cell, at });
		});
		if (!fixed.length) continue; if (to && fixed[fixed.length - 1]!.cell !== to.cell) fixed.push({ cell: to.cell, at: last });
		const keepOff = dryStands(stands, anchor.ref.id), chain = [fixed[0]!.cell], used = new Set(chain), roam = fbm(`${anchor.ref.id}:way`, 2, 1 / Math.max(spacing * 3, wide * 1.4));
		for (let k = 1; k < fixed.length; k++) {
			const a = fixed[k - 1]!, b = fixed[k]!; if (used.has(b.cell)) continue;
			const way = wander(mesh, aspect, land, line.slice(a.at, Math.max(a.at + 2, b.at + 1)), chain[chain.length - 1]!, b.cell, used, wide, roam, keepOff);
			if (way) for (const i of way) { chain.push(i); used.add(i); }
			else {
				// Shut in by its own earlier course, it takes the way along the line as well as the cells allow.
				const builder = courseBuilder(mesh, new Set(land.flatMap((v, i) => v ? [i] : []))); for (const i of chain) builder.add(i); for (const i of courseCells(mesh, aspect, land, line.slice(a.at, Math.max(a.at + 2, b.at + 1)))) builder.add(i); builder.add(b.cell);
				chain.splice(0, chain.length, ...builder.chain); used.clear(); for (const i of chain) used.add(i);
			}
		}
		// Where it runs into a greater river of this list, it ends there.
		const meets = chain.findIndex((i, k) => k > 0 && taken.has(i)); if (meets > 0) chain.length = meets + 1;
		for (const i of chain) taken.add(i);
		const abroad = fixed.slice(1).flatMap((b, k) => { const a = fixed[k]!; return line.slice(a.at, b.at).every((p, n) => { const q = line[a.at + n + 1]!; return !within([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]); }) ? [{ from: a.cell, to: b.cell, a: a.at, b: b.at }] : []; });
		const reached = !!to && chain[chain.length - 1] === to.cell;
		courses.push({ id: anchor.ref.id, anchor, chain, abroad, ...(reached ? { exit: to.other, to: Number(leaving!.attributes?.flow ?? 0) } : {}), from: Number(entry?.attributes?.flow ?? anchor.attributes?.flow ?? 0), enters: !!from });
	}
	const large = lakesWith(courses, mesh, mask, beyond, held, own); made.set(mask, { anchors: held.anchors, courses, lakes: large }); return courses;
}
/** A large lake of the parent on this map (`lakeLevels` in `maps-v2-waters.ts`). */
export interface HandedLake { id: string; /** Absent for the map's own, which stands as high as the lowest of its shore. */ level?: number; /** Its cells on this map's own land, and those beyond the border. */ cells: number[]; beyond: number[];
	/** The handed river that leaves it on this map: its cells from the first past the shore to the last before the border or the sea, and the cell it ends in there. */ way?: number[]; exit?: number;
	/** Where its water goes when it does not leave here: the lake beyond the border, or the cell the river leaves by there. */ roots: number[]; }
/** The large lakes a parent hands down. Each lies on one level on every map that shows it and has the one outlet it has on the parent. */
export function handedLakes(mesh: SimulationMesh, aspect: number, mask: readonly number[], outside: readonly number[] | undefined, held: InheritedGeography, own?: readonly number[]): HandedLake[] { handedCourses(mesh, aspect, mask, outside, held, own); return made.get(mask)!.lakes; }
function lakesWith(courses: readonly HandedCourse[], mesh: SimulationMesh, mask: readonly number[], beyond: ReadonlySet<number>, held: InheritedGeography, own?: readonly number[]): HandedLake[] {
	// The map's own stays as it is, in place of the copy its parent has of it.
	const kept = new Set(own);
	const bodies = held.anchors.flatMap(({ ref, geometry: g, attributes }): { id: string; level?: number; body: number[] }[] => { if (ref.type !== 'lake' || g.shape !== 'area' || typeof attributes?.level !== 'number') return [];
		const rings = ringIndex(g.polygons), covered = mesh.sites.flatMap((p, i) => rings.holds(p) ? [i] : []), body = covered.filter(i => mask[i]! > 0 || beyond.has(i)); if (shownAsSea(mask, beyond, covered)) return []; return own?.length && body.some(i => kept.has(i)) ? [] : [{ id: ref.id, level: attributes.level, body }]; });
	// Its part of a lake that goes on beyond it stands as high as there.
	if (own?.length) bodies.unshift(...lakeBodies({ mesh, lake: [...own] }).map(body => { const level = body.some(i => mesh.boundary[i] || mesh.neighbours[i]!.some(j => beyond.has(j))) ? handedLevel(held, mesh, body) : null; return { id: '', ...(level === null ? {} : { level }), body }; }));
	return bodies.flatMap(({ id, level, body }): HandedLake[] => {
		const member = new Set(body), cells = body.filter(i => mask[i]! > 0); if (!cells.length) return [];
		const part = body.filter(i => beyond.has(i)), lastIn = (chain: readonly number[]) => chain.reduce((at, i, k) => member.has(i) ? k : at, -1), passing = courses.filter(({ chain }) => lastIn(chain) >= 0);
		// The greatest river that goes on past the shore is its outlet. Another that would meet that one just beyond the shore ends in the lake, where the parent joins them.
		const leaves = passing.find(({ chain }) => lastIn(chain) < chain.length - 1), way = leaves?.chain.slice(lastIn(leaves.chain) + 1), run = new Set(way); let exit = leaves?.exit;
		for (const course of passing) if (course !== leaves && run.has(course.chain[course.chain.length - 1]!)) course.chain.length = lastIn(course.chain) + 1;
		// A river that ends in the lake has reached it at its shore. Led on over the water it could shut itself in there.
		for (const { chain, exit: gate } of passing) if (gate === undefined && lastIn(chain) === chain.length - 1) { let at = chain.length - 1; while (at > 0 && member.has(chain[at - 1]!)) at--; chain.length = Math.max(Math.min(2, chain.length), at + 1); }
		// Where it joins a greater river, that one takes its water on.
		for (let next: HandedCourse | undefined; way && exit === undefined && (next = courses.find(({ chain }) => { const at = chain.indexOf(way[way.length - 1]!); return at >= 0 && at < chain.length - 1 && !run.has(chain[at + 1]!); }));) { for (const i of next.chain.slice(next.chain.indexOf(way[way.length - 1]!) + 1)) { way.push(i); run.add(i); } exit = next.exit; }
		return [{ id, ...(level === undefined ? {} : { level }), cells, beyond: part, ...(way ? { way, ...(exit === undefined ? {} : { exit }) } : {}), roots: way ? [] : [...new Set([...part, ...passing.flatMap(({ exit }) => exit !== undefined && beyond.has(exit) ? [exit] : [])])] }];
	});
}
/** Holds those lakes in finished relief: a bed below one level, a shore above it, and the outlet at it. Changes `heights` in place, and changes nothing a second time. */
export function levelLakes(mesh: SimulationMesh, aspect: number, mask: readonly number[], outside: readonly number[] | undefined, held: InheritedGeography, heights: number[], own?: readonly number[]): void {
	const near = mesh.neighbours, beyond = new Set(outside ?? []), ground = (i: number) => mask[i]! > 0 || beyond.has(i), courses = handedCourses(mesh, aspect, mask, outside, held, own), gates = new Set(courses.flatMap(({ exit }) => exit === undefined ? [] : [exit]));
	for (const { level: given, cells, beyond: part, way = [], exit, roots } of handedLakes(mesh, aspect, mask, outside, held, own)) {
		const member = new Set([...cells, ...part]), rim = [...new Set([...member].flatMap(i => near[i]!))].filter(i => !member.has(i) && ground(i)), shore = new Set(rim), inward = hops(near, heights.map((_, i) => !member.has(i))), level = given ?? Math.min(...rim.map(i => heights[i]!)), bank = way.length || roots.length ? level + .004 : level;
		// Ground the lake surrounds stands clear of it as an island.
		const open = mesh.boundary.map((edge, i) => edge && !member.has(i)), reach = open.flatMap((v, i) => v ? [i] : []); for (let k = 0; k < reach.length; k++) for (const j of near[reach[k]!]!) if (!open[j] && !member.has(j)) { open[j] = true; reach.push(j); }
		if (reach.length) heights.forEach((h, i) => { if (!open[i] && !member.has(i) && ground(i)) heights[i] = Math.max(h, level + .012); });
		for (const i of member) heights[i] = Math.max(.012, Math.min(heights[i]!, level - .02 - .05 * Math.min(1, (inward[i]! - 1) / 4)));
		const low = new Map(rim.map(i => [i, heights[i]!])); for (const i of rim) heights[i] = Math.max(heights[i]!, bank);
		for (const { chain } of courses) {
			const first = chain.findIndex(i => member.has(i)); if (first < 0) continue;
			// A river that comes to the lake lies above it all the way, and a neck of land it crosses between two arms of the lake lies at its level.
			let least = level + .004; for (let k = first - 1; k >= 0 && heights[chain[k]!]! < least; k--) { heights[chain[k]!] = least; least += 1e-5; }
			const last = chain.reduce((at, i, k) => member.has(i) ? k : at, first); for (let k = first; k < last; k++) if (!member.has(chain[k]!)) heights[chain[k]!] = level;
		}
		// Along the shore the river that leaves stands at the lake's own level, and from there it falls.
		const end = way.reduce((at, i, k) => shore.has(i) ? k : at, 0), fall = Math.min(1e-4, Math.max(0, level - .012) / (way.length || 1)); way.forEach((i, k) => { heights[i] = k <= end ? level : Math.min(heights[i]!, level - (k - end) * fall); });
		if (exit !== undefined && beyond.has(exit) && !member.has(exit)) heights[exit] = Math.min(heights[exit]!, heights[way[way.length - 1]!]! - 1e-5);
		// Where its water ends for this map, it still stands at that level.
		const ends = new Set([...roots, ...[...member].filter(j => mesh.boundary[j] || gates.has(j))]), run = new Set(way); for (const i of ends) heights[i] = level;
		// An arm of the lake that hangs together with the rest only beyond this map, or a lake whose river is too small to be handed down, runs over where its shore is lowest, on the ground of others where it can, and on over
		// the lowest ground to the rest of the lake, a gate, the sea or the edge of the map. Opened at its shore alone it backed up behind the next rise.
		for (const arm of components(near, heights.map((_, i) => member.has(i) ? 'wet' : ''))) {
			if (arm.some(i => ends.has(i) || near[i]!.some(j => run.has(j)))) continue;
			const around = [...new Set(arm.flatMap(i => near[i]!.filter(j => low.has(j))))].sort((a, b) => Number(beyond.has(b)) - Number(beyond.has(a)) || low.get(a)! - low.get(b)! || a - b); if (!around.length) continue;
			const wet = new Set(arm), cost = new Map<number, number>(), back = new Map<number, number>(), done = new Set<number>(), climb = (i: number) => Math.max(0, heights[i]! - level); for (const i of around) cost.set(i, Math.max(0, low.get(i)! - level) + (beyond.has(i) ? 0 : 1e-3));
			let at = -1; for (;;) { let least = Infinity; at = -1; for (const [i, v] of cost) if (v < least || v === least && i < at) { at = i; least = v; } if (at < 0) break; cost.delete(at); done.add(at); if (mesh.boundary[at] || gates.has(at) || ends.has(at) || member.has(at) || !ground(at)) break;
				for (const j of near[at]!) { if (done.has(j) || wet.has(j)) continue; const next = Math.max(least, climb(j)) + 1e-4 * (1 + climb(j) * 20); if (next < (cost.get(j) ?? Infinity)) { cost.set(j, next); back.set(j, at); } } }
			if (at < 0) { heights[around[0]!] = level; continue; }
			const out = [at]; while (back.has(out[0]!)) out.unshift(back.get(out[0]!)!); const drop = Math.min(1e-5, Math.max(0, level - .012) / (out.length + 1)); out.forEach((i, k) => { if (!member.has(i) && ground(i)) heights[i] = k ? Math.min(heights[i]!, level - k * drop) : level; });
		}
	}
}
/** The way between two cells that keeps within `wide` of a line and takes the lie of `roam` there: a river's own meanders, never far from its course. */
function wander(mesh: SimulationMesh, aspect: number, land: readonly boolean[], line: readonly MapPoint[], from: number, to: number, used: ReadonlySet<number>, wide: number, roam: (x: number, y: number) => number, /** Places on dry ground: it goes round them where it can. */ keepOff: ReadonlySet<number>): number[] | null {
	const sites = mesh.sites, off = new Map<number, number>(), offLine = (i: number) => { let v = off.get(i); if (v === undefined) { const [x, y] = [sites[i]![0] * aspect, sites[i]![1]]; v = Infinity; for (let k = 0; k + 1 < line.length; k++) { const ax = line[k]![0] * aspect, ay = line[k]![1], dx = line[k + 1]![0] * aspect - ax, dy = line[k + 1]![1] - ay, t = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)); v = Math.min(v, Math.hypot(x - ax - t * dx, y - ay - t * dy)); } off.set(i, v); } return v; };
	for (const reach of [wide * .8, wide, wide * 1.4, wide * 2.2]) {
		const cost = new Map([[from, 0]]), back = new Map<number, number>(), done = new Set<number>();
		for (;;) {
			let at = -1, least = Infinity; for (const [i, v] of cost) if (!done.has(i) && (v < least || v === least && i < at)) { at = i; least = v; } if (at < 0) break;
			if (at === to) { const out: number[] = []; for (let i = to; i !== from; i = back.get(i)!) out.unshift(i); return out; } done.add(at);
			for (const j of mesh.neighbours[at]!) { if (!land[j] || done.has(j) || used.has(j) || j !== to && offLine(j) > reach) continue; const [x, y] = sites[j]!, [px, py] = sites[at]!, next = least + Math.hypot((x - px) * aspect, y - py) * (1 + 2.4 * (Math.min(offLine(j), reach) / reach) ** 2 + 2.6 * clamp(.5 + roam(x * aspect, y) * 1.2)) * (keepOff.has(j) ? 8 : 1); if (next < (cost.get(j) ?? Infinity)) { cost.set(j, next); back.set(j, at); } }
		}
	}
	return null;
}
/** The points a handed river is drawn through: the cells of its path, but at a crossing the very place where it crosses, and beyond the border the handed line itself. The river next door ends on
 * the same place and follows the same line. */
export function handedPoints(d: Domain, path: number[], course: HandedCourse | undefined, aspect: number): MapPoint[] {
	const points = riverPoints(d, path), g = course?.anchor.geometry; if (!course || g?.shape !== 'line') return points;
	const line = g.points, lengths = [0]; line.slice(1).forEach((p, k) => lengths.push(lengths[k]! + Math.hypot((p[0] - line[k]![0]) * aspect, p[1] - line[k]![1])));
	const along = (s: number): MapPoint => { let k = 0; while (k < line.length - 2 && lengths[k + 1]! < s) k++; const t = clamp((s - lengths[k]!) / (lengths[k + 1]! - lengths[k]! || 1)); return [line[k]![0] + (line[k + 1]![0] - line[k]![0]) * t, line[k]![1] + (line[k + 1]![1] - line[k]![1]) * t]; };
	// Beyond the border its cells only lead the water along inside; what is drawn there is the line itself, out where the crossing is and back where it returns.
	for (const { from, to, a, b } of course.abroad) { const first = path.indexOf(from), last = path.indexOf(to); if (first >= 0 && last > first) for (let k = first; k <= last; k++) points[k] = along(lengths[a]! + (lengths[b]! - lengths[a]!) * (k - first) / (last - first)); }
	const entry = course.enters ? course.anchor.crossings?.find(item => item.entering) : undefined, leaving = course.exit !== undefined && path[path.length - 1] === course.exit ? course.anchor.crossings?.find(item => !item.entering) : undefined;
	if (entry) points[0] = [entry.point[0], entry.point[1]]; if (leaving) points[path.length - 1] = [leaving.point[0], leaving.point[1]];
	return points;
}
