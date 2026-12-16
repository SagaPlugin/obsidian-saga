import { climateAnchors } from './maps-v2-climate';
import { acceptRouteCrossings, regionRouteCrossings } from '../routes/maps-route-continuity';
import { routesLayer } from '../routes/maps-routes';
import { validateMap, type MapDocument, type MapFeature, type MapObject, type MapPoint } from '../maps-model';
import { areaCells, areaFootprint, areaPolygons, areaRole, areasCurrent, areasLayer } from './maps-v2-areas';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { featureLabels } from './maps-v2-mesh';
import { inside, signedArea, type Checkpoint, type PolygonArea } from './maps-v2-mesh';
import { validAreas } from './maps-v2-validation';
import { areas, riverPoints, runoff, settlementData, simulation, type RiverMouth } from './maps-region-v2';
import { staleLayers } from '../generation/maps-regeneration';
import { DEFAULT_COUNTRY_RECIPE, DEFAULT_CONTINENT_RECIPE, DEFAULT_WORLD_RECIPE, v2LayerKey } from './maps-v2-recipe';
import { dormantConfig } from '../influence/maps-influence';
import { dormantInfluence, restateRouteInputs } from '../influence/maps-influence-lifecycle';
import { geographySummaryReader, summaryPreferences } from './maps-v2-geography-summary';
import { clipLine, connectedLocationIds, continuityOf, establishContinuity, extractAnchors, inheritedGeography, inheritedLocationId, mapExtent, projectionHash, isRouteAnchor, setContinuity, toParent, transformFootprint,
	type AnchorExtractor, type AnchorSource, type ContinuityFeatureRef, type ContinuityStatus, type ContinuityTransform, type InheritedAnchor, type InheritedGeography, type ProtectedGeography } from './maps-continuity';
import { continuityStatus, inheritedAreas, parentAnchors, placeInherited, placeInheritedAreas } from './maps-v2-inheritance';
import { ownGround, patchTransform, protectedFrame, worldOffset } from './maps-v2-patches';

/** Bottom-up continuity: a child map that existed first becomes an area of a parent map generated around it. The pairs are
 * Region → Country, Country → Continent, Region → Continent (a direct Region, with no Country between) and Continent →
 * World; the text below says Region and Country for the first, and everything holds for the others unchanged. A World
 * measures a Continent's place on its atlas (`maps-world-projection.ts`), which `maps-v2-patches.ts` turns into the same transform.
 * - `upwardProjection` reads what the Country's scale shows of the Region. It is derived and changes nothing.
 * - `planProtection` gives the Country its area object, binding and protected block for each placed Region: the input a
 *   whole-Country generation runs on (`maps-country-v2.ts` treats the block as fixed ground).
 * - `planProtectedLinks` establishes, after that generation, the ordinary continuity record and the child's inherited
 *   block, exactly as a link made top-down has them. The Region's geography is not regenerated: it is already the ground
 *   the Country was generated around.
 * Pure: accepted documents in, plain data out. No second hierarchy and no second geometry authority: the binding names
 * the child, the Country's area is the footprint, and the protected block is the Country's own generation input. */
const PHYSICAL = ['boundary', 'elevation', 'water', 'rivers'] as const, physical = (kind: string) => (PHYSICAL as readonly string[]).includes(kind);
/** Samples along the longer side of a Region's coarse fields. A Country cell is rarely finer than a thirtieth of a Region. */
const SAMPLES = 32;
/** A lake smaller than this share of the Region's map is the Region's own detail. */
const VISIBLE_LAKE = .002;
/** The scale a child map is projected for. A map shows of its child only what matters at its own scale, so a Region placed
 * directly in a Continent is simplified further than one placed in a Country: coarser fields, its one greatest river and
 * only its large lakes. Its footprint and its kilometres are exact either way. */
export type ProjectionTarget = 'country' | 'continent' | 'world';
interface Significance { samples: number; lake: number; /** Only the greatest river. */ single: boolean; /** Crest lines are cut to the child's own land. */ clip: boolean; }
/** A World shows of a Continent what a Continent shows of a Country, a little coarser, and its broad climate too: the World's
 * own climate is made of latitude, and the cover a Continent's map shows is that Continent's to say. */
const significance = (child: MapDocument, target: ProjectionTarget): Significance => target === 'world' ? { samples: 24, lake: .004, single: false, clip: false }
	: child.scale === 'region' && target === 'continent' ? { samples: 16, lake: .01, single: true, clip: false }
	: { samples: SAMPLES, lake: VISIBLE_LAKE, single: false, clip: child.scale === 'country' };
const named = (scale: string) => scale.charAt(0).toUpperCase() + scale.slice(1);
/** The child maps a map of this scale can be generated around. */
export function protectedScales(scale: MapDocument['scale']): readonly MapDocument['scale'][] { return scale === 'world' ? ['continent'] : scale === 'continent' ? ['country', 'region'] : scale === 'country' ? ['region'] : []; }
/** The scale a map of this scale projects its child maps for. */
const targetOf = (scale: MapDocument['scale']): ProjectionTarget => scale === 'world' ? 'world' : scale === 'continent' ? 'continent' : 'country';

/** What a Country shows of one Region map, in the Region's own coordinates. */
export interface UpwardProjection { childMapId: string; childKm: [number, number]; footprint: PolygonArea[]; anchors: InheritedAnchor[]; hash: string; }
/** The readers of a Region's parent-visible geography:
 * - `land`: on a coarse grid over the map, whether the ground is the Region's own land (1), sea (0) or ground it does not
 *   own (-1, beyond a linked child's footprint);
 * - `elevation`: owned-ground mean height per square, with accepted foreign-ground relief where no owned sample exists;
 * - `ridge`: the spine of each range. Spurs, summits and saddles are the Region's own;
 * - `river`: each river the Region itself classes as a major river (a share of its runoff of 15% or more, or the third
 *   order), or its largest river when it has none, with its class, order and flow, and where it leaves the map through the
 *   frame: the point, the direction and the flow and height there. A Country has too few cells under a Region to keep
 *   more than its main rivers apart; lesser rivers and streams are the Region's own;
 * - `lake`: each lake of at least 0.2% of the map.
 * Broad temperature and moisture are projected through the bounded shared climate envelope. Terrain, generated and
 * linked Locations and local areas stay the child's. Stored climate is read even when stale. */
