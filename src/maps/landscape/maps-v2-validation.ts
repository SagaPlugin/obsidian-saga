import type { MapDocument, MapGeometry, MapPoint } from '../maps-model';
import { inside, signedArea, type PolygonArea } from './maps-v2-mesh';
import { holdsHandedRoads, REGION_V2_LAYERS, REGION_V2_PHYSICAL_LAYERS, v2Dependencies, validateGenerationV2, worldAtlas, type V2Layer } from './maps-v2-recipe';
import { WORLD_POLAR_LIMIT, worldLatitude } from './maps-world-projection';

/** Above the largest detail preset (about 20,000 sites), with room for the sampler's overshoot. */
const MAX_SITES = 30000;
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(`Map needs repair: V2 ${message}`); }
const point = (v: unknown): v is MapPoint => Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1);
function intersects(a: MapPoint, b: MapPoint, c: MapPoint, d: MapPoint): boolean {
	if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0])
		|| Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) return false;
	const cross = (p: MapPoint, q: MapPoint, r: MapPoint) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
	const on = (p: MapPoint, q: MapPoint, r: MapPoint) => Math.abs(cross(p, q, r)) < 1e-12 && r[0] >= Math.min(p[0], q[0]) && r[0] <= Math.max(p[0], q[0]) && r[1] >= Math.min(p[1], q[1]) && r[1] <= Math.max(p[1], q[1]);
	return cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0 || on(a, b, c) || on(a, b, d) || on(c, d, a) || on(c, d, b);
}
export function validRing(value: unknown): value is MapPoint[] {
	if (!Array.isArray(value) || value.length < 3 || !value.every(point) || Math.abs(signedArea(value)) < 1e-12) return false;
	const n = value.length;
	// Most cold-load rings are tiny dual cells. Numeric comparisons avoid a Set
	// and coordinate-string allocation for every cell, with the same equality.
	if (n <= 48) {
		for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (value[i]![0] === value[j]![0] && value[i]![1] === value[j]![1]) return false;
	} else if (new Set(value.map(p => p.join(','))).size !== n) return false;
	const crosses = (i: number, j: number) => j >= i + 2 && !(i === 0 && j === n - 1) && intersects(value[i]!, value[(i + 1) % n]!, value[j]!, value[(j + 1) % n]!);
	if (n <= 48) { for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) if (crosses(i, j)) return false; return true; }
	// A long ring: two edges can only meet inside a square both reach, so only edges sharing a square are compared.
	const box = bounds(value), squares = edgeSquares(value, box, Math.ceil(Math.sqrt(n)));
	for (const edges of squares) for (let a = 0; a < edges.length; a++) for (let b = a + 1; b < edges.length; b++) if (crosses(edges[a]!, edges[b]!)) return false;
	return true;
}
type Box = [number, number, number, number];
function bounds(ring: readonly MapPoint[]): Box {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const [x, y] of ring) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
	return [x0, y0, x1, y1];
}
/** Edge indexes (ascending) of `ring` under every square of a `size`×`size` grid over `box` that the edge's own box touches. */
function edgeSquares(ring: readonly MapPoint[], box: Box, size: number): number[][] {
	const squares: number[][] = Array.from({ length: size * size }, () => []), w = (box[2] - box[0]) / size || 1, h = (box[3] - box[1]) / size || 1;
	const col = (x: number) => Math.max(0, Math.min(size - 1, Math.floor((x - box[0]) / w))), row = (y: number) => Math.max(0, Math.min(size - 1, Math.floor((y - box[1]) / h)));
	ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]!;
		for (let y = row(Math.min(p[1], q[1])); y <= row(Math.max(p[1], q[1])); y++) for (let x = col(Math.min(p[0], q[0])); x <= col(Math.max(p[0], q[0])); x++) squares[y * size + x]!.push(i); });
	return squares;
}
interface RingIndex { box: Box; size?: number; squares?: number[][]; }
function ringsCross(a: MapPoint[], b: MapPoint[], cache: Map<MapPoint[],RingIndex>): boolean {
    const entry=(ring:MapPoint[])=>{let held=cache.get(ring);if(!held){held={box:bounds(ring)};cache.set(ring,held);}return held;};
	const boxA = entry(a).box, boxB = entry(b).box;
	if (boxA[0] > boxB[2] || boxB[0] > boxA[2] || boxA[1] > boxB[3] || boxB[1] > boxA[3]) return false;
	if (a.length * b.length <= 4096) return a.some((p, i) => b.some((q, j) => intersects(p, a[(i + 1) % a.length]!, q, b[(j + 1) % b.length]!)));
	// Reuse the long outline's index within this validation only. A footprint can
    // have hundreds of holes: rebuilding its full grid for every hole dominated
    // City inspection and packing. Query each smaller edge's exact bounding box.
    const large=a.length>=b.length?a:b,small=large===a?b:a,index=entry(large),box=index.box;
    if(!index.squares){index.size=Math.ceil(Math.sqrt(large.length));index.squares=edgeSquares(large,box,index.size);}
    const size=index.size!,w=(box[2]-box[0])/size||1,h=(box[3]-box[1])/size||1;
    const col=(x:number)=>Math.max(0,Math.min(size-1,Math.floor((x-box[0])/w))),row=(y:number)=>Math.max(0,Math.min(size-1,Math.floor((y-box[1])/h)));
    for(let i=0;i<small.length;i++){const p=small[i]!,q=small[(i+1)%small.length]!;for(let y=row(Math.min(p[1],q[1]));y<=row(Math.max(p[1],q[1]));y++)for(let x=col(Math.min(p[0],q[0]));x<=col(Math.max(p[0],q[0]));x++)for(const j of index.squares[y*size+x]!)if(intersects(p,q,large[j]!,large[(j+1)%large.length]!))return true;}
    return false;
}
export function validAreas(value: unknown): value is PolygonArea[] {
	if (!Array.isArray(value) || !value.length) return false;
    const indexes=new Map<MapPoint[],RingIndex>(),cross=(a:MapPoint[],b:MapPoint[])=>ringsCross(a,b,indexes);
	for (const a of value as PolygonArea[]) {
		if (!a || !validRing(a.outer) || !Array.isArray(a.holes) || !a.holes.every(validRing)) return false;
		for (let i = 0; i < a.holes.length; i++) { const h = a.holes[i]!;
			if (!inside(h[0]!, a.outer) || cross(h, a.outer)) return false;
			if (a.holes.slice(i + 1).some(other => cross(h, other) || inside(h[0]!, other) || inside(other[0]!, h))) return false;
		}
	}
	// Disjoint components may contain another component only within a hole (islands in lakes).
	for (let i = 0; i < value.length; i++) for (let j = i + 1; j < value.length; j++) {
		const a = value[i] as PolygonArea, b = value[j] as PolygonArea;
		const contains = (p: MapPoint, area: PolygonArea) => inside(p, area.outer) && !area.holes.some(h => inside(p, h));
		if (cross(a.outer, b.outer) || contains(a.outer[0]!, b) || contains(b.outer[0]!, a)) return false;
	}
	return true;
}
export function geometryPath(g: MapGeometry): string {
	const ring = (ps: MapPoint[]) => `M${ps.map(p => p.join(',')).join('L')}Z`;
	if (g.type === 'point') return '';
	if (g.type === 'multipolygon') return g.polygons.map(p => ring(p.outer) + p.holes.map(ring).join('')).join('');
	return `M${g.points.map(p => p.join(',')).join('L')}${g.type === 'polygon' ? 'Z' : ''}`;
}
/** Validate persisted internal samples too: corrupt/stale topology must never become generation input. */
export function validateV2Document(doc: MapDocument): void {
	validateGenerationV2(doc.generator.v2);
	const country = doc.generator.v2.recipe.scale === 'country';
	check(doc.scale === doc.generator.v2.recipe.scale && doc.generator.id === `${doc.scale}-v2`, 'generator scale mismatch.');
	for (const layer of doc.layers) check(REGION_V2_LAYERS.includes(layer.kind as typeof REGION_V2_LAYERS[number]) || layer.kind === 'routes' && (doc.scale === 'region' || doc.scale === 'country' || !!doc.generator.v2.imported && (doc.scale === 'continent' || doc.scale === 'world') || holdsHandedRoads(doc)) || (layer.kind === 'municipal' || layer.kind === 'urban' || layer.kind === 'village') && doc.scale === 'city', 'unsupported layer.');
	if (!doc.layers.length) return;
	check(REGION_V2_PHYSICAL_LAYERS.every(k => doc.layers.some(l => l.kind === k)), 'incomplete layer set.');
	const d = doc.layers.find(l => l.kind === 'boundary')!.simulation;
	check(d?.kind === 'domain', 'domain simulation missing.');
	const m = d.mesh; check(m && Array.isArray(m.sites) && m.sites.length >= 3 && m.sites.length <= MAX_SITES && m.sites.every(point), 'invalid sites.');
	const n = m.sites.length, numeric = (a: unknown, min = 0, max = 1): a is number[] => Array.isArray(a) && a.length === n && a.every(v => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max);
	const index = (i: number) => Number.isInteger(i) && i >= 0 && i < n;
	check(numeric(d.mask, -2, 2) && Array.isArray(m.neighbours) && m.neighbours.length === n && Array.isArray(m.cells) && m.cells.length === n && m.cells.every(validRing) && Array.isArray(m.boundary) && m.boundary.length === n && m.boundary.every(v => typeof v === 'boolean'), 'invalid mesh arrays.');
	check(m.neighbours.every((ns, i) => Array.isArray(ns) && ns.length >= 2 && new Set(ns).size === ns.length && ns.every(j => index(j) && j !== i && m.neighbours[j]?.includes(i))), 'invalid adjacency.');
	check(Array.isArray(m.triangles) && m.triangles.every(t => Array.isArray(t) && t.length === 3 && new Set(t).size === 3 && t.every(index) && t.every((j, i) => m.neighbours[j]!.includes(t[(i + 1) % 3]!))), 'invalid Delaunay triangles.');
	check(Math.abs(m.cells.reduce((sum, cell) => sum + signedArea(cell), 0) - 1) < 1e-5, 'dual cells do not cover the domain.');
	// The atlas of a World does not wrap and its poles are lines: land on its edge or beyond the polar limit is geography this map cannot hold.
	if (worldAtlas(doc)) check(d.mask.every((v, i) => v <= 0 || !m.boundary[i] && Math.abs(worldLatitude(m.sites[i]![1])) <= WORLD_POLAR_LIMIT), 'World geometry is unsupported: land on the atlas seam or at a pole.');
	// Cells beyond a linked child's footprint or a Country's border that are neither its land nor sea: ascending, and never land.
	// A map whose geography was detached from its parent keeps that ground as it was accepted: there every such cell carries
	// the mask it was given as foreign ground (-1), which no cell of a map's own sea has.
	const outside = d.outside; check(outside === undefined || Array.isArray(outside) && outside.every((i, k) => index(i) && d.mask[i]! <= 0 && (k === 0 || i > outside[k - 1]!))
		&& (!!doc.generator.v2.inherited || country || outside.every(i => d.mask[i] === -1)), 'invalid outside cells.');
	// The map's own large lake lies on its land; a border drawn in since can leave part of it abroad.
	check(d.lake === undefined || Array.isArray(d.lake) && d.lake.length > 0 && d.lake.every((i, k) => index(i) && (d.mask[i]! > 0 || !!outside?.includes(i)) && (k === 0 || i > d.lake![k - 1]!)), 'invalid lake cells.');
	check(d.shore === undefined || Array.isArray(d.shore) && d.shore.length > 0 && d.shore.every((i, k) => index(i) && (!!d.lake?.includes(i) || !!outside?.includes(i)) && (k === 0 || i > d.shore![k - 1]!)), 'invalid lake cells.');
	// Lineage names what a feature continues: an inherited anchor on a linked child, a projected one on a map generated around child maps.
	const lineage = (list: unknown, length: number) => list === undefined || (!!doc.generator.v2!.inherited || !!doc.generator.v2!.protected) && Array.isArray(list) && list.length === length && list.every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]*$/u.test(id));
	for (const layer of doc.layers) {
		// Authored routes are optional persistent graph geometry, not generated simulation. So is a City's municipal area (`maps-city.ts`).
		if (layer.kind === 'routes' || layer.kind === 'municipal') continue;
		check(typeof layer.generatedWith?.key === 'string', 'missing generation key.');
		// Earlier Country/Continent Locations did not consume political ownership. Read them losslessly;
		// their old key/missing Areas input derives staleness until deliberate regeneration adds it.
		const earlierLocations = layer.kind === 'settlements' && (doc.scale === 'continent' && !layer.generatedWith.key.includes('"country-centres-1"') && !layer.generatedWith.key.includes('"country-centres-2"') || doc.scale === 'country' && !layer.generatedWith.key.includes('"regional-centres-4"') && !layer.generatedWith.key.includes('"regional-centres-5"') && !layer.generatedWith.key.includes('"regional-centres-6"') && !layer.generatedWith.key.includes('"regional-centres-7"'));
		check(v2Dependencies(doc.generator.v2.recipe)[layer.kind as V2Layer | 'urban']!.every(kind => earlierLocations && kind === 'subdivisions'
			|| layer.dependsOn.some(ref => doc.layers.find(l => l.id === ref.layerId)?.kind === kind)), 'missing simulation dependency.');
		const data = layer.simulation;
		if (layer.kind === 'terrain' || layer.kind === 'settlements' || layer.kind === 'subdivisions' || layer.kind === 'urban') { check(!data, `unexpected ${layer.kind} simulation.`); continue; }
		if (layer.kind === 'boundary') continue;
		// A selected-only upstream reroll deliberately leaves downstream data at its old revision/mesh.
		const stale = layer.dependsOn.some(ref => doc.layers.find(l => l.id === ref.layerId)?.revision !== ref.revision);
		const values = (a: unknown, length?: number, min = 0, max = 1): a is number[] => Array.isArray(a) && a.length >= 3 && a.length <= MAX_SITES && (length === undefined || a.length === length) && a.every(v => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max);
		if (layer.kind === 'elevation') check(data?.kind === 'elevation' && values(data.heights, stale ? undefined : n) && Array.isArray(data.ridges) && data.ridges.every(r => Array.isArray(r) && r.length >= 2 && r.every(point)) && lineage(data.lineage, data.ridges.length), 'invalid elevation samples.');
		if (layer.kind === 'water') {
			check(data?.kind === 'drainage' && values(data.filled, stale ? undefined : n) && values(data.accumulation, data.filled.length, 0, 100) && values(data.receiver, data.filled.length, -1, data.filled.length - 1) && data.receiver.every(Number.isInteger), 'invalid drainage samples.');
			const count = data.filled.length, localIndex = (i: number) => Number.isInteger(i) && i >= 0 && i < count;
			check(Array.isArray(data.order) && data.order.length === count && new Set(data.order).size === count && data.order.every(localIndex), 'invalid drainage order.');
			check(Array.isArray(data.lakes) && data.lakes.every(l => Array.isArray(l) && l.length > 0 && l.every(localIndex)) && new Set(data.lakes.flat()).size === data.lakes.flat().length, 'invalid lake basins.');
			check(data.terminal === undefined || Array.isArray(data.terminal) && new Set(data.terminal).size === data.terminal.length && data.terminal.every(t => Number.isInteger(t) && t >= 0 && t < data.lakes.length), 'invalid terminal lakes.');
			check(lineage(data.lineage, data.lakes.length), 'invalid lake lineage.');
			// Drainage ends at the frame, the sea or the deepest point of a terminal lake, nowhere else.
			const rank = new Map(data.order.map((j, i) => [j, i])), sinks = new Set((data.terminal ?? []).map(t => data.lakes[t]![0]!));
			check(data.receiver.every((j, i) => j === -1 ? stale || m.boundary[i] || d.mask[i]! <= 0 || sinks.has(i) : (stale || m.neighbours[i]!.includes(j)) && rank.get(j)! < rank.get(i)! && data.filled[j]! <= data.filled[i]! && data.accumulation[j]! >= data.accumulation[i]!), 'cyclic/uphill drainage.');
		}
		if (layer.kind === 'rivers') {
			check(data?.kind === 'rivers' && Number.isSafeInteger(data.siteCount) && data.siteCount >= 3 && data.siteCount <= MAX_SITES && (stale || data.siteCount === n) && Array.isArray(data.paths) && data.paths.every(p => Array.isArray(p) && p.length >= 2 && new Set(p).size === p.length && p.every(i => Number.isInteger(i) && i >= 0 && i < data.siteCount)) && Array.isArray(data.flow) && data.flow.length === data.paths.length && data.flow.every(v => Number.isFinite(v) && v > 0), 'invalid river network.');
			check((data.order === undefined || Array.isArray(data.order) && data.order.length === data.paths.length && data.order.every(v => Number.isInteger(v) && v >= 1))
				&& (data.mouths === undefined || Array.isArray(data.mouths) && data.mouths.length === data.paths.length && data.mouths.every(v => ['sea', 'frame', 'basin', 'confluence'].includes(v))) && lineage(data.lineage, data.paths.length), 'invalid river hierarchy.');
			const water = doc.layers.find(l => l.kind === 'water')!.simulation;
			if (!stale && water?.kind === 'drainage') check(data.paths.every(p => p.slice(1).every((j, i) => water.receiver[p[i]!] === j)), 'river leaves its drainage network.');
		}
		if (layer.kind === 'climate') check(data?.kind === 'climate' && values(data.temperature, stale ? undefined : n) && values(data.moisture, data.temperature.length), 'invalid climate samples.');
	}
}

