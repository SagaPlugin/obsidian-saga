import type { MapDocument, MapPoint } from '../../maps-model';
import type { UrbanGeometryV3 } from '../maps-city';
import { signedArea, type Checkpoint, type PolygonArea } from '../../landscape/maps-v2-mesh';
import { cityEnvironment } from '../maps-city-profile';
import { cityCapabilities, cityCapabilityInput } from './maps-city-lab-profile';
import { countrysideOccupied, countrysideCorridors, countrysideStore, planCountrysideAsync } from '../generation/maps-city-countryside';
import { layRural } from '../generation/maps-city-rural';
import { continueToFrame } from '../generation/maps-city-frame-roads';
import { groundOf, UrbanRefusal, type UrbanPlan } from '../generation/maps-city-urban';
import { LAB_RANDOM_REVISION, runCityLab, type LabModel, type LabPoint } from './maps-city-lab';
import { ringContains } from '../generation/maps-city-fields';

/** Measurements are disposable diagnostics, never inputs to stored deterministic data. */
export const cityLabTimings = new WeakMap<UrbanGeometryV3, Readonly<Record<string, number>>>();
/** Local numeric diagnostics for an explicitly installed native acceptance probe.
 * Dispatch owns no listener/cache and carries no vault content or geometry. */
export function emitCityLabTimings(mapId:string,phase:'worker'|'urban',timings:Readonly<Record<string,number>>):void {
    if(typeof CustomEvent==='function'&&typeof window.dispatchEvent==='function')window.dispatchEvent(new CustomEvent('saga-city-lab-timings',{detail:{mapId,phase,timings:{...timings}}}));
}

/** Preserve every outline, including holes and disjoint parts. Contours in the Lab
 * are rings; containment supplies their polygon topology without changing vertices. */
export function labAreas(loops: readonly LabPoint[][], W: number, H: number): PolygonArea[] {
    const rings = loops.map(r => r.map(([x,y]): MapPoint => [x / W, y / H]));
    const sizes = rings.map(r => Math.abs(signedArea(r)));
    const boxes=rings.map(r=>({x0:Math.min(...r.map(p=>p[0])),x1:Math.max(...r.map(p=>p[0])),y0:Math.min(...r.map(p=>p[1])),y1:Math.max(...r.map(p=>p[1]))})),contains=rings.map(ringContains);
    const parent = rings.map((r,i) => {
        let best = -1;
        rings.forEach((_other,j) => {const p=r[0]!,b=boxes[j]!; if (sizes[j]! > sizes[i]! && p[0]>=b.x0&&p[0]<=b.x1&&p[1]>=b.y0&&p[1]<=b.y1&&contains[j]!(p) && (best < 0 || sizes[j]! < sizes[best]!)) best = j; });
        return best;
    });
    const depth = (i: number): number => parent[i]! < 0 ? 0 : 1 + depth(parent[i]!);
    const orient = (r: MapPoint[], positive: boolean) => (signedArea(r) > 0) === positive ? r : [...r].reverse();
    return rings.flatMap((r,i): PolygonArea[] => depth(i) % 2 ? [] : [{outer:orient(r,true),holes:rings.flatMap((hole,j) => parent[j] === i ? [orient(hole,false)] : [])}]);
}

/** Representation only: no snapping, graph arrangement, substitute blocks or
 * regeneration of the Lab's grammar occurs at this boundary. */
