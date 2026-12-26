import { paintAreaPolygons } from '../rendering/maps-area-polygons';
import { forestCartographySupported, type MapAreas, type MapDocument, type MapGeometry, type MapLayer, type MapObject, type MapPoint } from '../maps-model';
import { isImageMap, type ImageMapDocument, type MapRecord } from '../image/maps-image-model';
import { hash, random } from '../maps-primitives';
import { smoothstep } from './maps-v2-fields';
import { inside, meshCorners, signedArea, type PolygonArea, type SimulationMesh } from './maps-v2-mesh';
import { divisionCapacity, divisionCount, v2Dependencies, v2LayerKey, v2AreaGrowthKey } from './maps-v2-recipe';
import { besideGiven, naturalDivisions } from './maps-v2-borders';
import { worldDivisions } from './maps-world-areas';
import { validAreas, polygonsOverlap } from './maps-v2-validation';
import { supportedChildFrame } from './maps-v2-child-frame';

/** Polygon areas of a V2 map. The authority is cell ownership on the hidden mesh (`MapAreas` on the
 * `subdivisions` layer); an area object's MultiPolygon is always the canonical outline of its cells,
 * whether the area was generated or drawn, so both are the same thing to everything downstream.
 *
 * Administrative areas (sub-Regions here, Countries and Regions on later scales) share one ownership
 * array: a cell has one owner or none, so two areas cannot overlap and their common border is a single
 * set of mesh edges. A Region need not be divided completely, an area may consist of several parts
 * (islands, exclaves) and may enclose another. Semantic areas (a forest, a range, a territory) are
 * independent overlays. An object's stable ID is its identity; a title or Lore path never is. */
export type AreaRole = 'administrative' | 'semantic';
/** Object kinds a semantic area may propose for its Location. */
export const SEMANTIC_AREA_KINDS = ['natural-feature', 'site', 'region'] as const;
/** The child kinds an administrative area of this map may be, the first being the default. A Region's and a Country's are
 * Regions. A Continent holds Countries and direct Regions in one ownership array: the kind is a property of the area's
 * object, never a second topology, so a Country and a Region cannot overlap and share one border like any two areas. A
 * World's are Continents. */
export function administrativeKinds(doc: Pick<MapDocument, 'generator'> | ImageMapDocument): readonly string[] { const scale = 'generator' in doc ? doc.generator.v2?.recipe.scale : doc.scale; if (!('generator' in doc) && scale === 'city') return []; return scale === 'world' ? ['continent'] : scale === 'continent' ? ['country', 'region'] : ['region']; }
export const AREA_REFIT = 'Area footprint was drawn on an earlier mesh. Re-fit areas to the current map, or reset placements.';
const NO_GROUND = 'No usable part of the current map lies inside this area’s earlier footprint. Draw it again.';
const REFIT_FIRST = 'Areas were drawn on an earlier mesh. Re-fit areas to the current map before editing them.';
/** The anchor type of a political area an imported map hands its child (`handedDivisions` in `maps-v2-inheritance.ts`). */
export const HANDED_AREA = 'division';
/** Why a handed area stays Unplaced on the child: nothing is left out silently. */
export const NOT_HANDED = 'This area of the parent map has no outline that fits this map’s cells: it is too small for them, or would touch itself at a corner. Draw it by hand if it is wanted here.';
type AreasLayer = MapLayer & { areas: MapAreas };
interface Ground { mesh: SimulationMesh; mask: number[]; layer: MapLayer; }

function ground(doc: MapDocument): Ground {
	const layer = doc.layers.find(l => l.kind === 'boundary'), data = layer?.simulation;
	if (!doc.generator.v2 || !layer || data?.kind !== 'domain') throw new Error('Generate this map with Region V2 before working with areas.');
	return { mesh: data.mesh, mask: data.mask, layer };
}
/** The canonical outline of a set of mesh cells: shared cell edges cancel and the remaining edges are traced into
 * rings over the mesh's shared corners. Each ring starts at its lowest corner index and rings come in the order of
 * that index, so one cell set has exactly one representation. Parts are separate polygons; enclosed gaps are holes. */
export function areaPolygons(mesh: SimulationMesh, cells: readonly number[]): PolygonArea[] {
	const corners = meshCorners(mesh), size = corners.points.length, edges = new Map<number, number>();
	for (const i of cells) {
		const ring = corners.rings[i]; if (!ring) throw new Error('Area topology needs review: a cell lies outside the mesh.');
		ring.forEach((a, k) => { const b = ring[(k + 1) % ring.length]!; if (!edges.delete(b * size + a)) edges.set(a * size + b, b); });
	}
	const outgoing = new Map<number, number[]>();
	for (const [key, b] of edges) { const a = Math.floor(key / size), list = outgoing.get(a); if (list) list.push(b); else outgoing.set(a, [b]); }
	const rings: MapPoint[][] = [];
	for (const start of [...outgoing.keys()].sort((a, b) => a - b)) while (outgoing.has(start)) {
		const ring: number[] = []; let current = start;
		do {
			const list = outgoing.get(current); if (!list) throw new Error('Area topology needs review: its boundary does not close.');
			// More than one way on exists only where an area touches itself at a corner; the lowest keeps the trace canonical.
			ring.push(current); const next = list.splice(list.indexOf(Math.min(...list)), 1)[0]!;
			if (!list.length) outgoing.delete(current); current = next;
		} while (current !== start);
		const points = ring.map(k => [...corners.points[k]!] as MapPoint); if (points.length >= 3 && Math.abs(signedArea(points)) > 1e-12) rings.push(points);
	}
	const areas = rings.filter(ring => signedArea(ring) > 0).map(outer => ({ outer, holes: [] as MapPoint[][] }));
	for (const hole of rings.filter(ring => signedArea(ring) < 0)) {
		const owner = areas.filter(area => inside(hole[0]!, area.outer)).sort((a, b) => signedArea(a.outer) - signedArea(b.outer))[0];
		if (!owner) throw new Error('Area topology needs review: a hole lies outside its area.'); owner.holes.push(hole);
	}
	return areas;
}
const geometryOf = (mesh: SimulationMesh, cells: readonly number[]): MapGeometry => ({ type: 'multipolygon', polygons: areaPolygons(mesh, cells) });
const borders = new WeakMap<SimulationMesh, number[][]>();
/** Cells that share a cell edge inside the map. Site adjacency is wider at the frame, where two neighbours' common edge
 * can lie outside the map; territory is contiguous only across an edge, so growth and outlines agree on what touches. */
export function edgeNeighbours(mesh: SimulationMesh): number[][] {
	const known = borders.get(mesh); if (known) return known;
	const corners = meshCorners(mesh), size = corners.points.length, cellOf = new Map<number, number>();
	corners.rings.forEach((ring, i) => ring.forEach((a, k) => cellOf.set(a * size + ring[(k + 1) % ring.length]!, i)));
	const out = corners.rings.map((ring, i) => [...new Set(ring.flatMap((a, k) => { const j = cellOf.get(ring[(k + 1) % ring.length]! * size + a); return j === undefined || j === i ? [] : [j]; }))].sort((a, b) => a - b));
	borders.set(mesh, out); return out;
}

export function areasLayer(doc: MapDocument): AreasLayer | undefined {
	const layer = doc.layers.find(l => l.kind === 'subdivisions'); return layer?.areas ? layer as AreasLayer : undefined;
}
export function areaRole(doc: MapRecord, objectId: string): AreaRole | null {
	if (isImageMap(doc)) return doc.objects.find(object => object.id === objectId)?.areaRole ?? null;
	const areas = areasLayer(doc)?.areas; if (!areas) return null;
	return areas.administrative.includes(objectId) ? 'administrative' : areas.semantic.some(area => area.objectId === objectId) ? 'semantic' : null;
}
/** A Country is divided completely: its Regions are a partition of its land. Generation always produces one, and no edit
 * may open a gap in it. A Region map need not be divided at all. A reset clears the division as a whole, and land that an
 * author has not painted yet after one is reported by `undividedLand`, not refused. A Continent is divided likewise. A
 * World is not: its ocean belongs to no Continent, and neither does an island far out in it (`maps-world-areas.ts`). */
export function completeDivision(doc: MapDocument): boolean { const scale = doc.generator.v2?.recipe.scale; return scale === 'country' || scale === 'continent'; }
/** The areas that are the fixed ground of a child map that existed first (`generator.v2.protected`): the child map holds no
 * ground beyond its border, so such an area can give land up on this map and cannot be given any. */
