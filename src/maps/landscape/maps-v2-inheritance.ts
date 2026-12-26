import { worldAtlas } from './maps-v2-recipe';
import type { ImageMapDocument } from '../image/maps-image-model';
import { climateAnchors, climateCells } from './maps-v2-climate';
import { geographySummaryReader, summaryPreferences } from './maps-v2-geography-summary';
import { forestCartographySupported, validateMap, type MapDocument, type MapLayer, type MapObject, type MapPoint } from '../maps-model';
import { AREA_REFIT, HANDED_AREA, NATURAL_AREA, NOT_HANDED, areaCells, areaFootprint, areaPolygons, areaRole, areasCurrent, areasLayer, releaseArea, setAreaCells, type AreaRole } from './maps-v2-areas';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { bendOf } from './maps-v2-edge-field';
import { mountainGuide } from './maps-v2-mountains';
import { seaDepths } from './maps-v2-sea';
import { lakeSources, riverSources, shoreLakeSources } from './maps-v2-waters';
import { frameBox, groundInFrame, holdsPoint, ownBlock, planOutline, shoreWater, withinBox, type AreaOutline } from './maps-v2-outlines';
import { inside, signedArea, type PolygonArea } from './maps-v2-mesh';
import { validAreas } from './maps-v2-validation';
import { supportedChildFrame } from './maps-v2-child-frame';
import { DEFAULT_CITY_RECIPE, DEFAULT_CONTINENT_RECIPE, DEFAULT_COUNTRY_RECIPE, DEFAULT_REGION_RECIPE, RECIPE_LIMITS, normalizeCityRecipe, normalizeContinentRecipe, normalizeCountryRecipe, normalizeRegionRecipe, type V2Recipe } from './maps-v2-recipe';
import { acceptSettlement, cityEnvironment, initialSettlement, type CityProfileDraft, type CitySettlement } from '../city/maps-city-profile';
import { withProjection } from '../city/rendering/maps-city-projection';
import { cityFrameKm, fitCityFrame, frameHeightKm, framePopulation, refitSettlement, settlementFrameNeed, type CityFrameNeed, type CityFrameSuggestion, type CityGroundSample } from '../city/maps-city';
import { hops, sampler } from './maps-v2-fields';
import { worldLatitude } from './maps-world-projection';
import { runoff, settlementData, simulation } from './maps-region-v2';
import { staleLayers } from '../generation/maps-regeneration';
import { clipCityAreas } from '../city/generation/maps-city-shores';
import { countryRouteCrossings, handedRegionRoads, handedRoadsOf, handsItsRoads, releaseRemovedRoads, takesAllRoads, transportRoutes } from '../routes/maps-route-continuity';
import { roadBend, roadReader } from '../routes/maps-route-bend';
import { routeIssueReader, routesLayer } from '../routes/maps-routes';
import { NEWEST_CONTRACT, cityPoint, clipLine, compareContinuity, continuityOf, contractOf, establishContinuity, extractAnchors, frameFootprint, inheritedGeography, isPlaceAnchor, lineCrossings, linkOutline, looseRoads, connectedLocationIds, transformFootprint, mapExtent, placeReviewOnly, takesPlaces, pointFrame, setContinuity, toChild, toParent, routeAnchorPresent, routeReviewOnly, seaReviewOnly,
	type AnchorExtractor, type AnchorSource, type ContinuityAnchor, type ContinuityContract, type ContinuityFeatureRef, type HandedRef, type ContinuityStatus, type ContinuityTransform, type InheritedGeography, type MapContinuity } from './maps-continuity';

/** What a V2 map with the shared physical pipeline (`region-v2`, `country-v2`, `continent-v2`, `world-v2`) hands to a linked child: the readers of its parent-visible geography and the
 * plan of a link. The contract (`maps-continuity.ts`) knows no scale; this module knows the `region-v2` simulation. A
 * later V2 scale adds its own extractors here and reuses everything else. Pure: accepted documents in, plain data out. */
const PHYSICAL = ['boundary', 'elevation', 'water', 'rivers'] as const;
/** The readers of parent-visible physical geography under link contract 1, for a child frame `transform`:
 * - `land`: land or sea at every parent cell in the frame, so the parent's coast is the child's coast. Ground beyond the
 *   parent's own border is land, with its relief, on a Country only; every other parent reads it as sea, which gives an
 *   inland child a coast it does not have. Contract 2 hands the coast down as polygons instead (`bentExtractors`);
 * - `elevation`: the parent's height at those cells, the coarse relief the child refines;
 * - `ridge`: each stretch of a range spine inside the footprint, with where it crosses the edge;
 * - `river`: each stretch of a river inside the footprint, with its class and order and, where it crosses, the flow
 *   that arrives or leaves and the height there;
 * - `lake`: the part of each lake inside the footprint;
 * - `temperature`/`moisture`: bounded area-weighted fields of accepted owned ground in the child frame;
 * - `location`: every point object inside the footprint that is linked to Location Lore, and the part inside the
 *   footprint of every semantic area that is, so a place the author put on the parent stands at the same place on the
 *   child, as a point or as an area. Its identity is the parent object, not the Lore path, so a renamed note changes
 *   nothing. Larger scales also hand down generated city points without Lore, and a Country or Region hands down its named points, which only an imported map's lineage holds; a generated link and unlinked areas remain unchanged.
 * Lines and lakes are clipped to the footprint; the two fields cover the whole child frame, because the child needs the
 * ground beside its footprint to know its coast and to interpolate relief up to its edge. */
export function regionV2Extractors(transform: ContinuityTransform): AnchorExtractor[] {
	const framed = (p: MapPoint) => { const q = toChild(transform, p); return q[0] >= 0 && q[0] <= 1 && q[1] >= 0 && q[1] <= 1; };
	const { aspectOf, stretches, river } = lineReaders(transform);
	return [
		source => climateAnchors(source, p => framed(p), false),
		source => {
			const d = simulation(source, 'boundary', 'domain'), e = simulation(source, 'elevation', 'elevation'), cells = d.mesh.sites.flatMap((p, i) => framed(p) ? [i] : []);
			const beyond = new Set(source.generator.id === 'country-v2' ? d.outside ?? [] : []), ground = (i: number) => d.mask[i]! > 0 || beyond.has(i);
			return [{ id: 'land', type: 'land', layerKind: 'boundary', geometry: { shape: 'field', samples: cells.map(i => ({ point: d.mesh.sites[i]!, value: ground(i) ? 1 : 0 })) } },
				{ id: 'elevation', type: 'elevation', layerKind: 'elevation', geometry: { shape: 'field', samples: cells.map(i => ({ point: d.mesh.sites[i]!, value: ground(i) ? e.heights[i]! : 0 })) } }];
		},
		(source, footprint) => {
			const d = simulation(source, 'boundary', 'domain'), e = simulation(source, 'elevation', 'elevation'), locator = cellLocator(d.mesh, aspectOf(source));
			return e.ridges.flatMap((line, i) => stretches(source, footprint, line, { type: 'ridge', layerKind: 'elevation', featureId: `v2-ridge-${i}` }, `ridge-${i}`, p => ({ elevation: e.heights[locator.at(p)]! })));
		},
		river,
		(source, footprint) => {
			const d = simulation(source, 'boundary', 'domain'), w = simulation(source, 'water', 'drainage'), terminal = new Set(w.terminal ?? []);
			const owned = (i: number) => footprint.some(area => inside(d.mesh.sites[i]!, area.outer) && !area.holes.some(hole => inside(d.mesh.sites[i]!, hole)));
			return w.lakes.flatMap((lake, k): AnchorSource[] => {
				const cells = lake.filter(owned), polygons = cells.length ? areaPolygons(d.mesh, cells) : [];
				return validAreas(polygons) ? [{ id: `lake-${k}`, type: 'lake', layerKind: 'water', featureId: `lake-${k}`, geometry: { shape: 'area', polygons }, attributes: { salt: terminal.has(k) ? 1 : 0 } }] : [];
			});
		},
		placedPoints,
		(source, footprint) => {
			// A linked semantic area (a forest, a waste, a site) may reach beyond the administrative area: the child gets the cells of it that the footprint owns.
			const mesh = simulation(source, 'boundary', 'domain').mesh, owned = (i: number) => footprint.some(area => inside(mesh.sites[i]!, area.outer) && !area.holes.some(hole => inside(mesh.sites[i]!, hole)));
			return linkedAreas(source, cells => { const own = cells.filter(owned); return own.length ? areaPolygons(mesh, own) : []; });
		},
	];
}
/** Point objects of the source that lie inside the footprint and matter to its child. */
const placedPoints: AnchorExtractor = (source, footprint) => {
			// Point objects are produced by the locations layer where the map has one; an authored point on a map without it is read against the mesh it stands on.
			const layerKind = source.layers.some(l => l.kind === 'settlements') ? 'settlements' : 'boundary';
			return source.objects.flatMap((object): AnchorSource[] => {
				// Only links of this contract count: a newer one beside it holds every kind of place, and must not put this one up for review.
				const established = source.childMaps.some(b => b.continuity?.mode === 'linked' && contractOf(b.continuity) === 1 && b.continuity.inheritedFeatureRefs.some(r => r.type === 'location' && r.source.featureId === object.id));
				const g = object.geometry; if ((!object.lorePath && !(source.scale !== 'region' && object.kind === 'city') && !((source.scale === 'region' || source.scale === 'country') && object.name) && !established) || g?.type !== 'point' || !footprint.some(area => inside(g.point, area.outer) && !area.holes.some(hole => inside(g.point, hole)))) return [];
				return [{ id: `location-${object.id}`, type: 'location', layerKind, featureId: object.id, geometry: { shape: 'point', point: g.point }, attributes: { kind: object.kind } }];
			});
};
/** The semantic areas linked to Lore, each with the outline `shape` gives the part of it that is handed down. */
const linkedAreas = (source: MapDocument, shape: (cells: readonly number[]) => PolygonArea[], /** Contract 2 also says what is drawn there, so a linked forest is a forest on the child. */ featured = false): AnchorSource[] => (areasLayer(source)?.areas.semantic ?? []).flatMap((area): AnchorSource[] => {
	const object = source.objects.find(item => item.id === area.objectId), polygons = object?.lorePath ? shape(area.cells) : [];
	return object && validAreas(polygons) ? [{ id: `location-${object.id}`, type: 'location', layerKind: 'subdivisions', featureId: object.id, geometry: { shape: 'area', polygons }, attributes: { kind: object.kind, ...(featured && object.feature ? { feature: object.feature } : {}), ...(featured ? { settled: 1 } : {}) } }] : [];
});
/** Everything placed inside an area's own border, whatever its kind and whether anyone has named it (link contract 2). The border decides, not the cell a place stands in, so between siblings each has
 * one owner. `settled` says that the child's ground makes room for it. What stands offshore lies in no area. */
