import type { MapDocument, MapPoint } from '../maps-model';
import { mapId } from '../maps-model';
import { ROUTE_CLASSES, routeSourceCurrent, routeInputs, routeLength, routePoint, routesLayer, routesSupported, samePoint, validateRoutes, type RouteClass, type RouteEdge, type RouteGraph, type RouteNode } from './maps-routes';
import { assembleRoutes, RouteNet, ROUTE_REUSE, routeGeometryOnGround, routeGround, type RouteGround } from './maps-route-terrain';
import { changedRouteUsage, pruneUnusedRoutes, refreshRouteLoads } from './maps-route-updates';
import { routeTerritory } from './maps-route-continuity';

export type RouteAnchor = { type: 'node'; nodeId: string; point: MapPoint } | { type: 'location'; objectId: string; point: MapPoint }
	| { type: 'edge'; edgeId: string; point: MapPoint } | { type: 'free' | 'border'; point: MapPoint };
type NewId = (prefix: string) => string;
function fail(message: string): never { throw new Error(message); }
/** Only a physical routing failure offers an explicit exception; stale inputs and invalid topology still refuse. */
export class ManualRouteFailure extends Error {}
/** Diagnose physical separation only on a failed request; crossing/retracing constraints remain distinct. */
function terrainFailure(ground: RouteGround, from: MapPoint, to: MapPoint): string {
	const source = ground.locator.at(from), target = ground.locator.at(to), ends = [ground.barrier[source], ground.barrier[target]];
	if (ends.includes(3)) return 'an endpoint is outside this map’s owned ground';
	if (ends.includes(2)) return 'an endpoint is on sea or a lake';
	if (ends.includes(1)) return 'an endpoint is on an impassable cliff';
	for (let level = 0; level <= 3; level++) {
		const visited = new Uint8Array(ground.n), pending = [source]; visited[source] = 1;
		for (let at = 0; at < pending.length; at++) {
			const cell = pending[at]!;
			if (cell === target) return ['no land path satisfies the mandatory waypoints and existing route crossings without retracing a stretch', 'impassable cliffs separate these waypoints', 'sea or lake water separates the passable land at these waypoints', 'this map’s owned ground is disconnected between these waypoints'][level]!;
			for (const next of ground.neighbours[cell]!) if (!visited[next] && ground.barrier[next]! <= level) { visited[next] = 1; pending.push(next); }
		}
	}
	return 'the accepted terrain mesh does not connect these waypoints';
}
/** Distances in map-height units, with x calibrated to physical aspect. */
function projection(point: MapPoint, a: MapPoint, b: MapPoint, aspect: number): { point: MapPoint; distance: number; t: number } {
	const x = (b[0] - a[0]) * aspect, y = b[1] - a[1], d = x * x + y * y;
	const t = d ? Math.max(0, Math.min(1, ((point[0] - a[0]) * aspect * x + (point[1] - a[1]) * y) / d)) : 0;
	const p: MapPoint = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
	return { point: p, distance: Math.hypot((p[0] - point[0]) * aspect, p[1] - point[1]), t };
}
function aspectOf(doc: MapDocument): number { const e = doc.generator.v2!.recipe.extent; return e.widthKm / e.heightKm; }
/** Node/Location targets take precedence within the bounded tolerance, then nearest edge, then
 * accepted boundary/frame. Mesh sites never become snap targets or graph nodes. */
export function snapRouteAnchor(doc: MapDocument, point: MapPoint, tolerance = .012): RouteAnchor {
	if (!routesSupported(doc) || !routePoint(point) || !Number.isFinite(tolerance) || tolerance < 0 || tolerance > .025) fail('Route snap tolerance or position is invalid.');
	const graph = routesLayer(doc)?.routes, aspect = aspectOf(doc), distance = (p: MapPoint) => Math.hypot((p[0] - point[0]) * aspect, p[1] - point[1]);
	const targets: { anchor: RouteAnchor; distance: number }[] = (graph?.nodes ?? []).map(n => ({ anchor: { type: 'node', nodeId: n.id, point: [...n.point] }, distance: distance(n.point) }));
	for (const o of doc.objects) if (o.geometry?.type === 'point' && !o.needsAttention && !graph?.nodes.some(n => n.objectId === o.id)) targets.push({ anchor: { type: 'location', objectId: o.id, point: [...o.geometry.point] }, distance: distance(o.geometry.point) });
	targets.sort((a, b) => a.distance - b.distance); if (targets[0] && targets[0].distance <= tolerance) return targets[0].anchor;
	const choices: { anchor: RouteAnchor; distance: number }[] = [];
	const nearest = () => choices.sort((a, b) => a.distance - b.distance)[0];
	const take = (anchor: RouteAnchor, d: number) => { if (d <= tolerance) choices.push({ anchor, distance: d }); };
	for (const edge of graph?.edges ?? []) for (let i = 1; i < edge.points.length; i++) { const p = projection(point, edge.points[i - 1]!, edge.points[i]!, aspect); take({ type: 'edge', edgeId: edge.id, point: p.point }, p.distance); }
	const edgeChoice = nearest(); if (edgeChoice) return edgeChoice.anchor;
	const ring = (points: MapPoint[]) => { for (let i = 0; i < points.length; i++) { const p = projection(point, points[i]!, points[(i + 1) % points.length]!, aspect); take({ type: 'border', point: p.point }, p.distance); } };
	ring([[0, 0], [1, 0], [1, 1], [0, 1]]);
	if (doc.scale === 'region' && doc.generator.v2?.inherited) {
		// The linked territorial outline is exact; Boundary features are its mesh rendering.
		for (const p of routeTerritory(doc)) { ring(p.outer); for (const h of p.holes) ring(h); }
	} else for (const f of doc.layers.find(l => l.kind === 'boundary')?.features ?? []) { if (f.geometry.type === 'polygon') ring(f.geometry.points); else if (f.geometry.type === 'multipolygon') for (const p of f.geometry.polygons) { ring(p.outer); for (const h of p.holes) ring(h); } }
	return nearest()?.anchor ?? { type: 'free', point: [...point] };
}
/** A private graph proposal over the existing document. Large accepted fields/objects are shared
 * read-only, not cloned per click. The store still clones/validates the final write. */
