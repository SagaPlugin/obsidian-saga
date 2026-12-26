import { worldAtlas } from './maps-v2-recipe';
import type { MapDocument, MapPoint } from '../maps-model';
import type { RouteEdge, RouteGraph } from '../routes/maps-routes';
import { NATURAL_AREA, areaFootprint } from './maps-v2-areas';
import type { PolygonArea } from './maps-v2-mesh';
import { keptRings, ringIndex, whileReading } from './maps-v2-rings';
import { validAreas } from './maps-v2-validation';
import { worldLinkKm } from './maps-world-projection';
import { edgeFieldOf } from './maps-v2-edge-field';
import { acceptedOutline, acceptedOutlineHash, firstOutline, holdsPoint, ownBlock, planOutline, type AreaOutline } from './maps-v2-outlines';
import { dormantInfluence } from '../influence/maps-influence-lifecycle';

/** Cross-scale continuity of linked V2 maps. The record lives on the parent's existing `childMaps` binding, which stays
 * the only hierarchy authority; nothing here is a second geometry store. Each map keeps its own normalized space, so a
 * linked pair shares geography through an explicit physical transform, the hash of the parent area's canonical footprint and the
 * lineage of the features the child inherits. Everything in this module is pure and knows no scale or generator: no
 * generation, no storage, no view. What a `region-v2` map hands down is read by `maps-v2-inheritance.ts`.
 * V1 documents never carry continuity, and a V2 binding without it behaves exactly as before. */
export type ContinuityMode = 'linked' | 'detached';
/** Parent normalized ↔ parent km ↔ child km ↔ child normalized. Both maps measure the same ground in kilometres, so a
 * distance is the same number of kilometres on either map and the only freedom is where the child's frame lies in the
 * parent: `originKm` is the child's top-left corner in parent kilometres. `parentKm` and `childKm` are the two maps'
 * physical extents (width, height) the link was made for; the maps' own recipes stay the authority, and a map whose
 * extent no longer equals the recorded one makes the link stale. The child frame always lies inside the parent map, so
 * a child can never cover more ground than the parent that contains it; bottom-up, the same rule demands a parent large
 * enough to hold the child. The footprint may occupy only part of the child's `[0,1]` map.
 * A World is the one parent whose map is not a plane of uniform kilometres (`maps-world-projection.ts`): for a child of a
 * World, `parentKm` is the World's width along the parallel through the middle of the child's frame, and its whole height
 * (`linkExtent`). The transform stays affine and the child's kilometres stay its own; only how much of the atlas' width the
 * frame takes up depends on its latitude.
 * `anchorKm` is the first addition to the link (frame addition 1) and exists only on a child anchored on a point of its parent,
 * a City map: where that point lies in the child's frame, in kilometres from the frame's top-left corner, before the frame is
 * shifted to stay inside the parent. Without it the frame is centred on the point, which is every link made before a frame
 * could lie off-centre; such a link is read exactly as it was and is never migrated. Whatever derives or compares a
 * point-anchored frame reads it (`pointFrame`, `linkFootprint`). */
export interface ContinuityTransform { originKm: [number, number]; parentKm: [number, number]; childKm: [number, number]; anchorKm?: [number, number]; }
/** Geometry classes an inherited feature can have. A later route or trail is a `line` like a river or a crest. */
export const CONTINUITY_SHAPES = ['field', 'point', 'line', 'area'] as const;
export type ContinuityShape = typeof CONTINUITY_SHAPES[number];
/** Stable lineage of one inherited feature. `type` is an open vocabulary (`river`, `ridge`, `coast`, `elevation`, later
 * `road` or `trail`), so a new kind of feature needs no schema change. `source` names the layer the feature was read
 * from, at the revision it was read, in the parent map or (bottom-up) the child map; `featureId` is the extractor's
 * stable key within that layer and is absent for a whole-layer field. `hash` covers the extracted content. */
export interface ContinuityFeatureRef { id: string; type: string; shape: ContinuityShape; source: { mapId: string; layerId: string; revision: number; featureId?: string }; hash: string; }
/** How a link reads its parent. What an area hands down decides the hashes of its anchors, so a changed reading would mark every
 * accepted link for review. A link therefore keeps the reading it was made with: it is stored on both sides, absent for 1, the
 * reading of every link made before the field existed, and 2 for a link made or renewed since. A link moves to the newest
 * reading only when its child is synced or regenerated as a whole (`planChildSync`), never on opening and never in part. */
export type ContinuityContract = 1 | 2;
/** The reading of every new link. */
export const NEWEST_CONTRACT = 2;
export const contractOf = (link: { contract?: 2 } | null | undefined): ContinuityContract => link?.contract ?? 1;
export interface MapContinuity {
	mode: ContinuityMode; parentObjectId: string; /** `ContinuityContract`; absent is 1. */ contract?: 2;
	/** Revisions of the accepted documents this record was derived from. */
	parentMapRevision: number; childMapRevision: number;
	transform: ContinuityTransform;
	/** `footprintHash` of the parent area's canonical footprint, in parent coordinates. */
	footprintHash: string;
	/** Contract 2, an area's child only: the same hash of the outline the child was given, in parent coordinates. Only a City's or Village's link of that contract has none. */ outlineHash?: string;
	/** That outline, stored only where the parent's edge field alone does not give it: beside a line that was already accepted, or after a border was
	 * reshaped. It is what a later neighbour has to meet. */ outline?: PolygonArea[];
	inheritedFeatureRefs: ContinuityFeatureRef[];
	/** Advances every time the record is established, synchronized or detached; a renewal of the contract alone keeps it. */
	continuityRevision: number;
}
const validContract = (v: unknown) => v === undefined || v === 2;
const TOLERANCE = 1e-9, ID = /^[a-zA-Z0-9_-]+$/u, TYPE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u, FOOTPRINT_HASH = /^fp1-[0-9a-f]{16}$/u, FEATURE_HASH = /^cf1-[0-9a-f]{16}$/u, PROJECTION_HASH = /^up1-[0-9a-f]{16}$/u;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exact = (v: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) => required.every(k => v[k] !== undefined) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const count = (v: unknown, min: number): v is number => Number.isSafeInteger(v) && (v as number) >= min;

export function toChild(t: ContinuityTransform, p: Readonly<MapPoint>): MapPoint { return [(p[0] * t.parentKm[0] - t.originKm[0]) / t.childKm[0], (p[1] * t.parentKm[1] - t.originKm[1]) / t.childKm[1]]; }
export function toParent(t: ContinuityTransform, p: Readonly<MapPoint>): MapPoint { return [(p[0] * t.childKm[0] + t.originKm[0]) / t.parentKm[0], (p[1] * t.childKm[1] + t.originKm[1]) / t.parentKm[1]]; }
/** Slack, in kilometres, for a child frame that rounding put a hair over the parent's edge. */
const KM_SLACK = 1e-6;
const pair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(finite);
/** A usable transform: finite positive extents, a child frame inside the parent map (so never physically larger than
 * it), and invertible within tolerance across the whole parent map. */
export function validTransform(value: unknown): value is ContinuityTransform {
	if (!record(value) || !exact(value, ['originKm', 'parentKm', 'childKm'], ['anchorKm'])) return false;
	const { originKm, parentKm, childKm, anchorKm } = value;
	if (!pair(originKm) || !pair(parentKm) || !pair(childKm) || ![...parentKm, ...childKm].every(v => v > 0)) return false;
	if ([0, 1].some(k => originKm[k]! < -KM_SLACK || originKm[k]! + childKm[k]! > parentKm[k]! + KM_SLACK)) return false;
	// The anchor point of an off-centre frame lies in that frame.
	if (anchorKm !== undefined && (!pair(anchorKm) || [0, 1].some(k => anchorKm[k]! < 0 || anchorKm[k]! > childKm[k]!))) return false;
	const t = value as unknown as ContinuityTransform;
	return ([[0, 0], [1, 1]] as MapPoint[]).every(p => { const q = toParent(t, toChild(t, p)); return Math.abs(q[0] - p[0]) <= TOLERANCE && Math.abs(q[1] - p[1]) <= TOLERANCE; });
}
/** Limits a child map's physical extent must keep; the defaults are the Region recipe's. */
export interface ExtentLimits { minKm: number; maxAspect: number; }
/** The child frame for a footprint: its physical extent follows from the parent's extent in kilometres and the
 * footprint's own size plus a margin, widened only as far as the child scale's limits require and never beyond the
 * parent map; it is centred on the footprint and shifted just enough to stay inside the parent. Deterministic. */
