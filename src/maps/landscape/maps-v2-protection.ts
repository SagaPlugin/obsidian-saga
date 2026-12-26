import { climateAnchors } from './maps-v2-climate';
import { mountainGuide } from './maps-v2-mountains';
import { acceptRouteCrossings, regionRouteCrossings } from '../routes/maps-route-continuity';
import { routesLayer } from '../routes/maps-routes';
import { validateMap, type MapDocument, type MapFeature, type MapObject, type MapPoint } from '../maps-model';
import { areaCells, areaFootprint, areaPolygons, areaRole, areasCurrent, areasLayer } from './maps-v2-areas';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { featureLabels } from './maps-v2-mesh';
import { inside, signedArea, type Checkpoint, type PolygonArea } from './maps-v2-mesh';
import { clamp } from './maps-v2-fields';
import { childAreas } from './maps-natural-areas';
import { validAreas } from './maps-v2-validation';
import { areas, riverPoints, runoff, settlementData, simulation, type RiverMouth } from './maps-region-v2';
import { staleLayers } from '../generation/maps-regeneration';
import { DEFAULT_COUNTRY_RECIPE, DEFAULT_CONTINENT_RECIPE, DEFAULT_WORLD_RECIPE, v2CurrentKey, type V2Recipe } from './maps-v2-recipe';
import { dormantConfig } from '../influence/maps-influence';
import { dormantInfluence, restateRouteInputs } from '../influence/maps-influence-lifecycle';
import { geographySummaryReader, summaryPreferences } from './maps-v2-geography-summary';
import { NEWEST_CONTRACT, clipLine, connectedLocationIds, continuityOf, contractOf, establishContinuity, extractAnchors, inheritedGeography, inheritedLocationId, mapExtent, projectionHash, isRouteAnchor, setContinuity, toParent, transformFootprint, yieldingPlaceIds,
	footprintHash, type AnchorExtractor, type AnchorSource, type ChildArea, type ContinuityContract, type ContinuityFeatureRef, type ContinuityStatus, type ContinuityTransform, type InheritedAnchor, type InheritedGeography, type MapContinuity, type ProtectedGeography } from './maps-continuity';
import { continuityStatus, inheritedAreas, parentAnchors, placeInherited, placeInheritedAreas } from './maps-v2-inheritance';
import { frameBox, lostGround, planOutline, withinBox } from './maps-v2-outlines';
import { INLAND_SEA, ownGround, patchTransform, protectedFrame, worldOffset } from './maps-v2-patches';
import { enclosedSea } from './maps-v2-inland-water';
import { shoreCells } from './maps-v2-shore-lake';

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
export interface UpwardProjection { /** The reading it was made with. */ contract?: 2; childMapId: string; childKm: [number, number]; footprint: PolygonArea[]; anchors: InheritedAnchor[]; /** Its large forests and ranges, under contract 2. */ areas?: ChildArea[]; hash: string; }
/** Where most of a square is the child's mountain ground, how high it stands on the parent: nearer its crests than its mean, which lies too low and
 * too level for the parent's far larger cells to be mountain. So a range of the child is one range on its parent as well. It is a field of its own,
 * because the mean is what the child's temperature was made for, by which a World decides whether a place suits it. */
function standing(mean: number, high: readonly number[]): number {
	const top = [...high].sort((a, b) => b - a).slice(0, Math.max(1, Math.ceil(high.length / 3))), crest = mean + (top.reduce((sum, h) => sum + h, 0) / top.length - mean) * .4;
	return Math.min(1, crest + Math.max(0, Math.min(.12, .62 - crest)));
}
/** Which way the child's ranges leave it: the last stretch of each of its crest lines that crosses its border onto other land, one in a square of
 * the coarse grid. A crest that ends inside the child, or at its coast, ends there on the parent too. */
