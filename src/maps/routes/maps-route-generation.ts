import { validateMap, type MapDocument, type MapLayer, type MapObject, type MapPoint } from '../maps-model';
import type { GenerationOptions } from '../landscape/maps-generator';
import type { RegenerationPlan } from '../generation/maps-regeneration';
import { hash, random } from '../maps-primitives';
import { cooperative } from '../landscape/maps-region-v2';
import { areasCurrent, areasLayer } from '../landscape/maps-v2-areas';
import { namesWater } from '../landscape/maps-v2-water-names';
import { ROUTE_CLASSES, routeSourceCurrent, protectedRouteEdge, routeLength, routesLayer, samePoint, type RouteClass, type RouteGraph, type RouteNode } from './maps-routes';
import { assembleRoutes, RouteNet, ROUTE_REUSE, routeGeometryOnGround, routeGround } from './maps-route-terrain';
import { routeDependencies, routeDensity, v2LayerKey, type RouteDensity } from '../landscape/maps-v2-recipe';
import { reconcileRouteLocations, refreshRouteLoads, rerouteGeneratedEdges, satisfyRequiredRoutes } from './maps-route-updates';
import { acceptRouteCrossings, requireRouteCrossings } from './maps-route-continuity';

/** Automatic route network of a Region/Country V2 map. Terrain decides the viable corridors, destination demand which journeys
 * matter, routes already there draw later journeys into shared trunks, and Pinned/Authored geometry is a fixed corridor
 * the network may join and never moves. Only the Routes layer is written. */

/** Every node, edge and connection this generator makes carries the prefix: a reroll removes or merges exactly those. */
export const GENERATED_ROUTE_ID = 'gr-';
type DestinationKind = 'city' | 'village' | 'site' | 'feature';
/** Density decides who takes part and how much redundancy is kept. The terrain costs are the same at every density. */
const DENSITY: Readonly<Record<Exclude<RouteDensity, 'none'>, { sites: 'linked' | 'all'; features: 'none' | 'linked' | 'all'; cityLinks: number; detour: number; redundancy: (destinations: number) => number }>> = {
	sparse: { sites: 'linked', features: 'none', cityLinks: 0, detour: Infinity, redundancy: () => 0 },
	normal: { sites: 'all', features: 'linked', cityLinks: 2, detour: 1.9, redundancy: n => Math.max(1, Math.round(n * .2)) },
	dense: { sites: 'all', features: 'all', cityLinks: 3, detour: 1.45, redundancy: n => Math.max(2, Math.round(n * .5)) },
};
const WEIGHT: Readonly<Record<DestinationKind, number>> = { city: 1, village: .35, site: .15, feature: .1 };
/** National density adds centres and a few useful alternative through-journeys, never local access. */
const COUNTRY_DENSITY: typeof DENSITY = {
	sparse: { sites: 'all', features: 'none', cityLinks: 0, detour: Infinity, redundancy: () => 0 },
	normal: { sites: 'all', features: 'none', cityLinks: 2, detour: 2.6, redundancy: n => Math.floor(n / 8) },
	dense: { sites: 'all', features: 'none', cityLinks: 3, detour: 2.1, redundancy: n => Math.floor(n / 4) },
};
export interface RouteDiagnostics {
	density: RouteDensity; destinations: number; /** Locations left out, each with the reason. */ skipped: { objectId: string; reason: string }[];
	candidates: number; backbone: number; redundant: number; /** Destination pairs no land path joins, and destinations with no neighbour by land. */ unreachable: [string, string][]; isolated: string[];
	keptEdges: number; nodes: number; edges: number; connections: number; lengthKm: number; classes: Record<RouteClass, number>;
	rawVertices: number; vertices: number; searches: number; expansions: number; /** Simplification was abandoned for the raw mesh paths. */ fallback: boolean;
	required: number; requiredIssues: string[];
	/** Accepted Country Region coverage, not child-map route imports or continuity anchors. */
	country?: { regions: number; servedRegions: string[]; representatives: string[] };
}
/** One line for the map's message area. */
export function routeDiagnosticsSummary(d: RouteDiagnostics): string {
	if (d.density === 'none') return `Routes: automatic routes are off; ${d.keptEdges} pinned or authored edge${d.keptEdges === 1 ? '' : 's'} kept; ${d.required} Required connections routed.${d.requiredIssues.length ? ` Not routed: ${d.requiredIssues.join(' ')}` : ''}`;
	const issues = [...d.requiredIssues, d.isolated.length ? `${d.isolated.length} with no land neighbour` : '', d.unreachable.length ? `${d.unreachable.length} pair${d.unreachable.length === 1 ? '' : 's'} with no land path` : '', d.skipped.length ? `${d.skipped.length} left out (${[...new Set(d.skipped.map(item => item.reason))].join('; ')})` : '', d.fallback ? 'shapes kept as raw mesh paths' : ''].filter(Boolean);
	return `${d.country ? 'Country major routes' : 'Routes'} (${d.density}): ${d.destinations} destinations, ${d.connections} connections (${d.backbone} backbone, ${d.redundant} extra) on ${d.edges} edges, ${Math.round(d.lengthKm).toLocaleString()} km: ${d.classes.primary} primary, ${d.classes.secondary} secondary, ${d.classes.trail} trail.${d.country ? ` Centres in ${d.country.servedRegions.length} of ${d.country.regions} Regions.` : ''}${d.keptEdges ? ` ${d.keptEdges} pinned or authored edge${d.keptEdges === 1 ? '' : 's'} kept.` : ''}${issues.length ? ` Not routed: ${issues.join(', ')}.` : ''}`;
}

