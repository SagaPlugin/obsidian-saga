import type { MapDocument, MapPoint } from '../maps-model';
import { sameMapData } from '../maps-model';
import { hash } from '../maps-primitives';
import { ROUTE_CLASSES, routeSourceCurrent, protectedRouteEdge, routeGroundCurrent, routeInputs, routeLength, routesLayer, samePoint, validateRouteIntersections, type RouteClass, type RouteConnection, type RouteEdge, type RouteGraph } from './maps-routes';
import { assembleRoutes, RouteNet, ROUTE_REUSE, routeGeometryOnGround, routeGround } from './maps-route-terrain';
import { resolveRouteAnchor, validateRouteProposal, workingRoutes, type RouteAnchor } from './maps-route-authoring';
import { v2LayerKey } from '../landscape/maps-v2-recipe';

export interface RouteUpdateReport { reroutedEdges: number; connections: number; classifiedEdges: number; searches: number; expansions: number; review: string[]; }
export interface RouteUpdateOptions { canProceed?: () => boolean; report?: (report: RouteUpdateReport) => void; /** Consumes the persisted Routes seed/salt, never a new random stream for a local move. */ routingKey?: string; /** A whole Routes plan will replace generated paths itself. */ deferGenerated?: boolean; followBindings?: boolean; /** Explicit policy-change preview; its caller must confirm before saving. */ allowProtected?: boolean; }
/** Explicit whole-map route deletion, distinct from removing a corridor while retaining pair policy.
 * Drop the layer itself so no nodes, empty intents, failed attempts or generation references survive.
 * This small private proposal shares all non-route geometry; its caller confirms and uses the guarded store. */
export function purgeRoutes(doc: MapDocument): MapDocument {
	const removed = new Set(doc.layers.filter(layer => layer.kind === 'routes').map(layer => layer.id));
	if (!removed.size) return doc;
	return { ...doc, layers: doc.layers.filter(layer => !removed.has(layer.id)),
		views: doc.views.map(view => ({ ...view, visibleLayers: view.visibleLayers.filter(id => !removed.has(id)) })) };
}
/** Deliberate map-object removal keeps accepted corridors and endpoint IDs at their physical
 * positions. The former Location becomes an ordinary waypoint, with no dangling object input. */
export function releaseRouteLocation(doc: MapDocument, objectId: string): MapDocument {
	const original = routesLayer(doc)?.routes;
	if (!original || !original.nodes.some(n => n.objectId === objectId) && !original.edges.some(e => e.inputs.locations.some(ref => ref.objectId === objectId))
		&& !original.connections.some(c => c.attempt?.inputs.locations.some(ref => ref.objectId === objectId))) return doc;
	const { document, graph } = workingRoutes(doc), ends = new Set(graph.nodes.filter(n => n.objectId === objectId).map(n => n.id));
	for (const node of graph.nodes) if (node.objectId === objectId) { delete node.objectId; node.role = 'waypoint'; }
	for (const edge of graph.edges) edge.inputs.locations = edge.inputs.locations.filter(ref => ref.objectId !== objectId);
	for (const connection of graph.connections) {
		if (ends.has(connection.from) || ends.has(connection.to)) delete connection.demand;
		if (connection.attempt) connection.attempt.inputs.locations = connection.attempt.inputs.locations.filter(ref => ref.objectId !== objectId);
	}
	pruneUnusedRoutes(graph); const affected = changedRouteUsage(original, graph);
	for (const connection of graph.connections) if (ends.has(connection.from) || ends.has(connection.to)) connection.edgeIds.forEach(id => affected.add(id));
	for (const edge of graph.edges) if (ends.has(edge.from) || ends.has(edge.to)) affected.add(edge.id);
	refreshRouteLoads(document, graph, affected, original);
	return validateRouteProposal(document);
}
const reportOf = (): RouteUpdateReport => ({ reroutedEdges: 0, connections: 0, classifiedEdges: 0, searches: 0, expansions: 0, review: [] });
function checkpoint(options: RouteUpdateOptions): void { if (options.canProceed && !options.canProceed()) throw new Error('Route update cancelled or stale. No output was committed.'); }
/** Proposal-local deterministic IDs. Existing IDs are skipped, never renamed. */
export function routeUpdateIds(doc: MapDocument, graph: RouteGraph, purpose: string): (prefix: string) => string {
	const taken = new Set([doc.mapId, ...doc.layers.flatMap(l => [l.id, ...l.features.map(f => f.id)]), ...doc.objects.map(o => o.id), ...doc.views.map(v => v.id), ...graph.nodes.map(n => n.id), ...graph.edges.map(e => e.id), ...graph.connections.map(c => c.id)]);
	const stamp = hash(`${doc.generator.seed}:${purpose}`).toString(36); let counter = 0;
	return prefix => { for (;;) { const id = `gr-${stamp}-${prefix}-${counter++}`; if (!taken.has(id)) { taken.add(id); return id; } } };
}
/** Intent traffic rather than all hypothetical destination pairs: a local change contributes only to
 * walks it changes. Absolute thresholds avoid reclassifying an unrelated corridor when the maximum load changes. */
