import { validMapName, type MapDocument, type MapLayer, type MapPoint } from '../maps-model';
import { distanceProvider, holdsHandedRoads, v2CurrentKey } from '../landscape/maps-v2-recipe';
import { looseRoads } from '../landscape/maps-continuity';
import { routeGeometryOnGround, routeGround, type RouteGround } from './maps-route-terrain';

export const ROUTE_CLASSES = ['primary', 'secondary', 'trail'] as const;
export type RouteClass = typeof ROUTE_CLASSES[number];
export type RouteRole = 'location' | 'junction' | 'crossing' | 'pass' | 'border' | 'waypoint';
/** Source graph feature (edge or accepted border node) and the existing continuity anchor hash. */
export interface RouteLineage { mapId: string; edgeId: string; crossingId: string; hash: string; }
export interface RouteNode { id: string; role: RouteRole; point: MapPoint; objectId?: string; lineage?: RouteLineage;
	crossing?: { direction: MapPoint; class: 'primary' | 'secondary'; corridor?: string }; }
export interface RouteInputs {
	layers: { layerId: string; revision: number; key?: string }[];
	locations: { objectId: string; point: MapPoint }[];
}
export interface RouteEdge {
	id: string; from: string; to: string; points: MapPoint[]; lengthKm: number; class: RouteClass;
	origin: 'generated' | 'authored'; placementState: 'generated' | 'pinned'; inputs: RouteInputs;
	lineage?: RouteLineage; load?: number;
	/** An authored edge whose shape the terrain engine found between its two nodes: an explicit edit of either node reroutes it.
	 * Absent on exact hand-drawn geometry, which only ever moves the vertex that was edited. */
	routedByTerrain?: true;
	/** Explicitly accepted manual terrain exception; never permission for automatic replacement. */ terrainException?: string;
	/** The name a map's source gave this stretch. Generated and hand-drawn routes hold none. */ name?: string;
}
/** Edge IDs form an ordered undirected walk, shared by any number of connections. Empty paths
 * retain unsatisfied Required/Auto demand or Blocked policy for later generation. */