export function mappedAreas(doc: MapDocument): Set<string> { return new Set((doc.generator.v2?.protected ?? []).map(block => block.objectId)); }
/** What a completely divided map is and what divides it, for messages. */
const dividedNames = (doc: MapDocument) => doc.generator.v2?.recipe.scale === 'continent' ? { map: 'Continent', part: 'Country or direct Region' } : { map: 'Country', part: 'Region' };
/** Land cells of a divided map that no administrative area owns; 0 while the map has no administrative area at all. */
export function undividedLand(doc: MapDocument): number {
	const areas = areasLayer(doc)?.areas; if (!areas?.administrative.length || !areasCurrent(doc)) return 0;
	const mask = ground(doc).mask; return areas.owner.reduce((sum, owner, cell) => sum + (owner < 0 && mask[cell]! > 0 ? 1 : 0), 0);
}
/** Gives every piece of undivided land to an area: each area grows across cell edges into the land beside it, and land no
 * area can reach (an island) joins the area whose nearest cell is closest. `fixed` areas keep exactly the cells they have. */
function fillUndivided(g: Ground, areas: MapAreas, fixed: ReadonlySet<string> = new Set()): void {
	const touching = edgeNeighbours(g.mesh), queue = areas.owner.flatMap((owner, cell) => owner >= 0 && !fixed.has(areas.administrative[owner]!) ? [cell] : []), owned = [...queue]; if (!queue.length) return;
	for (let k = 0; k < queue.length; k++) for (const j of touching[queue[k]!]!) if (areas.owner[j] === -1 && g.mask[j]! > 0) { areas.owner[j] = areas.owner[queue[k]!]!; queue.push(j); }
	const apart = (a: number, b: number) => (g.mesh.sites[a]![0] - g.mesh.sites[b]![0]) ** 2 + (g.mesh.sites[a]![1] - g.mesh.sites[b]![1]) ** 2;
	for (let i = 0; i < areas.owner.length; i++) if (areas.owner[i] === -1 && g.mask[i]! > 0) {
		const group = [i], seen = new Set(group); for (let k = 0; k < group.length; k++) for (const j of touching[group[k]!]!) if (areas.owner[j] === -1 && g.mask[j]! > 0 && !seen.has(j)) { seen.add(j); group.push(j); }
		const near = owned.reduce((best, cell) => apart(cell, i) < apart(best, i) ? cell : best, owned[0]!); for (const cell of group) areas.owner[cell] = areas.owner[near]!;
	}
}
/** A generated semantic area nobody has kept: not pinned, not linked to Lore and without a child map (a named Forest or Mountain is also kept). The locations stage
 * of a scale that generates such areas replaces them; everything else about a semantic area is the author's. */
export function generatedFeature(doc: MapDocument, objectId: string): boolean {
	const object = doc.objects.find(o => o.id === objectId);
	return !!object && areaRole(doc, objectId) === 'semantic' && object.origin === 'generated' && object.placementState === 'generated' && !object.lorePath && !((object.feature === 'forest' || object.feature === 'mountain') && object.name) && !doc.childMaps.some(binding => binding.objectId === objectId);
}
/** The part of a forest, range or other natural area of the parent that lies in a child's area, as an anchor of link contract 2. A Lore-linked one is a `location`, as it always was. */
export const NATURAL_AREA = 'natural-area';
/** Begins the object ID of an area in which a forest or range of a child map that existed first goes on: `continued-<child map>-<its object there>`. */
export const CONTINUED_AREA = 'continued-';
/** The natural areas child maps were handed. */
const sharedNaturalAreas = (doc: MapDocument): Set<string> => new Set(doc.childMaps.flatMap(b => b.continuity?.mode === 'linked' ? b.continuity.inheritedFeatureRefs.flatMap(r => r.type === NATURAL_AREA && r.source.featureId ? [r.source.featureId] : []) : []));
/** Removes those areas and their objects; needs no mesh. `preserveForests` also keeps loose Mountain areas, which share
 * Forest's Locations-only lifecycle. Returns how many were removed. */
export function dropGeneratedFeatures(doc: MapDocument, preserveForests = false, /** The mesh stays: areas child maps were handed stay with it, so that they need no review. */ sameMesh = false): number {
	const shared = sameMesh ? sharedNaturalAreas(doc) : new Set<string>(), layer = areasLayer(doc), loose = layer ? layer.areas.semantic.map(area => area.objectId).filter(id => generatedFeature(doc, id) && !shared.has(id) && !(preserveForests && ['forest', 'mountain'].includes(doc.objects.find(o => o.id === id)?.feature ?? ''))) : []; if (!layer || !loose.length) return 0;
	const gone = new Set(loose); layer.areas.semantic = layer.areas.semantic.filter(area => !gone.has(area.objectId)); doc.objects = doc.objects.filter(o => !gone.has(o.id)); layer.revision++;
	return loose.length;
}
function cellsIn(areas: MapAreas, objectId: string): number[] | null {
	const index = areas.administrative.indexOf(objectId);
	if (index >= 0) return areas.owner.flatMap((owner, cell) => owner === index ? [cell] : []);
	return areas.semantic.find(area => area.objectId === objectId)?.cells ?? null;
}
/** The cells an area owns, ascending; null when the object is not an area. */
export function areaCells(doc: MapDocument, objectId: string): number[] | null { const areas = areasLayer(doc)?.areas; return areas ? cellsIn(areas, objectId) : null; }
/** The areas that lie over a point of the map, uppermost first: semantic overlays, the smallest first, then the
 * administrative area beneath them. Areas overlap by design, so a pointer needs this to say which one is meant. */
export function areaStack(doc: MapRecord, point: MapPoint): string[] {
	const areas = isImageMap(doc) ? { administrative: doc.objects.filter(o => o.areaRole === 'administrative').map(o => o.id), semantic: doc.objects.filter(o => o.areaRole === 'semantic').map(o => ({ objectId: o.id })) } : areasLayer(doc)?.areas; if (!areas) return [];
	const size = (geometry: MapGeometry) => geometry.type !== 'multipolygon' ? 0 : geometry.polygons.reduce((sum, part) => sum + Math.abs(signedArea(part.outer)), 0);
	const over = (id: string) => { const geometry = doc.objects.find(o => o.id === id)?.geometry; return geometry?.type === 'multipolygon' && geometry.polygons.some(part => inside(point, part.outer) && !part.holes.some(hole => inside(point, hole))) ? [{ id, size: size(geometry) }] : []; };
	return [...areas.semantic.flatMap(area => over(area.objectId)).sort((a, b) => a.size - b.size || (a.id < b.id ? -1 : 1)), ...areas.administrative.flatMap(over)].map(item => item.id);
}
/** Which area of a stack a click selects. A first click takes the area that was hit; a click on a place whose selected
 * area is already in the stack takes the one beneath it, round and round; `direct` (Ctrl or Cmd) takes the administrative
 * area at once, whatever lies over it. */
export function pickArea(doc: MapRecord, stack: readonly string[], hit: string, selected: string, direct: boolean): string {
	if (stack.length < 2 || !stack.includes(hit)) return hit;
	if (direct) return stack.find(id => areaRole(doc, id) === 'administrative') ?? stack[stack.length - 1]!;
	return stack.includes(selected) ? stack[(stack.indexOf(selected) + 1) % stack.length]! : hit;
}
/** Whether the stored ownership refers to the mesh this map has now. A layer left behind by a replaced mesh keeps
 * its exact geometry and waits for an explicit re-fit; nothing may be drawn on it until then. */
export function areasCurrent(doc: MapRecord): boolean {
	if (isImageMap(doc)) return true;
	const layer = areasLayer(doc); if (!layer) return true;
	const boundary = doc.layers.find(l => l.kind === 'boundary'), data = boundary?.simulation;
	return !!boundary && data?.kind === 'domain' && layer.areas.siteCount === data.mesh.sites.length && layer.dependsOn.some(ref => ref.layerId === boundary.id && ref.revision === boundary.revision);
}
/** One area's exact footprint: the stable identity, the owned cells and the canonical outline they give, with the
 * mesh revision they refer to. This is what a child map of the area will be generated inside. */
