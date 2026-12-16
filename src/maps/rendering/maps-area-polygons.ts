import type { MapPoint } from '../maps-model';
import type { PolygonArea } from '../landscape/maps-v2-mesh';
import { validAreas } from '../landscape/maps-v2-validation';
import { union, difference, intersection } from 'polyclip-ts';
type MultiPolygon=ReturnType<typeof union>;
const validPaint=(parts:PolygonArea[]):boolean=>validAreas(parts);
const pointKey=(p:MapPoint)=>p.join(',');
const geometry=(parts:readonly PolygonArea[]):MultiPolygon=>parts.map(p=>[p.outer,...p.holes]);
const frame:MultiPolygon=[[[[0,0],[1,0],[1,1],[0,1]]]];
/** Image-only vector booleans. The clipping library handles overlapping/self-crossing
 * input and repeated strokes; accepted documents still pass Saga's strict validator.
 * There is no duration/sample cutoff, pixel tracing or persistent editing mesh. */
export function paintAreaPolygons(base:readonly PolygonArea[],paint:readonly PolygonArea[],erase=false):PolygonArea[]{
 const painted=paint.length?union(geometry(paint)):[],result=erase?difference(geometry(base),painted):union(geometry(base),painted),clipped=intersection(result,frame);
 const out=clipped.map(rings=>({outer:rings[0]!.slice(0,-1),holes:rings.slice(1).map(r=>r.slice(0,-1))}));
 if(!out.length||validPaint(out))return out;
 // Remove subpixel clipping roundoff only on the new private geometry, never on load.
 const clean=out.map(p=>({outer:simplifyPaintRing(p.outer,1e-8),holes:p.holes.map(h=>simplifyPaintRing(h,1e-8))}));
 if(!validAreas(clean))throw new Error('This area has an unresolved boundary. The previous draft is unchanged.');return clean;
}
/** Round brush capsules in intrinsic-aspect coordinates; never a pixel-derived polygon. */
export function areaBrushStroke(points: readonly MapPoint[], radius: number, aspect: number): PolygonArea[] {
 if(!points.length)return[];const circles=points.map(([x,y])=>({outer:Array.from({length:16},(_,k):MapPoint=>[x+Math.cos(k*Math.PI/8)*radius/aspect,y+Math.sin(k*Math.PI/8)*radius]),holes:[] as MapPoint[][]}));
 const joins=points.slice(1).flatMap((b,i)=>{const a=points[i]!,dx=(b[0]-a[0])*aspect,dy=b[1]-a[1],n=Math.hypot(dx,dy);if(!n)return[];const x=-dy/n*radius/aspect,y=dx/n*radius;return[{outer:[[a[0]+x,a[1]+y],[a[0]-x,a[1]-y],[b[0]-x,b[1]-y],[b[0]+x,b[1]+y]] as MapPoint[],holes:[]}];});return[...circles,...joins];
}

/** Small geometric tolerance, independent of gesture duration; accepted geometry
 * is never simplified. Only the current authored paint's redundant points are. */