export interface RouteConnection {
	id: string; from: string; to: string; policy: 'auto' | 'required' | 'blocked'; origin: 'generated' | 'authored'; edgeIds: string[];
	/** Accepted demand weights, independent of current titles. Older graphs derive them from their bound objects. */
	demand?: { weight: number; major: boolean };
	/** A failed search result and the inputs it actually consumed, not a writable stale state. */
	attempt?: { inputs: RouteInputs; result: 'no-land-path' | 'protected-conflict' };
}
export interface RouteGraph { version: 1; nodes: RouteNode[]; edges: RouteEdge[]; connections: RouteConnection[]; }
/** Region and Country hold routes. A Continent or World holds them only when imported, with the roads its source drew, and a Continent also when its World handed it some, which it keeps after a detach. Neither generates a network. */
export function routesSupported(doc: MapDocument): boolean { return !!doc.generator.v2 && (doc.scale === 'region' || doc.scale === 'country' || !!doc.generator.v2.imported && (doc.scale === 'continent' || doc.scale === 'world') || holdsHandedRoads(doc)); }
export function routesLayer(doc: MapDocument): MapLayer | undefined { return doc.layers.find(layer => layer.kind === 'routes'); }
export function routeLength(doc: MapDocument, points: readonly MapPoint[]): number {
	const extent = doc.generator.v2?.recipe.extent; if (!extent || !routesSupported(doc)) throw new Error('Routes require a Region or Country V2 map.');
	return distanceProvider({ type: 'planar', ...extent }).length(points);
}
export function routeInputs(doc: MapDocument, graph: RouteGraph): RouteInputs {
	return { layers: doc.layers.filter(l => ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain'].includes(l.kind))
		.map(l => ({ layerId: l.id, revision: l.revision, ...(l.generatedWith?.key ? { key: l.generatedWith.key } : {}) })),
		locations: graph.nodes.flatMap(n => n.objectId ? [{ objectId: n.objectId, point: [...n.point] as MapPoint }] : []) };
}
export const protectedRouteEdge = (edge: RouteEdge): boolean => edge.placementState === 'pinned' || edge.origin === 'authored' || !!edge.lineage;
/** A linked course was checked on its authoritative source mesh when accepted. The receiving
 * mesh can sample a narrow coast or cliff differently; that does not invalidate the source road.
 * Changed consumed ground, a removed link, or a changed inherited hash still requires review. */
export function routeSourceCurrent(doc: MapDocument, edge: RouteEdge): boolean {
 const source = edge.lineage; if (!source || source.mapId === doc.mapId) return false;
 if (edge.inputs.layers.some(ref => { const layer = doc.layers.find(l => l.id === ref.layerId); return !layer || layer.revision !== ref.revision || layer.generatedWith?.key !== ref.key; })) return false;
 const held = doc.generator.v2?.inherited;
 if (held?.parentMapId === source.mapId) return held.anchors.some(a => a.ref.id === source.crossingId && a.ref.hash === source.hash && a.geometry.shape === 'line');
 return doc.scale === 'country' && doc.childMaps.some(b => b.childMapId === source.mapId && b.continuity?.mode === 'linked');
}
/** Used by routing and review, including transitive physical-layer dependencies. */
export function routeGroundCurrent(doc: MapDocument): boolean {
	const physical = doc.layers.filter(l => ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain'].includes(l.kind));
	return physical.length === 6 && physical.every(l => l.generatedWith?.key === v2CurrentKey(doc.generator.seed, doc.generator.v2!, l)
		&& l.dependsOn.every(ref => doc.layers.find(other => other.id === ref.layerId)?.revision === ref.revision));
}
/** Review derives from consumed inputs and bindings; preserved geometry is never silently rerouted. */
export function routeIssueReader(doc: MapDocument): (edge: RouteEdge) => string[] {
	const layers = new Map(doc.layers.map(l => [l.id, l])), nodes = new Map((routesLayer(doc)?.routes?.nodes ?? []).map(n => [n.id, n]));
	const objects = new Map(doc.objects.map(o => [o.id, o])), states = new Map<string, boolean>(), reviewed = new Map<RouteEdge, string[]>();
	let ground: RouteGround | null | undefined;
	const stale = (id: string): boolean => {
		const known = states.get(id); if (known !== undefined) return known; states.set(id, false);
		const l = layers.get(id), result = !l || !!doc.generator.v2 && l.generatedWith?.key !== v2CurrentKey(doc.generator.seed, doc.generator.v2, l)
			|| l.dependsOn.some(ref => layers.get(ref.layerId)?.revision !== ref.revision || stale(ref.layerId));
		states.set(id, result); return result;
	};
	return edge => {
		const known = reviewed.get(edge); if (known) return known;
		const issues: string[] = [];
		const inherited = doc.generator.v2?.inherited;
		if ([nodes.get(edge.from), nodes.get(edge.to)].some(n => n?.lineage?.mapId === inherited?.parentMapId && n?.lineage
			&& !inherited?.anchors.some(a => a.ref.id === n.lineage!.crossingId && a.ref.hash === n.lineage!.hash && a.geometry.shape === 'point' && (a.attributes?.sourceMapId === doc.mapId && looseRoads(doc, inherited.parentMapId) || a.geometry.point.every((v,k) => Math.abs(v-n.point[k]!) < 2e-9)))))
			issues.push('An accepted route crossing changed or was removed. Sync route crossings or detach geography before editing its anchor.');
		if (edge.inputs.layers.some(ref => { const l = layers.get(ref.layerId); return !l || l.revision !== ref.revision || l.generatedWith?.key !== ref.key || stale(ref.layerId); })) issues.push('Accepted ground changed or is stale; review this preserved route.');
		const moved = (objectId: string, point: MapPoint) => { const object = objects.get(objectId), geometry = object?.geometry; return !!object?.needsAttention || !geometry || geometry.type !== 'point' || !samePoint(point, geometry.point); };
		if ([nodes.get(edge.from), nodes.get(edge.to)].some(n => n?.objectId && moved(n.objectId, n.point)) || edge.inputs.locations.some(ref => moved(ref.objectId, ref.point)))
			issues.push('An attached Location moved, is Unplaced or needs repair; the accepted route needs review. A conflicting protected endpoint stays at its last valid position.');
		if (ground === undefined) { try { ground = routeGround(doc); } catch { ground = null; } }
		if (ground && !edge.terrainException && !routeSourceCurrent(doc, edge) && !routeGeometryOnGround(ground, edge.points)) issues.push('This preserved route crosses water, foreign ground or impassable terrain; review its geometry.');
		reviewed.set(edge, issues); return issues;
	};
}
export function routeIssues(doc: MapDocument, edge: RouteEdge): string[] { return routeIssueReader(doc)(edge); }
export function routeConnectionIssueReader(doc: MapDocument, read = routeIssueReader(doc)): (connection: RouteConnection) => string[] {
	const graph = routesLayer(doc)?.routes, nodes = new Map(graph?.nodes.map(n => [n.id, n]) ?? []), objects = new Map(doc.objects.map(o => [o.id, o])), edges = new Map(graph?.edges.map(e => [e.id, e]) ?? []);
	return connection => {
	if (connection.policy === 'blocked') return [];
	const issues: string[] = [];
	if ([connection.from, connection.to].some(id => { const node = nodes.get(id), object = node?.objectId ? objects.get(node.objectId) : undefined;
		return node?.objectId && (!object?.geometry || object.geometry.type !== 'point' || object.needsAttention || !samePoint(node.point, object.geometry.point)); })) issues.push('A connection endpoint moved, is Unplaced or needs repair. Review or reconnect it.');
	if (!connection.edgeIds.length && connection.policy === 'required') issues.push(connection.attempt?.result === 'protected-conflict'
		? 'Required connection conflicts with protected geometry. Review it before retrying.' : 'Required connection has no accepted land path. Retry routing after reviewing its endpoints and terrain.');
	if (!connection.edgeIds.length && connection.policy === 'auto' && connection.attempt) issues.push('This connection has no valid land path to its intended endpoints. Review its terrain and retry routing.');
	if (connection.attempt && !connection.edgeIds.length) {
		const now = routeInputs(doc, { version: 1, nodes: graph?.nodes.filter(n => n.id === connection.from || n.id === connection.to) ?? [], edges: [], connections: [] });
		if (JSON.stringify(now) !== JSON.stringify(connection.attempt.inputs)) issues.push('Inputs changed since the failed search; retry this connection on current terrain.');
	}
	if (connection.edgeIds.some(id => { const edge = edges.get(id); return !edge || read(edge).length > 0; })) issues.push('This connection uses a route needing review.');
	return issues;
	};
}
export function routeConnectionIssues(doc: MapDocument, connection: RouteConnection, read = routeIssueReader(doc)): string[] { return routeConnectionIssueReader(doc, read)(connection); }
export const samePoint = (a: MapPoint, b: MapPoint | undefined): boolean => !!b && Math.abs(a[0] - b[0]) < 1e-10 && Math.abs(a[1] - b[1]) < 1e-10;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const routePoint = (v: unknown): v is MapPoint => Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1);
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(`Map needs repair: Routes ${message}`); }
const identity = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]+$/u.test(v);
function lineage(v: unknown): boolean { return v === undefined || record(v) && identity(v.mapId) && identity(v.edgeId) && identity(v.crossingId) && typeof v.hash === 'string' && !!v.hash; }
/** Reject overlapping corridors and crossings without a shared node. Bounding boxes cheaply discard
 * unrelated segments; this is authoring validation, not a mesh-site graph or renderer hit-test. */
