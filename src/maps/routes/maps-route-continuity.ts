import type { MapDocument, MapPoint } from '../maps-model';
import { clipLine, extractAnchors, lineCrossings, territoryOf, toChild, toParent, type AnchorExtractor, type AnchorSource, type ContinuityAnchor, type ContinuityTransform, type InheritedAnchor, isRouteAnchor, looseRoads, contractOf, routeAnchorPresent } from '../landscape/maps-continuity';
import { patchTransform } from '../landscape/maps-v2-patches';
import { inside, type PolygonArea } from '../landscape/maps-v2-mesh';
import { keptRings, type RingIndex } from '../landscape/maps-v2-rings';
import { protectedRouteEdge, routeInputs, routeIssueReader, routeLength, routesLayer, samePoint, validateRouteIntersections, type RouteEdge, type RouteGraph, type RouteNode } from './maps-routes';
import { joinRouteCorridor } from './maps-route-authoring';
import { rebuildRouteConnections } from './maps-route-updates';
import { nearOutline, type RoadReader } from './maps-route-bend';
import { crossesObstacle, currentGround, DETACHED_EXCEPTION, fitRoads, HANDED_EXCEPTION } from './maps-route-fit';
import { routeGeometryOnGround } from './maps-route-terrain';
/** Major corridors extend the existing linear feature, node, lineage and physical transform authorities. */
export const ROUTE_CROSSING = 'route-crossing', ROUTE_NODE = 'route-node', ROUTE_CORRIDOR = 'route-corridor';
/** Whether roads end on the exact border a map was given: on every linked Region, and under contract 2 on the child map of any area. */
export const linkedTerritory = (doc: MapDocument): boolean => !!doc.generator.v2?.inherited && (doc.scale === 'region' || doc.scale !== 'city' && contractOf(doc.generator.v2.inherited) >= 2);
export function routeTerritory(doc: MapDocument): PolygonArea[] {
    if (linkedTerritory(doc))
        return territoryOf(doc.generator.v2!.inherited!);
    return (doc.layers.find(l => l.kind === 'boundary')?.features ?? []).flatMap(f => f.kind !== 'land' ? []
        : f.geometry.type === 'multipolygon' ? f.geometry.polygons : f.geometry.type === 'polygon' ? [{ outer: f.geometry.points, holes: [] }] : []);
}
const ROUTE_EDGE = 2e-9;
export function onRouteBorder(point: MapPoint, footprint: readonly PolygonArea[]): boolean {
    const rings = keptRings(footprint); if (rings) return rings.touches(point, ROUTE_EDGE, true);
    return footprint.some(area => [area.outer, ...area.holes].some(ring => ring.some((a, i) => {
        const b = ring[(i + 1) % ring.length]!, dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy) <= ROUTE_EDGE;
    })));
}
/** The same two questions of an outline whose edges are already indexed. */
export const onIndexedBorder = (p: MapPoint, rings: RingIndex): boolean => rings.touches(p, ROUTE_EDGE, true);
export const inIndexedTerritory = (p: MapPoint, rings: RingIndex): boolean => rings.holds(p) || onIndexedBorder(p, rings);
export function inRouteTerritory(p: MapPoint, footprint: readonly PolygonArea[]): boolean {
    const rings = keptRings(footprint); if (rings) return inIndexedTerritory(p, rings);
    return footprint.some(a => inside(p, a.outer) && !a.holes.some(h => inside(p, h))) || onRouteBorder(p, footprint);
}
const alignedRoutePoint = (a: MapPoint, b: MapPoint): boolean => a.every((v, k) => Math.abs(v - b[k]!) < 2e-9);
const direction = (a: MapPoint, b: MapPoint, aspect: number): MapPoint => {
    const dx = (b[0] - a[0]) * aspect, dy = b[1] - a[1], length = Math.hypot(dx, dy);
    return [dx / length, dy / length];
};
function crossing(id: string, featureId: string, point: MapPoint, travel: MapPoint, routeClass: 'primary' | 'secondary', attributes: Record<string, string> = {}, entering = false): AnchorSource {
    return { id, type: ROUTE_CROSSING, layerKind: 'routes', featureId, geometry: { shape: 'point', point: [...point] }, attributes: { class: routeClass, ...attributes },
        crossings: [{ point: [...point], direction: travel, entering }] };
}
/** Eligible Country corridors crossing an administrative Region outline, including holes and
 * disconnected pieces. Tangencies and border-following strokes are not through crossings.
 * With a `reader` (contract 2) every road the Country draws goes down, Trails and roads that need review included, at the place the child is to have it. */