export function labUrban(model: LabModel, doc: MapDocument): UrbanGeometryV3 {
    const steps=labUrbanSteps(model,doc);let item;do{item=steps.next();}while(!item.done);return item.value;
}
function* labUrbanSteps(model:LabModel,doc:MapDocument):Generator<void,UrbanGeometryV3> {
    const {width:W,height:H} = model.meta.world, stats = doc.generator.v2!.settlement!.statistics;
    const roadClasses = new Map(doc.generator.v2?.inherited?.anchors.filter(a=>a.ref.type==='road').map(a=>[a.ref.id,a.attributes?.class]));
    const points: number[] = [], lookup = new Map<string,number>();
    const node = (p: LabPoint): number => {
        const x = p[0] / W, y = p[1] / H, key = `${x.toFixed(12)},${y.toFixed(12)}`;
        const held = lookup.get(key); if (held !== undefined) return held;
        const id = points.length / 2; points.push(x,y); lookup.set(key,id); return id;
    };
    const graph:number[]=[];
    for(const n of model.nodes){if(graph.length%256===0)yield;graph.push(node([n.x,n.y]));}
    const path = (ring: readonly LabPoint[]) => ring.map(node);
    // New geographical nuclei can have exactly equidistant street accesses.
    // Resolve machine-roundoff ties by stable graph ID across JS runtimes.
    // Inputs without geographical founding retain their accepted selection.
    const roundoff=model.meta.foundingInfluences?.length?Number.EPSILON*Math.max(W,H)*16:0;
    const nearest = (x: number,y: number,land?:number): number => {
        let best = 0, distance = Infinity;
        for (const n of model.nodes) { if(land!==undefined&&n.land!==land)continue;const d = Math.hypot(n.x-x,n.y-y); if (d < distance-roundoff || Math.abs(d-distance)<=roundoff&&n.id<best) { distance=d;best=n.id; } }
        if(!Number.isFinite(distance))throw new UrbanRefusal('A separated holding has no local street access.');
        return graph[best]!;
    };
    const hoods = model.neighbourhoods.filter(h => h.outline.length);
    if (!hoods.length || model.districts.length < stats.districts.length) throw new UrbanRefusal('The generated City has too little district ground for its accepted profile. No map was changed.');
    const quarters = model.districts.filter(d => hoods.some(h => h.district === d.id));
    if(quarters.length<stats.districts.length)throw new UrbanRefusal('The retained City quarters cannot represent all accepted statistical districts. No map was changed.');
    const bindings=new Map<number,typeof stats.districts[number]>();
    if(quarters.some(d=>d.role)) {
        for(const statistical of stats.districts) {const q=quarters.find(d=>!bindings.has(d.id)&&d.role===statistical.role)??quarters.find(d=>!bindings.has(d.id))!;bindings.set(q.id,statistical);}
        for(const q of quarters)if(!bindings.has(q.id))bindings.set(q.id,stats.districts.find(s=>s.role===q.role)??stats.districts.find(s=>s.role==='residential')??stats.districts[0]!);
    }
    const districts = quarters.map((d,i) => {
        const statistical = bindings.get(d.id)??stats.districts[Math.min(stats.districts.length-1,Math.floor(i*stats.districts.length/quarters.length))]!;
        return {id:`district-${i+1}`,role:statistical.role,statistical:statistical.id,name:d.name};
    });
    const neighbourhoods = hoods.map((h,i) => ({id:`urban-neighbourhood-${i+1}`,areas:labAreas(h.outline,W,H),district:quarters.findIndex(d=>d.id===h.district),character:h.character,episode:h.episode,blocks:0}));
    const members = hoods.map(() => [] as LabModel['blocks']);
    const hoodIndex=new Map(hoods.map((h,i)=>[h.id,i]));
    for (const block of model.blocks) {
        const h = hoodIndex.get(block.neighbourhood)??-1;
        if(h<0)throw new UrbanRefusal('A Lab block has no retained neighbourhood coverage. No district ownership was invented.');
        members[h]!.push(block);
    }
    const blocks: number[] = [], sides: number[] = [];
    for(const [h,list]of members.entries()) { neighbourhoods[h]!.blocks=list.length; for (const block of list) {if(sides.length%64===0)yield; const ring = signedArea(block.polygon)>0?block.polygon:[...block.polygon].reverse(); sides.push(ring.length);blocks.push(...path(ring)); } }
    const u: UrbanGeometryV3 = {
        version:3,layout:'lab-1',points,districts,neighbourhoods,blocks,sides,
        centres:model.centres.map((c,i)=>({id:`urban-centre-${i+1}`,role:c.role??'market',node:node([c.x,c.y]),access:nearest(c.x,c.y,c.land),...(c.identity?{identity:c.identity,name:c.name!}:{}),...(c.phase?{phase:c.phase}:{})})),
        streets:[],ways:{street:[],lane:[],rural:[]},entrances:[],bridges:[],quays:[],harbours:[],
        walls:[],gates:[],institutions:[],spaces:[],hamlets:[],farmsteads:[],fords:[],
        builtUp:labAreas(model.footprint.loops,W,H),countryside:{cols:1,rows:1,use:[0],system:[255]},
        development:{seed:model.meta.seed,seedRevision:LAB_RANDOM_REVISION,targetHa:model.footprint.targetHa,servedHa:model.footprint.areaHa,grownHa:model.footprint.grownHa,...(model.footprint.demandHa?{demandHa:model.footprint.demandHa}:{}),
            // What generation changed to complete the City on this ground, kept with the layout it produced.
            ...(model.generation?.adaptation?.changes.length?{adaptations:model.generation.adaptation.changes.slice(0,12).map(text=>text.slice(0,300))}:{})}
    };
    if(model.components)u.components=model.components.map(c=>({land:c.land,centre:u.centres[model.centres.findIndex(p=>p.id===c.centre)]!.id}));
    // Spur lanes kept for a purpose, on the same graph points; a terminal site is one more stored point.
    if(model.roadside?.length)u.roadside=model.roadside.map((r,i)=>{
        const h=hoodIndex.get(model.neighbourhoods[r.neighbourhood]?.id??-1);
        if(h===undefined)throw new UrbanRefusal('A roadside lane has no retained neighbourhood. No map was changed.');
        return {id:`urban-roadside-${i+1}`,purpose:r.purpose,neighbourhood:neighbourhoods[h]!.id,nodes:r.nodes.map(n=>graph[n]!),...(r.site?{site:{kind:r.site.kind,node:node([r.site.x,r.site.y])}}:{})};
    });
    if(model.harbours)u.harbours=model.harbours.map((h,i)=>({id:`urban-harbour-${i+1}`,access:graph[h.access]!,water:h.water,piers:h.piers.map(node)}));
    for (const edge of model.streets) {
        if(edge.id%256===0)yield;
        const nodes = [graph[edge.a]!,graph[edge.b]!];
        if (edge.inherited) for (const [i,source] of (edge.inheritedRoads ?? [edge.inherited]).entries()) u.streets.push({id:`urban-street-${edge.id+1}${i?`-source-${i+1}`:''}`,class:roadClasses.get(source)==='primary'?'main':'road',nodes:[...nodes],road:source});
        else if (edge.kind === 'primary') u.streets.push({id:`urban-street-${edge.id+1}`,class:'main',nodes});
        else (edge.kind === 'secondary' ? u.ways.street : u.ways.lane).push(...nodes);
        if (edge.bridge) u.bridges.push({id:`urban-bridge-${u.bridges.length+1}`,nodes});
        if (edge.quay) u.quays.push({id:`urban-quay-${u.quays.length+1}`,nodes});
    }
    for (const entrance of model.entrances) {
        if (!entrance.connected) throw new UrbanRefusal('An inherited approach did not reach the City. No map was changed.');
        const at = nearest(entrance.x,entrance.y,entrance.land), street = u.streets.find(s=>s.nodes.includes(at) && (!s.road || s.road===entrance.source));
        // Secondary inherited approaches use the same physical graph, and remain
        // named as Region roads rather than becoming anonymous local ways.
        if (!street) {
            const edge = model.streets.find(e=>graph[e.a]===at||graph[e.b]===at);
            if (!edge) throw new UrbanRefusal('An inherited entrance has no street.');
            const way = u.ways.street; for(let i=0;i<way.length;i+=2) if(way[i]===graph[edge.a]&&way[i+1]===graph[edge.b]){way.splice(i,2);break;}
            u.streets.push({id:`urban-street-${edge.id+1}`,class:'road',nodes:[graph[edge.a]!,graph[edge.b]!],road:entrance.source});
        }
        const named = street ?? u.streets[u.streets.length-1]!; named.road=entrance.source;
        u.entrances.push({id:`urban-entrance-${u.entrances.length+1}`,node:at,street:named.id,road:entrance.source});
    }
    for (const reserved of model.publicSpaces) {
        const nodes = path(reserved.polygon);
        if (reserved.type === 'institution') u.institutions.push({id:`urban-temple-${u.institutions.length+1}`,kind:reserved.kind??'temple',nodes});
        else u.spaces.push({id:`urban-space-${u.spaces.length+1}`,kind:reserved.id==='market'||reserved.market?'market':'square',nodes});
    }
    for (const [i,wall] of (model.walls ? Array.isArray(model.walls) ? model.walls : [model.walls] : []).entries()) {
        const id=`urban-wall-${i+1}`;
        u.walls.push({id,kind:wall.kind??'town',closed:wall.closed??true,towers:wall.towers??0,nodes:path(wall.polygon),...(wall.ends?{ends:wall.ends}:{}),...(wall.phase?{phase:wall.phase}:{}),...(wall.glacis?{glacis:wall.glacis}:{}),...(wall.crossings?.length?{crossings:wall.crossings.map(crossing=>({at:crossing.segment,kind:crossing.kind}))}:{})});
        for(const g of wall.gates)u.gates.push({id:`urban-gate-${u.gates.length+1}`,node:node([g.x,g.y]),wall:id,...(g.kind==='dock gate'?{kind:'water' as const}:{})});
    }
    return u;
}