export function workingRoutes(doc: MapDocument, ids: NewId = mapId): { document: MapDocument; graph: RouteGraph } {
	if (!routesSupported(doc) || !doc.layers.some(l => l.kind === 'boundary')) fail('Generate a Region or Country V2 map before drawing routes.');
	const layer = routesLayer(doc), graph: RouteGraph = layer?.routes ? structuredClone(layer.routes) : { version: 1, nodes: [], edges: [], connections: [] };
	const changed = layer ? { ...layer, revision: layer.revision + 1, routes: graph } : { id: ids('routes'), kind: 'routes', revision: 1, dependsOn: [], features: [], routes: graph };
	return { document: { ...doc, layers: doc.layers.some(l => l === layer) ? doc.layers.map(l => l === layer ? changed : l) : [...doc.layers, changed],
		views: doc.views.map(v => ({ ...v, visibleLayers: !layer && !v.visibleLayers.includes(changed.id) ? [...v.visibleLayers, changed.id] : [...v.visibleLayers] })) }, graph };
}
export function validateRouteProposal(doc: MapDocument): MapDocument {
	const ids = new Set([doc.mapId, ...doc.layers.flatMap(l => [l.id, ...l.features.map(f => f.id)]), ...doc.objects.map(o => o.id), ...doc.views.map(v => v.id)]);
	validateRoutes(doc, raw => { if (typeof raw !== 'string' || !/^[a-zA-Z0-9_-]+$/u.test(raw) || ids.has(raw)) fail('Invalid or duplicate route ID.'); ids.add(raw); });
	return doc;
}
/** Keep the original edge ID for its from-side; every logical walk gets the other side in the
 * correct orientation. Splitting changes no physical corridor, protection or consumed inputs. */
function splitEdge(doc: MapDocument, graph: RouteGraph, edgeId: string, point: MapPoint, ids: NewId, pieces: Set<string>): string {
	const edge = graph.edges.find(e => e.id === edgeId) ?? fail('The snapped edge disappeared. Reload and review.');
	if (samePoint(point, edge.points[0])) return edge.from; if (samePoint(point, edge.points[edge.points.length - 1])) return edge.to;
	let best = { i: -1, distance: Infinity, point };
	for (let i = 1; i < edge.points.length; i++) { const p = projection(point, edge.points[i - 1]!, edge.points[i]!, aspectOf(doc)); if (p.distance < best.distance) best = { i, distance: p.distance, point: p.point }; }
	if (best.i < 0 || best.distance > (graph.nodes.some(n => samePoint(n.point, point)) ? 2e-9 : 1e-9)) fail('The snapped edge changed. Reload and review.');
	const existing = graph.nodes.find(n => samePoint(n.point, point)) ?? graph.nodes.find(n => samePoint(n.point, best.point)), nodeId = existing?.id ?? ids('route-node'), nextId = ids('route-edge'), oldTo = edge.to;
	if (!existing) graph.nodes.push({ id: nodeId, role: 'junction', point: [...best.point] });
	else best.point = existing.point;
	const clean = (p: MapPoint[]) => p.filter((v, i) => i === 0 || !samePoint(v, p[i - 1]));
	const before = clean([...edge.points.slice(0, best.i), best.point]), after = clean([best.point, ...edge.points.slice(best.i)]);
	const remainder = { ...structuredClone(edge), id: nextId, from: nodeId, to: oldTo, points: after, lengthKm: routeLength(doc, after) };
	for (const c of graph.connections) { let at = c.from; const path: string[] = [];
		for (const id of c.edgeIds) { const e = graph.edges.find(e => e.id === id)!; const forward = e.from === at; path.push(...(id === edge.id ? forward ? [edge.id, nextId] : [nextId, edge.id] : [id])); at = forward ? e.to : e.from; }
		c.edgeIds = path;
	}
	edge.to = nodeId; edge.points = before; edge.lengthKm = routeLength(doc, before); graph.edges.push(remainder); pieces.add(nextId); return nodeId;
}
/** Embed an accepted physical corridor through the same split/node/walk authority as authoring.
 * Intersections become shared junctions; overlapping stretches reuse one edge. Accepted local
 * corridors keep their IDs, protection, shape and walks. No terrain search changes the input line. */