function upwardExtractors(level: Significance): AnchorExtractor[] {
	const SAMPLES = level.samples, VISIBLE_LAKE = level.lake;
	const aspectOf = (source: MapDocument) => { const e = mapExtent(source)!; return e[0] / e[1]; };
	return [
		source => {
			const d = simulation(source, 'boundary', 'domain'), e = simulation(source, 'elevation', 'elevation'), aspect = aspectOf(source), beyond = new Set(d.outside ?? []), locator = cellLocator(d.mesh, aspect);
			const columns = aspect >= 1 ? SAMPLES : Math.max(4, Math.round(SAMPLES * aspect)), rows = aspect >= 1 ? Math.max(4, Math.round(SAMPLES / aspect)) : SAMPLES;
			const count = Array.from({ length: columns * rows }, () => [0, 0, 0]), height = new Array<number>(columns * rows).fill(0), foreign = new Array<number>(columns * rows).fill(0), state = (i: number) => d.mask[i]! > 0 ? 0 : beyond.has(i) ? 2 : 1;
			d.mesh.sites.forEach(([x, y], i) => { const k = Math.min(rows - 1, Math.floor(y * rows)) * columns + Math.min(columns - 1, Math.floor(x * columns)); count[k]![state(i)]!++; if (d.mask[i]! > 0) height[k]! += e.heights[i]!; else if (beyond.has(i)) foreign[k]! += e.heights[i]!; });
			const land: { point: MapPoint; value: number }[] = [], relief: { point: MapPoint; value: number }[] = [];
			for (let k = 0; k < columns * rows; k++) {
				const point: MapPoint = [(k % columns + .5) / columns, (Math.floor(k / columns) + .5) / rows], [own, sea, other] = count[k]!;
				// A square that holds no site is read at its middle.
				if (!own && !sea && !other) { const i = locator.at(point), value = state(i); land.push({ point, value: value === 0 ? 1 : value === 1 ? 0 : -1 }); relief.push({ point, value: value !== 1 ? e.heights[i]! : 0 }); continue; }
				land.push({ point, value: own! >= sea! && own! >= other! ? 1 : sea! >= other! ? 0 : -1 }); relief.push({ point, value: own ? height[k]! / own : other ? foreign[k]! / other : 0 });
			}
			return [{ id: 'land', type: 'land', layerKind: 'boundary', geometry: { shape: 'field', samples: land } }, { id: 'elevation', type: 'elevation', layerKind: 'elevation', geometry: { shape: 'field', samples: relief }, ...(beyond.size ? { attributes: { context: 'foreign-relief-1' } } : {}) }];
		},
		source => climateAnchors(source),
		// A Country's ranges are made for its whole frame and may lie abroad: it projects the stretches on its own land.
		(source, footprint) => simulation(source, 'elevation', 'elevation').ridges.flatMap((points, i): AnchorSource[] => level.clip
			? clipLine(points, footprint).map((piece, k) => ({ id: `ridge-${i}-${k}`, type: 'ridge', layerKind: 'elevation', featureId: `v2-ridge-${i}`, geometry: { shape: 'line', points: piece } }))
			: [{ id: `ridge-${i}`, type: 'ridge', layerKind: 'elevation', featureId: `v2-ridge-${i}`, geometry: { shape: 'line', points } }]),
		source => {
			const d = simulation(source, 'boundary', 'domain'), e = simulation(source, 'elevation', 'elevation'), w = simulation(source, 'water', 'drainage'), r = simulation(source, 'rivers', 'rivers'), aspect = aspectOf(source), total = runoff(d.mask, w);
			const features = source.layers.find(l => l.kind === 'rivers')!.features, major = features.some(feature => feature.kind === 'river-major');
			const largest = features.reduce((best, feature, i) => feature.kind === 'river' && (best < 0 || r.flow[i]! > r.flow[best]!) ? i : best, -1);
			// Across a whole Continent only the Region's one greatest river is seen.
			const greatest = level.single ? features.reduce((best, feature, i) => (major ? feature.kind === 'river-major' : i === largest) && (best < 0 || r.flow[i]! > r.flow[best]!) ? i : best, -1) : -1;
			return features.flatMap((feature, i): AnchorSource[] => {
				const g = feature.geometry, path = r.paths[i]; if (g.type !== 'polyline' || !path || !(level.single ? i === greatest : feature.kind === 'river-major' || !major && i === largest)) return [];
				const last = g.points[g.points.length - 1]!, before = g.points[g.points.length - 2]!, dx = (last[0] - before[0]) * aspect, dy = last[1] - before[1], length = Math.hypot(dx, dy);
				const leaves = r.mouths?.[i] === 'frame' && length > 0;
				return [{ id: `river-${i}`, type: 'river', layerKind: 'rivers', featureId: feature.id, geometry: { shape: 'line', points: g.points }, attributes: { class: feature.kind, order: r.order?.[i] ?? 1, runoff: total, flow: r.flow[i]! },
					...(leaves ? { crossings: [{ point: last, direction: [dx / length, dy / length] as MapPoint, entering: false, attributes: { flow: r.flow[i]!, elevation: e.heights[path[path.length - 1]!]! } }] } : {}) }];
			});
		},
		source => {
			const d = simulation(source, 'boundary', 'domain'), w = simulation(source, 'water', 'drainage'), terminal = new Set(w.terminal ?? []);
			return w.lakes.flatMap((lake, k): AnchorSource[] => {
				const cells = lake.filter(i => d.mask[i]! > 0), polygons = cells.length ? areaPolygons(d.mesh, cells) : [];
				const area = polygons.reduce((sum, part) => sum + Math.abs(signedArea(part.outer)) - part.holes.reduce((inner, hole) => inner + Math.abs(signedArea(hole)), 0), 0);
				return area >= VISIBLE_LAKE && validAreas(polygons) ? [{ id: `lake-${k}`, type: 'lake', layerKind: 'water', featureId: `lake-${k}`, geometry: { shape: 'area', polygons }, attributes: { salt: terminal.has(k) ? 1 : 0 } }] : [];
			});
		},
	];
}
/** The upward projection of an accepted Region V2 map: its exact land as the footprint, its extent in kilometres, and the
 * features above with their lineage (source layer, revision, content hash) into this map. Deterministic, and derived only:
 * the map is not changed and nothing is stored on it. Needs current physical layers. */