const handedPlaces: AnchorExtractor = (source, outline) => {
	const layerKind = source.layers.some(l => l.kind === 'settlements') ? 'settlements' : 'boundary';
	return source.objects.flatMap((object): AnchorSource[] => { const g = object.geometry; return g?.type === 'point' && holdsPoint(outline, g.point) ? [{ id: `location-${object.id}`, type: 'location', layerKind, featureId: object.id, geometry: { shape: 'point', point: g.point }, attributes: { kind: object.kind, settled: 1 } }] : []; });
};
/** The part of each natural area of the parent that an area holds. A forest goes down from where forests are drawn, a Country or a Region: on a larger scale it only names a stretch of cover, which the climate
 * brings, and drawn over a whole child it would hide it. An area linked to Lore is a Location (`linkedAreas`). */
const naturalAreas = (source: MapDocument, own: ReadonlySet<number>, shape: (cells: readonly number[]) => PolygonArea[], /** For a child that existed first: only what the author drew over it, never what it showed itself. */ first: boolean): AnchorSource[] => (areasLayer(source)?.areas.semantic ?? []).flatMap((area): AnchorSource[] => {
	const object = source.objects.find(item => item.id === area.objectId), cells = area.cells.filter(cell => own.has(cell)); if (!object || object.lorePath || !cells.length || POLITICAL.test(object.id)) return [];
	// What the author drew or shaped goes down whatever it is and wherever; what a generator made, where it is a feature this map shows.
	const drawn = object.origin === 'authored' || object.placementState === 'pinned'; if (first && object.origin !== 'authored' || !drawn && (!object.feature || object.kind !== 'natural-feature' || object.feature === 'forest' && !forestCartographySupported(source))) return [];
	// An island that is all of the child is no feature of it.
	if (!drawn && object.feature === 'island' && cells.length > own.size * .8) return [];
	const polygons = shape(cells); return validAreas(polygons) ? [{ id: `area-${object.id}`, type: NATURAL_AREA, layerKind: 'subdivisions', featureId: object.id, geometry: { shape: 'area', polygons }, attributes: { ...(object.feature ? { feature: object.feature } : {}), ...(object.kind === 'natural-feature' ? {} : { kind: object.kind }), importance: object.importance ?? 3, ...(drawn ? { drawn: 1 } : {}), ...(object.name ? { name: object.name } : {}) } }] : [];
});
/** The share of a river's course before its gate that a child which existed first keeps of its own: enough for its new drainage to find the place where it left. */
const GATE_REACH = .3;
/** The readers of link contract 2. Everything the parent shows goes through its edge field, so a river still ends at the coast and
 * a lake still touches the border it touched; `outline` (the footprint given to every reader) is where it is cut. Places stay exactly
 * where they are, all of them (`handedPlaces`), and roads bend with the ground between them (`maps-route-bend.ts`).
 * - `coast`: all dry ground in the frame as polygons, other countries' included, in place of `land`. Absent where the frame shows no sea;
 * - `sea-depth`: where that sea is open and where it is deep on the parent, for the Water layer alone;
 * - the rest are the features of `regionV2Extractors`, read at the place they bend to.
 * A child that existed first is handed nothing it showed itself: no relief, crests, lakes, climate or natural areas of its own area, and of its
 * rivers only where they leave. */
function bentExtractors(parent: MapDocument, objectId: string, transform: ContinuityTransform, /** Only what is handed down of the parent's areas. */ areasAlone = false): AnchorExtractor[] {
	const bend = bendOf(parent), box = frameBox(transform), own = new Set(areaCells(parent, objectId)), block = ownBlock(parent, objectId), { aspectOf, stretches } = lineReaders(transform);
	const framed = (p: MapPoint) => p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3], held = (p: MapPoint): MapPoint => [Math.min(box[2], Math.max(box[0], p[0])), Math.min(box[3], Math.max(box[1], p[1]))];
	/** Cells as an area of the child: through the field, and no farther than the child's map reaches. */
	const shaped = (mesh: Parameters<typeof areaPolygons>[0], cells: readonly number[]) => cells.length ? withinBox(bend.outline(areaPolygons(mesh, cells)), box) : [];
	/** Whether a line can reach the child's frame at all once it is bent. */
	const room = 1.5 / Math.sqrt(simulation(parent, 'boundary', 'domain').mask.length), near = (line: readonly MapPoint[]) => line.some((p, k) => { const q = line[k + 1] ?? p;
		return Math.max(p[0], q[0]) >= box[0] - room && Math.min(p[0], q[0]) <= box[2] + room && Math.max(p[1], q[1]) >= box[1] - room && Math.min(p[1], q[1]) <= box[3] + room; });
	const drawnAreas: AnchorExtractor[] = [
		source => { const mesh = simulation(source, 'boundary', 'domain').mesh; return linkedAreas(source, cells => shaped(mesh, cells.filter(i => own.has(i))), true); },
		source => naturalAreas(source, own, cells => shaped(simulation(source, 'boundary', 'domain').mesh, cells), !!block),
		source => handedDivisions(source, objectId, cells => shaped(simulation(source, 'boundary', 'domain').mesh, cells)).flatMap(divisionAnchor),
	];
	if (areasAlone) return drawnAreas;
	return [
		source => climateCells(source, (p, i) => !(block && own.has(i)) && near([p]) && framed(bend.put(p)), p => held(bend.put(p))),
		source => { const polygons = groundInFrame(source, objectId, transform); return polygons ? [{ id: 'coast', type: 'coast', layerKind: 'boundary', geometry: { shape: 'area', polygons } }] : []; },
		source => seaDepths(source, simulation(source, 'boundary', 'domain'), bend, transform),
		source => {
			const d = simulation(source, 'boundary', 'domain'), e = simulation(source, 'elevation', 'elevation'), beyond = new Set(d.outside ?? []);
			const samples = d.mesh.sites.flatMap((site, i) => { if (block && own.has(i) || !near([site])) return []; const point = bend.put(site); return framed(point) ? [{ point, value: d.mask[i]! > 0 || beyond.has(i) ? e.heights[i]! : 0 }] : []; });
			return samples.length ? [{ id: 'elevation', type: 'elevation', layerKind: 'elevation', geometry: { shape: 'field' as const, samples } }] : [];
		},
		(source, outline) => {
			if (block) return [];
			const d = simulation(source, 'boundary', 'domain'), e = simulation(source, 'elevation', 'elevation'), locator = cellLocator(d.mesh, aspectOf(source));
			return e.ridges.flatMap((line, i) => near(line) ? stretches(source, outline, bend.line(line), { type: 'ridge', layerKind: 'elevation', featureId: `v2-ridge-${i}` }, `ridge-${i}`, p => ({ elevation: e.heights[locator.at(bend.look(p))]! })) : []);
		},
		(source, outline) => {
			if (block) return [];
			const { strength, crests } = mountainGuide(source), mesh = simulation(source, 'boundary', 'domain').mesh, heights = simulation(source, 'elevation', 'elevation').heights, locator = cellLocator(mesh, aspectOf(source)), reach = hops(mesh.neighbours, strength.map(v => v > 0));
			const samples = mesh.sites.flatMap((site, i) => { if (reach[i]! > 2 || !near([site])) return []; const point = bend.put(site); return framed(point) ? [{ point, value: strength[i]! }] : []; });
			return [...(samples.some(s => s.value > 0) ? [{ id: 'mountain', type: 'mountain', layerKind: 'elevation', geometry: { shape: 'field' as const, samples } }] : []),
				...crests.flatMap((line, i) => near(line) ? stretches(source, outline, bend.line(line), { type: 'crest', layerKind: 'elevation', featureId: `crest-${i}` }, `crest-${i}`, p => ({ elevation: heights[locator.at(bend.look(p))]! })) : [])];
		},
		(source, outline) => {
			if (block) return block.anchors.flatMap((anchor): AnchorSource[] => {
				const g = anchor.geometry, gate = anchor.ref.type === 'river' ? anchor.crossings?.find(crossing => !crossing.entering) : undefined; if (g.shape !== 'line' || !gate) return [];
				const length = (a: MapPoint, b: MapPoint) => Math.hypot((b[0] - a[0]) * transform.childKm[0], (b[1] - a[1]) * transform.childKm[1]), pieces = g.points.slice(1).map((p, k) => length(g.points[k]!, p)); let left = pieces.reduce((sum, v) => sum + v, 0) * GATE_REACH, from = g.points.length - 1;
				while (from > 1 && left > 0) left -= pieces[--from]!;
				const at = (p: MapPoint): MapPoint => held(toParent(transform, p));
				return [{ id: `river-gate-${anchor.ref.id}`, type: 'river', layerKind: 'rivers', geometry: { shape: 'line', points: g.points.slice(Math.min(from, g.points.length - 2)).map(at) }, ...(anchor.attributes ? { attributes: anchor.attributes } : {}), crossings: [{ ...gate, point: at(gate.point) }] }];
			});
			return riverSources(source, bend, outline, transform.parentKm, near, held);
		},
		(source, outline) => block ? block.sea === 'lake' ? shoreLakeSources(source, objectId, cells => shoreWater(source, objectId, cells, box)) : [] : lakeSources(source, objectId, bend, outline, polygons => withinBox(polygons, box)),
		handedPlaces, ...drawnAreas,
	];
}
/** The political map of an imported export, as its IDs name it through any number of hand-downs. */
const POLITICAL = /^(?:inherited-)*az-(state|province)-\d+$/u;
interface HandedDivision { object: MapObject; role: AreaRole; kind: string; polygons: PolygonArea[] | null; }
/** What an imported map hands the child of this area of its political map, clipped to the area. A World's states become its Continent child's Countries and its provinces that
 * child's overlays, the reading an imported Continent has. A Continent's provinces, imported or handed to it, become its Country child's Regions. Everything else hands down none, so a
 * generated map's anchors and hashes do not change. A clipped area with no valid outline has no polygons: it cannot be an anchor, and is reported on the child (`handedObjects`). */
function handedDivisions(source: MapDocument, objectId: string, shape: (cells: readonly number[]) => PolygonArea[] = cells => areaPolygons(simulation(source, 'boundary', 'domain').mesh, cells)): HandedDivision[] {
	const v2 = source.generator.v2, world = source.scale === 'world', scale = childScaleOf(source, objectId);
	if (!v2 || !(v2.imported || v2.inherited?.anchors.some(anchor => anchor.ref.type === HANDED_AREA)) || (world ? scale !== 'continent' : source.scale !== 'continent' || scale !== 'country')) return [];
	const own = new Set(areaCells(source, objectId));
	return (areasLayer(source)?.areas.semantic ?? []).flatMap((area): HandedDivision[] => {
		const object = source.objects.find(item => item.id === area.objectId), part = object ? POLITICAL.exec(object.id)?.[1] : undefined, cells = area.cells.filter(cell => own.has(cell));
		if (!object || !part || !cells.length || part === 'state' && !world) return [];
		const polygons = shape(cells);
		return [{ object, role: world && part === 'province' ? 'semantic' : 'administrative', kind: world && part === 'state' ? 'country' : 'region', polygons: validAreas(polygons) ? polygons : null }];
	});
}
const divisionAnchor = (division: HandedDivision): AnchorSource[] => division.polygons
	? [{ id: `division-${division.object.id}`, type: HANDED_AREA, layerKind: 'subdivisions', featureId: division.object.id, geometry: { shape: 'area', polygons: division.polygons }, attributes: { kind: division.kind, role: division.role } }] : [];