export function joinRouteCorridor(doc: MapDocument, graph: RouteGraph, points: readonly MapPoint[], ids: NewId): {
    walk: string[];
    created: Set<string>;
} {
    const created = new Set<string>();
    const splits = new Map<string, Set<string>>(), walk: string[] = [], aspect = aspectOf(doc);
    const cuts: {
        point: MapPoint;
        at: number;
    }[] = [{ point: points[0]!, at: 0 }, { point: points[points.length - 1]!, at: points.length - 1 }];
    for (let k = 1; k < points.length; k++) {
        const a = points[k - 1]!, b = points[k]!, dx = b[0] - a[0], dy = b[1] - a[1];
        const take = (p: MapPoint) => { const q = projection(p, a, b, aspect); if (q.distance < 2e-9 && !cuts.some(c => Math.hypot(c.point[0] - p[0], c.point[1] - p[1]) < 2e-9))
            cuts.push({ point: p, at: k - 1 + q.t }); };
        for (const edge of graph.edges)
            for (let i = 1; i < edge.points.length; i++) {
                const p = edge.points[i - 1]!, q = edge.points[i]!, ex = q[0] - p[0], ey = q[1] - p[1], det = dx * ey - dy * ex;
                // A source bend can end a shared stretch inside a receiving edge. Include
                // both input vertices before the intersection calculation, whose nearly
                // parallel determinant loses that contact after a physical transform.
                if (k > 1 && projection(points[k - 2]!, p, q, aspect).distance >= 2e-9 && projection(a, p, q, aspect).distance < 2e-9) take(a);
                if (k < points.length - 1 && projection(points[k + 1]!, p, q, aspect).distance >= 2e-9 && projection(b, p, q, aspect).distance < 2e-9) take(b);
                if (Math.abs(det) < 1e-14) {
                    take(p);
                    take(q);
                    continue;
                }
                const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / det, u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / det;
                if (t >= -1e-10 && t <= 1 + 1e-10 && u >= -1e-10 && u <= 1 + 1e-10)
                    take([a[0] + Math.max(0, Math.min(1, t)) * dx, a[1] + Math.max(0, Math.min(1, t)) * dy]);
            }
    }
    // Reuse the receiving graph's accepted point at near-coincident transformed contacts.
    // This is the continuity tolerance, not an extra node or microscopic connecting edge.
    for (const cut of cuts) {
        const node = graph.nodes.find(n => Math.hypot(n.point[0] - cut.point[0], n.point[1] - cut.point[1]) < 2e-9);
        if (node) cut.point = node.point;
    }
    cuts.sort((a, b) => a.at - b.at);
    const nodes = cuts.map(c => {
        for (const edge of [...graph.edges])
            if (edge.points.some((p, i) => i > 0 && projection(c.point, edge.points[i - 1]!, p, aspect).distance < 2e-9))
                resolveRouteAnchor(doc, graph, { type: 'edge', edgeId: edge.id, point: c.point }, ids, splits);
        return resolveRouteAnchor(doc, graph, { type: 'free', point: c.point }, ids, splits);
    });
    for (let i = 1; i < nodes.length; i++) {
        const from = nodes[i - 1]!, to = nodes[i]!;
        if (from === to)
            continue;
        const p = graph.nodes.find(n => n.id === from)!.point, q = graph.nodes.find(n => n.id === to)!.point;
        const shape = [p, ...points.filter((_, k) => k > cuts[i - 1]!.at + 1e-10 && k < cuts[i]!.at - 1e-10), q].map(v => [...v] as MapPoint).filter((v, k, line) => !k || !samePoint(v, line[k - 1]));
        const on = (v: MapPoint, line: readonly MapPoint[]) => line.some((b, k) => k > 0 && projection(v, line[k - 1]!, b, aspect).distance < 2e-9);
        const shared = graph.edges.find(e => (e.from === from && e.to === to || e.from === to && e.to === from) && e.points.every(v => on(v, shape)) && shape.every(v => on(v, e.points)));
        if (shared) {
            walk.push(shared.id);
            continue;
        }
        const id = ids('route-edge');
        created.add(id);
        graph.edges.push({ id, from, to, points: shape, lengthKm: routeLength(doc, shape), class: 'primary', origin: 'generated', placementState: 'generated', inputs: routeInputs(doc, { ...graph, nodes: graph.nodes.filter(n => n.id === from || n.id === to) }) });
        walk.push(id);
    }
    return { walk, created };
}
export function resolveRouteAnchor(doc: MapDocument, graph: RouteGraph, anchor: RouteAnchor, ids: NewId = mapId, splits = new Map<string, Set<string>>()): string {
	if (!routePoint(anchor.point)) fail('Route waypoints must be inside the map.');
	if (anchor.type === 'node') { const n = graph.nodes.find(n => n.id === anchor.nodeId); if (!n || !samePoint(n.point, anchor.point)) fail('The snapped node changed. Reload and review.'); return n.id; }
	if (anchor.type === 'edge') {
		// A preceding waypoint can have split this same edge; find the surviving piece containing this point.
		const source = graph.edges.find(e => e.id === anchor.edgeId); if (!source) fail('The snapped edge disappeared.');
		const pieces = splits.get(anchor.edgeId) ?? new Set([source.id]); splits.set(anchor.edgeId, pieces);
		const piece = graph.edges.find(e => pieces.has(e.id) && e.points.slice(1).some((p, i) => projection(anchor.point, e.points[i]!, p, aspectOf(doc)).distance < 1e-9));
		if (!piece) fail('The snapped position is not on that edge. Reload and review.');
		return splitEdge(doc, graph, piece.id, anchor.point, ids, pieces);
	}
	if (anchor.type === 'location') {
		const existing = graph.nodes.find(n => n.objectId === anchor.objectId); if (existing) { if (!samePoint(existing.point, anchor.point)) fail('This Location’s route endpoint needs review before reuse.'); return existing.id; }
		const object = doc.objects.find(o => o.id === anchor.objectId); if (object?.geometry?.type !== 'point' || !samePoint(object.geometry.point, anchor.point) || object.needsAttention) fail('The attached Location changed or needs repair.');
	}
	const existing = graph.nodes.find(n => samePoint(n.point, anchor.point)); if (existing) return existing.id;
	const node: RouteNode = { id: ids('route-node'), role: anchor.type === 'location' ? 'location' : anchor.type === 'border' ? 'border' : 'waypoint', point: [...anchor.point], ...(anchor.type === 'location' ? { objectId: anchor.objectId } : {}) };
	graph.nodes.push(node); return node.id;
}
const corridor = (edge: RouteEdge) => edge.placementState === 'pinned' || edge.origin === 'authored' ? ROUTE_REUSE.pinned : ROUTE_REUSE.generated;
/** An edge whose shape came from the terrain engine, so an explicit edit of one of its nodes finds that shape again. */
const terrainShaped = (edge: RouteEdge) => edge.routedByTerrain === true || edge.origin === 'generated';
/** Every accepted edge a manual route runs along becomes the author's: Pinned, and never moved by generation. */
function claim(graph: RouteGraph, edgeIds: readonly string[], routeClass?: RouteClass): void {
	for (const id of edgeIds) { const edge = graph.edges.find(e => e.id === id)!; if (edge.origin === 'generated') { edge.routedByTerrain = true; delete edge.load; } edge.origin = 'authored'; edge.placementState = 'pinned';
		if (routeClass && ROUTE_CLASSES.indexOf(routeClass) < ROUTE_CLASSES.indexOf(edge.class)) edge.class = routeClass;
	}
}
/** Terrain-routes each (from, to) pair of nodes with the engine automatic generation uses. The pairs are the mandatory
 * anchors of one edit in order, so a later stretch never retraces an earlier one. Returns each pair's walk of edge IDs
 * and the edges that are new. */
