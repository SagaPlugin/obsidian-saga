import { forestCartographySupported, type MapDocument, type MapObject } from '../maps-model';
import { areaRole, areasCurrent, areasLayer, edgeNeighbours, setAreaCells } from './maps-v2-areas';
import { fbm } from './maps-v2-fields';
import { hash, random } from '../maps-primitives';
import { signedArea } from './maps-v2-mesh';
import { REGION_V2_TERRAIN } from './maps-v2-taxonomy';
import type { LocationGround } from './maps-v2-locations';
import { takesWaters } from './maps-v2-courses';

/** Forest is an existing Natural feature classification, never a Lore Kind or another geometry store. */
export const isForestArea = (doc: MapDocument, object: MapObject): boolean => forestCartographySupported(doc)
	&& object.kind === 'natural-feature' && object.feature === 'forest' && object.geometry?.type === 'multipolygon' && areaRole(doc, object.id) === 'semantic';

/** A Forest or Mountain area: what the Cartography areas visibility choice shows or hides (`cartographyAreasShown`). */
export const isCartographyArea = (doc: MapDocument, object: MapObject): boolean => forestCartographySupported(doc)
	&& object.kind === 'natural-feature' && (object.feature === 'forest' || object.feature === 'mountain') && object.geometry?.type === 'multipolygon' && areaRole(doc, object.id) === 'semantic';

/** The Natural feature classifications that carry their own cartography overlay. */
export type IllustratedFeature = 'forest' | 'mountain';
/** Deliberate classification only: preserve identity, exact footprint, bindings and protection. Turning one
 * illustrated classification off removes only that classification. */
export function setIllustratedFeature(doc: MapDocument, objectId: string, feature: IllustratedFeature, on: boolean): void {
	const object = doc.objects.find(o => o.id === objectId);
	if (!forestCartographySupported(doc) || !object || object.kind !== 'natural-feature' || areaRole(doc, objectId) !== 'semantic' || object.geometry?.type !== 'multipolygon') throw new Error('Choose a Natural feature area on a procedural Region or Country map.');
	if (!areasCurrent(doc) || object.needsAttention) throw new Error('Review or re-fit this area before changing its classification.');
	if (on) object.feature = feature; else if (object.feature === feature) delete object.feature;
}
export function setForestArea(doc: MapDocument, objectId: string, forest: boolean): void { setIllustratedFeature(doc, objectId, 'forest', forest); }

/** Cells of the rivers a linked child was handed by a parent that draws them (link contract 2). A forest ends on their bank: it is drawn over the ground, and would hide the river it crosses. */
export function greatRivers(doc: MapDocument): Set<number> {
	const held = doc.generator.v2?.inherited, r = doc.layers.find(l => l.kind === 'rivers')?.simulation; if (!takesWaters(held) || r?.kind !== 'rivers') return new Set();
	const shown = new Set(held.anchors.filter(anchor => anchor.ref.type === 'river' && anchor.attributes?.class !== 'stream').map(anchor => anchor.ref.id)); return new Set(r.paths.flatMap((path, i) => shown.has(r.lineage?.[i] ?? '') ? path : []));
}
export interface ForestFeature { feature: 'forest'; cells: number[]; /** Normalized physical-frame area, as for other generated masses. */ area: number; }
/** Local ecological hearts, not connected biome unions. Kilometres, resolvable mesh spacing,
 * relief, drainage and accepted cover determine their shapes; well separated hearts leave
 * most continuous forest unnamed. The limit is a ceiling, never a quota. */
