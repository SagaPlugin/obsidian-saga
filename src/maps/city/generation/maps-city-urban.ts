import type { MapDocument, MapPoint } from '../../maps-model';
import { urbanPoint, type UrbanGeometryV3 } from '../maps-city';
import type { CityProfile, CityStatistics } from '../maps-city-profile';
import type { Km } from './maps-city-blocks';
import { inside, meshCorners, signedArea, type Checkpoint, type PolygonArea, type SimulationMesh } from '../../landscape/maps-v2-mesh';
import { cellLocator } from '../../rendering/maps-v2-area-tools';
import { simulation, terrainFields } from '../../landscape/maps-region-v2';
import { REGION_V2_TERRAIN, TERRAIN_SLOPE } from '../../landscape/maps-v2-taxonomy';
import { validAreas } from '../../landscape/maps-v2-validation';
import { cityLabTimings, emitCityLabTimings, generateLabUrban } from '../engine/maps-city-lab-adapter';
import { LAB_ADAPT_MAX } from '../engine/maps-city-lab';
import { riverWidthAt } from '../../rendering/maps-v2-presentation';
import { cityLandAreas, cityDryLandAreas, onCityLand, validCityPier } from './maps-city-shores';
const BIG = 4194304;

/** Refuse the proposal before guarded storage, without a substitute layout. */
export class UrbanRefusal extends Error { /** The engine adaptation level worth trying before this refusal stands (`generateUrban`). Absent: final. */ retryFrom?: number; }
export interface UrbanPlan { urban: UrbanGeometryV3; municipal: PolygonArea[]; /** The adaptation level the engine generated at; 0 as the Profile asks. */ adaptation?: number; }

/** The accepted ground of a City map as the urban stage reads it, in kilometres from the frame's top-left corner. The
 * countryside a leaf draws around the City reads the same ground (`maps-city-countryside.ts`). */
