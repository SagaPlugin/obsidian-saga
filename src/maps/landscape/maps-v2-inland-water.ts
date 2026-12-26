import type { InfluenceGuide } from '../influence/maps-influence-field';
import type { MapPoint } from '../maps-model';
import { random } from '../maps-primitives';
import type { InheritedGeography } from './maps-continuity';
import { components, fbm, hops } from './maps-v2-fields';
import { openSea, SHORE_CELLS } from './maps-v2-inland-sea';
import type { SimulationMesh } from './maps-v2-mesh';
import { handedStands } from './maps-v2-places';
import { asSea } from './maps-v2-shore-lake';
import { inlandWaterOf, type GenerationV2, type InlandWater } from './maps-v2-recipe';
import { lineDistance, type Domain } from './maps-region-v2';

/** The inland water a recipe asks for on a map of its own: one inland sea or one large lake inside its land. It is laid out with the boundary. A sea is cut out of the land there. A lake stays
 * land and is remembered as `Domain.lake`: the later stages give it its level, shore and outlet as they do a painted one, and a reroll of one of them leaves it where it is.
 * Pure: no Vault or UI access. */

/** How much of the land each kind takes, from its least to its most, and the least share worth its name. */
const SHARE = { sea: [.1, .16], lake: [.055, .09] } as const, LEAST = .02;
/** Cells it keeps away from ground of child maps that existed first, whose relief is led on over the cells beside them. */
const KEPT_CELLS = 6;