export function childFrame(footprint: readonly PolygonArea[], parentKm: readonly [number, number], margin = .08, limits: ExtentLimits = { minKm: 10, maxAspect: 4 },
	/** For a parent whose width in kilometres depends on where the frame lies (a World): the parent's extent as a frame with this top edge and height measures it. */ local?: (originYKm: number, heightKm: number) => [number, number]): ContinuityTransform {
	if (local) {
		// The frame's own middle parallel sets the scale it is measured at, and that scale sets the frame: settled in a few passes, and then exactly consistent.
		let north = Infinity, south = -Infinity; for (const area of footprint) for (const [, y] of area.outer) { if (y < north) north = y; if (y > south) south = y; }
		let measured = local(north * parentKm[1], (south - north) * parentKm[1]), frame = childFrame(footprint, measured, margin, limits);
		for (let pass = 0; pass < 48; pass++) {
			const next = local(frame.originKm[1], frame.childKm[1]);
			if (next[0] === measured[0] && next[1] === measured[1]) return frame;
			if (Math.abs(next[0] - measured[0]) <= measured[0] * 1e-12 && next[1] === measured[1]) {
				// Settled to the last digits: the frame is restated at exactly the scale its own place gives, which is what every later check derives.
				const exact: ContinuityTransform = { originKm: [frame.originKm[0] / measured[0] * next[0], frame.originKm[1]], parentKm: next, childKm: frame.childKm };
				if (!validTransform(exact)) break; return exact;
			}
			measured = next; frame = childFrame(footprint, measured, margin, limits);
		}
		throw new Error('No valid child frame exists for this footprint at this latitude.');
	}
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const area of footprint) for (const [x, y] of area.outer) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
	const width = (x1 - x0) * parentKm[0], height = (y1 - y0) * parentKm[1];
	if (!(width > 0) || !(height > 0) || !(margin >= 0) || !(parentKm[0] > 0) || !(parentKm[1] > 0)) throw new Error('A linked child needs a footprint with extent on a parent of positive physical size.');
	const pad = Math.max(width, height) * margin; let w = Math.max(width + 2 * pad, limits.minKm), h = Math.max(height + 2 * pad, limits.minKm);
	w = Math.max(w, h / limits.maxAspect); h = Math.max(h, w / limits.maxAspect);
	// Whole metres, and never more ground than the parent has.
	const childKm: [number, number] = [Math.min(parentKm[0], Math.ceil(w * 1000) / 1000), Math.min(parentKm[1], Math.ceil(h * 1000) / 1000)];
	const origin = (k: 0 | 1, centre: number) => Math.max(0, Math.min(parentKm[k] - childKm[k], centre * parentKm[k] - childKm[k] / 2));
	const transform: ContinuityTransform = { originKm: [origin(0, (x0 + x1) / 2), origin(1, (y0 + y1) / 2)], parentKm: [parentKm[0], parentKm[1]], childKm };
	if (!validTransform(transform)) throw new Error('No valid child frame exists for this footprint.');
	return transform;
}
/** Schema precision of polygon coordinates, as the mesh rounds its cell corners. */
const snap = (v: number) => Math.round(v * 1e9) / 1e9 + 0;
/** The child frame anchored on a point of its parent (a City on its Region): `sizeKm` of ground centred on the point and
 * shifted just enough to stay inside the parent, in whole metres and never more ground than the parent has. A frame that
 * is already in whole metres is returned unchanged, so an accepted frame is its own derivation. Deterministic.
 * With `anchorKm` the point lies there in the frame instead of at its centre, and the transform records it; without it the
 * result is exactly the centred frame it always was. */
export function pointFrame(point: Readonly<MapPoint>, parentKm: readonly [number, number], sizeKm: readonly [number, number], anchorKm?: readonly [number, number]): ContinuityTransform {
	const metres = (v: number) => { const whole = Math.round(v * 1000); return Math.abs(v * 1000 - whole) < 1e-6 ? whole / 1000 : Math.ceil(v * 1000) / 1000; };
	const childKm: [number, number] = [Math.min(parentKm[0], metres(sizeKm[0])), Math.min(parentKm[1], metres(sizeKm[1]))];
	// A frame the parent cut short on one side spans the parent there, wherever the point was asked to lie in it.
	const anchor = anchorKm ? [Math.min(childKm[0], anchorKm[0]), Math.min(childKm[1], anchorKm[1])] as [number, number] : undefined;
	const origin = (k: 0 | 1) => Math.max(0, Math.min(parentKm[k] - childKm[k], point[k] * parentKm[k] - (anchor ? anchor[k] : childKm[k] / 2)));
	const transform: ContinuityTransform = { originKm: [origin(0), origin(1)], parentKm: [parentKm[0], parentKm[1]], childKm, ...(anchor ? { anchorKm: anchor } : {}) };
	if (!(childKm[0] > 0) || !(childKm[1] > 0) || !validTransform(transform)) throw new Error('No valid child frame exists around this point.');
	return transform;
}
/** A child frame as ground of its parent: the rectangle it covers, in parent coordinates at schema precision. */
export function frameFootprint(transform: ContinuityTransform): PolygonArea[] {
	const at = (k: 0 | 1, km: number) => Math.min(1, Math.max(0, snap(km / transform.parentKm[k])));
	const x0 = at(0, transform.originKm[0]), y0 = at(1, transform.originKm[1]), x1 = at(0, transform.originKm[0] + transform.childKm[0]), y1 = at(1, transform.originKm[1] + transform.childKm[1]);
	return [{ outer: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], holes: [] }];
}
/** A coordinate that rounding put a hair over the map's edge lies on the edge: an area that reaches its child's frame exactly
 * (a child map that existed first, whose frame its parent's cells follow) is stored in the parent at schema precision. */
const EDGE_SLACK = 1e-6, edged = (v: number) => v < 0 && v >= -EDGE_SLACK ? 0 : v > 1 && v <= 1 + EDGE_SLACK ? 1 : v;
/** A footprint in the other map's coordinates. Only the transform and rounding to schema precision are applied: nothing
 * is smoothed, simplified or moved. A result that leaves the map, collapses or crosses itself is refused. */
export function transformFootprint(footprint: readonly PolygonArea[], transform: ContinuityTransform, to: 'child' | 'parent' = 'child'): PolygonArea[] {
	const map = (p: MapPoint): MapPoint => { const q = to === 'child' ? toChild(transform, p) : toParent(transform, p); return [edged(snap(q[0])), edged(snap(q[1]))]; };
	const out = footprint.map(area => ({ outer: area.outer.map(map), holes: area.holes.map(hole => hole.map(map)) }));
	if (!validAreas(out)) throw new Error(`Continuity footprint needs review: in ${to} coordinates it leaves the map or is no longer a valid outline. Nothing was changed.`);
	return out;
}

/** 64 bits of a fixed string hash. Persisted hashes depend on it: change it only together with the `fp`/`cf` version prefix. */
export function digest(text: string): string {
	let a = 0xdeadbeef, b = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
	a = Math.imul(a ^ a >>> 16, 2246822507) ^ Math.imul(b ^ b >>> 13, 3266489909); b = Math.imul(b ^ b >>> 16, 2246822507) ^ Math.imul(a ^ a >>> 13, 3266489909);
	return [b, a].map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
}
const before = (a: Readonly<MapPoint>, b: Readonly<MapPoint>) => a[0] - b[0] || a[1] - b[1];
function turned(ring: readonly MapPoint[]): MapPoint[] { const k = ring.reduce((best, p, i) => before(p, ring[best]!) < 0 ? i : best, 0); return [...ring.slice(k), ...ring.slice(0, k)]; }
/** One order for one geometry: every ring starts at its lowest point, holes and parts are sorted by that point. Winding is kept. */
export function canonicalFootprint(footprint: readonly PolygonArea[]): PolygonArea[] {
	return footprint.map(area => ({ outer: turned(area.outer), holes: area.holes.map(turned).sort((a, b) => before(a[0]!, b[0]!)) })).sort((a, b) => before(a.outer[0]!, b.outer[0]!));
}
/** Identity of a footprint's exact geometry, independent of where its rings start and of the order of its parts. */
export function footprintHash(footprint: readonly PolygonArea[]): string { return 'fp1-' + digest(JSON.stringify(canonicalFootprint(footprint).map(area => [area.outer, area.holes]))); }

/** What a child generator will consume of one parent-visible feature, in the source map's coordinates. Derived on
 * demand and never stored: only `ref` is persisted, on the binding. Presentation paths are never an input here. */
export type AnchorGeometry = { shape: 'field'; samples: { point: MapPoint; value: number }[] } | { shape: 'point'; point: MapPoint } | { shape: 'line'; points: MapPoint[] } | { shape: 'area'; polygons: PolygonArea[] };
export type AnchorAttributes = Record<string, number | string>;
/** Where a line meets the footprint edge. `direction` is the unit direction of travel in physical-aspect space, which a
 * continuity transform leaves unchanged. Attributes carry what the feature type needs (elevation, flow, order, strength). */