export interface Ground extends PhysicalGround { profile: CityProfile; stats: CityStatistics; C: Km; }
/** The accepted physical ground of a settlement map alone, without a City's profile: what a Village's ground cartography reads. */
export interface PhysicalGround {
	W: number; H: number; arid: boolean; /** Mean distance between the sites of the City's own ground mesh. */ grain: number;
	siteAt(x: number, y: number): number; wetSite(site: number): boolean; wet(x: number, y: number): boolean; open(site: number): boolean; friction(site: number): number; height(site: number): number;
	/** What land use reads of a site (Stage 4.5): its slope against `TERRAIN_SLOPE`, the family of its cover ('' where it has none) and its moisture, 0 to 1. */
	slope(site: number): number; cover(site: number): string; moisture(site: number): number;
	/** The site's own terrain kind (`REGION_V2_TERRAIN`), '' where it has none: what the ground cartography draws it as. */
	label(site: number): string;
	/** The site's climate temperature, 0 (polar) to 1 (hottest): the ground cartography's snow, palms and acacias follow it. */
	temperature(site: number): number;
	/** The land and lakes of a map that holds the sea or a lake, normalised: `wet` asks the same of one point. Absent where all is land. */
	bodies?: { land: PolygonArea[]; lakes: PolygonArea[] };
	/** The shores of its lakes alone: a sea shore feeds no green bank. */
	lakeShores(): Km[][];
	rivers: { points: Km[]; half: number; stream: boolean }[]; roads: { id: string; points: Km[]; crossings: Km[] }[]; shores: Km[][];
}
/** Every stretch of shore of the City's ground: the sides its dry cells share with wet ones, joined end to end. */
function shorelines(mesh: SimulationMesh, wet: (site: number) => boolean, W: number, H: number): Km[][] {
	const corners = meshCorners(mesh), K = corners.points.length + 1, owner = new Map<number, number>(), next = new Map<number, number>(), entered = new Set<number>(), lines: Km[][] = [];
	corners.rings.forEach((ring, i) => ring.forEach((a, t) => owner.set(a * K + ring[(t + 1) % ring.length]!, i)));
	corners.rings.forEach((ring, i) => { if (!wet(i)) ring.forEach((a, t) => { const b = ring[(t + 1) % ring.length]!, across = owner.get(b * K + a); if (across !== undefined && wet(across)) { next.set(a, b); entered.add(b); } }); });
	const run = (start: number): void => { const line: Km[] = []; for (let n: number | undefined = start; n !== undefined;) { line.push([corners.points[n]![0] * W, corners.points[n]![1] * H]); const to: number | undefined = next.get(n); next.delete(n); n = to; } if (line.length > 2) lines.push(line); };
	for (const start of [...next.keys()].sort((a, b) => a - b)) if (!entered.has(start)) run(start);
	for (const start of [...next.keys()].sort((a, b) => a - b)) if (next.has(start)) run(start);
	return lines;
}
export function groundOf(doc: MapDocument): Ground {
	const config = doc.generator.v2, settlement = config?.settlement;
	if (!config || !settlement?.statistics.districts.length) throw new Error('This City has no accepted profile with districts. Accept a City profile before generating its streets and districts.');
	const ground = physicalGroundOf(doc), { W, H } = ground, km = (p: MapPoint): Km => [p[0] * W, p[1] * H], anchor = config.inherited?.anchors.find(item => item.ref.type === 'city-centre')?.geometry;
	return { ...ground, profile: settlement.profile, stats: settlement.statistics, C: anchor?.shape === 'point' ? km(anchor.point) : config.localPoint ? km(config.localPoint) : [W / 2, H / 2] };
}
/** Reads the physical layers of a settlement map of either kind. Throws where they are missing or stale. */
export function physicalGroundOf(doc: MapDocument): PhysicalGround {
	const config = doc.generator.v2; if (!config) throw new Error('This map has no generated ground.');
	const recipe = config.recipe, held = config.inherited, W = recipe.extent.widthKm, H = recipe.extent.heightKm;
	const d = simulation(doc, 'boundary', 'domain'), e = simulation(doc, 'elevation', 'elevation'), w = simulation(doc, 'water', 'drainage'), climate = simulation(doc, 'climate', 'climate');
	const terrainKey = doc.layers.find(layer => layer.kind === 'terrain')?.generatedWith?.key, sites = d.mask.length;
	if (!terrainKey || e.heights.length !== sites || w.receiver.length !== sites || climate.moisture.length !== sites) throw new Error(`This ${config.village ? 'Village' : 'City'}’s ground is stale. Regenerate its physical layers before its streets and districts.`);
	const fields = terrainFields(d, e, w, climate, recipe, terrainKey, held), locate = cellLocator(d.mesh, W / H), lake = new Set(w.lakes.flat());
	const wetSite = (i: number) => d.mask[i]! <= 0 || lake.has(i), siteAt = (x: number, y: number) => locate.at([Math.min(1, Math.max(0, x / W)), Math.min(1, Math.max(0, y / H))]), km = (p: MapPoint): Km => [p[0] * W, p[1] * H];
	const familyOf = (i: number) => REGION_V2_TERRAIN[fields.labels[i] ?? '']?.family;
	// Wetland, ice and sea cliffs hold nothing. Slopes restrict without forbidding: steep ground is built on last.
	const open = (i: number) => { const family = familyOf(i); return family !== 'wetland' && family !== 'ice' && fields.labels[i] !== 'sea-cliff'; };
	const friction = (i: number) => { const slope = fields.slope[i] ?? 0, family = familyOf(i);
		return 1 + (slope >= TERRAIN_SLOPE.sheer ? 7 : slope >= TERRAIN_SLOPE.steep ? 3.2 : slope >= TERRAIN_SLOPE.hilly ? 1.4 : slope >= TERRAIN_SLOPE.gentle ? .45 : 0) + (family === 'forest' ? .3 : family === 'mountain' ? .8 : fields.labels[i] === 'beach' ? .6 : 0); };
	const roads = (held?.anchors ?? []).flatMap(item => item.ref.type === 'road' && item.geometry.shape === 'line' && item.geometry.points.length >= 2 ? [{ id: item.ref.id, points: item.geometry.points.map(km), crossings: (item.crossings ?? []).map(crossing => km(crossing.point)) }] : []);
	const riverLayer = doc.layers.find(layer => layer.kind === 'rivers'), local = !riverLayer?.features.some(f => ['river-major', 'river'].includes(f.kind)), widthAt = local ? riverWidthAt(doc) : null;
	const network = riverLayer?.simulation;
	const rivers = (riverLayer?.features ?? []).flatMap((feature, j) => feature.geometry.type === 'polyline' && feature.geometry.points.length >= 2
		? [{ points: feature.geometry.points.map(km), half: widthAt && network?.kind === 'rivers' ? Math.max(...network.paths[j]!.map(widthAt)) * H / 2 : (feature.kind === 'river-major' ? .012 : feature.kind === 'stream' ? .002 : .005) * H, stream: feature.kind === 'stream' }] : []);
	let damp = 0, land = 0; for (let i = 0; i < sites; i++) if (d.mask[i]! > 0) { damp += climate.moisture[i]!; land++; }
    const expanded = d.mask.some(v=>v<=0)||w.lakes.length>0;
    const physicalLand=expanded?cityLandAreas(doc.layers.find(l=>l.kind==='boundary')!.features):[],physicalLakes=expanded?cityLandAreas(doc.layers.find(l=>l.kind==='water')!.features.filter(f=>['lake','salt-lake'].includes(f.kind))):[];
	return { ...(expanded ? { bodies: { land: physicalLand, lakes: physicalLakes } } : {}), lakeShores: () => shorelines(d.mesh, i => lake.has(i), W, H), W, H, arid: land > 0 && damp / land < .3, grain: Math.sqrt(W * H / sites),
		siteAt, wetSite, wet: (x, y) => expanded ? !onCityLand([x/W,y/H],physicalLand)||onCityLand([x/W,y/H],physicalLakes) : wetSite(siteAt(x, y)), open, friction, height: i => e.heights[i]!, slope: i => fields.slope[i] ?? 0, cover: i => fields.labels[i] === 'beach' ? 'beach' : familyOf(i) ?? '', label: i => fields.labels[i] ?? '', temperature: i => climate.temperature[i] ?? .5, moisture: i => climate.moisture[i] ?? .5, rivers, roads, shores: expanded?[...physicalLand,...physicalLakes].flatMap(a=>[a.outer,...a.holes].map(r=>r.map(km))):shorelines(d.mesh, wetSite, W, H) };
}

