import { difference, intersection, union } from 'polyclip-ts';
import type { MapDocument, MapPoint } from '../maps-model';
import { areaCells, areaFootprint, areaPolygons, areasLayer, edgeNeighbours } from './maps-v2-areas';
import { contractOf, footprintHash, toParent, transformFootprint, type ContinuityTransform, type ProtectedGeography } from './maps-continuity';
import { bendOf, edgeBend, edgeFieldOf, type EdgeBend } from './maps-v2-edge-field';
import { inside, signedArea, type PolygonArea, type SimulationMesh } from './maps-v2-mesh';
import { INLAND_SEA, patchTransform } from './maps-v2-patches';
import { keptRings } from './maps-v2-rings';
import { validAreas } from './maps-v2-validation';

/** Which line a border of a parent's area has for its child map under link contract 2. The first that applies decides it, for both
 * sides: the outline of a child map that existed before the parent, the accepted line of an existing linked child, straight or
 * refined, and the parent's edge field (`maps-v2-edge-field.ts`).
 *
 * A line that is already decided is never followed edge by edge: the neighbours' ground is laid over it through the field, a few
 * cells deep, and the decided outline is taken out of it. Two areas beside such a neighbour therefore meet it, and each other, without
 * a gap, wherever the field would have put their own corner. All coordinates are the parent's. */
export interface AreaOutline { polygons: PolygonArea[]; hash: string; /** The edge field alone gives it, so nothing needs to be stored to have it again. */ plain: boolean; }
/** Cells the ground beside a decided line is laid over it: more than such a line and the parent's own cells can lie apart. */
const LAP = 3;
const SEA = -1, FOREIGN = -2, UNDIVIDED = -3, NONE = -9;
const snap = (v: number) => Math.min(1, Math.max(0, Math.round(v * 1e9) / 1e9 + 0));
type Multi = ReturnType<typeof union>;
const multi = (polygons: readonly PolygonArea[]): Multi => polygons.map(area => [area.outer, ...area.holes]);
/** Clipped geometry at schema precision, without the points rounding made equal or the pieces it flattened. */
function settled(made: Multi): PolygonArea[] {
	const ring = (points: readonly (readonly number[])[]): MapPoint[] => { const out: MapPoint[] = []; for (const p of points.slice(0, -1)) { const q: MapPoint = [snap(p[0]!), snap(p[1]!)], last = out[out.length - 1]; if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q); }
		while (out.length > 1 && out[0]![0] === out[out.length - 1]![0] && out[0]![1] === out[out.length - 1]![1]) out.pop(); return out; };
	const solid = (points: MapPoint[]) => points.length >= 3 && Math.abs(signedArea(points)) > 1e-12;
	const read = (parts: Multi) => parts.flatMap(rings => { const [outer, ...holes] = rings.map(ring); return outer && solid(outer) ? [{ outer, holes: holes.filter(solid) }] : []; }), out = read(made); if (!out.length || validAreas(out)) return out;
	// Where three lines meet, two pieces of what is left can touch in one point, which is no outline. A hair is taken out there.
	return read(difference(multi(out), ...touches(out).map(([x, y]): Multi => [[[[x - HAIR, y - HAIR], [x + HAIR, y - HAIR], [x + HAIR, y + HAIR], [x - HAIR, y + HAIR]]]])));
}
/** Half the gap where an outline would touch itself, as a share of the map: centimetres to decimetres. */
const HAIR = 2e-8;
/** Points where rings of these areas meet: a corner two of them share, or one that lies on another's edge. */
function touches(polygons: readonly PolygonArea[]): MapPoint[] {
	const rings = polygons.flatMap(area => [area.outer, ...area.holes]), seen = new Set<string>(), out: MapPoint[] = [], at = (p: MapPoint) => `${p[0]},${p[1]}`;
	for (const ring of rings) for (const p of ring) { if (seen.has(at(p))) out.push(p); seen.add(at(p)); }
	for (const ring of rings) ring.forEach((a, k) => { const b = ring[(k + 1) % ring.length]!, dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
		for (const other of rings) for (const p of other) { const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length; if (t > 0 && t < 1 && p !== a && p !== b && Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) < 2e-9) out.push(p); } });
	return out;
}
const boxOf = (polygons: readonly PolygonArea[]) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const area of polygons) for (const [x, y] of area.outer) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return [x0, y0, x1, y1] as const; };
const apart = (a: readonly PolygonArea[], b: readonly PolygonArea[]) => { const p = boxOf(a), q = boxOf(b); return p[2] < q[0] || q[2] < p[0] || p[3] < q[1] || q[3] < p[1]; };
export const holdsPoint = (polygons: readonly PolygonArea[], p: Readonly<MapPoint>): boolean => keptRings(polygons)?.holds(p) ?? polygons.some(area => inside([p[0], p[1]], area.outer) && !area.holes.some(hole => inside([p[0], p[1]], hole)));
/** The part of an area inside a rectangle; the same area when it lies wholly inside. Empty when nothing is left. */
export function withinBox(polygons: readonly PolygonArea[], [x0, y0, x1, y1]: readonly [number, number, number, number]): PolygonArea[] {
	const [a, b, c, d] = boxOf(polygons); if (a >= x0 && b >= y0 && c <= x1 && d <= y1) return [...polygons];
	return a > x1 || c < x0 || b > y1 || d < y0 ? [] : settled(intersection(multi(polygons), [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]]));
}
/** A child's frame as a rectangle of its parent, a hair inside it so that rounding on either map cannot lead out of it. */
export function frameBox(t: ContinuityTransform): [number, number, number, number] {
	const at = (km: number, k: 0 | 1) => km / t.parentKm[k]; return [Math.max(0, at(t.originKm[0], 0)), Math.max(0, at(t.originKm[1], 1)), Math.min(1, at(t.originKm[0] + t.childKm[0], 0)), Math.min(1, at(t.originKm[1] + t.childKm[1], 1))];
}
interface Ground { mesh: SimulationMesh; mask: number[]; owner: number[]; ids: string[]; foreign: Set<number>; }
function groundOf(parent: MapDocument): Ground {
	const d = parent.layers.find(layer => layer.kind === 'boundary')?.simulation, areas = areasLayer(parent)?.areas;
	if (d?.kind !== 'domain') throw new Error('Generate this map before its borders are handed to a child map.');
	return { mesh: d.mesh, mask: d.mask, owner: areas?.owner ?? d.mask.map(() => -1), ids: areas?.administrative ?? [], foreign: new Set(d.outside ?? []) };
}
/** The block that holds this area's child map as ground it was generated around, or undefined. */
export function ownBlock(parent: MapDocument, objectId: string): ProtectedGeography | undefined {
	const block = parent.generator.v2?.protected?.find(item => item.objectId === objectId); return block && parent.childMaps.some(item => item.objectId === objectId && item.childMapId === block.childMapId) ? block : undefined;
}
/** Such a child's own outline on this map. It is not rounded here: its own coordinates are the authority, and a road that ends on it must still end on it after the way back.
 * Where its sea is a large lake here, its share of that water belongs to it, up to its own shore. */
