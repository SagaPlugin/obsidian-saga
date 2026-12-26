import { forestCartographySupported, type MapDocument, type MapPoint } from '../maps-model';
import { edgeNeighbours } from '../landscape/maps-v2-areas';
import { components, fbm } from '../landscape/maps-v2-fields';
import { inside, signedArea } from '../landscape/maps-v2-mesh';
import { cartographyFootprint } from './maps-cartography-footprint';
import { snowShare } from './maps-climate-cover';
import { hash, random } from '../maps-primitives';
import type { PhysicalPath } from './maps-render-model';
import { REGION_V2_TERRAIN } from '../landscape/maps-v2-taxonomy';

export interface ForestSignal { moisture: number; temperature: number; vegetation: number; slope: number; kind: string; }
/** The greens a crown is painted in, by the ground it stands on. The shapes never depend on them. */
export const CANOPY_GROUNDS = ['', 'cold-', 'wet-', 'dry-'] as const;
const CANOPY_GROUND: Readonly<Record<string, number>> = { 'taiga': 1, 'conifer-forest': 1, 'tundra': 1, 'bog': 1, 'ice-field': 1, 'glacier': 1, 'alpine': 1,
	'temperate-rainforest': 2, 'tropical-rainforest': 2, 'tropical-forest': 2, 'swamp': 2, 'savanna': 3, 'scrubland': 3, 'steppe': 3, 'desert': 3, 'badlands': 3 };