export function countryRouteCrossings(source: MapDocument, footprint: readonly PolygonArea[], reader?: RoadReader): AnchorSource[] {
    if (source.scale !== 'country' || !source.generator.v2)
        return [];
    const graph = routesLayer(source)?.routes;
    if (!graph)
        return [];
    const issues = reader ? () => [] : routeIssueReader(source), at = (p: MapPoint): MapPoint => reader ? reader.at(p) : p;
    const aspect = source.generator.v2.recipe.extent.widthKm / source.generator.v2.recipe.extent.heightKm, out: AnchorSource[] = [];
    // Operation-local connectivity of the clipped source corridors. A shared junction inside
    // the territory joins pieces; a road excursion outside it (or through a hole) does not.
    const vertices = new Map<string, string>(), groups = new Map<string, string>(), vertex = (p: MapPoint) => JSON.stringify(p);
    const root = (id: string): string => {
        let parent = id;
        while (groups.get(parent) !== parent)
            parent = groups.get(parent)!;
        while (id !== parent) {
            const next = groups.get(id)!;
            groups.set(id, parent);
            id = next;
        }
        return parent;
    };
    const join = (a: string, b: string) => { const x = root(a), y = root(b); if (x !== y)
        groups.set(x < y ? y : x, x < y ? x : y); };
    for (const node of graph.nodes)
        if (node.lineage && node.crossing && onRouteBorder(at(node.point), footprint)) {
            out.push(crossing(`route-node-${node.id}`, node.id, at(node.point), node.crossing.direction, node.crossing.class, { sourceMapId: node.lineage.mapId, sourceNodeId: node.lineage.edgeId, pending: 'true' }));
        }
    const handed = reader ? handedEdges(graph, footprint, reader, edge => edge.class !== 'trail' && !edge.terrainException) : graph.edges.filter(e => e.class !== 'trail' && !e.terrainException && !issues(e).length).map(edge => ({ edge, points: edge.points }));
    for (const { edge, points } of handed) {
        // A Trail ends at the border at a plain node: it asks for no major road beyond it.
        if (edge.class === 'trail')
            continue;
        for (const [i, piece] of clipLine(points, footprint).entries()) {
            const id = `part-${edge.id}-${i}`;
            groups.set(id, id);
            for (const p of [piece[0]!, piece[piece.length - 1]!]) {
                const key = vertex(p), existing = vertices.get(key);
                if (existing)
                    join(id, existing);
                else
                    vertices.set(key, id);
            }
        }
        const hits = lineCrossings(points, footprint, aspect);
        // lineCrossings deliberately omits the final vertex; route endpoints at a border matter too.
        for (const end of [0, points.length - 1]) {
            const p = points[end]!, q = points[end === 0 ? 1 : end - 1]!;
            if (onRouteBorder(p, footprint) && !hits.some(c => samePoint(c.point, p)) && inRouteTerritory(q, footprint))
                hits.push({ point: p, direction: direction(q, p, aspect), entering: false });
        }
        for (const [i, hit] of hits.entries()) {
            if (out.some(a => a.geometry.shape === 'point' && alignedRoutePoint(a.geometry.point, hit.point)))
                continue;
            // A tiny probe on either side distinguishes real passage from a touched vertex.
            const offset: MapPoint = [hit.direction[0] / aspect * 1e-7, hit.direction[1] * 1e-7], before: MapPoint = [hit.point[0] - offset[0], hit.point[1] - offset[1]], after: MapPoint = [hit.point[0] + offset[0], hit.point[1] + offset[1]];
            if (inRouteTerritory(before, footprint) === inRouteTerritory(after, footprint))
                continue;
            out.push(crossing(`route-${edge.id}-${i}`, edge.id, hit.point, hit.direction, edge.class, {}, hit.entering));
        }
    }
    for (const anchor of out)
        if (anchor.geometry.shape === 'point') {
            const component = vertices.get(vertex(anchor.geometry.point));
            if (component)
                anchor.attributes = { ...anchor.attributes, corridor: root(component) };
        }
    return routeNetworkAnchors(source, footprint, out, handed, !!reader);
}
/** More than a road can move on its way through the field, as a share of the map: half a cell of the coarsest detail. */
const HANDED_ROOM = .025;
/** The roads that go down to one area, each with the course its child is given. A child that existed first keeps what it is: it gets the roads `major` names, as it always did, and what the author drew. */
function handedEdges(graph: RouteGraph, footprint: readonly PolygonArea[], reader: RoadReader, major: (edge: RouteEdge) => boolean): { edge: RouteEdge; points: MapPoint[] }[] {
    const near = nearOutline(footprint, HANDED_ROOM);
    return graph.edges.flatMap(edge => reader.first && edge.origin !== 'authored' && !major(edge) || !near(edge.points) ? [] : [{ edge, points: reader.course(edge).to }]);
}
/** Only a primary corridor ending exactly at the Region territory is an upward candidate.
 * Country-inherited gates do not echo back as new candidates. A locally adopted gate retains
 * its original node identity and is still read from this map's accepted primary geometry. */
/** Clip accepted graph edges while preserving their real shared nodes, city bindings and course.
 * Node IDs in line attributes reference the existing point anchors, not a second topology registry. */