function blockOutline(parent: MapDocument, block: ProtectedGeography): PolygonArea[] {
	const own = ownShape(parent, block); if (block.sea !== 'lake') return own;
	const owner = areasLayer(parent)?.areas.owner, known = shared.get(block); if (owner && known?.owner === owner) return known.polygons;
	const water = shareOf(parent, block), polygons = water.length ? sound(settled(union(multi(own), multi(water)))) : own; if (owner) shared.set(block, { owner, polygons }); return polygons;
}
/** That share, no farther than the child's map reaches. */
function shareOf(parent: MapDocument, block: ProtectedGeography): PolygonArea[] {
	const lake = lakeOf(parent), cells = (areaCells(parent, block.objectId) ?? []).filter(i => lake.has(i)); return cells.length ? shoreAlone(parent, block, withinBox(waterOver(parent, block, new Set(cells)), frameBox(patchTransform(parent.generator.v2!.recipe, block)))) : [];
}
/** Seas that are enclosed on the child's own map, on this map. They stay what they are there, however near the lake they lie. */
const ownSeas = (parent: MapDocument, block: ProtectedGeography): PolygonArea[] => { const t = patchTransform(parent.generator.v2!.recipe, block); return block.anchors.flatMap(({ ref, geometry }) => ref.type === INLAND_SEA && geometry.shape === 'area' ? transformFootprint(geometry.polygons, t, 'parent') : []); };
const shoreAlone = (parent: MapDocument, block: ProtectedGeography, water: PolygonArea[]): PolygonArea[] => { const seas = ownSeas(parent, block); return seas.length && water.length ? sound(settled(difference(multi(water), multi(seas)))) : water; };
/** The outline such a child is given: its own exactly as its map has it, with its share of the lake that is its sea on this map. */
export function firstOutline(parent: MapDocument, block: ProtectedGeography): PolygonArea[] {
	const water = block.sea === 'lake' ? shareOf(parent, block) : [], own = structuredClone(block.footprint); return water.length ? sound(settled(union(multi(own), multi(transformFootprint(water, patchTransform(parent.generator.v2!.recipe, block)))))) : own;
}
const shared = new WeakMap<ProtectedGeography, { owner: readonly number[]; polygons: PolygonArea[] }>();
const lakeOf = (parent: MapDocument): Set<number> => { const d = parent.layers.find(layer => layer.kind === 'boundary')?.simulation; return new Set(d?.kind === 'domain' ? d.lake : []); };
/** Cells of a lake as they lie on this map, reaching in under the dry ground of the child whose shore it is. */
function waterOver(parent: MapDocument, block: ProtectedGeography, cells: ReadonlySet<number>): PolygonArea[] {
	const g = groundOf(parent), index = g.ids.indexOf(block.objectId), lake = lakeOf(parent), dry = (i: number) => g.owner[i] === index && !lake.has(i), touching = edgeNeighbours(g.mesh), from = new Map<number, boolean>(), first = g.mask.flatMap((_, i) => !dry(i) && touching[i]!.some(dry) ? [i] : []); for (const i of first) from.set(i, cells.has(i));
	for (let depth = 0, edge = first; depth < LAP; depth++) { const next: number[] = []; for (const i of edge) for (const j of touching[i]!) if (dry(j) && !from.has(j)) { from.set(j, from.get(i)!); next.push(j); } edge = next; }
	return bendOf(parent).outline(areaPolygons(g.mesh, [...new Set([...cells, ...[...from].flatMap(([i, wet]) => wet && dry(i) ? [i] : [])])].sort((a, b) => a - b)));
}
/** The water of such a lake inside a child's map, as that child is handed it: all of it that is not its own dry ground. */
export function shoreWater(parent: MapDocument, objectId: string, lake: readonly number[], box: readonly [number, number, number, number]): PolygonArea[] {
	const block = ownBlock(parent, objectId); return block ? shoreAlone(parent, block, sound(settled(difference(multi(withinBox(waterOver(parent, block, new Set(lake)), box)), multi(ownShape(parent, block)))))) : [];
}
function ownShape(parent: MapDocument, block: ProtectedGeography): PolygonArea[] {
	const t = patchTransform(parent.generator.v2!.recipe, block), at = (p: MapPoint): MapPoint => { const q = toParent(t, p); return [Math.min(1, Math.max(0, q[0])), Math.min(1, Math.max(0, q[1]))]; };
	return block.footprint.map(area => ({ outer: area.outer.map(at), holes: area.holes.map(hole => hole.map(at)) }));
}
/** The lines that are already decided on this map, by area: those of its linked child maps that the edge field alone would not give. A
 * link whose area was reshaped since decides nothing until its child takes the new border. */