const handedExtractor = (objectId: string): AnchorExtractor => source => handedDivisions(source, objectId).flatMap(divisionAnchor);
/** The objects those areas are on a new child, Unplaced until its mesh gives them cells: `regenerateAreas` places the administrative ones and `placeInheritedAreas` the overlays.
 * The name is the child's own from here on, so renaming either map's copy leaves the link current. */
export function handedObjects(parent: MapDocument, objectId: string): MapObject[] {
	return handedDivisions(parent, objectId).map(({ object, kind, polygons }): MapObject => ({ id: `inherited-${object.id}`, kind, origin: 'authored', geometry: null, placementState: 'unplaced',
		...(object.name ? { name: object.name } : {}), ...(object.lorePath ? { lorePath: object.lorePath } : {}), ...(polygons ? {} : { needsAttention: NOT_HANDED }) }));
}
/** Line features of a source map as anchors under `transform`: the shared reading of rivers, range spines and roads. */
function lineReaders(transform: ContinuityTransform) {
	const aspectOf = (source: MapDocument) => { const e = mapExtent(source)!; return e[0] / e[1]; };
	// The direction of a crossing is physical. On every map but a World that is the map's own aspect, which the transform's
	// kilometres also have; on a World it is the aspect along the child frame's middle parallel, which only the transform has.
	const physicalAspect = transform.parentKm[0] / transform.parentKm[1];
	const same = (a: MapPoint, b: MapPoint) => a[0] === b[0] && a[1] === b[1];
	/** One anchor per stretch of `line` inside the footprint, each with the crossings at its own ends. */
	const stretches = (source: MapDocument, footprint: Parameters<AnchorExtractor>[1], line: MapPoint[], base: Omit<AnchorSource, 'id' | 'geometry' | 'crossings'>, id: string, at: (p: MapPoint) => AnchorSource['attributes']): AnchorSource[] => {
		const crossings = lineCrossings(line, footprint, physicalAspect);
		return clipLine(line, footprint).map((points, k) => {
			const ends = crossings.filter(c => same(c.point, points[0]!) && c.entering || same(c.point, points[points.length - 1]!) && !c.entering).map(c => ({ ...c, attributes: at(c.point) }));
			return { ...base, id: `${id}-${k}`, geometry: { shape: 'line' as const, points }, ...(ends.length ? { crossings: ends } : {}) };
		});
	};
	const river: AnchorExtractor = (source, footprint) => {
		const d = simulation(source, 'boundary', 'domain'), e = simulation(source, 'elevation', 'elevation'), w = simulation(source, 'water', 'drainage'), r = simulation(source, 'rivers', 'rivers');
		const locator = cellLocator(d.mesh, aspectOf(source)), features = source.layers.find(l => l.kind === 'rivers')!.features;
		return features.flatMap((feature, i) => feature.geometry.type !== 'polyline' ? [] : stretches(source, footprint, feature.geometry.points,
			// `runoff` is the parent's total, so a child can tell how large a river is on the parent's scale, whatever its own size.
			{ type: 'river', layerKind: 'rivers', featureId: feature.id, attributes: { class: feature.kind, order: r.order?.[i] ?? 1, runoff: runoff(d.mask, w) } }, `river-${i}`,
			p => { const cell = locator.at(p); return { flow: w.accumulation[cell]!, elevation: e.heights[cell]! }; }));
	};
	return { aspectOf, stretches, river };
}
/** Samples along the longer side of a City frame for the ground fields, and for the broad climate envelope. */
const CITY_GROUND_SAMPLES = 24, CITY_CLIMATE_SAMPLES = 6;
const citySourceShores=new WeakMap<MapDocument,{layer:MapLayer;revision:number;key:string|undefined;simulation:MapLayer['simulation'];areas:PolygonArea[]}>();
function cityPhysicalShore(source:MapDocument):PolygonArea[] {
    const layer=source.layers.find(l=>l.kind==='boundary')!,cached=citySourceShores.get(source);
    if(cached&&cached.layer===layer&&cached.revision===layer.revision&&cached.key===layer.generatedWith?.key&&cached.simulation===layer.simulation)return cached.areas;
    const d=simulation(source,'boundary','domain'),beyond=new Set(d.outside??[]);
    const areas=areaPolygons(d.mesh,d.mask.flatMap((v,i)=>v>0||beyond.has(i)?[i]:[]));
    if(!validAreas(areas))throw new Error('Region physical shoreline needs review before City inheritance.');
    citySourceShores.set(source,{layer,revision:layer.revision,key:layer.generatedWith?.key,simulation:layer.simulation,areas});return areas;
}
/** What a Region V2 map hands to the City map anchored on one of its points. A City frame is a few of the Region's cells
 * across at most, often less than one, so nothing is read cell by cell: every field is sampled on a bounded lattice inside
 * the frame, whatever the Region's detail or the City's size.
 * - `land`: land or sea of the Region's cell under each sample, so the Region's coast is the City's coast; ground beyond the
 *   Region's own territory is land too, because a City map is no territory;
 * - `elevation`: the Region's relief interpolated at each sample, which the City refines;
 * - `lake`: only where a lake of the Region reaches the frame, whether its cell is under each sample;
 * - `temperature`/`moisture`: the Region's accepted climate on a coarser lattice;
 * - `river`: each stretch of a Region river inside the frame, as for any linked child;
 * - `road`: each stretch of an accepted Region route inside the frame, with its class and where it enters or leaves: the
 *   entrances the City's own streets will later meet. Never an input of a physical layer;
 * - `city-centre`: the City's own point, the continuity anchor its frame was derived from.
 * Range spines are not handed down: at this scale a range is the relief the elevation field already carries. */
export function cityExtractors(transform: ContinuityTransform, objectId: string): AnchorExtractor[] {
	const { aspectOf, stretches, river } = lineReaders(transform), lattice = (longer: number) => cityLattice(transform, longer);
	return [
		cityGroundExtractor(transform),
		source => {
			const d = simulation(source, 'boundary', 'domain'), c = source.layers.find(l => l.kind === 'climate')?.simulation, land = d.mesh.sites.flatMap((_, i) => d.mask[i]! > 0 ? [i] : []);
			if (c?.kind !== 'climate' || c.temperature.length !== d.mask.length || c.moisture.length !== d.mask.length || !land.length) return [];
			const aspect = aspectOf(source), points = lattice(CITY_CLIMATE_SAMPLES);
			return (['temperature', 'moisture'] as const).map(type => { const field = sampler(land.map(i => ({ point: d.mesh.sites[i]!, value: c[type][i]! })), aspect);
				return { id: type, type, layerKind: 'climate', geometry: { shape: 'field' as const, samples: points.map(point => ({ point, value: Math.min(1, Math.max(0, field.blend(point))) })) } }; });
		},
		river,
		(source, footprint) => (routesLayer(source)?.routes?.edges ?? []).flatMap(edge => stretches(source, footprint, edge.points, { type: 'road', layerKind: 'routes', featureId: edge.id, attributes: { class: edge.class } }, `road-${edge.id}`, () => ({ class: edge.class }))),
		source => { const point = cityPoint(source, objectId); return point ? [{ id: 'city-centre', type: 'city-centre', layerKind: source.layers.some(l => l.kind === 'settlements') ? 'settlements' : 'boundary', featureId: objectId, geometry: { shape: 'point' as const, point } }] : []; },
	];
}
/** The bounded lattice of a City frame, in the Region's coordinates: `longer` samples along the frame's longer side. */
function cityLattice(transform: ContinuityTransform, longer: number): MapPoint[] {
	const frameAspect = transform.childKm[0] / transform.childKm[1];
	const columns = frameAspect >= 1 ? longer : Math.max(3, Math.round(longer * frameAspect)), rows = frameAspect >= 1 ? Math.max(3, Math.round(longer / frameAspect)) : longer, out: MapPoint[] = [];
	for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) { const p = toParent(transform, [x / (columns - 1), y / (rows - 1)]); out.push([Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1]))]); }
	return out;
}
/** The Region's land, relief and lakes inside a frame, on that lattice: the ground fields of a City link, and what a frame is fitted to. */
function cityGroundExtractor(transform: ContinuityTransform): AnchorExtractor {
	return source => {
		const d = simulation(source, 'boundary', 'domain'), e = simulation(source, 'elevation', 'elevation'), w = simulation(source, 'water', 'drainage'), extent = mapExtent(source)!, aspect = extent[0] / extent[1], locator = cellLocator(d.mesh, aspect);
		const beyond = new Set(d.outside ?? []), ground = (i: number) => d.mask[i]! > 0 || beyond.has(i), lake = new Set(w.lakes.flat());
		const relief = sampler(d.mesh.sites.map((point, i) => ({ point, value: ground(i) ? e.heights[i]! : 0 })), aspect), points = cityLattice(transform, CITY_GROUND_SAMPLES), cells = points.map(p => locator.at(p));
        const shores=clipCityAreas(cityPhysicalShore(source),p=>toChild(transform,p)),partial=shores.reduce((s,a)=>s+Math.abs(signedArea(a.outer))-a.holes.reduce((s,h)=>s+Math.abs(signedArea(h)),0),0)<1-1e-8;
        const cliffs=source.layers.find(l=>l.kind==='terrain')?.features.filter(f=>f.kind==='sea-cliff').flatMap(f=>f.geometry.type==='multipolygon'?f.geometry.polygons:f.geometry.type==='polygon'?[{outer:f.geometry.points,holes:[]}]:[])??[];
        const cliffValues=cliffs.length?cells.map(i=>cliffs.some(a=>inside(d.mesh.sites[i]!,a.outer)&&!a.holes.some(h=>inside(d.mesh.sites[i]!,h)))?1:0):[];
        const lakeBodies=w.lakes.flatMap((body,i):AnchorSource[]=>{
            const polygons=clipCityAreas(areaPolygons(d.mesh,body),p=>toChild(transform,p));
            return polygons.length?[{id:`lake-body-${i}`,type:'lake-body',layerKind:'water',featureId:`lake-${i}`,attributes:{salt:w.terminal?.includes(i)?1:0},geometry:{shape:'area',polygons:polygons.map(a=>({outer:a.outer.map(p=>toParent(transform,p)),holes:a.holes.map(h=>h.map(p=>toParent(transform,p)))}))}}]:[];
        });
		return [{ id: 'land', type: 'land', layerKind: 'boundary', geometry: { shape: 'field' as const, samples: points.map((point, k) => ({ point, value: ground(cells[k]!) ? 1 : 0 })) } },
			{ id: 'elevation', type: 'elevation', layerKind: 'elevation', geometry: { shape: 'field' as const, samples: points.map((point, k) => ({ point, value: ground(cells[k]!) ? relief.blend(point) : 0 })) } },
            ...(partial&&shores.length?[{id:'coast',type:'coast',layerKind:'boundary',geometry:{shape:'area' as const,polygons:shores.map(a=>({outer:a.outer.map(p=>toParent(transform,p)),holes:a.holes.map(h=>h.map(p=>toParent(transform,p)))}))}}]:[]),
            ...(cliffValues.some(v=>v>0)?[{id:'sea-cliff',type:'sea-cliff',layerKind:'terrain',geometry:{shape:'field' as const,samples:points.map((point,k)=>({point,value:cliffValues[k]!}))}}]:[]),
			...(lakeBodies.length ? [{ id: 'lake', type: 'lake', layerKind: 'water', geometry: { shape: 'field' as const, samples: points.map((point, k) => ({ point, value: lake.has(cells[k]!) ? 1 : 0 })) } },...lakeBodies] : [])];
	};
}
/** A parent's physical layers must be current before its geography is read for a child. */
function requireCurrentGround(parent: MapDocument): void {
	const stale = staleLayers(parent).filter(kind => (PHYSICAL as readonly string[]).includes(kind));
	if (stale.length) throw new Error(`The map that holds this area has stale layers (${stale.join(', ')}). Regenerate them there before its geography is handed to a child map.`);
}
/** How much ground around a frame is read to fit it: twice the frame across and down, within the Region. */
const CITY_FRAME_REACH = 2;
/** The Region's ground around a City's point, for fitting a frame of about `sizeKm`: the same bounded lattice a City link
 * reads, over a window around the point, as kilometres from that point. Null when the object is no placed point of a V2 map. */