function routeOverTerrain(document: MapDocument, graph: RouteGraph, pairs: readonly (readonly [string, string])[], classes: readonly RouteClass[], ids: NewId, describe: (pair: number) => string, removed: readonly { id: string; from: string; to: string }[] = [], avoid: ReadonlySet<string> = new Set(), force = false, journeys?: readonly ReadonlySet<string>[]): { walks: string[][]; created: Set<string> } {
	const ground = routeGround(document);
	const build = (relax: number) => new RouteNet(document, graph, edge => (routeSourceCurrent(document, edge) || routeGeometryOnGround(ground, edge.points)) ? corridor(edge) : relax && routeGeometryOnGround(ground, edge.points, relax) ? 1 : Infinity, { relax });
	let net = build(0), paths: number[][] = [], exception = '';
	const search = (relax: number): boolean => {
		if (relax) net = build(relax); paths = []; const forbidden = new Set<number>();
	// A rerouted stretch may cross the rest of its own connection at a junction, never run along it.
	for (const [key, edgeId] of net.along) if (avoid.has(edgeId)) forbidden.add(key);
	net.limit = net.size * (12 + 12 * pairs.length);
	for (const [k, [from, to]] of pairs.entries()) {
		const a = net.nodeVertex.get(from)!, b = net.nodeVertex.get(to)!, maxKm = net.km(a, b) * 1.65 + ground.spacingKm * 3;
		const taken = new Set(forbidden);
		// Distinct journeys can converge on one new corridor. Only stretches of the same journey must not retrace.
		paths.forEach((path, i) => { if (!journeys || [...journeys[k]!].some(id => journeys[i]!.has(id))) for (const key of net.keys(path)) taken.add(key); });
		// Mandatory waypoints cannot be visited ahead of time by another stretch.
		const avoidNodes = new Set(pairs.flatMap(pair => [...pair]).filter(id => id !== from && id !== to).map(id => net.nodeVertex.get(id)!));
		const path = net.findDirect(a, b, taken, { avoid: avoidNodes, ...(force ? { maxKm } : {}) });
		if (!path) {
			const reason = terrainFailure(ground, graph.nodes.find(n => n.id === from)!.point, graph.nodes.find(n => n.id === to)!.point);
			exception = `No land route joins ${describe(k)}: ${reason}.`;
			return false;
		}
		net.commit(path); paths.push(path);
	}
	return true;
	};
	let relaxed = 0;
	if (!search(0)) {
		if (!force) throw new ManualRouteFailure(exception);
		for (relaxed = 1; relaxed <= 3 && !search(relaxed); relaxed++) { /* Increase only the constraints necessary for a bounded path. */ }
		if (relaxed > 3) fail(`${exception} A forced route also cannot satisfy the mandatory waypoints, bounded detour and protected topology. Choose another waypoint.`);
	}
	const built = assembleRoutes(document, graph, net, paths, { origin: 'authored', placementState: 'pinned', routed: true, roles: false, classOf: k => classes[k]!, node: () => ids('route-node'), edge: () => ids('route-edge'), removed });
	const created = new Set(built.created); for (const [k, walk] of built.walks.entries()) claim(graph, walk, classes[k]);
	if (relaxed) for (const id of new Set(built.walks.flat())) { const edge = graph.edges.find(e => e.id === id)!; edge.terrainException = `${['', 'Impassable cliffs', 'Water or impassable cliffs', 'Foreign ground, water or impassable cliffs'][relaxed]} allowed to reach the chosen waypoints within a bounded detour.`; }
	return { walks: built.walks, created };
}
/** All waypoints become intentional graph anchors; sites along a terrain path do not. With `terrain`, each stretch between
 * consecutive anchors follows the ground by the generation engine's costs and joins corridors already there; without
 * it, each stretch is the exact straight segment the author drew. Either way the result is Authored and Pinned. */