export function refreshRouteLoads(doc: MapDocument, graph: RouteGraph, affected?: ReadonlySet<string>, previous?: RouteGraph): number {
	const nodes = new Map(graph.nodes.map(n => [n.id, n])), objects = new Map(doc.objects.map(o => [o.id, o])), edges = new Map(graph.edges.map(e => [e.id, e]));
	const kind = (id: string) => nodes.get(id)?.crossing ? 'city' : objects.get(nodes.get(id)?.objectId ?? '')?.kind.toLowerCase().replace(/\s+/gu, '-');
	const weight = (id: string) => { const object = objects.get(nodes.get(id)?.objectId ?? ''); return (kind(id) === 'city' ? 1 : kind(id) === 'village' || kind(id) === 'settlement' ? .35 : .15) * [1.3, 1, .8][(object?.importance ?? 2) - 1]!; };
	const selected = affected ? new Set(affected) : undefined;
	const seeds = selected ? new Set([...graph.edges, ...(previous?.edges ?? [])].filter(e => selected.has(e.id)).flatMap(e => [e.from, e.to])) : undefined;
	const majorEdges = majorRouteEdges(doc, graph, seeds);
	if (selected && previous) {
		const formerMajor = majorRouteEdges(doc, previous, seeds);
		for (const id of new Set([...formerMajor, ...majorEdges])) if (formerMajor.has(id) !== majorEdges.has(id)) selected.add(id);
		const formerDegree = new Map<string, number>(), currentDegree = new Map<string, number>();
		for (const [g, counts] of [[previous, formerDegree], [graph, currentDegree]] as const) for (const e of g.edges) for (const id of [e.from, e.to]) counts.set(id, (counts.get(id) ?? 0) + 1);
		for (const e of graph.edges) if ([e.from, e.to].some(id => ['site', 'natural-feature'].includes(kind(id) ?? '') && (formerDegree.get(id) === 1) !== (currentDegree.get(id) === 1))) selected.add(e.id);
	}
	const traffic = new Map<string, { load: number; major: boolean; minorAccess: boolean }>(), degree = new Map<string, number>();
	for (const e of graph.edges) { degree.set(e.from, (degree.get(e.from) ?? 0) + 1); degree.set(e.to, (degree.get(e.to) ?? 0) + 1); }
	const extent = doc.generator.v2!.recipe.extent, half = Math.hypot(extent.widthKm, extent.heightKm) / 2;
	for (const c of graph.connections) {
		if (c.policy === 'blocked' || !c.edgeIds.length) continue;
		if (selected && !c.edgeIds.some(id => selected.has(id))) continue;
		const length = c.edgeIds.reduce((km, id) => km + (edges.get(id)?.lengthKm ?? 0), 0), flow = (c.demand?.weight ?? weight(c.from) * weight(c.to)) / (1 + length / half), major = c.demand?.major ?? (kind(c.from) === 'city' && kind(c.to) === 'city');
		const minorAccess = !major && [c.from, c.to].some(id => ['site', 'natural-feature'].includes(kind(id) ?? ''));
		for (const id of c.edgeIds) if (!selected || selected.has(id)) { const old = traffic.get(id); traffic.set(id, { load: (old?.load ?? 0) + flow, major: !!old?.major || major, minorAccess: (old?.minorAccess ?? true) && minorAccess }); }
	}
	let count = 0;
	for (const edge of graph.edges) {
		if (selected && !selected.has(edge.id)) continue;
		const usage = traffic.get(edge.id) ?? { load: 0, major: false, minorAccess: false }, spur = [edge.from, edge.to].some(id => ['site', 'natural-feature'].includes(kind(id) ?? '') && degree.get(id) === 1);
		if (protectedRouteEdge(edge)) { if (edge.load !== undefined) edge.load = Math.round(usage.load * 1e4) / 1e4; continue; }
		edge.load = Math.round(usage.load * 1e4) / 1e4;
		// Country automatic/Required connectors belong to the major network. Explicit protected Trail choices stay above.
		edge.class = doc.scale === 'country' ? usage.major || majorEdges.has(edge.id) || usage.load >= .7 ? 'primary' : 'secondary'
			: !usage.major && (spur || usage.minorAccess) ? 'trail' : usage.major || majorEdges.has(edge.id) || usage.load >= .7 ? 'primary' : usage.load >= .12 ? 'secondary' : 'trail'; count++;
	}
	return count;
}
/** Major-centre role uses the small intentional graph in the affected components, never terrain/candidate searches. */
function majorRouteEdges(doc: MapDocument, graph: RouteGraph, seeds?: ReadonlySet<string>): Set<string> {
	const major = new Set<string>(), incident = new Map<string, RouteEdge[]>(), objects = new Map(doc.objects.map(o => [o.id, o]));
	const used = new Set(graph.connections.filter(c => c.policy !== 'blocked').flatMap(c => c.edgeIds));
	for (const e of graph.edges) if (used.has(e.id)) for (const id of [e.from, e.to]) { const list = incident.get(id) ?? []; list.push(e); incident.set(id, list); }
	const scope = new Set(seeds ?? graph.nodes.map(n => n.id)), queue = [...scope];
	for (let i = 0; i < queue.length; i++) for (const e of incident.get(queue[i]!) ?? []) { const to = e.from === queue[i] ? e.to : e.from; if (!scope.has(to)) { scope.add(to); queue.push(to); } }
	const cities = graph.nodes.filter(n => scope.has(n.id) && (n.crossing || objects.get(n.objectId ?? '')?.kind.toLowerCase() === 'city'));
	for (let i = 0; i < cities.length; i++) {
		const distances = new Map<string, number>([[cities[i]!.id, 0]]), via = new Map<string, RouteEdge>(), done = new Set<string>();
		for (;;) {
			let at: string | undefined; for (const [id, km] of distances) if (!done.has(id) && (at === undefined || km < distances.get(at)!)) at = id;
			if (!at) break; done.add(at);
			for (const edge of incident.get(at) ?? []) { const to = edge.from === at ? edge.to : edge.from, km = distances.get(at)! + edge.lengthKm;
				if (km < (distances.get(to) ?? Infinity)) { distances.set(to, km); via.set(to, edge); } }
		}
		for (const other of cities.slice(i + 1)) for (let at = other.id; via.has(at);) { const edge = via.get(at)!; major.add(edge.id); at = edge.from === at ? edge.to : edge.from; }
	}
	return major;
}
/** Changes in walk/length affect every edge on that intent, including a reused trunk. */
export function changedRouteUsage(before: RouteGraph, after: RouteGraph): Set<string> {
	const affected = new Set<string>(), oldEdges = new Map(before.edges.map(e => [e.id, e]));
	for (const e of after.edges) if (!sameMapData(e, oldEdges.get(e.id))) affected.add(e.id);
	const changedEdges = new Set(affected);
	const previous = new Map(before.connections.map(c => [c.id, c]));
	for (const c of after.connections) {
		const old = previous.get(c.id);
		if (!sameMapData(c, old) || c.edgeIds.some(id => changedEdges.has(id))) { c.edgeIds.forEach(id => affected.add(id)); old?.edgeIds.forEach(id => affected.add(id)); }
		previous.delete(c.id);
	}
	for (const c of previous.values()) c.edgeIds.forEach(id => affected.add(id));
	return affected;
}
class NoLandPath extends Error {}
/** Detach the affected walks BEFORE constructing the terrain net. Only protected geometry and corridors
 * still used by unaffected intents survive as attractors. Generated junctions are disposable, not anchors.
 * Authored waypoints and protected stretches remain mandatory. No destination/backbone generation runs. */