export function validateRouteIntersections(graph: RouteGraph): void {
	const segments = graph.edges.flatMap(edge => edge.points.slice(1).map((b, i) => ({ edge, i, a: edge.points[i]!, b })));
	const cross = (a: MapPoint, b: MapPoint, c: MapPoint) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
	const on = (p: MapPoint, a: MapPoint, b: MapPoint) => Math.abs(cross(a, b, p)) < 1e-12 && p[0] >= Math.min(a[0], b[0]) - 1e-12 && p[0] <= Math.max(a[0], b[0]) + 1e-12 && p[1] >= Math.min(a[1], b[1]) - 1e-12 && p[1] <= Math.max(a[1], b[1]) + 1e-12;
	// Sweep by x: sparse networks do not compare every pair of distant segments.
	segments.sort((a, b) => Math.min(a.a[0], a.b[0]) - Math.min(b.a[0], b.b[0]));
	for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
		const a = segments[i]!, b = segments[j]!;
		if (Math.min(b.a[0], b.b[0]) > Math.max(a.a[0], a.b[0]) + 1e-12) break;
		if (Math.min(a.a[1], a.b[1]) > Math.max(b.a[1], b.b[1]) + 1e-12 || Math.min(b.a[1], b.b[1]) > Math.max(a.a[1], a.b[1]) + 1e-12) continue;
		const proper = cross(a.a, a.b, b.a) * cross(a.a, a.b, b.b) < -1e-24 && cross(b.a, b.b, a.a) * cross(b.a, b.b, a.b) < -1e-24;
		const contacts = [a.a, a.b].filter(p => on(p, b.a, b.b)).concat([b.a, b.b].filter(p => on(p, a.a, a.b)));
		if (!proper && !contacts.length) continue;
		check(!proper && contacts.every(p => samePoint(p, contacts[0])), 'lines cross or overlap. Add a snapped junction or reuse the existing corridor.');
		const p = contacts[0]!;
		if (a.edge.id === b.edge.id) { check(Math.abs(a.i - b.i) === 1, 'a route intersects itself.'); continue; }
		const endpoint = (s: typeof a) => samePoint(p, s.edge.points[0]) ? s.edge.from : samePoint(p, s.edge.points[s.edge.points.length - 1]) ? s.edge.to : undefined;
		check(endpoint(a) && endpoint(a) === endpoint(b), 'lines meet without a shared node. Snap a waypoint to the edge to create a junction.');
	}
}
/** Called at the Map JSON boundary, with the document-wide ID authority. No load-time repairs. */
export function validateRoutes(doc: MapDocument, registerId: (id: unknown) => void): void {
	for (const layer of doc.layers) {
		check(layer.routes === undefined || routesSupported(doc) && layer.kind === 'routes', 'graph requires the Routes layer on Region/Country V2.');
		if (!doc.generator.v2 || layer.kind !== 'routes') continue;
		const g: unknown = layer.routes;
		check(record(g) && g.version === 1 && Array.isArray(g.nodes) && Array.isArray(g.edges) && Array.isArray(g.connections), 'missing or unsupported graph.');
		check(layer.features.length === 0 && !layer.simulation && !layer.areas && !layer.partition, 'graph has competing feature geometry.');
		check(g.nodes.length <= 10000 && g.edges.length <= 10000 && g.connections.length <= 10000, 'graph exceeds supported bounds.');
		const nodes = new Map<string, RouteNode>(), objects = new Set<string>();
		for (const raw of g.nodes) {
			check(record(raw), 'invalid node.'); registerId(raw.id);
			check(typeof raw.role === 'string' && ['location', 'junction', 'crossing', 'pass', 'border', 'waypoint'].includes(raw.role) && routePoint(raw.point) && lineage(raw.lineage), 'invalid node role, position or lineage.');
			check(raw.crossing === undefined || !!raw.lineage && record(raw.crossing) && Array.isArray(raw.crossing.direction) && raw.crossing.direction.length === 2
				&& raw.crossing.direction.every(n => typeof n === 'number' && Number.isFinite(n)) && Math.abs(Math.hypot(...raw.crossing.direction as MapPoint) - 1) < 1e-6 && ['primary', 'secondary'].includes(String(raw.crossing.class))
				&& (raw.crossing.corridor === undefined || identity(raw.crossing.corridor)), 'invalid physical crossing direction/class.');
			check(raw.role === 'location' ? identity(raw.objectId) && doc.objects.some(o => o.id === raw.objectId && (!o.geometry || o.geometry.type === 'point')) && !objects.has(raw.objectId) : raw.objectId === undefined, 'invalid or duplicate Location endpoint.');
			if (typeof raw.objectId === 'string') objects.add(raw.objectId);
			nodes.set(String(raw.id), raw as unknown as RouteNode);
		}
		const edges = new Map<string, RouteEdge>(); let vertexCount = 0;
		for (const raw of g.edges) {
			check(record(raw), 'invalid edge.'); registerId(raw.id);
			check(typeof raw.from === 'string' && typeof raw.to === 'string' && raw.from !== raw.to && nodes.has(raw.from) && nodes.has(raw.to), 'missing or identical endpoints.');
			check(Array.isArray(raw.points) && raw.points.length >= 2 && raw.points.length <= 2000 && raw.points.every(routePoint)
				&& samePoint(raw.points[0]!, nodes.get(raw.from)!.point) && samePoint(raw.points[raw.points.length - 1]!, nodes.get(raw.to)!.point)
				&& raw.points.slice(1).every((p, i) => !samePoint(p, (raw.points as MapPoint[])[i])), 'invalid polyline or endpoint alignment.');
			vertexCount += raw.points.length; check(vertexCount <= 20000, 'too many polyline vertices.');
			const length = routeLength(doc, raw.points);
			check(typeof raw.lengthKm === 'number' && Number.isFinite(raw.lengthKm) && raw.lengthKm > 0 && Math.abs(raw.lengthKm - length) <= Math.max(1, length) * 1e-9, 'incorrect physical length.');
			check((ROUTE_CLASSES as readonly unknown[]).includes(raw.class) && typeof raw.origin === 'string' && ['generated', 'authored'].includes(raw.origin) && typeof raw.placementState === 'string' && ['generated', 'pinned'].includes(raw.placementState)
				&& (raw.origin !== 'authored' || raw.placementState === 'pinned') && lineage(raw.lineage) && (raw.routedByTerrain === undefined || raw.routedByTerrain === true && raw.origin === 'authored') && (raw.load === undefined || typeof raw.load === 'number' && Number.isFinite(raw.load) && raw.load >= 0) && (raw.name === undefined || validMapName(raw.name)), 'invalid class, origin, protection or metadata.');
			const inputs = raw.inputs; check(record(inputs) && Array.isArray(inputs.layers) && Array.isArray(inputs.locations), 'missing consumed inputs.');
			check(raw.terrainException === undefined || typeof raw.terrainException === 'string' && raw.terrainException.length > 0 && raw.terrainException.length <= 1000 && (raw.origin === 'authored' && raw.placementState === 'pinned' || raw.lineage !== undefined), 'invalid manual terrain exception.');
			const refs = new Set<string>();
			for (const ref of inputs.layers) { check(record(ref) && typeof ref.layerId === 'string' && doc.layers.some(l => l.id === ref.layerId && l.kind !== 'routes' && Number(ref.revision) <= l.revision)
				&& !refs.has(ref.layerId) && Number.isSafeInteger(ref.revision) && Number(ref.revision) > 0 && (ref.key === undefined || typeof ref.key === 'string'), 'invalid upstream input.'); refs.add(ref.layerId); }
			const locations = new Set<string>();
			for (const ref of inputs.locations) { check(record(ref) && typeof ref.objectId === 'string' && doc.objects.some(o => o.id === ref.objectId) && !locations.has(ref.objectId) && routePoint(ref.point), 'invalid Location input.'); locations.add(ref.objectId); }
			edges.set(String(raw.id), raw as unknown as RouteEdge);
		}
		const pairs = new Set<string>();
		for (const raw of g.connections) {
			check(record(raw), 'invalid connection.'); registerId(raw.id);
			check(typeof raw.from === 'string' && typeof raw.to === 'string' && raw.from !== raw.to && nodes.has(raw.from) && nodes.has(raw.to)
				&& typeof raw.policy === 'string' && ['auto', 'required', 'blocked'].includes(raw.policy) && typeof raw.origin === 'string' && ['generated', 'authored'].includes(raw.origin) && Array.isArray(raw.edgeIds) && new Set(raw.edgeIds).size === raw.edgeIds.length, 'invalid connection policy/endpoints.');
			const pair = [raw.from, raw.to].sort().join(':'); check(!pairs.has(pair), 'duplicate destination pair policy.'); pairs.add(pair);
			check(raw.policy !== 'blocked' || !raw.edgeIds.length, 'Blocked policy has a path.');
			check(raw.demand === undefined || record(raw.demand) && typeof raw.demand.weight === 'number' && Number.isFinite(raw.demand.weight) && raw.demand.weight >= 0 && typeof raw.demand.major === 'boolean', 'invalid demand.');
			check(raw.attempt === undefined || record(raw.attempt) && ['no-land-path', 'protected-conflict'].includes(String(raw.attempt.result)) && !raw.edgeIds.length && raw.policy !== 'blocked'
				&& record(raw.attempt.inputs) && Array.isArray(raw.attempt.inputs.layers) && Array.isArray(raw.attempt.inputs.locations), 'invalid search result.');
			if (raw.attempt !== undefined) {
				const inputs = (raw.attempt as { inputs: RouteInputs }).inputs;
				check(inputs.layers.every(ref => record(ref) && typeof ref.layerId === 'string' && doc.layers.some(l => l.id === ref.layerId && l.kind !== 'routes' && ref.revision <= l.revision)
					&& Number.isSafeInteger(ref.revision) && ref.revision > 0 && (ref.key === undefined || typeof ref.key === 'string')) && new Set(inputs.layers.map(ref => ref.layerId)).size === inputs.layers.length, 'invalid search inputs.');
				check(inputs.locations.every(ref => record(ref) && typeof ref.objectId === 'string' && doc.objects.some(o => o.id === ref.objectId) && routePoint(ref.point)) && new Set(inputs.locations.map(ref => ref.objectId)).size === inputs.locations.length, 'invalid search endpoints.');
			}
			let at = raw.from;
			for (const id of raw.edgeIds) { check(typeof id === 'string', 'invalid connection edge reference.'); const edge = edges.get(id); check(edge && (edge.from === at || edge.to === at), 'connection path is broken.'); at = edge.from === at ? edge.to : edge.from; }
			check(!raw.edgeIds.length || at === raw.to, 'connection path ends at the wrong destination.');
		}
		validateRouteIntersections(g as unknown as RouteGraph);
	}
}