export interface ContinuityCrossing { point: MapPoint; direction: MapPoint; entering: boolean; attributes?: AnchorAttributes; }
export interface AnchorSource { id: string; type: string; layerKind: string; featureId?: string; geometry: AnchorGeometry; attributes?: AnchorAttributes; crossings?: ContinuityCrossing[]; }
export interface ContinuityAnchor extends AnchorSource { ref: ContinuityFeatureRef; }
/** What a status needs of an anchor: which feature it is and what it holds, without its geometry. */
export type HandedRef = Pick<ContinuityAnchor, 'type' | 'ref'>;
/** One feature type's reading of a source map within a footprint. Extractors only describe; `extractAnchors` writes the lineage. */
export type AnchorExtractor = (source: MapDocument, footprint: readonly PolygonArea[]) => AnchorSource[];
const point = (v: unknown): v is MapPoint => Array.isArray(v) && v.length === 2 && v.every(n => finite(n) && n >= 0 && n <= 1);
/** A handed road's `name` is no part of its identity: renaming it on either map leaves the link current. Nor is the width a river is drawn with, which follows from its flow: drawing rivers in another way must put no link up for review. Nor is `settled`, which says that the child's ground makes room for a place, or `drawn`, that an area was drawn by hand, or `large`, that a lake is the one large lake of its map. */
const UNNAMED = ['name', 'width', 'widthEnd', 'settled', 'drawn', 'large'], attributes = (v: AnchorAttributes | undefined) => Object.entries(v ?? {}).filter(([key]) => !UNNAMED.includes(key)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
function shaped(g: AnchorGeometry): unknown {
	if (g.shape === 'field') { if (!g.samples.length || !g.samples.every(s => point(s.point) && finite(s.value))) throw new Error('Continuity anchor has an invalid field.'); return g.samples.map(s => [s.point, s.value]); }
	if (g.shape === 'point') { if (!point(g.point)) throw new Error('Continuity anchor has an invalid point.'); return g.point; }
	if (g.shape === 'line') { if (g.points.length < 2 || !g.points.every(point)) throw new Error('Continuity anchor has an invalid line.'); return g.points; }
	if (!validAreas(g.polygons)) throw new Error('Continuity anchor has an invalid area.'); return canonicalFootprint(g.polygons).map(area => [area.outer, area.holes]);
}
/** Identity of an anchor's extracted content: type, source key, geometry, attributes and crossings, in one fixed order. */
export function anchorHash(anchor: AnchorSource): string {
	return 'cf1-' + digest(JSON.stringify([anchor.type, anchor.geometry.shape, anchor.featureId ?? null, shaped(anchor.geometry), attributes(anchor.attributes),
		(anchor.crossings ?? []).map(c => [c.point, c.direction, c.entering, attributes(c.attributes)])]));
}
/** Runs extractors over one accepted source map and gives every result its lineage: the layer it was read from, that
 * layer's revision and the content hash. Results come back in ID order whatever the extractor order. */
export function extractAnchors(source: MapDocument, footprint: readonly PolygonArea[], extractors: readonly AnchorExtractor[]): ContinuityAnchor[] {
	const seen = new Set<string>();
	return whileReading(() => extractors.flatMap(extract => extract(source, footprint))).map((anchor): ContinuityAnchor => {
		const layer = source.layers.find(l => l.kind === anchor.layerKind);
		if (!layer) throw new Error(`Continuity anchor ${anchor.id} reads a layer this map does not have.`);
		if (seen.has(anchor.id)) throw new Error(`Continuity anchor ${anchor.id} was extracted twice.`); seen.add(anchor.id);
		const ref: ContinuityFeatureRef = { id: anchor.id, type: anchor.type, shape: anchor.geometry.shape,
			source: { mapId: source.mapId, layerId: layer.id, revision: layer.revision, ...(anchor.featureId === undefined ? {} : { featureId: anchor.featureId }) }, hash: anchorHash(anchor) };
		if (!validFeatureRef(ref, [source.mapId])) throw new Error(`Continuity anchor ${anchor.id} has an invalid identity or type.`);
		return { ...anchor, ref };
	}).sort((a, b) => a.id < b.id ? -1 : 1);
}
/** Every place a polyline meets the edge of a footprint, in travel order. Works for any linear feature. */
export function lineCrossings(points: readonly MapPoint[], footprint: readonly PolygonArea[], aspect: number): ContinuityCrossing[] {
	const rings = keptRings(footprint) ?? ringIndex(footprint), out: ContinuityCrossing[] = [];
	for (let i = 0; i + 1 < points.length; i++) {
		const p = points[i]!, q = points[i + 1]!, dx = q[0] - p[0], dy = q[1] - p[1], length = Math.hypot(dx * aspect, dy); if (!length) continue;
		// Which side follows a crossing is read halfway to the next one (or to the end of the segment).
		rings.cuts(p, q, true).forEach((t, k, hits) => { const m = (t + (hits[k + 1] ?? 1)) / 2; out.push({ point: [p[0] + dx * t, p[1] + dy * t], direction: [dx * aspect / length, dy / length], entering: rings.holds([p[0] + dx * m, p[1] + dy * m]) }); });
	}
	return out;
}
/** The stretches of a polyline that lie inside a footprint, in travel order: each runs from where the line enters (or
 * starts) to where it leaves (or ends), so a line that leaves and returns gives several. */
export function clipLine(points: readonly MapPoint[], footprint: readonly PolygonArea[]): MapPoint[][] {
	const rings = keptRings(footprint) ?? ringIndex(footprint), pieces: MapPoint[][] = []; let current: MapPoint[] | null = null;
	const add = (p: MapPoint) => { const last = current![current!.length - 1]; if (!last || last[0] !== p[0] || last[1] !== p[1]) current!.push(p); };
	for (let i = 0; i + 1 < points.length; i++) {
		const p = points[i]!, q = points[i + 1]!, at = (t: number): MapPoint => t === 0 ? p : t === 1 ? q : [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t], stops = [0, ...rings.cuts(p, q, true), 1];
		for (let k = 0; k + 1 < stops.length; k++) {
			const from = stops[k]!, to = stops[k + 1]!; if (to <= from) continue;
			if (rings.holds(at((from + to) / 2))) { current ??= []; add(at(from)); add(at(to)); }
			else if (current) { pieces.push(current); current = null; }
		}
	}
	if (current) pieces.push(current);
	return pieces.filter(piece => piece.length >= 2);
}
function validFeatureRef(value: unknown, maps: readonly string[]): value is ContinuityFeatureRef {
	if (!record(value) || !exact(value, ['id', 'type', 'shape', 'source', 'hash']) || !record(value.source) || !exact(value.source, ['mapId', 'layerId', 'revision'], ['featureId'])) return false;
	const s = value.source, id = (v: unknown) => typeof v === 'string' && ID.test(v);
	return id(value.id) && typeof value.type === 'string' && TYPE.test(value.type) && (CONTINUITY_SHAPES as readonly unknown[]).includes(value.shape) && typeof value.hash === 'string' && FEATURE_HASH.test(value.hash)
		&& id(s.mapId) && maps.includes(s.mapId as string) && id(s.layerId) && count(s.revision, 1) && (s.featureId === undefined || id(s.featureId));
}

/** A City or Village is handed the point it is anchored on. Only such a link of contract 2 has no outline. */
const ofSettlement = (refs: readonly ContinuityFeatureRef[]): boolean => refs.some(ref => ref.type === 'city-centre');
/** Strict load boundary for one binding's continuity record. Nothing is repaired, defaulted or migrated; what needs the
 * child document or current geometry (the maps' extents, footprint, lineage targets) is compared by `compareContinuity`, because a
 * parent edit that makes a link stale must stay saveable. */
export function validateContinuity(binding: Record<string, unknown>, mapId: string, revision: number): asserts binding is { objectId: string; childMapId: string; continuity: MapContinuity } {
	const check: (ok: unknown, message: string) => asserts ok = (ok, message) => { if (!ok) throw new Error(`Map needs repair: continuity ${message}`); }, c = binding.continuity;
	check(record(c) && exact(c, ['mode', 'parentObjectId', 'parentMapRevision', 'childMapRevision', 'transform', 'footprintHash', 'inheritedFeatureRefs', 'continuityRevision'], ['contract', 'outlineHash', 'outline']), 'has an unsupported shape.');
	check(validContract(c.contract), 'names an unsupported contract. The map may come from a newer version of Saga.');
	check(c.mode === 'linked' || c.mode === 'detached', 'has an unknown mode.');
	check(typeof binding.childMapId === 'string', 'needs a bound child map.');
	check(c.parentObjectId === binding.objectId, 'names another parent object than its binding.');
	check(count(c.parentMapRevision, 0) && c.parentMapRevision <= revision && count(c.childMapRevision, 0), 'has invalid map revisions.');
	check(validTransform(c.transform), 'has an invalid or non-invertible transform.');
	check(typeof c.footprintHash === 'string' && FOOTPRINT_HASH.test(c.footprintHash), 'has an invalid footprint hash.');
	check(c.outlineHash === undefined || c.contract === 2 && typeof c.outlineHash === 'string' && FOOTPRINT_HASH.test(c.outlineHash), 'has an invalid outline hash.');
	check(c.outline === undefined || validAreas(c.outline) && footprintHash(c.outline) === c.outlineHash, 'has an outline that is not the one it names.');
	check(count(c.continuityRevision, 1), 'has an invalid continuity revision.');
	const refs = c.inheritedFeatureRefs, maps = [mapId, binding.childMapId];
	check(Array.isArray(refs) && refs.every(ref => validFeatureRef(ref, maps)), 'has invalid inherited feature lineage.');
	check(c.contract !== 2 || c.outlineHash !== undefined || ofSettlement(refs), 'has no border for its area.');
	check(new Set(refs.map((ref: ContinuityFeatureRef) => ref.id)).size === refs.length, 'lists an inherited feature twice.');
}

/** Physical extent (width, height) of a V2 map in kilometres, from its recipe: the one authority for a map's scale. Null for a V1 map, which has no continuity. */
export function mapExtent(doc: MapDocument): [number, number] | null { const extent = doc.generator.v2?.recipe.extent; return extent ? [extent.widthKm, extent.heightKm] : null; }
/** Width over height of that extent. */
export function mapAspect(doc: MapDocument): number | null { const extent = mapExtent(doc); return extent ? extent[0] / extent[1] : null; }
/** The parent's extent as a child frame at `originKm` of `childKm` measures it: the `parentKm` a transform to that child
 * must have. Every map but a World is a plane, and its extent is the answer; a World's width is that of the frame's middle
 * parallel. Null for a V1 map. */
export function linkExtent(parent: MapDocument, frame: Pick<ContinuityTransform, 'originKm' | 'childKm'>): [number, number] | null {
	const extent = mapExtent(parent); return extent && worldAtlas(parent) ? worldLinkKm(extent, frame.originKm[1], frame.childKm[1]) : extent;
}
const sameKm = (a: readonly number[], b: readonly number[] | null) => !!b && a[0] === b[0] && a[1] === b[1];
export function continuityOf(doc: MapDocument, objectId: string): MapContinuity | undefined { return doc.childMaps.find(binding => binding.objectId === objectId)?.continuity; }

/** A parent-visible feature as the child holds it: the parent anchor's lineage, with geometry and crossings in the child's own coordinates. */
export interface InheritedAnchor { ref: ContinuityFeatureRef; geometry: AnchorGeometry; attributes?: AnchorAttributes; crossings?: ContinuityCrossing[];
	/** The child-local point representation. The parent identity is ref.source; the accepted position is geometry. */
	objectId?: string; }
export const inheritedLocationId = (anchor: InheritedAnchor): string => anchor.objectId ?? `inherited-${anchor.ref.source.featureId}`;
export const isNaturalArea = (type: string): boolean => type === NATURAL_AREA;
/** What the parent places on its ground, not the ground itself. A child takes a change of these without being generated again. */
export const isPlaceAnchor = (type: string): boolean => type === 'location' || type === NATURAL_AREA;
/** Points of a map that only its generator put there and that its child maps hold under contract 2: villages, sites and natural features without Lore or a map of their own, not handed to it and not
 * taken up from a child. A city is never one: its lineage ends only by a detach. The map decides about these alone. One it drops is a place its child maps are asked to drop as well. */
export function looseConnectedIds(doc: MapDocument): Set<string> {
	const above = new Set((doc.generator.v2?.inherited?.anchors ?? []).filter(a => a.ref.type === 'location').map(inheritedLocationId)), links = doc.childMaps.filter(b => b.continuity?.mode === 'linked'), firm = new Set(links.filter(b => contractOf(b.continuity) < 2).flatMap(b => b.continuity!.inheritedFeatureRefs.map(r => r.source.featureId))), bound = new Set(doc.childMaps.map(b => b.objectId));
	return new Set(links.flatMap(b => b.continuity!.inheritedFeatureRefs.flatMap(r => { const id = r.source.featureId, object = r.type === 'location' && r.shape === 'point' ? doc.objects.find(o => o.id === id) : undefined;
		return id && object && object.kind !== 'city' && !object.lorePath && !bound.has(id) && !above.has(id) && !firm.has(id) && !id.startsWith(`city-${b.childMapId}-`) ? [id] : []; })));
}
/** Areas whose child map holds everything this map places there (contract 2). While the ground stands, this map adds nothing to them, so rerolling its places puts no child up for review. */
export const sharedAreaIds = (doc: MapDocument): string[] => doc.childMaps.filter(b => b.continuity?.mode === 'linked' && contractOf(b.continuity) >= 2 && b.continuity.outlineHash).map(b => b.objectId);
/** Connected points that go with their ground when a border moves (contract 2): generated ones that are no city and have neither Lore nor a map of their own, whichever map placed them. They then belong to the area beside this one.
 * Every other connected place stays: that border move is refused. */
export function yieldingPlaceIds(doc: MapDocument): Set<string> {
	const held = doc.generator.v2?.inherited, out = looseConnectedIds(doc), bound = new Set(doc.childMaps.map(b => b.objectId)), firm = new Set(doc.childMaps.filter(b => b.continuity?.mode === 'linked' && contractOf(b.continuity) < 2).flatMap(b => b.continuity!.inheritedFeatureRefs.map(r => r.source.featureId)));
	if (contractOf(held) >= 2) for (const anchor of held!.anchors) if (anchor.ref.type === 'location' && anchor.geometry.shape === 'point') { const id = inheritedLocationId(anchor), object = doc.objects.find(o => o.id === id);
		if (object?.origin === 'generated' && object.kind !== 'city' && !object.lorePath && !bound.has(id) && !firm.has(id) && anchor.ref.source.featureId !== `city-${doc.mapId}-${id}`) out.add(id); }
	return out;
}
/** Local protection derived from accepted lineage, never another placement registry. */
export function connectedLocationIds(doc: MapDocument): Set<string> {
	return new Set([
		...(doc.generator.v2?.inherited?.anchors ?? []).filter(a => a.ref.type === 'location' && a.geometry.shape === 'point').map(inheritedLocationId),
		...doc.childMaps.filter(b => b.continuity?.mode === 'linked').flatMap(b => b.continuity!.inheritedFeatureRefs.filter(r => r.type === 'location' && r.shape === 'point').flatMap(r => r.source.featureId ? [r.source.featureId] : [])),
	]);
}
/** The linked child's accepted copy of what it inherits, held with its generation inputs (`generator.v2.inherited`): the
 * exact transformed footprint, the anchors, and the identity of the record they came from. The child's generator reads
 * only this, never the parent document, so a child regenerates, reopens and restarts without its parent and stays what
 * the link made it; the parent's record and current geometry decide separately whether that is still current. */
export interface InheritedGeography { /** The reading this copy was made with (`ContinuityContract`); absent is 1. */ contract?: 2; parentMapId: string; parentObjectId: string; continuityRevision: number; footprintHash: string; transform: ContinuityTransform; footprint: PolygonArea[]; anchors: InheritedAnchor[];
	/** Contract 2, an area's child only: the border this map has, in its own coordinates, and its hash on the parent. The footprint stays the area's
	 * identity; what lies in this map's territory is asked of the outline (`territoryOf`). */ outline?: PolygonArea[]; outlineHash?: string;
	/** This map existed before its parent, which was generated around it. Nothing it showed is handed back to it: it keeps its outline and the places
	 * where its rivers leave, makes its interior from its own recipe, and meets what the parent shows beside it. */ first?: true;
	/** A Continent generated inside a World only: the latitude, in degrees, of the top and of the bottom edge of its frame, north positive.
	 * Its climate is made at the place its area has on the globe. A map that existed before its parent keeps the latitude it was made for. */
	latitude?: [number, number]; }
/** The ground a linked child owns: its refined outline, or under contract 1 its area's cells. */
export const territoryOf = (held: Pick<InheritedGeography, 'footprint' | 'outline'>): PolygonArea[] => held.outline ?? held.footprint;
/** Whether a link of an area has an outline to lose or to miss. A City or Village is anchored on a point and never has one. */
const bordered = (parent: MapDocument, objectId: string): boolean => areaFootprint(parent, objectId)?.role === 'administrative';
/** What a parent says of its mountains beyond their heights (`maps-v2-mountains.ts`): an input of the child's relief alone. */
export const isMountainAnchor = (type: string): boolean => type === 'mountain' || type === 'crest';
/** A river the parent does not draw, but whose water crosses a border (`maps-v2-waters.ts`): an input of the child's relief, water and rivers, never of its coast. */
export const isUndrawnRiver = (type: string): boolean => type === 'undrawn-river';
/** Where the parent shows its open and its deep sea (`maps-v2-sea.ts`): an input of what the child's Water layer draws, and of nothing that is generated. */
export const isSeaDepth = (type: string): boolean => type === 'sea-depth';
export const isRouteAnchor = (type: string): boolean => ['route-crossing', 'route-node', 'route-corridor'].includes(type);
/** What a City map is handed of its settlement beside the ground: the City's own point and the Region roads that reach its
 * frame. They are accepted inputs and lineage, never inputs of a physical layer. */
export const isSettlementAnchor = (type: string): boolean => type === 'city-centre' || type === 'road';
/** A point placed on a Region V2 map: the one parent object a child map can be anchored on by a point, not an area. That the
 * place is a City is Lore's to say (`maps-lore.ts`); a map object's own kind is spatial data and never decides it. */
export function cityPoint(parent: MapDocument, objectId: string): MapPoint | null {
	const object = parent.generator.id === 'region-v2' ? parent.objects.find(item => item.id === objectId) : undefined;
	return object?.geometry?.type === 'point' ? object.geometry.point : null;
}
/** Points a linked child map is anchored on (a City with its City map). Like an area whose geography a child map is linked
 * to, such a point keeps its accepted place through regeneration and reset: only an explicit edit or detach moves it. */
export function anchoredPointIds(doc: MapDocument): Set<string> {
	return new Set(doc.childMaps.filter(binding => binding.continuity?.mode === 'linked' && doc.objects.find(object => object.id === binding.objectId)?.geometry?.type === 'point').map(binding => binding.objectId));
}
/** The ground a binding's child covers on its parent, in parent coordinates: an administrative area's canonical footprint,
 * or for a City point the frame of the accepted size around where the point is now, with the point where the link records
 * it in that frame (`anchorKm`; at its centre without one). A City point claims no cells and is
 * no area of its Region; its frame is only where its own map lies. Null when the object gives no such ground. */
export function linkFootprint(parent: MapDocument, objectId: string, transform?: Pick<ContinuityTransform, 'childKm' | 'anchorKm'>): PolygonArea[] | null {
	const area = areaFootprint(parent, objectId); if (area) return area.role === 'administrative' ? area.polygons : null;
	const point = cityPoint(parent, objectId), parentKm = mapExtent(parent); if (!point || !parentKm || !transform) return null;
	try { return frameFootprint(pointFrame(point, parentKm, transform.childKm, transform.anchorKm)); } catch { return null; }
}
function placed(t: ContinuityTransform, p: Readonly<MapPoint>, exact = false): MapPoint {
	const q = exact ? toChild(t, p) : toChild(t, p).map(snap); if (q.some(v => v < -1e-6 || v > 1 + 1e-6)) throw new Error('An inherited feature lies outside the child map.');
	return [Math.min(1, Math.max(0, q[0]!)), Math.min(1, Math.max(0, q[1]!))];
}
/** A parent anchor in child coordinates. Directions are physical and stay as they are. */
export function inheritAnchor(anchor: ContinuityAnchor, t: ContinuityTransform): InheritedAnchor {
	const place = (p: MapPoint) => placed(t, p, isRouteAnchor(anchor.type));
	const g = anchor.geometry, geometry: AnchorGeometry = g.shape === 'field' ? { shape: 'field', samples: g.samples.map(s => ({ point: place(s.point), value: s.value })) } : g.shape === 'point' ? { shape: 'point', point: place(g.point) }
		: g.shape === 'line' ? { shape: 'line', points: g.points.map(p => place(p)) } : { shape: 'area', polygons: transformFootprint(g.polygons, t) };
	return { ref: structuredClone(anchor.ref), geometry, ...(anchor.attributes ? { attributes: { ...anchor.attributes } } : {}),
		...(anchor.crossings ? { crossings: anchor.crossings.map(c => ({ point: place(c.point), direction: [c.direction[0], c.direction[1]] as MapPoint, entering: c.entering, ...(c.attributes ? { attributes: { ...c.attributes } } : {}) })) } : {}) };
}
/** The outline a reading of this area is made with: what its linked child accepted, or what a new child is given. Contract 1 and settlements have none. */
export function linkOutline(parent: MapDocument, objectId: string, contract: ContinuityContract): AreaOutline | undefined { return contract === 1 || !bordered(parent, objectId) ? undefined : acceptedOutline(parent, objectId) ?? planOutline(parent, objectId); }
/** What a child of this parent area inherits under `transform`, in child coordinates. `contract` and `outline` are what `anchors` were extracted with. */
export function inheritedGeography(parent: MapDocument, objectId: string, transform: ContinuityTransform, anchors: readonly ContinuityAnchor[], continuityRevision: number, contract: ContinuityContract, outline: AreaOutline | undefined = linkOutline(parent, objectId, contract)): InheritedGeography {
	const footprint = linkFootprint(parent, objectId, transform);
	if (!footprint) throw new Error('Linked geography needs an administrative area with a current footprint, or a placed City.');
	// A point-anchored child's ground is its whole frame, exactly: the frame's rectangle on the parent is held at the parent's
	// coarser precision and is only its identity there.
	const anchored = !areaFootprint(parent, objectId), block = outline && ownBlock(parent, objectId);
	return { ...(contract === 1 ? {} : { contract }), parentMapId: parent.mapId, parentObjectId: objectId, continuityRevision, footprintHash: footprintHash(footprint), transform: structuredClone(transform),
		footprint: anchored ? [{ outer: [[0, 0], [1, 0], [1, 1], [0, 1]], holes: [] }] : transformFootprint(footprint, transform),
		// A child that existed first holds its own outline exactly as its map has it, not as it comes back from the parent.
		...(outline ? { outline: block ? firstOutline(parent, block) : transformFootprint(outline.polygons, transform), outlineHash: outline.hash, ...(block ? { first: true as const } : {}) } : {}), anchors: anchors.map(anchor => ({ ...inheritAnchor(anchor, transform), ...(anchor.type === 'location' && anchor.geometry.shape === 'point' ? { objectId: `inherited-${anchor.featureId}` } : {}) })) };
}
/** Strict load boundary for a child's inherited block. Its extent is the transform's: a recipe that names another extent
 * is refused, so a linked child cannot be rescaled on its own. */
export function validateInherited(value: unknown, mapId: string, extent: readonly [number, number]): asserts value is InheritedGeography {
	const check: (ok: unknown, message: string) => asserts ok = (ok, message) => { if (!ok) throw new Error(`Map needs repair: inherited geography ${message}`); };
	check(record(value) && exact(value, ['parentMapId', 'parentObjectId', 'continuityRevision', 'footprintHash', 'transform', 'footprint', 'anchors'], ['latitude', 'contract', 'outline', 'outlineHash', 'first']), 'has an unsupported shape.');
	check(validContract(value.contract), 'names an unsupported contract. The map may come from a newer version of Saga.');
	check(value.latitude === undefined || pair(value.latitude) && value.latitude[0] <= 90 && value.latitude[1] >= -90 && value.latitude[0] > value.latitude[1], 'has an invalid latitude.');
	const id = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
	check(id(value.parentMapId) && value.parentMapId !== mapId && id(value.parentObjectId) && count(value.continuityRevision, 1) && typeof value.footprintHash === 'string' && FOOTPRINT_HASH.test(value.footprintHash), 'has an invalid parent reference.');
	const t = value.transform; check(validTransform(t), 'has an invalid transform.');
	if (!sameKm(t.childKm, extent)) throw new Error(`Linked geography fixes this map’s extent at ${t.childKm[0]} × ${t.childKm[1]} km, the ground its parent area covers. Detach geography before changing the extent.`);
	check(validAreas(value.footprint), 'has an invalid footprint.');
	check((value.outline === undefined) === (value.outlineHash === undefined) && (value.outline === undefined || value.contract === 2 && typeof value.outlineHash === 'string' && FOOTPRINT_HASH.test(value.outlineHash) && validAreas(value.outline)), 'has an invalid outline.');
	check(value.first === undefined || value.first === true && value.outline !== undefined, 'has an invalid origin.');
	const anchors = value.anchors, parent = value.parentMapId; check(Array.isArray(anchors), 'has invalid anchors.');
	const vector = (v: unknown) => pair(v) && Math.abs(Math.hypot(v[0], v[1]) - 1) < 1e-6;
	const plain = (v: unknown) => v === undefined || record(v) && Object.values(v).every(item => typeof item === 'string' || finite(item));
	for (const anchor of anchors as unknown[]) {
		check(record(anchor) && exact(anchor, ['ref', 'geometry'], ['attributes', 'crossings', 'objectId']) && validFeatureRef(anchor.ref, [parent]) && record(anchor.geometry) && anchor.geometry.shape === anchor.ref.shape, 'has an invalid anchor.');
		check(anchor.objectId === undefined || id(anchor.objectId) && anchor.ref.type === 'location' && anchor.geometry.shape === 'point', 'has an invalid Location representation.');
		try { shaped(anchor.geometry as unknown as AnchorGeometry); } catch { check(false, 'has invalid anchor geometry.'); }
		check(plain(anchor.attributes) && (anchor.crossings === undefined || Array.isArray(anchor.crossings) && anchor.crossings.every((c: unknown) => record(c) && exact(c, ['point', 'direction', 'entering'], ['attributes'])
			&& point(c.point) && vector(c.direction) && typeof c.entering === 'boolean' && plain(c.attributes))), 'has invalid anchor attributes or crossings.');
	}
	check(new Set((anchors as InheritedAnchor[]).map(anchor => anchor.ref.id)).size === anchors.length, 'lists an anchor twice.');
	check(value.contract !== 2 || value.outline !== undefined || ofSettlement((anchors as InheritedAnchor[]).map(anchor => anchor.ref)), 'has no border for its area.');
	const represented = (anchors as InheritedAnchor[]).flatMap(a => a.objectId ? [a.objectId] : []);
	check(new Set(represented).size === represented.length, 'repeats a Location representation.');
}

/** The transform of a child whose frame was placed in its parent by hand: `offsetKm` is the top-left corner of the child's
 * frame inside the parent's own ground, a box of `groundKm` centred in the parent map of `parentKm`. */
export function placedTransform(parentKm: readonly [number, number], groundKm: readonly [number, number], offsetKm: readonly [number, number], childKm: readonly [number, number]): ContinuityTransform {
	return { originKm: [(parentKm[0] - groundKm[0]) / 2 + offsetKm[0], (parentKm[1] - groundKm[1]) / 2 + offsetKm[1]], parentKm: [parentKm[0], parentKm[1]], childKm: [childKm[0], childKm[1]] };
}
/** A forest or range of a child that existed first, as its block holds it: its outline in the child's coordinates. It says where the parent's own area begins and is no part of what the
 * parent's ground is compared by, so a child that lays out its forests anew puts nobody up for review. */
export interface ChildArea { id: string; feature: 'forest' | 'mountain'; polygons: PolygonArea[]; }
const validChildAreas = (value: unknown): value is ChildArea[] => Array.isArray(value) && value.length > 0 && value.every((item: unknown) => record(item) && exact(item, ['id', 'feature', 'polygons']) && typeof item.id === 'string' && ID.test(item.id) && (item.feature === 'forest' || item.feature === 'mountain') && validAreas(item.polygons))
	&& new Set((value as ChildArea[]).map(item => item.id)).size === value.length;
/** A child map that existed before its parent, as the parent holds it with its generation inputs (`generator.v2.protected`):
 * the upward projection of the child, which is only what the parent's scale shows of it, and where the author placed it.
 * `footprint` is the child's own land and `anchors` its parent-visible features, all in the child's coordinates and with
 * lineage into the child map; `offsetKm` is the top-left corner of the child's frame inside the parent's own ground, so the
 * place is kept in kilometres whatever frame the parent is given. The parent's generator reads only this, never the child
 * document, and treats it as fixed ground; the child map stays the authority of its own geography, and once the pair is
 * linked the parent's area is the authority of the footprint, as for any linked pair. */
export interface ProtectedGeography { /** How the child is read and gone on from (`ContinuityContract`, absent is 1). Written by a whole generation of the parent and kept by everything
 * that renews the block without one, so one parent can hold both. It is separate from the contract of the link downward. */ contract?: 2; objectId: string; childMapId: string; offsetKm: [number, number]; childKm: [number, number]; projectionHash: string; footprint: PolygonArea[]; anchors: InheritedAnchor[];
	/** What the child's sea is on the parent, as the author chose where the child was placed. Absent, it is joined to the parent's open sea, and in a landlocked Country it closes (`seaKind`). No part of the projection hash. */ sea?: 'inland' | 'lake';
	/** Contract 2: the child's large forests and ranges, which go on in the parent (`maps-natural-areas.ts`). No part of the projection hash. */ areas?: ChildArea[]; }
/** Identity of what a child shows of itself at its parent's scale: its extent, its exact footprint and the content of every projected feature. */
export function projectionHash(childKm: readonly [number, number], footprint: readonly PolygonArea[], anchors: readonly { ref: ContinuityFeatureRef }[]): string {
	return 'up1-' + digest(JSON.stringify([childKm, canonicalFootprint(footprint).map(area => [area.outer, area.holes]), anchors.map(anchor => [anchor.ref.id, anchor.ref.hash])]));
}
/** Strict load boundary for a map's protected blocks. Whether the area object, its binding and the child map still exist
 * and still agree is compared, not validated, so a map whose child was removed stays saveable. */
export function validateProtected(value: unknown, mapId: string): asserts value is ProtectedGeography[] {
	const check: (ok: unknown, message: string) => asserts ok = (ok, message) => { if (!ok) throw new Error(`Map needs repair: protected geography ${message}`); };
	check(Array.isArray(value) && value.length, 'has an unsupported shape.');
	const id = (v: unknown): v is string => typeof v === 'string' && ID.test(v), plain = (v: unknown) => v === undefined || record(v) && Object.values(v).every(item => typeof item === 'string' || finite(item));
	const vector = (v: unknown) => pair(v) && Math.abs(Math.hypot(v[0], v[1]) - 1) < 1e-6, objects = new Set<string>(), children = new Set<string>();
	for (const patch of value as unknown[]) {
		check(record(patch) && exact(patch, ['objectId', 'childMapId', 'offsetKm', 'childKm', 'projectionHash', 'footprint', 'anchors'], ['contract', 'areas', 'sea']) && (patch.contract === undefined || patch.contract === 2) && (patch.sea === undefined || patch.sea === 'inland' || patch.sea === 'lake'), 'has an unsupported shape.');
		check(patch.areas === undefined || patch.contract === 2 && validChildAreas(patch.areas), 'has invalid natural areas.');
		check(id(patch.objectId) && id(patch.childMapId) && patch.childMapId !== mapId && !objects.has(patch.objectId) && !children.has(patch.childMapId), 'has an invalid or repeated child reference.');
		objects.add(patch.objectId); children.add(patch.childMapId);
		const offsetKm = patch.offsetKm, childKm = patch.childKm;
		check(pair(offsetKm) && offsetKm.every(v => v >= 0) && pair(childKm) && childKm.every(v => v > 0), 'has an invalid placement or extent.');
		check(validAreas(patch.footprint), 'has an invalid footprint.');
		const anchors = patch.anchors, child = patch.childMapId; check(Array.isArray(anchors), 'has invalid anchors.');
		for (const anchor of anchors as unknown[]) {
			check(record(anchor) && exact(anchor, ['ref', 'geometry'], ['attributes', 'crossings']) && validFeatureRef(anchor.ref, [child]) && record(anchor.geometry) && anchor.geometry.shape === anchor.ref.shape, 'has an invalid anchor.');
			try { shaped(anchor.geometry as unknown as AnchorGeometry); } catch { check(false, 'has invalid anchor geometry.'); }
			check(plain(anchor.attributes) && (anchor.crossings === undefined || Array.isArray(anchor.crossings) && anchor.crossings.every((c: unknown) => record(c) && exact(c, ['point', 'direction', 'entering'], ['attributes'])
				&& point(c.point) && vector(c.direction) && typeof c.entering === 'boolean' && plain(c.attributes))), 'has invalid anchor attributes or crossings.');
		}
		check(new Set((anchors as InheritedAnchor[]).map(anchor => anchor.ref.id)).size === anchors.length, 'lists an anchor twice.');
		check(typeof patch.projectionHash === 'string' && PROJECTION_HASH.test(patch.projectionHash) && patch.projectionHash === projectionHash(childKm, patch.footprint, anchors as InheritedAnchor[]), 'does not match its projection hash.');
	}
}

/** A linked record for a bound V2 child, derived from the two accepted documents. Its contract is the one the child's own copy
 * of this area was read with, so the two sides cannot disagree. Refuses anything that would make the
 * link false from the start: no binding, a V1 map, no current administrative footprint, a transform that is not the two
 * maps' physical extents, or a footprint that does not fit the child. */
export function establishContinuity(parent: MapDocument, objectId: string, child: MapDocument, transform: ContinuityTransform, refs: readonly ContinuityFeatureRef[] = [], /** A reshaped outline the child was given; otherwise it is one of the two the parent can name itself. */ given?: AreaOutline): MapContinuity {
	const binding = parent.childMaps.find(item => item.objectId === objectId), parentKm = pair(transform?.originKm) && pair(transform.childKm) ? linkExtent(parent, transform) : mapExtent(parent), childKm = mapExtent(child);
	if (!binding?.childMapId || binding.childMapId !== child.mapId) throw new Error('Bind this child map to the area before linking their geography.');
	if (!parentKm || !childKm) throw new Error('Cross-scale continuity links V2 maps only.');
	if (!validTransform(transform)) throw new Error('A linked child must lie inside its parent map: it cannot cover more ground than the parent that contains it.');
	const footprint = linkFootprint(parent, objectId, transform);
	if (!footprint) throw new Error('Linked geography needs an administrative area with a current footprint, or a placed City.');
	if (!sameKm(transform.parentKm, parentKm) || !sameKm(transform.childKm, childKm)) throw new Error('The continuity transform does not match the physical extents of these two maps.');
	transformFootprint(footprint, transform);
	const held = child.generator.v2?.inherited, contract = held?.parentMapId === parent.mapId && held.parentObjectId === objectId ? held.contract : undefined;
	// The child holds the outline it was made with; the record says which one that is, and keeps it where the field alone would not give it again.
	const asked = contract ? held!.outlineHash : undefined, outline = asked ? [() => given, () => acceptedOutline(parent, objectId), () => planOutline(parent, objectId)].reduce<AreaOutline | undefined>((found, read) => { if (found) return found; const item = read(); return item?.hash === asked ? item : undefined; }, undefined) : undefined;
	if (asked && !outline) throw new Error('The border of this area changed while its map was made. Nothing was linked.');
	const continuity: MapContinuity = { mode: 'linked', parentObjectId: objectId, ...(contract ? { contract } : {}), ...(outline ? { outlineHash: outline.hash, ...(outline.plain || ownBlock(parent, objectId) ? {} : { outline: structuredClone(outline.polygons) }) } : {}), parentMapRevision: parent.revision, childMapRevision: child.revision, transform: structuredClone(transform),
		footprintHash: footprintHash(footprint), inheritedFeatureRefs: structuredClone([...refs]).sort((a, b) => a.id < b.id ? -1 : 1), continuityRevision: (binding.continuity?.continuityRevision ?? 0) + 1 };
	validateContinuity({ ...binding, continuity }, parent.mapId, parent.revision);
	return continuity;
}
/** The parent document with this record on the object's existing binding. Its first link with a refined border also stores the edge field that border was made with. */
export function setContinuity(doc: MapDocument, objectId: string, continuity: MapContinuity): MapDocument {
	const next = structuredClone(doc), binding = next.childMaps.find(item => item.objectId === objectId);
	if (!binding) throw new Error('This object has no child map binding.');
	binding.continuity = structuredClone(continuity); validateContinuity(binding as unknown as Record<string, unknown>, next.mapId, next.revision);
	if (continuity.mode === 'linked') { dormantInfluence(next); if (continuity.outlineHash && next.generator.v2 && !next.generator.v2.edgeField) next.generator.v2.edgeField = structuredClone(edgeFieldOf(doc)); }
	return next;
}
/** The explicit break: the record stays for inspection, frozen, and stops constraining either map. Hierarchy and navigation are untouched. */
export function detachContinuity(doc: MapDocument, objectId: string): MapDocument {
	const current = continuityOf(doc, objectId);
	if (current?.mode !== 'linked') throw new Error('This area’s geography is not linked to its child map.');
	return setContinuity(doc, objectId, { ...current, mode: 'detached', continuityRevision: current.continuityRevision + 1 });
}
/** Whether this map was given its roads through the parent's edge field (contract 2). It then fits them to its own ground, and keeps those that began on it, so they are recognized by where they run: between the same two
 * nodes, everywhere within `roadReach` of the handed line. Every other link has them to the last digit. */
export const looseRoads = (doc: MapDocument, sourceMapId: string): boolean => { const held = doc.generator.v2?.inherited; return !!held && held.parentMapId === sourceMapId && contractOf(held) >= 2 && !held.first; };
/** One cell of the parent on this map, in map heights: how far a handed road may lie from its line. */
export function roadReach(held: Pick<InheritedGeography, 'anchors' | 'transform'>): number {
	const relief = held.anchors.find(anchor => anchor.ref.type === 'elevation')?.geometry, cells = relief?.shape === 'field' ? relief.samples.length : 0; return Math.min(.25, Math.sqrt(held.transform.childKm[0] / held.transform.childKm[1] / Math.max(1, cells)));
}
/** A road of the child between the two ends of a handed one, near enough to it all the way. */
function roadBeside(doc: MapDocument, graph: RouteGraph, anchor: InheritedAnchor, sourceMapId: string, edges: readonly RouteEdge[], /** The road began on this map, whose own ends may lie a little beside. */ own: boolean): boolean {
	const held = doc.generator.v2!.inherited!, g = anchor.geometry; if (g.shape !== 'line') return false; const aspect = held.transform.childKm[0] / held.transform.childKm[1], reach = roadReach(held) * 1.25;
	const beside = (p: MapPoint) => g.points.some((b, k) => { if (!k) return false; const a = g.points[k - 1]!, dx = (b[0] - a[0]) * aspect, dy = b[1] - a[1], d = dx * dx + dy * dy, t = d ? Math.max(0, Math.min(1, ((p[0] - a[0]) * aspect * dx + (p[1] - a[1]) * dy) / d)) : 0; return Math.hypot((p[0] - a[0]) * aspect - t * dx, p[1] - a[1] - t * dy) <= reach; });
	const near = edges.filter(e => e.points.every((p, k) => beside(p) && (!k || beside([(p[0] + e.points[k - 1]![0]) / 2, (p[1] + e.points[k - 1]![1]) / 2])))), used = new Set(near.flatMap(e => [e.from, e.to]));
	const end = (p: MapPoint, id: unknown) => { const nodes = graph.nodes.filter(n => used.has(n.id)), away = (n: { point: MapPoint }) => Math.hypot((n.point[0] - p[0]) * aspect, n.point[1] - p[1]), exact = nodes.find(n => n.point.every((v, k) => Math.abs(v - p[k]!) < 2e-9)) ?? nodes.find(n => n.lineage?.mapId === sourceMapId && n.lineage.crossingId === id); if (exact || !own) return exact;
		return nodes.filter(n => away(n) <= reach).sort((a, b) => away(a) - away(b))[0]; };
	const from = end(g.points[0]!, anchor.attributes?.from), to = end(g.points[g.points.length - 1]!, anchor.attributes?.to); if (!from || !to) return false;
	const reached = new Set([from.id]), queue = [from.id]; for (let k = 0; k < queue.length; k++) for (const e of near) { const next = e.from === queue[k] ? e.to : e.to === queue[k] ? e.from : undefined; if (next && !reached.has(next)) { reached.add(next); queue.push(next); } }
	return reached.has(to.id);
}
const RANK = ['primary', 'secondary', 'trail'];
/** Whether a shared physical corridor is present as a connected walk after junction splitting.
 * Uses accepted graph geometry; a line may be split or share a local protected stretch. */
export function routeAnchorPresent(doc: MapDocument, anchor: InheritedAnchor, sourceMapId: string, ownGeometry = false, /** To the last digit, also under contract 2. */ exact = false): boolean {
    const graph = doc.layers.find(l => l.kind === 'routes')?.routes;
    if (!graph)
        return false;
    const g = anchor.geometry;
    const on = (p: MapPoint, a: MapPoint, b: MapPoint) => { const dx = b[0] - a[0], dy = b[1] - a[1], d = dx * dx + dy * dy, t = d ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / d)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) < 2e-9; };
    const loose = !exact && looseRoads(doc, sourceMapId), eligible = graph.edges.filter(e => !ownGeometry || e.class === 'primary' && (e.lineage?.mapId !== sourceMapId || e.origin === 'authored') && (!e.terrainException || loose && !!e.lineage));
    // A road that began here comes back beside itself, and keeps its own place.
    if (loose && g.shape === 'point' && (ownGeometry || anchor.attributes?.sourceMapId === doc.mapId)) {
        const held = doc.generator.v2!.inherited!, aspect = held.transform.childKm[0] / held.transform.childKm[1], reach = roadReach(held) * 1.25, near = (a: MapPoint, b: MapPoint) => { const dx = (b[0] - a[0]) * aspect, dy = b[1] - a[1], d = dx * dx + dy * dy, t = d ? Math.max(0, Math.min(1, ((g.point[0] - a[0]) * aspect * dx + (g.point[1] - a[1]) * dy) / d)) : 0; return Math.hypot((g.point[0] - a[0]) * aspect - t * dx, g.point[1] - a[1] - t * dy) <= reach; };
        if (ownGeometry) return eligible.some(e => e.points.some((b, i) => i > 0 && near(e.points[i - 1]!, b)));
        const node = graph.nodes.find(n => anchor.attributes?.sourceNodeId ? n.id === anchor.attributes.sourceNodeId : n.lineage?.crossingId === anchor.ref.id && n.lineage.mapId === sourceMapId);
        return !!node && near(node.point, node.point) && node.lineage?.hash === anchor.ref.hash && (anchor.attributes?.pending === 'true' || graph.edges.some(e => e.from === node.id || e.to === node.id)) && !graph.connections.some(c => c.policy === 'required' && !c.edgeIds.length && (c.from === node.id || c.to === node.id));
    }
    if (loose && g.shape === 'line') { const asked = String(anchor.attributes?.class); return roadBeside(doc, graph, anchor, sourceMapId, eligible.filter(e => asked === 'primary' ? e.class === 'primary' : anchor.attributes?.handed ? RANK.indexOf(e.class) <= RANK.indexOf(asked) : asked === 'trail' || e.class !== 'trail'), ownGeometry || anchor.attributes?.sourceMapId === doc.mapId); }
    if (g.shape === 'point') {
        if (ownGeometry)
            return eligible.some(e => e.points.some((b, i) => i > 0 && on(g.point, e.points[i - 1]!, b)));
        const local = anchor.attributes?.sourceMapId === doc.mapId ? String(anchor.attributes.sourceNodeId ?? '') : undefined;
        const node = graph.nodes.find(n => local ? n.id === local : n.lineage?.crossingId === anchor.ref.id && n.lineage.mapId === sourceMapId);
        return !!node && node.point.every((v, k) => Math.abs(v - g.point[k]!) < 2e-9) && node.lineage?.hash === anchor.ref.hash
            && (anchor.attributes?.pending === 'true' || graph.edges.some(e => e.from === node.id || e.to === node.id))
            && !graph.connections.some(c => c.policy === 'required' && !c.edgeIds.length && (c.from === node.id || c.to === node.id));
    }
    if (g.shape !== 'line')
        return false;
    const along = (p: MapPoint) => g.points.some((b, i) => i > 0 && on(p, g.points[i - 1]!, b));
    const from = graph.nodes.find(n => n.point.every((v, k) => Math.abs(v - g.points[0]![k]!) < 2e-9)), to = graph.nodes.find(n => n.point.every((v, k) => Math.abs(v - g.points[g.points.length - 1]![k]!) < 2e-9));
    if (!from || !to)
        return false;
    const edges = eligible.filter(e => (anchor.attributes?.handed ? e.class === anchor.attributes.class : anchor.attributes?.class === 'primary' ? e.class === 'primary' : e.class !== 'trail') && e.points.every(along) && e.points.slice(1).every((b, i) => along([(b[0] + e.points[i]![0]) / 2, (b[1] + e.points[i]![1]) / 2])));
    const nodes = new Map(graph.nodes.map(n => [n.id, n]));
    const aligned = (a: MapPoint, b: MapPoint) => a.every((v, k) => Math.abs(v - b[k]!) < 2e-9);
    const reached = new Set([from.id]), queue = [from.id];
    for (let i = 0; i < queue.length; i++) {
        const at = nodes.get(queue[i]!)!;
        for (const e of edges) {
            // Course comparison uses the same physical tolerance as transformed endpoints.
            // A sub-tolerance contact cannot turn a present Primary course into review.
            const other = aligned(nodes.get(e.from)!.point, at.point) ? e.to : aligned(nodes.get(e.to)!.point, at.point) ? e.from : undefined;
            if (other && !reached.has(other)) {
                reached.add(other);
                queue.push(other);
            }
        }
    }
    return queue.some(id => aligned(nodes.get(id)!.point, to.point));
}
export type ContinuityReason = 'child-missing' | 'child-not-v2' | 'child-revision' | 'child-inheritance' | 'transform-mismatch' | 'footprint-missing' | 'footprint-changed' | 'outline-changed' | 'feature-missing' | 'feature-changed' | 'feature-added' | 'projection-changed';
export interface ContinuityStatus { state: 'none' | 'detached' | 'current' | 'review'; reasons: { reason: ContinuityReason; refId?: string; /** What the reason concerns, where that is not the ground: such a review is settled without generating the child again. */ scope?: 'routes' | 'places' }[];
	/** The child is anchored on a point of its parent (a City map): its frame follows that point, so it has no border to fit and nothing to propagate. */ anchored?: true;
	/** The parent hands this child all its roads (`handsItsRoads`), so a change of them is simply taken from it. */ allRoads?: true; }