const protectedEdge = protectedRouteEdge;
const cross = (a: MapPoint, b: MapPoint, c: MapPoint) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
/** What a reroll keeps: Pinned and Authored edges with their nodes, and every connection that is not an automatic one.
 * A junction an earlier generation made on a kept edge is taken out again when nothing else meets there, so the edge is
 * whole and its accepted shape and ID are as they were. */
export function keptRouteGraph(doc: MapDocument, graph: RouteGraph): RouteGraph {
	const g = structuredClone(graph); g.connections = g.connections.filter(c => !(c.origin === 'generated' && c.policy === 'auto' && c.edgeIds.length));
	// A Required intent survives, but its unprotected path must consume the new accepted ground.
	for (const c of g.connections) if (c.policy === 'required' && c.edgeIds.length && c.edgeIds.every(id => !protectedEdge(g.edges.find(e => e.id === id)!))) c.edgeIds = [];
	const used = new Set(g.connections.flatMap(c => c.edgeIds)); g.edges = g.edges.filter(edge => protectedEdge(edge) || used.has(edge.id));
	for (const node of g.nodes.filter(n => n.id.startsWith(GENERATED_ROUTE_ID) && !n.objectId && !n.lineage)) {
		const incident = g.edges.filter(edge => edge.from === node.id || edge.to === node.id), first = incident.find(edge => edge.to === node.id), second = incident.find(edge => edge.from === node.id);
		if (incident.length !== 2 || !first || !second || first === second || first.from === second.to || g.connections.some(c => c.from === node.id || c.to === node.id)) continue;
		const same = (key: 'class' | 'origin' | 'placementState' | 'routedByTerrain' | 'terrainException' | 'load') => first[key] === second[key];
		if (!same('class') || !same('origin') || !same('placementState') || !same('routedByTerrain') || !same('terrainException') || !same('load') || first.lineage || second.lineage || JSON.stringify(first.inputs) !== JSON.stringify(second.inputs)) continue;
		if (g.connections.some(c => { const i = c.edgeIds.indexOf(first.id), j = c.edgeIds.indexOf(second.id); return (i < 0) !== (j < 0) || i >= 0 && Math.abs(i - j) !== 1; })) continue;
		const before = first.points[first.points.length - 2]!, after = second.points[1]!, straight = Math.abs(cross(before, after, node.point)) < 1e-13;
		first.points = [...(straight ? first.points.slice(0, -1) : first.points), ...second.points.slice(1)]; first.to = second.to; first.lengthKm = routeLength(doc, first.points);
		g.edges = g.edges.filter(edge => edge !== second); for (const c of g.connections) c.edgeIds = c.edgeIds.filter(id => id !== second.id);
	}
	const ends = new Set([...g.edges.flatMap(edge => [edge.from, edge.to]), ...g.connections.flatMap(c => [c.from, c.to])]);
	const previouslyAttached = new Set(graph.edges.flatMap(edge => [edge.from, edge.to]));
	// An explicit reconnection retains a now-detached Location binding, including a node generation originally made.
	// Unused automatic endpoints removed by this reroll are still rebuilt with its key as in R2.
	g.nodes = g.nodes.filter(node => node.lineage || ends.has(node.id) || !!node.objectId && (!node.id.startsWith(GENERATED_ROUTE_ID) || !previouslyAttached.has(node.id)));
	return g;
}