export function cityGround(parent: MapDocument, objectId: string, sizeKm: readonly [number, number]): CityGroundSample[] | null {
	const parentKm = mapExtent(parent), point = cityPoint(parent, objectId); if (!parentKm || !point) return null;
	requireCurrentGround(parent);
    const parts=cityPhysicalShore(parent),nearOther=parts.length>1&&parts.some(a=>!inside(point,a.outer)&&a.outer.some(p=>Math.hypot((p[0]-point[0])*parentKm[0],(p[1]-point[1])*parentKm[1])<Math.hypot(...sizeKm)*.9)),reach=nearOther?3:CITY_FRAME_REACH;
	const window = pointFrame(point, parentKm, [sizeKm[0] * reach, sizeKm[1] * reach]), fields = cityGroundExtractor(window)(parent, frameFootprint(window));
	const samples = (id: string) => { const g = fields.find(field => field.id === id)?.geometry; return g?.shape === 'field' ? g.samples : []; }, land = samples('land'), relief = samples('elevation'), lake = samples('lake');
	return land.map((sample, k) => ({ x: (sample.point[0] - point[0]) * parentKm[0], y: (sample.point[1] - point[1]) * parentKm[1], land: sample.value > 0 && !(lake[k] && lake[k].value > 0), height: relief[k]?.value ?? 0,
        ...(parts.length>1?{landComponent:parts.findIndex(a=>inside(sample.point,a.outer)&&!a.holes.some(h=>inside(sample.point,h)))}:{}) }));
}
/** The frame a settlement asks for on this Region: what it needs on open ground (`cityFrameKm`), fitted to the land, water,
 * coast and relief the Region has around the City's point (`fitCityFrame`). Reads the Region, changes nothing. */
export function cityFrameSuggestion(parent: MapDocument, objectId: string, need: CityFrameNeed): CityFrameSuggestion {
	const base = cityFrameKm(need), ground = cityGround(parent, objectId, base);
	return ground ? fitCityFrame(base, ground, RECIPE_LIMITS.city) : { frameKm: base };
}
/** The frame a linked City map's accepted profile asks for now, on its Region's ground as it is now. A map with no accepted
 * profile and no Lore Population has nothing to be sized from: it asks for the frame it has. */
export function cityFrameRequest(parent: MapDocument, child: MapDocument, lorePopulation?: number): CityFrameSuggestion {
	const held = child.generator.v2?.inherited, need = settlementFrameNeed(child, lorePopulation);
	if (!held || held.parentMapId !== parent.mapId) throw new Error('This City map’s geography is not linked to this Region map.');
	if (!need) return { frameKm: [held.transform.childKm[0], held.transform.childKm[1]], ...(held.transform.anchorKm ? { anchorKm: [held.transform.anchorKm[0], held.transform.anchorKm[1]] } : {}) };
	return cityFrameSuggestion(parent, held.parentObjectId, need);
}
/** The anchors a parent area hands down under a transform, with their lineage. Needs current physical layers. An existing link
 * is read by its own `contract`, a new one by `NEWEST_CONTRACT`. A City's ground is read alike by both. Under contract 2
 * everything is cut at `outline`: the one the area's child accepted, unless a plan gives it another. */
export function parentAnchors(parent: MapDocument, objectId: string, transform: ContinuityTransform, contract: ContinuityContract, outline?: AreaOutline): ContinuityAnchor[] {
	const footprint = areaFootprint(parent, objectId), anchored = !footprint && !!cityPoint(parent, objectId);
	if (footprint?.role !== 'administrative' && !anchored) throw new Error('Linked geography needs an administrative area with a current footprint.');
	requireCurrentGround(parent);
	// A City is anchored on a point: the ground its frame covers is read, and no area of the Region is claimed.
	if (!footprint) return extractAnchors(parent, frameFootprint(transform), cityExtractors(transform, objectId));
	const roads = childScaleOf(parent, objectId) !== 'region' ? [] : handsItsRoads(parent) ? [handedRegionRoads] : parent.scale === 'country' ? [countryRouteCrossings] : [];
	const line = outline ?? linkOutline(parent, objectId, contract);
	return line ? extractAnchors(parent, line.polygons, [...bentExtractors(parent, objectId, transform), ...(routesLayer(parent)?.routes ? [handedRoadsOf(parent, roadReader(parent, objectId))] : [])]) : extractAnchors(parent, footprint.polygons, [...regionV2Extractors(transform), handedExtractor(objectId), ...roads]);
}
/** Of `parentAnchors`, the parent's areas alone: forests, ranges, linked areas and the political map of an import. */
export function areaAnchors(parent: MapDocument, objectId: string, transform: ContinuityTransform, contract: ContinuityContract): ContinuityAnchor[] {
	const line = areaFootprint(parent, objectId)?.role === 'administrative' ? linkOutline(parent, objectId, contract) : undefined;
	if (!line) return parentAnchors(parent, objectId, transform, contract).filter(anchor => anchor.geometry.shape === 'area' && (isPlaceAnchor(anchor.type) || anchor.type === HANDED_AREA));
	requireCurrentGround(parent); return extractAnchors(parent, line.polygons, bentExtractors(parent, objectId, transform, true));
}
/** A child's base recipe retains the parent's physical character and derived extent; planChildLink fits climate defaults
 * to the accepted selected area. A Country hands down its count ranges; the child's locations start at a Region's own counts, because what
 * matters on a Region map is finer than what its Country places. */
function childRecipe(parent: V2Recipe, transform: ContinuityTransform, scale: ChildScale): V2Recipe {
	// A Country's or a Continent's `size`, a Continent's direct Regions and a World's share of land are its own; the child's extent is the derived frame of its area.
	const { size: _size, regions: _regions, land: _land, planar: _planar, settlementCounts: _counts, ...from } = structuredClone(parent) as V2Recipe & { size?: unknown; regions?: unknown; land?: unknown; planar?: unknown }, extent = { widthKm: transform.childKm[0], heightKm: transform.childKm[1] };
	// The parent's inland water is handed down where it lies. Asked for here as well, the child would make one of its own once it is detached.
	delete from.constraints.inlandWater;
	// A Continent child is a Continent: it has no `size`, it is divided among Countries and direct Regions, it places what a Continent places, and its
	// count ranges are a Continent's own, because a World's are counts for a whole globe. Its physical character is handed down.
	if (scale === 'continent') return normalizeContinentRecipe({ ...from, scale, extent, divisions: DEFAULT_CONTINENT_RECIPE.divisions, regions: DEFAULT_CONTINENT_RECIPE.regions, locations: { ...DEFAULT_CONTINENT_RECIPE.locations }, constraints: structuredClone(DEFAULT_CONTINENT_RECIPE.constraints) });
	// A Country child is a Country: it has no `size`, because its extent is the ground its area covers, and it is divided into Regions and places what a Country places.
	if (scale === 'country') return normalizeCountryRecipe({ ...from, scale, extent, divisions: DEFAULT_COUNTRY_RECIPE.divisions, settlementCounts: 'size-aware', locations: { ...DEFAULT_COUNTRY_RECIPE.locations } });
	return normalizeRegionRecipe({ ...from, scale: 'region', extent, divisions: 0, ...(parent.scale !== 'region' ? { locations: { ...DEFAULT_REGION_RECIPE.locations }, settlementCounts: 'size-aware' } : parent.settlementCounts ? { settlementCounts: parent.settlementCounts } : {}) });
}
/** The scale of the child map an administrative area stands for: an area of a World is a Continent map, a Country area of a Continent a Country map, every other area a Region map. */
export type ChildScale = 'region' | 'country' | 'continent';
export function childScaleOf(parent: MapDocument, objectId: string): ChildScale { return parent.generator.v2?.recipe.scale === 'world' ? 'continent' : parent.generator.v2?.recipe.scale === 'continent' && parent.objects.find(object => object.id === objectId)?.kind === 'country' ? 'country' : 'region'; }
export interface ChildLink { transform: ContinuityTransform; anchors: ContinuityAnchor[]; inherited: InheritedGeography; recipe: V2Recipe; scale: ChildScale | 'city'; }
/** How a City map's frame is sized when it is anchored on its point: an accepted frame is kept as it is, with where the
 * point lies in it (`anchorKm`; centred without one); a new one is suggested from the City's population (explicit Lore
 * Population where valid, otherwise the map's provisional one) at the nominal density and fitted to the Region's ground. */
export interface CityFrame { frameKm?: readonly [number, number]; anchorKm?: readonly [number, number]; population?: number; surroundings?: boolean; }
/** Everything a City map anchored on this point of a Region V2 map is generated from, or null when the object is no placed
 * point of such a map. The frame lies around the point, centred or where its ground put it, and is kept inside the Region;
 * the Region's ground, water, climate and roads inside it are handed down, and the point stays the City's identity on the Region. */
