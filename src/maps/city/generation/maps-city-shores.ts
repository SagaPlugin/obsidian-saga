import type { MapDocument, MapFeature, MapPoint } from '../../maps-model';
import { inside, type PolygonArea } from '../../landscape/maps-v2-mesh';
import '../../../../tools/city-structure-lab/js/geom.js';
import { validAreas } from '../../landscape/maps-v2-validation';
import { fbm } from '../../landscape/maps-v2-fields';
import { riverWidthAt } from '../../rendering/maps-v2-presentation';

/** Local physical refinement, before urban import. The same polygons are stored,
 * drawn and used for continuous land/water clearance. Drainage-site membership
 * is reclassified before downstream physical stages. Frame intersections are immovable. */
export function refineCityShores(features: readonly MapFeature[], extent?: {widthKm:number;heightKm:number}, seed='city-shores', protectedLines:readonly MapPoint[][]=[]): MapFeature[] {
    const W=(extent?.widthKm??1)*1000,H=(extent?.heightKm??1)*1000,noise=fbm(seed+':local-shore',3,1);
    const edge = (p: MapPoint) => p.some(v => v === 0 || v === 1);
    const protectedBuckets=new Map<string,[MapPoint,MapPoint][]>(),bucket=200;
    for(const line of protectedLines)for(let k=1;k<line.length;k++){const a:MapPoint=[line[k-1]![0]*W,line[k-1]![1]*H],b:MapPoint=[line[k]![0]*W,line[k]![1]*H];for(let y=Math.floor((Math.min(a[1],b[1])-90)/bucket);y<=Math.floor((Math.max(a[1],b[1])+90)/bucket);y++)for(let x=Math.floor((Math.min(a[0],b[0])-90)/bucket);x<=Math.floor((Math.max(a[0],b[0])+90)/bucket);x++){const key=`${x},${y}`;if(!protectedBuckets.has(key))protectedBuckets.set(key,[]);protectedBuckets.get(key)!.push([a,b]);}}
    const pinned=(p:MapPoint,reach=90):boolean=>{
        if(edge(p))return true;
        const x=p[0]*W,y=p[1]*H,near=([a,b]:[MapPoint,MapPoint])=>{const dx=b[0]-a[0],dy=b[1]-a[1],t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy||1)));return Math.hypot(x-a[0]-t*dx,y-a[1]-t*dy)<reach;};
        if(reach===90)return (protectedBuckets.get(`${Math.floor(x/bucket)},${Math.floor(y/bucket)}`)??[]).some(near);
        for(let j=Math.floor((y-reach)/bucket);j<=Math.floor((y+reach)/bucket);j++)for(let i=Math.floor((x-reach)/bucket);i<=Math.floor((x+reach)/bucket);i++)if((protectedBuckets.get(`${i},${j}`)??[]).some(near))return true;
        return false;
    };
    const refine = (original: MapPoint[], cornerMetres = 60): MapPoint[] => {
        let ring = original;
        for (let pass = 0; pass < 3; pass++) {
            const orientation=Math.sign(ring.reduce((sum,v,j)=>{const q=ring[(j+1)%ring.length]!;return sum+v[0]*q[1]-q[0]*v[1];},0));
            ring = ring.flatMap((p, k): MapPoint[] => {
                const a = ring[(k + ring.length - 1) % ring.length]!, b = ring[(k + 1) % ring.length]!;
                const turn=(p[0]-a[0])*(b[1]-p[1])-(p[1]-a[1])*(b[0]-p[0]);
                let cut=turn*orientation>0?cornerMetres:60;
                if(cut>60)for(let j=0;j<ring.length;j++){
                    if(j===k||j===(k+ring.length-1)%ring.length)continue;
                    const c=ring[j]!,d=ring[(j+1)%ring.length]!,dx=(d[0]-c[0])*W,dy=(d[1]-c[1])*H,t=Math.max(0,Math.min(1,((p[0]-c[0])*W*dx+(p[1]-c[1])*H*dy)/(dx*dx+dy*dy||1)));
                    cut=Math.min(cut,Math.max(60,Math.hypot((p[0]-c[0])*W-t*dx,(p[1]-c[1])*H-t*dy)*.2));
                }
                if(pinned(p,cut===60?90:cut*2+90))return [p];
                const before=Math.min(.25,cut/Math.hypot((a[0]-p[0])*W,(a[1]-p[1])*H)),after=Math.min(.25,cut/Math.hypot((b[0]-p[0])*W,(b[1]-p[1])*H));
                return [[p[0]*(1-before)+a[0]*before,p[1]*(1-before)+a[1]*before],[p[0]*(1-after)+b[0]*after,p[1]*(1-after)+b[1]*after]];
            });
        }
        if(!extent)return ring;
        const dense=ring.flatMap((a,k)=>{const b=ring[(k+1)%ring.length]!,steps=Math.max(1,Math.ceil(Math.hypot((b[0]-a[0])*W,(b[1]-a[1])*H)/40));return Array.from({length:steps},(_,j):MapPoint=>[a[0]+(b[0]-a[0])*j/steps,a[1]+(b[1]-a[1])*j/steps]);});
        return dense;
    };
    const prepared=features.map(f=>({f,polygons:featureAreas(f).map(a=>{
        // A whole low-resolution lake can be a handful of coarse cells. Round
        // its convex corners at body scale, bounded by nearby shore separation.
        // Those cuts only remove water; concave channels and bodies with islands
        // keep local cuts. Drainage contacts are pinned over the full cut reach.
        const width=Math.min((Math.max(...a.outer.map(p=>p[0]))-Math.min(...a.outer.map(p=>p[0])))*W,(Math.max(...a.outer.map(p=>p[1]))-Math.min(...a.outer.map(p=>p[1])))*H);
        const rounding=extent&&['lake','salt-lake'].includes(f.kind)&&!a.holes.length&&a.outer.length<=16?Math.min(600,Math.max(60,width*.18)):60;
        return {outer:refine(a.outer,rounding),holes:a.holes.map(h=>refine(h))};
    })}));
    type Segment={a:MapPoint;b:MapPoint;ring:MapPoint[];k:number};
    const segments=new Map<MapPoint[],Segment[]>(),buckets=new Map<string,Segment[]>(),physical=(p:MapPoint):MapPoint=>[p[0]*W,p[1]*H];
    for(const {polygons}of prepared)for(const area of polygons)for(const ring of [area.outer,...area.holes]){
        const edges=ring.map((a,k):Segment=>({a:physical(a),b:physical(ring[(k+1)%ring.length]!),ring,k}));segments.set(ring,edges);
        for(const e of edges)for(let y=Math.floor(Math.min(e.a[1],e.b[1])/bucket);y<=Math.floor(Math.max(e.a[1],e.b[1])/bucket);y++)for(let x=Math.floor(Math.min(e.a[0],e.b[0])/bucket);x<=Math.floor(Math.max(e.a[0],e.b[0])/bucket);x++){const key=`${x},${y}`;if(!buckets.has(key))buckets.set(key,[]);buckets.get(key)!.push(e);}
    }
    const gap=(p:MapPoint,e:Segment):number=>{const dx=e.b[0]-e.a[0],dy=e.b[1]-e.a[1],t=Math.max(0,Math.min(1,((p[0]-e.a[0])*dx+(p[1]-e.a[1])*dy)/(dx*dx+dy*dy||1)));return Math.hypot(p[0]-e.a[0]-dx*t,p[1]-e.a[1]-dy*t);};
    const displace=(ring:MapPoint[]):MapPoint[]=>ring.map((p,k):MapPoint=>{
        if(!extent||pinned(p))return p;
        const edges=segments.get(ring)!,before=edges[(k+edges.length-1)%edges.length]!,after=edges[k]!,a=before.a,b=after.b,dx=b[0]-a[0],dy=b[1]-a[1],l=Math.hypot(dx,dy);
        let clearance=Math.min(Math.hypot(before.b[0]-a[0],before.b[1]-a[1]),Math.hypot(b[0]-after.a[0],b[1]-after.a[1]));
        // Bound movement by the separation of both incident edges from every
        // non-adjacent shore, including other components/holes. Narrow channels
        // cannot collapse under independent normal offsets. Work stays local.
        const found=new Set<Segment>();
        for(const e of [before,after])for(let y=Math.floor((Math.min(e.a[1],e.b[1])-90)/bucket);y<=Math.floor((Math.max(e.a[1],e.b[1])+90)/bucket);y++)for(let x=Math.floor((Math.min(e.a[0],e.b[0])-90)/bucket);x<=Math.floor((Math.max(e.a[0],e.b[0])+90)/bucket);x++)for(const s of buckets.get(`${x},${y}`)??[])found.add(s);
        for(const e of [before,after])for(const s of found){if(e===s||[e.a,e.b].some(v=>[s.a,s.b].some(q=>Math.hypot(v[0]-q[0],v[1]-q[1])<1e-7)))continue;clearance=Math.min(clearance,gap(e.a,s),gap(e.b,s),gap(s.a,e),gap(s.b,e));}
        const displacement=noise(p[0]*W/350,p[1]*H/350)*Math.min(18,clearance*.2)*Math.min(1,Math.min(p[0]*W,(1-p[0])*W,p[1]*H,(1-p[1])*H)/100);
        return [p[0]-dy/l*displacement/W,p[1]+dx/l*displacement/H];
    });
    return prepared.map(({f,polygons:source}) => {
        const polygons=source.map(a=>({outer:displace(a.outer),holes:a.holes.map(displace)}));
        if (!validAreas(polygons)) throw new Error('City shoreline refinement produced invalid topology. No map was changed.');
        return { ...f, geometry: { type: 'multipolygon', polygons } };
    });
}

