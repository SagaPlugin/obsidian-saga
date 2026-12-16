import { worldAtlas } from '../landscape/maps-v2-recipe';
import { ImageRouteReader } from '../image/maps-image-routes';
import type { MapPoint } from '../maps-model';
import { beatAt, confirmedOrder, type CharacterHistory, type MapsAnchor, type MapsBeat } from './maps-chronology';
import { type ProjectedTravel, type SpatialPosition } from '../rendering/maps-projection';
import { routeGroundCurrent, routeIssueReader, routeLength, routesLayer, routesSupported, samePoint, type RouteEdge } from '../routes/maps-routes';
import { routeGeometryOnGround, routeGround, type RouteGround } from '../routes/maps-route-terrain';
import { distanceProvider } from '../landscape/maps-v2-recipe';
import { worldDistanceKm } from '../landscape/maps-world-projection';
import { hash, Heap } from '../maps-primitives';
import { readTravelAssignments, travelReference, type TravelAssignment, type TravelEdgeRef } from '../../timeline/timeline-travel';
import type { TimelineEventItem, TimelineMode, TimelineRef } from '../../timeline/timeline-view-model';
import { settlementTravelReader, type SettlementTravelReader } from '../routes/maps-settlement-travel';
import { LandscapeCheckpointReader } from '../routes/maps-landscape-travel';
import type { CheckpointRouteReader } from '../routes/maps-checkpoint-travel';
import { isImageMap, type MapRecord } from '../image/maps-image-model';
import type { AtlasJourneyMap } from '../atlas/maps-atlas-journeys';
import { assignedImageJourney } from '../image/maps-image-travel';
import { imagePathLength } from '../image/maps-image-calibration';
import type { LandscapeTravelAssignment } from '../../timeline/timeline-travel';

export interface JourneyPath {
	status: 'routed' | 'direct-unrouted' | 'no-known-route' | 'needs-review'; reason: string;
	points: MapPoint[]; lengthKm?: number; edges: TravelEdgeRef[];
	/** Presentation distance in the image pixel plane, never physical kilometres. */
	drawingLength?: number;
}
export interface TimelineJourney extends JourneyPath {
	key: string; character: TimelineRef; source: TimelineEventItem; destination: TimelineEventItem;
	from: SpatialPosition; to: SpatialPosition; lastConfirmed: boolean; manual: boolean;
	/** Equal-Location confirmation groups support automatic travel but cannot name one consecutive authored Event pair. */
	sourceEvents: TimelineEventItem[]; destinationEvents: TimelineEventItem[]; assignable: boolean;
	assignment?: TravelAssignment;
}
export const travelEdgeStamp = (edge: RouteEdge): string => hash(JSON.stringify([edge.from, edge.to, edge.points, edge.lengthKm])).toString(16).padStart(8, '0');
const unresolved = (reason: string, review = false): JourneyPath => ({ status: review ? 'needs-review' : 'no-known-route', reason, points: [], edges: [] });
interface Endpoint { node: string; points: MapPoint[]; km: number; }

/** What Timeline reads of a map's roads, whichever kind of map it is. */
export interface JourneyRouteReader {
	readonly document: MapRecord | AtlasJourneyMap;
	readonly imageAvailable: boolean;
	readonly settlement: { edges: ReadonlyMap<string, Pick<RouteEdge, 'from' | 'to' | 'points'>> } | null;
	readonly edges: ReadonlyMap<string, Pick<RouteEdge, 'from' | 'to' | 'points'>>;
	readonly checkpoint: CheckpointRouteReader<MapRecord | AtlasJourneyMap> | null;
	readonly checkpointGeometry: CheckpointRouteReader<MapRecord | AtlasJourneyMap> | undefined;
	readonly drawingMetric: { widthKm: number; heightKm: number } | undefined;
	automatic(from: SpatialPosition, to: SpatialPosition): JourneyPath;
	assigned(from: SpatialPosition, to: SpatialPosition, assignment: TravelAssignment): JourneyPath;
}
/** What deriving journeys needs of a reader: the map's identity, for authored routes, and its two answers. */
export type JourneyReading = Pick<JourneyRouteReader, 'automatic' | 'assigned'> & { readonly document: { readonly mapId: string } };
/** A disposable reader of one accepted open-map graph, not a second spatial/network authority.
 * Its bounded pair cache dies with the snapshot/source. No terrain search or network mutation. */
