import { childFrame, transformFootprint, type ContinuityTransform } from './maps-continuity';
import type { PolygonArea } from './maps-v2-mesh';
import { RECIPE_LIMITS } from './maps-v2-recipe';
import { WORLD_PLACEMENT_LATITUDE, frameLatitude, worldLinkKm } from './maps-world-projection';

/** The same physical-frame gate for generated parent footprints and deliberate child creation.
 * Includes padding, metre rounding, aspect widening and the World's latitude-calibrated plane. */
export function supportedChildFrame(polygons: readonly PolygonArea[], parentKm: readonly [number, number], scale: 'region' | 'country' | 'continent', world = false): ContinuityTransform {
	const limits = RECIPE_LIMITS[scale], name = scale.charAt(0).toUpperCase() + scale.slice(1);
	const transform = childFrame(polygons, parentKm, undefined, { minKm: limits.minKm, maxAspect: 4 }, world ? (north, height) => worldLinkKm(parentKm, north, height) : undefined);
	if (transform.childKm.some(v => v > limits.maxKm)) throw new Error(`This area covers ${Math.round(transform.childKm[0]).toLocaleString()} × ${Math.round(transform.childKm[1]).toLocaleString()} km with its margin, and a ${name} map covers at most ${limits.maxKm.toLocaleString()} km a side. Its child map would have to show the same ground at the same physical scale, so it cannot be made: divide this ground among more areas, or paint a smaller ${name}.`);
	if (transform.childKm.some(v => v < limits.minKm) || Math.max(transform.childKm[0] / transform.childKm[1], transform.childKm[1] / transform.childKm[0]) > 4) throw new Error(`No supported ${name} child frame fits this footprint in its parent.`);
	if (world && Math.abs(frameLatitude(parentKm, transform.originKm[1], transform.childKm[1])) > WORLD_PLACEMENT_LATITUDE) throw new Error(`This area lies too near a pole: the middle of its map would be at ${Math.round(Math.abs(frameLatitude(parentKm, transform.originKm[1], transform.childKm[1])))}°, and a Continent map is made no farther from the equator than ${WORLD_PLACEMENT_LATITUDE}°. Paint a Continent that reaches towards the equator.`);
	transformFootprint(polygons, transform);
	return transform;
}
