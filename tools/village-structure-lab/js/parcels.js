/* eslint-disable */
// Collective development inside the holdings phase. Work compounds use the existing lot
// maker; households use competing development envelopes, subdivided only after choosing
// their accommodation. All occupants share P.holdings/occ/router until publication.
(function initialise() {
  'use strict';
  const V = globalThis.VillageLab, GM = globalThis.CityLab.geom;
  (V.initialisers = V.initialisers || {})['parcels'] = initialise;
  const round = p => p.map(x => Math.round(x * 1000) / 1000);
  const dot = (p, n) => p[0] * n[0] + p[1] * n[1];
  // One half-plane cut, used with opposite signs by its two neighbours. No per-parcel
  // noise or independent rear rays. The polygon's order and its original front survive.
  V.cutParcel = function (ring, n, c) {
    const out = [];
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length], da = dot(a, n) - c, db = dot(b, n) - c;
      if (da <= 1e-8) out.push(a);
      if (da < -1e-8 && db > 1e-8 || da > 1e-8 && db < -1e-8) { const t = da / (da - db); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
    }
    return out.filter((p, k) => !k || Math.hypot(p[0] - out[k - 1][0], p[1] - out[k - 1][1]) > 1e-5);
  };
  // Union of two pieces of the SAME subdivision. Split their common edge at all
  // junctions, cancel the paired edges, then walk the remaining perimeter. This is
  // not a later expansion into unallocated land: the pieces exhaust one envelope.
  function joinPieces(A, B) {
    const edges = new Map(), key = p => p.map(x=>Math.round(x*1e6)).join(',');
    for (const ring of [A,B]) for(let j=0;j<ring.length;j++) {
      const a=ring[j],b=ring[(j+1)%ring.length], dx=b[0]-a[0],dy=b[1]-a[1],len=dx*dx+dy*dy;
      const points=[a,b,...(ring===A?B:A).filter(p=>GM.ptSeg(...p,...a,...b).d<1e-6)];
      points.sort((p,q)=>dot([p[0]-q[0],p[1]-q[1]],[dx,dy]));
      for(let k=0;k+1<points.length;k++) {
        const p=points[k],q=points[k+1];if(!len||key(p)===key(q))continue;
        const id=[key(p),key(q)].sort().join('|');
        if(edges.has(id))edges.delete(id);else edges.set(id,[p,q]);
      }
    }
    if(!edges.size)return null;
    const remaining=[...edges.values()],ring=[remaining[0][0]];
    while(remaining.length){const j=remaining.findIndex(([a])=>key(a)===key(ring[ring.length-1]));if(j<0)return null;
      const [,b]=remaining.splice(j,1)[0];if(key(b)===key(ring[0]))return remaining.length?null:ring;ring.push(b);}
    return null;
  }
  V.insideSite = function (outer, line) {
    const inside = p => GM.pip(...p, outer) || GM.distPoly(...p, outer) <= .15;
    if (!line.every(inside)) return false;
    for (let k = 0; k + 1 < line.length; k++) {
      const a = line[k], b = line[k + 1], cuts = [0,1];
      for (let j = 0; j < outer.length; j++) { const h = GM.segInt(...a,...b,...outer[j],...outer[(j+1)%outer.length]); if (h && h.t>0 && h.t<1) cuts.push(h.t); }
      cuts.sort((a,b)=>a-b);
      for (let j=0;j+1<cuts.length;j++) { const t=(cuts[j]+cuts[j+1])/2;
        if (!inside([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t])) return false; }
    }
    return true;
  };
  // Recover the contiguous original verge edge after clipping. A boundary created by a
  // neighbour is never promoted to a frontage. Reject disconnected/vanished frontages.
  function fronted(ring, a, entry=null) {
    if (ring.length < 3) return null;
    const L = V.line(a.front), on = p => L.nearest(...p).d < .16;
    const edges = ring.map((p, k) => on(p) && on(ring[(k + 1) % ring.length]) && on([(p[0] + ring[(k + 1) % ring.length][0]) / 2, (p[1] + ring[(k + 1) % ring.length][1]) / 2]));
    const starts=edges.flatMap((yes,k)=>yes&&!edges[(k+edges.length-1)%edges.length]?[k]:[]);
    if(!starts.length)return null;
    const chains=starts.map(start=>{let count=1;while(count<=edges.length&&edges[(start+count-1)%edges.length])count++;
      const points=Array.from({length:count},(_,j)=>ring[(start+j)%ring.length]),line=V.line(points);
      return {start,count,length:line.length,d:entry?line.nearest(...entry).d:0};});
    chains.sort((x,y)=>entry?x.d-y.d||y.length-x.length:y.length-x.length);
    const {start}=chains[0];
    const r = [...ring.slice(start), ...ring.slice(0, start)].map(round); let frontage = 1;
    while (frontage <= edges.length && edges[(start + frontage - 1) % edges.length]) frontage++;
    if (frontage >= r.length || !V.simpleRing(r)) return null;
    const h = { ring: r, frontage }, line = V.line(V.frontLine(h));
    if (line.length < 3.5) return null;
    const A = r[0], B = r[frontage - 1], len = Math.hypot(B[0] - A[0], B[1] - A[1]), t = [(B[0] - A[0]) / len, (B[1] - A[1]) / len];
    let n = [-t[1], t[0]], m = line.at(line.length / 2); if (!GM.pip(m.x + n[0], m.y + n[1], r)) n = n.map(v => -v);
    return { ...h, w: len, depth: Math.max(...r.map(p => dot([p[0] - A[0], p[1] - A[1]], n))), A, t, n };
  }
  // Private accommodation must really contain its derived main building before its
  // households count. This checks the very same fabric every reader will reconstruct.
  function houses(P, kind, lot, households) {
    if (!households) return true;
    const F = V.deriveFabric({ holdings: [{ id:'trial', kind, ...lot }], sites: [], landUse: [] }, P.seed);
    return F.buildings.some(b => ['house','longhouse','hall','inn','guesthouse','range'].includes(b.role));
  }
  function specialsFirst(P, specials, cluster, centre, radius, budget, only) {
    let housed = 0;
    for (const kind of [...specials]) {
      const hh = V.HOUSEHOLDS[kind]; if (hh > budget - housed) continue;
      const size = V.LOTS[kind], w = size.w[0], candidates = [];
      for (const f of P.fronts) if ((f.cluster ?? 'nucleus') === cluster && !f.reserve && (!only || f === only)) for (const side of f.sides)
        for (let s = f.start[side]; s + w < f.line.length - 8; s += 8) {
          const p = f.line.at(s+w/2), d = Math.hypot(p.x-centre[0],p.y-centre[1])*(f.weight??1);
          if(d<=radius && V.sited(P,kind,f,d,[p.x,p.y])) candidates.push({f,side,s,d});
        }
      candidates.sort((a,b)=>a.d-b.d);
      for(const {f,side,s} of candidates){
        const depth=size.d || ({parsonage:30,workshop:23,inn:39}[kind]??f.depth[side]);
        const lot=V.lotRing(P,f,side,s,w,depth,{verge:VERGE});
        const area=lot&&Math.abs(GM.area(lot.ring)),[lo,hi]=V.LOT_AREA[kind]??[150,8000];
        if(!lot||area<lo||area>hi)continue;
        const cells=lot && houses(P,kind,lot,hh) && V.lotCells(P,lot.ring); if(!cells)continue;
        const h=V.takeLot(P,kind,lot,cells,{front:f,side,s,w,cluster}); f.rows[side].push(P.holdings.length-1);
        if(kind==='precinct')P.precinct=h;
        specials.splice(specials.indexOf(kind),1); housed+=hh; break;
      }
    }
    return housed;
  }
  const VERGE = 1.2, C = globalThis.CityLab;
  const dist = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
  const middle = ring => [ring.reduce((s,p)=>s+p[0],0)/ring.length,ring.reduce((s,p)=>s+p[1],0)/ring.length];
  function pointOn(f, side, s, depth=0) {
    const p=f.line.at(s),a=f.line.at(Math.max(0,s-2)),b=f.line.at(Math.min(f.line.length,s+2));
    const len=Math.hypot(b.x-a.x,b.y-a.y)||1,t=[(b.x-a.x)/len,(b.y-a.y)/len],n=[-t[1]*side,t[0]*side];
    return {p:[p.x+n[0]*(f.hw+VERGE+depth),p.y+n[1]*(f.hw+VERGE+depth)],t,n};
  }
  const boxOf = ring => [Math.min(...ring.map(p=>p[0])),Math.min(...ring.map(p=>p[1])),Math.max(...ring.map(p=>p[0])),Math.max(...ring.map(p=>p[1]))];
  const boxesMeet=(a,b,pad=0)=>a[0]<b[2]+pad&&b[0]<a[2]+pad&&a[1]<b[3]+pad&&b[1]<a[3]+pad;
  function rectangle(c,t,w,d) {
    const n=[-t[1],t[0]];
    return [[-w/2,-d/2],[w/2,-d/2],[w/2,d/2],[-w/2,d/2]].map(([a,b])=>round([c[0]+t[0]*a+n[0]*b,c[1]+t[1]*a+n[1]*b]));
  }
  function spatial() {
    const buckets=new Map(),step=32;
    return {
      add(item,ring){item.box=boxOf(ring);for(let y=Math.floor(item.box[1]/step);y<=Math.floor(item.box[3]/step);y++)for(let x=Math.floor(item.box[0]/step);x<=Math.floor(item.box[2]/step);x++){
        const key=x+','+y;if(!buckets.has(key))buckets.set(key,[]);buckets.get(key).push(item);
      }},
      near(box,pad=0){const out=new Set();for(let y=Math.floor((box[1]-pad)/step);y<=Math.floor((box[3]+pad)/step);y++)for(let x=Math.floor((box[0]-pad)/step);x<=Math.floor((box[2]+pad)/step);x++)for(const v of buckets.get(x+','+y)??[])if(boxesMeet(box,v.box,pad))out.add(v);return [...out];}
    };
  }
  // The free side of a street is a continuous piece of land. Runs end at a real
  // obstruction, a junction or a strong bend, never at a repeated development length.
  function bandsOf(P,cluster,centre,radius,only) {
    const bands=[],fixed=spatial();for(const h of P.holdings)fixed.add(h,h.ring);
    const clear=(f,side,s)=>{
      const q=pointOn(f,side,s),back=pointOn(f,side,s,12).p;
      const at=P.site.at(...q.p);if(at<0||!P.site.open(at)||P.site.G.wet[at])return false;
      const road=f.line.at(s);if(!V.waterClear(P.site.F,[road.x,road.y],back,true,.3))return false;
      for(let d=0;d<=12;d+=3){const p=pointOn(f,side,s,d).p,i=P.site.at(...p);if(i<0||!P.site.open(i)||P.site.G.wet[i]||P.occ[i]===V.RESERVED)return false;}
      if(fixed.near(boxOf([q.p,back]),1).some(h=>!V.segmentClear(q.p,back,h.ring,.3)))return false;
      const strip=rectangle(middle([q.p,back]),q.t,2.4,12);
      for(const r of P.routes)if(r!==f.route)for(let k=0;k+1<r.points.length;k++)if(!V.segmentClear(r.points[k],r.points[k+1],strip,V.halfWidth(r)+1))return false;
      return true;
    };
    // A dense street village builds behind its frontage instead of giving every home its own strip.
    const strips=P.composition.form==='planned'||P.composition.form==='linear'&&P.composition.livelihood==='agriculture'&&P.composition.core!=='dense';
    const cap=P.style?.regular?P.style.depth:strips?108:Math.max(38,Math.min(86,P.demand.coreRadius*.32+24));
    const append=(f,side,start,end,level=0)=>{
      if(end-start<12)return;
      const raw=V.lotRing(P,f,side,start,end-start,cap,{verge:VERGE,least:10,meanLeast:10,
        depthAt:(s,p,n)=>{const i=P.site.at(p[0]+n[0]*20,p[1]+n[1]*20);return cap/(1+.16*Math.max(0,i<0?0:P.site.slope[i]-P.site.S.gentle));}});
      if(raw){bands.push({f,side,start,end,raw,front:V.frontLine(raw),strips,centre,claims:[]});return;}
      // A folded ribbon is split for topology, not used as a repeated housing block.
      if(level<4&&end-start>27){const mid=(start+end)/2;append(f,side,start,mid,level+1);append(f,side,mid,end,level+1);}
    };
    for(const f of P.fronts)if((f.cluster??'nucleus')===cluster&&(!f.reserve||P.reserveOpen)&&(!only||f===only))for(const side of f.sides){
      let start=null,last=null,heading=null;
      const end=Math.min(f.line.length-5,P.demand.reach*2);
      for(let s=f.start[side];s<=end;s+=3){
        const p=f.line.at(s),near=Math.hypot(p.x-centre[0],p.y-centre[1])*(f.weight??1)<=radius;
        const ok=near&&clear(f,side,s),t=pointOn(f,side,s).t;
        if(start!==null&&ok&&heading&&dot(t,heading)<.9&&s-start>18){append(f,side,start,s-1);start=s;heading=t;}
        if(ok){if(start===null){start=s;heading=t;}last=s;}
        else if(start!==null){append(f,side,start,last);start=null;heading=null;}
      }
      if(start!==null)append(f,side,start,last);
    }
    return bands;
  }
  function stock(P,band,s,episode=0) {
    const local=P.hamlets?.find(h=>h.id===band.f.cluster)?.works;
    const activity=band.f.homes==='fisher'||local==='landing'?'fishing':local==='woods'?'forestry':local==='mine'?'mining':P.composition.livelihood;
    const p=pointOn(band.f,band.side,s).p,R=V.localRng(P.seed,'holdings',...p),work=['fishing','mining','forestry','trade','religious'].includes(activity);
    for(let j=0;j<episode*12;j++)R();
    // A housing stock with different working plans: long gable cottages, broad
    // hearth houses and small workshop dwellings. These are sizes to accommodate,
    // not jitter added to a finished identical house.
    const at=P.site.at(...p),fall=at>=0?P.site.fall(at):[0,0],front=pointOn(band.f,band.side,s),down=Math.abs(dot(front.t,fall));
    // On a slope the long dimension follows the contour: a road running down
    // the hill takes gable-fronted homes, a contour street takes broad fronts.
    const relief=at>=0?C.reliefStrength(P.site.slope[at]):0;
    const gable=R()<((activity==='mining'?.5:.28)*(1-relief)+down*relief);
    const w=gable?R.range(5.6,7.2):R.range(work?7:8.5,work?11.5:13),d=gable?R.range(9,12.5):R.range(5.2,7.8);
    const compact={open:1.45,balanced:1,compact:.65}[P.composition.compactness??'balanced'];
    return {w,d,clear:(work?R.range(2.5,4.5):R.range(3,6))*compact,garden:work?0:R.range(5,13)*compact,R,work,fishing:activity==='fishing'};
  }
  function blockedDraft(index,ring,margin=.7) {
    const box=boxOf(ring);
    return index.near(box,margin).some(o=>o.line?o.line.some((p,k)=>k&&!V.segmentClear(o.line[k-1],p,ring,0)):V.ringsOverlap(ring,o.ring,.02)||ring.some(p=>GM.distPoly(...p,o.ring)<margin)||o.ring.some(p=>GM.distPoly(...p,ring)<margin));
  }
  function dryBuilding(P,band,ring,index) {
    if(!V.simpleRing(ring)||!V.insideSite(band.raw.ring,[...ring,ring[0]])||blockedDraft(index,ring))return false;
    if(ring.some((p,k)=>!V.waterClear(P.site.F,p,ring[(k+1)%ring.length],true,.3)))return false;
    let bad=false;
    for(const p of [...ring,middle(ring)]){const i=P.site.at(...p);if(i<0||!P.site.open(i)||P.site.G.wet[i]||P.occ[i]===V.RESERVED)bad=true;}
    V.cellsInPolygon(P.site.G,[ring],i=>{if(!P.site.open(i)||P.site.G.wet[i]||P.occ[i]!==0)bad=true;});
    if(bad)return false;
    for(const route of P.routes)for(let k=0;k+1<route.points.length;k++)if(!V.segmentClear(route.points[k],route.points[k+1],ring,V.halfWidth(route)+1))return false;
    return true;
  }
  function openPath(P,band,path,index,own=null) {
    if(!V.insideSite(band.raw.ring,path))return false;
    for(let k=0;k+1<path.length;k++){
      const a=path[k],b=path[k+1];if(!V.waterClear(P.site.F,a,b,true,.2))return false;
      if(index.near(boxOf([a,b]),.2).some(o=>!o.line&&!((o.yard||o.path)&&o.unit===own)&&!V.segmentClear(a,b,o.ring,.1)))return false;
    }
    return true;
  }
  function pathGround(path) {
    const rings=[];
    for(let k=0;k+1<path.length;k++){
      let a=path[k];const b=path[k+1],original=dist(a,b);if(original<.1)continue;
      // The gate itself is on the verge; a width strip across an oblique gate
      // would extend outside the neighbourhood. Start its ground just inside.
      if(!k){const t=Math.min(.5,1.25/original);a=[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];}
      const len=dist(a,b);
      const t=[(b[0]-a[0])/len,(b[1]-a[1])/len],ring=rectangle(middle([a,b]),t,len,.8);
      rings.push(ring);
    }
    return rings;
  }
  function reservePath(index,unit,path) {
    for(const ring of pathGround(path))index.add({ring,unit,path:true},ring);
    // The reserved strip starts just inside the gate. The door's own centreline, gate included, bars later houses too:
    // one placed over that first metre left an earlier home with no way out to the street.
    index.add({line:path,unit},path);
  }
  function protectedLines(u) {
    if(u.protected)return u.protected;
    const inward=pointOn(u.band.f,u.band.side,u.s+1.7).n.map(x=>-x),paths=u.access.flatMap(pathGround).map(r=>V.cutParcel(r,inward,dot(u.entry,inward))).filter(r=>r.length>=3);
    // A curved verge can place the gate on the streetward side of the short
    // clipped width strip. The actual door centreline must ALSO survive the
    // joint subdivision/refinement, including that gate, not just the strip.
    return [...u.buildings,...paths,...(u.working?[u.working]:[]),...(u.court?[u.court]:[])].map(r=>[...r,r[0]]).concat(u.access);
  }
  function frontProposal(P,band,s,farms,left,index) {
    const st=stock(P,band,s),R=st.R,at=pointOn(band.f,band.side,s),near=dist(at.p,band.centre);
    const rear=pointOn(band.f,band.side,s+16,30).p;
    const farm=farms>0&&!band.f.market&&band.f.homes!=='fisher'&&GM.pip(...rear,band.raw.ring)&&R()<Math.min(.8,farms/Math.max(1,left)*(near<P.demand.coreRadius*.5?.7:1.25));
    // How a village has aged shows in who has a plot of their own. A young one gives most homes a plot; an old one has
    // divided its plots and built on shared yards. Strips stay whole until they are old; working villages, which share
    // their yards, gain private cottages while they are young.
    const age=P.composition.age??'established',dense=P.composition.core==='dense';
    const privateChance=(band.strips?dense?{young:1,established:.8,old:.45}:{young:1,established:1,old:.6}:st.work?dense?{young:.35,established:.1,old:0}:{young:.62,established:.2,old:0}:dense?{young:.6,established:.4,old:.2}:{young:.8,established:.55,old:.25})[age];
    const privatePlot=farm||privateChance>=1||privateChance>0&&R()<privateChance;
    const kind=farm?'farmstead':privatePlot?st.fishing?'fisher':'cottage':'frontage';
    const scale={open:1.22,balanced:1,compact:.85}[P.composition.compactness??'balanced']*(band.strips?{young:1.2,established:1,old:.82}[age]:1)*(dense?.86:1);
    const regular=P.style?.regular;
    // A planned plot is one module wide and a farmstead two; both run back to the lane behind.
    const width=regular?Math.max(farm?31:st.w+3.4,P.style.module*(farm?2:1)):farm?R.range(27,42)*Math.max(.95,scale):privatePlot?Math.max(st.w+st.clear+3,R.range(13,23)*scale):st.w+st.clear+3;
    if(s+width>band.end)return null;
    const centre=s+width/2,frame=pointOn(band.f,band.side,centre),entry=pointOn(band.f,band.side,s+1.7).p;
    const houseW=farm?R.range(13,18.5):st.w,houseD=farm?R.range(6.2,7.8):st.d;
    let best=null;
    // Ground and work clearance choose a setback. The frontage is not an even
    // sequence of two-metre offsets, and a steep side can use the better bench.
    for(const b of regular?[2,1.2]:[1.5,3.5,6.5]){
      const c=[frame.p[0]+frame.n[0]*(b+houseD/2),frame.p[1]+frame.n[1]*(b+houseD/2)],ring=rectangle(c,frame.t,houseW,houseD);
      if(!dryBuilding(P,band,ring,index))continue;
      const door=round([frame.p[0]+frame.n[0]*b,frame.p[1]+frame.n[1]*b]),path=[round(entry),door];
      if(!openPath(P,band,path,index))continue;
      const i=P.site.at(...c),score=P.site.slope[i]*12+b*.45;
      if(!best||score<best.score)best={ring,door,path,score};
      if(regular)break;
    }
    if(!best)return null;
    const depth=regular?P.style.depth:farm?houseD+R.range(27,43):privatePlot?houseD+st.garden+8:houseD+10;
    let working=null;
    if(privatePlot){
      const rear=dot([middle(best.ring)[0]-frame.p[0],middle(best.ring)[1]-frame.p[1]],frame.n)+houseD/2;
      const into=farm?10:5,back=rear+(farm?7:2)+into/2;
      working=rectangle([frame.p[0]+frame.n[0]*back,frame.p[1]+frame.n[1]*back],frame.t,Math.min(width-4,farm?18:houseW),into);
      if(!dryBuilding(P,band,working,index))return null;
    }
    return {band,s,w:width,kind,site:!privatePlot,stock:st,entry:round(entry),frame,depth,working,buildings:[best.ring],access:[best.path],guards:[best.ring,...(working?[working]:[])],households:1,hub:null,court:null,
      need:depth,score:dist(frame.p,band.centre)*(band.f.weight??1)+width*.18+8};
  }
  // Later dwellings extend an existing service yard only where a real dry route
  // and a useful patch of ground exist. There is no requested row/court size or
  // two-column arrangement: additions compete with founding another household.
  function infillProposal(P,unit,index) {
    if(!unit.site||unit.households>=8)return null;
    const {band,frame}=unit,st=stock(P,band,unit.s,unit.households),entry=unit.entry;
    let hub=unit.hub,spine=unit.spine,court=unit.court;
    if(!hub){
      let best=null;
      for(const d of [15,22,30])for(const along of [-5,2,9]){
        const q=pointOn(band.f,band.side,unit.s+along,d),p=q.p;
        const corner=pointOn(band.f,band.side,unit.s+1.7,d).p,path=[entry,round(corner),round(p)];
        const yard=rectangle(p,q.t,st.work?7:5.5,st.work?6:5);
        if(!dryBuilding(P,band,yard,index)||!openPath(P,band,path,index,unit))continue;
        const i=P.site.at(...p),score=P.site.slope[i]*15+V.line(path).length*.5;
        if(!best||score<best.score)best={hub:round(p),spine:path,court:yard,score};
      }
      if(!best)return null;({hub,spine,court}=best);
    }
    const service=[hub[0]-entry[0],hub[1]-entry[1]],serviceLength=Math.hypot(...service)||1;
    const axes=[frame.t,[-frame.t[1],frame.t[0]],[service[0]/serviceLength,service[1]/serviceLength]],i=P.site.at(...hub),fall=i>=0?P.site.fall(i):[0,0];
    if(i>=0&&P.site.slope[i]>P.site.S.gentle&&Math.hypot(...fall)>.1)axes.push([-fall[1],fall[0]]);
    // Directions come from the access and nearby buildings, not an angular ring
    // with a fixed number of slots. The gaps respond to actual different footprints.
    const directions=[...axes,...axes.map(t=>t.map(x=>-x))];
    for(const b of unit.buildings){const c=middle(b),l=dist(c,hub);if(l>1)directions.push([(hub[0]-c[0])/l,(hub[1]-c[1])/l]);}
    let best=null;
    for(const dir of directions)for(const axis of axes){
      const n=[-axis[1],axis[0]],support=(Math.abs(dot(dir,axis))*st.w+Math.abs(dot(dir,n))*st.d)/2;
      const radius=support+(st.work?5.5:4.5),c=[hub[0]+dir[0]*radius,hub[1]+dir[1]*radius],ring=rectangle(c,axis,st.w,st.d);
      if(!dryBuilding(P,band,ring,index)||V.ringsOverlap(ring,court,.02))continue;
      const doors=ring.map((p,k)=>round([(p[0]+ring[(k+1)%4][0])/2,(p[1]+ring[(k+1)%4][1])/2])).sort((a,b)=>dist(a,hub)-dist(b,hub));
      for(const door of doors.slice(0,2)){
        const path=[...spine,door].filter((p,k,a)=>!k||dist(p,a[k-1])>.1);
        if(!openPath(P,band,path,index,unit))continue;
        const at=P.site.at(...c),distance=dist(c,band.centre)*(band.f.weight??1);
        const history={young:1.7,established:1,old:.45}[P.composition.age??'established'];
        const score=distance+V.line(path).length*.35+unit.households*unit.households*(st.work?2.1:3.5)*history+P.site.slope[at]*8;
        if(!best||score<best.score)best={unit,ring,path,hub,spine,court,score};
      }
    }
    return best;
  }
  function seedsOf(P,u) {
    const seeds=[],add=p=>{if(!seeds.some(q=>dist(p,q)<.5))seeds.push(p);};
    add(pointOn(u.band.f,u.band.side,u.s+u.w*.25,3).p);add(pointOn(u.band.f,u.band.side,u.s+u.w*.75,3).p);
    for(const b of u.buildings)add(middle(b));
    if(u.working)add(middle(u.working));
    if(u.site){
      for(const path of u.access){const L=V.line(path);for(let s=0;s<=L.length;s+=5){const p=L.at(s);add([p.x,p.y]);}add(path[path.length-1]);}
      if(u.hub)add(u.hub);
    }else{
      // A working compound has land behind its house, while a cottage only asks
      // for its modest service ground. Rear influence follows that use and ground.
      const q=pointOn(u.band.f,u.band.side,u.s+u.w*.5,u.need*.68),at=P.site.at(...q.p),f=at>=0?P.site.fall(at):[0,0],shift=u.kind==='farmstead'?dot(f,q.t)*u.w*.18:0;
      add([q.p[0]+q.t[0]*shift,q.p[1]+q.t[1]*shift]);
    }
    return seeds;
  }
  function joinedCells(cells) {
    if(!cells.length)return null;
    let ring=cells[0],pending=cells.slice(1);
    while(pending.length){let changed=false;for(let j=0;j<pending.length;j++){
      const joined=joinPieces(ring,pending[j]);if(!joined)continue;ring=joined;pending.splice(j,1);changed=true;break;
    }if(!changed)return null;}
    return ring;
  }
  // Exact free-ground boundary against an earlier development episode. Ray
  // sampling may stop near a neighbour; it must not leave a crack or bridge over
  // that neighbour when its rear line is simplified.
  function subtractOccupied(subject,obstacle,entry) {
    if(!V.ringsOverlap(subject,obstacle,.00001))return subject;
    const sign=Math.sign(GM.area(subject)),other=Math.sign(GM.area(obstacle))===sign?obstacle:obstacle.slice().reverse(),edges=[];
    const key=p=>p.map(x=>Math.round(x*1e6)).join(',');
    for(const [ring,cut,reverse] of [[subject,other,false],[other,subject,true]])for(let j=0;j<ring.length;j++){
      const a=ring[j],b=ring[(j+1)%ring.length],dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);if(len<1e-6)continue;
      const points=[a,b];
      for(let k=0;k<cut.length;k++){
        const c=cut[k],d=cut[(k+1)%cut.length],h=GM.segInt(...a,...b,...c,...d);
        if(h)points.push([a[0]+dx*h.t,a[1]+dy*h.t]);
        if(GM.ptSeg(...c,...a,...b).d<1e-6)points.push(c);
      }
      points.sort((p,q)=>(p[0]-q[0])*dx+(p[1]-q[1])*dy);
      for(let k=0;k+1<points.length;k++){
        const p=points[k],q=points[k+1];if(dist(p,q)<1e-6)continue;
        const m=middle([p,q]);let keep;
        if(reverse)keep=GM.pip(...m,subject)&&GM.distPoly(...m,subject)>1e-6;
        else {const inside=[m[0]-dy/len*sign*.0001,m[1]+dx/len*sign*.0001];keep=!GM.pip(...inside,other);}
        if(keep)edges.push(reverse?[q,p]:[p,q]);
      }
    }
    const loops=[];
    while(edges.length){const [a,b]=edges.shift(),ring=[a,b];let closed=false;
      for(let guard=0;guard<500;guard++){
        if(key(ring[ring.length-1])===key(a)){ring.pop();closed=true;break;}
        const next=edges.findIndex(([p])=>key(p)===key(ring[ring.length-1]));if(next<0)break;
        ring.push(edges.splice(next,1)[0][1]);
      }
      if(closed&&V.simpleRing(ring))loops.push(ring);else return null;
    }
    // A hole cannot be smuggled into a simple holding; it needs another division.
    if(loops.some(r=>Math.sign(GM.area(r))!==sign))return null;
    return loops.find(r=>GM.pip(...entry,r)||GM.distPoly(...entry,r)<.15)??null;
  }
  function refineBoundaries(P,pieces) {
    const key=p=>p.map(x=>Math.round(x*1000)).join(','),edgeKey=(a,b)=>[key(a),key(b)].sort().join('|');
    const meeting=new Map();
    for(const {lot} of pieces)if(lot)for(const p of lot.ring)meeting.set(key(p),(meeting.get(key(p))??0)+1);
    // A narrow unoccupied tail at the outer edge serves neither a garden nor a
    // working compound. End it at useful width; this free ground then joins the
    // surrounding land allocation. Shared junctions and all occupied uses stay put.
    for(const item of pieces){const {unit:u}=item;if(!item.lot||u.site)continue;
      for(let pass=0;pass<2;pass++){const old=item.lot.ring;let changed=false;
        for(let j=item.lot.frontage;j<old.length;j++){
          const p=old[j];if(meeting.get(key(p))!==1)continue;
          const a=old[(j+old.length-1)%old.length],b=old[(j+1)%old.length],la=dist(a,p),lb=dist(b,p),cos=dot([a[0]-p[0],a[1]-p[1]],[b[0]-p[0],b[1]-p[1]])/(la*lb);
          if(cos<.77||Math.sign((a[0]-p[0])*(b[1]-p[1])-(a[1]-p[1])*(b[0]-p[0]))===Math.sign(GM.area(old)))continue;
          const cut=Math.min((u.kind==='farmstead'?8:4)/(2*Math.sqrt((1-cos)/2)),la*.45,lb*.45);if(cut<3)continue;
          const q=round([p[0]+(a[0]-p[0])*cut/la,p[1]+(a[1]-p[1])*cut/la]),r=round([p[0]+(b[0]-p[0])*cut/lb,p[1]+(b[1]-p[1])*cut/lb]);
          const ring=[...old.slice(0,j),q,r,...old.slice(j+1)],lot=fronted(ring,u.band,u.entry);
          if(!lot||protectedLines(u).some(line=>!V.insideSite(lot.ring,line))||!houses(P,u.kind,lot,1))continue;
          item.lot=lot;changed=true;break;
        }if(!changed)break;
      }
    }
    const mesh=new Map(),nodes=new Map();
    pieces.forEach(({unit:u,lot},owner)=>{if(!lot)return;
      for(let j=0;j<lot.ring.length;j++){
        const a=lot.ring[j],b=lot.ring[(j+1)%lot.ring.length],id=edgeKey(a,b);
        if(!mesh.has(id))mesh.set(id,{a,b,owners:[],front:false});
        const edge=mesh.get(id);edge.owners.push(owner);if(j<lot.frontage-1)edge.front=true;
      }
    });
    for(const edge of mesh.values()){
      edge.label=edge.owners.slice().sort((a,b)=>a-b).join(',')+(edge.front?':front':'');
      for(const p of [edge.a,edge.b]){const id=key(p);if(!nodes.has(id))nodes.set(id,[]);nodes.get(id).push(edge);}
    }
    const endpoint=(p,label)=>{const list=nodes.get(key(p));return list.length!==2||list.some(e=>e.label!==label||e.front);};
    const used=new Set(),chains=[];
    for(const edge of mesh.values()){
      if(edge.front||used.has(edge))continue;
      let start=endpoint(edge.a,edge.label)?edge.a:endpoint(edge.b,edge.label)?edge.b:null;if(!start)continue;
      let at=start,current=edge;const points=[start];
      for(let guard=0;guard<500;guard++){
        used.add(current);at=key(at)===key(current.a)?current.b:current.a;points.push(at);
        if(endpoint(at,edge.label))break;
        const next=nodes.get(key(at)).find(e=>e!==current);if(!next||used.has(next))break;current=next;
      }
      if(points.length>2)chains.push({points,owners:edge.owners});
    }
    const replace=(ring,old,changed)=>{
      for(const backwards of [false,true]){
        const path=backwards?old.slice().reverse():old,next=backwards?changed.slice().reverse():changed;
        const at=ring.findIndex(p=>key(p)===key(path[0]));if(at<0)continue;
        const rotated=[...ring.slice(at),...ring.slice(0,at)];
        if(path.every((p,j)=>rotated[j]&&key(p)===key(rotated[j])))return [...next,...rotated.slice(path.length)];
      }
      return null;
    };
    for(const chain of chains){
      // Find the simplest division that still serves BOTH neighbours. A straight
      // fence is preferred where houses, work and access permit it; retaining a
      // turn must have a spatial reason, not just preserve a Voronoi artefact.
      const length=V.line(chain.points).length;
      for(const clean of [[chain.points[0],chain.points[chain.points.length-1]],GM.simplify(chain.points,Math.min(6,length*.08)),GM.simplify(chain.points,Math.min(3,length*.035))].map(r=>r.map(round))){
      if(clean.length===chain.points.length)continue;
      const proposed=new Map();let ok=true;
      for(const owner of chain.owners){
        const item=pieces[owner],ring=replace(item.lot.ring,chain.points,clean),u=item.unit,lot=ring&&fronted(ring,u.band,u.entry);
        if(!lot){ok=false;break;}
        if(protectedLines(u).some(line=>!V.insideSite(lot.ring,line))){ok=false;break;}
        if(!u.site&&!houses(P,u.kind,lot,1)){ok=false;break;}
        if(!V.lotCells(P,lot.ring)){ok=false;break;}
        proposed.set(owner,lot);
      }
      if(!ok)continue;
      for(const [owner,lot] of proposed){const box=boxOf(lot.ring);
        for(let j=0;j<pieces.length;j++){if(j===owner)continue;const other=proposed.get(j)??pieces[j].lot;
          if(other&&boxesMeet(box,boxOf(other.ring))&&V.ringsOverlap(lot.ring,other.ring)){ok=false;break;}
        }if(!ok)break;
      }
      if(ok){for(const [owner,lot] of proposed)pieces[owner].lot=lot;break;}
      }
    }
    return pieces;
  }
  // Subdivide ALL occupied sites of the neighbourhood together. A property's
  // footprint, service route and rear work ground exert the same spatial claims.
  // Adjacent short sites and compounds emerge from those claims, not an L stencil.
  function partition(P,bands,units) {
    for(const u of units)u.protected=protectedLines(u);
    for(const b of bands){const list=units.filter(u=>u.band===b);if(!list.length)continue;
      const required=list.flatMap(u=>[...u.buildings.flat(),...u.access.flat(),...(u.working??[]),...(u.court??[])]).map(p=>{const q=b.f.line.nearest(...p);return {s:q.s,d:q.d-b.f.hw-VERGE};});
      const first=Math.max(b.start,Math.min(...list.map(u=>u.s),...required.map(p=>p.s-2))),last=Math.min(b.end,Math.max(...list.map(u=>u.s+u.w),...required.map(p=>p.s+2)));
      const need=(s)=>{
        let sum=0,weight=0;
        for(const u of list){const d=(s-u.s-u.w/2)/65,w=Math.exp(-d*d),depth=u.site?u.depth:u.need;sum+=w*depth;weight+=w;}
        return Math.max(12,weight?sum/weight:12,...required.map(p=>p.d+5-Math.abs(s-p.s)*.55));
      };
      const most=Math.min(120,Math.max(...list.map(u=>u.need))+45);
      // The band's rear follows what its homes and yards need. Its street edge is sampled again here, and on a bend a gate
      // could fall centimetres outside the new samples; the whole band then kept its full reach, which gave every plot
      // along it a long, empty, fan-shaped tail. The gates are therefore samples of their own, and a corner that still
      // falls outside asks for a few metres more.
      b.final=null;
      const marks=list.map(u=>b.f.line.nearest(...u.entry).s);
      for(const [more,pinned] of [[0],[0,marks],[6,marks],[14,marks],[26,marks]]){
        const raw=V.lotRing(P,b.f,b.side,first,last-first,most,{verge:VERGE,least:10,meanLeast:10,marks:pinned,depthAt:s=>Math.min(most,need(s)+more)});
        if(raw&&list.every(u=>u.buildings.every(r=>V.insideSite(raw.ring,[...r,r[0]]))&&u.access.every(p=>V.insideSite(raw.ring,p))&&(!u.working||V.insideSite(raw.ring,[...u.working,u.working[0]]))&&(!u.court||V.insideSite(raw.ring,[...u.court,u.court[0]])))){b.final=raw;break;}
      }
      b.final??=b.raw;
      b.front=V.frontLine(b.final);
    }
    const protectedGround=spatial();
    for(const u of units){for(const ring of [...u.buildings,...(u.working?[u.working]:[]),...(u.court?[u.court]:[])])protectedGround.add({ring,unit:u},ring);
      for(const path of u.access)reservePath(protectedGround,u,path);}
    for(const u of units)u.seeds=seedsOf(P,u).filter(p=>(GM.pip(...p,u.band.final.ring)||GM.distPoly(...p,u.band.final.ring)<.15)
      &&!protectedGround.near([p[0],p[1],p[0],p[1]],.25).some(o=>!o.line&&o.unit!==u&&(GM.pip(...p,o.ring)||GM.distPoly(...p,o.ring)<.25)));
    let rings=[];
    for(let pass=0;pass<=3;pass++){
      const index=spatial();for(const u of units)for(const p of u.seeds)index.add({p,unit:u},[p]);
      rings=units.map(u=>{
        const cells=[];
        for(const p of u.seeds){
          const span=120,box=[p[0]-span,p[1]-span,p[0]+span,p[1]+span];let r=u.band.final.ring;
          for(const [n,c] of [[[1,0],box[2]],[[-1,0],-box[0]],[[0,1],box[3]],[[0,-1],-box[1]]])r=V.cutParcel(r,n,c);
          // Nearest neighbours first: once half the way to the next one lies beyond the cell, no farther one can cut it.
          const others=index.near(box,span*2).map(o=>({q:o.p,d:dist(p,o.p)})).sort((a,b)=>a.d-b.d||a.q[0]-b.q[0]||a.q[1]-b.q[1]);let far=0;for(const v of r)far=Math.max(far,dist(p,v));
          for(const {q,d} of others){
            if(d<.01)continue;if(d*.5>far)break;
            const n=[q[0]-p[0],q[1]-p[1]],c=dot([(p[0]+q[0])/2,(p[1]+q[1])/2],n);
            r=V.cutParcel(r,n,c);if(r.length<3)break;far=0;for(const v of r)far=Math.max(far,dist(p,v));
          }
          if(r.length>=3&&Math.abs(GM.area(r))>.02)cells.push(r);
        }
        let ring=joinedCells(cells);
        if(ring)for(const h of P.holdings){if(!boxesMeet(boxOf(ring),h.box))continue;ring=subtractOccupied(ring,h.ring,u.entry);if(!ring)break;}
        return ring;
      });
      let changed=false;
      // Protect actual occupied corners and door paths in bounded JOINT passes.
      // Any added anchor participates in every neighbour's next subdivision.
      if(pass===3)break;
      units.forEach((u,j)=>{
        const r=rings[j];if(!r)return;
        const lines=protectedLines(u),required=[];
        for(const line of lines){const L=V.line(line);for(let s=0;s<=L.length;s+=2){const p=L.at(s);required.push([p.x,p.y]);}required.push(line[line.length-1]);}
        for(const p of required)if(!GM.pip(...p,r)&&GM.distPoly(...p,r)>.1&&!u.seeds.some(q=>dist(p,q)<.2)){u.seeds.push(p);changed=true;}
      });
      if(!changed)break;
    }
    // Insert the same junctions on both sides BEFORE rounding. Independently
    // rounding a T junction would create thin cracks/overlaps in the stored map.
    const vertices=spatial();for(const ring of rings)if(ring)for(const p of ring)vertices.add({p},[p]);
    return refineBoundaries(P,rings.map((ring,j)=>{
      if(!ring)return {unit:units[j],lot:null};const stitched=[];
      for(let k=0;k<ring.length;k++){
        const a=ring[k],b=ring[(k+1)%ring.length],parts=[a,...vertices.near(boxOf([a,b]),.001).map(v=>v.p).filter(p=>GM.ptSeg(...p,...a,...b).d<1e-5),b];
        const dx=b[0]-a[0],dy=b[1]-a[1];parts.sort((p,q)=>(p[0]-q[0])*dx+(p[1]-q[1])*dy);
        for(const p of parts.slice(0,-1)){const q=round(p);if(!stitched.length||dist(q,stitched[stitched.length-1])>.01)stitched.push(q);}
      }
      if(stitched.length>1&&dist(stitched[0],stitched[stitched.length-1])<.01)stitched.pop();
      return {unit:units[j],lot:fronted(stitched,units[j].band,units[j].entry)};
    }));
  }
  V.fillFrontage = function(P,households,radius,specials,opts={}) {
    if(households<=0)return 0;
    const centre=opts.centre??[P.core.x,P.core.y],cluster=opts.cluster??'nucleus';
    let housed=specialsFirst(P,specials,cluster,centre,radius,households,opts.only),left=households-housed;
    if(!left)return housed;
    const bands=bandsOf(P,cluster,centre,radius,opts.only),drafts=spatial(),units=[],queue=new C.Heap();let serial=0;
    for(const h of P.holdings)drafts.add({ring:h.ring},h.ring);
    let farms=(opts.farmsteads??P.need.farmsteads)-P.holdings.filter(h=>h.kind==='farmstead'&&h.cluster===cluster).length;
    const enqueueFront=(band,s)=>{
      // The band's finite end is the bound. A fixed 60-step / 180 m search
      // silently discarded usable frontage beyond a long occupied/steep run.
      for(;s<band.end-9;s+=3){
        const proposal=frontProposal(P,band,s,farms,left,drafts);if(!proposal)continue;
        queue.push(proposal.score+(serial++)*1e-8,{type:'front',proposal});return;
      }
    };
    const enqueueInfill=u=>{const proposal=infillProposal(P,u,drafts);if(proposal)queue.push(proposal.score+(serial++)*1e-8,{type:'infill',proposal,version:u.households});};
    for(const b of bands)enqueueFront(b,b.start);
    for(let guard=0;left>0&&queue.size&&guard<5000;guard++){
      const item=queue.pop(),p=item.proposal;
      if(item.type==='front'){
        if(p.guards.some(r=>!dryBuilding(P,p.band,r,drafts))||!openPath(P,p.band,p.access[0],drafts)){enqueueFront(p.band,p.s+3);continue;}
        units.push(p);for(const ring of p.guards)drafts.add({ring,unit:p},ring);reservePath(drafts,p,p.access[0]);p.band.claims.push(p);
        if(p.kind==='farmstead')farms--;left--;
        enqueueFront(p.band,p.s+p.w);enqueueInfill(p);
      }else{
        const u=p.unit;if(u.households!==item.version)continue;
        if(!dryBuilding(P,u.band,p.ring,drafts)||!openPath(P,u.band,p.path,drafts,u)){enqueueInfill(u);continue;}
        if(!u.court)drafts.add({ring:p.court,unit:u,yard:true},p.court);
        u.buildings.push(p.ring);u.access.push(p.path);u.households++;u.hub=p.hub;u.spine=p.spine;u.court=p.court;
        u.kind='court';u.depth=Math.max(u.depth,Math.max(...p.ring.map(q=>dot([q[0]-u.frame.p[0],q[1]-u.frame.p[1]],u.frame.n)))+5);u.need=u.depth;
        drafts.add({ring:p.ring,unit:u},p.ring);reservePath(drafts,u,p.path);left--;enqueueInfill(u);
      }
    }
    const pieces=partition(P,bands,units),stats=(P.parcelStats??={});
    const missed=key=>stats[key]=(stats[key]??0)+1;
    for(const {unit:u,lot} of pieces){
      if(!lot||lot.ring.length>64){missed('topology');continue;}
      const area=Math.abs(GM.area(lot.ring)),[lo,hi]=u.site?[60,8000]:V.LOT_AREA[u.kind]??[150,8000];
      if(area<lo||area>hi){missed('area');continue;}
      if(protectedLines(u).some(line=>!V.insideSite(lot.ring,line))){missed('protected');continue;}
      if(!u.site&&!houses(P,u.kind,lot,1)){missed('building');continue;}
      const cells=V.lotCells(P,lot.ring);if(!cells){missed('ground');continue;}
      const f=u.band.f,side=u.band.side;
      if(V.frontLine(lot).some(p=>{const q=f.line.nearest(...p);return !V.waterClear(P.site.F,p,[q.x,q.y],true,.2);})){missed('approach');continue;}
      V.takeLot(P,u.kind,lot,cells,{front:f,side,s:u.s,w:u.w,cluster,households:u.households,...(u.site?{site:{buildings:u.buildings,access:u.access,court:u.court}}:{})});
      f.rows[side].push(P.holdings.length-1);housed+=u.households;
    }
    (P.development??=new Map()).set(cluster,bands);
    // A jointly invalid proposal has not occupied anything. Give the remaining
    // demand one bounded chance on the ACTUAL free ground beside the accepted
    // neighbours, rather than leave draft-shaped holes or count failed households.
    if(housed>0&&housed<households&&units.length&&!opts.refill)housed+=V.fillFrontage(P,households-housed,radius,specials,{...opts,refill:true});
    return housed;
  };

})();