function routeNetworkAnchors(source: MapDocument, footprint: readonly PolygonArea[], gates: AnchorSource[], edges: readonly { edge: RouteEdge; points: MapPoint[] }[], bent = false): AnchorSource[] {
    const graph = routesLayer(source)!.routes!, out = [...gates], byId = new Map(graph.nodes.map(n => [n.id, n]));
    const endpoint = (p: MapPoint, { edge, points }: { edge: RouteEdge; points: MapPoint[] }, cut: string): AnchorSource => {
        const gate = out.find(a => a.geometry.shape === 'point' && alignedRoutePoint(a.geometry.point, p));
        if (gate)
            return gate;
        const node = !bent ? graph.nodes.find(n => alignedRoutePoint(n.point, p)) : alignedRoutePoint(points[0]!, p) ? byId.get(edge.from) : alignedRoutePoint(points[points.length - 1]!, p) ? byId.get(edge.to) : undefined;
        // Under contract 2 a cut is named by its road alone, so another road that comes or goes changes nothing here.
        const id = node ? `route-node-${node.id}` : bent ? `route-cut-${edge.id}-${cut}` : `route-cut-${edge.id}-${out.length}`;
        const local = node && source.generator.v2?.inherited?.anchors.find(a => isRouteAnchor(a.ref.type) && a.attributes?.sourceMapId === source.mapId && a.attributes.sourceNodeId === node.id);
        const original = source.scale !== 'region' && node?.lineage && !local ? { sourceMapId: node.lineage.mapId, sourceNodeId: node.lineage.edgeId } : { sourceMapId: source.mapId, ...(node ? { sourceNodeId: node.id } : {}) };
        const anchor: AnchorSource = { id, type: ROUTE_NODE, layerKind: 'routes', featureId: node?.id ?? edge.id, geometry: { shape: 'point', point: [...p] }, attributes: { ...original, ...(node?.objectId ? { objectId: node.objectId } : {}) } };
        out.push(anchor);
        return anchor;
    };
    for (const handed of edges)
        for (const [i, piece] of clipLine(handed.points, footprint).entries()) {
            const edge = handed.edge, from = endpoint(piece[0]!, handed, `${i}-a`), to = endpoint(piece[piece.length - 1]!, handed, `${i}-b`);
            if (from.id === to.id)
                continue;
            out.push({ id: `route-corridor-${edge.id}-${i}`, type: ROUTE_CORRIDOR, layerKind: 'routes', featureId: edge.id,
                geometry: { shape: 'line', points: piece }, attributes: { class: edge.class, from: from.id, to: to.id,
                    sourceMapId: source.scale === 'region' ? source.mapId : edge.lineage?.mapId ?? source.mapId, sourceEdgeId: source.scale === 'region' ? edge.id : edge.lineage?.edgeId ?? edge.id, ...(bent && edge.name ? { name: edge.name } : {}) } });
        }
    const named = new Set(out.flatMap(a => a.type === ROUTE_CORRIDOR ? [String(a.attributes?.from), String(a.attributes?.to)] : []));
    for (const a of out) if (named.has(a.id) && a.attributes) delete a.attributes.pending;
    return out.filter(a => a.type !== ROUTE_CROSSING || named.has(a.id) || a.attributes?.pending === 'true');
}
/** A forest or range a generated parent handed down with the name it has there says nothing about roads. */
const handedFeature = (o: MapDocument['objects'][number]): boolean => !!o.feature && o.geometry?.type === 'multipolygon' && o.id.startsWith('inherited-');
/** Whether this map hands a Region child all its roads: an imported Country, and a Region in an imported map's lineage, which alone hold names. */
export const handsItsRoads = (source: MapDocument): boolean => source.scale === 'country' ? !!source.generator.v2?.imported : source.scale === 'region' && !!(source.generator.v2?.imported || source.objects.some(o => o.name && !handedFeature(o)));
/** Every road of such a map, as it stands inside a Region child's footprint: its source drew them, so the child holds them all, with their classes and names, rather than generating
 * its own between gates. Generated maps hand down none of this, so their anchors and hashes do not change. A name is not hashed (`anchorHash`): from here on it is the child's own. */
