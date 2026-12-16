import type { MapDocument, MapPoint } from '../maps-model';
import type { SpatialPosition } from '../rendering/maps-projection';
import { CheckpointRouteReader, checkpointStamp, type CheckpointAttachment, type CheckpointEdge } from './maps-checkpoint-travel';
import { routeGroundCurrent, routeIssueReader, routesLayer, routesSupported } from './maps-routes';
import { routeGeometryOnGround, routeGround, type RouteGround } from './maps-route-terrain';

export interface LandscapeEndpoint { node: string; points: MapPoint[]; km: number; }

/** Adapts accepted R6 roads; the existing R6 reader remains the endpoint authority.
 * Ineligible roads never enter the transient graph or checkpoint hit index. */
export class LandscapeCheckpointReader extends CheckpointRouteReader {
	private readonly incident = new Map<string, CheckpointEdge>();
	private readonly endpointCache = new Map<string, CheckpointAttachment[]>();
	constructor(document: MapDocument, private readonly endpoints: (position: SpatialPosition) => LandscapeEndpoint[]) {
		const layer = routesLayer(document), graph = layer?.routes, extent = document.generator.v2?.recipe.extent;
		if (!routesSupported(document) || !graph || !extent || !routeGroundCurrent(document)) throw new Error('Checkpoint routing requires current accepted Region or Country roads.');
		const issue = routeIssueReader(document), edges = new Map<string, CheckpointEdge>();
		for (const edge of graph.edges) if (!issue(edge).length) edges.set(edge.id, { ...edge, hash: checkpointStamp([edge.from, edge.to, edge.points, edge.lengthKm, edge.class, edge.inputs, edge.lineage, edge.terrainException]) });
		const sideMetres = Math.min(extent.widthKm, extent.heightKm) * 1000;
		super(document, {
			nodes: new Map(graph.nodes.map(n => [n.id, n.point])), edges,
			identity: checkpointStamp([document.mapId, document.generator.seed, extent, layer.id, layer.revision, layer.generatedWith?.key,
				document.layers.filter(l => ['boundary','elevation','water','rivers','climate','terrain'].includes(l.kind)).map(l => [l.id,l.revision,l.generatedWith?.key])]),
			gridMetres: Math.max(100, sideMetres / 128), snapMetres: document.scale === 'continent' || document.scale === 'world' ? sideMetres * .012 : Math.min(5000, sideMetres * .012), detourKm: Math.min(5, Math.min(extent.widthKm, extent.heightKm) * .002),
		});
		for (const edge of this.graph.edges) for (const node of [edge.from, edge.to]) if (!this.incident.has(node)) this.incident.set(node, edge);
	}
	private ground: RouteGround | null = null;
	/** A planned point's connector must stay on the accepted ground. Journeys never reach this: their endpoints don't attach with checks. */
	protected override access(a: MapPoint, b: MapPoint): boolean {
		if (Math.hypot(a[0] - b[0], a[1] - b[1]) < .00001) return true;
		this.ground ??= routeGround(this.document);
		return routeGeometryOnGround(this.ground, [this.normal(a), this.normal(b)]);
	}
	protected override freeEndpoint(point: MapPoint): CheckpointAttachment[] { return this.attach(point, this.snapLimitMetres, true); }
	protected override endpoint(position: SpatialPosition): CheckpointAttachment[] {
		const key = JSON.stringify(position), known = this.endpointCache.get(key); if (known) return known;
		const result = this.endpoints(position).flatMap(endpoint => {
			const edge = this.incident.get(endpoint.node); if (!edge) return [];
			return [{ edgeId: edge.id, hash: edge.hash, fraction: edge.from === endpoint.node ? 0 : 1, point: this.nodes.get(endpoint.node)!, access: endpoint.points[0]!, km: endpoint.km }];
		});
		if (this.endpointCache.size >= 256) this.endpointCache.delete(this.endpointCache.keys().next().value!); this.endpointCache.set(key, result); return result;
	}
}
