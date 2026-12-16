import { imageJourneyEndpoints } from './maps-image-travel';
import { imagePixelDistance, type ImageMapDocument, type ImageMapRoute } from './maps-image-model';
import type { MapPoint } from '../maps-model';
import { CheckpointRouteReader, checkpointStamp, type CheckpointAttachment, type CheckpointNetwork, type CheckpointEdge } from '../routes/maps-checkpoint-travel';
import { imagePathLength } from './maps-image-calibration';
import type { SpatialPosition } from '../rendering/maps-projection';
import type { JourneyPath } from '../timeline/maps-timeline-journeys';
const key=(p:MapPoint)=>p.join(',');
const equal=(a:MapPoint,b:MapPoint)=>a[0]===b[0]&&a[1]===b[1];
export function imageRouteCurrent(doc:ImageMapDocument,route:ImageMapRoute):boolean {
 const a=route.sourceAsset,b=doc.image;if(a.id!==b.id||a.sha256!==b.sha256||a.width!==b.width||a.height!==b.height)return false;
 return [[route.fromObject,route.points[0]!],[route.toObject,route.points.at(-1)!]].every(([id,point])=>!id||doc.objects.some(o=>o.id===id&&o.placementState==='pinned'&&!o.needsAttention&&o.geometry?.type==='point'&&equal(o.geometry.point,point as MapPoint)));
}
export function snapImageRoutePoint(doc:ImageMapDocument,point:MapPoint,tolerance:number):MapPoint {
 const aspect=doc.image.width/doc.image.height,distance=(p:MapPoint)=>Math.hypot((p[0]-point[0])*aspect,p[1]-point[1]),pins=doc.objects.flatMap(o=>o.geometry?.type==='point'&&o.placementState==='pinned'&&!o.needsAttention?[o.geometry.point]:[]),vertices=(doc.routes??[]).flatMap(r=>r.points);
 for(const candidates of [pins,vertices]){const p=candidates.filter(p=>distance(p)<=tolerance).sort((a,b)=>distance(a)-distance(b)||key(a).localeCompare(key(b)))[0];if(p)return [...p];}return [...point];
}
export function authoredImageRoute(doc:ImageMapDocument,id:string,routeClass:ImageMapRoute['class'],points:readonly MapPoint[]):ImageMapRoute {
 const endpoint=(point:MapPoint)=>doc.objects.find(o=>o.geometry?.type==='point'&&o.placementState==='pinned'&&!o.needsAttention&&equal(o.geometry.point,point))?.id,from=endpoint(points[0]!),to=endpoint(points.at(-1)!);
 return {id,class:routeClass,points:points.map(p=>[...p]),sourceAsset:{id:doc.image.id,sha256:doc.image.sha256,width:doc.image.width,height:doc.image.height},...(from?{fromObject:from}:{}),...(to?{toObject:to}:{})};
}
/** Disposable, read-only network over authored route vertices. Shared exact vertices
 * join; image pixels, near crossings and semantic parenthood never invent links.
 * Search cost is intrinsic drawing length, not fabricated physical kilometres. */
function imageNetwork(doc: ImageMapDocument): CheckpointNetwork {
 const routes=(doc.routes??[]).filter(r=>imageRouteCurrent(doc,r)).sort((a,b)=>a.id.localeCompare(b.id));
 const points=[...new Map(routes.flatMap(r=>r.points.map(p=>[key(p),p] as const)))].sort(([a],[b])=>a.localeCompare(b));
 const ids=new Map(points.map(([k],i)=>[k,`image-node-${i}`])),nodes=new Map(points.map(([k,p])=>[ids.get(k)!,p]));
 const edges=new Map<string,CheckpointEdge>(routes.flatMap(route=>route.points.slice(1).map((b,i):[string,CheckpointEdge]=>{const a=route.points[i]!,id=`${route.id}-segment-${i}`;return [id,{id,from:ids.get(key(a))!,to:ids.get(key(b))!,points:[a,b],lengthKm:imagePixelDistance(doc.image,a,b)/1000,class:route.class,hash:checkpointStamp([route.sourceAsset,route.class,a,b])}];})));
 return {nodes,edges,identity:checkpointStamp([doc.owner,doc.image.id,doc.image.sha256,doc.image.width,doc.image.height,routes]),gridMetres:Math.max(doc.image.width,doc.image.height)/128,snapMetres:Math.max(doc.image.width,doc.image.height)*.015,detourKm:Math.max(doc.image.width,doc.image.height)/100000};
}
/** Source adapter only. The established checkpoint solver owns suggestions,
 * alternatives, ordered checkpoints, exact references, caches and validation.
 * Its internal drawing metric is pixels/1000; only calibration supplies real km. */