export function authorRoute(doc: MapDocument, anchors: readonly RouteAnchor[], routeClass: RouteClass | readonly RouteClass[], ids: NewId = mapId, terrain = false, force = false): { document: MapDocument; connectionId: string } {
	const classes = typeof routeClass === 'string' ? anchors.slice(1).map(() => routeClass) : routeClass;
	if (anchors.length < 2 || anchors.length > 1000 || classes.length !== anchors.length - 1 || !classes.every(c => (ROUTE_CLASSES as readonly unknown[]).includes(c))) fail('Choose at least two route waypoints and a valid class for each segment.');
	const { document, graph } = workingRoutes(doc, ids), splits = new Map<string, Set<string>>(), nodes = anchors.map(a => resolveRouteAnchor(document, graph, a, ids, splits));
	for (let i = 1; i < nodes.length; i++) { const previous = nodes.indexOf(nodes[i]!); if (previous < i) fail(`Waypoint ${i + 1} repeats waypoint ${previous + 1}. Choose a different endpoint; one connection cannot revisit a node.`); }
	const from = nodes[0]!, to = nodes[nodes.length - 1]!;
	const existing = graph.connections.find(c => c.from === from && c.to === to || c.from === to && c.to === from);
	if (existing) { existing.edgeIds = []; delete existing.attempt; pruneUnusedRoutes(graph, new Set(nodes)); }
	const edgeIds: string[] = terrain ? routeOverTerrain(document, graph, nodes.slice(1).map((to, i) => [nodes[i]!, to] as const), classes, ids, k => `waypoint ${k + 1} and waypoint ${k + 2}`, [], new Set(), force).walks.flat() : [];
	if (new Set(edgeIds).size !== edgeIds.length) fail('This route would run along the same stretch twice. Choose another position for the last waypoint.');
	if (!terrain) for (let i = 1; i < nodes.length; i++) {
		const a = nodes[i - 1]!, b = nodes[i]!, shared = graph.edges.find(e => e.from === a && e.to === b || e.from === b && e.to === a);
		if (shared) { claim(graph, [shared.id], classes[i - 1]); edgeIds.push(shared.id); continue; }
		const points = [graph.nodes.find(n => n.id === a)!.point, graph.nodes.find(n => n.id === b)!.point].map(p => [...p] as MapPoint), id = ids('route-edge');
		graph.edges.push({ id, from: a, to: b, points, lengthKm: routeLength(document, points), class: classes[i - 1]!, origin: 'authored', placementState: 'pinned',
			inputs: routeInputs(document, { ...graph, nodes: graph.nodes.filter(n => n.id === a || n.id === b) }) }); edgeIds.push(id);
	}
	const connectionId = existing?.id ?? ids('route-connection');
	if (existing) Object.assign(existing, { from, to, policy: 'required', origin: 'authored', edgeIds });
	else graph.connections.push({ id: connectionId, from, to, policy: 'required', origin: 'authored', edgeIds });
	for (const n of graph.nodes) if (n.role === 'waypoint' && graph.edges.filter(e => e.from === n.id || e.to === n.id).length > 2) n.role = 'junction';
	return { document: validateRouteProposal(document), connectionId };
}
export type RouteEdit = { type: 'move'; index: number; point: MapPoint } | { type: 'add'; index: number; point: MapPoint } | { type: 'remove'; index: number }
	| { type: 'reconnect'; index: number; anchor: RouteAnchor } | { type: 'reroute' } | { type: 'waypoint'; index: number; point: MapPoint };
/** Replaces each edge by the terrain route between its two nodes, as they are now. Only these edges change: every other
 * edge and the rest of every connection keep their geometry. An edge keeps its ID on its first new stretch; where the
 * new route joins another corridor, its connections walk that corridor between the junctions. */
function reroute(document: MapDocument, graph: RouteGraph, edges: readonly RouteEdge[], force = false, waypoint?: { edgeId: string; index: number; point: MapPoint }, mandatory?: ReadonlyMap<string, readonly MapPoint[]>): string[][] {
	if (edges.some(edge => edge.lineage)) fail('A linked route anchor’s edge cannot be rerouted here.');
	const ends = edges.map(edge => ({ id: edge.id, from: edge.from, to: edge.to })); graph.edges = graph.edges.filter(edge => !edges.includes(edge));
	const chains = edges.map(edge => {
		const middle = mandatory?.get(edge.id)?.map(p => [...p] as MapPoint) ?? (terrainShaped(edge) ? [] : edge.points.slice(1, -1).map(p => [...p] as MapPoint));
		if (waypoint?.edgeId === edge.id) {
			if (!terrainShaped(edge) && waypoint.index > 0 && waypoint.index < edge.points.length - 1) middle[waypoint.index - 1] = waypoint.point;
			else middle.push(waypoint.point);
		}
		return [edge.from, ...middle.map(point => resolveRouteAnchor(document, graph, { type: 'free', point })), edge.to];
	});
	const pairs = chains.flatMap(chain => chain.slice(1).map((to, i) => [chain[i]!, to] as const));
	const classes = chains.flatMap((chain, i) => chain.slice(1).map(() => edges[i]!.class));
	const journeys = chains.flatMap((chain, i) => { const uses = new Set([`edge:${edges[i]!.id}`, ...graph.connections.filter(c => c.edgeIds.includes(edges[i]!.id)).map(c => c.id)]); return chain.slice(1).map(() => uses); });
	const built = routeOverTerrain(document, graph, pairs, classes, mapId, () => 'the chosen route nodes', ends,
		new Set(graph.connections.filter(c => c.edgeIds.some(id => ends.some(end => end.id === id))).flatMap(c => c.edgeIds)), force, journeys);
	let at = 0;
	const created = built.created, walks = chains.map(chain => { const walk = built.walks.slice(at, at + chain.length - 1).flat(); at += chain.length - 1; return walk; });
	const renamed = new Map<string, string>();
	walks.forEach((walk, k) => {
		const first = walk.find(id => created.has(id) && !renamed.has(id));
		if (!first) return; // Existing indirect connectivity satisfies an explicit request without duplicate geometry.
		renamed.set(first, ends[k]!.id); graph.edges.find(edge => edge.id === first)!.id = ends[k]!.id;
	});
	const final = walks.map(walk => walk.map(id => renamed.get(id) ?? id));
	// A named road keeps its name however it is reshaped; a corridor the new course joins keeps its own.
	walks.forEach((walk, k) => { const name = edges[k]!.name; if (name) for (const id of walk) if (created.has(id)) graph.edges.find(edge => edge.id === (renamed.get(id) ?? id))!.name = name; });
	for (const c of graph.connections) {
		let at = c.from; const walk: string[] = [];
		for (const id of c.edgeIds) {
			const k = ends.findIndex(end => end.id === id), other = k < 0 ? graph.edges.find(edge => edge.id === id)! : ends[k]!, forward = other.from === at;
			walk.push(...(k < 0 ? [id] : forward ? final[k]! : [...final[k]!].reverse())); at = forward ? other.to : other.from;
		}
		if (new Set(walk).size !== walk.length) fail(`This change would make connection ${c.id} run along the same stretch twice. Choose another position.`);
		c.edgeIds = walk;
	}
	for (const n of graph.nodes) if (n.role === 'waypoint' && graph.edges.filter(e => e.from === n.id || e.to === n.id).length > 2) n.role = 'junction';
	return final;
}
/** Explicit repair of one connected selected subgraph. Locations, external attachments, lineage and intent endpoints
 * stay fixed; selected local shape/waypoints and redundant branches are replaced, including protected local fragments.
 * A selected linked course remains fixed infrastructure the local replacements can reuse.
 * Degree-two terrain continuations are included so selecting adjacent pieces repairs their meaningful corridor.
 * The caller previews and confirms this protected geometry edit before the normal guarded write. */