function leavingCrests(source: MapDocument, footprint: readonly PolygonArea[], samples: number): AnchorSource[] {
	const d = simulation(source, 'boundary', 'domain'), beyond = new Set(d.outside ?? []); if (!beyond.size) return [];
	const extent = mapExtent(source)!, aspect = extent[0] / extent[1], locator = cellLocator(d.mesh, aspect), square = Math.max(aspect, 1) / samples, step = Math.sqrt(aspect / d.mask.length), found: MapPoint[] = [];
	const apart = (a: MapPoint, b: MapPoint) => Math.hypot((a[0] - b[0]) * aspect, a[1] - b[1]);
	return mountainGuide(source).crests.flatMap((line, i) => clipLine(line, footprint).flatMap((piece): AnchorSource[] => [piece, [...piece].reverse()].flatMap((way): AnchorSource[] => {
		const tip = way[way.length - 1]!; if (apart(tip, line[0]!) < 1e-9 || apart(tip, line[line.length - 1]!) < 1e-9 || found.some(p => apart(p, tip) < square)) return [];
		let from = way[way.length - 2]!; for (let k = way.length - 2; k >= 0; k--) { from = way[k]!; if (apart(from, tip) > square * 1.5) break; }
		const length = apart(from, tip); if (length < step * .2) return [];
		const past: MapPoint = [clamp(tip[0] + (tip[0] - from[0]) / length * step * .7), clamp(tip[1] + (tip[1] - from[1]) / length * step * .7)]; if (!beyond.has(locator.at(past))) return [];
		found.push(tip); return [{ id: `crest-${found.length - 1}`, type: 'crest', layerKind: 'elevation', featureId: `crest-${i}`, geometry: { shape: 'line', points: [from, tip] } }];
	})));
}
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
 * - under contract 2 also `mountain`, how high each square that is mostly mountain ground stands (0 elsewhere), and `crest`, where its ranges cross its border: what the parent goes on from.
 * Broad temperature and moisture are projected through the bounded shared climate envelope. Terrain, generated and
 * linked Locations and local areas stay the child's. Stored climate is read even when stale. */