export function rebuildRouteConnections(doc: MapDocument, graph: RouteGraph, selected: ReadonlySet<string>, options: RouteUpdateOptions = {}, report = reportOf(), previous: RouteGraph = structuredClone(graph)): void {
	checkpoint(options);
	type Kept = { edgeId: string; forward: boolean };
	type Step = { from: string; to: string } | Kept;
	const retained = new Set<string>(), plans: { connection: RouteConnection; steps: Step[] }[] = [];
	const oldEdges = new Map(previous.edges.map(e => [e.id, e])), nodes = new Map(graph.nodes.map(n => [n.id, n]));
	for (const connection of graph.connections.filter(c => selected.has(c.id) && c.policy !== 'blocked')) {
		const old = previous.connections.find(c => c.id === connection.id), steps: Step[] = []; let at = connection.from, start = at;
		retained.add(at); retained.add(connection.to);
		const stretch = (to: string) => { if (start !== to) { steps.push({ from: start, to }); retained.add(start); retained.add(to); } start = to; };
		for (const id of old?.edgeIds ?? []) {
			const edge = oldEdges.get(id)!; const next = edge.from === at ? edge.to : edge.from;
			if (graph.edges.some(e => e.id === id && protectedRouteEdge(e))) { stretch(at); steps.push({ edgeId: id, forward: edge.from === at }); start = next; }
			else if (nodes.get(next)?.role === 'waypoint' || nodes.get(next)?.lineage) stretch(next);
			at = next;
		}
		stretch(connection.to); plans.push({ connection, steps }); connection.edgeIds = []; delete connection.attempt;
	}
	pruneUnusedRoutes(graph, retained);
	if (!plans.length) return;
	const ground = routeGround(doc), net = new RouteNet(doc, graph, edge => (routeSourceCurrent(doc, edge) || routeGeometryOnGround(ground, edge.points)) ? protectedRouteEdge(edge) ? ROUTE_REUSE.pinned : ROUTE_REUSE.generated : Infinity,
		{ key: options.routingKey ?? v2LayerKey(doc.generator.seed, doc.generator.v2!, 'routes'), reuseFloor: .8 });
	net.limit = net.size * (12 + 24 * plans.reduce((sum, p) => sum + p.steps.length, 0));
	const paths: number[][] = [], accepted: { connection: RouteConnection; parts: (Kept | number)[] }[] = [];
	for (const { connection, steps } of plans) {
		checkpoint(options); const parts: (Kept | number)[] = [], local: number[][] = [];
		const protectedIds = new Set(steps.flatMap(s => 'edgeId' in s ? [s.edgeId] : [])), forbidden = new Set([...net.along].flatMap(([key, id]) => protectedIds.has(id) ? [key] : []));
		let failed = !usableEndpoint(doc, graph, connection.from) || !usableEndpoint(doc, graph, connection.to);
		for (const step of steps) {
			if (failed) break;
			if ('edgeId' in step) { parts.push(step); continue; }
			const a = net.nodeVertex.get(step.from)!, b = net.nodeVertex.get(step.to)!;
			const path = net.findDirect(a, b, forbidden); if (!path) { failed = true; break; }
			parts.push(paths.length + local.length); local.push(path); for (const key of net.keys(path)) forbidden.add(key);
		}
		if (failed) {
			connection.attempt = { inputs: routeInputs(doc, { ...graph, nodes: graph.nodes.filter(n => n.id === connection.from || n.id === connection.to) }), result: 'no-land-path' };
			report.review.push('An affected connection has no valid land path to its intended endpoints. Its policy is retained for retry.'); continue;
		}
		for (const path of local) { net.commit(path); paths.push(path); }
		accepted.push({ connection, parts });
	}
	const ids = routeUpdateIds(doc, previous, `connections:${JSON.stringify([...selected].sort())}:${JSON.stringify(graph.nodes.map(n => [n.id, n.point]))}`);
	const built = assembleRoutes(doc, graph, net, paths, { origin: 'generated', placementState: 'generated', routed: false, roles: true, classOf: () => 'trail', node: () => ids('n'), edge: () => ids('e') });
	// Protected edges may have been split by assembly; their surviving connection walks are the split authority.
	for (const { connection, parts } of accepted) {
		connection.edgeIds = parts.flatMap(part => {
			if (typeof part === 'number') return built.walks[part]!;
			const walk = built.splitWalks.get(part.edgeId) ?? [part.edgeId]; return part.forward ? walk : [...walk].reverse();
		});
		if (new Set(connection.edgeIds).size !== connection.edgeIds.length) throw new Error('An affected path would retrace a shared corridor. The previous graph was preserved.');
	}
	pruneUnusedRoutes(graph); report.connections += accepted.length; report.reroutedEdges += previous.edges.filter(e => !protectedRouteEdge(e) && previous.connections.some(c => selected.has(c.id) && c.edgeIds.includes(e.id))).length;
	report.searches += net.searches; report.expansions += net.expansions; checkpoint(options);
}
const usableEndpoint = (doc: MapDocument, graph: RouteGraph, id: string): boolean => {
	const node = graph.nodes.find(n => n.id === id); if (!node) return false; if (!node.objectId) return true;
	const object = doc.objects.find(o => o.id === node.objectId); return object?.geometry?.type === 'point' && !object.needsAttention && samePoint(node.point, object.geometry.point);
};
/** Routes only the named generated stretches. Assembly may split an existing corridor to join it;
 * surviving walks/IDs/protection remain the existing authority. No candidate/backbone search runs here. */