export interface AreaFootprint { objectId: string; role: AreaRole; cells: number[]; polygons: PolygonArea[]; boundaryRevision: number; }
export function areaFootprint(doc: MapRecord, objectId: string): AreaFootprint | null {
	if (isImageMap(doc)) { const object=doc.objects.find(o=>o.id===objectId); return object?.areaRole && object.geometry?.type==='multipolygon' ? {objectId,role:object.areaRole,cells:[],polygons:structuredClone(object.geometry.polygons),boundaryRevision:doc.revision} : null; }
	const role = areaRole(doc, objectId), cells = areaCells(doc, objectId); if (!role || !cells || !areasCurrent(doc)) return null;
	const g = ground(doc); return { objectId, role, cells, polygons: areaPolygons(g.mesh, cells), boundaryRevision: g.layer.revision };
}
const emptyAreas = (n: number): MapAreas => ({ siteCount: n, owner: new Array<number>(n).fill(-1), administrative: [], semantic: [] });
/** The anchors that give this map administrative areas of its imported parent. */
const handedAnchors = (doc: MapDocument) => (doc.generator.v2?.inherited?.anchors ?? []).filter(anchor => anchor.ref.type === HANDED_AREA && anchor.attributes?.role === 'administrative');
/** Their objects on this map: placed from the parent's outline, whatever a reset clears. */
export function handedAreaIds(doc: MapDocument): string[] { return handedAnchors(doc).map(anchor => `inherited-${anchor.ref.source.featureId}`); }
/** Where those areas lie on this map's own mesh: the land cells whose sites their outlines hold, the first claim winning. An object the author removed stays
 * removed. A Country has no land over, so what rounding leaves joins the area beside it; on a Continent it is land the parent gave to no state, and stays undivided. */
function handedAreas(doc: MapDocument, g: Ground, fixed: readonly GivenArea[]): GivenArea[] {
	const held = new Set(fixed.map(area => area.objectId)), areas = emptyAreas(g.mesh.sites.length), kinds = new Map<string, string>();
	for (const area of fixed) for (const cell of area.cells) areas.owner[cell] = -2;
	for (const anchor of handedAnchors(doc)) {
		const id = `inherited-${anchor.ref.source.featureId}`, object = doc.objects.find(o => o.id === id); if (!object || held.has(id) || anchor.geometry.shape !== 'area') continue;
		const cells = sitesWithin(g, { type: 'multipolygon', polygons: anchor.geometry.polygons }, i => g.mask[i]! > 0 && areas.owner[i] === -1);
		kinds.set(id, String(anchor.attributes?.kind)); const index = areas.administrative.push(id) - 1; for (const cell of cells) areas.owner[cell] = index;
	}
	if (doc.generator.v2?.recipe.scale === 'country') fillUndivided(g, areas);
	return areas.administrative.flatMap((objectId, k): GivenArea[] => {
		const cells = areas.owner.flatMap((owner, cell) => owner === k ? [cell] : []); let usable = cells.length > 0;
		try { usable = usable && validAreas(areaPolygons(g.mesh, cells)); } catch { usable = false; }
		if (usable) return [{ objectId, kind: kinds.get(objectId)!, cells }];
		Object.assign(doc.objects.find(o => o.id === objectId)!, { geometry: null, placementState: 'unplaced', needsAttention: NOT_HANDED }); return [];
	});
}
function currentReferences(doc: MapDocument): MapLayer['dependsOn'] {
	return v2Dependencies(doc.generator.v2!.recipe).subdivisions.map(kind => { const layer = doc.layers.find(l => l.kind === kind); if (!layer) throw new Error('Generate the map before drawing areas.'); return { layerId: layer.id, revision: layer.revision }; });
}
/** The layer appears with the first area and is then shown in every named view, as the locations layer is. */
function ensureLayer(doc: MapDocument, n: number): AreasLayer {
	const existing = areasLayer(doc); if (existing) return existing;
	const layer: AreasLayer = { id: 'layer-subdivisions', kind: 'subdivisions', revision: 0, dependsOn: currentReferences(doc), features: [],
		generatedWith: { seed: doc.generator.seed, settings: { ...doc.generator.settings }, key: v2LayerKey(doc.generator.seed, doc.generator.v2!, 'subdivisions') }, areas: emptyAreas(n) };
	doc.layers.push(layer); for (const view of doc.views) if (!view.visibleLayers.includes(layer.id)) view.visibleLayers.push(layer.id);
	return layer;
}
function withoutArea(areas: MapAreas, objectId: string): void {
	const index = areas.administrative.indexOf(objectId);
	if (index >= 0) { areas.administrative.splice(index, 1); areas.owner = areas.owner.map(owner => owner === index ? -1 : owner > index ? owner - 1 : owner); }
	areas.semantic = areas.semantic.filter(area => area.objectId !== objectId);
}

export interface AreaEdit { objectId: string; cells: readonly number[]; /** A new area, or the first footprint of an existing Unplaced object. */ create?: { role: AreaRole; kind: string; feature?: 'forest' | 'mountain' }; }
/** Gives an area exactly these cells. For an administrative area this is one change of the shared ownership: cells it
 * gains leave their previous owner, cells it loses become undivided land, and every area whose footprint changed gets
 * its outline re-derived and is pinned. Nothing is changed unless the whole edit is valid. Returns the changed areas. */
export function setAreaCells(doc: MapDocument, edit: AreaEdit): string[] {
	const g = ground(doc), n = g.mesh.sites.length; if (!areasCurrent(doc)) throw new Error(REFIT_FIRST);
	const cells = [...new Set(edit.cells)].sort((a, b) => a - b);
	if (!cells.length) throw new Error('An area needs at least one cell. Unplace or remove it to clear its footprint.');
	if (cells.some(i => !Number.isInteger(i) || i < 0 || i >= n)) throw new Error('Area cells lie outside this map.');
	const existing = doc.objects.find(o => o.id === edit.objectId), known = areaRole(doc, edit.objectId), role = known ?? edit.create?.role;
	if (!role || !known && (existing ? !!existing.geometry : !/^[a-zA-Z0-9_-]+$/u.test(edit.objectId))) throw new Error('Choose an area, an Unplaced Location or a new area to draw.');
	const allowed = administrativeKinds(doc), asked = edit.create?.kind ?? existing?.kind ?? '';
	const kind = role === 'administrative' ? allowed.includes(asked) ? asked : allowed[0]! : asked;
	if (!known && role === 'semantic' && !(SEMANTIC_AREA_KINDS as readonly string[]).includes(kind)) throw new Error('A semantic area is a natural feature, a site or a region.');
	if (edit.create?.feature !== undefined && (!['forest', 'mountain'].includes(edit.create.feature) || !forestCartographySupported(doc) || role !== 'semantic' || kind !== 'natural-feature')) throw new Error(`${edit.create.feature === 'mountain' ? 'Mountain' : 'Forest'} requires a Natural feature area on a procedural Region or Country map.`);
	const before = areasLayer(doc)?.areas, areas = before ? structuredClone(before) : emptyAreas(n), changed = new Set<string>();
	if (known && JSON.stringify(cellsIn(areas, edit.objectId)) === JSON.stringify(cells)) return [];
	changed.add(edit.objectId);
	if (role === 'administrative') {
		const sea = cells.filter(i => g.mask[i]! <= 0).length; if (sea) throw new Error(`Administrative areas divide the land of this map; ${sea} of the chosen cells are open sea.`);
		let index = areas.administrative.indexOf(edit.objectId); if (index < 0) index = areas.administrative.push(edit.objectId) - 1;
		const wanted = new Set(cells);
		for (let i = 0; i < n; i++) if (areas.owner[i] === index && !wanted.has(i)) areas.owner[i] = -1;
		for (const i of cells) { const from = areas.owner[i]!; if (from === index) continue; if (from >= 0) changed.add(areas.administrative[from]!); areas.owner[i] = index; }
		// A divided map stays divided: land an area gives up joins the areas beside it, each cell going to the neighbour that
		// reaches it first across cell edges. An area that has a map of its own cannot be enlarged here and takes none of it.
		const freed = completeDivision(doc) && before ? areas.owner.flatMap((k, i) => k < 0 && before.owner[i]! >= 0 ? [i] : []) : [];
		if (freed.length) {
			const fixed = mappedAreas(doc), open = new Set(freed), touching = edgeNeighbours(g.mesh), heir = (k: number) => k >= 0 && k !== index && !fixed.has(areas.administrative[k]!);
			const queue = [...new Set(freed.flatMap(i => touching[i]!.filter(j => heir(areas.owner[j]!))))].sort((a, b) => a - b);
			for (let k = 0; k < queue.length; k++) for (const j of touching[queue[k]!]!) if (open.has(j)) { const to = areas.owner[queue[k]!]!; areas.owner[j] = to; open.delete(j); changed.add(areas.administrative[to]!); queue.push(j); }
			if (open.size) throw new Error(`Every piece of a ${dividedNames(doc).map}’s land belongs to a ${dividedNames(doc).part}, and ${open.size} of the erased cell${open.size === 1 ? ' has' : 's have'} no neighbour that can take ${open.size === 1 ? 'it' : 'them'}: beside ${open.size === 1 ? 'it' : 'them'} lies only the sea, this area itself or an area that has a map of its own, which cannot be enlarged from this map. Keep that land, or paint it into another ${dividedNames(doc).part}.`);
		}
		const owned = new Set(areas.owner);
		if (areas.administrative.some((_, k) => !owned.has(k))) throw new Error('This edit would take every cell of a neighbouring area. Unplace or remove that area deliberately instead.');
	} else { const entry = areas.semantic.find(area => area.objectId === edit.objectId); if (entry) entry.cells = cells; else areas.semantic.push({ objectId: edit.objectId, cells }); }
	const geometries = new Map<string, MapGeometry>();
	for (const id of changed) {
		const polygons = areaPolygons(g.mesh, cellsIn(areas, id)!);
		if (!validAreas(polygons)) throw new Error('This footprint would touch itself at a single corner. Add or remove a neighbouring cell and apply again.');
		geometries.set(id, { type: 'multipolygon', polygons });
	}
	const layer = ensureLayer(doc, n); layer.areas = areas; layer.revision++;
	for (const [id, geometry] of geometries) {
		const object = doc.objects.find(o => o.id === id);
		if (!object) doc.objects.push({ id, kind, origin: 'authored', geometry, placementState: 'pinned', ...(edit.create?.feature ? { feature: edit.create.feature } : {}) });
		else { object.geometry = geometry; object.placementState = 'pinned'; delete object.needsAttention; if (!known && id === edit.objectId) { object.kind = kind; if (edit.create?.feature) object.feature = edit.create.feature; } }
	}
	return [...changed];
}
/** An author's change of areas. Locations and roads read only which land belongs to which administrative area. Where that stays as it was, as when a forest is drawn, reshaped or removed,
 * whatever was current on the areas stays current. */