export const routeReviewOnly = (status: ContinuityStatus): boolean => status.state === 'review' && status.reasons.length > 0 && status.reasons.every(r => r.scope === 'routes');
/** Only places or natural areas of the parent changed. */
export const placeReviewOnly = (status: ContinuityStatus): boolean => status.state === 'review' && status.reasons.length > 0 && status.reasons.every(r => r.scope === 'places');
/** The two maps agree on their ground: at most their shared roads or places need review. */
export const groundAgrees = (status: ContinuityStatus): boolean => status.state === 'current' || status.state === 'review' && status.reasons.length > 0 && status.reasons.every(r => r.scope);
/** Only the depth of the parent's sea changed, or was never handed down: a sync redraws the water of the child and gives a locked seed the ground it has. */
export const seaReviewOnly = (status: ContinuityStatus): boolean => status.state === 'review' && status.reasons.length > 0 && status.reasons.every(r => /^sea-(?:shallow|open|deep)$/u.test(r.refId ?? ''));
/** Whether Sync from parent has places to take and leaves the ground as it is. */
export const takesPlaces = (status: ContinuityStatus): boolean => groundAgrees(status) && status.reasons.some(r => r.scope === 'places');
/** Whether a binding's linked geography still holds, derived from the accepted documents and written nowhere. A map
 * revision alone never makes a link stale: only the footprint, the physical extents the transform was made for, the
 * child's inherited copy and the inherited features do, so local detail edits on either map leave it current. Without
 * `anchors` a feature is compared by the revision of its source layer, which is conservative; with the currently
 * extracted anchors it is compared by content, and a feature the parent has gained since is reported too. */