export function rerouteGeneratedEdges(doc: MapDocument, graph: RouteGraph, selected: readonly RouteEdge[], options: RouteUpdateOptions, report: RouteUpdateReport): void {
	if (!selected.length) return;
	checkpoint(options);
	const ends = selected.map(e => ({ id: e.id, from: e.from, to: e.to })), removed = new Set(ends.map(e => e.id));
	if (selected.some(protectedRouteEdge)) throw new Error('Protected geometry must be edited explicitly.');
	if (ends.some(e => !usableEndpoint(doc, graph, e.from) || !usableEndpoint(doc, graph, e.to))) throw new NoLandPath('An attached endpoint is Unplaced, moved or needs repair.');
	graph.edges = graph.edges.filter(e => !removed.has(e.id));
	const ground = routeGround(doc), net = new RouteNet(doc, graph, edge => (routeSourceCurrent(doc, edge) || routeGeometryOnGround(ground, edge.points)) ? protectedRouteEdge(edge) ? ROUTE_REUSE.pinned : ROUTE_REUSE.generated : Infinity, { key: options.routingKey ?? v2LayerKey(doc.generator.seed, doc.generator.v2!, 'routes') });
	net.limit = net.size * (8 + 4 * ends.length);
	// Preserve every other stretch of the affected walks: a replacement cannot double back along its own intent.
	const avoid = new Set(graph.connections.filter(c => c.edgeIds.some(id => removed.has(id))).flatMap(c => c.edgeIds.filter(id => !removed.has(id))));
	const forbidden = new Set([...net.along].flatMap(([key, id]) => avoid.has(id) ? [key] : [])), paths: number[][] = [];
	for (const [k, end] of ends.entries()) {
		const blocked = new Set(forbidden);
		paths.forEach((path, i) => { if (graph.connections.some(c => c.edgeIds.includes(end.id) && c.edgeIds.includes(ends[i]!.id))) for (const key of net.keys(path)) blocked.add(key); });
		const path = net.find(net.nodeVertex.get(end.from)!, net.nodeVertex.get(end.to)!, blocked); checkpoint(options);
		if (!path) throw new NoLandPath('No valid land path joins the changed endpoints without breaking protected or surviving connections.');
		net.commit(path); paths[k] = path;
	}
	const ids = routeUpdateIds(doc, graph, `reroute:${JSON.stringify(ends)}:${JSON.stringify(graph.nodes.map(n => [n.id, n.point]))}`);
	const built = assembleRoutes(doc, graph, net, paths, { origin: 'generated', placementState: 'generated', routed: false, roles: true, classOf: k => selected[k]!.class, node: () => ids('n'), edge: () => ids('e'), removed: ends });
	const created = new Set(built.created), renamed = new Map<string, string>();
	built.walks.forEach((walk, k) => { const first = walk.find(id => created.has(id) && !renamed.has(id)); if (first) { renamed.set(first, ends[k]!.id); graph.edges.find(e => e.id === first)!.id = ends[k]!.id; } });
	const walks = built.walks.map(walk => walk.map(id => renamed.get(id) ?? id)), byId = new Map(graph.edges.map(e => [e.id, e]));
	for (const c of graph.connections) {
		let at = c.from; const walk: string[] = [];
		for (const id of c.edgeIds) { const k = ends.findIndex(e => e.id === id), end = k < 0 ? byId.get(id)! : ends[k]!, forward = end.from === at;
			walk.push(...(k < 0 ? [id] : forward ? walks[k]! : [...walks[k]!].reverse())); at = forward ? end.to : end.from; }
		if (new Set(walk).size !== walk.length) throw new Error(`Rerouting would break connection ${c.id}. The previous graph was preserved.`);
		c.edgeIds = walk;
	}
	report.reroutedEdges += selected.length; report.searches += net.searches; report.expansions += net.expansions;
	checkpoint(options);
}
/** Satisfies the explicit pair independently of auto density/eligibility. An impossible physical path is a
 * recorded search outcome; malformed topology/budget/cancellation errors still reject the entire proposal. */