export function editAreas<T>(doc: MapRecord, edit: () => T): T {
	const read = () => { const layer = isImageMap(doc) ? undefined : areasLayer(doc); return layer && { id: layer.id, revision: layer.revision, division: JSON.stringify([layer.areas.siteCount, layer.areas.owner, layer.areas.administrative]) }; };
	const before = read(), result = edit(), after = read();
	if (!isImageMap(doc) && before && after && before.division === after.division) for (const layer of doc.layers) for (const reference of layer.dependsOn) if (reference.layerId === before.id && reference.revision === before.revision) reference.revision = after.revision;
	return result;
}
/** Clears an area's footprint. The object keeps its identity, Lore and child-map bindings and becomes Unplaced; an
 * administrative area's cells return to undivided land. `remove` deletes an object that has nothing bound to it.
 * This needs no mesh, so it also works on a layer that is waiting for a re-fit. */
export function releaseArea(doc: MapRecord, objectId: string, remove = false, removing?: ReadonlySet<string>): void {
	if (isImageMap(doc)) {
		const object = doc.objects.find(o => o.id === objectId); if (!object?.areaRole) throw new Error('This object has no area footprint.');
		if (remove && (object.lorePath || doc.childMaps.some(b => b.objectId === objectId))) throw new Error('Unlink Lore and child map before removing this area.');
		if (remove) doc.objects = doc.objects.filter(o => o.id !== objectId); else { object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; } return;
	}
	const layer = areasLayer(doc), object = doc.objects.find(o => o.id === objectId);
	if (!layer || !object || !areaRole(doc, objectId)) throw new Error('This object has no area footprint.');
	if (remove && (object.lorePath || doc.childMaps.some(binding => binding.objectId === objectId))) throw new Error('Unlink the Location and its child map before removing this area, or unplace it to keep them.');
	const index = layer.areas.administrative.indexOf(objectId);
	if (index >= 0 && completeDivision(doc) && !remove) {
		// A Country stays divided: the land of an unplaced Region becomes a free generated Region with the same footprint.
		const kind = administrativeKinds(doc).includes(object.kind) ? object.kind : administrativeKinds(doc)[0]!;
		let id = `generated-${kind}-released-0`; for (let k = 1; doc.objects.some(o => o.id === id); k++) id = `generated-${kind}-released-${k}`;
		layer.areas.administrative[index] = id; doc.objects.push({ id, kind, origin: 'generated', geometry: object.geometry, placementState: 'generated' });
	} else if (index >= 0 && completeDivision(doc) && areasCurrent(doc)) {
		// A removed Region's land joins the neighbour it shares the longest border with, which is pinned like any area an edit changes.
		const g = ground(doc), touching = edgeNeighbours(g.mesh), shared = new Map<number, number>(), owner = layer.areas.owner;
			// An area that has a map of its own cannot be enlarged here, so it is never the heir; with no other neighbour the land is left undivided and said so.
		const fixed = mappedAreas(doc);
		owner.forEach((k, cell) => { if (k === index) for (const j of touching[cell]!) { const other = owner[j]!; if (other >= 0 && other !== index && !fixed.has(layer.areas.administrative[other]!) && !removing?.has(layer.areas.administrative[other]!)) shared.set(other, (shared.get(other) ?? 0) + 1); } });
		const target = [...shared].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0], heir = target === undefined ? undefined : doc.objects.find(o => o.id === layer.areas.administrative[target]);
		if (heir && target !== undefined) {
			const cells = owner.flatMap((k, cell) => k === index || k === target ? [cell] : []), polygons = areaPolygons(g.mesh, cells);
			if (!validAreas(polygons)) throw new Error('Joined to its neighbour, this Region’s land would touch itself at a single corner. Edit the border first, then remove it.');
			layer.areas.owner = owner.map(k => k === index ? target : k); heir.geometry = { type: 'multipolygon', polygons }; heir.placementState = 'pinned'; delete heir.needsAttention;
		}
		withoutArea(layer.areas, objectId);
	} else withoutArea(layer.areas, objectId);
	layer.revision++;
	if (remove) doc.objects = doc.objects.filter(o => o !== object);
	else { object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; }
}
/** Hands an unlinked area to an existing Unplaced object, which keeps its stable ID, Lore and child-map binding. */
export function reassignArea(doc: MapDocument, areaObjectId: string, targetId: string): void {
	const layer = areasLayer(doc), source = doc.objects.find(o => o.id === areaObjectId), target = doc.objects.find(o => o.id === targetId);
	if (!layer || !areaRole(doc, areaObjectId) || !source || source.lorePath || !target || target.geometry || target === source) throw new Error('Choose an unlinked area and an Unplaced Location.');
	const index = layer.areas.administrative.indexOf(areaObjectId);
	if (index >= 0) layer.areas.administrative[index] = targetId; else layer.areas.semantic.find(area => area.objectId === areaObjectId)!.objectId = targetId;
	target.geometry = source.geometry; target.placementState = source.placementState; target.origin = source.origin; target.kind = source.kind; delete target.needsAttention;
	doc.objects = doc.objects.filter(o => o !== source); doc.childMaps = doc.childMaps.filter(binding => binding.objectId !== areaObjectId); layer.revision++;
}
function sitesWithin(g: Ground, geometry: MapGeometry | null, allow: (cell: number) => boolean): number[] {
	if (geometry?.type !== 'multipolygon') return [];
	const out = new Set<number>();
	for (const area of geometry.polygons) {
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const [x, y] of area.outer) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
		g.mesh.sites.forEach((p, i) => { if (p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1 && allow(i) && inside(p, area.outer) && !area.holes.some(hole => inside(p, hole))) out.add(i); });
	}
	return [...out].sort((a, b) => a - b);
}
/** The explicit way back after the mesh was replaced beneath kept areas: each area takes the cells of the current
 * mesh whose sites lie inside its earlier outline (administrative areas in their stored order, land only, first
 * claim wins) and gets the outline of those cells. Protection states are kept. An area with no cell left becomes
 * Unplaced with a reason; its bindings stay. This changes pinned geometry and is therefore never done implicitly.
 * `given` areas are not re-fitted: each takes exactly its cells first, as in generation, and the others follow on the land
 * that is left. Without that the ground of a child map that existed first was claimed by whichever outline came first. */