function upwardExtractors(level: Significance, contract: ContinuityContract): AnchorExtractor[] {
	const SAMPLES = level.samples, VISIBLE_LAKE = level.lake;
	const aspectOf = (source: MapDocument) => { const e = mapExtent(source)!; return e[0] / e[1]; };
	return [
		source => {
			const d = simulation(source, 'boundary', 'domain'), e = simulation(source, 'elevation', 'elevation'), aspect = aspectOf(source), beyond = new Set(d.outside ?? []), locator = cellLocator(d.mesh, aspect), lake = shoreCells(source);
			const columns = aspect >= 1 ? SAMPLES : Math.max(4, Math.round(SAMPLES * aspect)), rows = aspect >= 1 ? Math.max(4, Math.round(SAMPLES / aspect)) : SAMPLES;
			const count = Array.from({ length: columns * rows }, () => [0, 0, 0]), height = new Array<number>(columns * rows).fill(0), steep = contract === 1 ? null : mountainGuide(source).strength, high: number[][] = Array.from({ length: columns * rows }, () => []), foreign = new Array<number>(columns * rows).fill(0), state = (i: number) => lake.has(i) ? 1 : d.mask[i]! > 0 ? 0 : beyond.has(i) ? 2 : 1;
			d.mesh.sites.forEach(([x, y], i) => { const k = Math.min(rows - 1, Math.floor(y * rows)) * columns + Math.min(columns - 1, Math.floor(x * columns)); count[k]![state(i)]!++; if (state(i) === 0) { height[k]! += e.heights[i]!; if (steep?.[i]) high[k]!.push(e.heights[i]!); } else if (state(i) === 2) foreign[k]! += e.heights[i]!; });
			const land: { point: MapPoint; value: number }[] = [], relief: { point: MapPoint; value: number }[] = [], mountain: { point: MapPoint; value: number }[] = [];
			for (let k = 0; k < columns * rows; k++) {
				const point: MapPoint = [(k % columns + .5) / columns, (Math.floor(k / columns) + .5) / rows], [own, sea, other] = count[k]!;
				// A square that holds no site is read at its middle.
				if (!own && !sea && !other) { const i = locator.at(point), value = state(i); land.push({ point, value: value === 0 ? 1 : value === 1 ? 0 : -1 }); relief.push({ point, value: value !== 1 ? e.heights[i]! : 0 }); if (steep && value === 0) mountain.push({ point, value: steep[i] ? standing(e.heights[i]!, [e.heights[i]!]) : 0 }); continue; }
				land.push({ point, value: own! >= sea! && own! >= other! ? 1 : sea! >= other! ? 0 : -1 }); const mean = own ? height[k]! / own : other ? foreign[k]! / other : 0, share = own ? high[k]!.length / own : 0;
				relief.push({ point, value: mean }); if (steep && own) mountain.push({ point, value: share >= .5 ? standing(mean, high[k]!) : 0 });
			}
			const mark: Pick<AnchorSource, 'attributes'> = lake.size ? { attributes: { large: 1 } } : {};
			return [{ id: 'land', type: 'land', layerKind: 'boundary', geometry: { shape: 'field', samples: land }, ...mark }, { id: 'elevation', type: 'elevation', layerKind: 'elevation', geometry: { shape: 'field', samples: relief }, ...(beyond.size ? { attributes: { context: 'foreign-relief-1' } } : {}) },
				...(mountain.some(sample => sample.value > 0) ? [{ id: 'mountain', type: 'mountain', layerKind: 'elevation' as const, geometry: { shape: 'field' as const, samples: mountain } }] : [])];
		},
		// An inland sea is shown by its outline: its place in the land field alone would read as a stretch of open sea.
		source => { const d = simulation(source, 'boundary', 'domain'), cells = enclosedSea(d), polygons = cells.length ? areaPolygons(d.mesh, cells) : []; return validAreas(polygons) ? [{ id: INLAND_SEA, type: INLAND_SEA, layerKind: 'boundary', geometry: { shape: 'area', polygons } }] : []; },
		source => climateAnchors(source),
		(source, footprint) => contract === 1 ? [] : leavingCrests(source, footprint, SAMPLES),
		// A Country's ranges are made for its whole frame and may lie abroad: it projects the stretches on its own land.
		(source, footprint) => simulation(source, 'elevation', 'elevation').ridges.flatMap((points, i): AnchorSource[] => level.clip
			? clipLine(points, footprint).map((piece, k) => ({ id: `ridge-${i}-${k}`, type: 'ridge', layerKind: 'elevation', featureId: `v2-ridge-${i}`, geometry: { shape: 'line', points: piece } }))
			: [{ id: `ridge-${i}`, type: 'ridge', layerKind: 'elevation', featureId: `v2-ridge-${i}`, geometry: { shape: 'line', points } }]),
		source => {
			const d = simulation(source, 'boundary', 'domain'), e = simulation(source, 'elevation', 'elevation'), w = simulation(source, 'water', 'drainage'), r = simulation(source, 'rivers', 'rivers'), aspect = aspectOf(source), total = runoff(d.mask, w);
			const features = source.layers.find(l => l.kind === 'rivers')!.features, major = features.some(feature => feature.kind === 'river-major');
			const largest = features.reduce((best, feature, i) => feature.kind === 'river' && (best < 0 || r.flow[i]! > r.flow[best]!) ? i : best, -1);
			// Across a whole Continent only the Region's one greatest river is seen.
			const shore = shoreCells(source), greatest = level.single ? features.reduce((best, feature, i) => (major ? feature.kind === 'river-major' : i === largest) && (best < 0 || r.flow[i]! > r.flow[best]!) ? i : best, -1) : -1;
			return features.flatMap((feature, i): AnchorSource[] => {
				const g = feature.geometry, path = r.paths[i]; if (g.type !== 'polyline' || !path || !(level.single ? i === greatest : feature.kind === 'river-major' || !major && i === largest)) return [];
				// Its part of a lake that goes on beyond it is its sea to a parent: the river ends at that shore.
				const wet = shore.size ? path.findIndex(i => shore.has(i)) : -1; if (wet === 0) return [];
				if (wet > 0) { const a = d.mesh.sites[path[wet - 1]!]!, b = d.mesh.sites[path[wet]!]!; return [{ id: `river-${i}`, type: 'river', layerKind: 'rivers', featureId: feature.id, geometry: { shape: 'line', points: [...g.points.slice(0, wet), [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]] }, attributes: { class: feature.kind, order: r.order?.[i] ?? 1, runoff: total, flow: w.accumulation[path[wet - 1]!]! } }]; }
				const last = g.points[g.points.length - 1]!, before = g.points[g.points.length - 2]!, dx = (last[0] - before[0]) * aspect, dy = last[1] - before[1], length = Math.hypot(dx, dy);
				const leaves = r.mouths?.[i] === 'frame' && length > 0;
				return [{ id: `river-${i}`, type: 'river', layerKind: 'rivers', featureId: feature.id, geometry: { shape: 'line', points: g.points }, attributes: { class: feature.kind, order: r.order?.[i] ?? 1, runoff: total, flow: r.flow[i]! },
					...(leaves ? { crossings: [{ point: last, direction: [dx / length, dy / length] as MapPoint, entering: false, attributes: { flow: r.flow[i]!, elevation: e.heights[path[path.length - 1]!]! } }] } : {}) }];
			});
		},
		source => {
			const d = simulation(source, 'boundary', 'domain'), w = simulation(source, 'water', 'drainage'), terminal = new Set(w.terminal ?? []), large = new Set(d.lake), shore = shoreCells(source);
			return w.lakes.flatMap((lake, k): AnchorSource[] => {
				if (shore.has(lake[0]!)) return [];
				// A lake its border cuts is one lake, and its map has all of it (contract 2).
				const own = lake.filter(i => d.mask[i]! > 0), cells = contract === 1 || !own.length ? own : lake, polygons = cells.length ? areaPolygons(d.mesh, cells) : [];
				const area = polygons.reduce((sum, part) => sum + Math.abs(signedArea(part.outer)) - part.holes.reduce((inner, hole) => inner + Math.abs(signedArea(hole)), 0), 0);
				return area >= VISIBLE_LAKE && validAreas(polygons) ? [{ id: `lake-${k}`, type: 'lake', layerKind: 'water', featureId: `lake-${k}`, geometry: { shape: 'area', polygons }, attributes: { salt: terminal.has(k) ? 1 : 0, ...(large.has(lake[0]!) ? { large: 1 } : {}) } }] : [];
			});
		},
	];
}
/** The upward projection of an accepted Region V2 map: its exact land as the footprint, its extent in kilometres, and the
 * features above with their lineage (source layer, revision, content hash) into this map. Deterministic, and derived only:
 * the map is not changed and nothing is stored on it. Needs current physical layers. */