export class ImageRouteReader extends CheckpointRouteReader<ImageMapDocument> {
 constructor(document:ImageMapDocument,private available=true){super(document,imageNetwork(document));}
 protected endpoint(position:SpatialPosition):CheckpointAttachment[]{
  const object=this.document.objects.find(o=>o.id===position.objectId);
  if(!this.available||position.status!=='resolved'||!position.point||position.area||position.hierarchical||!object||object.placementState!=='pinned'||object.needsAttention||object.geometry?.type!=='point'||!equal(position.point,object.geometry.point))return [];
  return this.attach(position.point,this.snapLimitMetres,false);
 }
 at(edge:CheckpointEdge,fraction:number):MapPoint {return fraction===0?[...edge.points[0]!]:fraction===1?[...edge.points.at(-1)!]:super.at(edge,fraction);}
 protected present(path:JourneyPath):JourneyPath {
  const length=imagePathLength(this.document,path.points,this.available),{lengthKm:metric,...rest}=path;
  return {...rest,drawingLength:metric!*1000,...(length===null?{}:{lengthKm:length}),reason:`Authored map routes.${length===null?' Not calibrated.':' Distance is drawn map-scale length.'} No terrain is read.`};
 }
 find(from:SpatialPosition,to:SpatialPosition,available=this.available):JourneyPath|null {
  if(!available||!imageJourneyEndpoints(this.document,from,to))return null;
  return this.suggestions(from,to)[0]??null;
 }
}
/** Use the approved Routes SVG classes/paint and keep selection in the Maps leaf. */
export function mountImageRoutes(plane:SVGSVGElement,doc:ImageMapDocument,visible:boolean,selected:string,actions:{editable:()=>boolean;select:(id:string)=>void;omit?:string}):()=>void{
 const ns='http://www.w3.org/2000/svg',group=plane.ownerDocument.createElementNS(ns,'g'),cleanups:(()=>void)[]=[];group.setAttribute('class','saga-map-routes');plane.appendChild(group);
 const on=(target:SVGPathElement,type:string,run:EventListener)=>{target.addEventListener(type,run);cleanups.push(()=>target.removeEventListener(type,run));};
 if(visible)for(const route of doc.routes??[]){if(route.id===actions.omit)continue;const d=`M${route.points.map(p=>p.join(',')).join('L')}`;
  for(const kind of ['halo','ink','hit']){const p=plane.ownerDocument.createElementNS(ns,'path');p.setAttribute('class',`saga-map-route-${kind} is-${route.class}${selected===route.id?' is-selected':''}${imageRouteCurrent(doc,route)?'':' needs-review'}`);p.setAttribute('data-map-route',route.id);p.setAttribute('d',d);p.setAttribute('vector-effect','non-scaling-stroke');group.appendChild(p);
   if(kind==='hit'){p.setAttribute('data-map-selection',route.id);p.setAttribute('role','button');p.setAttribute('tabindex','0');p.setAttribute('aria-label',`${route.class} route`);on(p,'pointerdown',e=>{if(!(e as PointerEvent).shiftKey)e.stopPropagation();});on(p,'click',e=>{if((e as MouseEvent).shiftKey)return;e.stopPropagation();if(actions.editable())actions.select(route.id);});on(p,'keydown',e=>{const key=(e as KeyboardEvent).key;if(key==='Enter'||key===' '){e.preventDefault();e.stopPropagation();if(actions.editable())actions.select(route.id);}});}
  }
 }
 return()=>{cleanups.forEach(remove=>remove());group.remove();};
}
