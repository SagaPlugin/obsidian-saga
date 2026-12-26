import { mountainCartographySupported, type MapDocument, type MapObject } from '../maps-model';
import { areaRole, areasCurrent, areasLayer, setAreaCells } from './maps-v2-areas';
import { setIllustratedFeature } from './maps-forest';
import { components } from './maps-v2-fields';
import { hash } from '../maps-primitives';
import { signedArea } from './maps-v2-mesh';
import { semanticResolution } from './maps-v2-recipe';
import { REGION_V2_TERRAIN } from './maps-v2-taxonomy';
import type { LocationGround } from './maps-v2-locations';

/** Accepted high ground: the height at and above which Region and Country name a connected mass as a Mountain area
 * (Country's former generic range masses used the same rule). */
export const MOUNTAIN_HEIGHT = .46;

/** Mountain is an existing Natural feature classification, never a Lore Kind or another geometry store. */
export const isMountainArea = (doc: MapDocument, object: MapObject): boolean => mountainCartographySupported(doc)
	&& object.kind === 'natural-feature' && object.feature === 'mountain' && object.geometry?.type === 'multipolygon' && areaRole(doc, object.id) === 'semantic';

/** Deliberate classification only: preserve identity, exact footprint, bindings and protection. */
export function setMountainArea(doc: MapDocument, objectId: string, mountain: boolean): void { setIllustratedFeature(doc, objectId, 'mountain', mountain); }

export interface MountainFeature { feature: 'mountain'; cells: number[]; /** Normalized physical-frame area. */ area: number; }
/** The connected masses of accepted high ground or mountain-class terrain on this map's own dry land, largest first. A mass smaller than the
 * map's semantic significance threshold stays unnamed. Reads accepted heights only; invents no terrain. */
export function mountainFeatures(doc: MapDocument, g: LocationGround, limit: number, /** Ground of areas that came from another map, which is named already. */ given: ReadonlySet<number> = new Set()): MountainFeature[] {
	if (!mountainCartographySupported(doc) || limit <= 0) return [];
	const lake = new Set(g.lakes.flat()), size = g.mesh.cells.map(cell => Math.abs(signedArea(cell)));
	const land = g.mask.map((v, i) => v > 0 && !g.outside?.has(i) && !lake.has(i));
	const total = land.reduce((sum, v, i) => sum + (v ? size[i]! : 0), 0), minimum = total * .02 * (1 + semanticResolution(doc.generator.v2!.recipe).coarse);
	return components(g.mesh.neighbours, land.map((v, i) => v && !given.has(i) && (g.heights[i]! >= MOUNTAIN_HEIGHT || REGION_V2_TERRAIN[g.labels[i]!]?.family === 'mountain') ? 'mountain' : ''))
		.map(cells => ({ feature: 'mountain' as const, cells: cells.sort((a, b) => a - b), area: cells.reduce((sum, i) => sum + size[i]!, 0) }))
		.filter(mass => mass.area >= minimum && mass.area > 0).sort((a, b) => b.area - a.area || a.cells[0]! - b.cells[0]!).slice(0, limit);
}

/** Region's generated Mountain areas, through the ordinary guarded cell authoring path. Masses the author already
 * holds as Mountain stay theirs; invalid corner-touching outlines are omitted. They do not consume the point target. */
export function generateMountainAreas(doc: MapDocument, g: LocationGround, key: string, limit: number, given?: ReadonlySet<number>): number {
	if (!areasCurrent(doc)) return 0;
	const held = new Set((areasLayer(doc)?.areas.semantic ?? []).filter(area => doc.objects.find(o => o.id === area.objectId)?.feature === 'mountain').flatMap(area => area.cells));
	const total = g.mask.reduce((sum, v, i) => sum + (v > 0 ? Math.abs(signedArea(g.mesh.cells[i]!)) : 0), 0) || 1;
	let made = 0;
	for (const feature of mountainFeatures(doc, g, limit, given)) {
		if (feature.cells.filter(i => held.has(i)).length * 2 > feature.cells.length) continue;
		const base = `generated-mountain-${hash(key).toString(16)}-${feature.cells[0]}`; let id = base;
		for (let suffix = 1; doc.objects.some(o => o.id === id); suffix++) id = `${base}-${suffix}`;
		try { setAreaCells(doc, { objectId: id, cells: feature.cells, create: { role: 'semantic', kind: 'natural-feature', feature: 'mountain' } }); } catch { continue; }
		const share = feature.area / total;
		Object.assign(doc.objects.find(o => o.id === id)!, { origin: 'generated', placementState: 'generated', importance: share >= .1 ? doc.scale === 'country' ? 1 : 2 : 3 }); made++;
	}
	return made;
}