interface Destination { object: MapObject; kind: DestinationKind; weight: number; node: RouteNode; vertex: number; point: MapPoint; }
type EligibleDestination = Pick<Destination, 'object' | 'kind' | 'weight' | 'point'> & { region: string | null };
/** Semantic eligibility precedes terrain diagnostics: a local Site is not a failed national road destination. */
function countryDestinationEligible(object: MapObject, kind: DestinationKind, density: Exclude<RouteDensity, 'none'>): boolean {
	return kind === 'city' || kind === 'site' && density !== 'sparse'
		&& (object.importance === 1 || density === 'dense' && object.importance === 2 && !!object.lorePath);
}
/** Select real usable Country Locations. No synthetic Region-centroid endpoint and no child route read.
 * Each occupied Region keeps its strongest city even when only a local city is available; national centres always
 * participate. Density admits at most 1/2/3 significant cities per Region. Undivided land uses its major cities. */
function countryDestinations(candidates: EligibleDestination[], density: Exclude<RouteDensity, 'none'>, diagnostics: RouteDiagnostics): EligibleDestination[] {
	const selected = new Set<EligibleDestination>(), groups = new Map<string, EligibleDestination[]>();
	const rank = (a: EligibleDestination, b: EligibleDestination) => Number(b.object.feature === 'capital') - Number(a.object.feature === 'capital')
		|| (a.object.importance ?? 2) - (b.object.importance ?? 2) || b.weight - a.weight || a.object.id.localeCompare(b.object.id, 'en');
	for (const d of candidates) {
		if (d.kind === 'city') {
			if (d.object.feature === 'capital' || d.object.importance === 1 || !d.region && (d.object.importance ?? 2) <= 2) selected.add(d);
			if (d.region) { const group = groups.get(d.region) ?? []; group.push(d); groups.set(d.region, group); }
		} else selected.add(d); // Candidates already passed Country Kind/Site significance and terrain eligibility.
	}
	const representatives: string[] = [], budget = density === 'sparse' ? 1 : density === 'normal' ? 2 : 3;
	for (const group of groups.values()) {
		group.sort(rank); selected.add(group[0]!); representatives.push(group[0]!.object.id);
		for (const d of group.filter(d => (d.object.importance ?? 2) <= 2).slice(0, budget)) selected.add(d);
	}
	diagnostics.country!.representatives = representatives;
	diagnostics.country!.servedRegions = [...new Set([...selected].flatMap(d => d.region ? [d.region] : []))];
	for (const d of candidates) if (!selected.has(d)) diagnostics.skipped.push({ objectId: d.object.id, reason: d.kind === 'city' ? 'below national centre budget' : 'local detail omitted at Country scale' });
	return candidates.filter(d => selected.has(d));
}
/** The route graph a generation writes: the kept graph, plus a network generated for `density` on the accepted ground. */
export async function buildRoutes(doc: MapDocument, key: string, density: RouteDensity, options: GenerationOptions): Promise<{ graph: RouteGraph; diagnostics: RouteDiagnostics }> {
	const { checkpoint } = cooperative(options), original = routesLayer(doc)?.routes ?? { version: 1 as const, nodes: [], edges: [], connections: [] }, graph = keptRouteGraph(doc, original);
	const rng = random(`demand:${key}`), reuseFloor = .72 + rng() * .1, maxDetour = 1.12 + rng() * .1;
	const diagnostics: RouteDiagnostics = { density, destinations: 0, skipped: [], candidates: 0, backbone: 0, redundant: 0, unreachable: [], isolated: [], keptEdges: graph.edges.length, nodes: 0, edges: 0, connections: 0, lengthKm: 0,
		classes: { primary: 0, secondary: 0, trail: 0 }, rawVertices: 0, vertices: 0, searches: 0, expansions: 0, fallback: false, required: 0, requiredIssues: [] };
	const requiredReport = { reroutedEdges: 0, connections: 0, classifiedEdges: 0, searches: 0, expansions: 0, review: [] as string[] }, controls = { canProceed: () => !options.signal.aborted, routingKey: key };
	acceptRouteCrossings(doc, graph, false, true); requireRouteCrossings(doc, graph);
	// The remaining generated portions of an authored intent also consume the reroll's current ground.
	rerouteGeneratedEdges(doc, graph, graph.edges.filter(e => !protectedEdge(e)), controls, requiredReport);
	satisfyRequiredRoutes(doc, graph, controls, requiredReport); await checkpoint();
	diagnostics.required = graph.connections.filter(c => c.policy === 'required' && c.edgeIds.length).length; diagnostics.requiredIssues = requiredReport.review;
	if (density === 'none') { refreshRouteLoads(doc, graph); diagnostics.searches = requiredReport.searches; diagnostics.expansions = requiredReport.expansions; return { graph, diagnostics }; }
	const country = doc.scale === 'country', rules = (country ? COUNTRY_DENSITY : DENSITY)[density], taken = new Set([doc.mapId, ...doc.layers.flatMap(l => [l.id, ...l.features.map(f => f.id)]), ...doc.objects.map(o => o.id), ...doc.views.map(v => v.id), ...original.nodes.map(n => n.id), ...original.edges.map(e => e.id), ...original.connections.map(c => c.id), ...graph.nodes.map(n => n.id), ...graph.edges.map(e => e.id), ...graph.connections.map(c => c.id)]);
	const stamp = hash(key).toString(36), counters = { n: 0, e: 0, c: 0 };
	// Deterministic IDs: the layer key and a counter, skipping any ID the document already holds.
	const id = (kind: 'n' | 'e' | 'c') => { for (;;) { const next = `${GENERATED_ROUTE_ID}${stamp}-${kind}${counters[kind]++}`; if (!taken.has(next)) { taken.add(next); return next; } } };
	const kept = graph.nodes.length, ground = routeGround(doc), areas = country ? areasLayer(doc)?.areas : undefined;
	if (country) diagnostics.country = { regions: areas?.administrative.length ?? 0, servedRegions: [], representatives: [] };
	if (country && !areasCurrent(doc)) throw new Error('Country route generation needs current Region ownership. Re-fit or regenerate areas first.');
	const candidates: EligibleDestination[] = [];
	const destinations: Omit<Destination, 'vertex'>[] = [];
	for (const object of doc.objects) {
		// The place of an inland sea or a large lake names the water; no road leads there.
		if (object.geometry?.type !== 'point' || namesWater(object)) continue;
		const lore = object.lorePath ? options.routes?.lore?.(object.lorePath) : undefined, named = (lore?.kind ?? object.kind).toLowerCase().replace(/\s+/gu, '-');
		const kind: DestinationKind | null = named === 'city' ? 'city' : named === 'village' || named === 'settlement' ? 'village' : named === 'site' ? 'site' : named === 'natural-feature' ? 'feature' : null;
		const linked = !!object.lorePath; if (!kind || kind === 'site' && rules.sites === 'linked' && !linked || kind === 'feature' && (rules.features === 'none' || rules.features === 'linked' && !linked)) continue;
		const point = object.geometry.point, skip = (reason: string) => { diagnostics.skipped.push({ objectId: object.id, reason }); };
		if (country && !countryDestinationEligible(object, kind, density)) { skip('local detail omitted at Country scale'); continue; }
		const cell = ground.locator.at(point);
		if (!ground.passable[cell]) { skip(ground.barrier[cell] === 2 ? 'on water' : ground.barrier[cell] === 3 ? 'outside this map’s land' : 'on impassable terrain'); continue; }
		if (object.needsAttention) { skip('needs repair'); continue; }
		const populationValue = lore?.population ?? (country ? object.generatedPopulation : undefined);
		const population = populationValue !== undefined && Number.isFinite(populationValue) && populationValue > 0 ? 1 + .6 * Math.min(1, Math.log10(1 + populationValue) / 6) : 1;
		candidates.push({ object, kind, point, region: areas?.administrative[areas.owner[cell] ?? -1] ?? null,
			weight: WEIGHT[kind] * [1.3, 1, .8][(object.importance ?? 2) - 1]! * population * (country && object.feature === 'capital' ? 1.8 : 1) });
	}
	for (const { object, kind, point, weight } of country ? countryDestinations(candidates, density, diagnostics) : candidates) {
		const skip = (reason: string) => { diagnostics.skipped.push({ objectId: object.id, reason }); };
		// Usable Location identity is persistent even when its automatic path is rerolled.
		const existing = graph.nodes.find(node => node.objectId === object.id) ?? original.nodes.find(node => node.objectId === object.id)
			?? graph.nodes.find(node => !node.objectId && !node.lineage && ['junction', 'crossing', 'pass'].includes(node.role) && samePoint(node.point, point));
		if (existing && !samePoint(existing.point, point)) { skip('moved since its kept route was accepted'); continue; }
		if (graph.nodes.some(node => node.id !== existing?.id && samePoint(node.point, point))) { skip('coincides with another accepted endpoint'); continue; }
		const node = existing ? structuredClone(existing) : { id: id('n'), role: 'location' as const, point: [...point] as MapPoint, objectId: object.id }; if (!graph.nodes.some(n => n.id === node.id)) graph.nodes.push(node);
		// A new Location on a retained crossing/junction reuses that stable node. Two identities
		// on one mesh vertex would make assembled journeys end at the wrong endpoint.
		node.role = 'location'; node.objectId = object.id;
		const accepted = graph.nodes.find(n => n.id === node.id)!; accepted.role = node.role; accepted.objectId = object.id;
		destinations.push({ object, kind, weight, node, point });
	}
	diagnostics.destinations = destinations.length;
	const usableEdges = new Set<string>(), net = new RouteNet(doc, graph, edge => {
		if (!routeSourceCurrent(doc, edge) && !routeGeometryOnGround(ground, edge.points)) return Infinity;
		usableEdges.add(edge.id); return ROUTE_REUSE.pinned;
	}, { key, reuseFloor }), places: Destination[] = destinations.map(d => ({ ...d, vertex: net.nodeVertex.get(d.node.id)! })), count = places.length;
	// Bounded work whatever the terrain: each search settles a vertex at most once.
	net.limit = net.size * (16 + 8 * count);
	const pairKey = (a: number, b: number) => a < b ? a * 65536 + b : b * 65536 + a;
	const policy = new Map(graph.connections.map(c => [[c.from, c.to].sort().join(':'), c]));
	const decided = (a: number, b: number) => { const c = policy.get([places[a]!.node.id, places[b]!.node.id].sort().join(':')); return !!c && !(c.policy === 'auto' && !c.edgeIds.length); };
	// Sparse candidates: destinations whose terrain-cost regions touch. One search finds the settlements that neighbour each
	// other and a second the neighbours of every lesser destination, so a site hangs off the network and never bends a
	// trunk through itself. A pair an existing policy already decides (a kept connection, a Blocked pair) is never a demand.
	const settled = places.flatMap((d, i) => d.kind === 'city' || d.kind === 'village' ? [i] : []), lesser = (i: number) => places[i]!.kind === 'site' || places[i]!.kind === 'feature';
	const pairs = [...net.neighbourPairs(settled.map(i => places[i]!.vertex)).map(pair => ({ ...pair, a: settled[pair.a]!, b: settled[pair.b]!, tier: 0 })),
		...(settled.length < count ? net.neighbourPairs(places.map(d => d.vertex)).filter(pair => lesser(pair.a) || lesser(pair.b)).map(pair => ({ ...pair, tier: 1 })) : [])].filter(pair => !decided(pair.a, pair.b));
	// Prefer a city's own catchment over chains of village-to-village journeys. Population/importance
	// can attract a nearby settlement, but never justify choosing a city over 35% farther away.
	const land = new Int32Array(ground.n).fill(-1); let region = 0;
	for (let i = 0; i < ground.n; i++) if (ground.passable[i] && land[i] === -1) {
		const queue = [i]; land[i] = region;
		for (let k = 0; k < queue.length; k++) for (const j of ground.neighbours[queue[k]!]!) if (ground.passable[j] && land[j] === -1) { land[j] = region; queue.push(j); }
		region++;
	}
	const cities = places.flatMap((d, i) => d.kind === 'city' ? [i] : []), direct = (a: number, b: number) => net.km(places[a]!.vertex, places[b]!.vertex);
	const sameLand = (a: number, b: number) => land[ground.locator.at(places[a]!.point)] === land[ground.locator.at(places[b]!.point)];
	const prefer = (a: number, b: number, tier: number) => {
		if (decided(a, b)) return;
		const existing = pairs.find(p => pairKey(p.a, p.b) === pairKey(a, b));
		if (existing) existing.tier = Math.min(existing.tier, tier);
		else pairs.push({ a: Math.min(a, b), b: Math.max(a, b), tier, km: direct(a, b), cost: direct(a, b) });
	};
	const representatives = new Set(diagnostics.country?.representatives);
	for (const a of cities) for (const b of cities.filter(b => b !== a && sameLand(a, b)).sort((x, y) => direct(a, x) - direct(a, y) || x - y).slice(0, country ? 1 : 2)) prefer(a, b, -2);
	// Regional centres also seek a centre beyond their own Region. This is bounded candidate demand,
	// not a capital star or a copy of local Region roads; the shared terrain backbone chooses the corridor.
	if (country) for (let a = 0; a < count; a++) if (representatives.has(places[a]!.object.id) || places[a]!.object.feature === 'capital') {
		const source = candidates.find(d => d.object.id === places[a]!.object.id)!;
		const b = cities.filter(b => b !== a && sameLand(a, b) && representatives.has(places[b]!.object.id)
			&& candidates.find(d => d.object.id === places[b]!.object.id)!.region !== source.region)
			.sort((x, y) => direct(a, x) / Math.sqrt(places[x]!.weight) - direct(a, y) / Math.sqrt(places[y]!.weight) || x - y)[0];
		if (b !== undefined) prefer(a, b, -2);
	}
	for (let a = 0; a < count; a++) if (places[a]!.kind !== 'city') {
		const nearby = cities.filter(b => sameLand(a, b) && !decided(a, b)).sort((x, y) => direct(a, x) - direct(a, y) || x - y);
		if (!nearby.length) continue;
		const nearest = direct(a, nearby[0]!), neighbours = places.flatMap((_, b) => b !== a && sameLand(a, b) ? [direct(a, b)] : []);
		if (lesser(a) && nearest > Math.min(...neighbours) * 2) continue;
		const city = nearby.filter(b => direct(a, b) <= nearest * 1.35).sort((x, y) => direct(a, x) / Math.sqrt(places[x]!.weight) - direct(a, y) / Math.sqrt(places[y]!.weight) || x - y)[0]!;
		prefer(a, city, -1);
	}
	// Narrow order variation among otherwise comparable alternatives; policy and city priorities stay fixed.
	for (const pair of pairs) pair.cost *= .92 + rng() * .16;
	diagnostics.candidates = pairs.length; await checkpoint();
	const paired = new Set(pairs.flatMap(pair => [pair.a, pair.b]));
	diagnostics.isolated = places.flatMap((d, i) => !paired.has(i) && !graph.edges.some(edge => usableEdges.has(edge.id) && (edge.from === d.node.id || edge.to === d.node.id)) ? [d.object.id] : []);
	// Destinations the kept network already joins need no backbone link between them.
	const group = places.map((_, i) => i), find = (i: number): number => group[i] === i ? i : group[i] = find(group[i]!), component = new Map<string, number>();
	graph.nodes.forEach((node, i) => component.set(node.id, i));
	for (let changed = true; changed;) { changed = false; for (const edge of graph.edges) { if (!usableEdges.has(edge.id)) continue; const a = component.get(edge.from)!, b = component.get(edge.to)!; if (a !== b) { const low = Math.min(a, b); component.set(edge.from, low); component.set(edge.to, low); changed = true; } } }
	for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) if (component.get(places[i]!.node.id) === component.get(places[j]!.node.id)) group[find(i)] = find(j);
	const backbone = [...pairs].sort((x, y) => x.tier - y.tier || x.cost - y.cost || x.a - y.a || x.b - y.b).filter(pair => { const a = find(pair.a), b = find(pair.b); if (a === b) return false; group[a] = b; return true; });
	const weight = (pair: { a: number; b: number }) => places[pair.a]!.weight * places[pair.b]!.weight, chosen = new Set(backbone.map(pair => pairKey(pair.a, pair.b)));
	const demands: { a: number; b: number; path: number[] }[] = [];
	const locationVertices = new Map(graph.nodes.filter(n => n.objectId).map(n => [net.nodeVertex.get(n.id)!, n.id]));
	const blockedPairs = new Set(graph.connections.filter(c => c.policy === 'blocked').map(c => [c.from, c.to].sort().join(':')));
	const pathKm = (path: readonly number[]) => path.slice(1).reduce((sum, v, i) => sum + net.km(path[i]!, v), 0);
	const automaticPath = (a: number, b: number) => {
		const source = places[a]!.vertex, target = places[b]!.vertex;
		const permitted = (reuse: boolean, transit: boolean) => {
			const avoid = new Set(transit ? [] : [...locationVertices.keys()].filter(v => v !== source && v !== target));
			for (;;) {
				const path = net.find(source, target, undefined, { reuse, avoid }); if (!path) return null;
				const stops = path.flatMap((v, i) => locationVertices.has(v) ? [{ v, i, node: locationVertices.get(v)! }] : []);
				let conflict: number | undefined;
				for (let k = 1; k < stops.length; k++) {
					const from = stops[k - 1]!, to = stops[k]!;
					if (!blockedPairs.has([from.node, to.node].sort().join(':'))) continue;
					// A fixed surviving Required/protected corridor remains authoritative. Blocked cannot create a new direct leg.
					if (net.keys(path.slice(from.i, to.i + 1)).every(link => net.along.has(link))) continue;
					conflict = to.v !== source && to.v !== target ? to.v : from.v; break;
				}
				if (conflict === undefined) return path;
				if (conflict === source || conflict === target) return null;
				avoid.add(conflict);
			}
		};
		let transit = false, directPath = permitted(false, transit);
		// A physical bottleneck may require other Locations. A blocked pair still permits travel via a third Location.
		if (!directPath) { transit = true; directPath = permitted(false, transit); }
		if (!directPath) return null;
		const shared = permitted(true, transit);
		// Accepted shared corridors are fixed infrastructure; the reroll's detour cap applies
		// to its own fresh network, rather than encouraging a parallel copy of that infrastructure.
		return shared && (net.keys(shared).some(link => net.along.has(link)) || pathKm(shared) <= pathKm(directPath) * maxDetour) ? shared : directPath;
	};
	const route = async (pair: { a: number; b: number }): Promise<number[] | null> => {
		const path = automaticPath(pair.a, pair.b); await checkpoint();
		if (!path) diagnostics.unreachable.push([places[pair.a]!.object.id, places[pair.b]!.object.id]);
		return path;
	};
	// The most important links are laid first, so lesser journeys find a trunk to join.
	for (const pair of backbone.sort((x, y) => x.tier - y.tier || weight(y) - weight(x) || x.cost - y.cost || x.a - y.a || x.b - y.b)) {
		const path = await route(pair); if (!path) continue;
		net.commit(path); demands.push({ ...pair, path }); diagnostics.backbone++;
	}
	// Limited redundancy: a further link is kept only where the network makes a journey a real detour.
	const limit = rules.redundancy(count);
	if (limit > 0) {
		const extra = pairs.filter(pair => !chosen.has(pairKey(pair.a, pair.b))).map(pair => ({ a: pair.a, b: pair.b, km: pair.km }));
		// Important longer-range pairs: each city and its nearest few cities, whether or not their regions touch.
		for (const a of cities) for (const b of cities.filter(other => other !== a).sort((x, y) => direct(a, x) - direct(a, y) || x - y).slice(0, rules.cityLinks)) {
			const key = pairKey(a, b); if (chosen.has(key) || decided(a, b) || extra.some(pair => pairKey(pair.a, pair.b) === key)) continue;
			extra.push({ a: Math.min(a, b), b: Math.max(a, b), km: direct(a, b) * 1.3 });
		}
		const detour = (pair: { a: number; b: number; km: number }) => net.networkKm(places[pair.a]!.vertex, places[pair.b]!.vertex) / pair.km;
		const ranked = extra.map(pair => ({ pair, score: Math.min(1e6, detour(pair)) * Math.sqrt(weight(pair)) })).sort((x, y) => y.score - x.score || x.pair.a - y.pair.a || x.pair.b - y.pair.b);
		await checkpoint();
		for (const { pair } of ranked) {
			if (diagnostics.redundant >= limit) break;
			const importance = Math.sqrt(weight(pair)); if (detour(pair) < rules.detour * (importance >= .8 ? .8 : importance >= .3 ? 1 : 1.2)) continue;
			const path = automaticPath(pair.a, pair.b); await checkpoint(); if (!path) continue;
			// A link that would only retrace corridors already there adds no road.
			const added = net.keys(path).reduce((sum, link, i) => sum + (net.along.has(link) || net.usage.has(link) ? 0 : net.km(path[i]!, path[i + 1]!)), 0);
			if (added < pair.km * .25) continue;
			net.commit(path); demands.push({ a: pair.a, b: pair.b, path }); diagnostics.redundant++;
		}
	}
	const built = assembleRoutes(doc, graph, net, demands.map(demand => demand.path), { origin: 'generated', placementState: 'generated', routed: false, roles: true, classOf: () => 'trail', node: () => id('n'), edge: () => id('e') });
	demands.forEach((demand, k) => {
		if (!built.walks[k]!.length) return;
		const from = places[demand.a]!.node.id, to = places[demand.b]!.node.id, existing = graph.connections.find(c => c.policy === 'auto' && (c.from === from && c.to === to || c.from === to && c.to === from));
		const flow = { weight: weight(demand), major: places[demand.a]!.kind === 'city' && places[demand.b]!.kind === 'city' };
		if (existing) { existing.edgeIds = existing.from === from ? built.walks[k]! : [...built.walks[k]!].reverse(); existing.demand = flow; delete existing.attempt; }
		else graph.connections.push({ id: original.connections.find(c => c.origin === 'generated' && c.policy === 'auto' && (c.from === from && c.to === to || c.from === to && c.to === from))?.id ?? id('c'), from, to, policy: 'auto', origin: 'generated', edgeIds: built.walks[k]!, demand: flow });
	});
	const ends = new Set([...graph.edges.flatMap(edge => [edge.from, edge.to]), ...graph.connections.flatMap(c => [c.from, c.to])]);
	graph.nodes = graph.nodes.filter((node, i) => i < kept || ends.has(node.id));
	refreshRouteLoads(doc, graph); await checkpoint();
	const created = new Set(built.created), made = graph.edges.filter(edge => created.has(edge.id));
	Object.assign(diagnostics, { nodes: graph.nodes.length, edges: made.length, connections: graph.connections.filter(c => c.origin === 'generated' && c.policy === 'auto').length, lengthKm: made.reduce((sum, edge) => sum + edge.lengthKm, 0),
		rawVertices: built.rawVertices, vertices: built.vertices, searches: net.searches + requiredReport.searches, expansions: net.expansions + requiredReport.expansions, fallback: built.fallback });
	for (const kind of ROUTE_CLASSES) diagnostics.classes[kind] = made.filter(edge => edge.class === kind).length;
	return { graph, diagnostics };
}