export function satisfyRequiredRoutes(doc: MapDocument, graph: RouteGraph, options: RouteUpdateOptions = {}, report = reportOf(), selected?: ReadonlySet<string>): void {
	const pending = graph.connections.filter(c => c.policy === 'required' && !c.edgeIds.length && (!selected || selected.has(c.id)));
	if (!pending.length) return;
	checkpoint(options); const ground = routeGround(doc), net = new RouteNet(doc, graph, edge => (routeSourceCurrent(doc, edge) || routeGeometryOnGround(ground, edge.points)) ? protectedRouteEdge(edge) ? ROUTE_REUSE.pinned : ROUTE_REUSE.generated : Infinity, { key: options.routingKey ?? v2LayerKey(doc.generator.seed, doc.generator.v2!, 'routes') });
	net.limit = net.size * (8 + 4 * pending.length); const paths: number[][] = [], accepted: RouteConnection[] = [];
	for (const c of pending) {
		const inputs = routeInputs(doc, { ...graph, nodes: graph.nodes.filter(n => n.id === c.from || n.id === c.to) });
		const path = usableEndpoint(doc, graph, c.from) && usableEndpoint(doc, graph, c.to)
			? net.find(net.nodeVertex.get(c.from)!, net.nodeVertex.get(c.to)!) : null;
		checkpoint(options);
		if (!path) {
			const conflict = [c.from, c.to].some(id => { const n = graph.nodes.find(n => n.id === id)!, o = doc.objects.find(o => o.id === n.objectId); return o?.geometry?.type === 'point' && !samePoint(n.point, o.geometry.point); });
			c.attempt = { inputs, result: conflict ? 'protected-conflict' : 'no-land-path' }; report.review.push(`Required connection ${c.id} has ${conflict ? 'a protected endpoint conflict' : 'no land path or an unresolved endpoint'}.`); continue;
		}
		net.commit(path); paths.push(path); accepted.push(c);
	}
	const ids = routeUpdateIds(doc, graph, `required:${JSON.stringify(pending.map(c => [c.id, c.from, c.to]))}:${JSON.stringify(graph.nodes.map(n => [n.id, n.point]))}`);
	const built = assembleRoutes(doc, graph, net, paths, { origin: 'generated', placementState: 'generated', routed: false, roles: true, classOf: () => 'trail', node: () => ids('n'), edge: () => ids('e') });
	accepted.forEach((c, i) => { c.edgeIds = built.walks[i]!; delete c.attempt; });
	report.connections += accepted.length; report.searches += net.searches; report.expansions += net.expansions; checkpoint(options);
}
/** A move preserves every protected interior. If following an endpoint would create invalid graph topology,
 * retain its accepted position and derive review from the still-different Location. Physically invalid protected
 * geometry stays visible for review, but the terrain search cannot reuse it as a shortcut. */
