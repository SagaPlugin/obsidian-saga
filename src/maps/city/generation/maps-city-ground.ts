import { urbanBlocks, urbanPoint, type UrbanGeometryV3 } from '../maps-city';
import { signedArea } from '../../landscape/maps-v2-mesh';
import type { MapPoint } from '../../maps-model';

/** Presentation only: complete occupied plots and public reservations, clipped by the accepted structural footprint.
 * All rings wind alike, so nonzero fill merges overlaps without polygon clipping or an additional persistent geometry.
 * The verges beside ways and walls are strokes of their own courses (`structure-verge`), which join at every corner. */
export function* cityGroundSteps(urban: UrbanGeometryV3): Generator<void, { path: string; clipShape: string }> {
	const at = (p: MapPoint) => `${Number(p[0].toFixed(6))},${Number(p[1].toFixed(6))}`;
	const ring = (points: MapPoint[]) => `M${(signedArea(points) < 0 ? [...points].reverse() : points).map(at).join('L')}Z`;
	const clipShape = urban.builtUp.map(a => [a.outer, ...a.holes].map(r => `M${r.map(at).join('L')}Z`).join('')).join('');
	let path = '';
	const plots = [...urbanBlocks(urban).rings, ...urban.spaces.map(s => s.nodes), ...urban.institutions.map(s => s.nodes)];
	for (let i = 0; i < plots.length; i++) { path += ring(plots[i]!.map(n => urbanPoint(urban, n))); if (i % 128 === 0) yield; }
	return { path, clipShape };
}