export function upwardProjection(child: MapDocument, target: ProjectionTarget = child.scale === 'region' ? 'country' : child.scale === 'continent' ? 'world' : 'continent'): UpwardProjection {
	const childKm = mapExtent(child), self = named(child.scale), parent = named(target);
	if (!childKm || !protectedScales(target).includes(child.scale) || child.generator.id !== `${child.scale}-v2` || !child.layers.length) throw new Error(target === 'country' ? 'Only a generated Region V2 map can be placed in a Country.' : target === 'world' ? 'Only a generated Continent V2 map can be placed in a World.' : 'Only a generated Country V2 or Region V2 map can be placed in a Continent.');
	const stale = staleLayers(child).filter(physical);
	if (stale.length) throw new Error(`This ${self} map has stale layers (${stale.join(', ')}). Regenerate them there before it is placed in a ${parent}.`);
	const d = simulation(child, 'boundary', 'domain'), cells = d.mask.flatMap((v, i) => v > 0 ? [i] : []), footprint = cells.length ? areaPolygons(d.mesh, cells) : [];
	if (!validAreas(footprint)) throw new Error(`This ${self} map has no land with a valid outline to place in a ${parent}.`);
	const anchors = extractAnchors(child, footprint, [...upwardExtractors(significance(child, target)), ...(child.scale === 'region' && target === 'country' ? [regionRouteCrossings] : [])]).map((anchor): InheritedAnchor => ({ ref: anchor.ref, geometry: anchor.geometry, ...(anchor.attributes ? { attributes: anchor.attributes } : {}), ...(anchor.crossings ? { crossings: anchor.crossings } : {}) }));
	return { childMapId: child.mapId, childKm, footprint, anchors, hash: projectionHash(childKm, footprint, anchors) };
}
/** A projection as its Country holds it, placed. */
export function protectedBlock(objectId: string, projection: UpwardProjection, offsetKm: readonly [number, number]): ProtectedGeography {
	return structuredClone({ objectId, childMapId: projection.childMapId, offsetKm: [offsetKm[0], offsetKm[1]], childKm: projection.childKm, projectionHash: projection.hash, footprint: projection.footprint, anchors: projection.anchors });
}

/** One Region map and the place the author accepted for it: the top-left corner of its frame inside the Country's own ground, in kilometres. */
export interface Placement { child: MapDocument; offsetKm: readonly [number, number]; }
/** The Country as a whole-map generation takes it: every `kept` block, and for each placed Region a Country object with the
 * Region's Lore, the binding to its map and its protected block. An object that already stands for that Lore is used, with
 * its ID and binding; otherwise one is made. Nothing is generated, saved or changed here, and no Region is touched. */
export function planProtection(country: MapDocument, kept: readonly ProtectedGeography[], placements: readonly Placement[]): MapDocument {
	const target = targetOf(country.scale), self = named(target);
	if (country.generator.id !== `${target}-v2` || !country.generator.v2) throw new Error('Existing Region maps can be placed in a Country V2 map only.');
	const input = structuredClone(country), blocks = structuredClone([...kept]);
	for (const { child, offsetKm } of placements) {
		// The kind of the area is the kind of the map: a Country map is a Country of the Continent, a Region map a direct Region. No Country is made to hold a Region.
		const part = named(child.scale);
		if (child.owner.kind !== country.owner.kind || child.owner.id !== country.owner.id) throw new Error(`A ${part} map of another owner cannot be placed in this ${self}.`);
		const held = child.generator.v2?.inherited;
		if (held) throw new Error(held.parentMapId === country.mapId ? `This ${part} map was generated from this ${self} and already shows its ground.` : `This ${part} map is linked to another parent map. Its geography cannot be placed in a second one.`);
		const projection = upwardProjection(child, target), existing = input.objects.find(object => object.lorePath === child.locationPath);
		if (existing?.geometry && existing.geometry.type !== 'multipolygon') throw new Error(`This ${part}’s Location is placed on the ${self} as a point. Unplace it before its map is placed as an area.`);
		if (existing && areaRole(input, existing.id) === 'semantic') throw new Error(`This ${part}’s Location is a semantic area of the ${self}. Unplace it before its map is placed as a ${part}.`);
		let id = existing?.id ?? `${child.scale}-${child.mapId}`; for (let suffix = 1; !existing && input.objects.some(object => object.id === id); suffix++) id = `${child.scale}-${child.mapId}-${suffix}`;
		if (blocks.some(block => block.objectId === id || block.childMapId === child.mapId)) throw new Error(`This ${part} map is already placed in this ${self}.`);
		if (!existing) input.objects.push({ id, kind: child.scale, origin: 'authored', geometry: null, placementState: 'unplaced', lorePath: child.locationPath });
		else existing.kind = child.scale;
		const binding = input.childMaps.find(item => item.objectId === id);
		if (binding?.continuity && binding.childMapId !== child.mapId) throw new Error(`This ${part}’s area is linked to another child map.`);
		if (binding) binding.childMapId = child.mapId; else input.childMaps.push({ objectId: id, childMapId: child.mapId });
		blocks.push(protectedBlock(id, projection, offsetKm));
	}
	if (blocks.length) dormantInfluence(input);
	if (blocks.length) input.generator.v2!.protected = blocks.sort((a, b) => a.objectId < b.objectId ? -1 : 1); else delete input.generator.v2!.protected;
	const recipe = input.generator.v2!.recipe, defaults = (input.scale === 'world' ? DEFAULT_WORLD_RECIPE : input.scale === 'continent' ? DEFAULT_CONTINENT_RECIPE : DEFAULT_COUNTRY_RECIPE).preferences;
	// Only untouched initial defaults are fitted. Explicit owner preferences and
	// every accepted parent/child recipe stay intact on adoption or later refresh.
	if (!input.layers.length && Object.entries(defaults).every(([key, value]) => recipe.preferences[key as keyof typeof defaults] === value)) {
		const summaries = placements.map(({ child }) => geographySummaryReader(child).read()).filter(s => s !== null), total = summaries.reduce((sum, s) => sum + s.areaKm2, 0);
		if (total) {
			const average = (field: 'temperature' | 'moisture' | 'elevation') => summaries.reduce((sum, s) => sum + s[field] * s.areaKm2 / total, 0);
			recipe.preferences = summaryPreferences(recipe.preferences, { ...summaries[0]!, temperature: average('temperature'), moisture: average('moisture'), elevation: average('elevation'),
				biomes: summaries.flatMap(s => s.biomes.map(b => ({ kind: b.kind, share: b.share * s.areaKm2 / total }))) }, recipe.scale);
		}
	}
	return input;
}
/** Relevant child cities project to the receiving scale at exact physical positions, with or without Lore.
 * Relative prominence and the receiving budget select new generated centres; accepted lineage remains eligible.
 * Same-Lore provisional parent objects retain their IDs, and independent authored/Pinned placements stay authoritative.
 * Works only on the proposal; selected IDs can be counted before paired acceptance without storing another hierarchy. */
