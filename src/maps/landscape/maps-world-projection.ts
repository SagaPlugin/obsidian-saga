import type { MapPoint } from '../maps-model';

/** The World atlas: how a World map's normalized coordinates stand for a globe, and what a kilometre is on it.
 *
 * A World map is one rectangle, twice as wide as it is high (plate carrée). `x` is longitude, -180° at 0 to 180° at 1;
 * `y` is latitude, 90° north at 0 to 90° south at 1. Its recipe's extent is the equatorial circumference by the meridian
 * from pole to pole, so `widthKm` is exactly twice `heightKm`.
 *
 * Presentation coordinates are not uniform kilometres. North to south a unit of `y` is `heightKm` everywhere. East to
 * west a unit of `x` is `widthKm · cos(latitude)`: the whole width is the equator's length at the equator and half of it
 * at 60°. Distances are great-circle distances on the sphere (`worldDistanceKm`).
 *
 * A Continent map is a plane, true to scale along the parallel through the middle of its frame and along every meridian
 * (an equirectangular map with that standard parallel). Between such a map and the atlas the transform is therefore still
 * affine, and is the ordinary `ContinuityTransform`, with the World's width measured along that parallel
 * (`worldLinkKm`): a Continent keeps its kilometres wherever it lies and takes up more of the atlas' width the nearer a
 * pole it is. It is never stretched to fit normalized World coordinates.
 *
 * The seam and the poles are not geography. The atlas does not wrap: no land lies on its left or right edge, so nothing
 * straddles the seam and nothing is drawn twice. The poles are lines here, not points, so no land lies beyond
 * `WORLD_POLAR_LIMIT`, and a Continent's frame is centred no farther from the equator than `WORLD_PLACEMENT_LATITUDE`,
 * where the plane it is drawn on still means something. Both are checked at the load boundary and at placement.
 * Pure: no document, no storage, no view. */
export const WORLD_ASPECT = 2;
/** Latitude, in degrees, beyond which a World has no land: generation stays within the first, validation refuses beyond the second. */
export const WORLD_POLAR_LAND = 76, WORLD_POLAR_LIMIT = 80;
/** World cold transition reaches existing high-latitude land without moving coasts. */
export const WORLD_CLIMATE_LATITUDE = 70;
/** The farthest from the equator the middle of a Continent's frame may lie. */
export const WORLD_PLACEMENT_LATITUDE = 72;
const RADIANS = Math.PI / 180;
export const worldLatitude = (y: number): number => 90 - 180 * y;
export const worldLongitude = (x: number): number => 360 * x - 180;
/** The length of a parallel as a share of the equator's. */
export const parallelScale = (latitude: number): number => Math.cos(latitude * RADIANS);
/** The latitude of the middle of a frame whose top edge lies `originYKm` south of the north pole. */
export function frameLatitude(extent: readonly [number, number], originYKm: number, heightKm: number): number { return worldLatitude((originYKm + heightKm / 2) / extent[1]); }
/** The World's extent as a child frame at that place measures it: its width along the frame's middle parallel, and its
 * whole height. This is the `parentKm` of every continuity transform between a World and a Continent. */
export function worldLinkKm(extent: readonly [number, number], originYKm: number, heightKm: number): [number, number] {
	return [extent[0] * parallelScale(frameLatitude(extent, originYKm, heightKm)), extent[1]];
}
/** The size a frame of `childKm` has on the atlas, in atlas kilometres (the equator's): wider than its own width by the
 * stretch of its middle parallel, and exactly as high. */
export function worldFrameKm(extent: readonly [number, number], childKm: readonly [number, number], originYKm: number): [number, number] {
	return [childKm[0] / parallelScale(frameLatitude(extent, originYKm, childKm[1])), childKm[1]];
}
/** Great-circle angle between two atlas points, in radians. The seam is no barrier to a distance. */
export function worldArc(a: Readonly<MapPoint>, b: Readonly<MapPoint>): number {
	const latA = worldLatitude(a[1]) * RADIANS, latB = worldLatitude(b[1]) * RADIANS, h = Math.sin((latB - latA) / 2) ** 2 + Math.cos(latA) * Math.cos(latB) * Math.sin((b[0] - a[0]) * Math.PI) ** 2;
	return 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}
/** Great-circle distance in kilometres on a World of this extent. */
export function worldDistanceKm(extent: { widthKm: number; heightKm: number }, a: Readonly<MapPoint>, b: Readonly<MapPoint>): number { return worldArc(a, b) * extent.widthKm / (2 * Math.PI); }
/** The true area, in square kilometres, of outlines on a World's atlas: every strip of the atlas counts by the length of its parallel. */
export function worldAreaKm2(extent: { widthKm: number; heightKm: number }, polygons: readonly { outer: readonly MapPoint[]; holes: readonly (readonly MapPoint[])[] }[]): number {
	// Green's theorem with the parallel's scale, cos(latitude) = sin(πy): the area inside a ring is the integral of x·sin(πy) dy round it,
	// which each straight edge gives exactly.
	const ring = (points: readonly MapPoint[]) => Math.abs(points.reduce((sum, p, i) => {
		const q = points[(i + 1) % points.length]!, dx = q[0] - p[0], dy = q[1] - p[1], a = Math.PI * p[1], b = Math.PI * dy; if (Math.abs(b) < 1e-12) return sum;
		return sum + dy * (p[0] * (Math.cos(a) - Math.cos(a + b)) / b + dx * ((Math.sin(a + b) - Math.sin(a)) / (b * b) - Math.cos(a + b) / b));
	}, 0));
	return polygons.reduce((sum, part) => sum + ring(part.outer) - part.holes.reduce((inner, hole) => inner + ring(hole), 0), 0) * extent.widthKm * extent.heightKm;
}
/** Why a frame cannot lie at this place of a World, or null: its middle too near a pole, or the land it holds (between
 * `landY`, in the frame's own unit height) beyond the latitude a World has land at. */
export function polarIssue(extent: readonly [number, number], originYKm: number, heightKm: number, landY: readonly [number, number] = [0, 1]): 'centre' | 'land' | null {
	if (Math.abs(frameLatitude(extent, originYKm, heightKm)) > WORLD_PLACEMENT_LATITUDE) return 'centre';
	const north = worldLatitude((originYKm + landY[0] * heightKm) / extent[1]), south = worldLatitude((originYKm + landY[1] * heightKm) / extent[1]);
	return north > WORLD_POLAR_LIMIT || south < -WORLD_POLAR_LIMIT ? 'land' : null;
}