function decided(parent: MapDocument, except: string): Map<number, PolygonArea[]> {
	const g = groundOf(parent), out = new Map<number, PolygonArea[]>();
	for (const binding of parent.childMaps) {
		const record = binding.continuity, index = g.ids.indexOf(binding.objectId); if (record?.mode !== 'linked' || index < 0 || binding.objectId === except) continue;
		const canonical = areaFootprint(parent, binding.objectId); if (canonical?.role !== 'administrative' || footprintHash(canonical.polygons) !== record.footprintHash) continue;
		const block = ownBlock(parent, binding.objectId);
		if (block) out.set(index, blockOutline(parent, block)); else if (contractOf(record) === 1) out.set(index, canonical.polygons); else if (record.outline) out.set(index, record.outline);
	}
	return out;
}
/** What each cell counts as when the areas in `fixed` are set aside: the ground nearest to it, across cell edges and `LAP` cells deep. */
function lapped(g: Ground, fixed: ReadonlySet<number>): number[] {
	const labels = g.owner.map((owner, i) => owner >= 0 ? fixed.has(owner) ? NONE : owner : g.foreign.has(i) ? FOREIGN : g.mask[i]! > 0 ? UNDIVIDED : SEA), touching = edgeNeighbours(g.mesh);
	let edge = labels.flatMap((label, i) => label !== NONE && touching[i]!.some(j => labels[j] === NONE) ? [i] : []);
	for (let depth = 0; depth < LAP; depth++) { const next: number[] = []; for (const i of edge) for (const j of touching[i]!) if (labels[j] === NONE) { labels[j] = labels[i]!; next.push(j); } edge = next; }
	return labels;
}
/** Bent areas that touch themselves nowhere; still invalid only where taking that point out does not help. */
export const sound = (polygons: PolygonArea[]): PolygonArea[] => !polygons.length || validAreas(polygons) ? polygons : settled(union(multi(polygons)));
function outlined(polygons: PolygonArea[], plain: boolean): AreaOutline {
	const clean = sound(polygons);
	if (!validAreas(clean)) throw new Error('This area’s natural border touches itself. Add or remove a cell of the area on this map and try again. Nothing was changed.');
	return { polygons: clean, hash: footprintHash(clean), plain };
}
/** The areas of a map as they are drawn on it where child maps existed first: such a child's border is its own outline, and its neighbours end at
 * it too. Along the coast everything keeps the map's own drawn shore. `draw` is the map's curve through a ring of cell edges. Only the areas
 * whose border is not simply that curve are returned. */