export function featureAreas(f: MapFeature): PolygonArea[] {
    return f.geometry.type === 'multipolygon' ? f.geometry.polygons : f.geometry.type === 'polygon' ? [{ outer: f.geometry.points, holes: [] }] : [];
}
export const cityLandAreas = (features: readonly MapFeature[]): PolygonArea[] => features.flatMap(featureAreas);
export const onCityLand = (p: MapPoint, areas: readonly PolygonArea[]): boolean => areas.some(a => inside(p, a.outer) && !a.holes.some(h => inside(p, h)));

/** Clip real parent contours, including disjoint intersections and holes, to
 * the City frame. Directed shore runs and occupied frame intervals close the
 * same physical boundary. This is extraction, never an alternative landform. */
export function clipCityAreas(source: readonly PolygonArea[], map: (p: MapPoint) => MapPoint = p => p, complement = false, subtract: readonly PolygonArea[] = []): PolygonArea[] {
    const mapped=(aa:readonly PolygonArea[])=>aa.map(a=>({outer:a.outer.map(map),holes:a.holes.map(h=>h.map(map))}));
    const engine=(window as typeof window & {CityLab:{geom:{clipAreas(source:PolygonArea[],complement:boolean,subtract:PolygonArea[]):PolygonArea[]}}}).CityLab.geom;
    const out=engine.clipAreas(mapped(source),complement,mapped(subtract));
    if(out.length&&!validAreas(out))throw new Error('Inherited City shoreline has invalid clipped topology.');
    return out;
}