export function reconcileRouteLocations(previous: MapDocument, proposed: MapDocument, options: RouteUpdateOptions = {}): MapDocument {
	const original = routesLayer(proposed)?.routes; if (!original) return proposed;
	const objects = new Map(proposed.objects.map(o => [o.id, o])), beforeObjects = new Map(previous.objects.map(o => [o.id, o]));
	const moved = original.nodes.filter(n => {
		if (!n.objectId) return false; const object = objects.get(n.objectId), geometry = object?.geometry;
		// A linked placement can prepare some bindings while another one remains for review. Never reroute the prepared ones twice.
		if (geometry?.type === 'point' && samePoint(n.point, geometry.point)) return false;
		return !sameMapData(geometry, beforeObjects.get(n.objectId)?.geometry) || !!options.followBindings;
	});
	if (!moved.length) return proposed;
	// Unknown/stale physical inputs keep the accepted graph for derived review, rather than searching old ground.
	if (!routeGroundCurrent(proposed)) return proposed;
	checkpoint(options); const { document, graph } = workingRoutes(proposed), report = reportOf();
	const oldGraph = structuredClone(graph), movedIds = new Set<string>();
	for (const held of moved) {
		const object = objects.get(held.objectId!), node = graph.nodes.find(n => n.id === held.id)!;
		if (object?.geometry?.type !== 'point' || object.needsAttention) { movedIds.add(node.id); report.review.push(`Location ${held.objectId} is Unplaced or needs repair; its generated paths are removed and its protected geometry kept for review.`); continue; }
		const point = object.geometry.point, incident = graph.edges.filter(e => e.from === node.id || e.to === node.id), saved = incident.map(e => structuredClone(e));
		if (graph.nodes.some(other => other.id !== node.id && samePoint(other.point, point))) { report.review.push(`Location ${held.objectId} coincides with another accepted route node; its last valid route endpoint is kept.`); continue; }
		node.point = [...point];
		for (const edge of incident) { if (edge.from === node.id) edge.points[0] = [...point]; if (edge.to === node.id) edge.points[edge.points.length - 1] = [...point]; edge.lengthKm = routeLength(document, edge.points); }
		try { validateRouteIntersections({ ...graph, edges: graph.edges.filter(e => protectedRouteEdge(e) || !options.deferGenerated && !incident.includes(e)) }); }
		catch { node.point = [...held.point]; for (const savedEdge of saved) Object.assign(graph.edges.find(e => e.id === savedEdge.id)!, savedEdge); report.review.push(`Location ${held.objectId} conflicts with protected geometry; its last valid route endpoint is kept.`); continue; }
		movedIds.add(node.id);
		for (const edge of incident.filter(protectedRouteEdge)) edge.inputs.locations = routeInputs(document, { ...graph, nodes: graph.nodes.filter(n => n.id === edge.from || n.id === edge.to) }).locations;
	}
	const affectedEdges = new Set(oldGraph.edges.filter(e => movedIds.has(e.from) || movedIds.has(e.to)).map(e => e.id));
	const affected = new Set(oldGraph.connections.filter(c => movedIds.has(c.from) || movedIds.has(c.to) || c.edgeIds.some(id => affectedEdges.has(id))).map(c => c.id));
	if (!options.deferGenerated) rebuildRouteConnections(document, graph, affected, options, report, oldGraph);
	// Whole Routes generation replaces temporary generated geometry and validates the completed graph.
	// A split corridor may still name the former endpoint in its consumed snapshot. Its preserved
	// interior did not move; renew that Location consumption only when the binding actually followed.
	for (const edge of graph.edges) for (const ref of edge.inputs.locations) {
		const node = graph.nodes.find(n => n.objectId === ref.objectId), object = objects.get(ref.objectId);
		if (node && movedIds.has(node.id) && object?.geometry?.type === 'point' && samePoint(node.point, object.geometry.point)) ref.point = [...object.geometry.point];
	}
	report.classifiedEdges = refreshRouteLoads(document, graph, changedRouteUsage(original, graph), original);
	if (!options.deferGenerated) validateRouteProposal(document);
	else validateRouteIntersections({ ...graph, edges: graph.edges.filter(protectedRouteEdge) });
	checkpoint(options); options.report?.(report);
	// Derived review does not need a layer write. This also keeps precomputed Lore rollback bytes identical at the storage gate.
	return sameMapData(original, graph) ? proposed : document;
}
/** Pair controls use stable Location/node identity. Auto removal retains the policy record so intent identity
 * survives and a later explicit reroll can create its path again. Blocked suppresses only this demand. */