export function planCityLink(parent: MapDocument, objectId: string, frame: CityFrame = {}, continuityRevision = 1): ChildLink | null {
	const parentKm = mapExtent(parent), point = cityPoint(parent, objectId), object = parent.objects.find(item => item.id === objectId);
	if (!parentKm || !point || !object || areaFootprint(parent, objectId)) return null;
	const surroundings = frame.surroundings ?? true, population = frame.population ?? object.generatedPopulation;
	const sized: { frameKm: readonly [number, number]; anchorKm?: readonly [number, number] } = frame.frameKm ? { frameKm: frame.frameKm, ...(frame.anchorKm ? { anchorKm: frame.anchorKm } : {}) } : cityFrameSuggestion(parent, objectId, { ...(population === undefined ? {} : { population }), surroundings });
	const transform = pointFrame(point, parentKm, sized.frameKm, sized.anchorKm);
	const anchors = parentAnchors(parent, objectId, transform, NEWEST_CONTRACT), from = parent.generator.v2!.recipe;
	const recipe = normalizeCityRecipe({ ...structuredClone(DEFAULT_CITY_RECIPE), extent: { widthKm: transform.childKm[0], heightKm: transform.childKm[1] }, detail: from.detail, surroundings,
		constraints: { ...structuredClone(DEFAULT_CITY_RECIPE.constraints), landform: from.constraints.landform === 'peninsula' ? 'coastal' : from.constraints.landform === 'archipelago' ? 'island' : from.constraints.landform }, preferences: structuredClone(from.preferences) });
	const summary = geographySummaryReader(parent).read(object);
	if (summary) recipe.preferences = summaryPreferences(recipe.preferences, summary, 'city');
	const inherited = inheritedGeography(parent, objectId, transform, anchors, continuityRevision, NEWEST_CONTRACT);
	const latitude = inheritedLatitude(parent, transform); if (latitude) inherited.latitude = latitude;
	return { transform, anchors, inherited, recipe, scale: 'city' };
}
/** A new City map's link and first accepted profile, made for each other. A profile is suggested for the ground a frame
 * shows, and a frame is sized for a profile, so the two are settled together: the first profile is suggested on the nominal
 * frame of the City's provisional population, the frame that profile asks for is taken (`cityFrameSuggestion`), and the
 * profile is suggested again for the ground of that frame, until the frame is the one its own profile asks for. A new map
 * therefore never begins in a frame its City does not fit. `seed` is the settlement's own; `population` is explicit Lore
 * Population where valid. A supplied reviewed draft is kept verbatim while its frame and statistics are fitted; it is
 * never suggested again. Null when the object anchors no City map. Pure and deterministic. */
export function planCityCreation(parent: MapDocument, objectId: string, seed: string, city: { population?: number; surroundings?: boolean; profile?: CityProfileDraft } = {}): { link: ChildLink; settlement: CitySettlement } | null {
	const object = parent.objects.find(item => item.id === objectId), surroundings = city.surroundings ?? true;
	let link = planCityLink(parent, objectId, { ...(city.population === undefined ? {} : { population: city.population }), surroundings }); if (!link || !object) return null;
	const provisional = object.generatedPopulation ?? framePopulation(frameHeightKm({ widthKm: link.transform.childKm[0], heightKm: link.transform.childKm[1] }), surroundings);
	const settled = (from: ChildLink) => {
		const ground = { generator: { id: 'city-v2', seed, settings: {}, v2: { recipe: from.recipe, lockSeed: false, salts: { boundary: 0, elevation: 0, water: 0, rivers: 0, climate: 0, terrain: 0, settlements: 0, subdivisions: 0 }, inherited: from.inherited } }, layers: [] } as unknown as Pick<MapDocument, 'generator' | 'layers'>;
		// A reviewed draft is authoritative: fit its frame and derive statistics for
		// that ground, without drawing any profile values or locks again.
		return city.profile ? acceptSettlement(city.profile, cityEnvironment(ground), city.population) : initialSettlement(seed, ground, provisional, city.population);
	};
	let settlement = settled(link);
	// The ground readings a profile is suggested from are coarse, so this settles at once almost always; it is bounded regardless.
	for (let pass = 0; pass < 4; pass++) {
		const asked = cityFrameSuggestion(parent, objectId, settlementFrameNeed({ generator: { v2: { recipe: link.recipe, settlement } } } as unknown as Pick<MapDocument, 'generator'>, city.population)!);
		if (asked.frameKm[0] === link.transform.childKm[0] && asked.frameKm[1] === link.transform.childKm[1]) break;
		const next = planCityLink(parent, objectId, { frameKm: asked.frameKm, ...(asked.anchorKm ? { anchorKm: asked.anchorKm } : {}), surroundings }); if (!next) break;
		link = next; settlement = settled(link);
	}
	return { link, settlement };
}
/** Whether a linked City map's frame has the size its accepted profile asks for on its Region now. Where the City's point
 * lies in the frame is not compared: whole linked generation fits it to geographical founding, not the profile alone. */
export function cityFrameCurrent(child: MapDocument, asked: CityFrameSuggestion): boolean {
	const held = child.generator.v2?.inherited?.transform;
	return !held || asked.frameKm[0] === held.childKm[0] && asked.frameKm[1] === held.childKm[1];
}
/** Physical position as well as size, without re-extracting any Region fields.
 * Whole generation starts from this stable provisional frame so locked replay
 * cannot walk the frame through successive terrain samples. */
export function cityFramePositionCurrent(parent: MapDocument, child: MapDocument, asked: CityFrameSuggestion): boolean {
	const held = child.generator.v2?.inherited, point = held ? cityPoint(parent, held.parentObjectId) : null, parentKm = mapExtent(parent);
	return !!held && !!point && !!parentKm && JSON.stringify(pointFrame(point, parentKm, asked.frameKm, asked.anchorKm)) === JSON.stringify(held.transform);
}
/** Latitude is transported with a top-down frame, including a fitted border. Independent
 * children adopted upward retain their accepted climate and do not gain a latitude. */
export function inheritedLatitude(parent: MapDocument, transform: ContinuityTransform): [number, number] | undefined {
	const y0 = transform.originKm[1] / transform.parentKm[1], y1 = (transform.originKm[1] + transform.childKm[1]) / transform.parentKm[1];
	if (worldAtlas(parent)) return [worldLatitude(y0), worldLatitude(y1)];
	const latitude = parent.generator.v2?.inherited?.latitude;
	if (!latitude) return undefined;
	const [north, south] = latitude; return [north + (south - north) * y0, north + (south - north) * y1];
}
/** Everything a new linked child of this area is generated from, or null when the object is not a current administrative
 * area of a V2 map: such a child keeps independent geometry, as it always did. The child's extent follows from the
 * parent's extent in kilometres and the footprint; its other recipe values start as the parent's, so its own detail is
 * made in the parent's climate and character, with no generated divisions of its own. */
export function planChildLink(parent: MapDocument, objectId: string, continuityRevision = 1, /** For a City anchored on a point of a Region. */ city?: CityFrame, /** Only for a link that has to stay as it is (`borderBoundPlaces`). */ contract: ContinuityContract = NEWEST_CONTRACT): ChildLink | null {
	if (city) return planCityLink(parent, objectId, city, continuityRevision);
	const parentKm = mapExtent(parent), footprint = parentKm ? areaFootprint(parent, objectId) : null;
	if (!parentKm || footprint?.role !== 'administrative') return null;
	// The same contract whatever the two scales are: a Country of a Continent and a Region directly beneath a Continent are linked exactly as a Region of a Country is.
	// A World is not a plane of uniform kilometres: the child's frame is measured along its own middle parallel (`maps-world-projection.ts`),
	// so the Continent has its true width wherever its area lies, and is never stretched to the atlas.
	const world = worldAtlas(parent), scale = childScaleOf(parent, objectId);
	const outline = contract === 1 ? undefined : planOutline(parent, objectId), transform = supportedChildFrame(footprint.polygons, parentKm, scale, world, outline?.polygons);
	const anchors = parentAnchors(parent, objectId, transform, contract, outline);
	const recipe = childRecipe(parent.generator.v2!.recipe, transform, scale);
	const summary = geographySummaryReader(parent).read(parent.objects.find(object => object.id === objectId));
	if (summary) recipe.preferences = summaryPreferences(recipe.preferences, summary, scale);
	// A new binding has no earlier record, so the record the store writes with it is the first.
	const inherited = inheritedGeography(parent, objectId, transform, anchors, continuityRevision, contract, outline);
	const latitude = inheritedLatitude(parent, transform); if (latitude) inherited.latitude = latitude;
	return { transform, anchors, inherited, recipe, scale };
}
/** The parent's linked Locations inside the area, as objects of the child at the same physical place: bound to the same
 * Lore points remain authored/Pinned; generated points retain provisional data and count toward the child's targets. */
export function inheritedLocations(parent: MapDocument, inherited: InheritedGeography): MapObject[] {
	return inherited.anchors.flatMap((anchor): MapObject[] => {
		const source = anchor.ref.type === 'location' ? parent.objects.find(object => object.id === anchor.ref.source.featureId) : undefined, g = anchor.geometry;
		return source && g.shape === 'point' ? [{ id: anchor.objectId ?? `inherited-${source.id}`, kind: source.kind, origin: source.lorePath ? 'authored' : 'generated', geometry: { type: 'point', point: [g.point[0], g.point[1]] }, ...(source.lorePath ? { lorePath: source.lorePath } : {}), placementState: source.lorePath ? 'pinned' : 'generated',
			...(source.generatedPopulation !== undefined ? { generatedPopulation: source.generatedPopulation } : source.origin === 'generated' ? settlementData(source.kind, parent.scale, parent.generator.seed, source.id) : {}), ...(source.importance ? { importance: source.importance } : {}), ...(source.name ? { name: source.name } : {}), /* What it stands for: ruins, a summit, a port. */ ...(inherited.contract && source.feature ? { feature: source.feature } : {}) }] : [];
	});
}
/** Puts them on a child document: a new object, or the earlier inherited object moved to where the parent has the place
 * now. A Location the author placed on the child by hand keeps that placement and is not doubled. */
export function placeInherited(child: MapDocument, parent: MapDocument, inherited: InheritedGeography): void {
	// Bottom-up cities already exist on the child. Bind that exact stable object rather than adding a handed-down copy.
	for (const anchor of inherited.anchors) if (anchor.ref.type === 'location' && anchor.geometry.shape === 'point') {
		const source = parent.objects.find(o => o.id === anchor.ref.source.featureId);
		const previous = child.generator.v2?.inherited?.anchors.find(a => a.ref.id === anchor.ref.id);
		const original = child.objects.find(o => source?.id === `city-${child.mapId}-${o.id}`)
			?? (previous?.objectId ? child.objects.find(o => o.id === previous.objectId) : undefined)
			?? (source?.lorePath ? child.objects.find(o => o.lorePath === source.lorePath) : undefined);
		if (original && !previous && source?.id !== `city-${child.mapId}-${original.id}` && (original.origin === 'authored' || original.placementState === 'pinned')
			&& (original.geometry?.type !== 'point' || original.geometry.point.some((v, k) => Math.abs(v - (anchor.geometry as { shape: 'point'; point: MapPoint }).point[k]!) > 2e-9))) throw new Error('An authored or Pinned Location has a different accepted position on this child. Align it or detach geography before adopting it.');
		anchor.objectId = original?.id ?? anchor.objectId ?? `inherited-${source?.id}`;
	}
	for (const next of inheritedLocations(parent, inherited)) {
		const own = child.objects.find(object => object.id === next.id), other = !!next.lorePath && child.objects.some(object => object.lorePath === next.lorePath && object.id !== next.id);
		if (own) { const same = own.geometry?.type === 'point' && next.geometry?.type === 'point' && own.geometry.point.every((v, k) => Math.abs(v - (next.geometry as { type: 'point'; point: MapPoint }).point[k]!) < 2e-9);
			const source = inherited.anchors.find(a => a.objectId === own.id)?.ref.source.featureId, bottomUp = source === `city-${child.mapId}-${own.id}`;
			Object.assign(own, { geometry: same ? own.geometry : next.geometry, ...(bottomUp ? {} : { kind: next.kind }), /* Another note linked here is the author's to replace. */ ...(other || !next.lorePath || own.lorePath ? {} : { lorePath: next.lorePath }) }); delete own.needsAttention; }
		else if (!other) child.objects.push(next);
	}
}
/** The parent's linked areas inside the footprint, as the child will hold them: the same Lore, the parent's kind and the
 * outline in child coordinates, and the overlays an imported parent hands down, which need no Lore. Cells follow once the child has its mesh (`placeInheritedAreas`). */