/** Positive interior overlap, allowing a shared edge/vertex. Scan bands at all topology changes,
 * including edge crossings; holes and disjoint parts retain their ordinary even/odd interiors. */
export function polygonsOverlap(a: readonly PolygonArea[], b: readonly PolygonArea[]): boolean {
 const box=(parts:readonly PolygonArea[])=>{let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;for(const p of parts)for(const [x,y]of p.outer){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}return [x0,y0,x1,y1] as const;};
 const ab=box(a),bbounds=box(b);if(ab[0]>=bbounds[2]||bbounds[0]>=ab[2]||ab[1]>=bbounds[3]||bbounds[1]>=ab[3])return false;
 const edges = (areas: readonly PolygonArea[]) => areas.flatMap(p => [p.outer, ...p.holes].flatMap(r => r.map((p, i) => [p, r[(i + 1) % r.length]!] as const)));
 const aa = edges(a), bb = edges(b), ys = new Set([...aa, ...bb].map(([p]) => p[1]));
 for (const [p, q] of aa) for (const [r, s] of bb) {
  const dx = q[0]-p[0], dy=q[1]-p[1], ex=s[0]-r[0], ey=s[1]-r[1], den=dx*ey-dy*ex;
  if (!den) continue; const t=((r[0]-p[0])*ey-(r[1]-p[1])*ex)/den, u=((r[0]-p[0])*dy-(r[1]-p[1])*dx)/den;
  if (t>0 && t<1 && u>0 && u<1) ys.add(p[1]+t*dy);
 }
 const bands=[...ys].sort((x,y)=>x-y);
 const spans=(es:typeof aa,y:number)=>es.flatMap(([p,q])=>(p[1]>y)!==(q[1]>y)?[p[0]+(y-p[1])*(q[0]-p[0])/(q[1]-p[1])]:[]).sort((x,z)=>x-z);
 for (let k=1;k<bands.length;k++) { const y=(bands[k-1]!+bands[k]!)/2, x=spans(aa,y), z=spans(bb,y);
  for(let i=0;i<x.length;i+=2) for(let j=0;j<z.length;j+=2) if(Math.max(x[i]!,z[j]!)<Math.min(x[i+1]!,z[j+1]!)) return true;
 } return false;
}