export function upwardProjection(child: MapDocument, target: ProjectionTarget = child.scale === 'region' ? 'country' : child.scale === 'continent' ? 'world' : 'continent', /** Of the block it is made or compared for; a whole generation takes the newest. */ contract: ContinuityContract = NEWEST_CONTRACT): UpwardProjection {
	const childKm = mapExtent(child), self = named(child.scale), parent = named(target);
	if (!childKm || !protectedScales(target).includes(child.scale) || child.generator.id !== `${child.scale}-v2` || !child.layers.length) throw new Error(target === 'country' ? 'Only a generated Region V2 map can be placed in a Country.' : target === 'world' ? 'Only a generated Continent V2 map can be placed in a World.' : 'Only a generated Country V2 or Region V2 map can be placed in a Continent.');
	const stale = staleLayers(child).filter(physical);
	if (stale.length) throw new Error(`This ${self} map has stale layers (${stale.join(', ')}). Regenerate them there before it is placed in a ${parent}.`);
	const d = simulation(child, 'boundary', 'domain'), lake = shoreCells(child), cells = d.mask.flatMap((v, i) => v > 0 && !lake.has(i) ? [i] : []), footprint = cells.length ? areaPolygons(d.mesh, cells) : [];
	if (!validAreas(footprint)) throw new Error(`This ${self} map has no land with a valid outline to place in a ${parent}.`);
	const anchors = extractAnchors(child, footprint, [...upwardExtractors(significance(child, target), contract), ...(child.scale === 'region' && target === 'country' ? [regionRouteCrossings] : [])]).map((anchor): InheritedAnchor => ({ ref: anchor.ref, geometry: anchor.geometry, ...(anchor.attributes ? { attributes: anchor.attributes } : {}), ...(anchor.crossings ? { crossings: anchor.crossings } : {}) }));
	const shown = contract === 1 ? [] : childAreas(child, target);
	return { ...(contract === 1 ? {} : { contract }), childMapId: child.mapId, childKm, footprint, anchors, ...(shown.length ? { areas: shown } : {}), hash: projectionHash(childKm, footprint, anchors) };
}
/** A projection as its Country holds it, placed. */
export function protectedBlock(objectId: string, projection: UpwardProjection, offsetKm: readonly [number, number], sea?: ProtectedGeography['sea']): ProtectedGeography {
	return structuredClone({ ...(projection.contract ? { contract: projection.contract } : {}), objectId, childMapId: projection.childMapId, offsetKm: [offsetKm[0], offsetKm[1]], childKm: projection.childKm, projectionHash: projection.hash, footprint: projection.footprint, anchors: projection.anchors, ...(sea ? { sea } : {}), ...(projection.areas ? { areas: projection.areas } : {}) });
}

/** One Region map and the place the author accepted for it: the top-left corner of its frame inside the Country's own ground, in kilometres, with what its sea is there. */
export interface Placement { child: MapDocument; offsetKm: readonly [number, number]; sea?: ProtectedGeography['sea']; }
/** The climate and cover a new parent map starts from: what the child maps it is made around show, weighted by their land. Null once the map
 * has geography or a preference was changed: only untouched initial defaults are fitted, and explicit owner preferences and every accepted
 * parent/child recipe stay intact. The parameter step shows these values, and `planProtection` uses the same for a map generated without it. */
