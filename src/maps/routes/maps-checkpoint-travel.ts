import type { MapDocument, MapPoint } from '../maps-model';
import type { AtlasJourneyMap } from '../atlas/maps-atlas-journeys';
import { isImageMap, type MapRecord } from '../image/maps-image-model';
import type { SpatialPosition } from '../rendering/maps-projection';
import type { JourneyPath } from '../timeline/maps-timeline-journeys';
import { hash, Heap } from '../maps-primitives';
import { TRAVEL_PROFILES, type TravelCheckpoint, type TravelEdgeRef, type TravelProfile, type CheckpointTravelAssignment } from '../../timeline/timeline-travel';

export const checkpointStamp = (value: unknown): string => hash(JSON.stringify(value)).toString(16).padStart(8, '0');
export type CheckpointRoadClass = 'main' | 'primary' | 'secondary' | 'trail' | 'road' | 'street' | 'lane' | 'rural' | 'track' | 'drove';
export interface CheckpointEdge { id: string; from: string; to: string; points: MapPoint[]; lengthKm: number; class: CheckpointRoadClass; hash: string; }
export interface CheckpointAttachment extends TravelCheckpoint { access: MapPoint; km: number; }
type Attachment = CheckpointAttachment;
interface Segment { a: MapPoint; b: MapPoint; edge: CheckpointEdge; start: number; end: number; }
export interface CheckpointNetwork { nodes: Map<string, MapPoint>; edges: Map<string, CheckpointEdge>; identity: string; gridMetres?: number; snapMetres?: number; detourKm?: number; }
const review = (reason: string): JourneyPath => ({ status: 'needs-review', reason: 'Needs review: '+reason, points: [], edges: [] });
export interface CheckpointSuggestion extends JourneyPath { profile: TravelProfile; }

/** Metre grid, with a hard candidate budget. A crowded query refuses rather than
 * silently dropping an obstacle or choosing a different attachment. */
export class SegmentIndex<T extends { a: MapPoint; b: MapPoint }> {
	private cells = new Map<string, T[]>();
	constructor(private size = 32) {}
	add(segment: T, margin = 0): void {
		const { a, b } = segment, steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (this.size / 2))), seen = new Set<string>();
		const radius = Math.ceil(margin / this.size) + 1;
		for (let k = 0; k <= steps; k++) {
			const x = Math.floor((a[0] + (b[0] - a[0]) * k / steps) / this.size), y = Math.floor((a[1] + (b[1] - a[1]) * k / steps) / this.size);
			for (let j = -radius; j <= radius; j++) for (let i = -radius; i <= radius; i++) {
				const key = `${x + i},${y + j}`; if (seen.has(key)) continue; seen.add(key);
				const bucket = this.cells.get(key) ?? []; bucket.push(segment); this.cells.set(key, bucket);
			}
		}
	}
	near(a: MapPoint, b = a, margin = 0): T[] {
		const found = new Set<T>();
		for (let y = Math.floor((Math.min(a[1], b[1]) - margin) / this.size); y <= Math.floor((Math.max(a[1], b[1]) + margin) / this.size); y++)
			for (let x = Math.floor((Math.min(a[0], b[0]) - margin) / this.size); x <= Math.floor((Math.max(a[0], b[0]) + margin) / this.size); x++)
				for (const segment of this.cells.get(`${x},${y}`) ?? []) { found.add(segment); if (found.size > 4096) throw new Error('Street access query exceeds its local budget. Choose a less crowded position.'); }
		return [...found];
	}
}
const gap = (p: MapPoint, a: MapPoint, b: MapPoint) => {
	const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
	return { t, point: [a[0] + dx * t, a[1] + dy * t] as MapPoint, metres: Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t) };
};
/** Shared transient routing over accepted topology. Adapters own source validation
 * and endpoint access; checkpoints only split the search, never the source graph. */