export function mergeRouteGeometry(doc: MapDocument, edgeIds: ReadonlySet<string>, force = false): { document: MapDocument; edgeIds: string[] } {
	if (edgeIds.size < 2) fail('Select at least two connected route fragments to merge.');
	const { document, graph } = workingRoutes(doc), before = routesLayer(doc)!.routes!, edges = new Map(graph.edges.map(e => [e.id, e]));
	if ([...edgeIds].some(id => !edges.has(id))) fail('A selected route disappeared. Reload and review.');
	const incident = new Map<string, RouteEdge[]>();
	for (const edge of graph.edges) for (const id of [edge.from, edge.to]) { const list = incident.get(id) ?? []; list.push(edge); incident.set(id, list); }
	const nodes = new Map(graph.nodes.map(n => [n.id, n])), ends = new Set(graph.connections.flatMap(c => [c.from, c.to])), selected = new Set(edgeIds), queue = [...selected];
	for (let i = 0; i < queue.length; i++) for (const at of [edges.get(queue[i]!)!.from, edges.get(queue[i]!)!.to]) {
		const node = nodes.get(at)!, adjoining = incident.get(at)!;
		if (node.objectId || node.lineage || ends.has(at) || adjoining.length !== 2) continue;
		for (const next of adjoining) if (!selected.has(next.id) && terrainShaped(next) && !next.lineage) { selected.add(next.id); queue.push(next.id); }
	}
	const fixed = new Set([...selected].filter(id => !!edges.get(id)!.lineage));
	if ([...fixed].some(id => !routeSourceCurrent(document, edges.get(id)!))) fail('Linked route geometry needs review. Sync its source course before merging.');
	const local = new Set([...selected].filter(id => !fixed.has(id)));
	if (!local.size) fail('Linked route geometry cannot be reshaped here. Include a local route to merge onto the fixed shared course.');
	const reached = new Set<string>(), pending = [edges.get(queue[0]!)!.from];
	for (let i = 0; i < pending.length; i++) for (const edge of incident.get(pending[i]!) ?? []) if (selected.has(edge.id) && !reached.has(edge.id)) { reached.add(edge.id); pending.push(edge.from === pending[i] ? edge.to : edge.from); }
	if (reached.size !== selected.size) fail('Select fragments that connect into one corridor or tangle. Include the pieces joining them.');
	const boundary = new Set(pending.filter(id => { const node = nodes.get(id)!; return !!node.objectId || !!node.lineage || ends.has(id) || incident.get(id)!.some(e => !selected.has(e.id) || fixed.has(e.id)); }));
	const replacements = new Map<string, RouteEdge>(), reserved = new Set<string>();
	const corridor = (from: string, to: string, ids: readonly string[]): string => {
		if (from === to) fail('This tangle closes on one anchor. Select a corridor between two Locations or junctions.');
		const key = [from, to].sort().join(':'); const existing = replacements.get(key); if (existing) return existing.id;
		const pieces = ids.map(id => edges.get(id)!), template = pieces.find(e => !reserved.has(e.id)) ?? pieces[0]!, id = reserved.has(template.id) ? mapId('route-edge') : template.id; reserved.add(id);
		const classes = new Map<RouteClass, number>(); for (const piece of pieces) classes.set(piece.class, (classes.get(piece.class) ?? 0) + piece.lengthKm);
		const routeClass = [...classes].sort((a, b) => b[1] - a[1] || ROUTE_CLASSES.indexOf(a[0]) - ROUTE_CLASSES.indexOf(b[0]))[0]![0];
		const points: MapPoint[] = [[...nodes.get(from)!.point], [...nodes.get(to)!.point]];
		replacements.set(key, { ...template, id, from, to, points, lengthKm: routeLength(document, points), class: routeClass, routedByTerrain: true }); return id;
	};
	for (const connection of graph.connections) {
		if (!connection.edgeIds.some(id => local.has(id))) continue;
		const walk: string[] = []; let at = connection.from, start = at, run: string[] = [];
		for (const id of connection.edgeIds) {
			const edge = edges.get(id)!, next = edge.from === at ? edge.to : edge.from;
			if (local.has(id)) { if (!run.length) start = at; run.push(id); if (boundary.has(next)) { walk.push(corridor(start, next, run)); run = []; } }
			else { if (run.length) fail('A route attachment inside the selection must remain fixed.'); walk.push(id); }
			at = next;
		}
		if (run.length) fail('A selected journey has no fixed endpoint.');
		connection.edgeIds = walk; connection.origin = 'authored';
	}
	// A selected unused protected corridor can still be repaired when its two attachments determine the request.
	if (!replacements.size) {
		const terminals = [...new Set(pending)].filter(id => boundary.has(id) || incident.get(id)!.filter(e => selected.has(e.id)).length === 1);
		if (terminals.length !== 2) fail('Select a used route tangle or a corridor with two endpoints.');
		const [from, to] = terminals as [string, string], existing = graph.connections.find(c => c.from === from && c.to === to || c.from === to && c.to === from);
		if (existing?.policy === 'blocked') fail('These endpoints have a Blocked connection. Change its policy before merging.');
		const id = corridor(from, to, queue.filter(id => local.has(id)));
		if (existing) { existing.edgeIds = [id]; existing.origin = 'authored'; delete existing.attempt; }
		else { const connectionId = mapId('route-connection'); graph.connections.push({ id: connectionId, from, to, edgeIds: [id], policy: 'required', origin: 'authored' }); }
	}
	graph.edges = [...graph.edges.filter(e => !local.has(e.id)), ...replacements.values()]; pruneUnusedRoutes(graph);
	const walks = reroute(document, graph, [...replacements.values()], force); pruneUnusedRoutes(graph);
	refreshRouteLoads(document, graph, changedRouteUsage(before, graph), before); validateRouteProposal(document);
	return { document, edgeIds: [...new Set(walks.flat())] };
}
/** A drag reshapes the corridor between meaningful anchors, not a single mesh fragment. Collapse only private
 * degree-two routing nodes; Locations, junctions, intent endpoints, lineage and other authored waypoints stay fixed.
 * The old corridor is removed before the router is built, so it cannot attract the replacement back into a hairpin. */
