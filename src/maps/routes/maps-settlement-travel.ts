import type { MapDocument, MapPoint } from '../maps-model';
import { urbanPoint } from '../city/maps-city';
import { isVillageMap } from '../village/maps-village';
import { villageStreetGraph } from '../village/maps-village-consumers';
import { staleLayers } from '../generation/maps-regeneration';
import type { SpatialPosition } from '../rendering/maps-projection';
import { inside, type PolygonArea } from '../landscape/maps-v2-mesh';
import { v2LayerKey } from '../landscape/maps-v2-recipe';
import '../../../tools/city-structure-lab/js/geom.js';
import '../../../tools/city-structure-lab/js/saga-import.js';

import { CheckpointRouteReader, SegmentIndex, checkpointStamp, type CheckpointEdge, type CheckpointRoadClass, type CheckpointAttachment, type CheckpointSuggestion } from './maps-checkpoint-travel';
export { checkpointStamp as settlementStamp } from './maps-checkpoint-travel';
export type SettlementEdge = CheckpointEdge;
export type SettlementSuggestion = CheckpointSuggestion;
type SettlementRoadClass = CheckpointRoadClass;
type Attachment = CheckpointAttachment;
interface PhysicalSegment { a: MapPoint; b: MapPoint; half?: number; gated?: boolean; }
const settlementStamp = checkpointStamp;
const gap = (p: MapPoint, a: MapPoint, b: MapPoint) => {
	const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
	return { t, point: [a[0] + dx * t, a[1] + dy * t] as MapPoint, metres: Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t) };
};
function intersects(a: MapPoint, b: MapPoint, c: MapPoint, d: MapPoint): boolean {
	const cross = (p: MapPoint, q: MapPoint, r: MapPoint) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
	const ab = [cross(a, b, c), cross(a, b, d)], cd = [cross(c, d, a), cross(c, d, b)];
	return ab[0]! * ab[1]! <= 0 && cd[0]! * cd[1]! <= 0 && Math.max(a[0], b[0]) >= Math.min(c[0], d[0]) && Math.max(c[0], d[0]) >= Math.min(a[0], b[0]) && Math.max(a[1], b[1]) >= Math.min(c[1], d[1]) && Math.max(c[1], d[1]) >= Math.min(a[1], b[1]);
}
const inAreas = (p: MapPoint, areas: readonly PolygonArea[]) => areas.some(a => inside(p, a.outer) && !a.holes.some(h => inside(p, h)));
interface Physical {
	standing: { land: PolygonArea[]; lakes: PolygonArea[] } | null;
	channels: { x: number; y: number; hw: number }[][]; exclusions: PolygonArea[];
}
interface PhysicalReader {
	readSagaFrame(doc: MapDocument, allowIndependent: boolean): unknown;
	readSagaPhysical(doc: MapDocument, frame: unknown): Physical;
}
function settlementNetwork(document: MapDocument) {
	const v=document.generator.v2,extent=v?.recipe.extent;
	if(document.scale!=='city'||!extent)throw new Error('Settlement travel requires a City or Village map.');
	const source={extent,identity:'',edges:new Map<string,SettlementEdge>(),nodes:new Map<string,MapPoint>(),obstacles:new SegmentIndex<PhysicalSegment>(64),gates:[] as MapPoint[],
	normal:(p:MapPoint):MapPoint=>[p[0]/(extent.widthKm*1000),p[1]/(extent.heightKm*1000)],
	metres:(p:MapPoint):MapPoint=>[p[0]*extent.widthKm*1000,p[1]*extent.heightKm*1000],
	length:(points:readonly MapPoint[]):number=>points.reduce((sum,p,i)=>sum+(i?Math.hypot((p[0]-points[i-1]![0])*extent.widthKm,(p[1]-points[i-1]![1])*extent.heightKm):0),0),
	barrier(line:MapPoint[],closed=false,gated=false):void{for(let i=1;i<line.length+(closed?1:0);i++)this.obstacles.add({a:line[i-1]!,b:line[i%line.length]!,gated});}
	};
	const village = isVillageMap(document), layer = document.layers.find(l => l.kind === (village ? 'village' : 'urban'));
	if (!layer?.generatedWith?.key || layer.generatedWith.key !== v2LayerKey(document.generator.seed, v, village ? 'village' : 'urban') || layer.dependsOn.some(dep => document.layers.find(l => l.id === dep.layerId)?.revision !== dep.revision)
		|| ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain'].some(kind => !layer.dependsOn.some(dep => document.layers.some(l => l.id === dep.layerId && l.kind === kind && l.revision === dep.revision)))
		|| staleLayers(document).some(k => ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain', village ? 'village' : 'urban'].includes(k))) throw new Error('Settlement streets or physical ground are stale. Regenerate or repair the map.');
	source.identity = settlementStamp([document.mapId, document.generator.seed, extent, layer.id, layer.revision, layer.generatedWith.key,
		document.layers.filter(l => ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain'].includes(l.kind)).map(l => [l.id, l.revision, l.generatedWith?.key])]);
	const put = (id: string, from: string, to: string, points: MapPoint[], cls: SettlementRoadClass) => {
		const lengthKm = source.length(points); if (!(lengthKm > 0) || !source.nodes.has(from) || !source.nodes.has(to)) throw new Error('Accepted street references need repair.');
		const edge = { id, from, to, points, lengthKm, class: cls, hash: settlementStamp([from, to, points, lengthKm, cls]) }; source.edges.set(id, edge);
	};
	if (village) {
		const villageSource = villageStreetGraph(document);
		if (Math.abs(villageSource.frame[0] - extent.widthKm * 1000) > .001 || Math.abs(villageSource.frame[1] - extent.heightKm * 1000) > .001) throw new Error('Village street frame changed.');
		for (const node of villageSource.nodes) source.nodes.set(node.id, source.normal(node.point));
		for (const edge of villageSource.edges) put(edge.id, edge.from, edge.to, edge.points.map(p => source.normal(p)), edge.class === 'road' ? edge.roadClass ?? 'road' : edge.class);
		const palisade = layer.village?.structure.palisade;
		if (palisade) { source.barrier(palisade.ring, true, true); source.gates = palisade.gates.map(g => g.point); }
	} else {
		const urban = layer.urban; if (!urban || urban.layout !== 'lab-1') throw new Error('Accepted City streets are unavailable.');
		const pairs = new Map<string, { a: number; b: number; cls: SettlementRoadClass }>();
		const priority: Record<SettlementRoadClass, number> = { primary: 0, main: 1, secondary: 2, road: 3, street: 4, lane: 5, rural: 6, trail: 7, track: 8, drove: 9 };
		const add = (a: number, b: number, cls: SettlementRoadClass) => { const low = Math.min(a, b), high = Math.max(a, b), id = `street-${low}-${high}`, known = pairs.get(id); if (!known || priority[cls] < priority[known.cls]) pairs.set(id, { a: low, b: high, cls }); };
		const roadClasses = new Map(v.inherited?.anchors.filter(a => a.ref.type === 'road').map(a => [a.ref.id, a.attributes?.class]));
		for (const street of urban.streets) {
			const inherited = street.road ? roadClasses.get(street.road) : undefined, cls = street.class === 'main' ? 'main' : inherited === 'primary' || inherited === 'secondary' || inherited === 'trail' ? inherited : 'road';
			for (let i = 1; i < street.nodes.length; i++) add(street.nodes[i - 1]!, street.nodes[i]!, cls);
		}
		for (const cls of ['street', 'lane', 'rural'] as const) for (let i = 0; i < urban.ways[cls].length; i += 2) add(urban.ways[cls][i]!, urban.ways[cls][i + 1]!, cls);
		for (const [id, pair] of pairs) {
			for (const n of [pair.a, pair.b]) if (!source.nodes.has(`corner-${n}`)) source.nodes.set(`corner-${n}`, urbanPoint(urban, n));
			put(id, `corner-${pair.a}`, `corner-${pair.b}`, [urbanPoint(urban, pair.a), urbanPoint(urban, pair.b)], pair.cls);
		}
		for (const wall of urban.walls) source.barrier(wall.nodes.map(n => source.metres(urbanPoint(urban, n))), wall.closed, true);
		source.gates = urban.gates.filter(g => g.kind !== 'water').map(g => source.metres(urbanPoint(urban, g.node)));
	}

	return source;
}
export class SettlementTravelReader extends CheckpointRouteReader {
	private obstacles: SegmentIndex<PhysicalSegment>;
	private physical: Physical | null = null;
	private gates: MapPoint[];
	private objectById;
	private endpointCache=new Map<string,Attachment[]>();
	constructor(document: MapDocument){const source=settlementNetwork(document);super(document,source);this.obstacles=source.obstacles;this.gates=source.gates;this.objectById=new Map(document.objects.map(o=>[o.id,o]));}
	private barrier(line: MapPoint[], closed = false, gated = false): void { for (let i = 1; i < line.length + (closed ? 1 : 0); i++) this.obstacles.add({ a: line[i - 1]!, b: line[i % line.length]!, gated }); }
	protected override access(a: MapPoint, b: MapPoint): boolean {
		if (Math.hypot(a[0] - b[0], a[1] - b[1]) < .00001) return true;
		if (!this.physical) {
			const reader = (window as typeof window & { CityLab: PhysicalReader }).CityLab;
			this.physical = reader.readSagaPhysical(this.document, reader.readSagaFrame(this.document, true));
			for (const channel of this.physical.channels) for (let i = 1; i < channel.length; i++) { const p = channel[i - 1]!, q = channel[i]!, half = Math.max(p.hw, q.hw); this.obstacles.add({ a: [p.x, p.y], b: [q.x, q.y], half }, half); }
			for (const area of [...(this.physical.standing?.land ?? []), ...(this.physical.standing?.lakes ?? []), ...this.physical.exclusions]) { this.barrier(area.outer, true); for (const hole of area.holes) this.barrier(hole, true); }
		}
		const physical = this.physical, mid: MapPoint = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
		if ([a, mid, b].some(p => physical.standing && (!inAreas(p, physical.standing.land) || inAreas(p, physical.standing.lakes)) || inAreas(p, physical.exclusions))) return false;
		for (const s of this.obstacles.near(a, b)) {
			if (s.half) { if (intersects(a, b, s.a, s.b) || Math.min(gap(a, s.a, s.b).metres, gap(b, s.a, s.b).metres, gap(s.a, a, b).metres, gap(s.b, a, b).metres) <= s.half) return false; }
			else if (intersects(a, b, s.a, s.b)) {
				const dx = b[0] - a[0], dy = b[1] - a[1], sx = s.b[0] - s.a[0], sy = s.b[1] - s.a[1], den = dx * sy - dy * sx;
				if (!s.gated || Math.abs(den) < 1e-12) return false;
				const t = ((s.a[0] - a[0]) * sy - (s.a[1] - a[1]) * sx) / den, hit: MapPoint = [a[0] + dx * t, a[1] + dy * t];
				if (!this.gates.some(p => gap(p, s.a, s.b).metres < .1 && Math.hypot(p[0] - hit[0], p[1] - hit[1]) < 1)) return false;
			}
		}
		return true;
	}
	/** How far a Location, or a planned point, may stand from a street it reaches on foot. */
	private accessLimitMetres(): number { return Math.min(40, Math.min(this.extent.widthKm, this.extent.heightKm) * 20); }
	/** A planned point meets the same limit and the same water, wall and gate check as a Location, without being one. */
	protected override freeEndpoint(point: MapPoint): Attachment[] { return this.attach(point, this.accessLimitMetres(), true); }
	protected override endpoint(position: SpatialPosition): Attachment[] {
		const key = JSON.stringify(position), known = this.endpointCache.get(key); if (known) return known;
		const object = position.objectId && this.objectById.get(position.objectId);
		if (position.status !== 'resolved' || !position.point || position.hierarchical || position.area || !object || !object.lorePath || object.needsAttention || object.geometry?.type !== 'point' || this.length([position.point, object.geometry.point]) > 1e-9) return [];
		const result = this.attach(position.point, this.accessLimitMetres(), true);
		if (this.endpointCache.size >= 256) this.endpointCache.delete(this.endpointCache.keys().next().value!); this.endpointCache.set(key, result); return result;
	}
}
// Storage snapshots are immutable and already strictly validated. Weak ownership
// shares one bounded derivation between leaves without retaining closed maps.
const readers = new WeakMap<MapDocument, SettlementTravelReader>();
export function settlementTravelReader(document: MapDocument): SettlementTravelReader {
	let reader = readers.get(document); if (!reader) { reader = new SettlementTravelReader(document); readers.set(document, reader); } return reader;
}
