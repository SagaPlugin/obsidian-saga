import { atlasAreaKm2, atlasFromMercator, atlasLengthKm, atlasMercator, atlasRouteCurrent, atlasSamePlace, type AtlasDocument, type AtlasPoint } from './maps-atlas-model';
import { CheckpointRouteReader, checkpointStamp, type CheckpointAttachment, type CheckpointEdge, type CheckpointNetwork } from '../routes/maps-checkpoint-travel';
import type { MapPoint, MapOwner } from '../maps-model';
import { geometryMarker, type SpatialLocation, type SpatialPosition } from '../rendering/maps-projection';
import type { JourneyPath } from '../timeline/maps-timeline-journeys';
import type { TimelineRef } from '../../timeline/timeline-view-model';
import type { TravelAssignment, TravelCheckpoint } from '../../timeline/timeline-travel';

/** Timeline over the Atlas: the existing chronology, overlay and checkpoint routing, reading geographic Locations and saved routes.
 * What they draw on is a normalized plane, here a square of Web Mercator fitted to this Atlas's own data. SVG coordinates are 32-bit, so a
 * plane of the whole world would visibly shift markers at street zoom. Nothing stored depends on the frame, because it moves as data grows. */
export interface AtlasPlaneFrame { x: number; y: number; side: number; }
export interface AtlasJourneyMap {
	source: 'atlas-journeys'; mapId: string; owner: MapOwner; scale?: undefined;
	/** What the overlay reads of any map: which note a position belongs to. */
	objects: readonly { id: string; lorePath: string }[];
	document: AtlasDocument; frame: AtlasPlaneFrame;
}
export const isAtlasJourneyMap = (document: object | null | undefined): document is AtlasJourneyMap => !!document && 'source' in document && document.source === 'atlas-journeys';
/** Earth's circumference: the size of the Mercator square in kilometres at the equator. Only ever a drawing and search metric, never a shown distance. */
const WORLD_KM = 40075.017;
const MIN_FRAME_SIDE = 1e-4;

