import { forestCartographySupported, type MapDocument, type MapObject, type MapPoint } from '../maps-model';
import { CONTINUED_AREA as CONTINUED, NATURAL_AREA, areaCells, areaRole, areasCurrent, areasLayer, edgeNeighbours, generatedFeature, releaseArea, setAreaCells } from './maps-v2-areas';
import { contractOf, sharedAreaIds, toParent, type ChildArea, type InheritedAnchor } from './maps-continuity';
import { parentSpacing } from './maps-v2-courses';
import { components } from './maps-v2-fields';
import { greatRivers } from './maps-forest';
import { featureLabels, signedArea, type PolygonArea } from './maps-v2-mesh';
import { patchTransform } from './maps-v2-patches';
import { REGION_V2_TERRAIN } from './maps-v2-taxonomy';
import type { LocationGround } from './maps-v2-locations';

/** Forests, ranges and other natural areas across scales (link contract 2): those a parent hands to its child, and those of a child that existed first,
 * which go on in its parent. Both are ordinary generated semantic areas, made with the map's own before it adds any, and they count towards its target.
 *
 * What is handed over is where such an area lies. Its edge is the receiving map's own: it follows that map's cover, so a forest ends where its trees end. */

/** The height at and above which connected ground is named as a mountain area (`maps-mountain.ts`). */
const HIGH = .46;
const HANDED = 'inherited-';
const handedAreas = (doc: MapDocument): InheritedAnchor[] => (doc.generator.v2?.inherited?.anchors ?? []).filter(anchor => anchor.ref.type === NATURAL_AREA && anchor.geometry.shape === 'area');
/** Whether any area of this map comes from another one, so the ground is read for them only then. */
export const receivesAreas = (doc: MapDocument): boolean => handedAreas(doc).length > 0 || !!doc.generator.v2?.protected?.some(block => block.areas?.length);
/** What a range is called on this map: a Continent and a World only name one, a Country and a Region draw it. */
const named = (doc: MapDocument, feature: string): string => feature === 'range' || feature === 'mountain' ? forestCartographySupported(doc) ? 'mountain' : 'range' : feature;
/** Whether a cell shows what an area of this kind stands for. */
function shows(g: LocationGround, feature: string): (cell: number) => boolean {
	const family = (i: number) => REGION_V2_TERRAIN[g.labels[i]!]?.family ?? '';
	return feature === 'forest' ? i => family(i) === 'forest' : feature === 'mountain' || feature === 'range' ? i => g.heights[i]! >= HIGH || family(i) === 'mountain'
		: feature === 'desert' ? i => ['desert', 'salt-flat', 'badlands'].includes(g.labels[i]!) : feature === 'wetland' ? i => family(i) === 'wetland' : () => true;
}
const dryLand = (g: LocationGround): boolean[] => { const lake = new Set(g.lakes.flat()); return g.mask.map((v, i) => v > 0 && !g.outside?.has(i) && !lake.has(i)); };
const cellsWithin = (g: LocationGround, polygons: PolygonArea[]): boolean[] => featureLabels(g.mesh, [{ id: 'area', kind: 'in', geometry: { type: 'multipolygon', polygons } }]).map(label => label === 'in');
/** The cells of `among` that an area covers to a good part, read at the middle of each and halfway to its corners: a long narrow forest can miss every middle. */
function cellsCovered(g: LocationGround, polygons: PolygonArea[], among: readonly number[]): number[] {
	const marks = among.map((i): MapPoint[] => { const [x, y] = g.mesh.sites[i]!; return [[x, y], ...g.mesh.cells[i]!.map(([a, b]): MapPoint => [x + (a - x) * .6, y + (b - y) * .6])]; }), labels = featureLabels(g.mesh, [{ id: 'area', kind: 'in', geometry: { type: 'multipolygon', polygons } }], marks.flat()); let at = 0;
	return among.filter((_, k) => { const own = labels.slice(at, at += marks[k]!.length); return own.filter(Boolean).length >= own.length * COVERED; });
}
const COVERED = .4;
/** Makes the area, or its largest connected part where the whole would touch itself at a corner. */
function make(doc: MapDocument, g: LocationGround, id: string, cells: number[], feature: string | undefined, importance: number, name?: string, kind = 'natural-feature'): boolean {
	if (!cells.length || doc.objects.some(object => object.id === id)) return false; const member = new Set(cells), parts = components(edgeNeighbours(g.mesh), g.mask.map((_, i) => member.has(i) ? 'in' : '')).sort((a, b) => b.length - a.length);
	for (const list of [cells, parts[0]!]) try { setAreaCells(doc, { objectId: id, cells: [...list].sort((a, b) => a - b), create: { role: 'semantic', kind } }); } catch { continue; }
	const object = doc.objects.find(item => item.id === id); if (!object) return false;
	Object.assign(object, { origin: 'generated', placementState: 'generated', importance, ...(feature ? { feature } : {}), ...(name ? { name } : {}) }); return true;
}
/** The natural areas this map was handed, on its own cells. One it already has stays as it is. Returns how many were made. */
export function placeHandedAreas(doc: MapDocument, g: LocationGround): number {
	const list = handedAreas(doc); if (!list.length || !areasCurrent(doc)) return 0;
	const dry = dryLand(g), bank = greatRivers(doc), near = edgeNeighbours(g.mesh), reach = Math.max(1, Math.round(parentSpacing(doc.generator.v2!.inherited!, g.aspect) / Math.sqrt(g.aspect / g.mask.length) * .5)); let made = 0;
	for (const anchor of list) {
		if (anchor.geometry.shape !== 'area') continue; const feature = typeof anchor.attributes?.feature === 'string' ? named(doc, anchor.attributes.feature) : undefined, drawn = !!anchor.attributes?.drawn, fits = shows(g, feature ?? ''), forest = feature === 'forest', within = cellsWithin(g, anchor.geometry.polygons);
		// A forest ends on the bank of a great river: it is drawn over the ground and would hide it.
		const whole = new Set(within.flatMap((v, i) => v && dry[i] && !(forest && bank.has(i)) ? [i] : [])), kept = new Set(whole);
		// What the author drew keeps its shape. The edge of any other area gives way for half a cell of the parent, to where this map shows such ground. A clearing inside it stays part of it. A range gives way all the way: no mountains are drawn where this map has none.
		const range = feature === 'mountain' || feature === 'range'; for (let round = 0; round < (drawn ? 0 : range ? whole.size : reach); round++) { const gone = [...kept].filter(i => !fits(i) && near[i]!.some(j => !kept.has(j))); if (!gone.length) break; for (const i of gone) kept.delete(i); }
		// Loose crumbs of an edge are no part of a forest.
		for (const part of components(near, g.mask.map((_, i) => kept.has(i) ? 'in' : ''))) if (part.length < 3 && part.length < kept.size) for (const i of part) kept.delete(i);
		// Where this map shows hardly any such cover there, the parent still does: any other area keeps its place.
		const cells = range || kept.size * 3 >= whole.size ? [...kept] : [...whole];
		if (make(doc, g, `${HANDED}${anchor.ref.source.featureId}`, cells, feature, Number(anchor.attributes?.importance ?? 3), typeof anchor.attributes?.name === 'string' ? anchor.attributes.name : undefined, typeof anchor.attributes?.kind === 'string' ? anchor.attributes.kind : undefined)) made++;
	}
	return made;
}
/** The cells of areas that came from another map. A map's own areas of the same kind keep clear of them, so no ground is drawn twice. While its mesh stands they also keep off the ground its linked child
 * maps share, which holds every area those were handed: a new one there would put them up for review. */