export function refitAreas(doc: MapDocument, given: readonly GivenArea[] = []): { refitted: string[]; emptied: string[] } {
	const layer = areasLayer(doc); if (!layer) throw new Error('This map has no areas to re-fit.');
	if (areasCurrent(doc)) throw new Error('Areas already follow the current mesh.');
	const g = ground(doc), next = emptyAreas(g.mesh.sites.length), refitted: string[] = [], emptied: string[] = [];
	const settle = (id: string, cells: number[], place: () => void) => {
		const object = doc.objects.find(o => o.id === id)!, polygons = cells.length ? areaPolygons(g.mesh, cells) : [];
		if (!cells.length || !validAreas(polygons)) { object.geometry = null; object.placementState = 'unplaced'; object.needsAttention = NO_GROUND; emptied.push(id); return; }
		place(); object.geometry = { type: 'multipolygon', polygons }; if (object.needsAttention === AREA_REFIT) delete object.needsAttention; refitted.push(id);
	};
	const fixed = new Set<string>();
	for (const area of given) {
		const object = doc.objects.find(o => o.id === area.objectId), cells = area.cells.filter(i => g.mask[i]! > 0), polygons = cells.length ? areaPolygons(g.mesh, cells) : [];
		if (!object || !layer.areas.administrative.includes(area.objectId) || !cells.length || !validAreas(polygons)) continue;
		const index = next.administrative.push(area.objectId) - 1; for (const i of cells) next.owner[i] = index;
		object.geometry = { type: 'multipolygon', polygons }; object.placementState = 'pinned'; delete object.needsAttention; fixed.add(area.objectId); refitted.push(area.objectId);
	}
	for (const id of layer.areas.administrative) {
		if (fixed.has(id)) continue;
		const cells = sitesWithin(g, doc.objects.find(o => o.id === id)?.geometry ?? null, i => g.mask[i]! > 0 && next.owner[i] === -1);
		settle(id, cells, () => { const index = next.administrative.push(id) - 1; for (const i of cells) next.owner[i] = index; });
	}
	for (const { objectId } of layer.areas.semantic) {
		const cells = sitesWithin(g, doc.objects.find(o => o.id === objectId)?.geometry ?? null, () => true);
		settle(objectId, cells, () => { next.semantic.push({ objectId, cells }); });
	}
	if (completeDivision(doc) && next.administrative.length) {
		// A re-fitted Country stays divided: land between the earlier outlines joins the Region beside it.
		fillUndivided(g, next, fixed);
		for (const id of next.administrative) doc.objects.find(o => o.id === id)!.geometry = geometryOf(g.mesh, cellsIn(next, id)!);
	}
	layer.areas = next; layer.revision++; layer.dependsOn = currentReferences(doc);
	layer.generatedWith = { seed: doc.generator.seed, settings: { ...doc.generator.settings }, key: v2LayerKey(doc.generator.seed, doc.generator.v2!, 'subdivisions') };
	return { refitted, emptied };
}

/** Multi-source growth over the land that no kept area owns. Seeds are spread by farthest-point choice from a seeded
 * start; each division then claims the cheapest unclaimed neighbour, where entering high ground or a cell that carries
 * a large river costs more, so borders tend to settle on ranges and rivers. Land the growth cannot reach (an island)
 * joins the nearest division, which is how a division comes to have several parts. `given` areas (child maps that existed first)
 * are divisions already: the seeds are spread around them too, so that several divisions share the border of each. */
function growDivisions(doc: MapDocument, g: Ground, owner: readonly number[], count: number, key: string, given: readonly (readonly number[])[] = []): number[][] {
	const e = doc.layers.find(l => l.kind === 'elevation')?.simulation, w = doc.layers.find(l => l.kind === 'water')?.simulation, n = g.mesh.sites.length;
	if (e?.kind !== 'elevation' || w?.kind !== 'drainage' || e.heights.length !== n || w.accumulation.length !== n) throw new Error('Divisions require current elevation and water. Regenerate those layers first.');
	const recipe = doc.generator.v2!.recipe, aspect = recipe.extent.widthKm / recipe.extent.heightKm, rng = random(key), sites = g.mesh.sites;
	const free = owner.map((k, i) => k < 0 && g.mask[i]! > 0), cells = free.flatMap((v, i) => v ? [i] : []), touching = edgeNeighbours(g.mesh); if (!cells.length || count < 1) return [];
	const apart = (a: number, b: number) => Math.hypot((sites[a]![0] - sites[b]![0]) * aspect, sites[a]![1] - sites[b]![1]);
	const rough = sites.map(() => .8 + rng() * .4), seeds = given.length ? [] : [cells[Math.floor(rng() * cells.length)]!], nearest = cells.map(i => given.length ? Infinity : apart(i, seeds[0]!));
	const wanted = cells.map(() => 1);
	for (const area of given) {
		const held = new Set(area), edge = area.filter(i => touching[i]!.some(j => !held.has(j))), seat = besideGiven(area.length, cells.length / count, aspect / n);
		cells.forEach((i, k) => { const { far, close } = seat(edge.reduce((least, j) => Math.min(least, apart(i, j)), Infinity)); nearest[k] = Math.min(nearest[k]!, far); wanted[k] = Math.max(wanted[k]!, close); });
	}
	while (seeds.length < Math.min(count, cells.length)) {
		let best = 0; for (let k = 1; k < cells.length; k++) if (nearest[k]! * rough[cells[k]!]! * wanted[k]! > nearest[best]! * rough[cells[best]!]! * wanted[best]!) best = k;
		const seed = cells[best]!; seeds.push(seed); cells.forEach((i, k) => { const d = apart(i, seed); if (d < nearest[k]!) nearest[k] = d; });
	}
	const top = w.accumulation.reduce((max, a) => a > max ? a : max, 0) || 1;
	const barrier = (j: number) => (1 + 7 * Math.max(0, e.heights[j]! - .42) + 3 * smoothstep(.15, .6, Math.sqrt(w.accumulation[j]! / top))) * rough[j]!;
	const claim = new Array<number>(n).fill(-1), reached = new Array<number>(n).fill(Infinity), heap: [number, number, number][] = [];
	const less = (a: [number, number, number], b: [number, number, number]) => a[0] < b[0] || a[0] === b[0] && a[1] < b[1];
	const push = (item: [number, number, number]) => { let i = heap.length; heap.push(item); while (i > 0) { const p = (i - 1) >> 1; if (!less(item, heap[p]!)) break; heap[i] = heap[p]!; i = p; } heap[i] = item; };
	const pop = () => { const first = heap[0]!, last = heap.pop()!; if (heap.length) { let i = 0; while (i * 2 + 1 < heap.length) { let j = i * 2 + 1; if (j + 1 < heap.length && less(heap[j + 1]!, heap[j]!)) j++; if (!less(heap[j]!, last)) break; heap[i] = heap[j]!; i = j; } heap[i] = last; } return first; };
	seeds.forEach((seed, k) => { reached[seed] = 0; push([0, seed, k]); });
	while (heap.length) {
		const [cost, i, k] = pop(); if (claim[i]! >= 0) continue; claim[i] = k;
		for (const j of touching[i]!) if (free[j] && claim[j]! < 0) { const next = cost + apart(i, j) * barrier(j); if (next < reached[j]!) { reached[j] = next; push([next, j, k]); } }
	}
	const claimed = cells.filter(i => claim[i]! >= 0);
	for (const start of cells) {
		if (claim[start]! >= 0) continue;
		const group = [start], seen = new Set(group); for (let k = 0; k < group.length; k++) for (const j of touching[group[k]!]!) if (free[j] && claim[j]! < 0 && !seen.has(j)) { seen.add(j); group.push(j); }
		const near = claimed.reduce((best, i) => apart(i, start) < apart(best, start) ? i : best, claimed[0]!);
		for (const i of group) claim[i] = claim[near]!;
	}
	return seeds.map((_, k) => cells.filter(i => claim[i] === k));
}
function sameGround(a: Ground, b: Ground): boolean {
	return a.mesh.sites.length === b.mesh.sites.length && a.mesh.sites.every((p, i) => p[0] === b.mesh.sites[i]![0] && p[1] === b.mesh.sites[i]![1]) && a.mask.every((v, i) => v > 0 === b.mask[i]! > 0);
}
/** A Continent's free land divided along its geography: rivers, lakes, watersheds, ranges, voids and the coast decide where
 * two of its areas meet (`maps-v2-borders.ts`). */