/** Derived only from stored physical polygons, shared with the worker. */
export function cityDryLandAreas(doc:Pick<MapDocument,'layers'>):PolygonArea[] {
    return clipCityAreas(cityLandAreas(doc.layers.find(l=>l.kind==='boundary')?.features??[]),p=>p,false,cityLandAreas(doc.layers.find(l=>l.kind==='water')?.features.filter(f=>['lake','salt-lake'].includes(f.kind))??[]));
}
/** Exact first physical shoreline crossed by a directed drainage leg. */
export function cityShoreHit(a: MapPoint, b: MapPoint, areas: readonly PolygonArea[]): MapPoint {
    let first = Infinity;
    for (const area of areas) for (const ring of [area.outer, ...area.holes]) for (let i = 0; i < ring.length; i++) {
        const c = ring[i]!, d = ring[(i + 1) % ring.length]!, x = b[0] - a[0], y = b[1] - a[1], u = d[0] - c[0], v = d[1] - c[1], den = x * v - y * u;
        if (Math.abs(den) < 1e-15) continue;
        const t = ((c[0] - a[0]) * v - (c[1] - a[1]) * u) / den, s = ((c[0] - a[0]) * y - (c[1] - a[1]) * x) / den;
        if (t >= 0 && t <= 1 && s >= 0 && s <= 1) first = Math.min(first, t);
    }
    if (!Number.isFinite(first)) throw new Error('City drainage outlet does not meet its physical shoreline. No map was changed.');
    return [a[0] + (b[0] - a[0]) * first, a[1] + (b[1] - a[1]) * first];
}

