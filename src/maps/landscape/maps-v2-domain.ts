import { random } from '../maps-primitives';
import { fbm, components, hops } from './maps-v2-fields';
import { PROTECTED_SHARE, type V2Recipe } from './maps-v2-recipe';
import type { Checkpoint } from './maps-v2-mesh';
import type { Domain, Drainage } from './maps-region-v2';

/** Shared bounded territory selection over an already made physical frame. Country retains its original
 * selection; Region uses the same selection before fitting its border to that frame's physical barriers.
 * `given` is protected child ground: it and its two-cell surround are never excluded. */
export async function territorialFootprint(physical: Domain, recipe: V2Recipe, key: string, checkpoint: Checkpoint, given?: ReadonlySet<number>, /** A drawing's pull per cell: painted ground asks to lie inside. */ pull?: readonly number[]): Promise<{ domain: Domain; share: [number, number] }> {
	if (physical.landform === 'island') return { domain: physical, share: frameShare(physical) };
	const { mesh, mask } = physical, n = mask.length, aspect = recipe.extent.widthKm / recipe.extent.heightKm, near = mesh.neighbours, land = mask.map(v => v > 0), rng = random(key + ':footprint');
	// The footprint holds every kept Region and the land within two cells of it, so a Region lies inside the Country and not on its border.
	const beside = given ? hops(near, mesh.sites.map((_, i) => given.has(i))) : undefined;
	const broad = fbm(key + ':border', 3, 1.4), fine = fbm(key + ':border-detail', 3, 5.5), warp = fbm(key + ':border-warp', 2, 1.3);
	// Coastal territory is centred between the middle of the frame and the middle of its land, so it reaches the sea.
	let cx = aspect / 2, cy = .5;
	if (physical.landform === 'coastal') { const cells = land.flatMap((v, i) => v ? [i] : []);
		cx = (cx + cells.reduce((sum, i) => sum + mesh.sites[i]![0] * aspect, 0) / cells.length) / 2; cy = (cy + cells.reduce((sum, i) => sum + mesh.sites[i]![1], 0) / cells.length) / 2; }
	cx += (rng() - .5) * .08 * aspect; cy += (rng() - .5) * .08;
	const reach = .7 + rng() * .14;
	/** The territory for a footprint narrowed by `kx` and `ky` (1 or more) across and down. */
	const shaped = (kx: number, ky: number): Domain => {
		const within = mesh.sites.map(([x, y], i) => {
			if (!land[i] || mesh.boundary[i]) return false;
			if (beside && beside[i]! <= 2) return true;
			const px = x * aspect, wx = px + warp(px, y) * .14, wy = y + warp(px + 17.3, y - 9.1) * .14;
			// The border wanders with a low-frequency field and is drawn back from the frame on every side.
			return Math.min(reach - Math.hypot((px - cx) / (aspect / 2) * kx, (y - cy) / .5 * ky) + broad(wx, wy) * .42 + fine(wx, wy) * .09 + (pull?.[i] ?? 0), (Math.min(x, 1 - x, y, 1 - y) - .035) * 8) > 0;
		});
		const country = new Array<boolean>(n).fill(false), pieces = components(near, within.map(v => v ? 'in' : ''));
		const largest = pieces.reduce<number[]>((best, piece) => piece.length > best.length ? piece : best, []);
		for (const piece of pieces) if (piece === largest || given && piece.some(i => given.has(i))) for (const i of piece) country[i] = true;
		// A whole island inside the border is the Country's; a pocket of other land the Country encloses (an enclave, the tip of a peninsula) is too.
		for (const island of components(near, land.map(v => v ? 'land' : ''))) if (island.every(i => within[i])) for (const i of island) country[i] = true;
		for (const pocket of components(near, land.map((v, i) => v && !country[i] ? 'other' : ''))) if (!pocket.some(i => mesh.boundary[i]) && pocket.some(i => near[i]!.some(j => country[j]))) for (const i of pocket) country[i] = true;
		const outside = land.flatMap((v, i) => v && !country[i] ? [i] : []);
		return { kind: 'domain', mesh, mask: mask.map((v, i) => country[i] || !land[i] ? v : -1), landform: physical.landform, ...(outside.length ? { outside } : {}) };
	};
	// The Country is to have the proportions the recipe asks for: the frame has them, so the footprint must span the same share of
	// the frame across and down. The longer side is narrowed until it does; a coast that cuts one side short is met by narrowing the other.
	let kx = 1, ky = 1, made = shaped(kx, ky), share = frameShare(made);
	if (given && recipe.scale === 'country' && recipe.size) {
		// Around kept Regions the frame was fixed beforehand, so the footprint is widened or narrowed to span its share of it across and down.
		const bounded = (k: number) => Math.max(.5, Math.min(4, k));
		for (let pass = 0; pass < 8 && share[0] > 0 && share[1] > 0 && Math.max(Math.abs(share[0] / PROTECTED_SHARE - 1), Math.abs(share[1] / PROTECTED_SHARE - 1)) > .015; pass++) {
			kx = bounded(kx * share[0] / PROTECTED_SHARE); ky = bounded(ky * share[1] / PROTECTED_SHARE);
			made = shaped(kx, ky); share = frameShare(made);
		}
	} else for (let pass = 0; pass < 5 && share[0] > 0 && share[1] > 0 && Math.abs(share[0] / share[1] - 1) > .015; pass++) {
		if (share[0] > share[1]) kx *= share[0] / share[1]; else ky *= share[1] / share[0];
		made = shaped(kx, ky); share = frameShare(made);
	}
	await checkpoint(); return { domain: made, share };
}
/** How much of the frame's width and height owned land spans, from the corners of its cells. */
export function frameShare(d: Domain): [number, number] {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	d.mask.forEach((v, i) => { if (v > 0) for (const [x, y] of d.mesh.cells[i]!) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } });
	return x1 > x0 && y1 > y0 ? [x1 - x0, y1 - y0] : [0, 0];
}
/** The ground relief and drainage are made on: owned territory and the land around it as one. */
export function physicalGround(d: Domain): Domain {
	if (!d.outside?.length) return d;
	const beyond = new Set(d.outside); return { kind: 'domain', mesh: d.mesh, mask: d.mask.map((v, i) => beyond.has(i) ? 1 : v), landform: d.landform };
}
/** Drainage of the whole frame, holding the lakes owned territory has a part of. */
export function ownLakes(d: Domain, w: Drainage): Drainage {
	if (!d.outside?.length) return w;
	const kept = w.lakes.map((lake, k) => lake.some(i => d.mask[i]! > 0) ? k : -1).filter(k => k >= 0), terminal = (w.terminal ?? []).flatMap(t => kept.includes(t) ? [kept.indexOf(t)] : []);
	const next: Drainage = { ...w, lakes: kept.map(k => w.lakes[k]!) }; if (terminal.length) next.terminal = terminal; else delete next.terminal;
	if (w.lineage) next.lineage = kept.map(k => w.lineage![k]!); return next;
}