function growNatural(doc: MapDocument, g: Ground, owner: readonly number[], count: number, key: string, given: readonly (readonly number[])[] = []): number[][] {
	const data = (kind: string) => doc.layers.find(l => l.kind === kind)?.simulation, e = data('elevation'), w = data('water'), r = data('rivers'), c = data('climate'), n = g.mesh.sites.length;
	if (e?.kind !== 'elevation' || w?.kind !== 'drainage' || r?.kind !== 'rivers' || c?.kind !== 'climate' || e.heights.length !== n || w.receiver.length !== n || r.siteCount !== n || c.moisture.length !== n) throw new Error('Countries and Regions follow the Continent’s relief, water, rivers and climate. Regenerate those layers first.');
	const { recipe, inherited } = doc.generator.v2!;
	return naturalDivisions({ mesh: g.mesh, touching: edgeNeighbours(g.mesh), mask: g.mask, aspect: recipe.extent.widthKm / recipe.extent.heightKm, heights: e.heights, receiver: w.receiver, lakes: w.lakes, rivers: { paths: r.paths, flow: r.flow }, climate: c },
		owner.map((k, i) => k < 0 && g.mask[i]! > 0), count, key, !!inherited && (inherited.contract ?? 1) === 1, given);
}
/** A World's free land divided among its Continents (`maps-world-areas.ts`): by landmass, by relief where a landmass is
 * shared, and by nearness for the islands off their coasts. */
function growContinents(doc: MapDocument, g: Ground, owner: readonly number[], count: number, key: string): number[][] {
	const e = doc.layers.find(l => l.kind === 'elevation')?.simulation;
	if (e?.kind !== 'elevation' || e.heights.length !== g.mesh.sites.length) throw new Error('Continents follow the World’s land and relief. Regenerate those layers first.');
	return worldDivisions({ mesh: g.mesh, touching: edgeNeighbours(g.mesh), heights: e.heights }, owner.map((k, i) => k < 0 && g.mask[i]! > 0), count, key);
}
/** Which of a map's lakes are large ones: its own, and what it holds of those its parent has (`maps-v2-waters.ts`). */
export function largeLakes(doc: MapDocument): number[] {
	const d = doc.layers.find(l => l.kind === 'boundary')?.simulation, w = doc.layers.find(l => l.kind === 'water')?.simulation; if (d?.kind !== 'domain' || w?.kind !== 'drainage') return [];
	const handed = new Set((doc.generator.v2?.inherited?.anchors ?? []).flatMap(anchor => typeof anchor.attributes?.level === 'number' ? [anchor.ref.id] : [])), own = new Set(d.lake);
	return w.lakes.flatMap((lake, k) => own.has(lake[0]!) || handed.has(w.lineage?.[k] ?? '') ? [k] : []);
}
/** The cells of those lakes. They hold no area of their own: dry land is divided, and then the areas on the shore share the water. */
function largeWater(doc: MapDocument): Set<number> {
	const w = doc.layers.find(l => l.kind === 'water')?.simulation; return new Set(w?.kind === 'drainage' ? largeLakes(doc).flatMap(k => w.lakes[k]!) : []);
}
/** Gives each cell of a large lake to the grown area whose shore lies nearest over the water, so their borders meet far from land. */
function shareWater(g: Ground, aspect: number, owner: readonly number[], groups: number[][], water: ReadonlySet<number>): void {
	const touching = edgeNeighbours(g.mesh), sites = g.mesh.sites, claim = new Map(groups.flatMap((cells, k) => cells.map(i => [i, k] as const))), apart = (a: number, b: number) => Math.hypot((sites[a]![0] - sites[b]![0]) * aspect, sites[a]![1] - sites[b]![1]);
	const open = new Map<number, { cost: number; k: number }>(), left = new Set([...water].filter(i => owner[i]! < 0 && g.mask[i]! > 0));
	const reach = (from: number, cost: number, k: number) => { for (const j of touching[from]!) if (left.has(j)) { const next = cost + apart(from, j); if (next < (open.get(j)?.cost ?? Infinity)) open.set(j, { cost: next, k }); } };
	for (const [i, k] of claim) reach(i, 0, k);
	while (left.size) {
		let at = -1, best = { cost: Infinity, k: 0 }; for (const [i, item] of open) if (item.cost < best.cost || item.cost === best.cost && i < at) { at = i; best = item; }
		// Water no grown area touches, shut in by areas that are kept as they are, joins the nearest one.
		if (at < 0) { at = left.values().next().value!; const from = at; best = { cost: 0, k: groups.reduce((near, cells, k) => Math.min(...cells.map(i => apart(i, from))) < Math.min(...groups[near]!.map(i => apart(i, from))) ? k : near, 0) }; }
		open.delete(at); left.delete(at); groups[best.k]!.push(at); reach(at, best.cost, best.k);
	}
	for (const cells of groups) cells.sort((a, b) => a - b);
}
/** Count targets use real cell area, including owned inland lakes but not a large one; surrounding foreign ground is excluded. */
export function divisionLandKm2(doc: MapDocument): number {
	const g = ground(doc), extent = doc.generator.v2!.recipe.extent, water = largeWater(doc);
	return g.mask.reduce((sum, value, i) => sum + (value > 0 && !water.has(i) ? Math.abs(signedArea(g.mesh.cells[i]!)) : 0), 0) * extent.widthKm * extent.heightKm;
}
/** Free growth candidates must fit the very same padded physical frame child creation will use.
 * Refine only an incompatible candidate using the scale's existing geographic growth costs. Kept
 * areas never enter this step: protected geography and authored borders remain authoritative. */
function childCompatibleAreas(doc: MapDocument, g: Ground, groups: number[][], kinds: string[], key: string): void {
	const recipe = doc.generator.v2!.recipe;
	if (recipe.scale !== 'continent' && recipe.scale !== 'world') return;
	const world = recipe.scale === 'world', km: [number, number] = [recipe.extent.widthKm, recipe.extent.heightKm];
	for (let k = 0; k < groups.length; k++) {
		if (!world && kinds[k] !== 'country') continue;
		const cells = groups[k]!, polygons = areaPolygons(g.mesh, cells);
		try { supportedChildFrame(polygons, km, world ? 'continent' : 'country', world); continue; }
		catch { /* More geographic seats are required on this ground, regardless of its normalized area. */ }
		if (cells.length < 2) throw new Error('This detail cannot resolve a footprint that fits its child map. Increase detail or reduce the parent size. No output was committed.');
		const member = new Set(cells), restricted = g.mask.map((_, i) => member.has(i) ? -1 : 0), splitKey = `${key}:child-frame:${k}`;
		let split = (world ? growContinents : growNatural)(doc, g, restricted, 2, splitKey);
		// World growth may deliberately omit a remote island. During refinement it already belongs
		// to this candidate, so it keeps its ground as a separate compatible candidate.
		const assigned = new Set(split.flat()), remaining = cells.filter(i => !assigned.has(i));
		if (remaining.length) split.push(remaining);
		if (split.length < 2 || split.some(part => part.length === cells.length)) split = growDivisions(doc, g, restricted, 2, splitKey);
		if (split.length < 2 || split.some(part => !part.length || part.length >= cells.length)) throw new Error('This footprint cannot be divided into compatible child frames. Increase detail or reduce the parent size. No output was committed.');
		groups[k] = split[0]!;
		for (const part of split.slice(1)) { groups.push(part); kinds.push(kinds[k]!); }
		k--; // Check every new footprint, including the first, against the exact transform.
	}
}
/** An administrative area a map is given with its cells: the ground of a child map that existed first (`maps-v2-patches.ts`).
 * `kind` is what that child is (a Country or a Region of a Continent); absent, a Region. */
export interface GivenArea { objectId: string; cells: readonly number[]; kind?: string; }
/** Changes what an unlinked administrative area of a Continent is: a Country or a direct Region. Its cells, outline and
 * identity stay; it is pinned, as any area the author decided about. An area with Lore or a child map is what those say. */
export function setAreaKind(doc: MapDocument, objectId: string, kind: string): void {
	const object = doc.objects.find(o => o.id === objectId);
	if (!object || areaRole(doc, objectId) !== 'administrative' || !administrativeKinds(doc).includes(kind)) throw new Error('Choose an administrative area and a kind this map’s areas can have.');
	if (object.lorePath || doc.childMaps.some(binding => binding.objectId === objectId)) throw new Error('This area is linked to a Location or a child map, which say what it is. Unlink them before changing its kind.');
	object.kind = kind; object.placementState = 'pinned';
}
/** The `subdivisions` stage of generation. Every pinned or authored administrative area and every semantic area is
 * kept exactly, cells and outline; generated divisions are grown again on the land they leave free, up to the recipe's
 * count. A generated division that already has Lore or a child map keeps its identity and takes a new footprint.
 * `given` areas are neither kept nor grown: each is put on exactly its cells of the current mesh, pinned, before anything
 * else, on every generation and through a reset, because its footprint is not a placement but a child map's ground.
 * `skip`: nothing to hold, so no layer is made. `retain`: the mesh was replaced beneath kept areas, whose ownership
 * cannot be carried over without changing their outline; the layer stays as it is, stale, until an explicit re-fit.
 * With `given` areas the layer is never retained: they have their cells on the new mesh at once, and a stale layer beside
 * them showed the other kept areas on their old outlines, overlapping a child map that had been moved. The other kept areas
 * are therefore re-fitted here, each onto the land its outline holds that is still free; one with no land left becomes
 * Unplaced with a reason and keeps its Lore and bindings. */