export function setRouteConnectionPolicy(doc: MapDocument, from: RouteAnchor, to: RouteAnchor, policy: RouteConnection['policy'], options: RouteUpdateOptions = {}): MapDocument {
	if (!['auto', 'required', 'blocked'].includes(policy)) throw new Error('Choose Auto, Required or Blocked.');
	const original = routesLayer(doc)?.routes ?? { version: 1 as const, nodes: [], edges: [], connections: [] }, ids = routeUpdateIds(doc, original, `policy:${JSON.stringify([from, to])}`);
	const { document, graph } = workingRoutes(doc, ids), a = resolveRouteAnchor(document, graph, from, ids), b = resolveRouteAnchor(document, graph, to, ids);
	if (a === b) throw new Error('Choose two different route destinations.');
	let connection = graph.connections.find(c => c.from === a && c.to === b || c.from === b && c.to === a);
	if (!connection) { connection = { id: ids('c'), from: a, to: b, policy, origin: 'generated', edgeIds: [] }; graph.connections.push(connection); }
	if (policy === 'blocked' && connection.origin === 'authored' && connection.edgeIds.length && !options.allowProtected) throw new Error('This connection is Authored. Confirm removing its connection intent before blocking it. Protected geometry is kept; nothing was saved.');
	connection.policy = policy; delete connection.attempt;
	if (policy === 'blocked') { connection.edgeIds = []; pruneUnusedRoutes(graph); }
	const report = reportOf(); satisfyRequiredRoutes(document, graph, options, report, new Set([connection.id]));
	report.classifiedEdges = refreshRouteLoads(document, graph, changedRouteUsage(original, graph), original); validateRouteProposal(document); checkpoint(options); options.report?.(report); return document;
}
export function pruneUnusedRoutes(graph: RouteGraph, retained: ReadonlySet<string> = new Set()): void {
	const used = new Set(graph.connections.flatMap(c => c.edgeIds)); graph.edges = graph.edges.filter(e => used.has(e.id) || protectedRouteEdge(e));
	const ends = new Set([...graph.edges.flatMap(e => [e.from, e.to]), ...graph.connections.flatMap(c => [c.from, c.to])]); graph.nodes = graph.nodes.filter(n => n.objectId || n.lineage || ends.has(n.id) || retained.has(n.id));
}
/** Explicit class choice protects the existing physical corridor, including one shared by several intents. */
export function setRouteClasses(doc: MapDocument, edgeIds: ReadonlySet<string>, routeClass: RouteClass): MapDocument {
	if (!(ROUTE_CLASSES as readonly string[]).includes(routeClass) || !edgeIds.size) throw new Error('Choose routes and a valid class.');
	const { document, graph } = workingRoutes(doc);
	for (const id of edgeIds) { const edge = graph.edges.find(e => e.id === id); if (!edge) throw new Error('A selected route disappeared. Reload and review.'); edge.class = routeClass; edge.placementState = 'pinned'; }
	return validateRouteProposal(document);
}
/** Confirmed removal clears affected walks without routing replacements. Shared source courses
 * are declined with the existing Blocked pair policy; sync cannot silently restore the deletion. */
