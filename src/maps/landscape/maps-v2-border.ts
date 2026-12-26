import { worldAtlas } from './maps-v2-recipe';
import { validateMap, type MapDocument, type MapFeature, type MapPoint } from '../maps-model';
import type { GenerationOptions } from './maps-generator';
import { generateMap } from '../generation/maps-generation';
import { planRegeneration, staleLayers } from '../generation/maps-regeneration';
import { areaCells, areaFootprint, areasCurrent, areasLayer, generatedFeature, refitAreas } from './maps-v2-areas';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { irregularMesh, meshRadius, type PolygonArea, type SimulationMesh } from './maps-v2-mesh';
import { v2CurrentKey, v2Dependencies, v2LayerKey, type GenerationV2, type V2Layer } from './maps-v2-recipe';
import { coverRevision } from './maps-v2-climate';
import { climateBand, elevationBand } from './maps-v2-taxonomy';
import { areas, bands, cooperative, locationGround, locationTargets, settlementData, simulation, terrainFields, waterLabels, type Domain } from './maps-region-v2';
import { placeLocations } from './maps-v2-locations';
import { protectedAreas } from './maps-country-v2';
import { connectedLocationIds, continuityOf, contractOf, establishContinuity, inheritedGeography, inheritedLocationId, isSeaDepth, mapExtent, setContinuity, territoryOf, toChild, toParent, yieldingPlaceIds, type ContinuityTransform, type InheritedGeography } from './maps-continuity';
import { acceptedOutline, reshapedOutline } from './maps-v2-outlines';
import { levelLakes, takesWaters } from './maps-v2-courses';
import { ringIndex } from './maps-v2-rings';
import { inheritedAreas, inheritedLatitude, parentAnchors, placeInherited, placeInheritedAreas } from './maps-v2-inheritance';
import { givenAreaCells, renewHandedAreas, reshapeGenerated } from './maps-natural-areas';
import { generateForestAreas } from './maps-forest';
import { beyondBorder, placeCells } from './maps-v2-protection';
import { releaseBlock } from './maps-v2-sync';
import { transportRoutes } from '../routes/maps-route-continuity';
import { releaseRouteLocation } from '../routes/maps-route-updates';
import { routesLayer } from '../routes/maps-routes';

/** **Regenerate border**: a linked child map takes the border its area has on the parent map now, and keeps everything else.
 *
 * The parent's area is the authority of a linked child's footprint, whichever map existed first. When that area was reshaped
 * on the parent, the child is not rebuilt: land the area gave up becomes ground the child does not own, exactly as an
 * inward border move cuts it, and ground the area gained is added. Where the added ground lies beyond the child's frame,
 * the frame grows to hold it: the child keeps every one of its mesh sites at the same physical place, new sites are
 * sampled around them at the same density, and the new cells take the parent's land, sea and relief.
 *
 * Kept, cell for cell: the land and sea of every cell the border did not cross, every height, and the climate. Derived
 * again over the whole map, from those kept fields, by the map's own generator: drainage and lakes, rivers, and terrain
 * cover. They are the same simulation on the same heights, so they agree with what was there except where new ground
 * changes what flows or grows. Places keep their physical position; areas keep their outlines and are fitted to the mesh.
 *
 * The link keeps its contract: most of the map was made under it, and new ground must meet the old.
 *
 * Afterwards the pair is an ordinary linked pair: the child holds the copy of what the parent hands down, and the parent
 * keeps the area like any linked area. A parent that was generated *around* this child stops holding it as fixed ground:
 * that block described the child's old frame, and the area on the parent is what the two maps now agree on.
 *
 * Pure with respect to storage: accepted documents in, the two documents to save out. Not supported yet, and refused in
 * words: a child beneath a World (its frame's width depends on its latitude, so sites cannot keep their place when the
 * frame grows), and a frame that must grow on a map that has linked child maps of its own (their ground would move). */
export interface BorderFit { objectId: string; parent: MapDocument; child: MapDocument; link: (parent: MapDocument, saved: MapDocument) => MapDocument;
	/** Cells that became this map's land, and land cells that became ground it does not own. */ added: number; cut: number;
	/** The frame the map has now, when it had to grow. */ grown: [number, number] | null; /** Kept placements that now lie beyond the border. */ flagged: number; /** Places made on the gained ground. */ placed: number; }