export function regenerateAreas(input: MapDocument, out: MapDocument, key: string, reset: boolean, meshRegenerated: boolean, around: readonly GivenArea[] = []): MapAreas | 'skip' | 'retain' {
	const previous = areasLayer(input), g = ground(out), n = g.mesh.sites.length, recipe = out.generator.v2!.recipe, wanted = divisionCount(recipe, divisionLandKm2(out)), kinds = administrativeKinds(out);
	// Areas an imported parent hands down are given in the same way, on every generation, and nothing is grown beside them: the parent says how this land is divided.
	const handed = handedAreas(out, g, around), given = [...around, ...handed];
	const object = (id: string): MapObject => out.objects.find(o => o.id === id)!, fixed = new Set(given.map(area => area.objectId));
	const outlines = new Map(given.map(area => { const geometry = geometryOf(g.mesh, area.cells);
		if (!area.cells.length || geometry.type !== 'multipolygon' || !validAreas(geometry.polygons)) throw new Error('The ground of an existing child map cannot be outlined on this mesh. Choose another detail preset or place. No output was committed.');
		return [area.objectId, geometry]; }));
	/** Puts the given areas on their cells; they are pinned and need no attention. */
	const place = (areas: MapAreas) => { for (const area of given) {
		const index = areas.administrative.push(area.objectId) - 1; for (const cell of area.cells) areas.owner[cell] = index;
		const target = object(area.objectId); target.geometry = outlines.get(area.objectId)!; target.placementState = 'pinned'; target.kind = area.kind && kinds.includes(area.kind) ? area.kind : kinds[0]!; delete target.needsAttention;
	} return areas; };
	if (reset) return given.length ? place(emptyAreas(n)) : previous ? emptyAreas(n) : 'skip';
	if (!previous && !wanted && !given.length) return 'skip';
	const held = (previous?.areas.administrative ?? []).filter(id => !fixed.has(id));
	// An area whose geography a child map is linked to is not regrown: its footprint is that child's ground.
	const linked = new Set(out.childMaps.filter(binding => binding.continuity?.mode === 'linked').map(binding => binding.objectId));
	const kept = held.filter(id => object(id).placementState === 'pinned' || object(id).origin === 'authored' || linked.has(id));
	const usable = !previous || areasCurrent(input) && sameGround(ground(input), g), areas = emptyAreas(n);
	if (previous && !usable && (kept.length || previous.areas.semantic.length)) {
		if (!meshRegenerated) throw new Error('Pinned areas were drawn on an earlier mesh. Use Re-fit areas before regenerating them, or reset placements.');
		if (!given.length) {
			for (const id of [...previous.areas.administrative, ...previous.areas.semantic.map(area => area.objectId)]) object(id).needsAttention = AREA_REFIT;
			return 'retain';
		}
	}
	place(areas);
	const lost = new Set<string>();
	if (previous && !usable && given.length) {
		const settle = (id: string, allow: (cell: number) => boolean, put: (cells: number[]) => void) => {
			const target = object(id), cells = sitesWithin(g, target.geometry, allow), polygons = cells.length ? areaPolygons(g.mesh, cells) : [];
			if (!cells.length || !validAreas(polygons)) { target.geometry = null; target.placementState = 'unplaced'; target.needsAttention = NO_GROUND; lost.add(id); return; }
			put(cells); target.geometry = { type: 'multipolygon', polygons }; if (target.needsAttention === AREA_REFIT) delete target.needsAttention;
		};
		for (const id of kept) settle(id, i => g.mask[i]! > 0 && areas.owner[i] === -1, cells => { const index = areas.administrative.push(id) - 1; for (const i of cells) areas.owner[i] = index; });
		for (const { objectId } of previous.areas.semantic) settle(objectId, () => true, cells => { areas.semantic.push({ objectId, cells }); });
	}
	if (previous && usable) {
		for (const id of kept) { const from = previous.areas.administrative.indexOf(id), index = areas.administrative.push(id) - 1; previous.areas.owner.forEach((owner, cell) => { if (owner === from && areas.owner[cell] === -1) areas.owner[cell] = index; }); }
		// A kept area gives way where a given one lies; without given areas nothing here changes.
		if (given.length) {
			if (areas.administrative.some((_, k) => !areas.owner.includes(k))) throw new Error('A pinned area lies wholly on the ground of an existing child map. Unpin or remove it first. No output was committed.');
			for (const id of kept) { const index = areas.administrative.indexOf(id), geometry = geometryOf(g.mesh, areas.owner.flatMap((owner, cell) => owner === index ? [cell] : [])); if (JSON.stringify(geometry) !== JSON.stringify(object(id).geometry)) { if (geometry.type !== 'multipolygon' || !validAreas(geometry.polygons)) throw new Error('A pinned area cannot give way to the ground of an existing child map without touching itself at a corner. Edit it first. No output was committed.'); object(id).geometry = geometry; } }
		}
		areas.semantic = structuredClone(previous.areas.semantic);
	}
	const bound = new Set(out.childMaps.map(binding => binding.objectId)), generated = held.filter(id => !kept.includes(id)), movers = generated.filter(id => object(id).lorePath || bound.has(id));
	const dropped = new Set(generated.filter(id => !movers.includes(id))); out.objects = out.objects.filter(o => !dropped.has(o.id));
	// A completely divided map never leaves land over: when the kept areas already use up the count, one more is grown on what is free.
	const placed = kept.length - lost.size + given.length, growthKey = v2AreaGrowthKey(out.generator.seed, out.generator.v2!);
	// A Region or Country grows only as many divisions as its free land holds at this detail. A Fixed count it cannot hold refuses
	// instead of quietly making fewer; a Size-aware count is an estimate, so it is held to the capacity.
	let asked = completeDivision(out) ? Math.max(1, wanted - placed) : wanted - placed;
	// A large lake is shared among the areas on its shore. Where the free land is nothing but that lake, it is divided as land is.
	const large = largeWater(out), dry = (i: number) => areas.owner[i]! < 0 && g.mask[i]! > 0 && !large.has(i), shared = large.size > 0 && g.mask.some((_, i) => dry(i)), free = shared ? areas.owner.map((owner, i) => large.has(i) ? 0 : owner) : areas.owner;
	if (!handed.length && wanted - placed > 0 && (recipe.scale === 'region' || recipe.scale === 'country')) {
		const capacity = divisionCapacity(g.mask.reduce((sum, value, i) => sum + (value > 0 && free[i]! < 0 ? 1 : 0), 0));
		if (asked > capacity && recipe.divisions !== undefined) { const noun = recipe.scale === 'country' ? 'Regions' : 'divisions';
			throw new Error(`This map's land holds at most ${capacity} more ${noun} at ${recipe.detail} detail, at least two mesh cells each, and ${asked} were asked for. Raise Detail or lower the count. No output was committed.`); }
		if (asked > capacity) asked = Math.max(completeDivision(out) ? 1 : 0, capacity);
	}
	const grown = handed.length ? [] : (recipe.scale === 'world' ? growContinents : recipe.scale === 'continent' ? growNatural : growDivisions)(out, g, free, asked, growthKey, around.map(area => area.cells)), taken = new Set(out.objects.map(o => o.id)), stamp = hash(key).toString(16);
	if (shared && grown.length) shareWater(g, recipe.extent.widthKm / recipe.extent.heightKm, areas.owner, grown, large);
	// What each grown area is. Everywhere but on a Continent that is a Region. A Continent grows its Countries and its direct
	// Regions as one division of the land that is left and then says which is which: the direct Regions the recipe still asks
	// for are the areas that stand highest, the ground a Country is least likely to hold; the others are Countries. Land left
	// over when both counts are used up belongs to no Country, which is what a direct Region is.
	const grownKinds = grown.map(() => kinds[0]!);
	if (recipe.scale === 'continent') {
		const has = (kind: string) => [...kept.filter(id => !lost.has(id)), ...given.map(area => area.objectId)].filter(id => object(id).kind === kind).length;
		const countries = Math.max(0, wanted - recipe.regions - has('country')), direct = countries ? Math.min(grown.length, Math.max(0, recipe.regions - has('region'))) : grown.length;
		const heights = out.layers.find(l => l.kind === 'elevation')?.simulation, level = (cells: number[]) => heights?.kind === 'elevation' ? cells.reduce((sum, i) => sum + heights.heights[i]!, 0) / cells.length : 0;
		const wild = new Set(grown.map((cells, i) => ({ i, level: level(cells) })).sort((a, b) => b.level - a.level || a.i - b.i).slice(0, direct).map(item => item.i));
		grown.forEach((_, i) => { grownKinds[i] = wild.has(i) ? 'region' : 'country'; });
	}
	childCompatibleAreas(out, g, grown, grownKinds, growthKey);
	// A generated area that already has Lore or a child map keeps its identity and takes a new footprint of its own kind, in order.
	const waiting = [...movers], moverFor = (kind: string) => { const at = waiting.findIndex(id => (kinds.includes(object(id).kind) ? object(id).kind : kinds[0]!) === kind); return at < 0 ? undefined : waiting.splice(at, 1)[0]; };
	grown.forEach((cells, i) => {
		const geometry = geometryOf(g.mesh, cells); if (geometry.type !== 'multipolygon' || !validAreas(geometry.polygons)) throw new Error('A generated division touches itself at a corner. Reroll the areas or change the seed. No output was committed.');
		const kind = grownKinds[i]!, moved = moverFor(kind);
		let id = moved ?? `generated-${kind}-${stamp}-${i}`; for (let suffix = 1; !moved && taken.has(id); suffix++) id = `generated-${kind}-${stamp}-${i}-${suffix}`;
		const index = areas.administrative.push(id) - 1; for (const cell of cells) areas.owner[cell] = index;
		if (moved) { const mover = object(id); mover.geometry = geometry; mover.placementState = 'generated'; delete mover.needsAttention; }
		else { taken.add(id); out.objects.push({ id, kind, origin: 'generated', geometry, placementState: 'generated' }); }
	});
	for (const id of waiting) { const mover = object(id); mover.geometry = null; mover.placementState = 'unplaced'; mover.needsAttention = 'No division is available for this Location.'; }
	return areas;
}

