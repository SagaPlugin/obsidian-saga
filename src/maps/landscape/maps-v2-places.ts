import type { MapPoint } from '../maps-model';
import type { InheritedAnchor, InheritedGeography } from './maps-continuity';
import type { SimulationMesh } from './maps-v2-mesh';

/** How the ground of a linked child gives way to the places its parent put on it (link contract 2). Their positions are exact, because lineage and synchronized movement rest on them,
 * so it is the ground that makes room: a river the parent runs through a place runs through it here, any other water keeps off, and a town does not stand on a crest or a cliff. */

/** One handed place on this map's cells. */
export interface Stand { cell: number; kind: string; point: MapPoint; /** The handed river that runs through it on the parent, with the point of its line there. */ river?: { id: string; at: number }; }
const isSettlement = (kind: string): boolean => kind === 'city' || kind === 'village';
/** A place lies on a river of its parent where the river's line passes this near, in cells of the parent: both stand on the middle of a cell there. */
const ON_RIVER = .3;
const cached = new WeakMap<readonly number[], { anchors: readonly InheritedAnchor[]; stands: Stand[] }>();
export function handedStands(mesh: SimulationMesh, aspect: number, mask: readonly number[], held: InheritedGeography | null | undefined, parentCell: number): Stand[] {
	if (!held) return []; const known = cached.get(mask); if (known?.anchors === held.anchors) return known.stands;
	const far = (a: Readonly<MapPoint>, b: Readonly<MapPoint>) => Math.hypot((a[0] - b[0]) * aspect, a[1] - b[1]), rivers = held.anchors.filter(anchor => anchor.ref.type === 'river');
	const stands = held.anchors.flatMap((anchor): Stand[] => {
		const g = anchor.geometry; if (anchor.ref.type !== 'location' || g.shape !== 'point' || !anchor.attributes?.settled) return [];
		let cell = -1, least = Infinity; mesh.sites.forEach((site, i) => { if (mask[i]! <= 0) return; const v = far(site, g.point); if (v < least) { least = v; cell = i; } }); if (cell < 0) return [];
		let river: Stand['river'], near = parentCell * ON_RIVER; for (const item of rivers) if (item.geometry.shape === 'line') item.geometry.points.forEach((p, at) => { const v = far(p, g.point); if (v < near) { near = v; river = { id: item.ref.id, at }; } });
		return [{ cell, kind: String(anchor.attributes.kind), point: g.point, ...(river ? { river } : {}) }];
	});
	cached.set(mask, { anchors: held.anchors, stands }); return stands;
}
/** Cells that water of this map keeps off: every place but a natural feature, which may be the water itself, unless the parent runs that river through it. */
export const dryStands = (stands: readonly Stand[], river?: string): Set<number> => new Set(stands.filter(item => item.kind !== 'natural-feature' && (!item.river || river !== undefined && item.river.id !== river)).map(item => item.cell));
/** Height a place without a river stands above the lowest ground beside it: enough that no stream runs over it. */
const KNOLL = .006;
/** How far the ground around a town is evened out, by cells from it, and how high it lies at most at the shore. */
const EVEN = [1, .75, .4] as const, SHORE = .045;
/** Changes `heights` in place. Rivers are cut in afterwards, so where one runs through a place it still does. */
export function makeRoom(mesh: SimulationMesh, heights: number[], land: readonly boolean[], sea: readonly boolean[], stands: readonly Stand[]): void {
	const near = mesh.neighbours, beside = land.map((v, i) => v && near[i]!.some(j => sea[j])), first = [...heights];
	for (const { cell, kind } of stands) if (isSettlement(kind)) {
		const rings = [[cell]], seen = new Set([cell]); for (let k = 1; k <= EVEN.length; k++) rings.push([...new Set(rings[k - 1]!.flatMap(i => near[i]!.filter(j => land[j] && !seen.has(j))))].map(j => { seen.add(j); return j; }));
		// The lower half of the ground around it: a town lies in the valley, not halfway up its side.
		const around = [...seen].map(i => first[i]!).sort((a, b) => a - b), low = around.slice(0, Math.ceil(around.length / 2)), level = low.reduce((sum, h) => sum + h, 0) / low.length;
		EVEN.forEach((share, k) => { for (const i of rings[k]!) heights[i] = Math.max(.015, heights[i]! + ((beside[i] ? Math.min(level, SHORE) : level) - heights[i]!) * share); });
	}
	for (const cell of dryStands(stands)) if (land[cell]) heights[cell] = Math.min(1, Math.max(heights[cell]!, Math.min(...near[cell]!.filter(j => land[j]).map(j => heights[j]!), heights[cell]!) + KNOLL));
}