export function preferencesAround(map: MapDocument, children: readonly MapDocument[]): V2Recipe['preferences'] | null {
	const recipe = map.generator.v2?.recipe; if (!recipe || map.layers.length) return null;
	const defaults = (map.scale === 'world' ? DEFAULT_WORLD_RECIPE : map.scale === 'continent' ? DEFAULT_CONTINENT_RECIPE : DEFAULT_COUNTRY_RECIPE).preferences;
	if (!Object.entries(defaults).every(([key, value]) => recipe.preferences[key as keyof typeof defaults] === value)) return null;
	const summaries = children.map(child => geographySummaryReader(child).read()).filter(s => s !== null), total = summaries.reduce((sum, s) => sum + s.areaKm2, 0); if (!total) return null;
	const average = (field: 'temperature' | 'moisture' | 'elevation') => summaries.reduce((sum, s) => sum + s[field] * s.areaKm2 / total, 0);
	return summaryPreferences(recipe.preferences, { ...summaries[0]!, temperature: average('temperature'), moisture: average('moisture'), elevation: average('elevation'),
		biomes: summaries.flatMap(s => s.biomes.map(b => ({ kind: b.kind, share: b.share * s.areaKm2 / total }))) }, recipe.scale);
}
/** The Country as a whole-map generation takes it: every `kept` block, and for each placed Region a Country object with the
 * Region's Lore, the binding to its map and its protected block. An object that already stands for that Lore is used, with
 * its ID and binding; otherwise one is made. Nothing is generated, saved or changed here, and no Region is touched. */
export function planProtection(country: MapDocument, kept: readonly ProtectedGeography[], placements: readonly Placement[], contract: ContinuityContract = NEWEST_CONTRACT): MapDocument {
	const target = targetOf(country.scale), self = named(target);
	if (country.generator.id !== `${target}-v2` || !country.generator.v2) throw new Error('Existing Region maps can be placed in a Country V2 map only.');
	const input = structuredClone(country), blocks = structuredClone([...kept]);
	for (const { child, offsetKm, sea } of placements) {
		// The kind of the area is the kind of the map: a Country map is a Country of the Continent, a Region map a direct Region. No Country is made to hold a Region.
		const part = named(child.scale);
		if (child.owner.kind !== country.owner.kind || child.owner.id !== country.owner.id) throw new Error(`A ${part} map of another owner cannot be placed in this ${self}.`);
		const held = child.generator.v2?.inherited;
		if (held) throw new Error(held.parentMapId === country.mapId ? `This ${part} map was generated from this ${self} and already shows its ground.` : `This ${part} map is linked to another parent map. Its geography cannot be placed in a second one.`);
		const projection = upwardProjection(child, target, contract), existing = input.objects.find(object => object.lorePath === child.locationPath);
		if (existing?.geometry && existing.geometry.type !== 'multipolygon') throw new Error(`This ${part}’s Location is placed on the ${self} as a point. Unplace it before its map is placed as an area.`);
		if (existing && areaRole(input, existing.id) === 'semantic') throw new Error(`This ${part}’s Location is a semantic area of the ${self}. Unplace it before its map is placed as a ${part}.`);
		let id = existing?.id ?? `${child.scale}-${child.mapId}`; for (let suffix = 1; !existing && input.objects.some(object => object.id === id); suffix++) id = `${child.scale}-${child.mapId}-${suffix}`;
		if (blocks.some(block => block.objectId === id || block.childMapId === child.mapId)) throw new Error(`This ${part} map is already placed in this ${self}.`);
		if (!existing) input.objects.push({ id, kind: child.scale, origin: 'authored', geometry: null, placementState: 'unplaced', lorePath: child.locationPath });
		else existing.kind = child.scale;
		const binding = input.childMaps.find(item => item.objectId === id);
		if (binding?.continuity && binding.childMapId !== child.mapId) throw new Error(`This ${part}’s area is linked to another child map.`);
		if (binding) binding.childMapId = child.mapId; else input.childMaps.push({ objectId: id, childMapId: child.mapId });
		blocks.push(protectedBlock(id, projection, offsetKm, sea));
	}
	if (blocks.length) dormantInfluence(input);
	if (blocks.length) input.generator.v2!.protected = blocks.sort((a, b) => a.objectId < b.objectId ? -1 : 1); else delete input.generator.v2!.protected;
	const recipe = input.generator.v2!.recipe; recipe.preferences = preferencesAround(input, placements.map(({ child }) => child)) ?? recipe.preferences;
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
			const generated = { ...(object.name ? { name: object.name } : {}), ...(object.origin === 'generated' ? { generatedPopulation: provisional(object) } : object.generatedPopulation !== undefined ? { generatedPopulation: object.generatedPopulation } : {}), ...(object.importance ? { importance: object.importance } : {}) };
			if (own) { Object.assign(own, { geometry: follows && own.geometry?.type === 'point' && own.geometry.point.every((v, k) => Math.abs(v - point[k]!) < 2e-9) ? own.geometry : { type: 'point', point }, ...generated, /* Another note linked here is the author's to replace. */ ...(object.lorePath && (!own.lorePath || own.lorePath === object.lorePath) ? { lorePath: object.lorePath, placementState: 'pinned' } : {}) }); delete own.needsAttention; }
			else out.objects.push({ id, kind: 'city', origin: object.lorePath ? 'authored' : 'generated', geometry: { type: 'point', point }, ...(object.lorePath ? { lorePath: object.lorePath } : {}), placementState: object.lorePath ? 'pinned' : 'generated', ...generated });
		}
	}
	return out;
}
/** What a whole-map generation of the Country keeps of the Regions it already holds: each as its map is now, at the place
 * its link gives it. A block whose area object or binding is gone is dropped; one whose child map cannot be read keeps the
 * projection the Country was last generated around. */