export function simplifyPaintRing(ring:readonly MapPoint[],tolerance:number,aspect=1):MapPoint[]{
 const clean=ring.filter((p,i)=>!i||p[0]!==ring[i-1]![0]||p[1]!==ring[i-1]![1]);if(clean.length>1&&pointKey(clean[0]!)===pointKey(clean.at(-1)!))clean.pop();if(clean.length<4)return clean.map(p=>[...p]);
 const gap=(p:MapPoint,a:MapPoint,b:MapPoint)=>{const x=(b[0]-a[0])*aspect,y=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*aspect*x+(p[1]-a[1])*y)/(x*x+y*y||1)));return Math.hypot((p[0]-a[0]-(b[0]-a[0])*t)*aspect,p[1]-a[1]-y*t);};
 const simplify=(points:MapPoint[])=>{const keep=new Set([0,points.length-1]),pending:[number,number][]=[[0,points.length-1]];while(pending.length){const [a,b]=pending.pop()!;let far=tolerance,k=-1;for(let i=a+1;i<b;i++){const d=gap(points[i]!,points[a]!,points[b]!);if(d>far){far=d;k=i;}}if(k>=0){keep.add(k);pending.push([a,k],[k,b]);}}return [...keep].sort((a,b)=>a-b).map(i=>points[i]!);};
 const first=clean[0]!;let split=1;for(let i=2;i<clean.length;i++)if(Math.hypot((clean[i]![0]-first[0])*aspect,clean[i]![1]-first[1])>Math.hypot((clean[split]![0]-first[0])*aspect,clean[split]![1]-first[1]))split=i;
 const result=[...simplify(clean.slice(0,split+1)).slice(0,-1),...simplify([...clean.slice(split),first]).slice(0,-1)];return result.length>=3?result:clean;
}
export function simplifyPaintPolygons(parts:readonly PolygonArea[],tolerance:number,aspect:number):PolygonArea[]{
 const next=parts.map(p=>({outer:simplifyPaintRing(p.outer,tolerance,aspect),holes:p.holes.map(h=>simplifyPaintRing(h,tolerance,aspect))}));return !next.length||validAreas(next)?next:structuredClone(parts) as PolygonArea[];
}
/** Where two segments properly cross, if they do. Sharing an end is not crossing. */
function crossing(a:MapPoint,b:MapPoint,c:MapPoint,d:MapPoint):MapPoint|null{
 const dx=b[0]-a[0],dy=b[1]-a[1],ex=d[0]-c[0],ey=d[1]-c[1],den=dx*ey-dy*ex;if(!den)return null;
 const t=((c[0]-a[0])*ey-(c[1]-a[1])*ex)/den,u=((c[0]-a[0])*dy-(c[1]-a[1])*dx)/den;
 return t>0&&t<1&&u>0&&u<1?[a[0]+t*dx,a[1]+t*dy]:null;
}
/** A hand-drawn loop cut at each place it crosses itself, walking along it: every time the pen crosses its own trail, the closed part comes off. What's left is simple loops. */
export function simpleLoops(ring:readonly MapPoint[]):MapPoint[][]{
 const loops:MapPoint[][]=[];let trail:MapPoint[]=[ring[0]!];
 for(const next of [...ring.slice(1),ring[0]!]){
  for(let k=trail.length-3;k>=0;k--){
   const at=crossing(trail.at(-1)!,next,trail[k]!,trail[k+1]!);if(!at)continue;
   loops.push([at,...trail.slice(k+1)]);trail=[...trail.slice(0,k+1),at];k=trail.length-2;
  }
  // Even a closing/retraced endpoint can arrive along an edge crossing the trail.
  const repeated=trail.findIndex(p=>p[0]===next[0]&&p[1]===next[1]);
  if(repeated>=0&&trail.length-repeated>=3){loops.push(trail.slice(repeated));trail=trail.slice(0,repeated+1);continue;}
  trail.push(next);
 }
 trail.pop();if(trail.length>=3)loops.push(trail);
 return loops;
}
const ringArea=(ring:readonly MapPoint[])=>Math.abs(ring.reduce((sum,p,i)=>{const q=ring[(i+1)%ring.length]!;return sum+p[0]*q[1]-q[0]*p[1];},0))/2;
/** The filled silhouette of a hand-drawn loop. Overlapping loops merge and what they enclose fills. An overshoot's tiny scraps are hand
 * noise, not shape, and if the clipper can't join what remains the main loop stands alone: a loop the author plainly drew always gives an area. */
export function lassoPaintPolygons(points:readonly MapPoint[],aspect:number,tolerance=.0001):PolygonArea[]{
 const ring=simplifyPaintRing(points,tolerance,aspect);if(ring.length<3)return[];
 const loops=simpleLoops(ring).filter(loop=>loop.length>=3).sort((a,b)=>ringArea(b)-ringArea(a));if(!loops.length)return[];
 const main=loops[0]!,kept=loops.filter(loop=>ringArea(loop)>=ringArea(main)*.005),alone=():PolygonArea[]=>validAreas([{outer:main,holes:[]}])?[{outer:main,holes:[]}]:[];
 if(kept.length===1)return alone();
 try{const combined=paintAreaPolygons([],kept.map(outer=>({outer,holes:[]})),false).map(p=>({outer:p.outer,holes:[]}));return validAreas(combined)?combined:alone();}
 catch{return alone();}
}