const MAX_SITES = 30000, PHYSICAL = ['boundary', 'elevation', 'water', 'rivers'] as const;
/** Whether a place lies in an outline that is asked for every cell of a map: through its index, because walking thousands of points for each cell held Obsidian up for seconds. */
const holder = (footprint: readonly PolygonArea[]): ((p: Readonly<MapPoint>) => boolean) => { const rings = ringIndex(footprint); return p => rings.holds(p); };
const clamp = (v: number) => Math.max(0, Math.min(1, v));
/** The value of a scattered field at a point: the inverse-distance blend of its four nearest samples, in physical space. */
function fieldAt(samples: readonly { point: MapPoint; value: number }[], aspect: number, nearest = false): (p: MapPoint) => number {
	return p => {
		const best: [number, number][] = [];
		for (const s of samples) { const d = ((s.point[0] - p[0]) * aspect) ** 2 + (s.point[1] - p[1]) ** 2; if (best.length < 4 || d < best[best.length - 1]![0]) { best.push([d, s.value]); best.sort((a, b) => a[0] - b[0]); if (best.length > 4) best.pop(); } }
		if (!best.length) return 0; if (nearest || best[0]![0] < 1e-18) return best[0]![1];
		let sum = 0, weight = 0; for (const [d, value] of best) { sum += value / d; weight += 1 / d; } return sum / weight;
	};
}
/** A field on the grown mesh that is the kept field on the old cells and, on the new ones, `fresh` drawn towards what the old
 * cells beside them hold: the difference between kept and fresh at the nearest old cell, fading with every cell outward. */
function continued(mesh: SimulationMesh, kept: readonly number[], fresh: (i: number) => number, low = 0, high = 1): number[] {
	const n = mesh.sites.length, old = kept.length, out = new Array<number>(n), carry = new Array<number>(n).fill(0), seen = new Array<boolean>(n).fill(false), queue: number[] = [];
	for (let i = 0; i < old; i++) { out[i] = kept[i]!; carry[i] = kept[i]! - fresh(i); seen[i] = true; queue.push(i); }
	for (let k = 0; k < queue.length; k++) for (const j of mesh.neighbours[queue[k]!]!) if (!seen[j]) { seen[j] = true; carry[j] = carry[queue[k]!]! * .72; queue.push(j); }
	for (let i = old; i < n; i++) out[i] = Math.max(low, Math.min(high, fresh(i) + carry[i]!));
	return out;
}
function linked(parent: MapDocument, child: MapDocument): { held: InheritedGeography; objectId: string } {
	const held = child.generator.v2?.inherited, objectId = held?.parentObjectId ?? '', binding = parent.childMaps.find(item => item.objectId === objectId);
	if (!held || held.parentMapId !== parent.mapId || binding?.childMapId !== child.mapId || continuityOf(parent, objectId)?.mode !== 'linked') throw new Error('This map’s geography is not linked to this parent map.');
	return { held, objectId };
}
/** The frame a child needs for its area as it is now: its present frame, widened only as far as the area with its margin
 * reaches beyond it, and never beyond the parent map. Null when the present frame already holds the area. */
function grownFrame(footprint: readonly PolygonArea[], t: ContinuityTransform): ContinuityTransform | null {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const area of footprint) for (const [x, y] of area.outer) { x0 = Math.min(x0, x * t.parentKm[0]); x1 = Math.max(x1, x * t.parentKm[0]); y0 = Math.min(y0, y * t.parentKm[1]); y1 = Math.max(y1, y * t.parentKm[1]); }
	const old = [t.originKm[0], t.originKm[1], t.originKm[0] + t.childKm[0], t.originKm[1] + t.childKm[1]] as const;
	if (x0 >= old[0] - 1e-6 && y0 >= old[1] - 1e-6 && x1 <= old[2] + 1e-6 && y1 <= old[3] + 1e-6) return null;
	// Room beside the added ground, as a new child's frame has it; a side the area does not reach stays where it is.
	const pad = Math.max(x1 - x0, y1 - y0) * .08, metres = (v: number) => Math.round(v * 1000) / 1000;
	let left = metres(Math.max(0, x0 < old[0] ? x0 - pad : old[0])), top = metres(Math.max(0, y0 < old[1] ? y0 - pad : old[1])), right = metres(Math.min(t.parentKm[0], x1 > old[2] ? x1 + pad : old[2])), bottom = metres(Math.min(t.parentKm[1], y1 > old[3] ? y1 + pad : old[3]));
	// A map is at most four times as wide as it is high, or as high as it is wide: the shorter side grows evenly where the parent has room.
	const widen = (a: number, b: number, need: number, limit: number): [number, number] => { const more = (need - (b - a)) / 2; return more <= 0 ? [a, b] : [metres(Math.max(0, a - more)), metres(Math.min(limit, b + more))]; };
	[left, right] = widen(left, right, (bottom - top) / 4, t.parentKm[0]); [top, bottom] = widen(top, bottom, (right - left) / 4, t.parentKm[1]);
	return { originKm: [left, top], parentKm: [t.parentKm[0], t.parentKm[1]], childKm: [metres(right - left), metres(bottom - top)] };
}