/** One union and one candidate lattice. Trees are painted in rows from the far side to the near one, a few compound paths for each row and kind of
 * ground, so that every crown stands in front of those behind it; the floor, shadows, trunks and snow are one path each. No per-area or per-tree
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
	const number = (v: number) => String(Math.round(v * 1e6) / 1e6), ring = (points: readonly MapPoint[]) => `M${points.map(p => `${number(p[0])},${number(p[1])}`).join('L')}Z`;
	const nx = Math.max(1, Math.floor(extent.widthKm / spacing)), ny = Math.max(1, Math.floor(extent.heightKm / spacing));
	const sample = signals();
	const glades = fbm(`${doc.generator.seed}:forest-cartography-glades`, 3, 8), shadows: string[] = [], trunks: string[] = [], floor: string[] = [], snow: string[] = [];
	// Rows of crowns by the ground they stand on. The first six greens of a ground are two stands of shaded, middle and light leaves, the seventh is the flecks.
	const rows = new Map<number, string[][]>(), row = spacing / extent.heightKm;
	const leaf = (p: MapPoint, slot: number, mark: string) => { const y = Math.floor(p[1] / row); let sheets = rows.get(y); if (!sheets) rows.set(y, sheets = []); (sheets[slot] ??= []).push(mark); };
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
		const r = Math.min(desired, (clearance(p, desired * 1.9) - extentMax * 2e-6) / 1.9);
		if (r <= extentMax * 1e-5 || !inForest(p)) return;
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
		shadows.push(ellipse(.12, .18, 1.05, .65));
		// Reach just below each crown profile. Later crown paint naturally conceals
		// trunks inside closed canopy, while exposed trees retain a short visible stem.
		const trunkEnd = tropical ? .96 : humid ? .8 : tall ? .7 : savanna ? .4 : scrub ? .48 : seasonal ? .58 : .72;
		trunks.push(ring([q(-.055, .05), q(.06, .02), q(.07, trunkEnd), q(-.05, trunkEnd)]));
		const ground = 7 * (CANOPY_GROUND[kind ?? ''] ?? 0), lean = (rng() - .5) * .4;
		// Uneven clumps of leaves: no two crowns are alike and none has one smooth outline.
		const lop = (rng() - .5) * .3, clump = (cx: number, cy: number, rx: number, ry: number) => {
			const points = Array.from({ length: 5 }, (_, k) => { const angle = (k + (rng() - .5) * .7) * Math.PI * 2 / 5, swell = .75 + rng() * .55; return q(cx + lop * (cy < -.3 ? 1 : .3) + Math.cos(angle) * rx * swell, cy + Math.sin(angle) * ry * swell); });
			const middle = (a: MapPoint, b: MapPoint) => `${number((a[0] + b[0]) / 2)},${number((a[1] + b[1]) / 2)}`;
			return `M${middle(points[4]!, points[0]!)}${points.map((a, i) => `Q${number(a[0])},${number(a[1])} ${middle(a, points[(i + 1) % 5]!)}`).join('')}Z`;
		};
		// The two greens of a ground drift through the forest in stands. The floor beneath the crowns ties them to the land around.
		const stand = glades(p[0] * extent.widthKm / extent.heightKm * 1.7 + 9, p[1] * 1.7 + 4) + (rng() - .5) * .5 > 0 ? 3 : 0;
		floor.push(clump(.1 + (rng() - .5) * .5, .32 + (rng() - .5) * .4, 1.1, .85));
		const top = -1.35 - rng() * .4;
		if (tall) {
			const w = .84 + rng() * .28, jag = () => (rng() - .5) * .16, at = (x: number, y: number) => q(x * w + jag(), y + jag());
			leaf(p, ground + stand, ring([q(lean, top), at(-.3, -.85), at(-.22, -.8), at(-.66, -.18), at(-.5, -.2), at(-.92, .5), at(0, .62), at(.9, .46), at(.48, -.2), at(.62, -.2), at(.2, -.82), at(.3, -.88)]));
			leaf(p, ground + stand + 1, ring([q(lean, top + .1), at(-.26, -.82), at(-.55, -.16), at(-.42, -.18), at(-.78, .4), at(-.05, .4), at(.02, -.3)]));
			if (rng() < .6) leaf(p, ground + stand + 2, ring([q(lean - .04, top + .22), at(-.28, -.62), at(-.5, .02), at(-.2, -.2)]));
		} else {
			// Rainforest crowns are broad, wet temperate ones upright, seasonal woods flatter and open, savanna trees spread wide and scrub stays low.
			const sway = .9 + rng() * .22, wide = Math.min(1.3, (tropical ? 1.12 : savanna ? 1.25 : scrub ? .62 : seasonal ? 1.08 : humid ? .84 : 1) * sway), height = (tropical ? 1 : savanna ? .42 : scrub ? .6 : seasonal ? .7 : humid ? 1.12 : 1) * (2 - sway);
			// Dark leaves beneath, lighter ones gathered towards the west, where the light comes from. Few and large in a wet tropical crown.
			const heap = (slot: number, count: number, reachX: number, reachY: number, dx: number, dy: number, size: number) => { for (let l = 0; l < count; l++) { const angle = (l + rng() * .9) * 2.4, far = Math.sqrt((l + .4) / count), z = size * (.7 + rng() * .6); leaf(p, ground + stand + slot, clump((dx + Math.cos(angle) * far * reachX) * wide, (dy + Math.sin(angle) * far * reachY) * height, z * wide, z * .88 * height)); } };
			heap(0, 7, .62, .56, .03, -.16, .37); heap(1, tropical ? 4 : 6, .5, .42, -.07, -.27, tropical ? .36 : .29); heap(2, seasonal || savanna || scrub ? 2 : tropical ? 3 : 4, .48, .36, -.16, -.4, .16);
		}
		// Snow on the upper tiers of a crown, on more trees and lower down them the colder it is. The tree's own lean decides, so no draw is added.
		const share = s ? snowShare(s.temperature) : 0;
		if (share > .3 && lean / .4 + .5 < share * 1.15 - .1) {
			if (tall) {
				snow.push(ring([q(lean, top), q(-.34, -.8), q(-.12, -.98), q(.1, -.8), q(.28, -.78)]));
				if (share > .5) snow.push(ring([q(-.28, -.74), q(-.7, -.1), q(-.42, -.3), q(-.16, -.14), q(.16, -.4), q(.12, -.78)]));
				if (share > .75) snow.push(ring([q(-.52, -.14), q(-.9, .48), q(-.54, .2), q(-.16, .38), q(.12, .08), q(-.1, -.1)]));
			} else snow.push(ring([q(-.6, -.48), q(-.36, -.86), q(0, -1), q(.38, -.84), q(.52, -.6), q(.2, -.7), q(-.08, -.58), q(-.32, -.66)]));
		}
		// Only small light flecks change with detail; random consumption and all major
		// geometry remain identical on both sides of the zoom threshold.
		if (rng() < .5) { const fleck = clump(-.26, tall ? -.5 : -.56, .15, .09); if (detail) leaf(p, ground + 6, fleck); }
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
	// Row by row and, within a row, green by green, so that crowns on two kinds of ground overlap as they do on one.
	const out: PhysicalPath[] = [], emit = (kind: string, marks: readonly string[] | undefined) => { if (marks?.length) out.push({ layer: 'cartography', kind: `forest-canopy-${kind}`, path: marks.join(''), clipShape }); };
	emit('floor', floor); emit('0', shadows); emit('1', trunks);
	for (const [, sheets] of [...rows].sort((a, b) => a[0] - b[0])) for (let slot = 0; slot < 7; slot++) CANOPY_GROUNDS.forEach((name, ground) => emit(`${name}${slot + 2}`, sheets[ground * 7 + slot]));
	emit('snow', snow);
	return out;
}