export function drawnAreas(parent: MapDocument, draw: (ring: MapPoint[]) => MapPoint[]): Map<string, PolygonArea[]> {
	const g = groundOf(parent), out = new Map<string, PolygonArea[]>(), kept = new Map((parent.generator.v2?.protected ?? []).flatMap(({ objectId }) => { const block = ownBlock(parent, objectId), index = g.ids.indexOf(objectId); return block && index >= 0 ? [[index, blockOutline(parent, block)] as const] : []; })); if (!kept.size) return out;
	const labels = lapped(g, new Set(kept.keys())), touching = edgeNeighbours(g.mesh), shape = (cells: number[]) => areaPolygons(g.mesh, cells).map(area => ({ outer: draw(area.outer), holes: area.holes.map(draw) })), cellsOf = (list: readonly number[], index: number) => list.flatMap((v, i) => v === index ? [i] : []);
	const beside = new Map([...kept.keys()].map(index => [index, new Set(cellsOf(g.owner, index).flatMap(i => touching[i]!.map(j => g.owner[j]!).filter(owner => owner >= 0 && !kept.has(owner))))])), drawn = new Map<number, Multi>();
	for (const index of new Set([...beside.values()].flatMap(list => [...list]))) { const made = difference(multi(shape(cellsOf(labels, index))), ...[...kept].filter(([id]) => beside.get(id)!.has(index)).map(([, polygons]) => multi(polygons))); drawn.set(index, made); out.set(g.ids[index]!, settled(made)); }
	for (const [index, near] of beside) if (near.size) { const all = shape(g.owner.flatMap((owner, i) => owner === index || near.has(owner) ? [i] : [])), least = .5 / g.mask.length; out.set(g.ids[index]!, settled(difference(multi(all), ...[...near].map(id => drawn.get(id)!))).filter(area => Math.abs(signedArea(area.outer)) >= least)); }
	return out;
}
/** Takes decided outlines out of a piece of ground. A scrap left beyond such a line that holds none of the area's own cells is that neighbour's water or border, not ground of this area. */
function without(parent: MapDocument, made: PolygonArea[], taken: readonly PolygonArea[][], cells: readonly number[]): PolygonArea[] {
	const near = taken.filter(polygons => !apart(polygons, made)); if (!near.length) return made;
	const g = groundOf(parent), bend = bendOf(parent), left = settled(difference(multi(made), ...near.map(multi))), least = .5 / g.mask.length, size = (area: PolygonArea) => Math.abs(signedArea(area.outer)) - area.holes.reduce((sum, hole) => sum + Math.abs(signedArea(hole)), 0);
	const sites = cells.map(i => bend.put(g.mesh.sites[i]!)); return left.filter(area => size(area) >= least || sites.some(p => holdsPoint([area], p)));
}
/** The outline a child map of this area is given now. */
export function planOutline(parent: MapDocument, objectId: string): AreaOutline {
	const block = ownBlock(parent, objectId); if (block) { const polygons = blockOutline(parent, block); return { polygons, hash: footprintHash(polygons), plain: false }; }
	const g = groundOf(parent), index = g.ids.indexOf(objectId), cells = areaCells(parent, objectId), bend = bendOf(parent); if (index < 0 || !cells?.length) throw new Error('Linked geography needs an administrative area with a current footprint.');
	const plain = outlined(bend.outline(areaPolygons(g.mesh, cells)), true), fixed = decided(parent, objectId); if (!fixed.size) return plain;
	const labels = lapped(g, new Set(fixed.keys())), own = labels.flatMap((label, i) => label === index ? [i] : []), made = without(parent, bend.outline(areaPolygons(g.mesh, own)), [...fixed.values()], cells);
	if (!made.length) throw new Error('The areas beside this one leave it no ground of its own. Nothing was changed.');
	const next = outlined(made, false); return next.hash === plain.hash ? plain : next;
}
/** The outline the area's linked child map has accepted, or null when it is linked to none that has one. */
export function acceptedOutline(parent: MapDocument, objectId: string): AreaOutline | null {
	const record = parent.childMaps.find(item => item.objectId === objectId)?.continuity; if (record?.mode !== 'linked' || contractOf(record) === 1 || !record.outlineHash) return null;
	if (record.outline) return { polygons: record.outline, hash: footprintHash(record.outline), plain: false };
	if (ownBlock(parent, objectId)) return planOutline(parent, objectId);
	const cells = areaCells(parent, objectId); if (!cells?.length) return null;
	return outlined(bendOf(parent).outline(areaPolygons(groundOf(parent).mesh, cells)), true);
}
const accepted = new WeakMap<MapDocument, Map<string, string | null>>();
/** The hash of that outline as this map gives it now, null without one or where none can be made. A stored map is frozen and always gives the same, so it is asked once for it. */
export function acceptedOutlineHash(parent: MapDocument, objectId: string): string | null {
	const known = Object.isFrozen(parent) ? accepted.get(parent) ?? new Map<string, string | null>() : null, held = known?.get(objectId); if (held !== undefined) return held;
	let hash: string | null; try { hash = acceptedOutline(parent, objectId)?.hash ?? null; } catch { hash = null; }
	if (known) { known.set(objectId, hash); accepted.set(parent, known); } return hash;
}
/** The ground some cells cover on the child, reaching over or up to an accepted line where they lie along it: `cells` with what beyond that line is nearer to them than to the cells `side` names. */
function along(parent: MapDocument, cells: readonly number[], side: (cell: number) => boolean, bend: Pick<EdgeBend, 'outline'> = bendOf(parent)): PolygonArea[] {
	const g = groundOf(parent), touching = edgeNeighbours(g.mesh), chosen = new Set(cells), label = g.mask.map((_, i) => chosen.has(i) ? 1 : side(i) ? 0 : NONE);
	let edge = label.flatMap((v, i) => v !== NONE && touching[i]!.some(j => label[j] === NONE) ? [i] : []);
	for (let depth = 0; depth < LAP; depth++) { const next: number[] = []; for (const i of edge) for (const j of touching[i]!) if (label[j] === NONE) { label[j] = label[i]!; next.push(j); } edge = next; }
	return bend.outline(areaPolygons(g.mesh, label.flatMap((v, i) => v === 1 ? [i] : [])));
}
/** Ground an area loses on this map, as it is cut from its child map: up to the child's accepted border, and through the edge field where the new border runs.
 * A child's own border can reach a little over its area's cells. What lies there goes with the lost cells beside it, unless a place both maps hold stands on it.
 * With `centred` the new border keeps clear of the middles of the cells on both sides: a map generated around its child reads from those middles which cells
 * are the child's, and must find again what it gave up. */