export class TimelineRouteReader implements JourneyRouteReader {
	readonly settlement: SettlementTravelReader | null;
	readonly settlementError: string;
	readonly graph;
	private readonly nodes;
	readonly edges: ReadonlyMap<string, RouteEdge>;
	private readonly adjacency = new Map<string, RouteEdge[]>();
	private readonly nodeOrder;
	private readonly nodeIndex;
	private readonly issue;
	private readonly cache = new Map<string, JourneyPath>();
	private ground: RouteGround | null | undefined;
	searches = 0;
	private imageRoutes: ImageRouteReader | undefined;
	private landscapeCheckpoint: LandscapeCheckpointReader | null | undefined;
	get checkpoint(): CheckpointRouteReader<MapRecord> | null {
		if (isImageMap(this.document)) return this.imageRoutes ??= new ImageRouteReader(this.document,this.imageAvailable);
		if (this.settlement) return this.settlement;
		if (this.landscapeCheckpoint === undefined) {
			try { this.landscapeCheckpoint = this.graph ? new LandscapeCheckpointReader(this.document, position => this.endpoints(position)) : null; }
			catch { this.landscapeCheckpoint = null; }
		}
		return this.landscapeCheckpoint;
	}
	/** Painting never initializes a routing adapter merely to draw old R6 courses. */
	get checkpointGeometry(): CheckpointRouteReader<MapRecord> | undefined { return this.imageRoutes ?? this.settlement ?? this.landscapeCheckpoint ?? undefined; }
	constructor(readonly document: MapRecord, readonly imageAvailable = true) {
		let settlement: SettlementTravelReader | null = null, error = '';
		if (!isImageMap(document) && document.scale === 'city') { try { settlement = settlementTravelReader(document); } catch (e) { error = e instanceof Error ? e.message : 'Settlement street access is unavailable.'; } }
		this.settlement = settlement; this.settlementError = error;
		this.graph = !isImageMap(document) && routesSupported(document) ? routesLayer(document)?.routes : undefined;
		this.nodes = new Map(this.graph?.nodes.map(n => [n.id, n]) ?? []);
		this.nodeOrder = [...this.nodes.keys()].sort(); this.nodeIndex = new Map(this.nodeOrder.map((id, i) => [id, i]));
		this.edges = new Map(this.graph?.edges.map(e => [e.id, e]) ?? []);
		this.issue = !isImageMap(document) ? routeIssueReader(document) : () => [];
		for (const edge of [...this.edges.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
			for (const id of [edge.from, edge.to]) { const bucket = this.adjacency.get(id) ?? []; bucket.push(edge); this.adjacency.set(id, bucket); }
		}
	}
	private endpoints(position: SpatialPosition): Endpoint[] {
		if (isImageMap(this.document)) return [];
		const doc = this.document;
		if (position.status !== 'resolved' || !position.point || position.area || !this.graph) return [];
		const point = position.point;
		// A child Location may use its accepted parent-map City marker, never a
		// transformed interior coordinate or an area representative as an exact road stop.
		const object = this.document.objects.find(o => o.id === position.objectId);
		if (position.hierarchical && (!object || object.geometry?.type !== 'point' || !samePoint(object.geometry.point, point))) return [];
		if (object?.needsAttention) return [];
		const attached = this.graph.nodes.find(n => n.objectId === position.objectId && !!position.objectId);
		if (attached) return samePoint(attached.point, point) ? [{ node: attached.id, points: [point], km: 0 }] : [];
		// Do not turn a parent-area proxy or incompatible object placement into an exact road endpoint.
		if (object && (object.geometry?.type !== 'point' || !samePoint(object.geometry.point, point))) return [];
		const exact = this.graph.nodes.find(n => samePoint(n.point, point));
		if (exact) return [{ node: exact.id, points: [point], km: 0 }];
		if (this.ground === undefined) { try { this.ground = routeGround(doc); } catch { this.ground = null; } }
		const ground = this.ground; if (!ground) return [];
		const bound = Math.min(5, Math.min(ground.widthKm, ground.heightKm) * .02);
		return this.graph.nodes.map(n => ({ node: n.id, points: [point, n.point], km: routeLength(doc, [point, n.point]) }))
			.filter(n => n.km <= bound && (n.km === 0 || routeGeometryOnGround(ground, n.points)))
			.sort((a, b) => a.km - b.km || (a.node < b.node ? -1 : 1)).slice(0, 4);
	}
	private direct(from: SpatialPosition, to: SpatialPosition, reason: string): JourneyPath {
		if (!from.point || !to.point || from.status !== 'resolved' || to.status !== 'resolved') return unresolved(reason);
		if (isImageMap(this.document)) {
			const km = imagePathLength(this.document, [from.point, to.point], this.imageAvailable);
			return { status: 'direct-unrouted', points: [from.point, to.point], edges: [], ...(km === null ? {} : { lengthKm: km }), reason: `Direct/unrouted image segment. No road or authored path is known.${km === null ? ' Not calibrated or source unavailable.' : ' Distance is direct map-scale distance.'}` };
		}
		const extent = this.document.generator.v2?.recipe.extent;
		const lengthKm = extent ? worldAtlas(this.document) ? worldDistanceKm(extent, from.point, to.point)
			: distanceProvider({ type: 'planar', ...extent }).distance(from.point, to.point) : undefined;
		return { status: 'direct-unrouted', points: [from.point, to.point], edges: [], lengthKm,
			reason: `No known route. ${reason}${from.area || to.area || from.hierarchical || to.hierarchical ? ' Approximate/projected endpoint representatives; distance is approximate.' : ''}` };
	}
	automatic(from: SpatialPosition, to: SpatialPosition): JourneyPath {
		if (isImageMap(this.document) || this.document.scale === 'city') return this.find(from, to); // The shared settlement reader owns the bounded geometry cache.
		const key = JSON.stringify([from, to]), known = this.cache.get(key); if (known) return known;
		const result = this.find(from, to); if (this.cache.size >= 256) this.cache.delete(this.cache.keys().next().value!); this.cache.set(key, result); return result;
	}
	private find(from: SpatialPosition, to: SpatialPosition): JourneyPath {
		if (isImageMap(this.document)) { this.imageRoutes ??= new ImageRouteReader(this.document,this.imageAvailable); return this.imageRoutes.find(from,to,this.imageAvailable) ?? this.direct(from,to,'No connected current map route reaches both placed locations.'); }
		if (this.document.scale === 'city') {
			try { return this.settlement?.suggestions(from, to)[0] ?? this.direct(from, to, this.settlementError || 'No connected accepted settlement streets with exact Location access.'); }
			catch (e) { return this.direct(from, to, e instanceof Error ? e.message : 'Settlement route search is unavailable.'); }
		}
		if (!this.graph?.edges.length) return this.direct(from, to, 'The open map has no accepted road network.');
		if (!routeGroundCurrent(this.document)) return this.direct(from, to, 'The accepted ground is stale or unavailable; review the map.');
		const starts = this.endpoints(from), goals = this.endpoints(to);
		if (!starts.length || !goals.length) return this.direct(from, to, 'No supported exact endpoint or bounded land connector.');
		this.searches++;
		const ids = this.nodeOrder, index = this.nodeIndex, heap = new Heap();
		const distance = new Map<string, number>(), previous = new Map<string, { node: string; edge: RouteEdge }>();
		for (const start of starts) { distance.set(start.node, start.km); heap.push(start.km, index.get(start.node)!); }
		let best: { goal: Endpoint; km: number } | undefined, entry;
		while ((entry = heap.pop())) {
			const [km, i] = entry, at = ids[i]!; if (km !== distance.get(at)) continue;
			if (best && km > best.km) break;
			for (const goal of goals) if (goal.node === at && (!best || km + goal.km < best.km)) best = { goal, km: km + goal.km };
			for (const edge of this.adjacency.get(at) ?? []) {
				if (this.issue(edge).length) continue;
				const next = edge.from === at ? edge.to : edge.from, cost = km + edge.lengthKm;
				if (cost >= (distance.get(next) ?? Infinity)) continue;
				distance.set(next, cost); previous.set(next, { node: at, edge }); heap.push(cost, index.get(next)!);
			}
		}
		if (!best) return this.direct(from, to, 'Accepted roads are disconnected or need review.');
		const walk: TravelEdgeRef[] = []; let at = best.goal.node;
		while (previous.has(at)) { const step = previous.get(at)!; walk.unshift({ edgeId: step.edge.id, from: step.node, to: at, hash: travelEdgeStamp(step.edge) }); at = step.node; }
		// A connector-only shortcut is not a supported road path.
		if (!walk.length) return this.direct(from, to, 'No continuous accepted road path between these stops.');
		return this.walk(from, to, walk);
	}
	assigned(from: SpatialPosition, to: SpatialPosition, assignment: TravelAssignment): JourneyPath {
		if (isImageMap(this.document)) return assignment.version === 5 ? this.checkpoint!.assigned(from,to,assignment) : assignment.version === 4 ? assignedImageJourney(this.document, from, to, assignment, this.imageAvailable) : unresolved('Needs review: this generated-road assignment remains intact but cannot be replayed as an image path.', true);
		if (assignment.version === 6) return unresolved('Needs review: this route belongs to the atlas, not this map.', true);
		if (assignment.version === 4 || assignment.version === 5) return unresolved('Needs review: this authored image path requires its image source; it is not a generated road.', true);
		if (assignment.version === 2) return this.settlement?.assigned(from, to, assignment) ?? unresolved('Needs review: the accepted settlement graph is unavailable.', true);
		if (assignment.version === 3) return routesSupported(this.document) ? this.checkpoint?.assigned(from, to, assignment) ?? unresolved('Needs review: the accepted road graph is unavailable.', true) : unresolved('Needs review: this checkpoint assignment belongs to a Region or Country map.', true);
		if (this.document.scale === 'city') return unresolved('Needs review: settlement assignments require stamped checkpoint instructions.', true);
		return this.walk(from, to, assignment.edges);
	}
	/** Ordered manual walks may revisit junctions/edges. Each directed reference must still match. */
	walk(from: SpatialPosition, to: SpatialPosition, refs: readonly TravelEdgeRef[], partial = false): JourneyPath {
		if (isImageMap(this.document)) return unresolved('Image paths do not use generated roads.', true);
		if (!routeGroundCurrent(this.document)) return unresolved('Needs review: the accepted map ground is stale or unavailable.', true);
		const starts = this.endpoints(from), goals = this.endpoints(to);
		if (!refs.length || refs.length > 20000) return unresolved('Needs review: select a continuous directed road path within the graph traversal limit.', true);
		const start = starts.find(e => e.node === refs[0]!.from), end = goals.find(e => e.node === refs[refs.length - 1]!.to);
		if (!start || !end && !partial) return unresolved('Needs review: the assigned path no longer corresponds to the confirmed endpoint Locations.', true);
		const points: MapPoint[] = [...start.points]; let at = start.node;
		for (const ref of refs) {
			const edge = this.edges.get(ref.edgeId);
			if (!edge || ref.hash !== travelEdgeStamp(edge) || ref.from !== at || !(edge.from === ref.from && edge.to === ref.to || edge.to === ref.from && edge.from === ref.to)
				|| this.issue(edge).length) return unresolved('Needs review: an assigned edge changed, disappeared, is disconnected or needs route review.', true);
			const directed = edge.from === ref.from ? edge.points : [...edge.points].reverse();
			points.push(...directed.slice(1)); at = ref.to;
		}
		if (end) points.push(...[...end.points].reverse().slice(1));
		return { status: 'routed', points, lengthKm: routeLength(this.document, points), edges: [...refs], reason: `Suggested route through the known network.${from.hierarchical || to.hierarchical ? ' Uses accepted parent-map Location markers; endpoint precision and distance are approximate for interior Locations. No travel inside child maps is shown.' : ''}` };
	}
	/** Selecting a junction appends the suitable shortest graph walk from the current endpoint. */
	append(from: SpatialPosition, to: SpatialPosition, refs: readonly TravelEdgeRef[], id: string): TravelEdgeRef[] {
		const edge = this.edges.get(id), node = this.nodes.get(id);
		const starts = this.endpoints(from), at = refs.length ? refs[refs.length - 1]!.to : edge ? starts.find(s => s.node === edge.from || s.node === edge.to)?.node : starts[0]?.node;
		if (!at) throw new Error('Select a route attached to the confirmed starting Location.');
		if (edge) {
			if (edge.from !== at && edge.to !== at) throw new Error('Select the next connected edge in travel order.');
			const next = [...refs, { edgeId: edge.id, from: at, to: edge.from === at ? edge.to : edge.from, hash: travelEdgeStamp(edge) }];
			const path = this.walk(from, to, next, true); if (path.status !== 'routed') throw new Error(path.reason); return next;
		}
		if (node && at !== node.id) {
			const a = this.nodes.get(at)!;
			const path = this.automatic({ status: 'resolved', point: a.point, objectId: a.objectId, reason: '' }, { status: 'resolved', point: node.point, objectId: node.objectId, reason: '' });
			if (path.status === 'routed') return [...refs, ...path.edges];
		}
		throw new Error('No suitable connected route to this junction.');
	}
	/** Native trail code uses these historical field names as a drawing metric.
	 * Image values are pixels, supplying aspect-correct geometry only. */
	get drawingMetric(): { widthKm: number; heightKm: number } | undefined {
		return isImageMap(this.document) ? { widthKm: this.document.image.width, heightKm: this.document.image.height } : this.document.generator.v2?.recipe.extent;
	}
}

function beforeStart(beat: MapsBeat, mode: TimelineMode, start: MapsAnchor): boolean {
	const events = start.events;
	if (events?.some(item => beat.events.some(b => b.event.path === item.event.path))) return false;
	if (start.anchor) return beat.events.every(item => confirmedOrder(item, start.anchor!, mode) === -1);
	return beatAt(beat, mode, start).complete && beat.scope.start < start.at;
}
/** Consume the existing resolver's beats and spatial pairs. Never invent chronology from display sorting. */
export function timelineJourneys(history: CharacterHistory, projected: readonly ProjectedTravel[], mode: TimelineMode, end: MapsAnchor, start: MapsAnchor | null,
	reader: JourneyReading, position: (location: TimelineRef) => SpatialPosition, assignments: ReadonlyMap<string, unknown>,
	resolve: (target: string, source: string) => string | null, zeroLength = false, destinationPath = ''): TimelineJourney[] {
	const result: TimelineJourney[] = [];
	// Outside Events remain in the authoritative history, so dated excursions
	// still interrupt a local chain. Undated assertions elsewhere do not veto
	// explicitly ordered travel within this map's scope.
	const unpositioned = history.unpositioned.some(item => item.event.location && position(item.event.location).status !== 'outside');
	// Custom calendars: a dated Event the shown calendar cannot place may fall anywhere, inside this map or outside it,
	// so it never lets two other Events read as consecutive.
	const offCalendar = mode === 'world' && history.unpositioned.some(item => item.event.location && item.event.calendarExclusion);
	const blocked = unpositioned || offCalendar;
	const blockedReason = offCalendar ? 'Location Events not on the shown calendar prevent establishing a consecutive journey.' : 'Unpositioned Location Events in this map scope prevent establishing a consecutive journey.';
	for (const item of projected) {
		if (destinationPath && !item.beat.events.some(e => e.event.path === destinationPath)) continue;
		if (item.beat.unordered || !beatAt(item.beat, mode, end).complete || start && beforeStart(item.beat, mode, start)) continue;
		const prior = item.fromBeat;
		if (!prior?.location || !item.beat.location) continue;
		if (zeroLength) {
			const sameStep = start?.events;
			if (!sameStep || ![...prior.events, ...item.beat.events].every(event => sameStep.some(e => e.event.path === event.event.path))) continue;
		}
		const source = prior.events[0]!.event, destination = item.beat.events[0]!.event, from = position(prior.location), to = position(item.beat.location);
		const relevant = (p: SpatialPosition) => p.status === 'resolved' || p.status === 'unplaced';
		if (!relevant(from) && !relevant(to)) continue;
		// Distinct interior assertions represented by the same containing place
		// do not establish any visible movement at this map's scale.
		if ((from.hierarchical || to.hierarchical) && from.point && to.point && from.status === 'resolved' && to.status === 'resolved' && samePoint(from.point, to.point)) continue;
		const sourceEvents = prior.events.map(e => e.event), destinationEvents = item.beat.events.map(e => e.event), assignable = sourceEvents.length === 1 && destinationEvents.length === 1;
		const key = JSON.stringify([history.character.key, sourceEvents.map(e => e.path).sort(), destinationEvents.map(e => e.path).sort()]);
		if (!assignable) {
			const authored = destinationEvents.some(event => { const reading = readTravelAssignments(assignments.get(event.path)); return reading.error || reading.assignments.some(row => travelReference(row.character, event.path, resolve) === history.character.path); });
			const path = authored ? unresolved('Needs review: the assigned journey no longer has two uniquely consecutive confirmed Events.', true)
				: blocked ? unresolved(blockedReason) : reader.automatic(from, to);
			result.push({ ...path, key,
				character: history.character, source, destination, sourceEvents, destinationEvents, assignable, from, to, lastConfirmed: !!start && beforeStart(prior, mode, start), manual: false });
			continue;
		}
		const raw = readTravelAssignments(assignments.get(destination.path));
		const own = raw.assignments.filter(a => travelReference(a.character, destination.path, resolve) === history.character.path);
		const matching = own.filter(a => travelReference(a.source, destination.path, resolve) === source.path && a.mapId === reader.document.mapId);
		const manual = matching[0];
		const relationshipInvalid = own.some(a => a.mapId === reader.document.mapId && travelReference(a.source, destination.path, resolve) !== source.path);
		let path: JourneyPath;
		if (raw.error || matching.length > 1 || relationshipInvalid || raw.assignments.some(a => !travelReference(a.character, destination.path, resolve))) path = unresolved(raw.error || 'Needs review: an assigned identity or consecutive source Event changed.', true);
		else if (own.length && !matching.length) path = unresolved('Needs review: this Character has an assigned route on another map. Assign a route here or explicitly remove that reference.', true);
		else if (blocked)
			path = unresolved(blockedReason, !!manual);
		else if (manual) {
			path = travelReference(manual.sourceLocation, destination.path, resolve) !== source.location?.path || travelReference(manual.destinationLocation, destination.path, resolve) !== destination.location?.path
				? unresolved('Needs review: the assigned Event Locations changed.', true) : reader.assigned(from, to, manual);
			if (path.status === 'routed') path = { ...path, reason: path.reason.replace(/^Suggested route through (?:the known network|accepted settlement streets)\./u, 'Manually assigned route.') };
		} else path = reader.automatic(from, to);
		result.push({ ...path, key, character: history.character, source, destination, from, to,
			sourceEvents, destinationEvents, assignable, lastConfirmed: !!start && beforeStart(prior, mode, start), manual: !!manual || relationshipInvalid || !!raw.error, assignment: manual });
	}
	return result;
}

export function journeyAssignment(journey: TimelineJourney, mapId: string, edges: TravelEdgeRef[]): LandscapeTravelAssignment {
	if (!journey.assignable) throw new Error('Manual routing needs two uniquely consecutive confirmed Events. Resolve Event order first.');
	const link = (path: string | null | undefined) => { if (!path) throw new Error('Journey identities need repair.'); return `[[${path}]]`; };
	return { version: 1, character: link(journey.character.path), source: link(journey.source.path), sourceLocation: link(journey.source.location?.path),
		destinationLocation: link(journey.destination.location?.path), mapId, edges };
}