/** Strict load boundary for the area topology: exact shape, valid references, and, while the ownership refers to the
 * current mesh, administrative cells on land and every area's stored outline equal to the canonical outline of its
 * cells. A layer left on an earlier mesh is checked for internal consistency only; its geometry stays as accepted. */
export function validateAreas(doc: MapDocument): void {
	const fail = (message: string): never => { throw new Error(`Map needs repair: area topology ${message}`); };
	// A V2 area is a MultiPolygon object. Points, and the plain polygon objects an earlier document may hold, are not areas and are left alone.
	const layer = doc.layers.find(l => l.kind === 'subdivisions'), shaped = doc.objects.filter(o => o.geometry?.type === 'multipolygon');
	if (doc.layers.some(l => l.areas !== undefined && l !== layer)) fail('belongs to the areas layer only.');
	if (!layer) { if (shaped.length) fail('is missing for an area object.'); return; }
	const areas: unknown = layer.areas, record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
	if (layer.partition !== undefined || layer.features.length || !record(areas) || Object.keys(areas).some(k => !['siteCount', 'owner', 'administrative', 'semantic'].includes(k))) fail('has an unsupported shape.');
	const { siteCount, owner, administrative, semantic } = areas as MapAreas, id = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]+$/u.test(v);
	if (!Number.isSafeInteger(siteCount) || siteCount < 3 || !Array.isArray(owner) || owner.length !== siteCount || !Array.isArray(administrative) || !administrative.every(id) || !Array.isArray(semantic)) fail('has invalid ownership.');
	if (owner.some(k => !Number.isInteger(k) || k < -1 || k >= administrative.length)) fail('references a missing area.');
	const used = new Set(owner); if (administrative.some((_, k) => !used.has(k))) fail('holds an area without cells.');
	const ids = new Set<string>(administrative); if (ids.size !== administrative.length) fail('lists an area twice.');
	for (const area of semantic as unknown[]) {
		if (!record(area) || Object.keys(area).some(k => k !== 'objectId' && k !== 'cells') || !id(area.objectId) || ids.has(area.objectId) || !Array.isArray(area.cells) || !area.cells.length) fail('has an invalid semantic area.');
		const cells = (area as { cells: unknown[] }).cells;
		if (cells.some((cell, k) => !Number.isInteger(cell) || (cell as number) < 0 || (cell as number) >= siteCount || k > 0 && (cell as number) <= (cells[k - 1] as number))) fail('has unordered or outside semantic cells.');
		ids.add((area as { objectId: string }).objectId);
	}
	for (const objectId of ids) if (doc.objects.find(o => o.id === objectId)?.geometry?.type !== 'multipolygon') fail('owner is missing or has no footprint.');
	if (shaped.some(o => !ids.has(o.id))) fail('is missing for an area object.');
	// A Continent's administrative areas are Countries and direct Regions: the kind says which, and nothing else is one.
	if (doc.generator.v2?.recipe.scale === 'continent' && administrative.some(objectId => !administrativeKinds(doc).includes(doc.objects.find(o => o.id === objectId)!.kind))) fail('holds an administrative area that is neither a Country nor a Region.');
	// A World's are Continents and nothing else: what a Continent is stays explicit, whatever landmass it lies on.
	if (doc.generator.v2?.recipe.scale === 'world' && administrative.some(objectId => doc.objects.find(o => o.id === objectId)!.kind !== 'continent')) fail('holds an administrative area that is not a Continent.');
	if (!areasCurrent(doc)) return;
	const g = ground(doc), listed = areas as MapAreas;
	if (owner.some((k, cell) => k >= 0 && g.mask[cell]! <= 0)) fail('claims open sea for an administrative area.');
	for (const objectId of ids) if (JSON.stringify(doc.objects.find(o => o.id === objectId)!.geometry) !== JSON.stringify(geometryOf(g.mesh, cellsIn(listed, objectId)!))) fail('outline differs from its cell ownership.');
}

/** Authored image polygons are the area's geometry itself; no cells or procedural layer is invented.
 * Shared role, selection, Lore, unplacement and child workflows consume this same object. */
export function setAreaPolygon(doc: ImageMapDocument, edit: { objectId: string; polygons: PolygonArea[]; create?: { role: AreaRole; kind: string } }): string[] {
 const object = doc.objects.find(o => o.id === edit.objectId), role = areaRole(doc, edit.objectId) ?? edit.create?.role, kind = object?.kind ?? edit.create?.kind;
 if (!role || !kind || !object && !/^[a-zA-Z0-9_-]+$/u.test(edit.objectId) || object?.geometry && !object.areaRole) throw new Error('Choose an area or an Unplaced Location.');
 if (role === 'administrative' ? !administrativeKinds(doc).includes(kind) : !(SEMANTIC_AREA_KINDS as readonly string[]).includes(kind)) throw new Error('Location Kind does not match this area role.');
 if (!validAreas(edit.polygons) || edit.polygons.reduce((sum, p) => sum + p.outer.length + p.holes.reduce((n, h) => n + h.length, 0), 0) > 2048) throw new Error('Draw a valid area with at most 2,048 vertices.');
 const neighbours = role === 'administrative' ? doc.objects.filter(o => o.id !== edit.objectId && o.areaRole === role && o.geometry?.type === 'multipolygon' && polygonsOverlap(edit.polygons, o.geometry.polygons)) : [];
 const updates = neighbours.map(object => { const polygons = paintAreaPolygons(object.geometry?.type === 'multipolygon' ? object.geometry.polygons : [], edit.polygons, true); if(!polygons.length)throw new Error('This edit would take the whole neighbouring area. Unplace or remove that area deliberately first.');if(!validAreas(polygons)||polygons.reduce((n,p)=>n+p.outer.length+p.holes.reduce((n,h)=>n+h.length,0),0)>2048)throw new Error('The shared border is too detailed. Use a simpler stroke.');return {object,polygons}; });
 const geometry = { type: 'multipolygon' as const, polygons: structuredClone(edit.polygons) };
 if (object) { object.geometry = geometry; object.areaRole = role; object.placementState = 'pinned'; delete object.needsAttention; }
 else doc.objects.push({ id: edit.objectId, kind, origin: 'authored', geometry, areaRole: role, placementState: 'pinned' });
 for(const {object,polygons}of updates){object.geometry={type:'multipolygon',polygons};object.placementState='pinned';delete object.needsAttention;}
 return [edit.objectId,...updates.map(u=>u.object.id)];
}