export abstract class CheckpointRouteReader<D extends MapRecord | AtlasJourneyMap = MapDocument> {
	readonly edges: Map<string, CheckpointEdge>;
	readonly nodes: Map<string, MapPoint>;
	readonly graph: { edges: CheckpointEdge[]; nodes: { id: string; point: MapPoint }[] };
	readonly identity: string;
	readonly extent: { widthKm: number; heightKm: number };
	readonly snapLimitMetres: number;
	private readonly detourKm: number;
	private adjacency = new Map<string, CheckpointEdge[]>();
	private streets: SegmentIndex<Segment>;
	private cache = new Map<string, CheckpointSuggestion[]>();
	private cachedVertices = 0;
	private readonly nodeOrder: string[];
	private readonly nodeIndex: Map<string, number>;
	searches = 0;
	constructor(readonly document: D, network: CheckpointNetwork, extent?: {widthKm:number;heightKm:number}) {
		this.extent = extent ?? (isImageMap(document) ? {widthKm:document.image.width/1000,heightKm:document.image.height/1000} : (document as MapDocument).generator.v2!.recipe.extent); this.identity = network.identity; this.nodes = network.nodes; this.edges = network.edges;
		this.snapLimitMetres = network.snapMetres ?? 25; this.detourKm = network.detourKm ?? .025;
		this.streets = new SegmentIndex<Segment>(network.gridMetres ?? 32);
		this.graph = { edges: [...this.edges.values()].sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0), nodes: [...this.nodes].map(([id,point]) => ({id,point})) };
		this.nodeOrder = [...this.nodes.keys()].sort(); this.nodeIndex = new Map(this.nodeOrder.map((id,i) => [id,i]));
		for (const edge of this.graph.edges) {
			for (const id of [edge.from,edge.to]) { const list = this.adjacency.get(id) ?? []; list.push(edge); this.adjacency.set(id,list); }
			let run = 0;
			for (let i = 1; i < edge.points.length; i++) {
				const a = this.metres(edge.points[i-1]!), b = this.metres(edge.points[i]!), end = run + Math.hypot(b[0]-a[0],b[1]-a[1]) / 1000 / edge.lengthKm;
				this.streets.add({a,b,edge,start:run,end}); run = end;
			}
		}
	}
	protected abstract endpoint(position: SpatialPosition): Attachment[];
	/** Points chosen for an estimate. Only this reader recognizes them, so no other position can borrow their access. */
	private readonly planned = new WeakMap<SpatialPosition, number>();
	/** A point chosen for an estimate. Only the reader that made it routes it, and it is never an assignable position.
	 * `reachMetres` is how far the click could mean, for a map whose snap limit is fixed while its zoom isn't (the Atlas). */
	plannedPoint(point: MapPoint, reachMetres = 0): SpatialPosition {
		const position: SpatialPosition = { status: 'resolved', point: [point[0], point[1]], reason: 'Planned point.' };
		this.planned.set(position, Math.max(0, reachMetres)); return position;
	}
	/** A planned point's road access. Each map keeps its own checks; the default is the nearest road within the snap limit,
	 * or within the click's reach where that is further. */
	protected freeEndpoint(point: MapPoint, reachMetres = 0): Attachment[] { return this.attach(point, Math.max(this.snapLimitMetres, reachMetres), false); }
	/** Every other position goes to the unchanged `endpoint`. */
	private attachments(position: SpatialPosition): Attachment[] {
		const reach = this.planned.get(position);
		return reach === undefined ? this.endpoint(position) : this.freeEndpoint(position.point!, reach);
	}
	protected access(_a: MapPoint, _b: MapPoint): boolean { return false; }
	protected metres(p: MapPoint): MapPoint { return [p[0] * this.extent.widthKm * 1000, p[1] * this.extent.heightKm * 1000]; }
	protected normal(p: MapPoint): MapPoint { return [p[0] / (this.extent.widthKm * 1000), p[1] / (this.extent.heightKm * 1000)]; }
	protected length(points: readonly MapPoint[]): number { return points.reduce((sum, p, i) => sum + (i ? Math.hypot((p[0] - points[i - 1]![0]) * this.extent.widthKm, (p[1] - points[i - 1]![1]) * this.extent.heightKm) : 0), 0); }
	/** Clicks snap only to existing polylines, within a bounded physical tolerance. */
	snap(point: MapPoint, toleranceMetres = 12): TravelCheckpoint {
		const attachment = this.attach(point, Math.min(this.snapLimitMetres, Math.max(.01, toleranceMetres)), false)[0];
		if (!attachment) throw new Error('Click an accepted road or path within the snap tolerance.');
		const { edgeId, hash, fraction, point: at } = attachment; return { edgeId, hash, fraction, point: at };
	}
	protected attach(point: MapPoint, bound: number, validate: boolean): Attachment[] {
		const p = this.metres(point), found: Attachment[] = [];
		for (const s of this.streets.near(p, p, bound)) {
			const nearest = gap(p, s.a, s.b); if (nearest.metres > bound) continue;
			const raw = s.start + (s.end - s.start) * nearest.t, fraction = raw < 1e-12 ? 0 : raw > 1 - 1e-12 ? 1 : raw, edge = s.edge;
			found.push({ edgeId: edge.id, hash: edge.hash, fraction, point: this.at(edge, fraction), access: point, km: nearest.metres / 1000 });
		}
		found.sort((a, b) => a.km - b.km || a.edgeId.localeCompare(b.edgeId, 'en') || a.fraction - b.fraction);
		// Only the nearest physical street access authorizes entry. Nearby parallel
		// or crossing roads do not become interchangeable attachment points.
		const nearest = found.find(candidate => !validate || this.access(p, this.metres(candidate.point)));
		return nearest ? [nearest] : [];
	}
	at(edge: CheckpointEdge, fraction: number): MapPoint {
		let run = 0; const target = edge.lengthKm * fraction;
		for (let i = 1; i < edge.points.length; i++) { const a = edge.points[i - 1]!, b = edge.points[i]!, km = this.length([a, b]); if (target <= run + km + 1e-12) { const t = Math.max(0, Math.min(1, (target - run) / km)); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; } run += km; }
		return edge.points.at(-1)!;
	}
	geometry(ref: TravelEdgeRef): MapPoint[] {
		const edge = this.edges.get(ref.edgeId); if (!edge || ref.start === undefined || ref.end === undefined) return [];
		const low = Math.min(ref.start, ref.end), high = Math.max(ref.start, ref.end), points = [this.at(edge, low)]; let run = 0;
		for (let i = 1; i < edge.points.length; i++) { run += this.length([edge.points[i - 1]!, edge.points[i]!]) / edge.lengthKm; if (run > low + 1e-12 && run < high - 1e-12) points.push(edge.points[i]!); }
		points.push(this.at(edge, high)); return ref.start < ref.end ? points : points.reverse();
	}
	/** A saved checkpoint as this reader places it. */
	currentCheckpoint(point: TravelCheckpoint): TravelCheckpoint { return point; }
	checkpointError(point: TravelCheckpoint): string {
		const edge = this.edges.get(point.edgeId);
		return !edge || point.hash !== edge.hash || this.length([point.point, this.at(edge, point.fraction)]) > 1e-9 ? 'Checkpoint road changed or disappeared. Move or remove this checkpoint explicitly.' : '';
	}
	private ref(edge: CheckpointEdge, start: number, end: number): TravelEdgeRef { return { edgeId: edge.id, from: start < end ? edge.from : edge.to, to: start < end ? edge.to : edge.from, hash: edge.hash, start, end }; }
	private location(edge: CheckpointEdge, fraction: number): string { return fraction === 0 ? edge.from : fraction === 1 ? edge.to : `${edge.id}@${fraction}`; }
	private weight(edge: CheckpointEdge, profile: TravelProfile): number {
		if (profile === 'shortest') return 1;
		const major = edge.class === 'main' || edge.class === 'primary', secondary = edge.class === 'secondary' || edge.class === 'road';
		return profile === 'main-roads' ? major ? 1 : secondary ? 1.35 : edge.class === 'street' ? 1.8 : 3.2 : major ? 3.2 : secondary ? 2.2 : edge.class === 'street' ? 1.2 : 1;
	}
	private leg(starts: readonly Attachment[], goals: readonly Attachment[], profile: TravelProfile, budget: { left: number }): TravelEdgeRef[] | null {
		this.searches++;
		const heap = new Heap(), ids = this.nodeOrder, index = this.nodeIndex;
		const distances = new Map<string, number>(), previous = new Map<string, { node: string; ref: TravelEdgeRef }>(), roots = new Map<string, TravelEdgeRef[]>();
		let best = Infinity, result: TravelEdgeRef[] | null = null;
		for (const start of starts) {
			const first = this.edges.get(start.edgeId)!;
			for (const goal of goals) if (goal.edgeId === first.id) {
				const cost = start.km + goal.km + Math.abs(start.fraction - goal.fraction) * first.lengthKm * this.weight(first, profile);
				if (cost < best) { best = cost; result = start.fraction === goal.fraction ? [] : [this.ref(first, start.fraction, goal.fraction)]; }
			}
			for (const [node, fraction] of [[first.from, 0], [first.to, 1]] as const) {
				const km = start.km + Math.abs(fraction - start.fraction) * first.lengthKm * this.weight(first, profile);
				if (km >= (distances.get(node) ?? Infinity)) continue;
				distances.set(node, km); roots.set(node, fraction === start.fraction ? [] : [this.ref(first, start.fraction, fraction)]); heap.push(km, index.get(node)!);
			}
		}
		let entry;
		while ((entry = heap.pop())) {
			const [cost, i] = entry, at = ids[i]!; if (cost !== distances.get(at)) continue; if (cost > best) break;
			for (const goal of goals) {
				const last = this.edges.get(goal.edgeId)!;
				for (const [node, fraction] of [[last.from, 0], [last.to, 1]] as const) if (at === node) {
				const total = cost + goal.km + Math.abs(goal.fraction - fraction) * last.lengthKm * this.weight(last, profile);
				if (total < best) {
					best = total; const reversed: TravelEdgeRef[] = []; let n = at;
					while (previous.has(n)) { const step = previous.get(n)!; reversed.push(step.ref); n = step.node; if (reversed.length > 2048) throw new Error('This route exceeds 2048 road sections. Choose closer confirmed stops.'); }
					result = [...roots.get(n)!, ...reversed.reverse(), ...(goal.fraction === fraction ? [] : [this.ref(last, fraction, goal.fraction)])];
				}
			}
			}
			for (const edge of this.adjacency.get(at) ?? []) {
				if (--budget.left < 0) throw new Error('Route search limit reached. Reduce checkpoints or choose closer endpoints.');
				const next = edge.from === at ? edge.to : edge.from, total = cost + edge.lengthKm * this.weight(edge, profile);
				if (total >= (distances.get(next) ?? Infinity) || total > best) continue;
				distances.set(next, total); previous.set(next, { node: at, ref: this.ref(edge, edge.from === at ? 0 : 1, edge.from === at ? 1 : 0) }); roots.delete(next); heap.push(total, index.get(next)!);
			}
		}
		return result;
	}
	endpointStamp(from: SpatialPosition, to: SpatialPosition): string { return checkpointStamp([from, to].map(p => [p.status, p.objectId, p.point, !!p.area, !!p.hierarchical])); }
	suggestions(from: SpatialPosition, to: SpatialPosition, checkpoints: readonly TravelCheckpoint[] = []): CheckpointSuggestion[] {
		// Whether each end is planned is part of the key: a look-alike position must never receive a planned point's route.
		const key = JSON.stringify([from, to, checkpoints, this.planned.get(from) ?? null, this.planned.get(to) ?? null]), known = this.cache.get(key); if (known) return known;
		if (checkpoints.length > 16) throw new Error('A journey supports at most 16 checkpoints.');
		for (const checkpoint of checkpoints) { const error = this.checkpointError(checkpoint); if (error) throw new Error(error); }
		const starts = this.attachments(from), ends = this.attachments(to); if (!starts.length || !ends.length) return this.remember(key, []);
		const stops = [starts, ...checkpoints.map(p => [{ ...p, access: p.point, km: 0 }]), ends], result: CheckpointSuggestion[] = [], budget = { left: 1200000 };
		let shortest = Infinity;
		for (const [profile] of TRAVEL_PROFILES) {
			const refs: TravelEdgeRef[] = []; let failed = false;
			for (let i = 1; i < stops.length; i++) { const leg = this.leg(stops[i - 1]!, stops[i]!, profile, budget); if (!leg) { failed = true; break; } refs.push(...leg); }
			if (failed || !refs.length) continue;
			if (refs.length > 2048) { if (profile === 'shortest') throw new Error('This route exceeds 2048 road sections. Choose closer confirmed stops.'); continue; }
			const path = this.walk(from, to, refs, checkpoints); if (path.status !== 'routed') { if (profile === 'shortest') throw new Error(path.reason); continue; }
			const cost = path.drawingLength === undefined ? path.lengthKm! : path.drawingLength / 1000;
			if (profile === 'shortest') shortest = cost;
			if (cost > shortest * 1.8 + this.detourKm) continue;
			const coverage = (edges: TravelEdgeRef[]) => { const spans = new Map<string, number>(); for (const ref of edges) spans.set(ref.edgeId, (spans.get(ref.edgeId) ?? 0) + Math.abs(ref.end! - ref.start!) * this.edges.get(ref.edgeId)!.lengthKm); return spans; };
			const own = coverage(refs);
			if (result.some(other => { const theirs = coverage(other.edges), overlap = [...own].reduce((sum, [id, km]) => sum + Math.min(km, theirs.get(id) ?? 0), 0); return overlap / Math.max([...own.values()].reduce((a,b)=>a+b,0), [...theirs.values()].reduce((a,b)=>a+b,0)) > .85; })) continue;
			result.push({ ...path, profile });
		}
		return this.remember(key, result);
	}
	private remember(key: string, result: CheckpointSuggestion[]): CheckpointSuggestion[] {
		const vertices = result.reduce((sum, path) => sum + path.points.length, 0);
		while (this.cache.size && (this.cache.size >= 256 || this.cachedVertices + vertices > 200000)) { const oldest = this.cache.keys().next().value!; this.cachedVertices -= this.cache.get(oldest)!.reduce((sum, path) => sum + path.points.length, 0); this.cache.delete(oldest); }
		this.cache.set(key, result); this.cachedVertices += vertices; return result;
	}
	/** Validate the exact authored walk, without finding a replacement route. */
	walk(from: SpatialPosition, to: SpatialPosition, refs: readonly TravelEdgeRef[], checkpoints: readonly TravelCheckpoint[] = []): JourneyPath {
		try {
			const entry = refs[0], exit = refs.at(-1), first = entry && this.edges.get(entry.edgeId), last = exit && this.edges.get(exit.edgeId);
			const start = first && entry.start !== undefined ? this.attachments(from).find(p => this.location(this.edges.get(p.edgeId)!, p.fraction) === this.location(first, entry.start!)) : undefined;
			const end = last && exit.start !== undefined && exit.end !== undefined ? this.attachments(to).find(p => this.location(this.edges.get(p.edgeId)!, p.fraction) === this.location(last, exit.end!)) : undefined;
			if (!start || !end || !refs.length || refs.length > 2048) return review('confirmed endpoints have no supported road access or the path exceeds its limit.');
			for (const point of checkpoints) if (this.checkpointError(point)) return review(this.checkpointError(point));
			let at = this.location(this.edges.get(start.edgeId)!, start.fraction), checkpoint = 0, km = start.km + end.km;
			const points: MapPoint[] = [start.access, start.point];
			for (const ref of refs) {
				const edge = this.edges.get(ref.edgeId);
				if (!edge || edge.hash !== ref.hash || ref.start === undefined || ref.end === undefined || !Number.isFinite(ref.start) || !Number.isFinite(ref.end) || Math.min(ref.start, ref.end) < 0 || Math.max(ref.start, ref.end) > 1 || ref.start === ref.end
					|| ref.from !== (ref.start < ref.end ? edge.from : edge.to) || ref.to !== (ref.start < ref.end ? edge.to : edge.from) || at !== this.location(edge, ref.start)) return review('a directed road reference changed, disappeared or is disconnected.');
				let visited = ref.start;
				while (checkpoint < checkpoints.length) {
					const cp = checkpoints[checkpoint]!, cpEdge = this.edges.get(cp.edgeId)!;
					if (this.location(cpEdge, cp.fraction) === at && visited === ref.start) checkpoint++;
					else if (cp.edgeId === edge.id && (ref.end > ref.start ? cp.fraction >= visited && cp.fraction <= ref.end : cp.fraction <= visited && cp.fraction >= ref.end)) { checkpoint++; visited = cp.fraction; }
					else break;
				}
				points.push(...this.geometry(ref).slice(1)); km += Math.abs(ref.end - ref.start) * edge.lengthKm; at = this.location(edge, ref.end);
				if (points.length > 40000) return review('route geometry exceeds the 40,000-vertex playback limit. Shorten the journey.');
			}
			while (checkpoint < checkpoints.length && this.location(this.edges.get(checkpoints[checkpoint]!.edgeId)!, checkpoints[checkpoint]!.fraction) === at) checkpoint++;
			if (at !== this.location(this.edges.get(end.edgeId)!, end.fraction) || checkpoint !== checkpoints.length) return review('the accepted path no longer visits its ordered checkpoints and endpoint attachments.');
			points.push(end.access);
			return this.present({ status: 'routed', reason: 'Suggested route through the known network.', points: points.filter((p, i) => !i || this.length([p, points[i - 1]!]) > 1e-12), lengthKm: km, edges: [...refs] });
		} catch (error) { return review(error instanceof Error ? error.message : 'road access is unavailable.'); }
	}
	protected present(path: JourneyPath): JourneyPath { return path; }
	assigned(from: SpatialPosition, to: SpatialPosition, row: CheckpointTravelAssignment): JourneyPath {
		return row.graph !== this.identity || row.endpoints !== this.endpointStamp(from, to) ? review('road generation or confirmed endpoint position changed. Edit the assignment explicitly.') : this.walk(from, to, row.edges, row.checkpoints);
	}
}