export function compareContinuity(parent: MapDocument, objectId: string, child: MapDocument | null, anchors?: readonly HandedRef[]): ContinuityStatus {
	const binding = parent.childMaps.find(item => item.objectId === objectId), c = binding?.continuity;
	if (!binding || !c) return { state: 'none', reasons: [] };
	if (c.mode === 'detached') return { state: 'detached', reasons: [] };
	const scoped = (type: string) => isRouteAnchor(type) ? { scope: 'routes' as const } : contractOf(c) >= 2 && isPlaceAnchor(type) ? { scope: 'places' as const } : {};
	const reasons: ContinuityStatus['reasons'] = [], bound = child?.mapId === binding.childMapId ? child : null, childKm = bound ? mapExtent(bound) : null;
	if (!bound) reasons.push({ reason: 'child-missing' });
	else if (!childKm) reasons.push({ reason: 'child-not-v2' });
	else {
		if (bound.revision < c.childMapRevision) reasons.push({ reason: 'child-revision' });
		// The child generates from its own inherited copy; a copy that is not this record's is another geography.
		const held = bound.generator.v2?.inherited, refs = (list: readonly ContinuityFeatureRef[]) => JSON.stringify(list.map(ref => [ref.id, ref.hash]));
		if (!held || held.parentMapId !== parent.mapId || held.parentObjectId !== objectId || held.continuityRevision !== c.continuityRevision || held.contract !== c.contract || held.footprintHash !== c.footprintHash || held.outlineHash !== c.outlineHash
			|| JSON.stringify(held.transform) !== JSON.stringify(c.transform) || refs(held.anchors.map(anchor => anchor.ref)) !== refs(c.inheritedFeatureRefs)) reasons.push({ reason: 'child-inheritance' });
		for (const anchor of held?.anchors ?? []) if (anchor.objectId && anchor.geometry.shape === 'point') {
			const own = bound.objects.find(o => o.id === anchor.objectId)?.geometry;
			if (own?.type !== 'point' || own.point.some((v, k) => Math.abs(v - (anchor.geometry as { shape: 'point'; point: MapPoint }).point[k]!) > 2e-9)) reasons.push({ reason: own ? 'feature-changed' : 'feature-missing', refId: anchor.ref.id, ...scoped(anchor.ref.type) });
		}
  for(const anchor of held?.anchors??[]) if(isRouteAnchor(anchor.ref.type) && bound.layers.length && !routeAnchorPresent(bound,anchor,parent.mapId))
   reasons.push({reason:'feature-changed',refId:anchor.ref.id,scope:'routes'});
	}
	if (!sameKm(c.transform.parentKm, linkExtent(parent, c.transform)) || childKm && !sameKm(c.transform.childKm, childKm)) reasons.push({ reason: 'transform-mismatch' });
	const footprint = linkFootprint(parent, objectId, c.transform);
	if (!footprint) reasons.push({ reason: 'footprint-missing' });
	else if (footprintHash(footprint) !== c.footprintHash) reasons.push({ reason: 'footprint-changed' });
	else if (contractOf(c) >= 2 && bordered(parent, objectId)) {
		// An outline that cannot be made now is not the accepted one.
		const now = acceptedOutlineHash(parent, objectId); if (!now || now !== c.outlineHash) reasons.push({ reason: 'outline-changed' });
	}
	for (const ref of c.inheritedFeatureRefs) {
		if (anchors) { const now = anchors.find(anchor => anchor.ref.id === ref.id); if (!now || now.ref.hash !== ref.hash) reasons.push({ reason: now ? 'feature-changed' : 'feature-missing', refId: ref.id, ...scoped(ref.type) }); continue; }
		// Any edit of an area bumps the layer natural areas are read from. Without a reading of them that says nothing of these.
		const source = ref.source.mapId === parent.mapId ? parent : bound; if (!source || isNaturalArea(ref.type)) continue;
		const layer = source.layers.find(l => l.id === ref.source.layerId);
		if (!layer || layer.revision !== ref.source.revision) reasons.push({ reason: layer ? 'feature-changed' : 'feature-missing', refId: ref.id, ...scoped(ref.type) });
	}
	for (const anchor of anchors ?? []) if (!c.inheritedFeatureRefs.some(ref => ref.id === anchor.ref.id)) reasons.push({ reason: 'feature-added', refId: anchor.ref.id, ...scoped(anchor.type) });
	// Where the parent has mountains is read from its heights: changed heights are the one cause, not every crest that moved with them.
	const crests = new Set(reasons.some(item => item.refId === 'elevation') ? [...c.inheritedFeatureRefs, ...(anchors ?? []).map(anchor => anchor.ref)].filter(ref => isMountainAnchor(ref.type)).map(ref => ref.id) : []);
	// So with the rivers a parent does not draw, when those it draws changed.
	const every = new Map([...c.inheritedFeatureRefs, ...(anchors ?? []).map(anchor => anchor.ref)].map(ref => [ref.id, ref.type] as const)); if (reasons.some(item => item.refId && every.get(item.refId) === 'river')) for (const [id, type] of every) if (isUndrawnRiver(type)) crests.add(id);
	// And with the depth of its sea, which follows from its coast. A child that existed first is never redrawn from its parent: it is handed those depths with its parent's next regeneration, and owes none until then.
	if (bound?.generator.v2?.inherited?.first || reasons.some(item => item.refId === 'coast')) for (const [id, type] of every) if (isSeaDepth(type)) crests.add(id);
	const left = crests.size ? reasons.filter(item => !item.refId || !crests.has(item.refId)) : reasons;
	return { state: left.length ? 'review' : 'current', reasons: left, ...(!areaFootprint(parent, objectId) && cityPoint(parent, objectId) ? { anchored: true as const } : {}) };
}
/** Object IDs whose linked geography an edit would drop without a detach: the binding is gone, names another child or
 * lost its record. For guards around ordinary saves; an explicit detach is not a break, nor is a place that the parent no longer has in that area (contract 2). */
export function continuityBreaks(before: MapDocument, after: MapDocument): string[] {
	return before.childMaps.filter(binding => binding.continuity?.mode === 'linked').filter(binding => {
		const next = after.childMaps.find(item => item.objectId === binding.objectId);
		if (!next || next.childMapId !== binding.childMapId || !next.continuity) return true; if (next.continuity.mode !== 'linked') return false;
		const lost = binding.continuity!.inheritedFeatureRefs.filter(ref => ref.type === 'location' && ref.shape === 'point' && !next.continuity!.inheritedFeatureRefs.some(r => r.id === ref.id && r.source.featureId === ref.source.featureId)); if (!lost.length || contractOf(next.continuity) < 2) return lost.length > 0;
		const outline = acceptedOutline(after, binding.objectId)?.polygons; return lost.some(ref => { const g = after.objects.find(object => object.id === ref.source.featureId)?.geometry; return !outline || g?.type === 'point' && holdsPoint(outline, g.point); });
	}).map(binding => binding.objectId);
}