export function atlasPlaneFrame(document: AtlasDocument): AtlasPlaneFrame {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	const see = (point: readonly [number, number]) => { const [x, y] = atlasMercator(point); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
	for (const location of document.locations) if (location.focus) see(location.focus.center);
	for (const route of document.routes ?? []) route.points.forEach(see);
	for (const area of document.areas ?? []) for (const polygon of area.polygons) polygon.outer.forEach(see);
	if (x0 === Infinity) return { x: 0, y: 0, side: 1 };
	const side = Math.max(x1 - x0, y1 - y0, MIN_FRAME_SIDE) * 1.2;
	return { x: (x0 + x1) / 2 - side / 2, y: (y0 + y1) / 2 - side / 2, side };
}
export function atlasJourneyMap(document: AtlasDocument): AtlasJourneyMap {
	return { source: 'atlas-journeys', mapId: document.mapId, owner: document.owner, objects: document.locations.map(({ id, lorePath }) => ({ id, lorePath })), document, frame: atlasPlaneFrame(document) };
}
export const atlasToPlane = (frame: AtlasPlaneFrame, point: readonly [number, number]): MapPoint => { const [x, y] = atlasMercator(point); return [(x - frame.x) / frame.side, (y - frame.y) / frame.side]; };
export const atlasFromPlane = (frame: AtlasPlaneFrame, [x, y]: readonly [number, number]): AtlasPoint => atlasFromMercator([x * frame.side + frame.x, y * frame.side + frame.y]);

/** Only a Location placed on the Atlas has an exact position. One with no place of its own may be known to lie within an ancestor's drawn outline,
 * which is approximate and says so. A parent's pin says nothing about where a child is, so it gives no position. */
export function projectAtlasLocation(location: TimelineRef, map: AtlasJourneyMap, locations: ReadonlyMap<string, SpatialLocation>): SpatialPosition {
	const path = location.path, semantic = path ? locations.get(path) : undefined;
	if (!path || !semantic?.valid) return { status: 'repair', reason: semantic?.reason ?? 'Location Lore is missing, outside its owner scope, or has an unresolved semantic type.' };
	const own = map.document.locations.find(item => item.lorePath === path);
	if (own?.focus) return { status: 'resolved', point: atlasToPlane(map.frame, own.focus.center), objectId: own.id, reason: 'Placed on the atlas.' };
	const seen = new Set<string>([path]);
	for (let parent = semantic.parent; parent && !seen.has(parent); parent = locations.get(parent)?.parent ?? null) {
		seen.add(parent);
		const holder = map.document.locations.find(item => item.lorePath === parent), area = holder && map.document.areas?.find(item => item.location === holder.id);
		if (!holder || !area) continue;
		const plane = area.polygons.map(polygon => ({ outer: polygon.outer.map(point => atlasToPlane(map.frame, point)), holes: polygon.holes.map(hole => hole.map(point => atlasToPlane(map.frame, point))) })), point = geometryMarker({ type: 'multipolygon', polygons: plane });
		if (point) return { status: 'resolved', point, objectId: holder.id, area: true, hierarchical: true, reason: `Known only to be within ${location.name === parent ? 'its parent' : parent.replace(/\.md$/u, '').split('/').pop() ?? parent}, about ${Math.round(atlasAreaKm2(area.polygons)).toLocaleString()} km². The marker is approximate.` };
	}
	return own ? { status: 'unplaced', objectId: own.id, reason: 'This Location is on the atlas but has no position yet.' } : { status: 'outside', reason: 'This Location has no place on the atlas.' };
}

/** A stable, ID-safe name for a place, independent of the frame and of any other route. */
const placeId = ([lng, lat]: AtlasPoint) => `n${lng}_${lat}`.replace(/-/gu, 'm').replace(/\./gu, 'd');
const placeKey = ([lng, lat]: AtlasPoint) => `${lng},${lat}`;
/** Routes split only where they meet something, so a long road course is one reference rather than hundreds. Shared exact vertices join; crossings don't. */
function atlasNetwork(map: AtlasJourneyMap, extent: number): CheckpointNetwork {
	const routes = (map.document.routes ?? []).filter(route => atlasRouteCurrent(map.document, route)).sort((a, b) => a.id.localeCompare(b.id));
	const uses = new Map<string, number>(), stops = new Set(map.document.locations.flatMap(item => item.focus ? [placeKey(item.focus.center)] : []));
	for (const route of routes) for (const point of route.points) uses.set(placeKey(point), (uses.get(placeKey(point)) ?? 0) + 1);
	const nodes = new Map<string, MapPoint>(), edges = new Map<string, CheckpointEdge>();
	const plane = (point: AtlasPoint) => atlasToPlane(map.frame, point), node = (point: AtlasPoint) => { const id = placeId(point); nodes.set(id, plane(point)); return id; };
	const metric = (points: readonly MapPoint[]) => points.reduce((sum, point, i) => i ? sum + Math.hypot(point[0] - points[i - 1]![0], point[1] - points[i - 1]![1]) * extent : 0, 0);
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const route of routes) {
		const cuts = route.points.flatMap((point, i) => !i || i === route.points.length - 1 || (uses.get(placeKey(point)) ?? 0) > 1 || stops.has(placeKey(point)) ? [i] : []);
		for (let c = 1; c < cuts.length; c++) {
			let from = cuts[c - 1]!; const to = cuts[c]!;
			// A closed loop has one node at both ends, and a reference can't run from a node to itself, so it gets a second.
			const middle = placeKey(route.points[from]!) === placeKey(route.points[to]!) && to - from > 1 ? from + Math.floor((to - from) / 2) : -1;
			for (const end of middle >= 0 ? [middle, to] : [to]) {
				const stretch = route.points.slice(from, end + 1), points = stretch.map(plane), id = `${route.id}-e${from}`;
				for (const point of points) { x0 = Math.min(x0, point[0]); y0 = Math.min(y0, point[1]); x1 = Math.max(x1, point[0]); y1 = Math.max(y1, point[1]); }
				edges.set(id, { id, from: node(stretch[0]!), to: node(stretch.at(-1)!), points, lengthKm: metric(points), class: route.class, hash: checkpointStamp([route.class, stretch]) });
				from = end;
			}
		}
	}
	const metres = Math.max((x1 - x0) * extent * 1000, (y1 - y0) * extent * 1000, 1);
	// The graph stamp names only this Atlas. Each reference proves its own stretch of road, so adding an unrelated route invalidates nothing.
	return { nodes, edges, identity: checkpointStamp(['atlas', map.owner, map.mapId]), gridMetres: Math.max(metres / 128, 50), snapMetres: Math.min(Math.max(metres * .015, 200), 5000), detourKm: metres / 100000 };
}
export class AtlasRouteReader extends CheckpointRouteReader<AtlasJourneyMap> {
	constructor(map: AtlasJourneyMap) { const extent = map.frame.side * WORLD_KM; super(map, atlasNetwork(map, extent), { widthKm: extent, heightKm: extent }); }
	protected endpoint(position: SpatialPosition): CheckpointAttachment[] {
		const location = this.document.document.locations.find(item => item.id === position.objectId);
		if (position.status !== 'resolved' || !position.point || position.area || position.hierarchical || !location?.focus) return [];
		return this.attach(position.point, this.snapLimitMetres, false);
	}
	at(edge: CheckpointEdge, fraction: number): MapPoint { return fraction === 0 ? [...edge.points[0]!] : fraction === 1 ? [...edge.points.at(-1)!] : super.at(edge, fraction); }
	/** A saved checkpoint's plane position is from whatever frame the Atlas had then. Its road, stamp and fraction are what it means. */
	checkpointError(point: TravelCheckpoint): string { const edge = this.edges.get(point.edgeId); return !edge || point.hash !== edge.hash ? 'Checkpoint road changed or disappeared. Move or remove this checkpoint explicitly.' : ''; }
	currentCheckpoint(point: TravelCheckpoint): TravelCheckpoint { const edge = this.edges.get(point.edgeId); return edge ? { ...point, point: this.at(edge, point.fraction) } : point; }
	suggestions(from: SpatialPosition, to: SpatialPosition, checkpoints: readonly TravelCheckpoint[] = []) { return super.suggestions(from, to, checkpoints.map(point => this.currentCheckpoint(point))); }
	walk(from: SpatialPosition, to: SpatialPosition, refs: Parameters<CheckpointRouteReader<AtlasJourneyMap>['walk']>[2], checkpoints: readonly TravelCheckpoint[] = []): JourneyPath { return super.walk(from, to, refs, checkpoints.map(point => this.currentCheckpoint(point))); }
	/** By where the Location really is, so a growing frame doesn't read as a moved pin. */
	endpointStamp(from: SpatialPosition, to: SpatialPosition): string {
		const place = (position: SpatialPosition) => [position.status, position.objectId, this.document.document.locations.find(item => item.id === position.objectId)?.focus?.center ?? null, !!position.area, !!position.hierarchical];
		return checkpointStamp([place(from), place(to)]);
	}
	protected present(path: JourneyPath): JourneyPath {
		const metric = path.lengthKm!, { lengthKm: _metric, ...rest } = path, frame = this.document.frame;
		return { ...rest, drawingLength: metric * 1000, lengthKm: atlasLengthKm(path.points.map(point => atlasFromPlane(frame, point))), reason: 'Along saved atlas routes. Distance is a great-circle estimate along the route.' };
	}
}
const unresolved = (reason: string, review = false): JourneyPath => ({ status: review ? 'needs-review' : 'no-known-route', reason, points: [], edges: [] });
/** The Atlas's side of what Timeline asks a map for. Routes come only from saved Atlas routes: nothing here asks any service, and playback never does. */
export class AtlasJourneyReader {
	readonly imageAvailable = true;
	readonly settlement = null;
	readonly edges = new Map<string, CheckpointEdge>();
	private routes: AtlasRouteReader | null = null;
	constructor(readonly document: AtlasJourneyMap) {}
	get checkpoint(): AtlasRouteReader { return this.routes ??= new AtlasRouteReader(this.document); }
	get checkpointGeometry(): AtlasRouteReader | undefined { return this.routes ?? undefined; }
	get drawingMetric(): { widthKm: number; heightKm: number } { const extent = this.document.frame.side * WORLD_KM; return { widthKm: extent, heightKm: extent }; }
	private direct(from: SpatialPosition, to: SpatialPosition, reason: string): JourneyPath {
		if (!from.point || !to.point || from.status !== 'resolved' || to.status !== 'resolved') return unresolved(reason);
		const frame = this.document.frame, approximate = from.area || to.area || from.hierarchical || to.hierarchical;
		return { status: 'direct-unrouted', points: [from.point, to.point], edges: [], lengthKm: atlasLengthKm([atlasFromPlane(frame, from.point), atlasFromPlane(frame, to.point)]), reason: `Direct/unrouted. ${reason}${approximate ? ' An end is known only within an area, so this is approximate.' : ''}` };
	}
	automatic(from: SpatialPosition, to: SpatialPosition): JourneyPath {
		try { return this.checkpoint.suggestions(from, to)[0] ?? this.direct(from, to, 'No connected saved route reaches both Locations.'); }
		catch (error) { return this.direct(from, to, error instanceof Error ? error.message : 'Route search is unavailable.'); }
	}
	assigned(from: SpatialPosition, to: SpatialPosition, assignment: TravelAssignment): JourneyPath {
		return assignment.version === 6 ? this.checkpoint.assigned(from, to, assignment) : unresolved('Needs review: this route was assigned on another kind of map.', true);
	}
}
/** The two ends of a journey as Locations placed on the Atlas, if both exactly are. Asking for a road needs real places, not an area's marker. */
export function atlasJourneyPlaces(map: AtlasJourneyMap, from: SpatialPosition, to: SpatialPosition): [AtlasPoint, AtlasPoint] | null {
	const place = (position: SpatialPosition) => position.status === 'resolved' && !position.area && !position.hierarchical ? map.document.locations.find(item => item.id === position.objectId)?.focus?.center : undefined;
	const a = place(from), b = place(to);
	return a && b && !atlasSamePlace(a, b) ? [[...a], [...b]] : null;
}