/** A terminal dock has one dry access and one wet end, crosses exactly its
 * shoreline, and cannot be used as a graph connection or a river crossing. */
export function validCityPier(doc: Pick<MapDocument, 'layers' | 'generator'>, a: MapPoint, b: MapPoint, water: string): boolean {
    const extent = doc.generator.v2?.recipe.extent;
    if (!extent || Math.hypot((b[0] - a[0]) * extent.widthKm, (b[1] - a[1]) * extent.heightKm) > .2) return false;
    const land = cityLandAreas(doc.layers.find(l => l.kind === 'boundary')?.features ?? []), lakes = doc.layers.find(l => l.kind === 'water')?.features.filter(f => ['lake', 'salt-lake'].includes(f.kind)) ?? [];
    const wet = (p: MapPoint) => !onCityLand(p, land) || lakes.some(f => onCityLand(p, featureAreas(f)));
    if (wet(a) || !wet(b) || (water === 'sea' ? onCityLand(b, land) : !lakes.some(f => f.id === water && onCityLand(b, featureAreas(f))))) return false;
    const hits = new Set<string>();
    const cross = (c: MapPoint, d: MapPoint): number | null => {
        const x = b[0] - a[0], y = b[1] - a[1], u = d[0] - c[0], v = d[1] - c[1], den = x * v - y * u;
        if (Math.abs(den) < 1e-15) return null;
        const t = ((c[0] - a[0]) * v - (c[1] - a[1]) * u) / den, s = ((c[0] - a[0]) * y - (c[1] - a[1]) * x) / den;
        return t >= 0 && t <= 1 && s >= 0 && s <= 1 ? t : null;
    };
    for (const p of [...land, ...lakes.flatMap(featureAreas)]) for (const ring of [p.outer, ...p.holes]) for (let i = 0; i < ring.length; i++) {
        const t = cross(ring[i]!, ring[(i + 1) % ring.length]!); if (t !== null) hits.add(t.toFixed(10));
    }
    if (hits.size !== 1) return false;
    const layer=doc.layers.find(l=>l.kind==='rivers'),rivers=layer?.simulation,widthAt=riverWidthAt(doc);
    const distance=(p:MapPoint,c:MapPoint,d:MapPoint):number=>{const x=(d[0]-c[0])*extent.widthKm,y=(d[1]-c[1])*extent.heightKm,t=Math.max(0,Math.min(1,((p[0]-c[0])*extent.widthKm*x+(p[1]-c[1])*extent.heightKm*y)/(x*x+y*y||1)));return Math.hypot((p[0]-c[0])*extent.widthKm-x*t,(p[1]-c[1])*extent.heightKm-y*t);};
    for (const [j,f] of (layer?.features??[]).entries()) if (f.geometry.type === 'polyline') {
        if(!widthAt||rivers?.kind!=='rivers'||!rivers.paths[j]?.length)return false;
        const cells=rivers.paths[j],inlet=f.geometry.points.length-cells.length-1;
        for(let i=1;i<f.geometry.points.length;i++) {
            const c=f.geometry.points[i-1]!,d=f.geometry.points[i]!,cell=(k:number)=>cells[Math.max(0,Math.min(cells.length-1,k-inlet))]!;
            const clearance=Math.max(widthAt(cell(i-1)),widthAt(cell(i)))*extent.heightKm/2+.006;
            if(cross(c,d)!==null||Math.min(distance(a,c,d),distance(b,c,d),distance(c,a,b),distance(d,a,b))<clearance)return false;
        }
    }
    return true;
}