/** The Routes step of a Region/Country V2 generation, after the physical generator: `out` already holds every other layer of
 * the plan. Nothing but the Routes layer and its place in the named views is changed. */
export async function generateRouteLayer(input: MapDocument, out: MapDocument, plan: RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	out = reconcileRouteLocations(input, out, { canProceed: () => !options.signal.aborted, deferGenerated: plan.regenerated.includes('routes') });
	if (!plan.v2 || !plan.regenerated.includes('routes')) return out;
	options.progress?.('routes');
	const key = v2LayerKey(plan.seed, plan.v2, 'routes'), previous = routesLayer(out), { graph, diagnostics } = await buildRoutes(out, key, routeDensity(plan.v2.recipe), options);
	options.routes?.report?.(diagnostics);
	// A map that has never had a route gets no empty layer.
	if (!previous && !graph.nodes.length && !graph.edges.length && !graph.connections.length) return out;
	let id = previous?.id ?? 'layer-routes'; while (!previous && out.layers.some(l => l.id === id)) id += '-1';
	const layer: MapLayer = { id, kind: 'routes', revision: (previous?.revision ?? 0) + 1, features: [], generatedWith: { seed: plan.seed, settings: { ...input.generator.settings }, key },
		dependsOn: routeDependencies(plan.v2.recipe).flatMap(kind => { const upstream = out.layers.find(l => l.kind === kind); return upstream ? [{ layerId: upstream.id, revision: upstream.revision }] : []; }), routes: graph };
	if (previous) out.layers[out.layers.indexOf(previous)] = layer;
	else { out.layers.push(layer); for (const view of out.views) if (!view.visibleLayers.includes(id)) view.visibleLayers.push(id); }
	if (options.signal.aborted) throw new Error('Generation cancelled. No output was committed.');
	validateMap(out); return out;
}