function followAreas(doc: MapDocument, since: number | undefined): void {
	const layer = areasLayer(doc); if (layer && since !== undefined) for (const other of doc.layers) for (const reference of other.dependsOn) if (reference.layerId === layer.id && reference.revision === since) reference.revision = layer.revision;
}
/** The natural and linked areas the parent hands down, as they are now, on a map whose own areas follow its mesh. What was current on
 * the areas stays current: they are part of what the map is given, not an edit of it. `since` is the areas' revision those layers name. */
function takeAreas(doc: MapDocument, before: InheritedGeography, inherited: InheritedGeography, parent: MapDocument, gained: ReadonlySet<number>, since = areasLayer(doc)?.revision): MapDocument {
	if (areasLayer(doc) && !areasCurrent(doc)) return placeInheritedAreas(doc, inheritedAreas(parent, inherited));
	renewHandedAreas(doc, before.anchors, locationGround(doc), gained);
	followAreas(doc, since);
	return placeInheritedAreas(doc, inheritedAreas(parent, inherited));
}
/** Generated places for ground a map has just gained, as many as that share of its land asks for beside what the parent handed
 * down there. Every place the map had stays exactly where it is, which generating the Locations again would not do. A city
 * is the parent's to place: both maps show it. */
function placesOnGained(doc: MapDocument, gained: readonly number[]): MapDocument['objects'] {
	if (!gained.length || doc.scale !== 'region' && doc.scale !== 'country') return [];
	const g = locationGround(doc), fresh = new Set(gained), land = g.mask.filter(v => v > 0).length, share = gained.filter(i => g.mask[i]! > 0).length / (land || 1), wanted = locationTargets(doc, g), at = cellLocator(g.mesh, g.aspect), key = `${doc.generator.seed}:border:${doc.generator.v2!.inherited!.continuityRevision}`;
	const points = doc.objects.flatMap(object => object.geometry?.type === 'point' ? [{ kind: object.kind, point: object.geometry.point }] : []), count = (kind: string, all: number) => Math.max(0, Math.round(all * share) - points.filter(item => item.kind === kind && fresh.has(at.at(item.point))).length);
	// Woods of its own on that ground, clear of those the map already has, count towards its natural features as they do everywhere.
	const drawn = areasLayer(doc)?.revision, woods = generateForestAreas(doc, g, key, Math.round(Math.ceil(wanted.naturalFeatures / 2) * share), new Set([...g.mask.flatMap((_, i) => fresh.has(i) ? [] : [i]), ...givenAreaCells(doc)]));
	followAreas(doc, drawn);
	const places = placeLocations({ ...g, reserved: new Set(g.mask.flatMap((_, i) => fresh.has(i) ? [] : [i])) }, { city: 0, village: count('village', wanted.villages), 'natural-feature': Math.max(0, count('natural-feature', wanted.naturalFeatures) - woods), site: count('site', wanted.sites) }, key, points.map(item => item.point));
	const taken = new Set(doc.objects.map(object => object.id));
	return (['village', 'natural-feature', 'site'] as const).flatMap(kind => places[kind].map((point, i) => { let n = i, id = ''; do id = `generated-${kind}-b${doc.generator.v2!.inherited!.continuityRevision}-${n++}`; while (taken.has(id)); taken.add(id);
		return { id, kind, origin: 'generated' as const, geometry: { type: 'point' as const, point }, placementState: 'generated' as const, ...settlementData(kind, doc.scale, key, id, i) }; }));
}