export function refreshProtection(country: MapDocument, children: readonly MapDocument[], contract: ContinuityContract = NEWEST_CONTRACT): ProtectedGeography[] {
	const recipe = country.generator.v2?.recipe, extent = mapExtent(country);
	return (country.generator.v2?.protected ?? []).flatMap((block): ProtectedGeography[] => {
		const binding = country.childMaps.find(item => item.objectId === block.objectId);
		if (!recipe || !extent || binding?.childMapId !== block.childMapId || !country.objects.some(object => object.id === block.objectId)) return [];
		const child = children.find(item => item.mapId === block.childMapId); let projection: UpwardProjection;
		try { if (!child) return [structuredClone(block)]; projection = upwardProjection(child, targetOf(country.scale), contract); } catch { return [structuredClone(block)]; }
		// A child regenerated from the Country since has another frame; its link says where that frame lies.
		// On a World the place is read back from the atlas, where the frame's width follows from its latitude.
		const t = binding.continuity?.transform, ground = ownGround(recipe), sized = !!t && t.childKm[0] === projection.childKm[0] && t.childKm[1] === projection.childKm[1], moved = recipe.scale === 'world' ? t && sized && worldOffset(recipe, t) || block.offsetKm
			: t && sized && t.parentKm[0] === extent[0] && t.parentKm[1] === extent[1]
			? [0, 1].map(axis => Math.max(0, Math.round((t.originKm[axis]! - (extent[axis]! - ground[axis]!) / 2) * 1e6) / 1e6)) as [number, number] : block.offsetKm;
		const offsetKm = Math.abs(moved[0] - block.offsetKm[0]) < 1e-5 && Math.abs(moved[1] - block.offsetKm[1]) < 1e-5 ? block.offsetKm : moved;
		return [protectedBlock(block.objectId, projection, offsetKm, block.sea)];
	});
}

/** The child as it is saved when the link is established: the same geography, now holding its accepted copy of what the
 * Country hands down. Its physical layers were not generated from that copy, so their keys are restated: the map is what
 * the Country was generated around, and a layer that was current stays current. A stale layer stays stale. */