export interface InheritedArea { id: string; kind: string; lorePath?: string; /** What is drawn there (`forest`, `mountain`), under contract 2. */ feature?: string; polygons: PolygonArea[]; handed?: true; }
export function inheritedAreas(parent: MapDocument, inherited: InheritedGeography): InheritedArea[] {
	return inherited.anchors.flatMap((anchor): InheritedArea[] => {
		const source = anchor.ref.type === 'location' ? parent.objects.find(object => object.id === anchor.ref.source.featureId) : undefined, g = anchor.geometry;
		if (anchor.ref.type === HANDED_AREA) return g.shape === 'area' && anchor.attributes?.role === 'semantic' ? [{ id: `inherited-${anchor.ref.source.featureId}`, kind: String(anchor.attributes.kind), polygons: g.polygons, handed: true }] : [];
		return source?.lorePath && g.shape === 'area' ? [{ id: `inherited-${source.id}`, kind: source.kind, lorePath: source.lorePath, ...(typeof anchor.attributes?.feature === 'string' ? { feature: anchor.attributes.feature } : {}), polygons: g.polygons }] : [];
	});
}
/** Gives a generated child its inherited areas: each is a semantic area on the cells whose sites lie inside the parent's
 * outline, authored and pinned, bound to the same Lore. An earlier inherited area takes the parent's outline as it is now.
 * A Location the author already placed on the child by hand is left alone. When the child's own areas wait on a replaced
 * mesh, an inherited area waits with them: it gets its exact outline now and its cells with Re-fit areas. */
export function placeInheritedAreas(child: MapDocument, list: readonly InheritedArea[]): MapDocument {
	const out = structuredClone(child), divisions = areasLayer(out), placedOn = divisions?.revision;
	for (const area of list) {
		const own = out.objects.find(object => object.id === area.id), role = areaRole(out, area.id);
		if (!own && area.lorePath && out.objects.some(object => object.lorePath === area.lorePath) || own?.geometry && own.geometry.type !== 'multipolygon' || role === 'administrative') continue;
		if (areasCurrent(out)) {
			const mesh = simulation(out, 'boundary', 'domain').mesh, cells = mesh.sites.flatMap((p, i) => area.polygons.some(part => inside(p, part.outer) && !part.holes.some(hole => inside(p, hole))) ? [i] : []);
			// A sliver of a province between this map's sites is still that province: it takes the cell nearest it.
			if (area.handed && !cells.length) { const outer = area.polygons[0]!.outer, x = outer.reduce((sum, p) => sum + p[0], 0) / outer.length, y = outer.reduce((sum, p) => sum + p[1], 0) / outer.length; cells.push(mesh.sites.reduce((best, p, i) => Math.hypot(p[0] - x, p[1] - y) < Math.hypot(mesh.sites[best]![0] - x, mesh.sites[best]![1] - y) ? i : best, 0)); }
			// Too small for a cell of this map, or an outline that would touch itself at a corner here: it is left out rather than forced. A handed area says so.
			const missed = () => { if (area.handed && own) own.needsAttention = NOT_HANDED; };
			try { if (!cells.length) { missed(); continue; } setAreaCells(out, { objectId: area.id, cells, ...(role ? {} : { create: { role: 'semantic', kind: area.kind } }) }); } catch { missed(); continue; }
		} else {
			const layer = areasLayer(out)!;
			// The ownership on the old mesh is never read again; Re-fit areas takes the outline.
			if (!role) layer.areas.semantic.push({ objectId: area.id, cells: [0] });
			if (!own) out.objects.push({ id: area.id, kind: area.kind, origin: 'authored', geometry: null, placementState: 'pinned' });
			Object.assign(out.objects.find(object => object.id === area.id)!, { geometry: { type: 'multipolygon', polygons: structuredClone(area.polygons) }, placementState: 'pinned', needsAttention: AREA_REFIT });
		}
		const object = out.objects.find(item => item.id === area.id)!; if (area.feature && !object.feature) object.feature = area.feature; if (area.lorePath && !object.lorePath && !out.objects.some(item => item.lorePath === area.lorePath && item !== object)) object.lorePath = area.lorePath;
	}
	// These areas are part of the child's generation, not an edit after it: what was current on the areas stays current.
	if (divisions && divisions.revision !== placedOn) for (const layer of out.layers) for (const reference of layer.dependsOn) if (reference.layerId === divisions.id && reference.revision === placedOn) reference.revision = divisions.revision;
	validateMap(out); return out;
}
const MOVED_OUT = 'This placement lies outside the ground this map covers since its parent area changed. Place it again.';
/** A linked child brought up to date with its parent area: what a whole-map regeneration of the child generates from
 * when the link needs review. `input` is the child with the area's current footprint, extent and inherited features and
 * with its own placements moved to the same physical places in the new frame; `link` writes the matching record on the
 * parent once the regenerated child is saved. */
export interface ChildSync {
	objectId: string; previous: ContinuityTransform; transform: ContinuityTransform; input: MapDocument; areas: InheritedArea[];
	/** Nothing changed on the parent: the link only moves to the newest contract, on the frame it has. */ renewal?: true;
	/** Nothing changed on the parent either, but the refined border needs a wider frame than the child has. */ widened?: true;
	/** Operation-local identity/visibility only; old metre geometry never enters the new-frame proposal. */
	village?: { id: string; revision: number; visibleIn: string[] };
	link: (parent: MapDocument, child: MapDocument) => MapDocument;
}
/** Places of a contract 1 child that its refined border would leave outside: one with a map of its own, or one both maps hold. They
 * were put where the straight border had them, so such a child keeps that border and its contract, also when it is regenerated. */
export function borderBoundPlaces(parent: MapDocument, child: MapDocument): MapObject[] {
	const held = child.generator.v2?.inherited, record = held ? continuityOf(parent, held.parentObjectId) : undefined;
	if (!held || held.parentMapId !== parent.mapId || record?.mode !== 'linked' || contractOf(record) !== 1 || areaFootprint(parent, held.parentObjectId)?.role !== 'administrative') return [];
	const outline = planOutline(parent, held.parentObjectId).polygons, bound = new Set([...connectedLocationIds(child), ...child.childMaps.filter(binding => binding.childMapId).map(binding => binding.objectId)]);
	return child.objects.filter(object => { const g = object.geometry; return bound.has(object.id) && g?.type === 'point' && holdsPoint(held.footprint, g.point) && !holdsPoint(outline, toParent(held.transform, g.point)); });
}
/** Null when there is nothing to take: no linked record for this child, a current link of the newest contract, or an area that
 * has no footprint now (which stays for review). A current link of an earlier contract moves to the newest here, on the frame
 * it has (`renewal`): a whole regeneration is the one time its ground may change, and without this it would never move. The parent is never changed here and the child only in the returned copy.
 * A child whose refined border would lose a place it is bound to stays in the contract it has (`borderBoundPlaces`).
 * Null as well for a child its parent was generated around, but for that renewal, which is no feedback because it happens once: that child decides its own contents and is never rebuilt from
 * the parent's coarser copy. Its border follows the parent's area by a border-only re-fit in the parent's own save, and the
 * parent takes its contents when it is regenerated. Taking the area here too made the two maps ask for each other in turn. */
export function planChildSync(parent: MapDocument, child: MapDocument, lorePopulation?: number): ChildSync | null {
	const held = child.generator.v2?.inherited; if (!held || held.parentMapId !== parent.mapId) return null;
	const objectId = held.parentObjectId, binding = parent.childMaps.find(item => item.objectId === objectId), record = binding?.continuity;
	if (binding?.childMapId !== child.mapId || record?.mode !== 'linked') return null;
	const existedFirst = !!parent.generator.v2?.protected?.some(block => block.objectId === objectId && block.childMapId === child.mapId);
	const renewable = contractOf(record) !== NEWEST_CONTRACT;
	if (existedFirst && !renewable) return null;
	const status = continuityStatus(parent, objectId, child), { state } = status, kept = contractOf(record) !== NEWEST_CONTRACT && borderBoundPlaces(parent, child).length > 0;
	const renewal = renewable && !kept && state === 'current' ? renewedSync(parent, child, record) : null;
	if (renewal) return renewal;
	if (existedFirst || state !== 'review' && (!renewable || kept)) return null;
	// Whole City synchronization follows the reviewed profile on the new ground,
	// just as full regeneration does. The previous frame is not a size authority.
	// A Village keeps the frame size its population gave it, centred on its point as the Region has it now.
	const village = !!child.generator.v2?.village, frame = village ? { frameKm: held.transform.childKm, ...(held.transform.anchorKm ? { anchorKm: held.transform.anchorKm } : {}), surroundings: citySurroundings(child) } : null;
	const next = child.scale === 'city' ? planCityLink(parent, objectId, frame ?? { ...cityFrameRequest(parent, child, lorePopulation), surroundings: citySurroundings(child) }, record.continuityRevision + 1) : planChildLink(parent, objectId, record.continuityRevision + (placeReviewOnly(status) || seaReviewOnly(status) ? 0 : 1), undefined, kept ? contractOf(record) : NEWEST_CONTRACT); if (!next) return null;
	const plan = syncFrom(parent, child, next);
	if (handsItsRoads(parent) || contractOf(plan.input.generator.v2?.inherited) >= 2) releaseRemovedRoads(plan.input, parent.mapId);
	if (child.scale === 'city') refitSettlement(plan.input, lorePopulation);
	return state === 'current' ? { ...plan, widened: true } : plan;
}
/** A current link read again under the newest contract: same area, same frame, same recipe. Nothing new is taken from the parent,
 * so the continuity revision stays. It is part of the physical layers' random streams: advanced, it would give every locked seed
 * other ground, and a City that ground could refuse, where the two contracts read the parent alike. There the renewal is an
 * ordinary regeneration that also writes the marker; elsewhere it is the plan every sync makes. Only settlements are read alike: an
 * area's child gets its refined border. Null when the accepted frame does not hold that border: the child then needs a new frame. */