export function removeRouteEdges(doc: MapDocument, edgeIds: ReadonlySet<string>, options: RouteUpdateOptions = {}): MapDocument {
	if (!edgeIds.size) throw new Error('Choose a route to remove.');
	const { document, graph } = workingRoutes(doc), previous = routesLayer(doc)!.routes!, report = reportOf();
	const selected = graph.edges.filter(e => edgeIds.has(e.id));
	if (selected.length !== edgeIds.size) throw new Error('A selected route disappeared. Reload and review.');
	if (selected.some(protectedRouteEdge) && !options.allowProtected) throw new Error('Confirm removing protected route geometry first.');
	for (const c of graph.connections) if (c.edgeIds.some(id => edgeIds.has(id))) { c.edgeIds = []; delete c.attempt; }
	const ids = routeUpdateIds(doc, graph, `remove:${[...edgeIds].sort().join(':')}`);
	const anchors = doc.generator.v2?.inherited?.anchors ?? [], byRef = new Map(anchors.map(a => [a.ref.id, a]));
	for (const anchor of anchors) {
		if (anchor.ref.type !== 'route-corridor' || anchor.geometry.shape !== 'line') continue;
		const course = anchor.geometry.points;
		const on = (point: MapPoint) => course.some((b, i) => {
			if (!i) return false; const a = course[i - 1]!, dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
			const t = length ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length)) : 0;
			return Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy) < 2e-9;
		});
		if (!selected.some(e => e.lineage?.crossingId === anchor.ref.id || e.points.every(on))) continue;
		const node = (end: 'from' | 'to') => {
			const source = byRef.get(String(anchor.attributes?.[end]));
			if (!source || source.geometry.shape !== 'point') return undefined;
			const point = source.geometry.point;
			return graph.nodes.find(n => n.lineage?.crossingId === source?.ref.id
				|| source?.attributes?.sourceMapId === doc.mapId && source.attributes.sourceNodeId === n.id
				|| n.point.every((v, k) => Math.abs(v - point[k]!) < 2e-9));
		};
		const from = node('from'), to = node('to'); if (!from || !to || from === to) continue;
		let c = graph.connections.find(c => c.from === from.id && c.to === to.id || c.from === to.id && c.to === from.id);
		if (!c) { c = { id: ids('c'), from: from.id, to: to.id, origin: 'authored', policy: 'blocked', edgeIds: [] }; graph.connections.push(c); }
		c.origin = 'authored'; c.policy = 'blocked'; c.edgeIds = []; delete c.attempt;
	}
	graph.edges = graph.edges.filter(e => !edgeIds.has(e.id));
	pruneUnusedRoutes(graph); report.classifiedEdges = refreshRouteLoads(document, graph, changedRouteUsage(previous, graph), previous);
	if (!options.deferGenerated) validateRouteProposal(document);
	else validateRouteIntersections({ ...graph, edges: graph.edges.filter(protectedRouteEdge) });
	checkpoint(options); options.report?.(report); return document;
}
export function removeGeneratedConnection(doc: MapDocument, connectionId: string, prevent: boolean, options: RouteUpdateOptions = {}): MapDocument {
	const { document, graph } = workingRoutes(doc), connection = graph.connections.find(c => c.id === connectionId);
	if (!connection || connection.origin !== 'generated' || connection.policy !== 'auto') throw new Error('Choose a generated Auto connection. Change a Required connection to Auto before removing it.');
	connection.edgeIds = []; connection.policy = prevent ? 'blocked' : 'auto'; delete connection.attempt;
	pruneUnusedRoutes(graph); const report = reportOf(), previous = routesLayer(doc)!.routes!; report.classifiedEdges = refreshRouteLoads(document, graph, changedRouteUsage(previous, graph), previous);
	if (!options.deferGenerated) validateRouteProposal(document);
	else validateRouteIntersections({ ...graph, edges: graph.edges.filter(protectedRouteEdge) });
	checkpoint(options); options.report?.(report); return document;
}
/** Review acceptance updates only consumed snapshots; invalid protected geometry cannot be approved away. */
export function acceptRouteReview(doc: MapDocument, edgeId: string): MapDocument {
	const { document, graph } = workingRoutes(doc), edge = graph.edges.find(e => e.id === edgeId); if (!edge) throw new Error('The route disappeared.');
	if (!usableEndpoint(document, graph, edge.from) || !usableEndpoint(document, graph, edge.to) || !routeGeometryOnGround(routeGround(document), edge.points)) throw new Error('This route is physically invalid or has an unresolved endpoint. Edit or reconnect it before accepting review.');
	edge.inputs = routeInputs(document, { ...graph, nodes: graph.nodes.filter(n => n.id === edge.from || n.id === edge.to) });
	return validateRouteProposal(document);
}
/** Explicit targeted retry changes only this connection's generated stretches. Protected portions remain fixed. */
export function rerouteConnection(doc: MapDocument, connectionId: string, options: RouteUpdateOptions = {}): MapDocument {
	doc = reconcileRouteLocations(doc, doc, { ...options, followBindings: true });
	const { document, graph } = workingRoutes(doc), c = graph.connections.find(c => c.id === connectionId); if (!c || c.policy === 'blocked') throw new Error('Choose an Auto or Required connection.');
	const report = reportOf(), previous = routesLayer(doc)!.routes!;
	rebuildRouteConnections(document, graph, new Set([c.id]), options, report, previous); report.classifiedEdges = refreshRouteLoads(document, graph, changedRouteUsage(previous, graph), previous);
	if (!options.deferGenerated) validateRouteProposal(document);
	else validateRouteIntersections({ ...graph, edges: graph.edges.filter(protectedRouteEdge) });
	checkpoint(options); options.report?.(report); return document;
}
