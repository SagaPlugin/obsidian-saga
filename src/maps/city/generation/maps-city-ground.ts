import { urbanBlocks, urbanPoint, type UrbanGeometryV3 } from '../maps-city';
import { STREET_WIDTH } from './maps-city-buildings';
import { signedArea } from '../../landscape/maps-v2-mesh';
import type { MapPoint } from '../../maps-model';

/** Presentation only: complete occupied plots/public reservations and modest verges,
 * clipped by the accepted structural footprint. All rings wind alike, so nonzero fill
 * merges overlaps without polygon clipping or an additional persistent geometry. */
export function* cityGroundSteps(urban: UrbanGeometryV3, width: number, height: number): Generator<void, { path: string; clipShape: string }> {
	const at = (p: MapPoint) => `${Number(p[0].toFixed(6))},${Number(p[1].toFixed(6))}`;
	const ring = (points: MapPoint[]) => `M${(signedArea(points) < 0 ? [...points].reverse() : points).map(at).join('L')}Z`;
	const clipShape = urban.builtUp.map(a => [a.outer, ...a.holes].map(r => `M${r.map(at).join('L')}Z`).join('')).join('');
	let path = '';
	const band = (nodes: readonly number[], metres: number, closed = false) => {
		const points = nodes.map(n => urbanPoint(urban, n)); if (closed && points.length) points.push(points[0]!);
		for (let i = 1; i < points.length; i++) {
			const a = points[i - 1]!, b = points[i]!, dx = (b[0] - a[0]) * width, dy = (b[1] - a[1]) * height, length = Math.hypot(dx, dy); if (!length) continue;
			const radius = metres / 1000, nx = -dy / length * radius / width, ny = dx / length * radius / height;
			path += ring([[a[0] + nx, a[1] + ny], [a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny]]);
		}
	};
	const plots = [...urbanBlocks(urban).rings, ...urban.spaces.map(s => s.nodes), ...urban.institutions.map(s => s.nodes)];
	for (let i = 0; i < plots.length; i++) { path += ring(plots[i]!.map(n => urbanPoint(urban, n))); if (i % 128 === 0) yield; }
	for (const [kind, nodes] of Object.entries(urban.ways)) {
		if (kind === 'rural') continue;
		for (let i = 0; i + 1 < nodes.length; i += 2) { band([nodes[i]!, nodes[i + 1]!], kind === 'street' ? 8 : 5); if (i % 128 === 0) yield; }
	}
	for (const street of urban.streets) { band(street.nodes, STREET_WIDTH[street.class] / 2 + 3); yield; }
	for (const wall of urban.walls) { band(wall.nodes, 6, wall.closed); yield; }
	return { path, clipShape };
}