/** `adapt`: the engine's adaptation level to start from. A refusal met after the engine has finished (representation here, or the
 * storage inspection in `generateUrban`) carries `retryFrom`, the next level, so the caller can ask for a simpler City before refusing. */
export async function generateLabUrban(doc: MapDocument, key: string, checkpoint: Checkpoint, progress: (phase: string)=>void=()=>{}, signal?: AbortSignal, adapt = 0): Promise<UrbanPlan> {
    const profileIssue=cityCapabilities(cityCapabilityInput(doc)).issues.join(' ');
    if(profileIssue)throw new UrbanRefusal(`Saga City import: ${profileIssue} Review City profile before generating. Its accepted profile was preserved; no map was changed.`);
    const started=performance.now(), result=await runCityLab(doc,checkpoint,progress,signal,false,adapt),received=performance.now(),level=result.model.generation?.adaptation?.level??adapt;
    emitCityLabTimings(doc.mapId,'worker',result.timings);
    const fault=result.model.diagnostics.find(d=>!d.ok&&!d.advisory);
    if(fault)throw new UrbanRefusal(`City structure failed ${fault.id}: ${fault.detail}. ${fault.id==='grid'?'Review Street regularity or Built-up area in City profile: this ground and demand did not retain a varied neighbourhood network. ':''}No map was changed.`);
    await checkpoint(); progress('representation');
    const steps=labUrbanSteps(result.model,doc);let item;
    try{do{await checkpoint();item=steps.next();}while(!item.done);}
    catch(error){if(error instanceof UrbanRefusal)error.retryFrom=level+1;throw error;}
    const u=item.value,adapted=performance.now(),g=groundOf(doc);
    // A standalone City has no Region roads: its main streets that leave the town are led on to the frame, before its fields.
    const recipe=doc.generator.v2!.recipe;
    if(recipe.scale==='city'&&recipe.local&&!doc.generator.v2!.inherited){await checkpoint();await continueToFrame(u,g,checkpoint);}
    const represented=performance.now(); await checkpoint(); progress('countryside');
    const land=await planCountrysideAsync({g,key,builtUp:countrysideOccupied(u,[g.W,g.H]),corridors:countrysideCorridors(u,g.W,g.H),settlement:doc.generator.v2!.settlement!,env:cityEnvironment(doc)},checkpoint);
    if(!land)throw new UrbanRefusal('The accepted City ground could not support its countryside lattice.');
    u.countryside=countrysideStore(land); await checkpoint();
    await layRural(u,land,g.profile,checkpoint); await checkpoint();
    cityLabTimings.set(u,{...result.timings,dispatch:received-started-result.timings.total!,representation:adapted-received,ground:represented-adapted,countryside:performance.now()-represented,elapsed:performance.now()-started});
    // Municipal semantics retain their stable ID; this slice's municipal ground
    // is the actual developed outline. No synthetic circular envelope is added.
    return {urban:u,municipal:structuredClone(u.builtUp),adaptation:level};
}
