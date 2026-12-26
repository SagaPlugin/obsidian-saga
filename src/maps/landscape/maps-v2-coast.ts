import type { MapPoint } from '../maps-model';
import { random } from '../maps-primitives';
import { components, fbm, smoothstep, type Field } from './maps-v2-fields';
import type { SimulationMesh } from './maps-v2-mesh';

/** How the sea of a new Region or Country is shaped, before any of its ground is made. All of it is a field over the frame, positive on
 * land, in physical space (`x` times the aspect), so one height of the map is one unit. The seed decides everything here from streams of its own;
 * the mesh, the coast noise and the relief of a seed do not depend on it.
 *
 * - **Coastal** ground meets one sea in one of several ways (`CoastKind`). The coast's own line, its bays and its direction come from `domain`;
 *   a kind changes that field. None of them surrounds the land on three sides: that is a landform of its own.
 * - **Peninsula** and **Archipelago** are laid out here whole, and fitted to the size asked for as an island is.
 * Pure: no Vault or UI access. */
export type CoastKind = 'straight' | 'coves' | 'headlands' | 'gulf' | 'corner';
/** `share` is how much of the frame the sea takes before the kind changes it, `cut` how much of the territory's outline at least lies in the sea, and `turn` where a second coast faces, in radians from the first. */
export interface CoastPlan { kind: CoastKind; share: number; cut: number; turn: number; }
/** A coast on one side is the most common; sea on two sides and a gulf are the exceptions. */
export function coastPlan(key: string): CoastPlan {
	const rng = random(key + ':coast-kind'), draw = rng(), kind: CoastKind = draw < .27 ? 'straight' : draw < .49 ? 'coves' : draw < .69 ? 'headlands' : draw < .84 ? 'gulf' : 'corner', side = rng() < .5 ? -1 : 1;
	return { kind, share: kind === 'corner' ? .15 : .19, cut: kind === 'corner' ? .3 : .16 + rng() * .2, turn: side * (1.15 + rng() * .5) };
}
/** What a seed makes of Unconstrained: any landform, the two special ones most rarely. */
export function unconstrainedLandform(key: string): string {
	const draw = random(key + ':landform')(); return draw < .28 ? 'landlocked' : draw < .62 ? 'coastal' : draw < .82 ? 'island' : draw < .92 ? 'peninsula' : 'archipelago';
}
/** One frame's coast coordinates: `inland` runs towards the land and `beside` along the coast, both from the middle of the frame. */
const along = (px: number, y: number, aspect: number, angle: number) => { const x = px - aspect / 2, v = y - .5, c = Math.cos(angle), s = Math.sin(angle); return { inland: x * c + v * s, beside: v * c - x * s }; };
/** The coast field changed into its kind. `coast` is the plain field, zero on the coast and rising inland by about one over the frame. Nothing is narrower than the mesh can show. */
export function shapedCoast(plan: CoastPlan, key: string, aspect: number, angle: number, spacing: number, coast: (px: number, y: number) => number, second: (px: number, y: number) => number): (px: number, y: number) => number {
	const rng = random(key + ':coast-shape'), ways = Math.abs(Math.sin(angle)) * aspect + Math.abs(Math.cos(angle));
	if (plan.kind === 'straight') return coast;
	if (plan.kind === 'corner') return (px, y) => Math.min(coast(px, y), second(px, y));
	if (plan.kind === 'headlands') {
		// Points of land with open bays between them.
		const count = 2 + Math.floor(rng() * 2), heads = Array.from({ length: count }, (_, k) => ({ at: ((k + .5 + (rng() - .5) * .5) / count - .5) * ways * .8, wide: .1 + rng() * .06, far: .13 + rng() * .1, lean: (rng() - .5) * .8 }));
		return (px, y) => { const p = along(px, y, aspect, angle), f = coast(px, y); let out = -.05; for (const h of heads) out = Math.max(out, h.far * (1 - smoothstep(0, h.wide * 1.8, Math.abs(p.beside - h.at + f * h.lean))) - .05); return f + out; };
	}
	if (plan.kind === 'gulf') {
		// One arm of the sea that reaches far inland, bends and narrows to its head.
		const at = (rng() - .5) * ways * .3, deep = .36 + rng() * .18, mouth = .075 + rng() * .05, bend = (rng() - .5) * .5, wander = fbm(key + ':gulf', 2, 2.6);
		return (px, y) => {
			const p = along(px, y, aspect, angle), f = coast(px, y), t = Math.max(0, Math.min(1, f / deep)), wide = Math.max(spacing * 1.4, mouth * (1 - .65 * t));
			return Math.min(f, Math.max(Math.abs(p.beside - at - bend * f - wander(px, y) * .09) - wide, f - deep));
		};
	}
	// Coves bite into the shore, and lagoons lie behind a spit with one way out to the sea.
	const bite = fbm(key + ':coves', 2, 4.2), wide = Math.max(.028, spacing * 1.25), behind = Math.max(.05, spacing * 2.2) + wide, lagoons = Array.from({ length: 1 + Math.floor(rng() * 2) }, (_, k) => ({ at: (k ? 1 : -1) * (.12 + rng() * .14) * ways, long: .13 + rng() * .09, mouth: (rng() - .5) * .8 }));
	return (px, y) => {
		const p = along(px, y, aspect, angle), f = coast(px, y); let out = f - .24 * smoothstep(.05, .36, bite(px, y)) * (1 - smoothstep(.1, .26, f));
		for (const l of lagoons) {
			const t = (p.beside - l.at) / l.long; if (Math.abs(t) > 1.25) continue;
			const near = 1 - smoothstep(.85, 1.25, Math.abs(t)), calm = out + (f - out) * near;
			out = Math.min(calm, Math.max(Math.abs(f - behind) - wide * Math.sqrt(Math.max(0, 1 - t * t)), Math.abs(t) > 1 ? 1 : -1), Math.max(Math.abs(p.beside - l.at - l.mouth * l.long) - Math.max(.018, spacing * .95), f - behind));
		}
		return out;
	};
}
/** Ground of child maps that existed first, as a landform is laid out around it: how far a point lies from land they show, in physical units. */
export type KeptDistance = Field;
/** A peninsula: a tongue of land that leaves a mainland and has the sea on its three other sides. `q` runs from the mainland to the tip. `own` says what lies beyond its border, which crosses the neck and leaves the mainland's own shore out. */
export interface PeninsulaShape { land: (px: number, y: number) => number; own: (px: number, y: number, longer: number) => boolean; }
export function peninsulaShape(key: string, aspect: number, /** Towards the sea at its tip. */ angle: number): PeninsulaShape {
	const rng = random(key + ':peninsula'), wander = fbm(key + ':peninsula-axis', 2, 1.3), shore = fbm(key + ':peninsula-shore', 4, 2.1, .6), edge = fbm(key + ':peninsula-border', 3, 1.9);
	const base = -.3, tip = .4, half = .15 + rng() * .08, waist = (rng() - .3) * .6, bend = (rng() - .5) * 1.1, skew = (rng() - .5) * .9;
	const at = (px: number, y: number) => { const p = along(px, y, aspect, angle), q = p.inland, t = p.beside; return { q, t: t - bend * (q - base) ** 2 - wander(px, y) * .24 }; };
	return {
		land: (px, y) => {
			const { q, t } = at(px, y), way = Math.max(0, Math.min(1, (q - base) / (tip - base))), wide = half * (1 - waist * Math.sin(Math.PI * Math.min(1, way * 1.6)) - .25 * way * way);
			const tongue = Math.min(wide - Math.abs(t), (tip - q - Math.abs(t) * (.45 + Math.sign(t) * skew * .5)) * .9), mainland = base - .05 - q + .5 * Math.max(0, .12 - Math.max(0, Math.abs(t) - wide));
			return Math.max(tongue, mainland) + shore(px, y) * .2;
		},
		own: (px, y, longer) => { const { q, t } = at(px, y); return q > tip - (tip - base) * longer + edge(px, y) * .19 - .3 * smoothstep(half * 1.15, half * 1.9, Math.abs(t)); },
	};
}
/** An archipelago: islands of clearly different sizes, none of them the mainland, with water between every two of them. `gap` is the least width of that water. */
export function archipelagoShape(key: string, aspect: number, gap: number, beside?: KeptDistance): (px: number, y: number, /** The same point where the frame has it: ground kept from a child map does not move. */ at: MapPoint) => number {
	const rng = random(key + ':archipelago'), form = rng(), count = 5 + Math.floor(rng() * 4), fall = .74 + rng() * .12, wander = fbm(key + ':archipelago-axis', 2, 1.2), shore = fbm(key + ':archipelago-shore', 3, 4.2, .6), torn = fbm(key + ':archipelago-torn', 2, 3.4);
	// Sizes fall off, but evenly enough that the largest does not outweigh the rest.
	const sizes = [...Array.from({ length: count }, (_, k) => Math.max(.06, .22 * fall ** k * (.88 + rng() * .24))), ...Array.from({ length: 3 + Math.floor(rng() * 4) }, () => .045 + rng() * .025)];
	const turn = rng() * Math.PI, arc = (rng() - .5) * 1.6, islands = sizes.map((r, k) => {
		// A chain along an arc, or a loose group.
		const s = (rng() - .5) * .95, off = (rng() - .5) * (form < .55 ? .28 : .85), v = off + arc * (s * s - .08), c = Math.cos(turn), d = Math.sin(turn);
		return { x: (s * c - v * d) * aspect, y: s * d + v * c, r, long: 1 + rng() * (k < count ? .8 : .3), way: form < .55 ? turn + (rng() - .5) * .9 : rng() * Math.PI };
	});
	// They push each other apart, so that none is swallowed.
	for (let pass = 0; pass < 60; pass++) for (let a = 0; a < islands.length; a++) for (let b = 0; b < a; b++) {
		const p = islands[a]!, q = islands[b]!, dx = p.x - q.x || 1e-6, dy = p.y - q.y, far = Math.hypot(dx, dy) || 1e-6, room = (p.r + q.r) * 1.08 + gap, move = (room - far) / 2; if (move <= 0) continue;
		p.x += dx / far * move; p.y += dy / far * move; q.x -= dx / far * move; q.y -= dy / far * move;
	}
	return (px, y, at) => {
		const x = px - aspect / 2 + wander(px, y) * .09 + torn(px, y) * .085, v = y - .5 + wander(px + 9.1, y - 4.7) * .09 + torn(px - 6.3, y + 11.9) * .085, rough = shore(px, y); let first = beside ? Math.max(gap * .8, gap * 1.4 + rough * .17) - beside(at[0] * aspect, at[1]) : -1, second = -1;
		for (const i of islands) { const dx = x - i.x, dy = v - i.y, c = Math.cos(i.way), s = Math.sin(i.way), value = i.r * (1 + rough * .7) - Math.hypot((dx * c + dy * s) / Math.sqrt(i.long), (dy * c - dx * s) * Math.sqrt(i.long)); if (value > first) { second = first; first = value; } else if (value > second) second = value; }
		return Math.min(first, first - second - gap);
	};
}
/** How the land divides into islands: the share of the largest, and how many there are. */
export function islandShares(mesh: Pick<SimulationMesh, 'neighbours'>, land: readonly boolean[]): { count: number; largest: number } {
	const groups = components(mesh.neighbours, land.map(v => v ? 'land' : '')), total = groups.reduce((sum, group) => sum + group.length, 0);
	return { count: groups.length, largest: total ? groups.reduce((most, group) => Math.max(most, group.length), 0) / total : 1 };
}
/** A coastal Region or Country has at least a stretch of coast, and never so much that it is a peninsula. */
export const COASTAL_COAST = { min: .12, max: .6 } as const;
/** How much of a territory's border is coast, counted by its cells. */
export function coastShare(mesh: Pick<SimulationMesh, 'neighbours'>, mask: readonly number[], outside: ReadonlySet<number>): number {
	let wet = 0, dry = 0; mask.forEach((v, i) => { if (v > 0) for (const j of mesh.neighbours[i]!) if (mask[j]! <= 0) { if (outside.has(j)) dry++; else wet++; } });
	return wet + dry ? wet / (wet + dry) : 0;
}
/** Less than this much coast is no peninsula, and more is an island with a causeway. */
export const PENINSULA_COAST = { min: .58, max: .95 } as const;
/** The largest island of an archipelago has less than this share of its land, and there are at least so many. */
export const ARCHIPELAGO = { largest: .5, islands: 4 } as const;
/** Why the land asked for as one of these landforms is not one; empty when it is. */
export function landformIssues(landform: string, mesh: Pick<SimulationMesh, 'neighbours'>, mask: readonly number[], outside: ReadonlySet<number>): string[] {
	if (landform === 'peninsula') { const share = coastShare(mesh, mask, outside); return share < PENINSULA_COAST.min || share > PENINSULA_COAST.max ? [`a peninsula needs sea on three sides and land on the fourth: ${Math.round(share * 100)}% of its border is coast`] : []; }
	if (landform === 'archipelago') { const { count, largest } = islandShares(mesh, mask.map(v => v > 0)); return outside.size || count < ARCHIPELAGO.islands || largest >= ARCHIPELAGO.largest ? [`an archipelago needs several islands and no mainland: it has ${count}, the largest with ${Math.round(largest * 100)}% of the land`] : []; }
	return [];
}