/** The cells of one inland water inside `own`: a single body with an uneven, often drawn-out shape, clear of every border and shore. Empty where the land has no room for one. */
export function inlandCells(kind: InlandWater, mesh: SimulationMesh, own: readonly boolean[], aspect: number, key: string, /** Ground it must stay off. */ off?: (i: number) => boolean, kept?: ReadonlySet<number>): number[] {
	const near = mesh.neighbours, n = own.length, spacing = Math.sqrt(aspect / n), rng = random(`${key}:inland-${kind}`), total = own.filter(Boolean).length, least = Math.max(6, Math.round(total * LEAST));
	const clear = hops(near, own.map((v, i) => !v || mesh.boundary[i]!)), beside = kept?.size ? hops(near, own.map((_, i) => kept.has(i))) : undefined, room = own.map((v, i) => v && clear[i]! > SHORE_CELLS && (beside?.[i] ?? Infinity) > KEPT_CELLS && !off?.(i));
	const [low, high] = SHARE[kind], want = Math.max(least, Math.round(total * (low + rng() * (high - low)))), radius = Math.sqrt(want / Math.PI) * spacing;
	// Lobes and bays as large as half of it, headlands and coves on them, and a bend in the whole: features follow its size, not the map's.
	const broad = fbm(`${key}:inland-shape`, 2, .5 / radius), shore = fbm(`${key}:inland-shore`, 3, 1.3 / radius), bend = fbm(`${key}:inland-bend`, 2, .34 / radius);
	// Several places are tried, those with the most ground around them first; the first that holds the size asked for is taken.
	const places = room.flatMap((v, i) => v ? [{ i, score: Math.min(clear[i]!, beside?.[i] ?? Infinity) * (.6 + rng() * .8) }] : []).sort((a, b) => b.score - a.score || a.i - b.i), tried: number[] = []; let best: number[] = [];
	for (const { i: start } of places) {
		const [sx, sy] = mesh.sites[start]!; if (tried.some(j => Math.hypot((mesh.sites[j]![0] - sx) * aspect, mesh.sites[j]![1] - sy) < .12)) continue; if (tried.length === 6) break; tried.push(start);
		const turn = rng() * Math.PI, long = Math.sqrt(1.1 + rng() * 1.6), c = Math.cos(turn), s = Math.sin(turn);
		const far = mesh.sites.map(([x, y]) => { const px = x * aspect, dx = (x - sx) * aspect + bend(px, y) * radius * .9, dy = y - sy + bend(px + 7.7, y - 3.1) * radius * .9; return Math.hypot((dx * c + dy * s) / long, (dy * c - dx * s) * long) / radius - broad(px, y) * 1.15 - shore(px, y) * .55; });
		const within = (reach: number) => { const cells = [start], seen = new Set(cells); for (let k = 0; k < cells.length; k++) for (const j of near[cells[k]!]!) if (room[j] && !seen.has(j) && far[j]! < reach) { seen.add(j); cells.push(j); } return cells; };
		let from = -1, to = 2.4, body = within(to); if (body.length > want) for (let pass = 0; pass < 14; pass++) { const middle = (from + to) / 2, made = within(middle); if (made.length >= want) { to = middle; body = made; } else from = middle; }
		if (body.length > best.length && best.length < want * .85) best = body; if (best.length >= want * .85) break;
	}
	// Its shore without threads and single cells, and no specks of land in it.
	const member = new Set(best); for (let pass = 0; pass < 2; pass++) { const share = (i: number) => near[i]!.filter(j => member.has(j)).length / near[i]!.length, join = room.flatMap((v, i) => v && !member.has(i) && share(i) > .6 ? [i] : []), leave = [...member].filter(i => share(i) < .34); for (const i of join) member.add(i); for (const i of leave) member.delete(i); }
	for (const speck of components(near, own.map((_, i) => member.has(i) ? '' : 'dry'))) if (speck.length <= Math.max(3, member.size * .03) && speck.every(i => own[i])) for (const i of speck) member.add(i);
	const body = components(near, own.map((_, i) => member.has(i) ? 'water' : '')).reduce<number[]>((most, group) => group.length > most.length ? group : most, []); return body.length >= least ? body.sort((a, b) => a - b) : [];
}
/** Cells it keeps from painted water, whose shore wanders past the paint. */
const PAINT_CELLS = 4;
/** Where a drawing leaves no place for it: painted water and the ground beside it, painted mountains and Sea, and for a sea painted Land. */
export function paintedOff(guide: InfluenceGuide | null | undefined, mesh: SimulationMesh, kind: InlandWater): ((i: number) => boolean) | undefined {
	if (!guide) return undefined; const wet = hops(mesh.neighbours, mesh.sites.map(p => guide.waterWeight(p) > 0));
	return i => { const p = mesh.sites[i]!, ground = guide.ground(p); return wet[i]! <= PAINT_CELLS || guide.massif(p) > .1 || ground < 0 || kind === 'sea' && ground > 0; };
}
/** Ground a map that existed before its parent keeps as it is when it is made anew: the places both show, and the last reaches of the rivers that leave where they always left. */
function settledGround(d: Domain, held: InheritedGeography, aspect: number): Set<number> {
	const { sites, neighbours } = d.mesh, spacing = Math.sqrt(aspect / d.mask.length), out = new Set(handedStands(d.mesh, aspect, d.mask, held, spacing).flatMap(({ cell }) => [cell, ...neighbours[cell]!]));
	const lines = held.anchors.flatMap(({ ref, geometry }) => ref.type === 'river' && geometry.shape === 'line' ? [geometry.points.map(([x, y]): MapPoint => [x * aspect, y])] : []); sites.forEach(([x, y], i) => { if (lines.some(line => lineDistance([x * aspect, y], line) < spacing * 2.5)) out.add(i); });
	return out;
}
/** A finished domain with the inland water its recipe asks for. A map that already holds an inland sea of a child map has the one it asks for. */
export function withInlandWater(d: Domain, config: Pick<GenerationV2, 'recipe' | 'inherited'>, aspect: number, key: string, guide?: InfluenceGuide | null, kept?: ReadonlySet<number>): Domain {
	// What the author made a large lake of a child map's sea counts in the same way. Its part of a lake of its parent does not: a map that existed first keeps its own beside that.
	const shore = new Set(d.shore);
	const kind = inlandWaterOf(config); if (!kind || kind === 'sea' && enclosedSea(d).length || kind === 'lake' && d.lake?.some(i => !shore.has(i))) return d;
	const painted = paintedOff(guide, d.mesh, kind), taken = config.inherited && settledGround(d, config.inherited, aspect);
	const cells = inlandCells(kind, d.mesh, d.lake ? asSea(d, [d.lake]).mask.map(v => v > 0) : d.mask.map(v => v > 0), aspect, key, taken ? i => taken.has(i) || !!painted?.(i) : painted, kept); if (!cells.length) return d; if (kind === 'lake') return { ...d, lake: [...d.lake ?? [], ...cells].sort((a, b) => a - b) };
	return { ...d, mask: seaCut(d.mask, cells) };
}
/** The mask with a sea cut out of its land. */
export function seaCut(mask: readonly number[], cells: readonly number[]): number[] { const out = [...mask]; for (const i of cells) out[i] = -.3; return out; }
/** The cells of a map's inland seas. */
export function enclosedSea(d: Domain): number[] { const open = openSea(d), outside = new Set(d.outside ?? []); return d.mask.flatMap((v, i) => v <= 0 && !open[i] && !outside.has(i) ? [i] : []); }
/** Why a finished map lacks the inland water asked for; empty when it has it or asks for none. */
export function inlandWaterIssues(config: Pick<GenerationV2, 'recipe' | 'inherited'>, d: Domain): string[] {
	const kind = inlandWaterOf(config); return !kind || (kind === 'lake' ? !!d.lake?.length : enclosedSea(d).length > 0) ? [] : [`the land has no room for ${kind === 'lake' ? 'a large lake' : 'an inland sea'}`];
}