export function forestFeatures(doc: MapDocument, g: LocationGround, key: string, limit: number, /** Ground of areas that came from another map: this map's own keep a little off it. */ given: ReadonlySet<number> = new Set()): ForestFeature[] {
	if (!forestCartographySupported(doc) || limit <= 0) return [];
	const extent = doc.generator.v2!.recipe.extent, km2 = extent.widthKm * extent.heightKm, near = edgeNeighbours(g.mesh), lake = new Set(g.lakes.flat());
	const size = g.mesh.cells.map(cell => Math.abs(signedArea(cell))), spacing = Math.sqrt(km2 / size.length);
	const regional = doc.scale === 'region', wavelength = Math.max(regional ? 24 : 110, spacing * 7), patch = fbm(`${key}:forest-hearts`, 3, 1);
	const bank = greatRivers(doc), suitable = g.labels.map((label, i) => g.mask[i]! > 0 && !bank.has(i) && !g.outside?.has(i) && !lake.has(i) && REGION_V2_TERRAIN[label]?.family === 'forest');
	const forestKm2 = size.reduce((sum, a, i) => sum + (suitable[i] ? a * km2 : 0), 0), reachKm = Math.min(regional ? 12 : 50, Math.sqrt(forestKm2) / 8);
	const score = g.mesh.sites.map(([x, y], i) => suitable[i] ? patch(x * extent.widthKm / wavelength, y * extent.heightKm / wavelength)
		+ g.moisture[i]! * .22 - Math.min(.2, g.slope[i]! * .035) + Math.min(.08, g.wetness[i]! * .1) : -Infinity);
	const peaks = score.flatMap((value, i) => value > .13 && near[i]!.every(j => score[j]! < value || score[j] === value && j > i) ? [i] : []).sort((a, b) => score[b]! - score[a]! || a - b);
	const kept = new Set((areasLayer(doc)?.areas.semantic ?? []).filter(area => doc.objects.find(o => o.id === area.objectId)?.feature === 'forest').flatMap(area => area.cells)); for (const i of given) { kept.add(i); for (const j of near[i]!) kept.add(j); }
	const out: ForestFeature[] = [], hearts: { cell: number; radius: number }[] = [];
	const distance = (a: number, b: number) => Math.hypot((g.mesh.sites[a]![0] - g.mesh.sites[b]![0]) * extent.widthKm, (g.mesh.sites[a]![1] - g.mesh.sites[b]![1]) * extent.heightKm);
	for (const heart of peaks) {
		if (out.length >= limit) break;
		const rng = random(`${key}:forest:${heart}`), radius = Math.max(spacing * 1.8, reachKm * (.5 + rng()));
		// A mesh too coarse to describe a local feature must omit it, not label its whole frame.
		if (radius * 5 > Math.min(extent.widthKm, extent.heightKm) || kept.has(heart) || hearts.some(h => distance(heart, h.cell) < (radius + h.radius) * 2)) continue;
		const axis = rng() * Math.PI, ca = Math.cos(axis), sa = Math.sin(axis), stretch = .7 + rng() * .6, cells: number[] = [], seen = new Set([heart]), queue = [heart];
		for (let k = 0; k < queue.length; k++) {
			const i = queue[k]!, p = g.mesh.sites[i]!, seed = g.mesh.sites[heart]!;
			const x = (p[0] - seed[0]) * extent.widthKm, y = (p[1] - seed[1]) * extent.heightKm;
			const reach = Math.hypot((x * ca + y * sa) / stretch, (-x * sa + y * ca) * stretch);
			const edge = radius * (1 + .55 * patch(p[0] * extent.widthKm / (radius * 1.8), p[1] * extent.heightKm / (radius * 1.8))) / (1 + Math.abs(g.heights[i]! - g.heights[heart]!) * 3 + Math.min(.3, g.slope[i]! * .04));
			if (!suitable[i] || kept.has(i) || reach > edge) continue;
			cells.push(i);
			for (const j of near[i]!) if (!seen.has(j)) { seen.add(j); queue.push(j); }
		}
		const area = cells.reduce((sum, i) => sum + size[i]!, 0);
		if (area * km2 < Math.PI * (spacing * 1.5) ** 2) continue;
		out.push({ feature: 'forest', cells: cells.sort((a, b) => a - b), area }); hearts.push({ cell: heart, radius });
		for (const i of cells) kept.add(i);
	}
	return out;
}

/** Uses the ordinary guarded proposal's cell authoring path; invalid corner-touching candidates are omitted. */
export function generateForestAreas(doc: MapDocument, g: LocationGround, key: string, limit: number, given?: ReadonlySet<number>): number {
	if (!areasCurrent(doc)) return 0;
	let made = 0;
	for (const feature of forestFeatures(doc, g, key, limit, given)) {
		const base = `generated-forest-${hash(key).toString(16)}-${feature.cells[0]}`; let id = base;
		for (let suffix = 1; doc.objects.some(o => o.id === id); suffix++) id = `${base}-${suffix}`;
		try { setAreaCells(doc, { objectId: id, cells: feature.cells, create: { role: 'semantic', kind: 'natural-feature', feature: 'forest' } }); } catch { continue; }
		Object.assign(doc.objects.find(o => o.id === id)!, { origin: 'generated', placementState: 'generated', importance: doc.scale === 'country' ? 2 : 3 }); made++;
	}
	return made;
}
