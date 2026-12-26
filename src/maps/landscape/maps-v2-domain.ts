import { random } from '../maps-primitives';
import { fbm, components, hops, relax, smoothstep } from './maps-v2-fields';
import { RECIPE_LIMITS } from './maps-v2-recipe';
import type { Checkpoint } from './maps-v2-mesh';
import type { MapDocument, MapPoint } from '../maps-model';
import type { Domain, Drainage } from './maps-region-v2';

/** The territory a map owns of its frame's land, from the cells its border holds. */
function boundedTerritory(physical: Domain, within: readonly boolean[], given?: ReadonlySet<number>): Domain {
	const { mesh, mask } = physical, near = mesh.neighbours, land = mask.map(v => v > 0), own = new Array<boolean>(mask.length).fill(false), pieces = components(near, within.map(v => v ? 'in' : ''));
	const largest = pieces.reduce<number[]>((best, piece) => piece.length > best.length ? piece : best, []);
	for (const piece of pieces) if (piece === largest || given && piece.some(i => given.has(i))) for (const i of piece) own[i] = true;
	// A whole island inside the border is the map's; a pocket of other land it encloses (an enclave, the tip of a peninsula) is too.
	for (const island of components(near, land.map(v => v ? 'land' : ''))) if (island.every(i => within[i])) for (const i of island) own[i] = true;
	for (const pocket of components(near, land.map((v, i) => v && !own[i] ? 'other' : ''))) if (!pocket.some(i => mesh.boundary[i]) && pocket.some(i => near[i]!.some(j => own[j]))) for (const i of pocket) own[i] = true;
	const outside = land.flatMap((v, i) => v && !own[i] ? [i] : []);
	return { kind: 'domain', mesh, mask: mask.map((v, i) => own[i] || !land[i] ? v : -1), landform: physical.landform, ...(outside.length ? { outside } : {}) };
}
/** A Country's territory over an already made physical frame, from an outline that `lay` fits to a share of it across and down. It is laid out again, larger or
 * smaller by what it then misses, until its land spans `span`. `given` is protected child ground: it and its two-cell surround are never excluded. */
export async function laidTerritory(physical: Domain, lay: (aim: readonly [number, number]) => boolean[], span: readonly [number, number], checkpoint: Checkpoint, given?: ReadonlySet<number>): Promise<{ domain: Domain; share: [number, number] }> {
	const { mesh, mask } = physical, beside = given ? hops(mesh.neighbours, mesh.sites.map((_, i) => given.has(i))) : undefined;
	const made = (aim: readonly [number, number]) => { const own = lay(aim), domain = boundedTerritory(physical, beside ? own.map((v, i) => v || mask[i]! > 0 && !mesh.boundary[i] && beside[i]! <= 2) : own, given); return { domain, share: frameShare(domain) }; };
	const miss = ({ share }: { share: [number, number] }) => share[0] > 0 && share[1] > 0 ? Math.max(Math.abs(share[0] / span[0] - 1), Math.abs(share[1] / span[1] - 1)) : Infinity;
	let aim: readonly [number, number] = span, next = made(aim), best = next;
	for (let pass = 0; pass < 6 && miss(best) > .015 && next.share[0] > 0 && next.share[1] > 0; pass++) {
		await checkpoint(); aim = [Math.max(.2, Math.min(.96, aim[0] * span[0] / next.share[0])), Math.max(.2, Math.min(.96, aim[1] * span[1] / next.share[1]))];
		next = made(aim); if (miss(next) < miss(best)) best = next;
	}
	await checkpoint(); return best;
}
/** How much of the frame along each side stays surroundings. */
const FRAME_MARGIN = .035;
/** The outline of a Region or a Country made on its own: neighbours are laid out around it as the Regions of a Country are, each as far from the
 * others as the ground allows, and it is what the middle one holds against them. The layout is made in its own plane, about one unit from
 * neighbour to neighbour. The function returned lays it into a frame so that the Region's land spans `span` of it across and down: it is turned to the angle that
 * suits those proportions best of the first few, then scaled and moved. On a coast the sea cuts it, and it is moved until it does (`seaward`: the way to the sea).
 * What the ground says about its border comes afterwards (`naturalTerritory`). */