export function projectCities(input: MapDocument, children: readonly MapDocument[], isCity: (object: MapObject) => boolean, population: (object: MapObject) => number | undefined = () => undefined, acceptedSelection?: (objectId: string) => void): MapDocument {
	const out = structuredClone(input), recipe = out.generator.v2?.recipe; if (!recipe) return out;
	const blocks = out.generator.v2?.protected ?? [], budget = Math.max(recipe.scale === 'country' ? 1 : recipe.scale === 'world' ? blocks.length : 0, recipe.locations.cities);
	const connected = connectedLocationIds(out);
	let remaining = Math.max(0, budget - out.objects.filter(o => connected.has(o.id) && o.kind === 'city' && o.geometry?.type === 'point').length);
	for (const block of out.generator.v2?.protected ?? []) {
		const child = children.find(item => item.mapId === block.childMapId), transform = patchTransform(recipe, block); if (!child) continue;
		const held = child.generator.v2?.inherited;
		const linked = held?.parentMapId === out.mapId ? held.anchors.filter(a => a.ref.type === 'location' && a.geometry.shape === 'point') : [];
		const existing = new Map(linked.map(a => [a.objectId ?? `inherited-${a.ref.source.featureId}`, a.ref.source.featureId!]));
		const handedIds = new Set((held?.anchors ?? []).filter(a => a.ref.type === 'location' && a.geometry.shape === 'point').map(inheritedLocationId));
		const handed = (object: MapObject) => handedIds.has(object.id) && !existing.has(object.id);
		const candidates = child.objects.filter(o => o.geometry?.type === 'point' && !existing.has(o.id) && !handed(o) && isCity(o));
		const provisional = (o: MapObject) => o.generatedPopulation ?? settlementData(o.kind, child.scale, child.generator.seed, o.id).generatedPopulation ?? 5000;
		const weight = (o: MapObject) => { const explicit = population(o); return Math.log1p(typeof explicit === 'number' && Number.isSafeInteger(explicit) && explicit >= 0 ? explicit : provisional(o)) + (4 - (o.importance ?? 3)) * 2 + (o.feature === 'capital' ? 4 : 0); };
		candidates.sort((a, b) => weight(b) - weight(a) || a.id.localeCompare(b.id, 'en'));
		const share = Math.ceil(budget / Math.max(1, blocks.length)), fraction = recipe.scale === 'country' ? .625 : recipe.scale === 'continent' ? .25 : .1;
		const lore = candidates.filter(o => o.lorePath), free = candidates.filter(o => !o.lorePath);
		const selected = new Set([...lore, ...free.slice(0, Math.max(0, Math.min(remaining - lore.length, share - lore.length, Math.max(1, Math.round(free.length * fraction)))))].map(o => o.id));
		for (const object of child.objects) {
			// A place the Country handed down to the Region is the Country's already.
			const established = existing.get(object.id), g = object.geometry;
			if (g?.type !== 'point' || handed(object) || !established && !selected.has(object.id)) continue;
			const id = established ?? `city-${block.childMapId}-${object.id}`, point = toParent(transform, g.point);
			if (point.some(v => v < 0 || v > 1)) throw new Error('A projected settlement lies outside its parent frame. Nothing was changed.');
			// Adopt a provisional parent placement of this same Lore before it can regenerate nearby.
			// Keep its ID (and route endpoints); an accepted authored/Pinned placement remains authoritative.
			const own = out.objects.find(item => item.id === id) ?? (object.lorePath ? out.objects.find(item => item.lorePath === object.lorePath) : undefined);
			const anchor = held?.parentMapId === out.mapId ? held.anchors.find(a => a.ref.type === 'location' && a.ref.source.featureId === own?.id) : undefined;
			const accepted = anchor?.geometry.shape === 'point' && held ? toParent(held.transform, anchor.geometry.point) : undefined;
			// After paired acceptance, existing handed-down anchors let an adopted stable ID follow
			// its original child city too. An independently moved parent no longer matches that anchor.
			const follows = own?.geometry?.type === 'point' && accepted && own.geometry.point.every((v, k) => Math.abs(v - accepted[k]!) < 2e-9);
			if (own && own.id !== id && own.geometry && (own.geometry.type !== 'point' || own.origin === 'authored' || own.placementState === 'pinned') && !follows) continue;
			if (object.lorePath && own && out.objects.some(item => item.lorePath === object.lorePath && item.id !== own.id)) continue;
			if (!established) remaining = Math.max(0, remaining - 1);
			acceptedSelection?.(own?.id ?? id);
			const generated = { ...(object.origin === 'generated' ? { generatedPopulation: provisional(object) } : object.generatedPopulation !== undefined ? { generatedPopulation: object.generatedPopulation } : {}), ...(object.importance ? { importance: object.importance } : {}) };
			if (own) { Object.assign(own, { geometry: follows && own.geometry?.type === 'point' && own.geometry.point.every((v, k) => Math.abs(v - point[k]!) < 2e-9) ? own.geometry : { type: 'point', point }, ...generated, ...(object.lorePath ? { lorePath: object.lorePath, placementState: 'pinned' } : {}) }); delete own.needsAttention; }
			else out.objects.push({ id, kind: 'city', origin: object.lorePath ? 'authored' : 'generated', geometry: { type: 'point', point }, ...(object.lorePath ? { lorePath: object.lorePath } : {}), placementState: object.lorePath ? 'pinned' : 'generated', ...generated });
		}
	}
	return out;
}
/** What a whole-map generation of the Country keeps of the Regions it already holds: each as its map is now, at the place
 * its link gives it. A block whose area object or binding is gone is dropped; one whose child map cannot be read keeps the
 * projection the Country was last generated around. */
