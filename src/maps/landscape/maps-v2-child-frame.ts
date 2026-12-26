import { childFrame, transformFootprint, type ContinuityTransform } from './maps-continuity';
import type { PolygonArea } from './maps-v2-mesh';
import { frameBox } from './maps-v2-outlines';
import { RECIPE_LIMITS } from './maps-v2-recipe';
import { WORLD_PLACEMENT_LATITUDE, frameLatitude, worldLinkKm } from './maps-world-projection';

/** Room beside an outline a frame has to grow for, as a share of its longer side: about a cell and a half of the child. */
const OUTLINE_ROOM = .02;
/** The same physical-frame gate for generated parent footprints and deliberate child creation.
 * Includes padding, metre rounding, aspect widening and the World's latitude-calibrated plane.
 * A refined `outline` can reach beyond the padding of a very small area. The frame is the footprint's own whenever it holds
 * the outline; otherwise only the sides it crosses move out, and only as far as it needs with a little room beside it. */
export function supportedChildFrame(polygons: readonly PolygonArea[], parentKm: readonly [number, number], scale: 'region' | 'country' | 'continent', world = false, outline?: readonly PolygonArea[]): ContinuityTransform {
	const limits = RECIPE_LIMITS[scale], name = scale.charAt(0).toUpperCase() + scale.slice(1);
	const local = world ? (north: number, height: number) => worldLinkKm(parentKm, north, height) : undefined, bounds = { minKm: limits.minKm, maxAspect: 4 };
	let transform = childFrame(polygons, parentKm, undefined, bounds, local);
	if (outline) {
		const box = frameBox(transform), room = Math.max((box[2] - box[0]) * parentKm[0], (box[3] - box[1]) * parentKm[1]) * OUTLINE_ROOM; let crossed = false;
		const side = (k: 0 | 1 | 2 | 3, reach: number) => { const axis = k % 2, out = k < 2 ? box[k] - reach : reach - box[k]; if (out <= 1e-9) return; crossed = true; const more = room / parentKm[axis]!; box[k] = k < 2 ? Math.max(0, reach - more) : Math.min(1, reach + more); };
		const xs = outline.flatMap(area => area.outer.map(p => p[0])), ys = outline.flatMap(area => area.outer.map(p => p[1])), low = (a: number, b: number) => Math.min(a, b), high = (a: number, b: number) => Math.max(a, b);
		side(0, xs.reduce(low)); side(1, ys.reduce(low)); side(2, xs.reduce(high)); side(3, ys.reduce(high));
		if (crossed) transform = childFrame([{ outer: [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]], holes: [] }], parentKm, 0, bounds, local);
	}
	if (transform.childKm.some(v => v > limits.maxKm)) throw new Error(`This area covers ${Math.round(transform.childKm[0]).toLocaleString()} × ${Math.round(transform.childKm[1]).toLocaleString()} km with its margin, and a ${name} map covers at most ${limits.maxKm.toLocaleString()} km a side. Its child map would have to show the same ground at the same physical scale, so it cannot be made: divide this ground among more areas, or paint a smaller ${name}.`);
	if (transform.childKm.some(v => v < limits.minKm) || Math.max(transform.childKm[0] / transform.childKm[1], transform.childKm[1] / transform.childKm[0]) > 4) throw new Error(`No supported ${name} child frame fits this footprint in its parent.`);
	if (world && Math.abs(frameLatitude(parentKm, transform.originKm[1], transform.childKm[1])) > WORLD_PLACEMENT_LATITUDE) throw new Error(`This area lies too near a pole: the middle of its map would be at ${Math.round(Math.abs(frameLatitude(parentKm, transform.originKm[1], transform.childKm[1])))}°, and a Continent map is made no farther from the equator than ${WORLD_PLACEMENT_LATITUDE}°. Paint a Continent that reaches towards the equator.`);
	transformFootprint(polygons, transform); if (outline) transformFootprint(outline, transform);
	return transform;
}