export function lostGround(parent: MapDocument, objectId: string, was: readonly number[], lost: readonly number[], centred = false): PolygonArea[] {
	const before = new Set(was), gone = new Set(lost), { mesh } = groundOf(parent), refs = parent.childMaps.find(item => item.objectId === objectId)?.continuity?.inheritedFeatureRefs ?? [];
	for (const ref of refs) { const g = ref.type === 'location' && ref.shape === 'point' ? parent.objects.find(object => object.id === ref.source.featureId)?.geometry : undefined; if (g?.type === 'point') { const { point } = g, cell = mesh.cells.findIndex(ring => inside(point, ring)); if (cell >= 0 && !gone.has(cell)) before.add(cell); } }
	if (!centred) return along(parent, lost, cell => before.has(cell));
	const beside = new Set(lost.flatMap(i => [i, ...mesh.neighbours[i]!])), { widthKm, heightKm } = parent.generator.v2!.recipe.extent, field = edgeFieldOf(parent);
	return along(parent, lost, cell => before.has(cell), edgeBend({ ...field, pins: [...field.pins, ...[...beside].map(i => mesh.sites[i]!)] }, widthKm, heightKm));
}
/** The outline of an area whose cells changed: the accepted one, unmoved wherever its cells did not change. `was` are the cells it was accepted for. */
export function reshapedOutline(parent: MapDocument, objectId: string, accepted: AreaOutline, was: readonly number[]): AreaOutline {
	if (accepted.plain) return planOutline(parent, objectId);
	const now = areaCells(parent, objectId) ?? [], before = new Set(was), after = new Set(now), gained = now.filter(i => !before.has(i)), lost = was.filter(i => !after.has(i)); let made: Multi = multi(accepted.polygons);
	if (gained.length) made = union(made, multi(along(parent, gained, cell => !before.has(cell))));
	if (lost.length) made = difference(made, multi(lostGround(parent, objectId, was, lost)));
	const left = without(parent, settled(made), [...decided(parent, objectId).values()], now); if (!left.length) throw new Error('The areas beside this one leave it no ground of its own. Nothing was changed.');
	return outlined(left, false);
}
/** Cells of a map as they lie on the child, cut to its frame. Only edges that can reach the frame once they are bent are walked: the rest is cut away. */
export function bentWithin(bend: EdgeBend, polygons: readonly PolygonArea[], box: readonly [number, number, number, number], cell: number, steps?: number): PolygonArea[] {
	const near = [box[0] - cell, box[1] - cell, box[2] + cell, box[3] + cell] as const, ring = (points: readonly MapPoint[]) => bend.ring(points, steps, near);
	return withinBox(polygons.map(area => ({ outer: ring(area.outer), holes: area.holes.map(ring) })), box);
}
/** All dry ground inside a child's frame, as the child is to read it: the parent's coast through the edge field. Null when the frame
 * shows no sea. It names no neighbour's accepted line: those come and go with other child maps, and a link must not ask for review because a map
 * was made beside it. */