export function refreshProtection(country: MapDocument, children: readonly MapDocument[]): ProtectedGeography[] {
	const recipe = country.generator.v2?.recipe, extent = mapExtent(country);
	return (country.generator.v2?.protected ?? []).flatMap((block): ProtectedGeography[] => {
		const binding = country.childMaps.find(item => item.objectId === block.objectId);
		if (!recipe || !extent || binding?.childMapId !== block.childMapId || !country.objects.some(object => object.id === block.objectId)) return [];
		const child = children.find(item => item.mapId === block.childMapId); let projection: UpwardProjection;
		try { if (!child) return [structuredClone(block)]; projection = upwardProjection(child, targetOf(country.scale)); } catch { return [structuredClone(block)]; }
		// A child regenerated from the Country since has another frame; its link says where that frame lies.
		// On a World the place is read back from the atlas, where the frame's width follows from its latitude.
		const t = binding.continuity?.transform, ground = ownGround(recipe), sized = !!t && t.childKm[0] === projection.childKm[0] && t.childKm[1] === projection.childKm[1], moved = recipe.scale === 'world' ? t && sized && worldOffset(recipe, t) || block.offsetKm
			: t && sized && t.parentKm[0] === extent[0] && t.parentKm[1] === extent[1]
			? [0, 1].map(axis => Math.max(0, Math.round((t.originKm[axis]! - (extent[axis]! - ground[axis]!) / 2) * 1e6) / 1e6)) as [number, number] : block.offsetKm;
		const offsetKm = Math.abs(moved[0] - block.offsetKm[0]) < 1e-5 && Math.abs(moved[1] - block.offsetKm[1]) < 1e-5 ? block.offsetKm : moved;
		return [protectedBlock(block.objectId, projection, offsetKm)];
	});
}

/** The child as it is saved when the link is established: the same geography, now holding its accepted copy of what the
 * Country hands down. Its physical layers were not generated from that copy, so their keys are restated: the map is what
 * the Country was generated around, and a layer that was current stays current. A stale layer stays stale. */
function adopted(child: MapDocument, parent: MapDocument, inherited: InheritedGeography): MapDocument {
	const next = structuredClone(child), before = next.generator.v2!, config = dormantConfig({ ...before, inherited });
	for (const layer of next.layers) if ((physical(layer.kind) || layer.kind === 'climate') && layer.generatedWith?.key === v2LayerKey(next.generator.seed, before, layer.kind as 'boundary')) layer.generatedWith.key = v2LayerKey(next.generator.seed, config, layer.kind as 'boundary');
	// Locations and areas the author linked on the Country inside the Region stand at the same place on the Region's map, as on any linked child.
	placeInherited(next, parent, inherited);
	next.generator.v2 = config;
	restateRouteInputs(next, child);
	const graph = routesLayer(next)?.routes; if (graph) acceptRouteCrossings(next, graph, true);
	return placeInheritedAreas(next, inheritedAreas(parent, inherited));
}
const sameRefs = (a: readonly ContinuityFeatureRef[], b: readonly ContinuityFeatureRef[]) => JSON.stringify(a.map(ref => [ref.id, ref.hash])) === JSON.stringify(b.map(ref => [ref.id, ref.hash]));
/** The links a generated Country establishes with the Region maps it was generated around, or brings up to date after a
 * later generation changed what it hands down. `children` are the Regions as they are saved with their inherited blocks;
 * `link` writes the records on the Country once those are saved, so each record names the saved child revision. Null when
 * every link is already current. A block whose area has no current footprint, whose child map is missing or has another
 * extent, or whose link was detached is left for review. */