export function handedRegionRoads(source: MapDocument, footprint: readonly PolygonArea[], reader?: RoadReader): AnchorSource[] {
    const graph = routesLayer(source)?.routes;
    if (!graph || !reader && !handsItsRoads(source))
        return [];
    const issues = reader ? () => [] : routeIssueReader(source), edges = new Map(graph.edges.filter(e => !issues(e).length).map(e => [e.id, e]));
    return routeNetworkAnchors(source, footprint, [], reader ? handedEdges(graph, footprint, reader, () => false) : [...edges.values()].map(edge => ({ edge, points: edge.points })), !!reader).map(anchor => {
        const name = anchor.type === ROUTE_CORRIDOR ? edges.get(anchor.featureId!)?.name : undefined;
        return anchor.type === ROUTE_CORRIDOR ? { ...anchor, attributes: { ...anchor.attributes, handed: 'true', ...(name ? { name } : {}) } } : anchor;
    });
}
/** Whether a map simply takes every road of its parent, whatever the two scales are. A generated Country is the one parent that also takes roads up, so its Region children have a road action of their own. */
export const takesAllRoads = (parent: MapDocument, contract: number): boolean => handsItsRoads(parent) || contract >= 2 && parent.scale !== 'country';
/** Whether a child map can take roads from this parent at all, and so shows the action for it. */
export function givesRoads(parent: MapDocument, child: MapDocument): boolean {
    const held = child.generator.v2?.inherited; if (!held || held.parentMapId !== parent.mapId || child.scale === 'city') return false;
    if (child.scale === 'region' && (parent.scale === 'country' || handsItsRoads(parent))) return true;
    return contractOf(held) >= 2 && parent.scale !== 'country' && (!!routesLayer(parent)?.routes || held.anchors.some(a => isRouteAnchor(a.ref.type)));
}
/** What a parent hands one of its areas under contract 2. */
export const handedRoadsOf = (parent: MapDocument, reader: RoadReader): AnchorExtractor => (source, outline) => takesAllRoads(parent, 1) || source.scale !== 'country' ? handedRegionRoads(source, outline, reader) : countryRouteCrossings(source, outline, reader);
/** A whole regeneration keeps lineaged roads as protected geometry, so what the parent no longer has is taken off first. */
export function releaseRemovedRoads(doc: MapDocument, parentMapId: string): void {
    const graph = routesLayer(doc)?.routes, current = new Set(doc.generator.v2?.inherited?.anchors.map(a => a.ref.id));
    if (!graph)
        return;
    const gone = new Set(graph.edges.filter(e => e.lineage?.mapId === parentMapId && !current.has(e.lineage.crossingId) && e.origin === 'generated' && e.placementState !== 'pinned').map(e => e.id));
    graph.edges = graph.edges.filter(e => !gone.has(e.id));
    graph.connections = graph.connections.filter(c => !(c.origin === 'generated' && c.edgeIds.some(id => gone.has(id))));
    if (!looseRoads(doc, parentMapId)) return;
    const used = new Set([...graph.edges.flatMap(e => [e.from, e.to]), ...graph.connections.flatMap(c => [c.from, c.to])]);
    graph.nodes = graph.nodes.filter(n => used.has(n.id) || !!n.objectId || n.lineage?.mapId !== parentMapId || current.has(n.lineage.crossingId));
}
export function regionRouteCrossings(source: MapDocument, _footprint: readonly PolygonArea[]): AnchorSource[] {
    if (source.scale !== 'region' || !source.generator.v2)
        return [];
    const graph = routesLayer(source)?.routes;
    if (!graph)
        return [];
    const footprint = routeTerritory(source), issues = routeIssueReader(source), extent = source.generator.v2.recipe.extent, aspect = extent.widthKm / extent.heightKm;
    // An explicit local border journey can reuse an inherited road without echoing unrelated imported branches.
    const localJourneys = new Set(graph.connections.filter(c => c.origin === 'authored'
        && [c.from, c.to].some(id => graph.nodes.some(n => n.id === id && onRouteBorder(n.point, footprint)))
        && c.edgeIds.some(id => graph.edges.some(e => e.id === id && e.class === 'primary' && !e.lineage)))
        .flatMap(c => c.edgeIds));
    const eligible = graph.edges.filter(e => {
        if (e.class !== 'primary' || e.lineage && !localJourneys.has(e.id) || e.terrainException && !e.lineage || issues(e).length)
            return false;
        const length = routeLength(source, e.points), clipped = clipLine(e.points, footprint).reduce((km, p) => km + routeLength(source, p), 0);
        // A received gate is canonical within continuity precision, even when polygon
        // rounding clips a fraction of a millimetre from its terminal connector.
        return Math.abs(length - clipped) <= Math.max(Math.max(1, length) * 1e-9, Math.hypot(extent.widthKm, extent.heightKm) * 2e-9);
    });
    const gates = graph.nodes.flatMap(node => {
        const local = source.generator.v2?.inherited?.anchors.some(a => a.ref.type === ROUTE_CROSSING && a.attributes?.sourceMapId === source.mapId && a.attributes.sourceNodeId === node.id);
        if (node.lineage && !local && !graph.edges.some(e => localJourneys.has(e.id) && (e.from === node.id || e.to === node.id)) || !onRouteBorder(node.point, footprint))
            return [];
        const edge = eligible.find(e => e.from === node.id || e.to === node.id);
        if (!edge)
            return [];
        const interior = edge.from === node.id ? edge.points[1]! : edge.points[edge.points.length - 2]!;
        return [crossing(`route-node-${node.id}`, node.id, node.point, direction(interior, node.point, aspect), 'primary', { sourceMapId: source.mapId, sourceNodeId: node.id })];
    });
    const reached = new Set(gates.map(a => a.featureId!));
    for (let changed = true; changed;) {
        changed = false;
        for (const e of eligible)
            if (reached.has(e.from) || reached.has(e.to)) {
                if (!reached.has(e.from) || !reached.has(e.to))
                    changed = true;
                reached.add(e.from);
                reached.add(e.to);
            }
    }
    return routeNetworkAnchors(source, footprint, gates, eligible.filter(e => reached.has(e.from)).map(edge => ({ edge, points: edge.points })));
}
export function regionRouteCandidates(child: MapDocument): ContinuityAnchor[] { return extractAnchors(child, routeTerritory(child), [regionRouteCrossings]); }
const nodeId = (mapId: string, id: string) => `rc-${mapId}-${id}`;
/** Accept new inherited/projected gates on a private graph, keeping all stable nodes and protected
 * interiors. A changed gate is accepted within a guarded explicit or automatic save, never a view-event push. Removed gates become
 * independent local waypoints; geometry and deliberate policy remain available for review. */