export function neighbourLayout(physical: Domain, aspect: number, key: string, cellAt: (p: MapPoint) => number, seaward?: MapPoint, /** A drawing's pull per cell, or that of ground the territory has to hold. */ pull?: readonly number[], /** How much of the outline at least lies in the sea. */ cutShare = .14): (span: readonly [number, number]) => boolean[] {
	const { mesh, mask } = physical, land = mask.map(v => v > 0), rng = random(key + ':neighbours');
	const field = Array.from({ length: 700 }, (): MapPoint => { const angle = rng() * 2 * Math.PI, away = 2.8 * Math.sqrt(rng()); return [away * Math.cos(angle), away * Math.sin(angle)]; }), rough = field.map(() => .8 + rng() * .4);
	const apart = (a: MapPoint, b: MapPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]), seats = [0], nearest = field.map(p => apart(p, field[0]!));
	while (seats.length < 25) { let best = 0; for (let k = 1; k < field.length; k++) if (nearest[k]! * rough[k]! > nearest[best]! * rough[best]!) best = k; seats.push(best); field.forEach((p, k) => { nearest[k] = Math.min(nearest[k]!, apart(p, field[best]!)); }); }
	const [middle, ...others] = seats.map(k => field[k]!).sort((a, b) => Math.hypot(...a) - Math.hypot(...b)).slice(0, 14) as [MapPoint, ...MapPoint[]], weight = others.map(() => .75 + rng() * .5);
	// The ground is easier to cross one way than the other, as along a range or a coast, and the ways bend.
	const along = rng() * Math.PI, drawn = 1 + rng() * rng() * 1.6, cos = Math.cos(along), sin = Math.sin(along), bend = fbm(key + ':border-warp', 2, .55), wander = fbm(key + ':border', 3, 1.7);
	/** How much nearer a point of the layout is to the Region than to its nearest neighbour. */
	const held = (u: number, v: number): number => {
		const x = u + bend(u, v) * .72 + wander(u, v) * .3, y = v + bend(u + 17.3, v - 9.1) * .72 + wander(u - 5.7, v + 8.9) * .3, far = (p: MapPoint) => { const dx = x - p[0], dy = y - p[1]; return Math.hypot((dx * cos + dy * sin) / Math.sqrt(drawn), (dy * cos - dx * sin) * Math.sqrt(drawn)); };
		return others.reduce((least, p, k) => Math.min(least, far(p) * weight[k]!), Infinity) - far(middle);
	};
	const step = .06, reach = 30, width = reach * 2 + 1, at = (k: number): MapPoint => [(k % width - reach) * step, (Math.floor(k / width) - reach) * step], inside = new Set<number>();
	for (let k = 0; k < width * width; k++) { const p = at(k); if (held(p[0] + middle[0], p[1] + middle[1]) > 0) inside.add(k); }
	// Only the piece in the middle: the bends can cut off others.
	const off = (k: number) => Math.hypot(...at(k)), piece = inside.size ? [[...inside].reduce((a, b) => off(b) < off(a) ? b : a)] : [], seen = new Set(piece);
	for (let k = 0; k < piece.length; k++) for (const j of [piece[k]! - 1, piece[k]! + 1, piece[k]! - width, piece[k]! + width]) if (inside.has(j) && !seen.has(j) && Math.abs(j % width - piece[k]! % width) <= 1) { seen.add(j); piece.push(j); }
	const outline = piece.map(at), box = (points: readonly MapPoint[]) => { let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (const [x, y] of points) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return { x0, x1, y0, y1 }; };
	const turned = (angle: number) => { const c = Math.cos(angle), d = Math.sin(angle); return outline.map(([x, y]): MapPoint => [x * c - y * d, x * d + y * c]); }, first = rng() * 2 * Math.PI, drift: MapPoint = [(rng() - .5) * .08, (rng() - .5) * .08];
	const dry = (p: MapPoint) => land[cellAt([Math.max(0, Math.min(1, p[0] / aspect)), Math.max(0, Math.min(1, p[1]))])]!;
	let angle: number | undefined;
	return span => {
		if (!outline.length) return land.map(() => false);
		const wide = span[0] * aspect, high = span[1];
		if (angle === undefined) { let least = Infinity; for (let k = 0; k < 16 && least > .1; k++) { const b = box(turned(first + k * Math.PI / 8 * (1 + 1 / 16))), misfit = Math.abs(Math.log((b.x1 - b.x0) / (b.y1 - b.y0) / (wide / high))); if (misfit < least) { least = misfit; angle = first + k * Math.PI / 8 * (1 + 1 / 16); } } }
		const c = Math.cos(angle!), d = Math.sin(angle!), points = turned(angle!), whole = box(points);
		let sx = wide / (whole.x1 - whole.x0), sy = high / (whole.y1 - whole.y0), cx = aspect * (.5 + drift[0]) - (whole.x0 + whole.x1) / 2 * sx, cy = .5 + drift[1] - (whole.y0 + whole.y1) / 2 * sy;
		/** Moves an interval by as little as puts it between the margins; one wider than the room lies in its middle. */
		const within = (low: number, high: number, room: number) => high - low > room - 2 * FRAME_MARGIN ? (room - low - high) / 2 : Math.max(0, FRAME_MARGIN - low) + Math.min(0, room - FRAME_MARGIN - high);
		// The coast makes the fit jump: of the steps that reach the sea, the nearest to the size asked for is taken.
		let best = [sx, sy, cx, cy] as const, least = Infinity;
		for (let pass = 0; pass < 30; pass++) {
			const laid = points.map((p): MapPoint => [p[0] * sx + cx, p[1] * sy + cy]), kept = seaward ? laid.filter(dry) : laid; if (!kept.length) break;
			const b = box(kept), gx = Math.max(.85, Math.min(1.18, wide / (b.x1 - b.x0))), gy = Math.max(.85, Math.min(1.18, high / (b.y1 - b.y0))), mx = (b.x0 + b.x1) / 2, my = (b.y0 + b.y1) / 2, cut = kept.length < laid.length * (1 - cutShare);
			const miss = Math.max(Math.abs(wide / (b.x1 - b.x0) - 1), Math.abs(high / (b.y1 - b.y0) - 1)) + (seaward && !cut ? 1 : 0) + (b.x0 < FRAME_MARGIN * .8 || b.x1 > aspect - FRAME_MARGIN * .8 || b.y0 < FRAME_MARGIN * .8 || b.y1 > 1 - FRAME_MARGIN * .8 ? .1 : 0);
			if (miss < least) { least = miss; best = [sx, sy, cx, cy]; } if (miss < .01) break;
			cx = mx + (cx - mx) * gx; cy = my + (cy - my) * gy; sx *= gx; sy *= gy;
			if (seaward && !cut) { cx += seaward[0] * .04; cy += seaward[1] * .04; }
			cx += within(mx + (b.x0 - mx) * gx, mx + (b.x1 - mx) * gx, aspect); cy += within(my + (b.y0 - my) * gy, my + (b.y1 - my) * gy, 1);
		}
		[sx, sy, cx, cy] = best;
		const own = mesh.sites.map(([x, y], i) => {
			if (!land[i] || mesh.boundary[i] || Math.min(x, 1 - x, y, 1 - y) < .03) return false;
			const u = (x * aspect - cx) / sx, v = (y - cy) / sy; return held(u * c + v * d + middle[0], v * c - u * d + middle[1]) + (pull?.[i] ?? 0) > 0;
		});
		return boundedTerritory(physical, own).mask.map((v, i) => land[i]! && v > 0);
	};
}
/** How far a generated map's own land reaches across and down, in whole kilometres. */
export function landSize(doc: Pick<MapDocument, 'generator' | 'layers'>): { widthKm: number; heightKm: number } | undefined {
	const d = doc.layers.find(layer => layer.kind === 'boundary')?.simulation, extent = doc.generator.v2?.recipe.extent, share = d?.kind === 'domain' ? frameShare(d) : [0, 0];
	return extent && share[0]! > 0 && share[1]! > 0 ? { widthKm: Math.round(share[0]! * extent.widthKm), heightKm: Math.round(share[1]! * extent.heightKm) } : undefined;
}
/** The size of an independent generated Region's own land, as its Width and Height: what its recipe asks for or, on a map made before
 * they were the Region's own, what its land measures. A Region that was never generated is asked for with the numbers it has. */