/** Shared Lab worker, representation/countryside adapter, then strict geometry
 * inspection. There is no second generator: a proposal that fails representation or
 * inspection is generated again by the same engine at its next adaptation level
 * (generate.js), and refused with the first failure's message only when no level
 * yields a sound City. Inspection is never weakened for an adapted City. */
export async function generateUrban(doc: MapDocument, key: string, checkpoint: Checkpoint, progress: (phase: string) => void = () => {}, inspect: typeof inspectUrban = inspectUrban, signal?: AbortSignal): Promise<UrbanPlan> {
    let first: UrbanRefusal | null = null;
    for (let from = 0;;) {
        try {
            const plan = await generateLabUrban(doc,key,checkpoint,progress,signal,from);
            progress('storage topology checks'); await checkpoint();
            const extent = doc.generator.v2!.recipe.extent;
            const checking=performance.now();
            const fault = await inspect(plan.urban,extent.widthKm,extent.heightKm,checkpoint,doc);
            if (fault || !validAreas(plan.municipal)) { const refusal = new UrbanRefusal(`City structure refused: ${fault ?? 'invalid municipal boundary'}. No map was changed.`); refusal.retryFrom = (plan.adaptation ?? from) + 1; throw refusal; }
            const timings=cityLabTimings.get(plan.urban);
            if(timings){const measured={...timings,inspection:performance.now()-checking};cityLabTimings.set(plan.urban,measured);emitCityLabTimings(doc.mapId,'urban',measured);}
            return plan;
        } catch (error) {
            // Cancellation and anything that is not a refusal pass straight through; so does a refusal no simpler City can answer.
            if (signal?.aborted || !(error instanceof UrbanRefusal || first)) throw error;
            const next = error instanceof UrbanRefusal ? error.retryFrom : undefined;
            if (next === undefined || next > LAB_ADAPT_MAX) throw first ?? error;
            first ??= error as UrbanRefusal; from = next; progress('adapting to the ground');
        }
    }
}

/** Inspect the one stored geometry: planar connected public/rural graph, real
 * simple non-overlapping street-bounded blocks, accessible centres, independent
 * coverage contours and reservations, valid walls/gates, district ground and a
 * footprint agreeing with served development. Neighbourhood coverage need not
 * tile blocks: the Lab includes streets/open ground in served development. */