export function groundInFrame(parent: MapDocument, objectId: string, t: ContinuityTransform): PolygonArea[] | null {
	const g = groundOf(parent), box = frameBox(t), around = 2.5 / Math.sqrt(g.mask.length), block = ownBlock(parent, objectId);
	// Where its coast is a large lake here, all the sea it has is what is enclosed on its own map, exactly as it lies there. This map's cells can be too coarse to part the two.
	if (block?.sea === 'lake') { const seas = ownSeas(parent, block); return seas.length ? sound(settled(difference(multi([{ outer: [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]], holes: [] }]), multi(seas)))) : null; }
	// A child that existed first is not handed its own coast back: beyond its outline lies what is nearest there.
	const labels = block ? lapped(g, new Set([g.ids.indexOf(objectId)])) : null, dry = (i: number) => labels ? labels[i] !== SEA : g.mask[i]! > 0 || g.foreign.has(i);
	const seen = g.mesh.cells.flatMap((cell, i) => cell.some(([x, y]) => x >= box[0] - around && x <= box[2] + around && y >= box[1] - around && y <= box[3] + around) ? [i] : []), cells = seen.filter(dry);
	if (cells.length === seen.length) return null;
	const ground = cells.length ? bentWithin(bendOf(parent), areaPolygons(g.mesh, cells), box, 1.5 / Math.sqrt(g.mask.length)) : [];
	// Around such a child there may be nothing but sea: then its own land is all the ground there is.
	return ground.length ? outlined(ground, true).polygons : withinBox(planOutline(parent, objectId).polygons, box);
}