function adopted(child: MapDocument, parent: MapDocument, inherited: InheritedGeography): MapDocument {
	const next = structuredClone(child), before = next.generator.v2!, config = dormantConfig({ ...before, inherited });
	for (const layer of next.layers) if ((physical(layer.kind) || layer.kind === 'climate') && layer.generatedWith?.key === v2CurrentKey(next.generator.seed, before, layer)) layer.generatedWith.key = v2CurrentKey(next.generator.seed, config, layer);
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
/** The areas of a parent map that were reshaped since their child maps took them. Making a layer of the parent again on the same
 * ground must not renew such a link: it would read as current while the child map still lacks the ground it gained. */
export function awaitsBorder(parent: MapDocument): Set<string> {
	return new Set((parent.generator.v2?.protected ?? []).flatMap(block => { const record = parent.childMaps.find(item => item.objectId === block.objectId)?.continuity, now = record?.mode === 'linked' ? areaFootprint(parent, block.objectId) : null; return record && now && footprintHash(now.polygons) !== record.footprintHash ? [block.objectId] : []; }));
}
export interface ProtectedLinks { children: MapDocument[]; link: (parent: MapDocument, saved: readonly MapDocument[]) => MapDocument; }
export function planProtectedLinks(parent: MapDocument, children: readonly MapDocument[], /** Of a link that is new. */ fresh: ContinuityContract = NEWEST_CONTRACT, /** Areas whose child map has not taken their border yet (`awaitsBorder`). */ waiting: ReadonlySet<string> = new Set()): ProtectedLinks | null {
	const recipe = parent.generator.v2?.recipe, extent = mapExtent(parent), links: { objectId: string; childMapId: string; transform: ContinuityTransform; refs: ContinuityFeatureRef[] }[] = [], next: MapDocument[] = [];
	for (const block of parent.generator.v2?.protected ?? []) {
		if (waiting.has(block.objectId)) continue;
		const binding = parent.childMaps.find(item => item.objectId === block.objectId), child = children.find(item => item.mapId === block.childMapId), childKm = child ? mapExtent(child) : null;
		if (!recipe || !extent || binding?.childMapId !== block.childMapId || binding.continuity?.mode === 'detached' || !child || !childKm || childKm[0] !== block.childKm[0] || childKm[1] !== block.childKm[1]) continue;
		const held = child.generator.v2?.inherited; if (held && (held.parentMapId !== parent.mapId || held.parentObjectId !== block.objectId)) continue;
		if (areaFootprint(parent, block.objectId)?.role !== 'administrative') continue;
		const transform = patchTransform(recipe, block), frame = protectedFrame(recipe); if (frame.widthKm !== extent[0] || frame.heightKm !== extent[1]) continue;
		// A parent's regeneration does not regenerate the child: an existing link keeps its contract, a new one takes the newest.
		const contract = binding.continuity ? contractOf(binding.continuity) : fresh; let inherited: InheritedGeography;
		try { const outline = contract === 1 ? undefined : planOutline(parent, block.objectId); inherited = inheritedGeography(parent, block.objectId, transform, parentAnchors(parent, block.objectId, transform, contract, outline), (binding.continuity?.continuityRevision ?? 0) + 1, contract, outline); } catch { continue; }
		const record = binding.continuity, refs = inherited.anchors.map(anchor => anchor.ref);
		if (record && held && record.footprintHash === inherited.footprintHash && record.outlineHash === inherited.outlineHash && held.outlineHash === inherited.outlineHash && JSON.stringify(record.transform) === JSON.stringify(transform) && sameRefs(record.inheritedFeatureRefs, refs)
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
/** Cells of a map that hold a place it shares with another map, where the place itself is not on lost ground. A refined border can pass between a place and the middle of its cell. */
export function placeCells(child: MapDocument, lost: (p: MapPoint) => boolean): number[] {
	const d = simulation(child, 'boundary', 'domain'), extent = mapExtent(child)!, locator = cellLocator(d.mesh, extent[0] / extent[1]), connected = connectedLocationIds(child);
	return child.objects.flatMap(object => object.geometry?.type === 'point' && connected.has(object.id) && !lost(object.geometry.point) ? [locator.at(object.geometry.point)] : []);
}
const AREA_LAYERS = ['elevation', 'water', 'climate', 'terrain'] as const;
/** The border-only re-fit of a Region map: its land inside `removed` (outlines in its own coordinates) stops being its
 * land and becomes ground it does not own, as the ground beyond a linked child's footprint is. Nothing is simulated again:
 * heights, drainage, climate and every cell that stays are exactly what they were, and no layer gets a new revision. Only
 * what follows from the land is derived again: the outline of the land, each layer's areas without the cells that went, a
 * river ended where it leaves the land (a river cut in two is two rivers), and the Region's own areas without those cells.
 * A placement the author keeps that now lies beyond the border is flagged and keeps its Lore; a generated point nobody has
 * kept goes with its ground. Null when no land of the Region lies there. Pure. */
export async function cutBorder(child: MapDocument, removed: readonly PolygonArea[], checkpoint: Checkpoint = async () => {}, /** A connected place inside the new border keeps the cell it stands in, wherever that cell's middle lies (contract 2). */ holdPlaces = false): Promise<MapDocument | null> {
	const out = structuredClone(child), d = simulation(out, 'boundary', 'domain'), extent = mapExtent(out);
	const lies = (p: MapPoint) => removed.some(area => inside(p, area.outer) && !area.holes.some(hole => inside(p, hole)));
	const kept = new Set(holdPlaces && extent ? placeCells(child, lies) : []), cut = d.mesh.sites.flatMap((p, i) => d.mask[i]! > 0 && lies(p) && !kept.has(i) ? [i] : []), gone = new Set(cut); if (!cut.length || !extent) return null;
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
	const locator = cellLocator(d.mesh, extent[0] / extent[1]), bound = new Set(out.childMaps.map(binding => binding.objectId)), connected = connectedLocationIds(out), yielding = yieldingPlaceIds(out), routeBound = new Set(routesLayer(out)?.routes?.nodes.flatMap(n => n.objectId ? [n.objectId] : []) ?? []);
	out.objects = out.objects.filter(object => {
		const g = object.geometry; if (!g || g.type === 'multipolygon' || !(g.type === 'point' ? [g.point] : g.points).some(p => gone.has(locator.at(p)))) return true;
		if (yielding.has(object.id) && !routeBound.has(object.id)) return false;
		if (connected.has(object.id) && !yielding.has(object.id)) throw new Error('This border would exclude a connected Location. Detach geography or keep its ground. Nothing was changed.');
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
/** The ground an area lost, in its child map's coordinates: its cells, or under contract 2 what lies there on the child, up to its own border and through the edge field where the new one runs. */
function cutAway(parent: MapDocument, objectId: string, was: readonly number[], lost: readonly number[], record: MapContinuity): PolygonArea[] {
	if (contractOf(record) === 1 || !areaFootprint(parent, objectId)) return transformFootprint(areaPolygons(simulation(parent, 'boundary', 'domain').mesh, lost), record.transform);
	return transformFootprint(withinBox(lostGround(parent, objectId, was, lost, true), frameBox(record.transform)), record.transform);
}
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
		const shaped = await cutBorder(child, cutAway(before, block.objectId, was, was.filter(cell => !stays.has(cell)), record), checkpoint, contractOf(record) >= 2);
		const notice = beyondBorder(child.scale);
		if (shaped) { next.set(child.mapId, shaped); cut.push(child.mapId); flagged += shaped.objects.filter(object => object.needsAttention === notice).length - child.objects.filter(object => object.needsAttention === notice).length; }
		renewed[k] = protectedBlock(block.objectId, upwardProjection(shaped ?? child, target, contractOf(block)), block.offsetKm, block.sea);
	}
	if (!config || JSON.stringify(renewed) === JSON.stringify(blocks) && !cut.length && blocks.every(block => grown.has(block.objectId) || JSON.stringify(areaCells(before, block.objectId)) === JSON.stringify(areaCells(after, block.objectId)))) return null;
	if (grown.size) throw new Error('This edit enlarges one area that has a map of its own and moves the border of another inward. Apply the two changes one after the other. Nothing was changed.');
	// The Country's layers were not generated again: a layer that was current for the blocks it had is current for the renewed ones.
	const parent = structuredClone(after), fresh = { ...parent.generator.v2!, protected: renewed };
	for (const layer of parent.layers) if (layer.generatedWith?.key === v2CurrentKey(before.generator.seed, config, layer)) layer.generatedWith.key = v2CurrentKey(parent.generator.seed, fresh, layer);
	parent.generator.v2 = fresh;
	const changed = blocks.filter(block => JSON.stringify(areaCells(before, block.objectId)) !== JSON.stringify(areaCells(after, block.objectId))), waiting = awaitsBorder(before); for (const block of changed) waiting.delete(block.objectId);
	const links = planProtectedLinks(parent, [...next.values()], undefined, waiting);
	if (!links || changed.some(block => !links.children.some(child => child.mapId === block.childMapId))) throw new Error(target === 'world' ? 'The link to a Continent map could not be renewed with this border. Regenerate the World as a whole first. Nothing was changed.' : target === 'continent' ? 'The link to a child map could not be renewed with this border. Regenerate the Continent as a whole first. Nothing was changed.' : 'The link to a Region map could not be renewed with this border. Regenerate the Country as a whole first. Nothing was changed.');
	return { parent, children: links.children, link: links.link, cut, flagged: Math.max(0, flagged) };
}
const shownHashes = new WeakMap<MapDocument, Map<string, string>>();
/** Identity of what a child shows of itself at its parent's scale now, without its roads; empty when it cannot be projected, which is not what the parent was generated around. Kept beside a stored, frozen child. */
function shownHash(child: MapDocument, target: ReturnType<typeof targetOf>, contract: ContinuityContract): string {
	const known = Object.isFrozen(child) ? shownHashes.get(child) ?? new Map<string, string>() : null, key = `${target}|${contract}`, held = known?.get(key); if (held !== undefined) return held;
	let hash = ''; try { const projection = upwardProjection(child, target, contract); hash = projectionHash(projection.childKm, projection.footprint, projection.anchors.filter(a => !isRouteAnchor(a.ref.type))); } catch { /* Not projected. */ }
	if (known) { known.set(key, hash); shownHashes.set(child, known); } return hash;
}
/** A binding's continuity state, as `continuityStatus` gives it, and for a Region that existed first also whether its own
 * map still shows what the Country was generated around. Local terrain, places and areas are not projected; changes
 * to the physical skeleton or the coarse climate signature require explicit parent refresh. */
export function linkStatus(parent: MapDocument, objectId: string, child: MapDocument | null): ContinuityStatus {
	const status = continuityStatus(parent, objectId, child), block = parent.generator.v2?.protected?.find(item => item.objectId === objectId);
	if (!block || status.state === 'none' || status.state === 'detached' || child?.mapId !== block.childMapId || !child.generator.v2) return status;
	return shownHash(child, targetOf(parent.scale), contractOf(block)) === projectionHash(block.childKm, block.footprint, block.anchors.filter(a => !isRouteAnchor(a.ref.type))) ? status : { state: 'review', reasons: [...status.reasons, { reason: 'projection-changed' }] };
}