export interface ProtectedLinks { children: MapDocument[]; link: (parent: MapDocument, saved: readonly MapDocument[]) => MapDocument; }
export function planProtectedLinks(parent: MapDocument, children: readonly MapDocument[]): ProtectedLinks | null {
	const recipe = parent.generator.v2?.recipe, extent = mapExtent(parent), links: { objectId: string; childMapId: string; transform: ContinuityTransform; refs: ContinuityFeatureRef[] }[] = [], next: MapDocument[] = [];
	for (const block of parent.generator.v2?.protected ?? []) {
		const binding = parent.childMaps.find(item => item.objectId === block.objectId), child = children.find(item => item.mapId === block.childMapId), childKm = child ? mapExtent(child) : null;
		if (!recipe || !extent || binding?.childMapId !== block.childMapId || binding.continuity?.mode === 'detached' || !child || !childKm || childKm[0] !== block.childKm[0] || childKm[1] !== block.childKm[1]) continue;
		const held = child.generator.v2?.inherited; if (held && (held.parentMapId !== parent.mapId || held.parentObjectId !== block.objectId)) continue;
		if (areaFootprint(parent, block.objectId)?.role !== 'administrative') continue;
		const transform = patchTransform(recipe, block), frame = protectedFrame(recipe); if (frame.widthKm !== extent[0] || frame.heightKm !== extent[1]) continue;
		let inherited: InheritedGeography;
		try { inherited = inheritedGeography(parent, block.objectId, transform, parentAnchors(parent, block.objectId, transform), (binding.continuity?.continuityRevision ?? 0) + 1); } catch { continue; }
		const record = binding.continuity, refs = inherited.anchors.map(anchor => anchor.ref);
		if (record && held && record.footprintHash === inherited.footprintHash && JSON.stringify(record.transform) === JSON.stringify(transform) && sameRefs(record.inheritedFeatureRefs, refs)
			&& held.continuityRevision === record.continuityRevision && held.footprintHash === record.footprintHash && JSON.stringify(held.transform) === JSON.stringify(transform) && sameRefs(held.anchors.map(anchor => anchor.ref), refs)) continue;
		links.push({ objectId: block.objectId, childMapId: block.childMapId, transform, refs }); next.push(adopted(child, parent, inherited));
	}
	if (!links.length) return null;
	return { children: next, link: (bound, saved) => links.reduce((doc, item) => {
		const child = saved.find(candidate => candidate.mapId === item.childMapId); if (!child) throw new Error('A Region map was not saved; its link cannot be established.');
		return setContinuity(doc, item.objectId, establishContinuity(doc, item.objectId, child, item.transform, item.refs));
	}, bound) };
}
export const BEYOND_BORDER = 'This placement lies beyond this Region’s border since the border was changed on its Country’s map. Place it again inside the Region.';
const BEYOND_COUNTRY = 'This placement lies beyond this Country’s border since the border was changed on its Continent’s map. Place it again inside the Country.';
const BEYOND_CONTINENT = 'This placement lies beyond this Continent’s edge since its area was changed on its World’s map. Place it again inside the Continent.';
/** The same notice for the map a border was cut on: a Region map, a Country map beneath a Continent, or a Continent map beneath a World. */
export const beyondBorder = (scale: MapDocument['scale']) => scale === 'continent' ? BEYOND_CONTINENT : scale === 'country' ? BEYOND_COUNTRY : BEYOND_BORDER;
const AREA_LAYERS = ['elevation', 'water', 'climate', 'terrain'] as const;
/** The border-only re-fit of a Region map: its land inside `removed` (outlines in its own coordinates) stops being its
 * land and becomes ground it does not own, as the ground beyond a linked child's footprint is. Nothing is simulated again:
 * heights, drainage, climate and every cell that stays are exactly what they were, and no layer gets a new revision. Only
 * what follows from the land is derived again: the outline of the land, each layer's areas without the cells that went, a
 * river ended where it leaves the land (a river cut in two is two rivers), and the Region's own areas without those cells.
 * A placement the author keeps that now lies beyond the border is flagged and keeps its Lore; a generated point nobody has
 * kept goes with its ground. Null when no land of the Region lies there. Pure. */