function rerouteDraggedCorridors(document: MapDocument, graph: RouteGraph, selected: RouteEdge, edit: { type: 'move' | 'waypoint'; index: number; point: MapPoint }, force: boolean): string[] {
	type Part = { edge: RouteEdge; forward: boolean };
	const incident = new Map<string, RouteEdge[]>();
	for (const edge of graph.edges) for (const id of [edge.from, edge.to]) { const list = incident.get(id); if (list) list.push(edge); else incident.set(id, [edge]); }
	const endpoints = new Set(graph.connections.flatMap(c => [c.from, c.to]));
	const moving = edit.type === 'move' && (edit.index === 0 || edit.index === selected.points.length - 1) ? edit.index === 0 ? selected.from : selected.to : undefined;
	const fixed = (id: string) => { const node = graph.nodes.find(n => n.id === id)!; return id === moving || !!node.objectId || !!node.lineage || node.role === 'waypoint' || endpoints.has(id) || incident.get(id)?.length !== 2; };
	const extend = (at: string, before: RouteEdge): Part[] => {
		const result: Part[] = [], seen = new Set([before.id]), routeClass = before.class;
		while (!fixed(at)) {
			const next = incident.get(at)!.find(e => e.id !== before.id)!;
			if (next.class !== routeClass || next.lineage) break;
			if (seen.has(next.id)) fail('This closed corridor needs a fixed endpoint before it can be reshaped.');
			const forward = next.from === at; result.push({ edge: next, forward }); seen.add(next.id); at = forward ? next.to : next.from; before = next;
		}
		return result;
	};
	let corridors: Part[][];
	if (moving) {
		const node = graph.nodes.find(n => n.id === moving)!;
		if (node.objectId || node.lineage) fail('Move an attached Location through its placement controls; linked route anchors cannot move here.');
		corridors = incident.get(moving)!.map(edge => { const forward = edge.from === moving; return [{ edge, forward }, ...extend(forward ? edge.to : edge.from, edge)]; });
		node.point = [...edit.point]; node.role = incident.get(moving)!.length > 2 ? 'junction' : 'waypoint';
	} else corridors = [[...extend(selected.from, selected).reverse().map(p => ({ edge: p.edge, forward: !p.forward })), { edge: selected, forward: true }, ...extend(selected.to, selected)]];
	const replacements = new Map<string, string>(), changed: RouteEdge[] = [], mandatory = new Map<string, MapPoint[]>();
	for (const parts of corridors) {
		if (parts.some(p => p.edge.lineage)) fail('A linked route anchor’s edge cannot be reshaped here.');
		const first = parts[0]!, last = parts[parts.length - 1]!, from = first.forward ? first.edge.from : first.edge.to, to = last.forward ? last.edge.to : last.edge.from;
		const template = parts.find(p => p.edge.id === selected.id)?.edge ?? first.edge, points: MapPoint[] = [], anchors: MapPoint[] = [];
		for (const { edge, forward } of parts) {
			if (replacements.has(edge.id)) fail('This edit would visit the same corridor twice. Choose another waypoint.');
			replacements.set(edge.id, template.id);
			const shape = forward ? edge.points : [...edge.points].reverse(); points.push(...shape.slice(points.length ? 1 : 0).map(p => [...p] as MapPoint));
			if (!moving && edge.id === selected.id) {
				if (terrainShaped(edge)) anchors.push([...edit.point]);
				else { const exact = shape.slice(1, -1).map(p => [...p] as MapPoint); if (edit.index > 0 && edit.index < edge.points.length - 1) exact[edit.index - 1] = [...edit.point]; else exact.unshift([...edit.point]); anchors.push(...exact); }
			} else if (!terrainShaped(edge)) anchors.push(...shape.slice(1, -1).map(p => [...p] as MapPoint));
		}
		points[0] = [...graph.nodes.find(n => n.id === from)!.point]; points[points.length - 1] = [...graph.nodes.find(n => n.id === to)!.point];
		changed.push({ ...template, id: template.id, from, to, points, lengthKm: routeLength(document, points), routedByTerrain: true }); mandatory.set(template.id, anchors);
	}
	for (const connection of graph.connections) {
		for (const parts of corridors) { const count = parts.filter(p => connection.edgeIds.includes(p.edge.id)).length; if (count && count !== parts.length) fail('A connection ends inside this corridor. Review its anchors before editing.'); }
		connection.edgeIds = connection.edgeIds.map(id => replacements.get(id) ?? id).filter((id, i, walk) => !i || id !== walk[i - 1]);
	}
	graph.edges = [...graph.edges.filter(e => !replacements.has(e.id)), ...changed]; pruneUnusedRoutes(graph);
	reroute(document, graph, changed, force, undefined, mandatory); pruneUnusedRoutes(graph);
	return [...replacements.keys()];
}
/** Terrain drags reshape incident corridors between fixed anchors through the mandatory drop point. Legacy exact
 * moves update a free node and all incident edges atomically. Reconnection changes a terminal
 * edge's attachment and intent endpoints, preserving Location placement and surviving walks. A terrain-shaped edge
 * whose node moves or reconnects is routed again between its nodes; an exact edge only moves the vertex edited, and
 * editing an interior vertex makes any edge exact. `reroute` is the explicit request to follow the ground. */