function renewedSync(parent: MapDocument, child: MapDocument, record: MapContinuity): ChildSync | null {
	const held = child.generator.v2!.inherited!, { parentObjectId: objectId, transform, continuityRevision } = record, outline = areaFootprint(parent, objectId) ? planOutline(parent, objectId) : undefined, box = frameBox(transform);
	if (outline?.polygons.some(area => area.outer.some(p => p[0] < box[0] - 1e-9 || p[0] > box[2] + 1e-9 || p[1] < box[1] - 1e-9 || p[1] > box[3] + 1e-9))) return null;
	const anchors = parentAnchors(parent, objectId, transform, NEWEST_CONTRACT, outline), refs = anchors.map(anchor => anchor.ref);
	const content = (list: readonly ContinuityFeatureRef[]) => JSON.stringify(list.map(ref => [ref.id, ref.hash])), alike = !outline && content(refs) === content(held.anchors.map(anchor => anchor.ref));
	const inherited = alike ? structuredClone(held) : inheritedGeography(parent, objectId, transform, anchors, continuityRevision, NEWEST_CONTRACT, outline); inherited.contract = NEWEST_CONTRACT; if (held.latitude) inherited.latitude = [held.latitude[0], held.latitude[1]];
	let plan: Omit<ChildSync, 'link'>;
	if (alike) { const input = structuredClone(child); input.generator.v2!.inherited = inherited; plan = { objectId, previous: transform, transform, input, areas: [] }; }
	else plan = syncFrom(parent, child, { transform: structuredClone(transform), anchors, inherited, recipe: child.generator.v2!.recipe, scale: child.scale as ChildLink['scale'] });
	return { ...plan, renewal: true, link: (bound, saved) => withProjection(setContinuity(bound, objectId, { ...establishContinuity(bound, objectId, saved, transform, refs), continuityRevision }), objectId, saved) };
}
const citySurroundings = (child: MapDocument): boolean => { const recipe = child.generator.v2?.recipe; return recipe?.scale === 'city' ? recipe.surroundings : true; };
/** **Resize frame**: a linked City map regenerated as a whole on another frame around its City's point, through the same
 * plan Sync from parent makes. The frame is derived again around the point as the Region has it now, the Region's ground,
 * water, climate and road crossings are read again for it, and the City's own placements keep their physical places.
 * Nothing is stretched to fit. Refused, with nothing planned: a map that is not a linked City, a frame outside the City
 * recipe's limits, a frame the Region cannot hold, the frame the map already has, and a placement that would fall outside
 * the new frame. Pure: the parent is never changed here and the child only in the returned copy. */
export function planCityResize(parent: MapDocument, child: MapDocument, frame: { frameKm: readonly [number, number]; anchorKm?: readonly [number, number] }, /** Explicit Lore Population, which the settlement's built-up area follows first. */ lorePopulation?: number,
	/** False only for the disposable founding measurement. Its placements are never published; the final frame is planned strictly from the original. */ strictPlacements = true): ChildSync {
	const held = child.generator.v2?.inherited, objectId = held?.parentObjectId, binding = parent.childMaps.find(item => item.objectId === objectId), record = binding?.continuity, parentKm = mapExtent(parent);
	const village = !!child.generator.v2?.village, kind = village ? 'Village' : 'City';
	if (child.scale !== 'city' || !held || !objectId || held.parentMapId !== parent.mapId || binding?.childMapId !== child.mapId || record?.mode !== 'linked' || !parentKm)
		throw new Error(`Resize frame needs a ${kind} map whose geography is linked to its Region map. A detached ${kind} map is resized by its own recipe: change its Width and Height under Configure → General and regenerate it. Nothing was changed.`);
	const [width, height] = frame.frameKm, limits = RECIPE_LIMITS.city, said = `${width.toLocaleString()} × ${height.toLocaleString()} km`;
	if (![width, height].every(v => Number.isFinite(v) && v >= limits.minKm && v <= limits.maxKm) || Math.max(width / height, height / width) > 4)
		throw new Error(`Resize refused: a ${kind} frame is ${limits.minKm}–${limits.maxKm} km on each side and no more than 4:1, and ${said} is outside that. ${village ? 'Review Village Population, Profile and Surroundings.' : 'Change the City profile’s population, density or built-up area.'} Nothing was changed.`);
	if (width > parentKm[0] || height > parentKm[1])
		throw new Error(`Resize refused: the Region map is ${parentKm[0].toLocaleString()} × ${parentKm[1].toLocaleString()} km and cannot hold a ${kind} frame of ${said}. ${village ? 'Choose a smaller Village frame or enlarge the Region.' : 'Lower the City profile’s population or built-up area, raise its density, or enlarge the Region.'} Nothing was changed.`);
	if (frame.anchorKm && frame.anchorKm.some((v, k) => !Number.isFinite(v) || v < 0 || v > frame.frameKm[k]!)) throw new Error(`Resize refused: the ${kind}’s point would lie outside its own frame of ${said}. Nothing was changed.`);
	const next = planCityLink(parent, objectId, { frameKm: frame.frameKm, ...(frame.anchorKm ? { anchorKm: frame.anchorKm } : {}), surroundings: citySurroundings(child) }, record.continuityRevision + 1);
	if (!next) throw new Error(`Resize refused: this ${kind} is no longer placed as a point on its Region map. Place it there again or detach geography. Nothing was changed.`);
	if (JSON.stringify(next.transform) === JSON.stringify(held.transform) && continuityStatus(parent, objectId, child).state === 'current') throw new Error(`This map already has the frame asked for (${said}). Nothing was changed.`);
	const plan = syncFrom(parent, child, next, strictPlacements);
	// The accepted settlement goes with the City onto its new frame: a built-up area the old frame capped follows the new one.
	refitSettlement(plan.input, lorePopulation); return plan;
}
/** A new, not-yet-bound City follows its measured founding site before its first
 * save. The existing sync transport preserves inherited placements physically. */
export function planCityCreationFrame(parent: MapDocument, child: MapDocument, frame: CityFrameSuggestion): ChildSync {
	const held = child.generator.v2?.inherited;
	if (child.scale !== 'city' || !held || held.parentMapId !== parent.mapId || parent.childMaps.some(b => b.objectId === held.parentObjectId))
		throw new Error('Founding frame requires a new, unbound City on its Region.');
	if (frame.frameKm.some((v, k) => v !== held.transform.childKm[k]) || frame.anchorKm?.some((v, k) => !Number.isFinite(v) || v < 0 || v > frame.frameKm[k]!))
		throw new Error('Founding may shift its frame, never change its dimensions or lose its Region point.');
	const next = planCityLink(parent, held.parentObjectId, { ...frame, surroundings: citySurroundings(child) });
	if (!next) throw new Error('The City’s Region point changed during founding.');
	return syncFrom(parent, child, next, true);
}
/** The plan of a child taking `next` from its parent. With `strict` a placement that would leave the new frame refuses the
 * plan and names itself; otherwise it becomes Unplaced with its reason, as a moved parent area has always left it. */
function syncFrom(parent: MapDocument, child: MapDocument, next: ChildLink, strict = false): ChildSync {
	const held = child.generator.v2!.inherited!, objectId = held.parentObjectId;
	const input = structuredClone(child), previous = held.transform, moved = mover(previous, next.transform);
	for (const a of next.inherited.anchors) { const earlier = held.anchors.find(p => p.ref.id === a.ref.id); if (earlier?.objectId) a.objectId = earlier.objectId; }
	input.generator.v2!.inherited = next.inherited; const recipe = input.generator.v2!.recipe; recipe.extent = { widthKm: next.transform.childKm[0], heightKm: next.transform.childKm[1] };
	// The area on the parent says how large a Region is now; once detached, its size is what its land measures.
	if (recipe.scale === 'region') delete recipe.size;
	// These generated layers belong to the old physical frame. They cannot be
	// validated against the new metre scale or kept by whole regeneration. Remove
	// them from this private proposal only; the guarded save still replaces the
	// original map atomically after successful generation and inspection.
	if (child.scale === 'city' && JSON.stringify(previous) !== JSON.stringify(next.transform)) {
		const replaced = new Set(input.layers.filter(l => l.kind === 'urban' || l.kind === 'municipal' || l.kind === 'village').map(l => l.id));
		input.layers = input.layers.filter(l => !replaced.has(l.id));
		for (const view of input.views) view.visibleLayers = view.visibleLayers.filter(id => !replaced.has(id));
	}
	transportRoutes(input, previous, next.transform);
	// The child's own points keep their physical place. Its areas are moved after generation, when their old mesh is gone.
	for (const object of input.objects) {
		const g = object.geometry; if (!g || g.type === 'multipolygon') continue;
		const points = (g.type === 'point' ? [g.point] : g.points).map(moved);
		if (points.some(p => !p) && strict) throw new Error(`Resize refused: ${object.lorePath ? object.lorePath.replace(/^.*\//u, '').replace(/\.md$/u, '') : object.id} would lie outside the new frame of ${next.transform.childKm[0].toLocaleString()} × ${next.transform.childKm[1].toLocaleString()} km. Move or remove that placement on this map first, or ask for a larger frame. Nothing was changed.`);
		if (points.some(p => !p)) { object.geometry = null; object.placementState = 'unplaced'; object.needsAttention = MOVED_OUT; }
		else object.geometry = g.type === 'point' ? { type: 'point', point: points[0]! } : { type: g.type, points: points as MapPoint[] };
	}
	placeInherited(input, parent, next.inherited);
	for (const object of handedObjects(parent, objectId)) if (!input.objects.some(item => item.id === object.id)) input.objects.push(object);
	// Inherited areas are the parent's to shape: their old footprints are released here, so they do not hold the child's
	// area layer on the replaced mesh, and they are drawn again from the parent's outline once the child is generated.
	const handed = inheritedAreas(parent, next.inherited);
	for (const area of handed) if (areaRole(input, area.id) === 'semantic') releaseArea(input, area.id);
	const refs = next.anchors.map(anchor => anchor.ref);
	const village = child.layers.find(l => l.kind === 'village');
	return { objectId, previous, transform: next.transform, input, areas: handed,
		...(village ? { village: { id:village.id, revision:village.revision, visibleIn:child.views.filter(v => v.visibleLayers.includes(village.id)).map(v => v.id) } } : {}),
		link: (bound, saved) => withProjection(setContinuity(bound, objectId, { ...establishContinuity(bound, objectId, saved, next.transform, refs), continuityRevision: next.inherited.continuityRevision }), objectId, saved) };
}
/** Old child coordinates → the same physical place in the new child frame, through the parent; null when it lies outside the new map. */
function mover(previous: ContinuityTransform, next: ContinuityTransform): (p: MapPoint) => MapPoint | null {
	// The same frame moves nothing, not even by rounding.
	if (JSON.stringify(previous) === JSON.stringify(next)) return p => [p[0], p[1]];
	return p => { const q = toChild(next, toParent(previous, p)).map(v => Math.round(v * 1e9) / 1e9 + 0); return q.every(v => v >= 0 && v <= 1) ? [q[0]!, q[1]!] : null; };
}
/** After the regeneration: areas the child kept were held on the replaced mesh with their exact outlines, which are
 * still in the old frame. They move to the same physical place and wait for Re-fit areas like any area on a replaced
 * mesh; one that no longer fits the map is unplaced with a reason and keeps its Lore and child binding. */