export async function cutBorder(child: MapDocument, removed: readonly PolygonArea[], checkpoint: Checkpoint = async () => {}): Promise<MapDocument | null> {
	const out = structuredClone(child), d = simulation(out, 'boundary', 'domain'), extent = mapExtent(out);
	const lies = (p: MapPoint) => removed.some(area => inside(p, area.outer) && !area.holes.some(hole => inside(p, hole)));
	const cut = d.mesh.sites.flatMap((p, i) => d.mask[i]! > 0 && lies(p) ? [i] : []), gone = new Set(cut); if (!cut.length || !extent) return null;
	if (cut.length === d.mask.filter(v => v > 0).length) throw new Error(`This edit would leave the ${named(child.scale)}’s own map without any land. Nothing was saved.`);
	// A Country that holds Regions with maps of their own decides their borders itself: a cut through one is made there first, so no accepted Region is changed from two scales away.
	const fixed = new Set((child.generator.v2?.protected ?? []).flatMap(block => areaCells(child, block.objectId) ?? []));
	if (cut.some(i => fixed.has(i))) throw new Error('That ground belongs to a Region of this Country that has a map of its own. Change that Region’s border on the Country’s map first. Nothing was saved.');
	const notice = beyondBorder(child.scale);
	// Read before the land changes: what each cell is in every layer of areas.
	const labels = new Map(AREA_LAYERS.flatMap(kind => { const layer = out.layers.find(l => l.kind === kind); return layer ? [[kind, featureLabels(d.mesh, layer.features)] as const] : []; }));
	for (const i of cut) d.mask[i] = -1;
	d.outside = [...new Set([...(d.outside ?? []), ...cut])].sort((a, b) => a - b);
	out.layers.find(l => l.kind === 'boundary')!.features = await areas(d, d.mask.map(v => v > 0 ? 'land' : ''), 'boundary', checkpoint);
	for (const [kind, list] of labels) {
		const layer = out.layers.find(l => l.kind === kind)!, lines = layer.features.filter(feature => feature.geometry.type !== 'multipolygon'); for (const i of cut) list[i] = '';
		layer.features = [...await areas(d, list, kind, checkpoint), ...lines];
	}
	// Rivers: each stretch on the Region's land, ended on the first cell beyond it.
	const layer = out.layers.find(l => l.kind === 'rivers'), r = layer?.simulation;
	if (layer && r?.kind === 'rivers' && r.paths.some(path => path.some(i => gone.has(i)))) {
		const w = simulation(out, 'water', 'drainage'), beyond = new Set(d.outside), kept: { path: number[]; flow: number; order: number; mouth: RiverMouth; lineage: string; kind: string; from: MapFeature | undefined }[] = [], later: typeof kept = [];
		r.paths.forEach((path, p) => {
			const feature = layer.features[p], piece = (cells: number[]): (typeof kept)[number] => { const last = cells[cells.length - 1]!, whole = cells.length === path.length;
				return { path: cells, flow: whole || last === path[path.length - 1] && d.mask[last]! > 0 ? r.flow[p]! : w.accumulation[d.mask[last]! > 0 ? last : cells[cells.length - 2]!]!, order: r.order?.[p] ?? 1,
					mouth: d.mask[last]! > 0 ? r.mouths?.[p] ?? 'sea' : beyond.has(last) ? 'frame' : 'sea', lineage: r.lineage?.[p] ?? '', kind: feature?.kind ?? 'river', from: whole ? feature : undefined }; };
			if (!path.some(i => gone.has(i))) { kept.push(piece(path)); return; }
			const runs: number[][] = []; let run: number[] = [];
			for (const i of path) { if (d.mask[i]! > 0) run.push(i); else if (run.length) { runs.push([...run, i]); run = []; } }
			if (run.length) runs.push(run);
			runs.filter(cells => cells.length >= 2).forEach((cells, k) => { (k ? later : kept).push(piece(cells)); });
		});
		const rivers = [...kept, ...later];
		layer.simulation = { kind: 'rivers', siteCount: r.siteCount, paths: rivers.map(item => item.path), flow: rivers.map(item => item.flow), ...(r.order ? { order: rivers.map(item => item.order) } : {}),
			...(r.mouths ? { mouths: rivers.map(item => item.mouth) } : {}), ...(r.lineage ? { lineage: rivers.map(item => item.lineage) } : {}) };
		layer.features = rivers.map((item, i): MapFeature => item.from ? { ...item.from, id: `v2-river-${i}` } : { id: `v2-river-${i}`, kind: item.kind, geometry: { type: 'polyline', points: riverPoints(d, item.path) }, flow: item.flow });
	}
	// The Region's own administrative areas divide its land: they lose the cells that went.
	const held = areasLayer(out);
	if (held && areasCurrent(out)) {
		const touched = new Set<string>(); for (const i of cut) { const owner = held.areas.owner[i]!; if (owner >= 0) { touched.add(held.areas.administrative[owner]!); held.areas.owner[i] = -1; } }
		if (touched.size) held.revision++;
		for (const id of touched) {
			const object = out.objects.find(item => item.id === id)!, cells = areaCells(out, id) ?? [], polygons = cells.length ? areaPolygons(d.mesh, cells) : [];
			if (cells.length && validAreas(polygons)) { object.geometry = { type: 'multipolygon', polygons }; continue; }
			// An area with no cell left, or one that would touch itself at a corner, comes off the ownership and is Unplaced.
			const index = held.areas.administrative.indexOf(id); held.areas.owner = held.areas.owner.map(owner => owner === index ? -1 : owner > index ? owner - 1 : owner); held.areas.administrative.splice(index, 1);
			object.geometry = null; object.placementState = 'unplaced'; object.needsAttention = notice;
		}
	}
	const locator = cellLocator(d.mesh, extent[0] / extent[1]), bound = new Set(out.childMaps.map(binding => binding.objectId)), connected = connectedLocationIds(out), routeBound = new Set(routesLayer(out)?.routes?.nodes.flatMap(n => n.objectId ? [n.objectId] : []) ?? []);
	out.objects = out.objects.filter(object => {
		const g = object.geometry; if (!g || g.type === 'multipolygon' || !(g.type === 'point' ? [g.point] : g.points).some(p => gone.has(locator.at(p)))) return true;
		if (connected.has(object.id)) throw new Error('This border would exclude a connected Location. Detach geography or keep its ground. Nothing was changed.');
		if (object.origin === 'generated' && object.placementState === 'generated' && !object.lorePath && !bound.has(object.id) && !routeBound.has(object.id)) return false;
		object.needsAttention = notice; return true;
	});
	validateMap(out); return out;
}
/** Whether `after` is `before` with nothing but a border cut: the same mesh, land that only became ground the map does not
 * own, and the same heights, drainage and climate. The store asks this before it lets a link change a Region's layers. */
export function borderOnly(before: MapDocument, after: MapDocument): boolean {
	const data = (doc: MapDocument, kind: string) => doc.layers.find(layer => layer.kind === kind)?.simulation, a = data(before, 'boundary'), b = data(after, 'boundary');
	if (a?.kind !== 'domain' || b?.kind !== 'domain' || JSON.stringify(a.mesh.sites) !== JSON.stringify(b.mesh.sites) || a.mask.length !== b.mask.length) return false;
	if (!a.mask.every((v, i) => b.mask[i] === v || v > 0 && b.mask[i] === -1) || !b.mask.some(v => v > 0)) return false;
	if (JSON.stringify(before.layers.map(layer => [layer.id, layer.kind, layer.kind === 'subdivisions' ? 0 : layer.revision])) !== JSON.stringify(after.layers.map(layer => [layer.id, layer.kind, layer.kind === 'subdivisions' ? 0 : layer.revision]))) return false;
	return ['elevation', 'water', 'climate'].every(kind => JSON.stringify(data(before, kind)) === JSON.stringify(data(after, kind)));
}
/** A change of a protected Region's border on its Country, as one transaction: `parent` is the Country with the edit, the
 * renewed protected blocks and layer keys that say so; `children` are the Region maps as they are saved, each cut at its
 * new border and holding its renewed inherited block; `link` writes the records; `cut` names the Region maps whose land
 * changed. Neither map is left needing review. */
