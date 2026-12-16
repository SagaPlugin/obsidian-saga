import type { MapPoint } from '../maps-model';
import type { PolygonArea } from '../landscape/maps-v2-mesh';
import type { MapsImageStage } from './maps-image-stage';
import { geometryPath } from '../landscape/maps-v2-validation';
import { areaBrushRadius } from '../rendering/maps-v2-area-tools';
import { geometryMarker } from '../rendering/maps-projection';
import { areaBrushStroke, paintAreaPolygons, simplifyPaintPolygons, lassoPaintPolygons } from '../rendering/maps-area-polygons';

export interface ImageAreaPaintDraft { polygons: PolygonArea[]; tool: 'brush' | 'lasso' | 'patch'; erase: boolean; size: number; }
export interface AreaPaintSurface { refresh(): void; dispose(): void; }
/** Image-side gesture adapter for the existing Area tools. Apply/Cancel and storage
 * stay in MapsView; only completed gestures change its private polygon draft. */
export function mountImageAreaPaint(stage: MapsImageStage, draft: ImageAreaPaintDraft, actions: { editable: () => boolean; changed: () => void; error: (message: string) => void; title?: string }): AreaPaintSurface {
 const ns='http://www.w3.org/2000/svg',document=stage.plane.ownerDocument,root=stage.svg,layer=document.createElementNS(ns,'g');layer.setAttribute('class','saga-map-area-draft');stage.plane.appendChild(layer);
 const path=(cls:string)=>{const p=document.createElementNS(ns,'path');p.setAttribute('class',cls);p.setAttribute('vector-effect','non-scaling-stroke');layer.appendChild(p);return p;};
 const outline=path('saga-map-area-draft-shape'),stroke=path('saga-map-area-draft-stroke'),lasso=path('saga-map-area-draft-lasso'),brush=document.createElementNS(ns,'ellipse');brush.setAttribute('class','saga-map-area-brush');layer.appendChild(brush);
 const label=document.createElementNS(ns,'text');label.setAttribute('class','saga-map-label saga-map-area-label');label.setAttribute('text-anchor','middle');label.textContent=actions.title??'';layer.appendChild(label);
 const aspect=stage.map.image.width/stage.map.image.height,cleanups:(()=>void)[]=[];let gesture:{id:number;points:MapPoint[];paint:PolygonArea[];tool:'brush'|'lasso'|'patch';radius:number;erase:boolean}|null=null,last:MapPoint|null=null;
 const radius=()=>Math.max(.002,areaBrushRadius(draft.size,.012));
 const refresh=()=>{outline.setAttribute('d',draft.polygons.length?geometryPath({type:'multipolygon',polygons:draft.polygons}):'');brush.setAttribute('rx',String(radius()/aspect));brush.setAttribute('ry',String(radius()));brush.setAttribute('visibility',last&&draft.tool==='brush'?'visible':'hidden');const point=draft.polygons.length?geometryMarker({type:'multipolygon',polygons:draft.polygons}):null,m=stage.plane.getScreenCTM?.();label.setAttribute('visibility',point?'visible':'hidden');if(point&&m)label.setAttribute('transform',`translate(${point[0]} ${point[1]}) scale(${1/Math.hypot(m.a,m.b)} ${1/Math.hypot(m.c,m.d)})`);if(last){brush.setAttribute('cx',String(last[0]));brush.setAttribute('cy',String(last[1]));}};
 const on=(type:string,run:EventListener)=>{root.addEventListener(type,run,true);cleanups.push(()=>root.removeEventListener(type,run,true));};
 const coordinate=(event:PointerEvent)=>{const p=stage.coordinate(event);return p?.every(v=>v>=0&&v<=1)?p:null;};
 const clear=()=>{const held=gesture;gesture=null;stroke.setAttribute('d','');lasso.setAttribute('d','');if(held&&root.hasPointerCapture(held.id))root.releasePointerCapture(held.id);};
 const flush=()=>{if(!gesture||gesture.tool!=='brush'||!gesture.points.length)return;gesture.paint=simplifyPaintPolygons(paintAreaPolygons(gesture.paint,areaBrushStroke(gesture.points,gesture.radius,aspect)),gesture.radius*.025,aspect);gesture.points=[gesture.points.at(-1)!];};
 const preview=()=>{if(!gesture)return;const points=gesture.points;if(gesture.tool==='lasso')lasso.setAttribute('d',`M${points.map(p=>p.join(',')).join('L')}Z`);else{const paint=[...gesture.paint,...areaBrushStroke(points,gesture.radius,aspect)];stroke.setAttribute('d',paint.map(p=>geometryPath({type:'multipolygon',polygons:[p]})).join(''));}};
 on('pointerdown',raw=>{const event=raw as PointerEvent;if(event.shiftKey||event.button!==0||!actions.editable())return;const p=coordinate(event);if(!p)return;event.preventDefault();event.stopImmediatePropagation();stage.cancelPan();gesture={id:event.pointerId,points:[p],paint:[],tool:draft.tool,radius:radius(),erase:draft.erase};root.setPointerCapture(event.pointerId);last=p;preview();refresh();});
 on('pointermove',raw=>{const event=raw as PointerEvent,p=coordinate(event);last=p;refresh();if(!gesture||event.pointerId!==gesture.id||!p)return;event.preventDefault();event.stopImmediatePropagation();const previous=gesture.points.at(-1)!,spacing=gesture.tool==='lasso'?.001*stage.viewport.width:gesture.radius*.2;if(Math.hypot((p[0]-previous[0])*aspect,p[1]-previous[1])<spacing)return;gesture.points.push(p);try{if(gesture.tool==='brush'&&gesture.points.length>=16)flush();preview();}catch(error){clear();refresh();actions.error(error instanceof Error?error.message:'Area geometry needs review.');}});
 on('pointerup',raw=>{const event=raw as PointerEvent;if(!gesture||gesture.id!==event.pointerId)return;event.preventDefault();event.stopImmediatePropagation();const current=gesture,p=coordinate(event);if(p)current.points.push(p);
  if(!actions.editable()){clear();return;}try{if(current.tool==='lasso'&&current.points.length<3){clear();return;}if(current.tool==='brush')flush();const paint=current.tool==='lasso'?lassoPaintPolygons(current.points,aspect,.0001*stage.viewport.width):current.paint;const next=paintAreaPolygons(draft.polygons,paint,current.erase);clear();draft.polygons=next;refresh();actions.changed();}catch(error){clear();refresh();actions.error(error instanceof Error?error.message:'The area geometry needs review.');}});
 on('pointercancel',()=>{clear();refresh();});on('lostpointercapture',()=>{if(gesture){gesture=null;stroke.setAttribute('d','');lasso.setAttribute('d','');}});
 on('pointerleave',()=>{last=null;refresh();});
 on('click',raw=>{if(!(raw as MouseEvent).shiftKey)raw.stopImmediatePropagation();});
 refresh();return {refresh,dispose:()=>{clear();cleanups.forEach(remove=>remove());layer.remove();}};
}