export function givenAreaCells(doc: MapDocument, sameMesh = false): Set<number> {
	const shared = sameMesh ? sharedAreaIds(doc).flatMap(id => areaCells(doc, id) ?? []) : [], ids = new Set(handedAreas(doc).map(anchor => `${HANDED}${anchor.ref.source.featureId}`)); return new Set([...shared, ...(areasLayer(doc)?.areas.semantic ?? []).filter(area => ids.has(area.objectId) || area.objectId.startsWith(CONTINUED)).flatMap(area => area.cells)]);
}
/** Gives a generated area other cells and nothing else: it stays as generated as it was. Its largest part where the whole would touch itself at a corner; without a cell it goes. */
export function reshapeGenerated(doc: MapDocument, g: LocationGround, id: string, cells: readonly number[]): void {
	const object = doc.objects.find(item => item.id === id); if (!object) return; if (!cells.length) { releaseArea(doc, id, true); return; }
	const { origin, placementState } = object, member = new Set(cells), parts = components(edgeNeighbours(g.mesh), g.mask.map((_, i) => member.has(i) ? 'in' : '')).sort((a, b) => b.length - a.length);
	for (const list of [cells, parts[0]!]) try { setAreaCells(doc, { objectId: id, cells: [...list].sort((a, b) => a - b) }); break; } catch { /* The next smaller shape. */ }
	Object.assign(doc.objects.find(item => item.id === id)!, { origin, placementState });
}
/** Takes the handed areas as the parent has them now, on a map that is not generated again. An area someone has kept, named or linked is theirs.
 * A parent that was made around this map shows its forests and ranges as areas of its own. Handed back, such an area is the one this map already has: that one
 * stays as it is, and grows only over `gained` ground. Once the parent changes it, the parent's is taken. */