/** The protected feature anchors in receiving coordinates, using the existing transform. */
function protectedRouteAnchors(doc: MapDocument): InheritedAnchor[] {
    return (doc.generator.v2?.protected ?? []).flatMap(block => {
        const t = patchTransform(doc.generator.v2!.recipe, block);
        return block.anchors.filter(a => isRouteAnchor(a.ref.type)).map(a => ({ ...a, geometry: a.geometry.shape === 'point' ? { shape: 'point' as const, point: toParent(t, a.geometry.point) }
                : a.geometry.shape === 'line' ? { shape: 'line' as const, points: a.geometry.points.map(p => toParent(t, p)) } : a.geometry }));
    });
}
/** Materialize source topology and exact physical courses in the existing graph. Local accepted
 * geometry is joined by shared junctions, never replaced by a border-to-border approximation. */
export function acceptRouteNetwork(doc: MapDocument, graph: RouteGraph, anchors: readonly InheritedAnchor[], originalsOnly = false, deferGenerated = false, /** Where this map's ground asks for another way (`fitRoads`). */ fitted: ReadonlyMap<string, MapPoint[]> = new Map()): void {
    const loose = !!anchors[0] && looseRoads(doc, anchors[0].ref.source.mapId), course = (anchor: InheritedAnchor): MapPoint[] => fitted.get(anchor.ref.id) ?? (anchor.geometry.shape === 'line' ? anchor.geometry.points : []);
    const nodes = new Map<string, RouteNode>();
    for (const anchor of anchors) {
        if (anchor.geometry.shape !== 'point' || !anchor.ref.source.featureId)
            continue;
        const original = anchor.attributes?.sourceMapId === doc.mapId ? String(anchor.attributes.sourceNodeId ?? '') : undefined;
        if (originalsOnly && !original)
            continue;
        const previous = graph.nodes.find(n => n.lineage?.mapId === anchor.ref.source.mapId && n.lineage.crossingId === anchor.ref.id)
            ?? graph.nodes.find(n => n.id === (original || nodeId(anchor.ref.source.mapId, anchor.ref.id)));
        // What began here stands where it stood: it only came back.
        const mine = loose && !!original && !!previous;
        const objectId = typeof anchor.attributes?.objectId === 'string' ? anchor.attributes.objectId : undefined;
        const object = objectId ? doc.objects.find(o => o.id === objectId || o.id === `inherited-${objectId}`) : undefined;
        const point = object?.geometry?.type === 'point' && object.geometry.point.every((v, k) => Math.abs(v - (anchor.geometry as {
            shape: 'point';
            point: MapPoint;
        }).point[k]!) < 2e-9) ? object.geometry.point : anchor.geometry.point;
        const node = previous ?? graph.nodes.find(n => alignedRoutePoint(n.point, point)) ?? { id: original || nodeId(anchor.ref.source.mapId, anchor.ref.id), role: 'junction' as const, point: [...point] as MapPoint };
        if (originalsOnly && (!previous || !previous.point.every((v, k) => Math.abs(v - point[k]!) < 2e-9)))
            continue;
        if (!graph.nodes.includes(node))
            graph.nodes.push(node);
        // Earlier contacts with this received source can lie within the established physical
        // tolerance of its canonical junction. Coalesce only derived, unbound source junctions;
        // distinct Locations, authored free waypoints and other peers remain separate identities.
        if (!originalsOnly && !node.objectId && ['junction', 'crossing'].includes(node.role)) {
            const redundant = new Set(graph.nodes.filter(n => n !== node && !n.objectId && ['junction', 'crossing'].includes(n.role) && n.id.startsWith(`rc-${anchor.ref.source.mapId}-`) && alignedRoutePoint(n.point, node.point) && graph.edges.some(e => (e.from === n.id || e.to === n.id) && e.lengthKm < 1e-6 && e.points.every(p => alignedRoutePoint(p, node.point))) && !graph.connections.some(c => c.origin === 'authored' && [c.from, c.to].includes(n.id) && graph.nodes.some(other => other.id === (c.from === n.id ? c.to : c.from) && alignedRoutePoint(other.point, node.point)))).map(n => n.id));
            if (redundant.size) {
                const collapsed = new Set<string>();
                for (const e of graph.edges) {
                    if (redundant.has(e.from)) e.from = node.id;
                    if (redundant.has(e.to)) e.to = node.id;
                    if (e.from === e.to) collapsed.add(e.id);
                }
                graph.edges = graph.edges.filter(e => !collapsed.has(e.id));
                for (const c of graph.connections) {
                    if (redundant.has(c.from)) c.from = node.id;
                    if (redundant.has(c.to)) c.to = node.id;
                    c.edgeIds = c.edgeIds.filter(id => !collapsed.has(id));
                }
                graph.connections = graph.connections.filter(c => c.from !== c.to);
                graph.nodes = graph.nodes.filter(n => !redundant.has(n.id));
                for (const [id, held] of nodes) if (redundant.has(held.id)) nodes.set(id, node);
            }
        }
        if (!mine && !node.point.every((v, k) => Math.abs(v - point[k]!) < 2e-9)) node.point = [...point];
        // Canonical node coordinates also govern every incident edge endpoint. A physical
        // round trip can differ by an ulp; never leave competing coordinates at a junction.
        for (const e of graph.edges)
            if (e.from === node.id || e.to === node.id) {
                if (e.from === node.id) e.points[0] = [...node.point];
                if (e.to === node.id) e.points[e.points.length - 1] = [...node.point];
                e.points = e.points.filter((p, i, line) => !i || !samePoint(p, line[i - 1]));
                e.lengthKm = routeLength(doc, e.points);
            }
        if (object && !node.objectId) {
            node.objectId = object.id;
            node.role = 'location';
        }
        else if (!node.objectId && !original && !originalsOnly)
            node.role = anchor.ref.type === ROUTE_CROSSING ? 'border' : 'junction';
        // A junction shared by two Regions keeps the first accepted source identity.
        // The second source joins that node; it does not replace the other peer's lineage.
        if (!node.lineage || node.lineage.mapId === anchor.ref.source.mapId)
            node.lineage = { mapId: anchor.ref.source.mapId, edgeId: anchor.ref.source.featureId, crossingId: anchor.ref.id, hash: anchor.ref.hash };
        if (!anchor.crossings?.[0])
            delete node.crossing;
        else
            node.crossing = { direction: [...anchor.crossings[0].direction], class: anchor.attributes?.class === 'secondary' ? 'secondary' : 'primary' };
        nodes.set(anchor.ref.id, node);
    }
    // Release all changed generated source courses before overlaying any new course.
    // Otherwise a later anchor can remove an old edge an earlier new course just reused.
    const superseded = new Set<string>();
    for (const anchor of anchors) if (anchor.geometry.shape === 'line' && anchor.attributes?.sourceMapId !== doc.mapId && !originalsOnly) {
        const existing = graph.edges.filter(e => e.lineage?.mapId === anchor.ref.source.mapId && e.lineage.crossingId === anchor.ref.id);
        if (existing.some(e => e.origin === 'authored' || e.placementState === 'pinned') && !routeAnchorPresent(doc, { ...anchor, attributes: { ...anchor.attributes, class: 'secondary' } }, anchor.ref.source.mapId)) continue;
        const along = loose ? course(anchor) : [];
        for (const e of existing) if ((e.lineage?.hash !== anchor.ref.hash || loose && !e.points.every(p => onRouteLine(p, along))) && e.origin === 'generated' && e.placementState !== 'pinned') superseded.add(e.id);
    }
    if (superseded.size) {
        const previous = structuredClone(graph);
        graph.edges = graph.edges.filter(e => !superseded.has(e.id));
        graph.connections = graph.connections.filter(c => !(c.origin === 'generated' && c.policy === 'required' && anchors.some(a => c.id.startsWith(`${nodeId(a.ref.source.mapId, 'route-corridor-')}`)) && c.edgeIds.some(id => superseded.has(id))));
        const dependent = new Set(graph.connections.filter(c => c.edgeIds.some(id => superseded.has(id))).map(c => c.id));
        if (!deferGenerated && dependent.size) rebuildRouteConnections(doc, graph, dependent, {}, undefined, previous);
        else for (const c of graph.connections) if (dependent.has(c.id)) { c.edgeIds = []; delete c.attempt; }
    }
    for (const anchor of anchors) {
        if (anchor.geometry.shape !== 'line' || !anchor.ref.source.featureId)
            continue;
        const acceptedFrom = nodes.get(String(anchor.attributes?.from)), acceptedTo = nodes.get(String(anchor.attributes?.to));
        if (acceptedFrom && acceptedTo && graph.connections.some(c => c.origin === 'authored' && c.policy === 'blocked'
            && (c.from === acceptedFrom.id && c.to === acceptedTo.id || c.from === acceptedTo.id && c.to === acceptedFrom.id))) continue;
        const ownSource = anchor.attributes?.sourceMapId === doc.mapId;
        if (ownSource) {
            const original = graph.edges.find(e => e.id === anchor.attributes?.sourceEdgeId);
            if (original && anchor.attributes?.class === 'primary') { original.class = 'primary'; original.placementState = 'pinned'; }
            if (originalsOnly || routeAnchorPresent(doc, anchor, anchor.ref.source.mapId)) continue;
            // A returning source course may span pieces now shared by other walks. Restore
            // the complete accepted class/course, rather than protecting just its first ID.
        }
        if (originalsOnly)
            continue;
        const from = nodes.get(String(anchor.attributes?.from)), to = nodes.get(String(anchor.attributes?.to));
        if (!from || !to)
            continue;
        const existing = graph.edges.filter(e => e.lineage?.mapId === anchor.ref.source.mapId && e.lineage.crossingId === anchor.ref.id);
        const unchanged = existing.length && existing.every(e => e.lineage?.hash === anchor.ref.hash);
        // One surviving lineaged piece does not prove the whole course after local splitting
        // and demand classification. Reapply missing shared pieces/classes through the overlay.
        if (unchanged && routeAnchorPresent(doc, loose ? { ...anchor, geometry: { shape: 'line', points: course(anchor) } } : anchor, anchor.ref.source.mapId, false, loose)) {
            for (const e of existing) e.inputs = routeInputs(doc, { ...graph, nodes: graph.nodes.filter(n => n.id === e.from || n.id === e.to) });
            continue;
        }
        // A road someone pinned here stays as it is while it still joins the same two ends beside the parent's.
        if (loose && existing.some(e => e.origin === 'authored' || e.placementState === 'pinned') && routeAnchorPresent(doc, anchor, anchor.ref.source.mapId)) { for (const e of existing) { e.lineage!.hash = anchor.ref.hash; e.inputs = routeInputs(doc, { ...graph, nodes: graph.nodes.filter(n => n.id === e.from || n.id === e.to) }); } continue; }
        if (!unchanged && existing.some(e => e.origin === 'authored' || e.placementState === 'pinned') && !routeAnchorPresent(doc, { ...anchor, attributes: { ...anchor.attributes, class: 'secondary' } }, anchor.ref.source.mapId)) continue;
        let serial = 0;
        const ids = (prefix: string) => { for (;;) {
            const id = `${nodeId(anchor.ref.source.mapId, anchor.ref.id)}-${prefix}-${serial++}`;
            if (!graph.nodes.some(n => n.id === id) && !graph.edges.some(e => e.id === id) && !graph.connections.some(c => c.id === id))
                return id;
        } };
        const points = course(anchor).map(p => [...p] as MapPoint);
        points[0] = [...from.point];
        points[points.length - 1] = [...to.point];
        const { walk, created } = joinRouteCorridor(doc, graph, points, ids);
        for (const id of walk) {
            const e = graph.edges.find(e => e.id === id)!;
            if (anchor.attributes?.class === 'primary') e.class = 'primary';
            else if (created.has(id) && !protectedRouteEdge(e)) e.class = anchor.attributes?.class === 'trail' ? 'trail' : 'secondary';
            if (created.has(id) && typeof anchor.attributes?.name === 'string') e.name = anchor.attributes.name;
            if (ownSource && anchor.attributes?.class === 'primary') e.placementState = 'pinned';
            if (!ownSource && !e.lineage && created.has(id))
                e.lineage = { mapId: anchor.ref.source.mapId, edgeId: anchor.ref.source.featureId, crossingId: anchor.ref.id, hash: anchor.ref.hash };
            if (e.lineage?.mapId === anchor.ref.source.mapId && e.lineage.crossingId === anchor.ref.id) {
                e.lineage.hash = anchor.ref.hash;
                e.inputs = routeInputs(doc, { ...graph, nodes: graph.nodes.filter(n => n.id === e.from || n.id === e.to) });
            }
        }
        const c = graph.connections.find(c => c.from === from.id && c.to === to.id || c.from === to.id && c.to === from.id);
        if (c?.policy === 'blocked')
            throw new Error('A shared major route conflicts with a Blocked connection. Review its policy before syncing.');
        if (!c)
            graph.connections.push({ id: ids('connection'), from: from.id, to: to.id, origin: 'generated', policy: 'required', edgeIds: walk, demand: { weight: 1.3, major: true } });
        else if (c.origin === 'generated' || !c.edgeIds.length) {
            c.edgeIds = c.from === from.id ? walk : [...walk].reverse();
            c.policy = 'required';
            if (anchor.attributes?.class === 'primary') c.demand = { weight: Math.max(1.3, c.demand?.weight ?? 0), major: true };
            delete c.attempt;
        }
    }
    // A road that comes back to a place it has passed is cut there twice, and the two ends can differ in their last digit: enough to read as a crossing. The node says where the place is.
    if (loose) { const at = new Map(graph.nodes.map(node => [node.id, node.point])); for (const e of graph.edges) for (const [id, k] of [[e.from, 0], [e.to, e.points.length - 1]] as const) { const p = at.get(id); if (p && samePoint(e.points[k]!, p)) e.points[k] = [...p]; } }
    validateRouteIntersections(deferGenerated ? { ...graph, edges: graph.edges.filter(protectedRouteEdge) } : graph);
}
const onRouteLine = (p: MapPoint, line: readonly MapPoint[]): boolean => line.some((b, i) => { if (!i) return false; const a = line[i - 1]!, dx = b[0] - a[0], dy = b[1] - a[1], d = dx * dx + dy * dy, t = d ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / d)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) < 2e-9; });
/** The roads a map was handed and those it was generated around, in its own graph. Under contract 2 the handed ones are fitted to its ground first. */
export function acceptRouteCrossings(doc: MapDocument, graph: RouteGraph, originalsOnly = false, deferGenerated = false): void {
    if (doc.scale !== 'region') acceptRouteNetwork(doc, graph, protectedRouteAnchors(doc), originalsOnly, deferGenerated);
    const held = doc.generator.v2?.inherited, anchors = held?.anchors.filter(a => isRouteAnchor(a.ref.type)) ?? []; if (doc.scale !== 'region' && !anchors.length) return;
    if (originalsOnly || !held || !looseRoads(doc, held.parentMapId)) { acceptRouteNetwork(doc, graph, anchors, originalsOnly, deferGenerated); return; }
    const fitted = fitRoads(doc, anchors), before = fitted.size ? structuredClone(graph) : graph;
    // Two roads fitted round the same bay can end up across each other. Then all lie as they are drawn, which is how the parent's graph holds them.
    try { acceptRouteNetwork(doc, graph, anchors, false, deferGenerated, fitted); }
    catch (error) { if (!fitted.size) throw error; Object.assign(graph, before); acceptRouteNetwork(doc, graph, anchors, false, deferGenerated); }
    const ground = currentGround(doc); if (!ground) return;
    for (const edge of graph.edges) if (edge.lineage?.mapId === held.parentMapId && edge.origin === 'generated') { if (crossesObstacle(ground, edge.points)) edge.terrainException = HANDED_EXCEPTION; else delete edge.terrainException; }
}
/** A source corridor already supplies its Required walk. Only upward gates without a projected
 * corridor seek a Country continuation through the existing terrain-routing policy. */