export function finishChildSync(output: MapDocument, sync: ChildSync): MapDocument {
	const out = structuredClone(output), layer = areasLayer(out);
	const village = out.layers.find(l => l.kind === 'village');
	if (village && sync.village) {
		const generatedId = village.id; village.id = sync.village.id;
		village.revision = Math.max(village.revision, sync.village.revision+1);
		for (const view of out.views) {
			view.visibleLayers = view.visibleLayers.filter(id => id !== generatedId && id !== village.id);
			if (sync.village.visibleIn.includes(view.id)) view.visibleLayers.push(village.id);
		}
	}
	// A City's streets and municipal boundary are laid out in its frame. Ground that could not hold new ones keeps the earlier
	// ones (`generateCityV2`), which is right in the same frame and wrong in another: on a resized frame they are dropped, never stretched.
	if (out.scale === 'city' && (sync.previous.childKm[0] !== sync.transform.childKm[0] || sync.previous.childKm[1] !== sync.transform.childKm[1] || JSON.stringify(sync.previous.anchorKm) !== JSON.stringify(sync.transform.anchorKm))) {
		const urban = out.layers.find(l => l.kind === 'urban'), before = sync.input.layers.find(l => l.kind === 'urban');
		if (urban && before && urban.revision === before.revision) {
			const dropped = new Set(out.layers.filter(l => l.kind === 'urban' || l.kind === 'municipal').map(l => l.id));
			out.layers = out.layers.filter(l => !dropped.has(l.id)); for (const view of out.views) view.visibleLayers = view.visibleLayers.filter(id => !dropped.has(id));
		}
	}
	if (layer && !areasCurrent(out)) {
		const moved = mover(sync.previous, sync.transform);
		for (const id of [...layer.areas.administrative, ...layer.areas.semantic.map(area => area.objectId)]) {
			const object = out.objects.find(item => item.id === id), g = object?.geometry; if (!object || g?.type !== 'multipolygon') continue;
			const polygons = g.polygons.map(area => ({ outer: area.outer.map(moved), holes: area.holes.map(hole => hole.map(moved)) }));
			if (polygons.every(area => area.outer.every(Boolean) && area.holes.every(hole => hole.every(Boolean))) && validAreas(polygons)) object.geometry = { type: 'multipolygon', polygons };
			else { releaseArea(out, id); object.needsAttention = MOVED_OUT; }
		}
	}
	return placeInheritedAreas(out, sync.areas);
}
const handedRefs = new WeakMap<MapDocument, Map<string, { key: string; refs: readonly HandedRef[] | undefined }>>();
/** What the parent hands down under this record now, as identities; undefined without current ground. Reading it is most of a status, and every change of any map of
 * the owner asks for every status again. A stored map is frozen, so what it hands one area stands as long as the snapshot does: one short list per linked area is kept
 * beside it, never the geometry. A map that can still be edited is read each time. */
function handedNow(parent: MapDocument, objectId: string, record: MapContinuity): readonly HandedRef[] | undefined {
	const known = Object.isFrozen(parent) ? handedRefs.get(parent) ?? new Map<string, { key: string; refs: readonly HandedRef[] | undefined }>() : null, key = `${contractOf(record)}|${JSON.stringify(record.transform)}`, held = known?.get(objectId); if (held?.key === key) return held.refs;
	let refs: readonly HandedRef[] | undefined;
	try { refs = parentAnchors(parent, objectId, record.transform, contractOf(record)).map(({ type, ref }) => ({ type, ref })); }
	catch { /* No current footprint or layers: the comparison reports that and falls back to layer revisions. */ }
	if (known) { known.set(objectId, { key, refs }); handedRefs.set(parent, known); } return refs;
}
/** A binding's continuity state against the parent's geography as it is now: features are compared by what the parent
 * would hand down today, not by layer revisions, so a reroll that reproduces a feature leaves the link current. */
export function continuityStatus(parent: MapDocument, objectId: string, child: MapDocument | null): ContinuityStatus {
    const record = continuityOf(parent, objectId);
    if (record?.mode !== 'linked')
        return compareContinuity(parent, objectId, child);
    const status = compareContinuity(parent, objectId, child, handedNow(parent, objectId, record));
    if (handsItsRoads(parent) || takesAllRoads(parent, contractOf(record)) && status.reasons.some(reason => reason.scope === 'routes')) status.allRoads = true;
    if (child && parent.scale === 'country' && child.scale === 'region') {
        const graph = routesLayer(parent)?.routes, source = routesLayer(child)?.routes, issues = routeIssueReader(child);
        // Read the accepted physical source course, allowing its graph to split at new junctions.
        // Country-inherited copies cannot prove their own upward source (no echo acceptance).
        const credible = { ...child, layers: child.layers.map(l => l.routes ? { ...l, routes: { ...l.routes, edges: l.routes.edges.filter(e => !issues(e).length) } } : l) };
        const features = [...graph?.nodes ?? [], ...graph?.edges ?? []].filter(feature => feature.lineage?.mapId === child.mapId), bend = features.length && looseRoads(child, parent.mapId) ? roadBend(parent) : null, down = (p: MapPoint) => toChild(record.transform, bend ? bend.put(p) : p);
        for (const feature of features) if (feature.lineage) {
                const geometry = 'points' in feature ? { shape: 'line' as const, points: feature.points.map(down) } : { shape: 'point' as const, point: down(feature.point) };
                const ref = { id: feature.lineage.crossingId, type: geometry.shape === 'line' ? 'route-corridor' : 'route-node', shape: geometry.shape, source: { mapId: child.mapId, layerId: source ? routesLayer(child)!.id : 'routes', revision: routesLayer(child)?.revision ?? 1, featureId: feature.lineage.edgeId }, hash: feature.lineage.hash };
                if (!routeAnchorPresent(credible, { ref, geometry, attributes: { class: 'primary' } }, parent.mapId, true)
                    || 'point' in feature && graph?.connections.some(c => c.policy === 'required' && !c.edgeIds.length && (c.from === feature.id || c.to === feature.id)))
                    status.reasons.push({ reason: 'feature-changed', refId: ref.id, scope: 'routes' });
            }
        if (status.reasons.length)
            status.state = 'review';
    }
    return status;
}
const REASONS: Readonly<Record<ContinuityStatus['reasons'][number]['reason'], string>> = {
	'child-missing': 'the child map is missing', 'child-not-v2': 'the child map is not a V2 map', 'child-revision': 'the child map is older than the one that was linked',
	'child-inheritance': 'the child map no longer holds the geography this link handed down', 'transform-mismatch': 'a map’s physical extent changed',
	'footprint-missing': 'the area has no current footprint', 'footprint-changed': 'the area’s footprint changed', 'outline-changed': 'the border this area hands down is not the one the child map has', 'feature-missing': 'an inherited feature is gone', 'feature-changed': 'an inherited feature changed', 'feature-added': 'the area has a feature or linked Location the child map was not given',
	'projection-changed': 'the child map’s own coast, relief, ranges, rivers, lakes or broad climate changed since this map was generated around it',
};
/** What a review concerns, in words, without what to do about it. */
export function continuityCauses(status: ContinuityStatus): string[] {
	const said: Partial<typeof REASONS> = status.anchored ? { 'footprint-missing': 'the settlement is no longer placed as a point', 'footprint-changed': 'the settlement’s point moved', 'feature-added': 'the parent map has a river, lake or road this map was not given' } : {};
	return [...new Set(status.reasons.map(item => said[item.reason] ?? REASONS[item.reason]))];
}
/** One line for the author; empty when the binding has no linked geography. `around` says the parent was generated around
 * this child map: then the parent renews the link, and the child map is never rebuilt from it. `settlement` names an anchored child. */
export function continuitySummary(status: ContinuityStatus, around = false, settlement: 'City' | 'Village' = 'City'): string {
	if (status.state === 'none') return '';
	if (status.state === 'detached') return 'Detached: the two maps keep independent geography.';
	if (status.anchored) {
		// A City or Village map is anchored on its settlement's point, not on an area: it has no border, and its Region gives it ground, water and roads.
		const s = settlement;
		if (status.state === 'current') return `Linked: the ${s} map shows the ground around this ${s} at the same physical scale.`;
		const said: Partial<typeof REASONS> = { 'footprint-missing': `the ${s} is no longer placed as a point`, 'footprint-changed': `the ${s}’s point moved`, 'feature-added': `the Region has a river, lake or road the ${s} map was not given` };
		return `Linked, needs review: ${[...new Set(status.reasons.map(item => said[item.reason] ?? REASONS[item.reason]))].join('; ')}. The ${s} map keeps the ground it was given until Sync from parent regenerates it as a whole around the ${s}’s point as it is now.`;
	}
	if (status.state === 'current') return 'Linked: the child map shows this area’s ground at the same physical scale.';
	if (takesPlaces(status)) return 'Linked, needs review: the parent map’s places or natural areas changed. Sync from parent takes them as they are now and leaves the ground of this map as it is.';
	if (routeReviewOnly(status)) return status.allRoads ? 'Linked, needs review: the parent map’s roads changed. Sync from parent takes them as they are now and leaves the rest of this map as it is.'
		: 'Linked, needs review: shared routes changed. Use Sync route crossings to take Country routes, or Adopt route crossings to accept Region primary routes. Review protected, unrouted or Blocked connections first.';
	if (seaReviewOnly(status) && !around) return 'Linked, needs review: the parent map shows its shallow and deep sea in other places than this map. Sync from parent takes them.';
	const causes = [...new Set(status.reasons.map(item => REASONS[item.reason]))];
	// A child that existed first and has changed since is taken by its parent, not the other way round.
	if (status.reasons.every(item => item.reason === 'projection-changed')) return `Linked, needs review: ${causes.join('; ')}. This map keeps the ground it was generated around until it is regenerated as a whole, which takes the child map as it is now.`;
	const border = status.reasons.some(item => item.reason === 'footprint-changed') ? ' Regenerate border on the child map takes the area’s new border and keeps the rest of that map as it is.' : '';
	if (around) return `Linked, needs review: ${causes.join('; ')}. Regenerating the parent map renews the link. The child map’s contents are its own and are not rebuilt from the parent map.${border}`;
	return `Linked, needs review: ${causes.join('; ')}. The child map keeps the geography it was given until it is regenerated as a whole, which takes the area as it is now.${border}`;
}

/** A calibrated image hands down geometry and its planar size only. No procedural
 * fields, parent recipe, inferred coastline, climate, Locations or continuity anchors. */
export function imageAreaChildBoundary(parent: ImageMapDocument, objectId: string): { scale: 'region' | 'country' | 'continent'; transform: ContinuityTransform; polygons: PolygonArea[] } {
 const object=parent.objects.find(o=>o.id===objectId), scale=object?.kind;
 if(parent.scale==='city'||object?.areaRole!=='administrative'||object.geometry?.type!=='multipolygon'||!['region','country','continent'].includes(scale??'')) throw new Error('Choose a placed administrative area for a child map.');
 if(!parent.calibration) throw new Error('Set map scale before creating an area child, so its exact physical size can be inherited.');
 const childScale=scale as 'region'|'country'|'continent', km=parent.calibration.kmPerPixel;
 const transform=supportedChildFrame(object.geometry.polygons,[parent.image.width*km,parent.image.height*km],childScale);
 return {scale:childScale,transform,polygons:transformFootprint(object.geometry.polygons,transform)};
}
