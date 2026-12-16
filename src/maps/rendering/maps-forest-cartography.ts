import { forestCartographySupported, type MapDocument, type MapPoint } from '../maps-model';
import { edgeNeighbours } from '../landscape/maps-v2-areas';
import { components, fbm } from '../landscape/maps-v2-fields';
import { inside, signedArea } from '../landscape/maps-v2-mesh';
import { cartographyFootprint } from './maps-cartography-footprint';
import { hash, random } from '../maps-primitives';
import type { PhysicalPath } from './maps-render-model';
import { REGION_V2_TERRAIN } from '../landscape/maps-v2-taxonomy';

export interface ForestSignal { moisture: number; temperature: number; vegetation: number; slope: number; kind: string; }
/** One union, one candidate lattice, at most nine compound paint paths. No per-area or per-tree
 * nodes/store. Exact accepted rings (including holes) clip even shadows and raised crowns.
 * The existing presentation cache owns these paths; hidden/off consumers never call this. */
export function forestCartographyPaths(doc: MapDocument, detail: boolean, signals: () => ((p: MapPoint) => ForestSignal | null) | null): PhysicalPath[] {
	if (!forestCartographySupported(doc)) return [];
	const extent = doc.generator.v2!.recipe.extent, extentMax = Math.max(extent.widthKm, extent.heightKm), regional = doc.scale === 'region';
	// Symbolic stands, not literal tree dimensions. Kilometres set the lower detail limit;
	// the bounded screen-independent lattice generalizes large maps and fit views.
	const spacing = Math.max(regional ? .7 : 4.5, extentMax / 130);
	// A physical-distance disk encloses the entire crown, trunk and shadow, including every Bezier control point.
	const footprint = cartographyFootprint(doc, 'forest', () => spacing * 2);
	if (!footprint) return [];
	const { mesh, cells, polygons, clipShape, locator, inFootprint: inForest, clearance } = footprint, current = footprint.current;
	const number = (v: number) => String(Math.round(v * 1e7) / 1e7), ring = (points: readonly MapPoint[]) => `M${points.map(p => `${number(p[0])},${number(p[1])}`).join('L')}Z`;
	const nx = Math.max(1, Math.floor(extent.widthKm / spacing)), ny = Math.max(1, Math.floor(extent.heightKm / spacing));
	const sample = signals();
	const glades = fbm(`${doc.generator.seed}:forest-cartography-glades`, 3, 8), pieces: string[][] = Array.from({ length: 9 }, () => []);
	const painted = new Set<number>(), paintedPoints: MapPoint[] = [];
	const draw = (p: MapPoint, rng: () => number, forcedRadius?: number) => {
		const s = sample?.(p), kind = s?.kind, openness = kind === 'woodland' || kind === 'tropical-seasonal-forest' ? .18 : 0;
		const forestGround = !s || REGION_V2_TERRAIN[s.kind]?.family === 'forest';
		const dense = forestGround && kind !== 'woodland' && kind !== 'tropical-seasonal-forest';
		const density = (dense ? 1.08 : forestGround ? .9 : .24) + (s ? (s.vegetation - .5) * .12 + (s.moisture - .5) * .1 - Math.min(.15, s.slope * .025) : 0) + glades(p[0] * extent.widthKm / extent.heightKm, p[1]) * (forestGround ? .45 : .12) - openness;
		if (forcedRadius === undefined && rng() > density) return;
		// Closed forest overlaps crowns on the same bounded lattice; open terrain keeps
		// its accepted sparse distribution. No extra candidates, nodes or zoom tier.
		const desired = forcedRadius ?? spacing * (dense ? .8 + rng() * .25 : .43 + rng() * .28);
		const r = Math.min(desired, (clearance(p, desired * 1.9) - extentMax * 1e-7) / 1.9);
		if (r <= extentMax * 1e-6 || !inForest(p)) return;
		const tall = kind === 'taiga' || kind === 'conifer-forest';
		const tropical = kind === 'tropical-rainforest' || kind === 'tropical-forest', humid = kind === 'temperate-rainforest', seasonal = kind === 'tropical-seasonal-forest';
		const savanna = kind === 'savanna', scrub = kind === 'scrubland' || kind === 'steppe';
		if (locator) painted.add(locator.at(p)); else paintedPoints.push(p);
		const q = (dx: number, dy: number): MapPoint => [p[0] + dx * r / extent.widthKm, p[1] + dy * r / extent.heightKm];
		const ellipse = (cx: number, cy: number, rx: number, ry: number, count = 6) => {
			const points = Array.from({ length: count }, (_, k) => { const angle = k * Math.PI * 2 / count, swell = .85 + rng() * .3; return q(cx + Math.cos(angle) * rx * swell, cy + Math.sin(angle) * ry * swell); });
			const midpoint = (a: MapPoint, b: MapPoint) => `${number((a[0] + b[0]) / 2)},${number((a[1] + b[1]) / 2)}`;
			return `M${midpoint(points[count - 1]!, points[0]!)}${points.map((a, i) => `Q${number(a[0])},${number(a[1])} ${midpoint(a, points[(i + 1) % count]!)}`).join('')}Z`;
		};
		pieces[0]!.push(ellipse(.12, .18, 1.05, .65));
		// Reach just below each crown profile. Later crown paint naturally conceals
		// trunks inside closed canopy, while exposed trees retain a short visible stem.
		const trunkEnd = tropical ? .96 : humid ? .8 : tall ? .7 : savanna ? .4 : scrub ? .48 : seasonal ? .58 : .72;
		pieces[1]!.push(ring([q(-.055, .05), q(.06, .02), q(.07, trunkEnd), q(-.05, trunkEnd)]));
		const color = 2 + Math.floor(rng() * 3), lean = (rng() - .5) * .4;
		if (tall) {
			pieces[color]!.push(ring([q(lean, -1.8), q(-.4, -.85), q(-.25, -.9), q(-.82, -.12), q(-.5, -.24), q(-1, .5), q(.25, .62), q(.95, .35), q(.5, -.3), q(.65, -.2), q(.25, -.95), q(.34, -.83)]));
			pieces[5]!.push(ring([q(lean, -1.65), q(-.25, -.78), q(-.13, -.88), q(-.63, .12), q(-.27, .04), q(-.67, .4), q(-.1, .25)]));
		} else {
			// Uneven overlapping lobes give broadleaf crowns a soft raised silhouette without
			// blur, repeated stamps or a costly SVG filter. Highlights remain muted green.
			// Rainforest has broad, overlapping umbrella tiers; temperate wet forest has
			// upright, smaller crowns; seasonal woods have a flatter, open branching crown.
			const lobes = tropical ? 7 : humid ? 5 : seasonal || savanna ? 3 : scrub ? 3 : 4;
			const wide = tropical ? 1.12 : savanna ? 1.25 : scrub ? .62 : seasonal ? 1.08 : humid ? .8 : 1;
			const height = tropical ? 1 : savanna ? .42 : scrub ? .6 : seasonal ? .7 : humid ? 1.15 : 1.05;
			pieces[color]!.push(ellipse(0, -.12, wide, height * .78));
			for (let lobe = 0; lobe < lobes; lobe++) {
				const angle = lobe * Math.PI * 2 / lobes + rng() * .6, cx = Math.cos(angle) * .5 * wide, cy = Math.sin(angle) * .38 * height - .29, radius = .38 + rng() * .18;
				if (tropical) {
					// Radiating, pointed crown fans break the rounded broadleaf silhouette.
					const leaf = (length: number, breadth: number, offset: number) => {
						const points = [[0, 0], [.42, -breadth], [length, 0], [.48, breadth]].map(([u, v]) => q(cx + Math.cos(angle) * u! - Math.sin(angle) * v! - offset, cy + Math.sin(angle) * u! + Math.cos(angle) * v! - offset));
						const at = (i: number) => points[i]!.map(number).join(',');
						return `M${at(0)}Q${at(1)} ${at(2)}Q${at(3)} ${at(0)}Z`;
					};
					pieces[color]!.push(leaf(.72, .28, 0));
					if (!dense) pieces[5 + (lobe % 3)]!.push(leaf(.53, .15, .035));
				} else {
					pieces[color]!.push(ellipse(cx, cy, radius * wide, radius * height));
					const highlight = ellipse(cx - .1, cy - .13, radius * wide * .73, radius * height * .6);
					if (!dense) pieces[5 + (lobe % 3)]!.push(highlight);
				}
			}
			// Broken, overlapping foliage clusters retain dark channels inside each crown.
			// Light is concentrated upper-left, rather than one flat disc or equally bright
			// isolated dots. All detail stays grouped inside the existing crown silhouette.
			if (dense) for (const [j, [x, y]] of [[-.34, -.47], [.22, -.42], [-.29, .02], [.27, .03]].entries()) {
				const cx = (x! + (rng() - .5) * .12) * wide, cy = (y! + (rng() - .5) * .1) * height;
				const radius = .24 + rng() * .08, ink = j < 2 ? 5 : 7;
				pieces[ink]!.push(ellipse(cx, cy, radius * wide, radius * height, 5));
				pieces[ink]!.push(ellipse(cx + .12 * wide, cy - .09 * height, radius * wide * .78, radius * height * .72, 5));
				if (j < 2) pieces[6]!.push(ellipse(cx - .05 * wide, cy - .08 * height, radius * wide * .48, radius * height * .35, 5));
			}
		}
		// Only small light flecks change with detail; random consumption and all major
		// geometry remain identical on both sides of the zoom threshold.
		if (rng() < .5) { const fleck = ellipse(-.3, -.65, .2, .12); if (detail) pieces[8]!.push(fleck); }
	};
	for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
		const rng = random(String(hash(`${doc.generator.seed}:forest-canopy:${x}:${y}`))), p: MapPoint = [(x + .04 + rng() * .92) / nx, (y + .04 + rng() * .92) / ny];
		if (inForest(p)) draw(p, rng);
	}
	// A deliberately tiny Forest still receives artwork below the lattice's spacing. One
	// shared occupied-cell set prevents identical overlapping areas adding another crown.
	if (current && locator) for (const part of components(edgeNeighbours(mesh), mesh.sites.map((_, i) => cells.has(i) ? 'forest' : ''))) {
		if (part.some(i => painted.has(i))) continue;
		const i = part[0]!, p = mesh.sites[i]!;
		draw(p, random(`${doc.generator.seed}:forest-small:${i}`), Math.min(spacing * .45, Math.sqrt(Math.abs(signedArea(mesh.cells[i]!)) * extent.widthKm * extent.heightKm) * .32));
	} else for (const polygon of polygons) {
		if (paintedPoints.some(p => inside(p, polygon.outer) && !polygon.holes.some(h => inside(p, h)))) continue;
		// Interior scanline on accepted rings, never old cell indexes on a new mesh.
		const ys = [...new Set(polygon.outer.map(p => p[1]))].sort((a, b) => a - b), y = (ys[Math.floor((ys.length - 1) / 2)]! + ys[Math.floor((ys.length - 1) / 2) + 1]!) / 2, xs: number[] = [];
		for (const ring of [polygon.outer, ...polygon.holes]) ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]!; if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])); });
		xs.sort((a, b) => a - b); let best = -1;
		for (let i = 0; i + 1 < xs.length; i += 2) if (best < 0 || xs[i + 1]! - xs[i]! > xs[best + 1]! - xs[best]!) best = i;
		if (best >= 0) { const p: MapPoint = [(xs[best]! + xs[best + 1]!) / 2, y]; draw(p, random(`${doc.generator.seed}:forest-small:${p.join(',')}`), Math.min(spacing * .45, (xs[best + 1]! - xs[best]!) * extent.widthKm * .3)); }
	}
	return pieces.flatMap((paths, k) => paths.length ? [{ layer: 'cartography', kind: `forest-canopy-${k}`, path: paths.join(''), clipShape }] : []);
}