export function requireRouteCrossings(doc: MapDocument, graph: RouteGraph): void {
    const gates = graph.nodes.filter(n => n.lineage && n.crossing), extent = doc.generator.v2!.recipe.extent;
    const km = (a: RouteNode, b: RouteNode) => Math.hypot((a.point[0] - b.point[0]) * extent.widthKm, (a.point[1] - b.point[1]) * extent.heightKm);
    for (const gate of gates) {
        if (graph.connections.some(c => c.policy === 'blocked' && (c.from === gate.id || c.to === gate.id))) continue;
        if (doc.scale === 'region' && doc.generator.v2?.inherited?.anchors.some(a => a.ref.id === gate.lineage?.crossingId && a.attributes?.pending === 'true')) continue;
        if (doc.scale === 'region' && graph.edges.some(e => e.from === gate.id || e.to === gate.id))
            continue;
        const reached = new Set([gate.id]), queue = [gate.id];
        for (let i = 0; i < queue.length; i++)
            for (const e of graph.edges) {
                const other = e.from === queue[i] ? e.to : e.to === queue[i] ? e.from : undefined;
                if (other && !reached.has(other)) {
                    reached.add(other);
                    queue.push(other);
                }
            }
        const cities = graph.nodes.filter(n => n.objectId);
        if (cities.some(n => reached.has(n.id)))
            continue;
        const target = cities.filter(n => !reached.has(n.id)).sort((a, b) => km(gate, a) - km(gate, b) || a.id.localeCompare(b.id))[0];
        if (!target)
            continue;
        if (graph.connections.some(c => c.from === gate.id && c.to === target.id || c.from === target.id && c.to === gate.id))
            continue;
        graph.connections.push({ id: `rc-pair-${[gate.id, target.id].sort().join('-')}`, from: gate.id, to: target.id, policy: 'required', origin: 'generated', edgeIds: [], demand: { weight: 1.3, major: true } });
    }
}
/** Affine transport is only for an explicit linked frame change. Exact physical lengths and
 * authored interiors survive; an out-of-frame route refuses atomically instead of clipping. */