export function renewHandedAreas(doc: MapDocument, before: readonly InheritedAnchor[], g: LocationGround, gained?: ReadonlySet<number>): void {
	const now = new Map(handedAreas(doc).map(anchor => [`${HANDED}${anchor.ref.source.featureId}`, anchor.ref.hash])); if (!areasCurrent(doc)) return;
	for (const anchor of before) { const id = `${HANDED}${anchor.ref.source.featureId}`; if (anchor.ref.type === NATURAL_AREA && now.get(id) !== anchor.ref.hash && generatedFeature(doc, id)) releaseArea(doc, id, true); }
	placeHandedAreas(doc, g); const mine = `${CONTINUED}${doc.mapId}-`;
	for (const anchor of handedAreas(doc)) { const source = anchor.ref.source.featureId ?? '', id = `${HANDED}${source}`, own = source.slice(mine.length); if (!source.startsWith(mine) || areaRole(doc, own) !== 'semantic' || !generatedFeature(doc, id)) continue;
		const was = before.find(item => item.ref.id === anchor.ref.id); if (was && !gained && was.ref.hash !== anchor.ref.hash) continue;
		const held = areaCells(doc, own) ?? [], more = (areaCells(doc, id) ?? []).filter(i => gained?.has(i) && !held.includes(i)); releaseArea(doc, id, true); if (more.length && generatedFeature(doc, own)) reshapeGenerated(doc, g, own, [...held, ...more]); }
	// A forest of this map's own that the new one covers would be drawn twice.
	const given = givenAreaCells(doc); for (const { objectId, cells } of [...areasLayer(doc)?.areas.semantic ?? []]) { const object = doc.objects.find(item => item.id === objectId);
		if (!objectId.startsWith(HANDED) && (object?.feature === 'forest' || object?.feature === 'mountain') && generatedFeature(doc, objectId) && cells.filter(i => given.has(i)).length * 3 > cells.length) releaseArea(doc, objectId, true); }
}

/** Of the child's map, at least: smaller ones are its own detail whatever its parent is. */
const LARGE = .003;
/** What a child map shows of its forests and ranges. Only a Country draws the forests of its Regions. */
export function childAreas(child: MapDocument, target: string): ChildArea[] {
	if (!areasCurrent(child)) return [];
	return child.objects.flatMap((object: MapObject): ChildArea[] => { const g = object.geometry, feature = object.feature === 'forest' && target === 'country' ? 'forest' as const : object.feature === 'mountain' ? 'mountain' as const : null;
		if (!feature || object.kind !== 'natural-feature' || g?.type !== 'multipolygon' || areaRole(child, object.id) !== 'semantic') return [];
		const size = g.polygons.reduce((sum, area) => sum + Math.abs(signedArea(area.outer)) - area.holes.reduce((hole, ring) => hole + Math.abs(signedArea(ring)), 0), 0);
		return size >= LARGE ? [{ id: object.id, feature, polygons: structuredClone(g.polygons) }] : []; });
}
/** Cells a forest or range of a child needs on its parent to be shown there. Fewer are the child's own detail. */
const SHOWN = 2;
/** The large forests and ranges of the children this map was generated around, each with what goes on outside as one area. Returns how many were made. */
export function continueChildAreas(doc: MapDocument, g: LocationGround): number {
	const blocks = (doc.generator.v2?.protected ?? []).filter(block => contractOf(block) >= 2 && block.areas?.length); if (!blocks.length || !areasCurrent(doc)) return 0;
	const dry = dryLand(g), near = edgeNeighbours(g.mesh), recipe = doc.generator.v2!.recipe, land = dry.filter(Boolean).length, taken = givenAreaCells(doc); let made = 0;
	for (const block of blocks) {
		const t = patchTransform(recipe, block), own = new Set(areaCells(doc, block.objectId) ?? []);
		for (const item of block.areas!) {
			const feature = named(doc, item.feature), fits = shows(g, feature), polygons = item.polygons.map(area => ({ outer: area.outer.map(p => toParent(t, p)), holes: area.holes.map(hole => hole.map(p => toParent(t, p))) }));
			const start = cellsCovered(g, polygons, [...own].filter(i => dry[i] && fits(i) && !taken.has(i))); if (start.length < SHOWN) continue;
			// It leaves the child where its ground goes on, about as far as it is wide. A Country names a whole range, as it does its own.
			const far = item.feature === 'mountain' && forestCartographySupported(doc) ? Infinity : 1 + Math.round(Math.sqrt(start.length)), cells = new Set(start); let edge = start;
			for (let hop = 0; hop < far && edge.length; hop++) { const next: number[] = []; for (const i of edge) for (const j of near[i]!) if (!cells.has(j) && !own.has(j) && dry[j] && fits(j) && !taken.has(j)) { cells.add(j); next.push(j); } edge = next; }
			if (!make(doc, g, `${CONTINUED}${block.childMapId}-${item.id}`, [...cells], feature, cells.size >= land * .1 ? 1 : cells.size >= land * .04 ? 2 : 3)) continue;
			made++; for (const i of cells) taken.add(i);
		}
	}
	return made;
}