export async function inspectUrban(urban: UrbanGeometryV3, widthKm: number, heightKm: number, checkpoint: Checkpoint = async () => {}, physical?: Pick<MapDocument, 'layers' | 'generator'>): Promise<string | null> {
	const count = urban.points.length / 2, X = new Float64Array(count), Y = new Float64Array(count), key = (a: number, b: number) => a < b ? a * BIG + b : b * BIG + a, places = new Set<string>();
	for (let n = 0; n < count; n++) { X[n] = urban.points[n * 2]! * widthKm; Y[n] = urban.points[n * 2 + 1]! * heightKm; const id = `${urban.points[n * 2]!.toFixed(11)},${urban.points[n * 2 + 1]!.toFixed(11)}`; if (places.has(id)) return `two street corners lie on the same spot (point ${n}).`; places.add(id); }
	const where = (n: number) => `${(X[n]! / widthKm * 100).toFixed(1)}% across, ${(Y[n]! / heightKm * 100).toFixed(1)}% down`;
	// Every stretch of street once.
	const segments = new Map<number, [number, number]>(), add = (a: number, b: number) => { segments.set(key(a, b), [a, b]); };
	for (const list of [urban.ways.street, urban.ways.lane]) for (let i = 0; i + 1 < list.length; i += 2) add(list[i]!, list[i + 1]!);
	for (const street of urban.streets) street.nodes.forEach((n, t) => { if (t) add(street.nodes[t - 1]!, n); });
    const streetNodes=new Set([...segments.values()].flatMap(([a,b])=>[a,b]));
	// The squares the stretches are sought by are sized by the streets: the long ways of the countryside, read with them, do not coarsen the search.
	let mean = 0; for (const [a, b] of segments.values()) mean += Math.hypot(X[b]! - X[a]!, Y[b]! - Y[a]!); const square = Math.max(1e-6, 2 * mean / Math.max(1, segments.size));
	for (let i = 0; i + 1 < urban.ways.rural.length; i += 2) add(urban.ways.rural[i]!, urban.ways.rural[i + 1]!);
    const network=[...segments.values()];
	// A pier crosses nothing either. Only a wall may stand between a dock and its quay street without a gate at that dock.
	const docks = new Set<number>();
	for (const harbour of urban.harbours) for (let i = 0; i + 1 < harbour.piers.length; i += 2) { add(harbour.piers[i]!, harbour.piers[i + 1]!); docks.add(key(harbour.piers[i]!, harbour.piers[i + 1]!)); }
	const all = [...segments.values()];
	const slot = (gx: number, gy: number) => (gx + 32768) * 65536 + gy + 32768, squares = new Map<number, number[]>();
	for (let i = 0; i < all.length; i++) { const [a, b] = all[i]!, steps = Math.max(1, Math.ceil(Math.hypot(X[b]! - X[a]!, Y[b]! - Y[a]!) / (square / 2))), seen = new Set<number>();
		for (let q = 0; q <= steps; q++) { const gx = Math.floor((X[a]! + (X[b]! - X[a]!) * q / steps) / square), gy = Math.floor((Y[a]! + (Y[b]! - Y[a]!) * q / steps) / square);
			for (let u = gx - 1; u <= gx + 1; u++) for (let v = gy - 1; v <= gy + 1; v++) { const k = slot(u, v); if (seen.has(k)) continue; seen.add(k); const list = squares.get(k); if (list) list.push(i); else squares.set(k, [i]); } }
		if (i % 256 === 255) await checkpoint(); }
	const tolerance = 2e-7 * Math.max(widthKm, heightKm), gap = (p: number, a: number, b: number): number => { const dx = X[b]! - X[a]!, dy = Y[b]! - Y[a]!, k = Math.max(0, Math.min(1, ((X[p]! - X[a]!) * dx + (Y[p]! - Y[a]!) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(X[p]! - X[a]! - k * dx, Y[p]! - Y[a]! - k * dy); };
	const turn = (a: number, b: number, c: number) => (X[b]! - X[a]!) * (Y[c]! - Y[a]!) - (Y[b]! - Y[a]!) * (X[c]! - X[a]!);
	const clash = (a: number, b: number, c: number, d: number): boolean => {
		if (a === c || a === d || b === c || b === d) { const p = a === c || a === d ? a : b, q = p === a ? b : a, r = p === c ? d : c; return gap(q, p, r) < tolerance || gap(r, p, q) < tolerance; }
		if (gap(a, c, d) < tolerance || gap(b, c, d) < tolerance || gap(c, a, b) < tolerance || gap(d, a, b) < tolerance) return true;
		return turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
	};
	let work = 0;
	for (const list of squares.values()) { for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const [a, b] = all[list[i]!]!, [c, d] = all[list[j]!]!;
		if (Math.max(X[a]!, X[b]!) < Math.min(X[c]!, X[d]!) - tolerance || Math.max(X[c]!, X[d]!) < Math.min(X[a]!, X[b]!) - tolerance || Math.max(Y[a]!, Y[b]!) < Math.min(Y[c]!, Y[d]!) - tolerance || Math.max(Y[c]!, Y[d]!) < Math.min(Y[a]!, Y[b]!) - tolerance) continue;
		if (clash(a, b, c, d)) return `two streets cross or overlap away from a junction (segments ${a}-${b} and ${c}-${d}, near ${where(a)}).`; }
		if (++work % 32 === 0) await checkpoint(); }
	// One piece: everything the City is built from is joined to its principal centre. A Region road that passes the City by is not.
	const parent = new Int32Array(count).map((_, n) => n), find = (n: number): number => { while (parent[n] !== n) { parent[n] = parent[parent[n]!]!; n = parent[n]!; } return n; };
	for (const [a, b] of network) parent[find(a)] = find(b);
	const root = urban.centres[0] ? find(urban.centres[0].access) : -1, roots=new Set([root]);
    if(urban.components) {
        if(!physical)return 'separated street components require their authoritative physical land.';
        const land=cityDryLandAreas(physical),seen=new Set<number>();roots.clear();
        for(const c of urban.components) {
            const centre=urban.centres.find(p=>p.id===c.centre),area=land[c.land];
            if(!centre||!area||seen.has(c.land))return 'invalid separated land component.';
            const r=find(centre.access);if(roots.has(r))return 'separated holdings have duplicate street networks.';
            seen.add(c.land);roots.add(r);
            const p=urbanPoint(urban,centre.node);if(!onCityLand(p,[area]))return 'a separated centre stands outside its physical land.';
            const nodes=new Set([...streetNodes].filter(n=>find(n)===r));
            if(!nodes.size||![...nodes].every(n=>onCityLand(urbanPoint(urban,n),[area])))return 'a separated street network leaves its physical land component.';
            if(!urban.blocks.some(n=>find(n)===r))return 'a separated holding has no actual street-bounded block.';
        }
    }
    const loose = (list: readonly number[]) => list.find(n => !roots.has(find(n)));
	for (const [name, list] of [['a street', [...streetNodes]], ['a block', urban.blocks], ['a centre', urban.centres.map(item => item.access)], ['a bridge', urban.bridges.flatMap(item => item.nodes)],
		['a main street', urban.streets.filter(street => street.class === 'main').flatMap(street => street.nodes)]] as const) { const n = loose(list); if (n !== undefined) return `${name} is not joined to the street network (near ${where(n)}).`; }

	for (const road of urban.streets) if (road.class === 'road' && urban.streets.some(street => street.class === 'main' && street.road === road.road) && !roots.has(find(road.nodes[road.nodes.length - 1]!))) return `the Region road ${road.road} could not be joined to the streets.`;
	// The countryside is joined to the same graph: a rural way reaches the streets or a Region road, and settlement stands on a road.
	const highways = new Set<number>(), served = new Set<number>(urban.ways.rural), lanes = new Set<number>(); for (const street of urban.streets) if (street.class === 'road') for (const n of street.nodes) { highways.add(find(n)); served.add(n); }
	const astray = urban.ways.rural.find(n => !roots.has(find(n)) && !highways.has(find(n))); if (astray !== undefined) return `a rural road reaches neither a street nor a Region road (near ${where(astray)}).`;
    for(const harbour of urban.harbours) {
        if(!physical)return 'terminal docks require their authoritative physical water.';
        if(!roots.has(find(harbour.access))||!urban.quays.some(q=>q.nodes.includes(harbour.access)))return 'a dock has no connected quay access.';
        for(let i=0;i<harbour.piers.length;i+=2)if(harbour.piers[i]!==harbour.access||!validCityPier(physical,urbanPoint(urban,harbour.piers[i]!),urbanPoint(urban,harbour.piers[i+1]!),harbour.water))return 'a dock has invalid standing-water clearance.';
    }
	for (let i = 0; i + 1 < urban.ways.rural.length; i += 2) lanes.add(key(urban.ways.rural[i]!, urban.ways.rural[i + 1]!));
	for (const site of [...urban.hamlets, ...urban.farmsteads]) if (!served.has(site.node)) return `${site.id} stands on no road (near ${where(site.node)}).`;
	for (const ford of urban.fords) if (!lanes.has(key(ford.nodes[0], ford.nodes[1]))) return `${ford.id} lies on no rural road (near ${where(ford.nodes[0])}).`;
	await checkpoint();
	// Faces: simple, turning one way, sharing no side in the same direction, and together exactly the built-up ground.
	const areaOf = (ring: readonly number[]): number => { let sum = 0; for (let i = 0; i < ring.length; i++) { const a = ring[i]!, b = ring[(i + 1) % ring.length]!; sum += X[a]! * Y[b]! - X[b]! * Y[a]!; } return sum / 2; };
	const sound = (ring: readonly number[]): boolean => { const n = ring.length; if (n < 3 || new Set(ring).size !== n) return false;
		for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) { if (i === 0 && j === n - 1) continue; const a = ring[i]!, b = ring[(i + 1) % n]!, c = ring[j]!, d = ring[(j + 1) % n]!; if (turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0) return false; }
		return true; };
	const precincts = [...urban.institutions,...urban.spaces.filter(s=>s.kind!=='clearance')].map(s=>s.nodes);
    const scale = widthKm * heightKm, owned = new Set<number>(), faced = new Set<number>(); let block=0,cursor=0;
    const blockRings: number[][]=[];
    for (const hood of urban.neighbourhoods) {
        if (!validAreas(hood.areas)) return `${hood.id} has invalid coverage.`;
        owned.add(hood.district);
        for(let b=0;b<hood.blocks;b++,block++) {
            const ring=urban.blocks.slice(cursor,cursor+urban.sides[block]!); cursor+=urban.sides[block]!;
            if(!(areaOf(ring)>0)||!sound(ring))return `a block of ${hood.id} is no simple face.`;
            blockRings.push(ring);
            for(let t=0;t<ring.length;t++) {
                const a=ring[t]!,c=ring[(t+1)%ring.length]!;
                if(!segments.has(key(a,c)))return `a block of ${hood.id} has a side on no street (near ${where(a)}).`;
                const id=a*BIG+c;if(faced.has(id))return 'two blocks share a side in the same direction.';faced.add(id);
            }
        }
        await checkpoint();
    }
    if(block!==urban.sides.length||cursor!==urban.blocks.length)return 'its blocks do not belong to its neighbourhoods.';
    // Exact broad phase: disjoint bounding boxes cannot contain nested faces.
    // Sorting only the inspection candidates leaves stored geometry untouched.
    const boxes=blockRings.map((ring,id)=>({id,x0:Math.min(...ring.map(n=>X[n]!)),y0:Math.min(...ring.map(n=>Y[n]!)),x1:Math.max(...ring.map(n=>X[n]!)),y1:Math.max(...ring.map(n=>Y[n]!))})).sort((a,b)=>a.x0-b.x0||a.id-b.id);
    for(let i=0;i<boxes.length;i++) {
      const A=boxes[i]!;
      for(let j=i+1;j<boxes.length&&boxes[j]!.x0<=A.x1+tolerance;j++) {
        const B=boxes[j]!;if(B.y0>A.y1+tolerance||B.y1<A.y0-tolerance)continue;
        const a=blockRings[A.id]!,b=blockRings[B.id]!;
        // Planarity already excludes boundary crossings. Strictly nested faces
        // would still overlap and must be refused, not accepted as extra blocks.
        const nested=(one:number[],other:number[])=>one.some(n=>!other.includes(n)&&!other.some((v,k)=>gap(n,v,other[(k+1)%other.length]!)<tolerance)&&inside([X[n]!,Y[n]!],other.map(v=>[X[v]!,Y[v]!] as MapPoint)));
        if(nested(a,b)||nested(b,a))return 'two street-bounded blocks overlap.';
      }
      if(i%128===127)await checkpoint();
    }
    for(const space of precincts) {
        if(!sound(space)||Math.abs(areaOf(space))<=0)return 'a public reservation is no simple polygon.';
        if(urban.components&&!space.some(n=>streetNodes.has(n)&&roots.has(find(n)))&&![...streetNodes].some(n=>roots.has(find(n))&&space.some((a,k)=>gap(n,a,space[(k+1)%space.length]!)<.004)))return 'a separated public reservation has no local street access.';
        for(const [a,b]of all) {
            const mid:MapPoint=[(X[a]!+X[b]!)/2,(Y[a]!+Y[b]!)/2],ring=space.map(n=>[X[n]!,Y[n]!] as MapPoint);
            const distance=Math.min(...space.map((c,j)=>{const d=space[(j+1)%space.length]!,dx=X[d]!-X[c]!,dy=Y[d]!-Y[c]!,t=Math.max(0,Math.min(1,((mid[0]-X[c]!)*dx+(mid[1]-Y[c]!)*dy)/(dx*dx+dy*dy||1)));return Math.hypot(mid[0]-X[c]!-t*dx,mid[1]-Y[c]!-t*dy);}));
            if(inside(mid,ring)&&distance>.004)return 'a street obstructs reserved public ground.';
        }
    }
    for(const c of urban.centres){
        if(Math.hypot(X[c.node]!-X[c.access]!,Y[c.node]!-Y[c.access]!)>.09)return 'a centre has no nearby street access.';
        if(!urban.spaces.some(s=>inside([X[c.node]!,Y[c.node]!],s.nodes.map(n=>[X[n]!,Y[n]!] as MapPoint))))return 'a centre has no retained public space.';
    }
    for(const bridge of urban.bridges)for(let i=1;i<bridge.nodes.length;i++)if(!segments.has(key(bridge.nodes[i-1]!,bridge.nodes[i]!)))return 'a bridge is not part of the street network.';

	// A closed wall is one simple curve, and a gate stands in its wall.
	for (const wall of urban.walls) if (wall.closed && !sound(wall.nodes)) return `${wall.id} is no simple closed curve (near ${where(wall.nodes[0]!)}).`;
    const wallEdges=urban.walls.map(w=>w.nodes.slice(0,w.nodes.length-(w.closed?0:1)).map((a,k):[number,number]=>[a,w.nodes[(k+1)%w.nodes.length]!]));
    for(const [k,wall]of urban.walls.entries()) {
        if(new Set(wall.nodes).size!==wall.nodes.length)return `${wall.id} repeats a point.`;
        const edges=wallEdges[k]!;
        for(let i=0;i<edges.length;i++) {
            const [a,b]=edges[i]!;
            if(Math.hypot(X[a]!-X[b]!,Y[a]!-Y[b]!)<tolerance)return `${wall.id} has a degenerate segment.`;
            for(let j=i+1;j<edges.length;j++) {
                if(clash(a,b,...edges[j]!))return `${wall.id} intersects itself.`;
            }
            for(let j=0;j<k;j++)for(const [c,d]of wallEdges[j]!)if(clash(a,b,c,d))return 'two defensive structures cross or overlap.';
            // New defensive structures retain every physical crossing, including
            // a local street. Open walls never borrow an invented closing edge.
            if(wall.phase!==undefined||!wall.closed||wall.kind!=='town'||urban.walls.length>1||urban.centres.some(c=>c.identity!==undefined))for(const [c,d]of all) {
                const den=(X[b]!-X[a]!)*(Y[d]!-Y[c]!)-(Y[b]!-Y[a]!)*(X[d]!-X[c]!);
                if(Math.abs(den)<1e-18) {
                    if(Math.abs(turn(a,b,c))<1e-18&&Math.abs(turn(a,b,d))<1e-18&&Math.max(Math.min(X[a]!,X[b]!),Math.min(X[c]!,X[d]!))<=Math.min(Math.max(X[a]!,X[b]!),Math.max(X[c]!,X[d]!))+tolerance&&Math.max(Math.min(Y[a]!,Y[b]!),Math.min(Y[c]!,Y[d]!))<=Math.min(Math.max(Y[a]!,Y[b]!),Math.max(Y[c]!,Y[d]!))+tolerance)return `${wall.id} overlaps a street.`;
                    continue;
                }
                const t=((X[c]!-X[a]!)*(Y[d]!-Y[c]!)-(Y[c]!-Y[a]!)*(X[d]!-X[c]!))/den;
                const s=((X[c]!-X[a]!)*(Y[b]!-Y[a]!)-(Y[c]!-Y[a]!)*(X[b]!-X[a]!))/den;
                if(t<0||t>1||s<0||s>1)continue;
                const x=X[a]!+t*(X[b]!-X[a]!),y=Y[a]!+t*(Y[b]!-Y[a]!);
                if(urban.gates.some(g=>g.wall===wall.id&&Math.hypot(X[g.node]!-x,Y[g.node]!-y)<tolerance))continue;
                // A dock below the wall is reached by a neighbour's gate through that same wall.
                if(docks.has(key(c,d))&&urban.gates.some(g=>g.wall===wall.id&&g.kind==='water'))continue;
                return `${wall.id} crosses a street without a gate.`;
            }
        }
    }
	// Walls across water: a side of a course crosses a stream or river exactly where the wall says it does. A recorded
	// crossing is one side over one watercourse, crossed once, between two points that are not in it; a side that crosses
	// a watercourse without being recorded is refused, as is a crossing that crosses none.
	const waterways = (physical?.layers.find(layer => layer.kind === 'rivers')?.features ?? []).flatMap(feature => feature.geometry.type === 'polyline' ? [feature.geometry.points.map((p): MapPoint => [p[0] * widthKm, p[1] * heightKm])] : []);
	if (urban.walls.some(wall => wall.crossings?.length || wall.ends?.includes('tower')) && !physical) return 'walls across water require their authoritative physical watercourses.';
	const cuts = (ax: number, ay: number, bx: number, by: number, c: MapPoint, d: MapPoint): boolean => { const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) => (qx - px) * (ry - py) - (qy - py) * (rx - px); return o(ax, ay, bx, by, c[0], c[1]) * o(ax, ay, bx, by, d[0], d[1]) < 0 && o(c[0], c[1], d[0], d[1], ax, ay) * o(c[0], c[1], d[0], d[1], bx, by) < 0; };
	for (const wall of urban.walls) { const sides = wall.nodes.length - (wall.closed ? 0 : 1), recorded = new Map((wall.crossings ?? []).map(crossing => [crossing.at, crossing]));
		for (const crossing of wall.crossings ?? []) if (crossing.at >= sides) return `${wall.id} records a crossing on no side of its course.`;
		for (let i = 0; i < sides; i++) { const a = wall.nodes[i]!, b = wall.nodes[(i + 1) % wall.nodes.length]!; let crossed = 0, courses = 0;
			for (const line of waterways) { let hits = 0; for (let k = 1; k < line.length; k++) if (cuts(X[a]!, Y[a]!, X[b]!, Y[b]!, line[k - 1]!, line[k]!)) hits++; if (hits) { crossed += hits; courses++; } }
			if (recorded.has(i) ? crossed !== 1 || courses !== 1 : crossed > 0) return recorded.has(i) ? `${wall.id} records a crossing that is not one clean crossing of a watercourse (near ${where(a)}).` : `${wall.id} crosses a watercourse without a recorded crossing (near ${where(a)}).`; }
		if (wall.ends?.includes('tower') && !waterways.length) return `${wall.id} ends at a river tower on a map without a watercourse.`; }
	for(const wall of urban.walls)for(let i=0;i<wall.nodes.length-(wall.closed?0:1);i++){
		const a=wall.nodes[i]!,b=wall.nodes[(i+1)%wall.nodes.length]!,mid:MapPoint=[(X[a]!+X[b]!)/2,(Y[a]!+Y[b]!)/2];
		for(const ring of precincts){
			const on=ring.some((c,j)=>{const d=ring[(j+1)%ring.length]!,dx=X[d]!-X[c]!,dy=Y[d]!-Y[c]!,t=Math.max(0,Math.min(1,((mid[0]-X[c]!)*dx+(mid[1]-Y[c]!)*dy)/(dx*dx+dy*dy||1)));return Math.hypot(mid[0]-X[c]!-t*dx,mid[1]-Y[c]!-t*dy)<tolerance;});
			if(!on&&inside(mid,ring.map(n=>[X[n]!,Y[n]!])) || ring.some((c,j)=>{const d=ring[(j+1)%ring.length]!;return turn(a,b,c)*turn(a,b,d)<-1e-18&&turn(c,d,a)*turn(c,d,b)<-1e-18;}))return `${wall.id} crosses protected public ground (near ${where(a)}).`;
		}
	}
	for (const gate of urban.gates) { const wall=urban.walls.find(wall=>wall.id===gate.wall); if (!wall?.nodes.slice(0,wall.nodes.length-(wall.closed?0:1)).some((n,i)=>gap(gate.node,n,wall.nodes[(i+1)%wall.nodes.length]!)<tolerance)) return `${gate.id} stands in no wall (near ${where(gate.node)}).`; }
    for(const gate of urban.gates) {
        if(gate.kind==='water') {
            if(!physical||!urban.harbours.some(h=>h.piers.some((a,i)=>i%2===0&&gap(gate.node,a,h.piers[i+1]!)<tolerance))||!onCityLand(urbanPoint(urban,gate.node),cityLandAreas(physical.layers.find(l=>l.kind==='boundary')?.features??[]))||onCityLand(urbanPoint(urban,gate.node),cityLandAreas(physical.layers.find(l=>l.kind==='water')?.features.filter(f=>['lake','salt-lake'].includes(f.kind))??[])))return `${gate.id} has no dry dock access.`;
        }else if(!network.some(([a,b])=>gap(gate.node,a,b)<tolerance))return `${gate.id} stands on no street.`;
    }
	// Roadside lanes: joined to the network along stored ways; a terminal site stands on built-up ground at its lane's end.
	const built = urban.builtUp.map(a => ({ outer: a.outer.map(p => [p[0] * widthKm, p[1] * heightKm] as MapPoint), holes: a.holes.map(h => h.map(p => [p[0] * widthKm, p[1] * heightKm] as MapPoint)) }));
	for (const lane of urban.roadside ?? []) {
		for (let i = 1; i < lane.nodes.length; i++) if (!segments.has(key(lane.nodes[i - 1]!, lane.nodes[i]!))) return `${lane.id} leaves the streets.`;
		if (!roots.has(find(lane.nodes[0]!))) return `${lane.id} is not joined to the street network.`;
		if (lane.site) { const s = lane.site.node, end = lane.nodes[lane.nodes.length - 1]!;
			if (Math.hypot(X[s]! - X[end]!, Y[s]! - Y[end]!) > .04 || !built.some(a => inside([X[s]!, Y[s]!], a.outer) && !a.holes.some(h => inside([X[s]!, Y[s]!], h)))) return `${lane.id} has no built site at its end.`; }
	}
	const missing = urban.districts.findIndex((_, k) => !owned.has(k)); if (missing >= 0) return `${urban.districts[missing]!.id} (${urban.districts[missing]!.role}) received no ground.`;
	if (!validAreas(urban.builtUp)) return 'its built-up footprint is no valid outline.';
	const footprint = urban.builtUp.reduce((sum, part) => sum + Math.abs(signedArea(part.outer)) - part.holes.reduce((held, hole) => held + Math.abs(signedArea(hole)), 0), 0) * scale;
	if (!(footprint > 0) || Math.abs(footprint * 100 - urban.development.servedHa) > Math.max(.5,urban.development.servedHa*.1)) return 'its footprint disagrees with measured developed coverage.';
	return null;
}