export interface BorderCut { parent: MapDocument; children: MapDocument[]; link: ProtectedLinks['link']; cut: string[]; flagged: number; }
/** The authority split of a pair that began bottom-up: the Country's area decides the Region's border, the Region map
 * decides its contents. `before` is the accepted Country, `after` the same with an area edit applied; `children` are the
 * Region maps as the store has them. For each protected area the edit changed, the Region map takes the new border by
 * `cutBorder` and the Country's block is renewed from it. Null when no protected area changed.
 * The border can only be cut inward: a Region map holds no ground beyond its border, so an edit that would give the area
 * a cell it does not have is refused, as is one that reaches beyond the Region's map frame. Nothing is changed here. */
export async function planBorderCuts(before: MapDocument, after: MapDocument, children: readonly MapDocument[], name: (objectId: string) => string = id => id, checkpoint: Checkpoint = async () => {}): Promise<BorderCut | null> {
	const config = before.generator.v2, blocks = config?.protected ?? [], next = new Map(children.map(child => [child.mapId, child])), cut: string[] = [], renewed = structuredClone(blocks); let flagged = 0;
	const target = targetOf(before.scale), self = named(target), grown = new Set<string>();
	for (const [k, block] of blocks.entries()) {
		const was = areaCells(before, block.objectId), now = areaCells(after, block.objectId); if (!was || JSON.stringify(was) === JSON.stringify(now)) continue;
		const title = name(block.objectId), record = continuityOf(before, block.objectId), child = next.get(block.childMapId), extent = child ? mapExtent(child) : null, held = new Set(was), stays = new Set(now ?? []);
		if (!now?.length) throw new Error(`${title} has a map of its own and cannot lose its whole area here.`);
		// An area that gains ground is enlarged on this map alone: its own map holds no ground there yet, and takes it with
		// Regenerate border. Nothing of that map is written here, so the link reports review until then.
		if (now.some(cell => !held.has(cell))) { grown.add(block.objectId); continue; }
		if (!child || !extent || record?.mode !== 'linked' || extent[0] !== block.childKm[0] || extent[1] !== block.childKm[1] || JSON.stringify(record.transform.childKm) !== JSON.stringify(block.childKm))
			throw new Error(`${title} has a map of its own that is not what this ${self} was generated around. Regenerate the ${self} as a whole first, then change the border.`);
		const mesh = simulation(before, 'boundary', 'domain').mesh, shaped = await cutBorder(child, transformFootprint(areaPolygons(mesh, was.filter(cell => !stays.has(cell))), record.transform), checkpoint);
		const notice = beyondBorder(child.scale);
		if (shaped) { next.set(child.mapId, shaped); cut.push(child.mapId); flagged += shaped.objects.filter(object => object.needsAttention === notice).length - child.objects.filter(object => object.needsAttention === notice).length; }
		renewed[k] = protectedBlock(block.objectId, upwardProjection(shaped ?? child, target), block.offsetKm);
	}
	if (!config || JSON.stringify(renewed) === JSON.stringify(blocks) && !cut.length && blocks.every(block => grown.has(block.objectId) || JSON.stringify(areaCells(before, block.objectId)) === JSON.stringify(areaCells(after, block.objectId)))) return null;
	if (grown.size) throw new Error('This edit enlarges one area that has a map of its own and moves the border of another inward. Apply the two changes one after the other. Nothing was changed.');
	// The Country's layers were not generated again: a layer that was current for the blocks it had is current for the renewed ones.
	const parent = structuredClone(after), fresh = { ...parent.generator.v2!, protected: renewed };
	for (const layer of parent.layers) if (layer.generatedWith?.key === v2LayerKey(before.generator.seed, config, layer.kind as 'boundary')) layer.generatedWith.key = v2LayerKey(parent.generator.seed, fresh, layer.kind as 'boundary');
	parent.generator.v2 = fresh;
	const links = planProtectedLinks(parent, [...next.values()]), changed = blocks.filter(block => JSON.stringify(areaCells(before, block.objectId)) !== JSON.stringify(areaCells(after, block.objectId)));
	if (!links || changed.some(block => !links.children.some(child => child.mapId === block.childMapId))) throw new Error(target === 'world' ? 'The link to a Continent map could not be renewed with this border. Regenerate the World as a whole first. Nothing was changed.' : target === 'continent' ? 'The link to a child map could not be renewed with this border. Regenerate the Continent as a whole first. Nothing was changed.' : 'The link to a Region map could not be renewed with this border. Regenerate the Country as a whole first. Nothing was changed.');
	return { parent, children: links.children, link: links.link, cut, flagged: Math.max(0, flagged) };
}
/** A binding's continuity state, as `continuityStatus` gives it, and for a Region that existed first also whether its own
 * map still shows what the Country was generated around. Local terrain, places and areas are not projected; changes
 * to the physical skeleton or the coarse climate signature require explicit parent refresh. */
export function linkStatus(parent: MapDocument, objectId: string, child: MapDocument | null): ContinuityStatus {
	const status = continuityStatus(parent, objectId, child), block = parent.generator.v2?.protected?.find(item => item.objectId === objectId);
	if (!block || status.state === 'none' || status.state === 'detached' || child?.mapId !== block.childMapId || !child.generator.v2) return status;
	let hash = ''; try { const projection = upwardProjection(child, targetOf(parent.scale)); hash = projectionHash(projection.childKm, projection.footprint, projection.anchors.filter(a => !isRouteAnchor(a.ref.type))); } catch { /* A map that cannot be projected now is not what the Country was generated around. */ }
	return hash === projectionHash(block.childKm, block.footprint, block.anchors.filter(a => !isRouteAnchor(a.ref.type))) ? status : { state: 'review', reasons: [...status.reasons, { reason: 'projection-changed' }] };
}