export async function fitBorder(parent: MapDocument, child: MapDocument, options: GenerationOptions): Promise<BorderFit> {
	const { held, objectId } = linked(parent, child), record = continuityOf(parent, objectId)!, config = child.generator.v2!, scale = config.recipe.scale;
	const name = scale.charAt(0).toUpperCase() + scale.slice(1), footprint = areaFootprint(parent, objectId), parentKm = mapExtent(parent), t0 = held.transform;
	if (footprint?.role !== 'administrative') throw new Error('The area this map belongs to has no footprint on its parent map now. Place it there first.');
	if (!child.layers.length) throw new Error('Generate this map before fitting its border.');
	const stale = staleLayers(child).filter(kind => (PHYSICAL as readonly string[]).includes(kind)); if (stale.length) throw new Error(`This map has stale layers (${stale.join(', ')}). Regenerate them before its border is fitted.`);
	if (worldAtlas(parent)) throw new Error('The border of a Continent beneath a World cannot be regenerated on its own yet: on the atlas a frame’s width depends on its latitude. Use Sync from parent, or change the border on the Continent’s own map.');
	if (!parentKm || parentKm[0] !== t0.parentKm[0] || parentKm[1] !== t0.parentKm[1] || mapExtent(child)![0] !== t0.childKm[0] || mapExtent(child)![1] !== t0.childKm[1]) throw new Error('A map’s physical extent changed since these maps were linked. Use Sync from parent to take the area as it is now.');
	const { cancel, checkpoint } = cooperative(options); cancel();
	// Under contract 2 the border is the refined one: the accepted line wherever the area's cells did not change, the parent's edge field where they did.
	// A block the parent held for this map ends here, so what it hands down is read without it.
	const contract = contractOf(record), next = releaseBlock(parent, objectId), source = contract === 1 ? parent : next, accepted = contract === 1 ? null : acceptedOutline(parent, objectId);
	const covered = holder(held.footprint), was = accepted ? simulation(parent, 'boundary', 'domain').mesh.sites.flatMap((p, i) => covered(toChild(t0, p)) ? [i] : []) : [], outline = accepted ? reshapedOutline(source, objectId, accepted, was) : undefined;
	const t1 = grownFrame([...footprint.polygons, ...outline?.polygons ?? []], t0) ?? t0, grown = t1 !== t0;
	if (grown && (child.childMaps.some(binding => binding.continuity?.mode === 'linked') || config.protected?.length)) throw new Error(`The enlarged area reaches beyond this map’s frame, and this ${name} has linked child maps of its own whose ground would move with the frame. That is not supported yet: keep the area inside the ground this map shows (${t0.childKm[0].toLocaleString()} × ${t0.childKm[1].toLocaleString()} km), or detach those child maps first. Nothing was changed.`);
	const d0 = simulation(child, 'boundary', 'domain'), e0 = simulation(child, 'elevation', 'elevation'), n0 = d0.mask.length, aspect0 = t0.childKm[0] / t0.childKm[1], aspect1 = t1.childKm[0] / t1.childKm[1];
	// Old child coordinates → the same physical place in the frame the map has now.
	const move = (p: Readonly<MapPoint>): MapPoint => grown ? toChild(t1, toParent(t0, p)).map(clamp) as MapPoint : [p[0], p[1]];
	let mesh = d0.mesh;
	if (grown) {
		const target = Math.round(n0 * (t1.childKm[0] * t1.childKm[1]) / (t0.childKm[0] * t0.childKm[1]));
		if (target > MAX_SITES) throw new Error(`With the added ground this map would need ${target.toLocaleString()} cells at its present detail, and a map holds at most ${MAX_SITES.toLocaleString()}. Enlarge the area less, or regenerate this map at a coarser detail first. Nothing was changed.`);
		const corner = move([0, 0]), far = move([1, 1]), pad = meshRadius(target, aspect1) * .5;
		mesh = await irregularMesh(`${child.generator.seed}:border:${record.continuityRevision + 1}`, target, aspect1, checkpoint, { sites: d0.mesh.sites.map(p => { const q = move(p); return [q[0] * aspect1, q[1]] as MapPoint; }),
			keepOut: [[corner[0] * aspect1 - pad, corner[1] - pad, far[0] * aspect1 + pad, far[1] + pad]] });
	}
	const n = mesh.sites.length, inherited = inheritedGeography(source, objectId, t1, parentAnchors(source, objectId, t1, contract, outline), record.continuityRevision + 1, contract, outline);
	// A generated place on ground the area gave up is the neighbour's now, and goes from this map.
	const yielding = yieldingPlaceIds(child), left = new Set<string>();
	for (const anchor of held.anchors) if (anchor.ref.type === 'location' && anchor.geometry.shape === 'point') {
		const renewed = inherited.anchors.find(a => a.ref.id === anchor.ref.id);
		if (!renewed && yielding.has(inheritedLocationId(anchor))) { left.add(inheritedLocationId(anchor)); continue; }
		if (!renewed) throw new Error('This border would exclude a connected Location. Detach geography or keep its ground. Nothing was changed.');
		if (anchor.objectId) renewed.objectId = anchor.objectId;
	}
	const latitude = inheritedLatitude(parent, t1); if (latitude) inherited.latitude = latitude;
	const field = (type: string) => { const g = inherited.anchors.find(anchor => anchor.ref.type === type)?.geometry; return g?.shape === 'field' ? g.samples : []; };
	const nearest = fieldAt(field('land'), aspect1, true), coasts = inherited.anchors.flatMap(({ ref, geometry }) => ref.type === 'coast' && geometry.shape === 'area' ? [holder(geometry.polygons)] : []);
	const landAt = (p: MapPoint) => outline ? !coasts.length || coasts.some(dry => dry(p)) ? 1 : 0 : nearest(p), heightAt = fieldAt(field('elevation'), aspect1), border = territoryOf(inherited), before = territoryOf(held).map(area => ({ outer: area.outer.map(move), holes: area.holes.map(hole => hole.map(move)) })), inBorder = holder(border), inBefore = holder(before); await checkpoint();
	// What each cell is. An old cell changes only where the border crossed it: it lay in the area and no longer does, or the reverse.
	const beyond = new Set(d0.outside ?? []), placed = new Set(outline ? placeCells(child, p => !inBorder(move(p))) : []), mask = new Array<number>(n), outside: number[] = [], gained: number[] = [], lost: number[] = [];
	for (let i = 0; i < n; i++) {
		const p = mesh.sites[i]!, now = inBorder(p); if (i % 512 === 0) await checkpoint();
		if (i < n0) { const v = d0.mask[i]!, was = inBefore(p);
			if (v > 0 && was && !now && !placed.has(i)) { mask[i] = -1; outside.push(i); lost.push(i); }
			else if (beyond.has(i) && now && !was) { mask[i] = 1; gained.push(i); }
			else { mask[i] = v; if (beyond.has(i)) outside.push(i); }
		} else if (now) { mask[i] = 1; gained.push(i); } else if (landAt(p) <= 0) mask[i] = -.3; else { mask[i] = -1; outside.push(i); }
	}
	const refs = inherited.anchors.map(anchor => anchor.ref);
	const link = (bound: MapDocument, saved: MapDocument) => setContinuity(bound, objectId, establishContinuity(bound, objectId, saved, t1, refs, outline));
	const restate = (doc: MapDocument, from: GenerationV2, to: GenerationV2, kinds: readonly string[]) => { for (const layer of doc.layers) if (kinds.includes(layer.kind) && layer.generatedWith?.key === v2CurrentKey(doc.generator.seed, from, layer)) layer.generatedWith.key = v2CurrentKey(doc.generator.seed, to, layer); doc.generator.v2 = to; };
	let out = structuredClone(child); const all = out.layers.map(layer => layer.kind);
	for (const id of left) { out = releaseRouteLocation(out, id); out.objects = out.objects.filter(object => object.id !== id); }
	if (!gained.length && !lost.length) {
		// The border is where it was: the map takes the renewed copy of what its parent hands down and nothing else changes but the depths of its sea, which are drawn from that copy alone.
		if (inherited.anchors.some(anchor => isSeaDepth(anchor.ref.type))) out.layers.find(layer => layer.kind === 'water')!.features = await areas(d0, waterLabels(d0, simulation(child, 'water', 'drainage'), aspect0, inherited), 'water', checkpoint);
		placeInherited(out, parent, inherited); restate(out, config, { ...config, inherited }, all);
		out = takeAreas(out, held, inherited, parent, new Set()); validateMap(out);
		return { objectId, parent: next, child: out, link, added: 0, cut: 0, grown: null, flagged: 0, placed: 0 };
	}
	if (!mask.some(v => v > 0)) throw new Error(`This would leave the ${name}’s own map without any land. Nothing was changed.`);
	const fixed = new Set((config.protected ?? []).flatMap(block => areaCells(child, block.objectId) ?? []));
	if (lost.some(i => fixed.has(i))) throw new Error(`That ground belongs to an area of this ${name} that has a map of its own. Change that area’s border on this map first. Nothing was changed.`);
	// Heights: every old cell keeps its own. New ground takes the parent's relief, drawn towards the heights the map has beside it.
	const parents: number[] = []; for (let i = 0; i < n; i++) { if (i % 128 === 0) await checkpoint(); parents.push(mask[i]! > -.5 && mask[i]! <= 0 ? 0 : heightAt(mesh.sites[i]!)); }
	const heights = continued(mesh, e0.heights, i => parents[i]!);
	// The large lake of a map that existed first stays that lake. Its parent shows only a coarse copy of it.
	const lake = d0.lake?.filter(i => mask[i]! > 0), known = new Set([...(lake ?? []), ...outside]), shore = d0.shore?.filter(i => known.has(i)), domain: Domain = { kind: 'domain', mesh, mask, landform: d0.landform, ...(outside.length ? { outside } : {}), ...(lake?.length ? { lake } : {}), ...(shore?.length ? { shore } : {}) };
	// A large lake of the parent stays on its level, also where its shore or its outlet came to this map or left it.
	if (takesWaters(inherited)) levelLakes(mesh, aspect1, mask, outside, inherited, heights, domain.lake);
	// Placements keep their physical place. One the author keeps that now lies beyond the border is flagged; a generated point nobody kept goes with its ground.
	const locator = cellLocator(d0.mesh, aspect0), gone = new Set(lost), bound = new Set(out.childMaps.map(binding => binding.objectId)), connected = connectedLocationIds(out), notice = beyondBorder(child.scale), routeBound = new Set(routesLayer(out)?.routes?.nodes.flatMap(n => n.objectId ? [n.objectId] : []) ?? []); let flagged = 0; const dropped: string[] = [];
	out.objects = out.objects.filter(object => {
		const g = object.geometry; if (!g || g.type === 'multipolygon') return true;
		const off = (g.type === 'point' ? [g.point] : g.points).some(p => gone.has(locator.at(p)));
		if (off && yielding.has(object.id) && !inherited.anchors.some(anchor => anchor.objectId === object.id)) { dropped.push(object.id); return false; }
		if (off && connected.has(object.id)) throw new Error('This border would exclude a connected Location. Detach geography or keep its ground. Nothing was changed.');
		if (off && object.origin === 'generated' && object.placementState === 'generated' && !object.lorePath && !bound.has(object.id) && !routeBound.has(object.id)) return false;
		if (off && object.needsAttention !== notice) { object.needsAttention = notice; flagged++; }
		return true;
	});
	for (const id of dropped) out = releaseRouteLocation(out, id);
	for (const object of out.objects) { const g = object.geometry; if (!g) continue;
		object.geometry = g.type === 'point' ? { type: 'point', point: move(g.point) } : g.type === 'multipolygon' ? { type: 'multipolygon', polygons: g.polygons.map(area => ({ outer: area.outer.map(move), holes: area.holes.map(hole => hole.map(move)) })) } : { type: g.type, points: g.points.map(move) }; }
	placeInherited(out, parent, inherited);
	const current = new Set(all.filter(kind => !staleLayers(child).includes(kind as V2Layer))), after: GenerationV2 = { ...config, recipe: { ...config.recipe, extent: { widthKm: t1.childKm[0], heightKm: t1.childKm[1] } }, inherited };
	if (after.recipe.scale === 'region') delete after.recipe.size;
	// A frame only grows on a map without linked child maps: the field its earlier links used was made for the old one.
	if (grown) delete after.edgeField;
	restate(out, config, after, all);
	transportRoutes(out, t0, t1);
	const layerOf = (kind: string) => out.layers.find(layer => layer.kind === kind)!, depends = (kind: string) => v2Dependencies(after.recipe)[kind as V2Layer].flatMap(upstream => { const layer = out.layers.find(item => item.kind === upstream); return layer ? [{ layerId: layer.id, revision: layer.revision }] : []; });
	const boundary = layerOf('boundary'); boundary.simulation = domain; boundary.revision++; boundary.features = await areas(domain, mask.map(v => v > 0 ? 'land' : ''), 'boundary', checkpoint); boundary.generatedWith!.key = v2LayerKey(out.generator.seed, after, 'boundary');
	const relief = layerOf('elevation'), ridges = e0.ridges.map(line => line.map(move));
	relief.simulation = { kind: 'elevation', heights, ridges, ...(e0.lineage ? { lineage: e0.lineage } : {}) }; relief.revision++; relief.dependsOn = depends('elevation'); relief.generatedWith!.key = v2LayerKey(out.generator.seed, after, 'elevation');
	relief.features = [...await areas(domain, bands(domain, heights.map((h, i) => mask[i]! > 0 ? elevationBand(h) : '')), 'elevation', checkpoint), ...ridges.map((points, i): MapFeature => ({ id: `v2-ridge-${i}`, kind: 'ridge', geometry: { type: 'polyline', points } }))];
	// Water, rivers and climate from the kept heights, by this map's own generator; then the climate of every old cell is put back, and terrain follows from it.
	const climate0 = simulation(child, 'climate', 'climate'), kept = climate0.temperature.length === n0 && current.has('climate');
	let made = await generateMap(out, planRegeneration(out, { requested: ['water', 'rivers', 'climate'] }), options);
	if (kept) {
		const layer = made.layers.find(item => item.kind === 'climate')!, c = layer.simulation; if (c?.kind !== 'climate') throw new Error('Climate was not generated.');
		const fresh = { temperature: [...c.temperature], moisture: [...c.moisture] };
		c.temperature = continued(mesh, climate0.temperature, i => fresh.temperature[i]!); c.moisture = continued(mesh, climate0.moisture, i => fresh.moisture[i]!);
		layer.features = await areas(domain, bands(domain, c.temperature.map((v, i) => mask[i]! > 0 ? climateBand(v) : '')), 'climate', checkpoint);
	}
	made = await generateMap(made, planRegeneration(made, { requested: ['terrain'] }), options);
	// The ground keeps the cover rules it was made by: a border is no reason for a saved tundra to turn into forest.
	const cover = out.layers.find(layer => layer.kind === 'terrain'), ruled = made.layers.find(layer => layer.kind === 'terrain');
	if (kept && cover?.generatedWith?.key && ruled?.generatedWith && coverRevision(cover.generatedWith.key)) {
		const key = v2CurrentKey(made.generator.seed, after, cover);
		if (key !== ruled.generatedWith.key) { ruled.generatedWith.key = key; ruled.features = await areas(domain, terrainFields(domain, simulation(made, 'elevation', 'elevation'), simulation(made, 'water', 'drainage'), simulation(made, 'climate', 'climate'), after.recipe, key).labels, 'terrain', checkpoint); }
	}
	// Layers that were current and were not made again are current for the map as it is now: generated places stay where they are.
	const done = new Set(['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain', 'subdivisions', 'routes']);
	for (const layer of made.layers) if (!done.has(layer.kind) && current.has(layer.kind)) { layer.dependsOn = v2Dependencies(after.recipe)[layer.kind as V2Layer].flatMap(upstream => { const item = made.layers.find(other => other.kind === upstream); return item ? [{ layerId: item.id, revision: item.revision }] : []; }); layer.generatedWith!.key = v2LayerKey(made.generator.seed, after, layer.kind as V2Layer); }
	// Areas keep their outlines and take the cells of the mesh that lie inside them; in a divided map the new land joins the areas beside it.
	// Generated forests, ranges and the areas the parent handed down are among them: the Locations that made them are not made again here.
	const fresh = new Set(gained), given = new Set(lost), divisions = areasLayer(made);
	if (divisions && !areasCurrent(made)) refitAreas(made, after.protected?.length ? protectedAreas(made) : []);
	if (divisions) {
		// Divisions that grew are something Locations are built on. The natural areas after them are not.
		const fitted = areasLayer(made)!.revision;
		const g = locationGround(made); made.objects = made.objects.filter(object => object.geometry || !generatedFeature(child, object.id));
		for (const { objectId, cells } of [...areasLayer(made)!.areas.semantic]) if (generatedFeature(made, objectId) && cells.some(i => given.has(i))) reshapeGenerated(made, g, objectId, cells.filter(i => !given.has(i)));
		made = takeAreas(made, held, inherited, parent, fresh, fitted);
	}
	const added = current.has('settlements') ? placesOnGained(made, gained) : []; made.objects.push(...added);
	validateMap(made);
	return { objectId, parent: next, child: made, link, added: gained.length, cut: lost.length, grown: grown ? [t1.childKm[0], t1.childKm[1]] : null, flagged, placed: added.length };
}