export function regionSize(doc: Pick<MapDocument, 'generator' | 'layers'>): { widthKm: number; heightKm: number } | undefined {
	const v2 = doc.generator.v2; if (v2?.recipe.scale !== 'region' || v2.inherited || v2.authoredBoundary || v2.imported) return undefined;
	if (v2.recipe.size) return v2.recipe.size;
	const land = landSize(doc), least = RECIPE_LIMITS.region.minKm; if (!land) return { ...v2.recipe.extent };
	// A sliver is asked for at the narrowest proportions a recipe takes.
	const wide = Math.max(least, land.widthKm), high = Math.max(least, land.heightKm); return { widthKm: Math.max(wide, Math.ceil(high / 4)), heightKm: Math.max(high, Math.ceil(wide / 4)) };
}
/** How much of the frame's width and height owned land spans, from the corners of its cells. */
export function frameShare(d: Pick<Domain, 'mesh' | 'mask'>): [number, number] {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	d.mask.forEach((v, i) => { if (v > 0) for (const [x, y] of d.mesh.cells[i]!) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } });
	return x1 > x0 && y1 > y0 ? [x1 - x0, y1 - y0] : [0, 0];
}
/** The ground relief and drainage are made on: owned territory and the land around it as one. */
export function physicalGround(d: Domain): Domain {
	if (!d.outside?.length) return d;
	const beyond = new Set(d.outside); return { kind: 'domain', mesh: d.mesh, mask: d.mask.map((v, i) => beyond.has(i) ? 1 : v), landform: d.landform };
}
/** How far inland, as a share of the shorter side of its map, a map that existed before its parent carries the difference between its own ground and what the parent shows beyond the border. Over a narrow band that difference is a rim along the whole border. */
const BORDER_REACH = .3;
/** A field such a map made itself, led towards the parent's along the border: what the two differ by there goes inland, evened out from cell to cell and fading. Its coast is no border. */
export function meetBorder(d: Domain, aspect: number, own: readonly number[], beyond: (site: Domain['mesh']['sites'][number]) => number): number[] {
	const outside = new Set(d.outside ?? []), step = Math.sqrt(aspect / d.mask.length), reach = BORDER_REACH * Math.min(1, aspect), out = [...own]; if (!outside.size) return out;
	const near = d.mesh.neighbours, away = hops(near, d.mask.map((_, i) => outside.has(i))), order = away.flatMap((v, i) => d.mask[i]! > 0 && v * step < reach ? [i] : []).sort((a, b) => away[a]! - away[b]! || a - b), carried = new Array<number>(own.length).fill(0);
	for (const i of order) {
		const before = near[i]!.filter(j => d.mask[j]! > 0 && away[j]! < away[i]!);
		carried[i] = away[i]! <= 1 || !before.length ? beyond(d.mesh.sites[i]!) - own[i]! : before.reduce((sum, j) => sum + carried[j]!, 0) / before.length;
	}
	const even = relax(near, carried, d.mask.map((v, i) => v > 0 && away[i]! * step < reach), .5, 3);
	for (const i of order) out[i] = own[i]! + even[i]! * (1 - smoothstep(0, reach, (away[i]! - 1) * step));
	return out;
}
/** Drainage of the whole frame, holding the lakes owned territory has a part of. */
export function ownLakes(d: Domain, w: Drainage): Drainage {
	if (!d.outside?.length) return w;
	const kept = w.lakes.map((lake, k) => lake.some(i => d.mask[i]! > 0) ? k : -1).filter(k => k >= 0), terminal = (w.terminal ?? []).flatMap(t => kept.includes(t) ? [kept.indexOf(t)] : []);
	const next: Drainage = { ...w, lakes: kept.map(k => w.lakes[k]!) }; if (terminal.length) next.terminal = terminal; else delete next.terminal;
	if (w.lineage) next.lineage = kept.map(k => w.lineage![k]!); return next;
}