export function editRouteGeometry(doc: MapDocument, edgeId: string, edit: RouteEdit, force = false, terrain = false): MapDocument {
	const { document, graph } = workingRoutes(doc, mapId), edge = graph.edges.find(e => e.id === edgeId) ?? fail('The route disappeared.');
	const finish = (changed: readonly string[]) => {
		const before = routesLayer(doc)!.routes!, intents = new Set(before.connections.filter(c => c.edgeIds.some(id => changed.includes(id))).map(c => c.id));
		// Geometry edits establish an authored decision while retaining pair policy and connection identity.
		for (const c of graph.connections) if (intents.has(c.id)) c.origin = 'authored';
		refreshRouteLoads(document, graph, changedRouteUsage(before, graph), before); return validateRouteProposal(document);
	};
	if (edit.type === 'reroute') { reroute(document, graph, [edge], force); return finish([edgeId]); }
	if (!Number.isInteger(edit.index) || edit.index < 0 || edit.index >= edge.points.length) fail('Select a valid route vertex.');
	if (edit.type !== 'remove' && !routePoint(edit.type === 'reconnect' ? edit.anchor.point : edit.point)) fail('Route vertices must be inside the map.');
	if (terrain && (edit.type === 'move' || edit.type === 'waypoint')) return finish(rerouteDraggedCorridors(document, graph, edge, edit, force));
	if (edit.type === 'waypoint') { reroute(document, graph, [edge], force, { edgeId, index: edit.index, point: edit.point }); return finish([edgeId]); }
	let changed = [edge];
	if (edit.type === 'reconnect') {
		if (edit.index !== 0 && edit.index !== edge.points.length - 1) fail('Only an endpoint can reconnect to the graph.');
		const oldId = edit.index === 0 ? edge.from : edge.to, old = graph.nodes.find(n => n.id === oldId)!;
		if (old.lineage) fail('This endpoint is a linked route anchor and cannot reconnect here.');
		if (edit.anchor.type === 'edge' && edit.anchor.edgeId === edge.id) fail('An endpoint cannot reconnect to the interior of its own edge. Insert or move an interior vertex instead.');
		const target = resolveRouteAnchor(document, graph, edit.anchor, mapId, new Map());
		if (target === oldId) return doc;
		// Reconnection changes this edge only. Every walk using it must terminate at the
		// replaced end; an interior junction cannot be detached from a surviving walk.
		for (const c of graph.connections.filter(c => c.edgeIds.includes(edge.id))) {
			if (c.from === oldId && c.edgeIds[0] === edge.id) c.from = target;
			else if (c.to === oldId && c.edgeIds[c.edgeIds.length - 1] === edge.id) c.to = target;
			else fail(`Cannot reconnect this junction: connection ${c.id} passes through it. Move the shared junction or edit a terminal edge instead.`);
		}
		if (edit.index === 0) edge.from = target; else edge.to = target;
		edge.points[edit.index] = [...graph.nodes.find(n => n.id === target)!.point];
		// Retain stable Location identity even when its last edge is detached, so a later
		// reconnection reuses that node rather than manufacturing a new Location endpoint.
		if (!old.objectId && !graph.edges.some(e => e.from === oldId || e.to === oldId) && !graph.connections.some(c => c.from === oldId || c.to === oldId)) graph.nodes = graph.nodes.filter(n => n.id !== oldId);
		const attached = routeInputs(document, { ...graph, nodes: graph.nodes.filter(n => n.id === edge.from || n.id === edge.to) });
		edge.inputs.locations = attached.locations;
		const junction = graph.nodes.find(n => n.id === target)!;
		if (junction.role === 'waypoint' && graph.edges.filter(e => e.from === target || e.to === target).length > 2) junction.role = 'junction';
	} else if (edit.type === 'move' && (edit.index === 0 || edit.index === edge.points.length - 1)) {
		const node = graph.nodes.find(n => n.id === (edit.index === 0 ? edge.from : edge.to))!;
		if (node.objectId || node.lineage) fail('Move an attached Location through its placement controls; linked route anchors cannot move here.');
		node.point = [...edit.point]; changed = graph.edges.filter(e => e.from === node.id || e.to === node.id);
		for (const e of changed) { if (e.from === node.id) e.points[0] = [...edit.point]; if (e.to === node.id) e.points[e.points.length - 1] = [...edit.point]; }
	} else if (edit.type === 'move') edge.points[edit.index] = [...edit.point];
	else if (edit.type === 'add') { if (edit.index >= edge.points.length - 1) fail('Add a vertex between existing vertices.'); edge.points.splice(edit.index + 1, 0, [...edit.point]); }
	else { if (edit.index === 0 || edit.index === edge.points.length - 1) fail('Removing an endpoint would break graph connections.'); edge.points.splice(edit.index, 1); }
	const node = edit.type === 'reconnect' || edit.type === 'move' && (edit.index === 0 || edit.index === edge.points.length - 1), shaped = node ? changed.filter(e => terrain || terrainShaped(e)) : [];
	for (const e of changed) { if (!node) delete e.routedByTerrain; if (e.origin === 'generated') delete e.load; e.origin = 'authored'; e.placementState = 'pinned'; e.lengthKm = routeLength(document, e.points); }
	// Only the stretches that meet the edited node are routed again; exact edges there keep the single moved vertex.
	if (shaped.length) reroute(document, graph, shaped, force);
	return finish(changed.map(e => e.id));
}
export function routeEditConnections(doc: MapDocument, edgeId: string, edit?: RouteEdit): string[] {
	const graph = routesLayer(doc)?.routes, edge = graph?.edges.find(e => e.id === edgeId); if (!graph || !edge) return [];
	const node = edit?.type === 'move' && edit.index === 0 ? edge.from : edit?.type === 'move' && edit.index === edge.points.length - 1 ? edge.to : undefined;
	const edges = new Set(graph.edges.filter(e => e.id === edgeId || node && (e.from === node || e.to === node)).map(e => e.id));
	return graph.connections.filter(c => c.edgeIds.some(id => edges.has(id))).map(c => c.id);
}