export function transportRoutes(doc: MapDocument, previous: ContinuityTransform, next: ContinuityTransform): void {
    const graph = routesLayer(doc)?.routes;
    if (!graph || JSON.stringify(previous) === JSON.stringify(next))
        return;
    const move = (p: MapPoint): MapPoint => {
        const q = toChild(next, toParent(previous, p));
        if (q.some(v => v < 0 || v > 1))
            throw new Error('A retained route leaves the renewed physical frame. Enlarge the frame or detach before syncing.');
        return q;
    };
    for (const node of graph.nodes)
        node.point = move(node.point);
    for (const edge of graph.edges) {
        edge.points = edge.points.map(move);
        edge.lengthKm = routeLength(doc, edge.points);
        for (const ref of edge.inputs.locations)
            ref.point = move(ref.point);
    }
    for (const c of graph.connections)
        for (const ref of c.attempt?.inputs.locations ?? [])
            ref.point = move(ref.point);
}
/** Detach releases only this peer's graph lineage. Its accepted corridors become protected local
 * geometry so an ordinary reroll after detach cannot destroy them. Other Region links survive. */
export function releaseRouteCrossings(doc: MapDocument, peer: string, /** Its roads were fitted to this map (contract 2): what stays on ground no road may use says so from here on. */ fitted = false): void {
    const graph = routesLayer(doc)?.routes;
    if (!graph)
        return;
    const freed = new Set(graph.nodes.filter(n => n.lineage?.mapId === peer).map(n => n.id));
    for (const n of graph.nodes)
        if (freed.has(n.id)) {
            delete n.lineage;
            delete n.crossing;
            n.role = n.objectId ? 'location' : 'waypoint';
        }
    const loosened = new Set<string>();
    for (const e of graph.edges)
        if (e.lineage?.mapId === peer) {
            loosened.add(e.id);
            delete e.lineage;
            // Without the link it is this map's own accepted exception.
            if (e.terrainException) { e.origin = 'authored'; e.placementState = 'pinned'; }
        }
    for (const c of graph.connections)
        if (freed.has(c.from) || freed.has(c.to))
            for (const id of c.edgeIds) {
                const edge = graph.edges.find(e => e.id === id);
                if (edge && !protectedRouteEdge(edge))
                    edge.placementState = 'pinned';
            }
    const ground = fitted ? currentGround(doc) : null;
    if (ground) for (const e of graph.edges) if (loosened.has(e.id) && !e.terrainException && !routeGeometryOnGround(ground, e.points)) { e.origin = 'authored'; e.placementState = 'pinned'; e.terrainException = DETACHED_EXCEPTION; }
}
