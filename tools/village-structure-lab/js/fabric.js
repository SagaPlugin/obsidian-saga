/* eslint-disable */
// Village fabric: ordinary holding buildings, yards, gardens, hedges, walls, trees and
// field strips are derived. Plotless sites already reserve structural footprints/doors;
// fabric colours those exact buildings and their shared court. Every draw is positional (`V.localRng` on the
// `fabric` and `fabric-detail` streams at a holding or furlong), so a change to one holding
// reshapes only its own fabric, and no reader can allocate a different village.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab, GM = C.geom;
  (V.initialisers = V.initialisers || {})['fabric'] = initialise;

  V.ROOFS = ['thatch', 'tile', 'stone', 'shingle'];
  V.BUILDING_ROLES = ['house', 'longhouse', 'barn', 'byre', 'shed', 'church', 'tower', 'chancel', 'hall', 'wing', 'dovecote', 'mill', 'forge', 'inn', 'stable',
    'boathouse', 'store', 'workshop', 'guesthouse', 'gatehouse', 'range', 'transept', 'saw', 'headframe', 'stall', 'cross'];

  const centroid = (r) => [r.reduce((s, p) => s + p[0], 0) / r.length, r.reduce((s, p) => s + p[1], 0) / r.length];
  // A holding's own frame along its street edge: `a` metres along the edge (its bends followed), `b` metres in from it.
  // `local(a0)` is the straight frame square to the edge at `a0`, in which one building stands; `depthAt(a)` is how far the
  // lot runs in at `a` (a lot may be cut short by the ground or a neighbour), and `d` its least depth across the middle.
  function frameOf(h) {
    const L = V.line(V.frontLine(h)), w = L.length, m = L.at(w / 2), inward = GM.pip(m.x - m.ty, m.y + m.tx, h.ring) ? 1 : -1;
    const at = (a, b) => { const p = L.at(a); return [p.x - p.ty * inward * b, p.y + p.tx * inward * b]; };
    const local = (a0) => { const p = L.at(a0); return (a, b) => [p.x + p.tx * (a - a0) - p.ty * inward * b, p.y + p.ty * (a - a0) + p.tx * inward * b]; };
    const depthAt = (a) => { let b = 0; while (b < 160 && GM.pip(...at(a, b + 1), h.ring)) b += 1; return b; };
    return { w, d: Math.min(depthAt(w * .25), depthAt(w * .5), depthAt(w * .75)), at, local, depthAt };
  }
  V.holdingFrame = frameOf;
  // Pure roof-contained architecture, consumed by both drawing adapters, never by packing/counts.
  V.specialtyBuilding = function(b) {
    const solid=[], lines=[], r=b.ring;
    if(r.length!==4 || !['hall','wing','dovecote','mill','forge','inn','store','workshop','church','tower','gatehouse','range','boathouse'].includes(b.role)) return {solid,lines};
    const at=(a,c)=>[r[0][0]+(r[1][0]-r[0][0])*a+(r[3][0]-r[0][0])*c,r[0][1]+(r[1][1]-r[0][1])*a+(r[3][1]-r[0][1])*c];
    const line=(a,c,d,e)=>lines.push([at(a,c),at(d,e)]);
    const box=(a,c,d,e)=>{const q=[at(a,c),at(d,c),at(d,e),at(a,e)];solid.push(q);lines.push([...q,q[0]]);};
    if(['hall','church','tower','dovecote','gatehouse'].includes(b.role)) {
      box(.36,.33,.64,.67);line(.36,.33,.64,.67);line(.64,.33,.36,.67);
      if(b.role==='hall')for(const a of [.15,.75]){box(a,.12,a+.1,.3);line(a,.3,a+.05,.12);}
      if(b.role==='tower')for(const a of [.15,.4,.65]){box(a,.07,a+.12,.18);box(a,.82,a+.12,.93);}
    } else if(['forge','workshop'].includes(b.role)) {
      box(.2,.32,.4,.62);box(.58,.4,.83,.56);line(.22,.36,.38,.58);
    } else if(b.role==='mill') {
      // A roof lantern and vented loading hood; no invented waterwheel or windmill site.
      box(.36,.23,.64,.7);for(const a of [.4,.5,.6])line(a,.3,a,.63);
    } else if(['store','boathouse'].includes(b.role)) {
      box(.32,.08,.68,.36);line(.32,.36,.5,.08);line(.5,.08,.68,.36);
      for(const a of [.2,.8])line(a,.5,a,.84);
    } else {
      for(const a of [.15,.45,.75]){box(a,.14,a+.12,.36);line(a,.36,a+.06,.14);line(a+.06,.14,a+.12,.36);}
    }
    return {solid,lines};
  };

  // Places along the edge from `a0` to `a1`, every 3 m and at both ends.
  const along = (a0, a1) => { const n = Math.max(1, Math.ceil((a1 - a0) / 3)); return Array.from({ length: n + 1 }, (_, k) => a0 + (a1 - a0) * k / n); };
  const inside = (ring, pts) => pts.every(p => GM.pip(p[0], p[1], ring) || GM.distPoly(p[0], p[1], ring) < .4);

  const emptyFabric = () => ({ buildings: [], crofts: [], yards: [], gardens: [], beds: [], hedges: [], walls: [], trees: [], strips: [], racks: [], stacks: [], boats: [], spoil: [], ponds: [], orchards: [], rough: [], roofShade:[],roofLines:[],chimneys:[],gates:[],
      buildingShadow:[],roofLight:[],roofCourses:[],fieldFurrows:[],fieldEdges:[],woodTrees:[],treeCrowns:[[],[],[]],treeLight:[],treeShadow:[],hedgeLeaf:[],palisade:[],palisadePosts:[],palisadeGates:[] });
  V.deriveFabric = function(structure,seed,options) {const steps=V.deriveFabricSteps(structure,seed,options);let item;do item=steps.next();while(!item.done);return item.value;};
  // Statistics reuse the actual ordinary packing without roofs, grain, props or
  // ground detail. Per-unit yielding keeps this optional reader cancellable.
  V.buildingCountsSteps = function* (structure,seed,options={}) {
    const counts={},detailSeed=options.salt?C.hash(seed,options.salt,V.nameKey('visual-detail')):seed;
    const count=out=>{for(const b of out.buildings)counts[b.role]=(counts[b.role]||0)+1;};
    for(const h of structure.holdings){const out=emptyFabric();holding(out,h,seed,detailSeed);count(out);yield;}
    for(const s of structure.sites??[]){counts.house=(counts.house||0)+s.buildings.length;yield;}
    for(const u of structure.landUse)if(u.use==='market')for(const area of u.areas){const out=emptyFabric();place(out,u,area,detailSeed);count(out);yield;}
    return counts;
  };
  V.deriveFabricSteps = function* (structure, seed, options={}) {
    // Work detail: net racks, timber stacks, boats drawn up, spoil heaps, ponds.
    const out = emptyFabric();
    const detailSeed=options.salt?C.hash(seed,options.salt,V.nameKey('visual-detail')):seed;
    for (const h of structure.holdings) { holding(out, h, seed,detailSeed); yield; }
    // Plotless housing has structural footprints and shared access, not private plots.
    // Readers colour these exact reservations; they never pack new houses or gardens.
    for (const s of structure.sites ?? []) {
      const c = V.ringPoint(s.ring), R = V.localRng(seed, 'fabric', ...c);
      for (const ring of s.buildings) {
        const [a,b,c,d] = ring, long=Math.hypot(b[0]-a[0],b[1]-a[1])>=Math.hypot(d[0]-a[0],d[1]-a[1]);
        const ridge = long?[[(a[0]+d[0])/2,(a[1]+d[1])/2],[(b[0]+c[0])/2,(b[1]+c[1])/2]]:[[(a[0]+b[0])/2,(a[1]+b[1])/2],[(d[0]+c[0])/2,(d[1]+c[1])/2]];
        out.buildings.push({ holding: null, site: s.id, role: 'house', ring, ridge, roof: R() < .8 ? 'thatch' : 'shingle' });
      }
      if (s.court) out.yards.push(s.court);
      yield;
    }
    for (const u of structure.landUse) if (u.use === 'arable') for (const area of u.areas) {strips(out, area, u.dir, detailSeed);yield;}
    // A few field trees along the edge of the common and in the meadow; coppice stools; the hedges of pastoral closes.
    for (const u of structure.landUse) if (u.use === 'common' || u.use === 'meadow') for (const area of u.areas) {scatter(out, area, detailSeed, u.use === 'meadow' ? 1 / 6500 : 1 / 4200);yield;}
    for (const u of structure.landUse) if (u.use === 'coppice') for (const area of u.areas) {scatter(out, area, detailSeed, 1 / 900, 60, [1.4, 2.2]);yield;}
    // Woodland crowns belong to accepted woodland, never to the settlement's
    // free-space allocator. Dense edge canopies replace an empty flat wood tint.
    for (const u of structure.landUse) if (u.use === 'wood') for (const area of u.areas) {scatter({trees:out.woodTrees}, area, detailSeed, 1 / 250, 1600, [3.2,5.2]);yield;}
    for (const u of structure.landUse) if (u.use === 'pasture') for (const area of u.areas) out.hedges.push([...area.outer, area.outer[0]].map(p => p.slice()));
    for (const u of structure.landUse) if (u.use === 'green' || u.use === 'market') for (const area of u.areas) place(out, u, area, detailSeed);
    // Presentation stays inside accepted occupancy. Material/detail draws never
    // change the building packing used by the structural usability check.
    let completed=0;
    for(const b of out.buildings){
      const c=centroid(b.ring),D=V.localRng(detailSeed,'fabric-detail',c[0]+3,c[1]+3),wealth={modest:.12,comfortable:.46,wealthy:.8}[options.prosperity??'modest'];
      const shadow=['church','tower','hall','range'].includes(b.role)?2.8:1.5;
      out.buildingShadow.push(b.ring.map(p=>[p[0]+shadow,p[1]+shadow*.8]));
      if(['house','longhouse','inn','guesthouse'].includes(b.role))b.roof=D()<wealth?(D()<.7?'tile':'shingle'):'thatch';
      if(b.ridge&&b.ring.length===4){
        const [a,d]=b.ridge,r=b.ring;
        const facets=[];
        for(let k=0;k<4;k++){
          const p=r[k],q=r[(k+1)%4];
          const pa=Math.hypot(p[0]-a[0],p[1]-a[1])<Math.hypot(p[0]-d[0],p[1]-d[1])?a:d,qb=Math.hypot(q[0]-a[0],q[1]-a[1])<Math.hypot(q[0]-d[0],q[1]-d[1])?a:d;
          if(pa!==qb)facets.push({p,q,a:pa,b:qb,light:(p[0]+q[0]-a[0]-d[0]+p[1]+q[1]-a[1]-d[1])});
        }
        // The two eaves have equal distance to the ridge. Choose by the actual
        // roof plane and north-west light, never by that tied distance (which
        // could select a gable and produce a zero-area shade).
        facets.sort((a,b)=>a.light-b.light);
        if(facets.length===2){const lit=facets[0],dark=facets[1];out.roofLight.push([lit.p,lit.q,lit.b,lit.a]);out.roofShade.push([dark.p,dark.q,dark.b,dark.a]);}
        // Roof courses follow each actual slope, not an unrelated world pattern.
        for(const f of facets){const depth=Math.hypot(f.p[0]-f.a[0],f.p[1]-f.a[1]),n=Math.max(2,Math.floor(depth/(b.roof==='thatch'?.75:.9)));
          for(let j=1;j<n;j++){const t=j/n;out.roofCourses.push([[f.p[0]*(1-t)+f.a[0]*t,f.p[1]*(1-t)+f.a[1]*t],[f.q[0]*(1-t)+f.b[0]*t,f.q[1]*(1-t)+f.b[1]*t]]);}}
        // Hipped end strokes and short courses are subordinate to the footprint.
        for(const p of r)out.roofLines.push([p,Math.hypot(p[0]-a[0],p[1]-a[1])<Math.hypot(p[0]-d[0],p[1]-d[1])?a:d]);
        if(['house','longhouse','inn','hall','forge'].includes(b.role)&&D()<.55+wealth*.4){const p=[c[0]*.6+r[0][0]*.4,c[1]*.6+r[0][1]*.4],s=.55;out.chimneys.push([[p[0]-s,p[1]-s],[p[0]+s,p[1]-s],[p[0]+s,p[1]+s],[p[0]-s,p[1]+s]]);}
      }
      if(++completed%32===0)yield;
    }
    for(const h of structure.holdings){const F=frameOf(h);if(F.w>8){const p=F.at(2,.5),q=F.at(Math.min(6,F.w-2),.5);out.gates.push([p,q]);}if(++completed%32===0)yield;}
    // Lobed crowns and lit upper foliage, in three positional greens. Their
    // geometry is shared by the Lab and both production tile backends.
    for(const [x,y,r] of [...out.trees,...out.woodTrees]){
      const D=V.localRng(detailSeed,'fabric-detail',x+7,y+7),shape=[];
      for(let j=0;j<14;j++){const a=j*Math.PI/7,rad=r*D.range(.83,1.13);shape.push([x+Math.cos(a)*rad,y+Math.sin(a)*rad]);}
      out.treeCrowns[Math.floor(D()*3)].push(shape);out.treeLight.push(shape.map(p=>[x-r*.16+(p[0]-x)*.67,y-r*.19+(p[1]-y)*.67]));out.treeShadow.push(shape.map(p=>[p[0]+r*.45,p[1]+r*.38]));
      if(++completed%32===0)yield;
    }
    if(structure.palisade){
      const {ring,gates}=structure.palisade,L=V.line([...ring,ring[0]]),gaps=gates.map(g=>({s:L.nearest(...g.point).s,half:g.width/2}));
      const blocked=s=>gaps.some(g=>Math.min(Math.abs(s-g.s),L.length-Math.abs(s-g.s))<g.half);
      let run=[];
      for(let s=0;s<=L.length;s+=.8){const p=L.at(s);if(blocked(s)){if(run.length>1)out.palisade.push(run);run=[];continue;}run.push([p.x,p.y]);if(Math.floor(s/.8)%2===0)out.palisadePosts.push([[p.x-p.ty*.75,p.y+p.tx*.75],[p.x+p.ty*.75,p.y-p.tx*.75]]);}
      if(run.length>1)out.palisade.push(run);
      for(const g of gaps)for(const end of [-1,1]){const p=L.at((g.s+end*g.half+L.length)%L.length),r=.9;out.palisadeGates.push([[p.x-r,p.y-r],[p.x+r,p.y-r],[p.x+r,p.y+r],[p.x-r,p.y+r]]);}
    }
    // A bent property frame can fold an optional ground mark. Omit non-simple
    // decorative rings without changing the accepted occupancy or household count.
    for(const key of ['crofts','yards','gardens','orchards','rough','ponds','spoil','stacks','boats']){const kept=[];for(const r of out[key]){if(r.length>=3&&V.simpleRing(r))kept.push(r);if(++completed%32===0)yield;}out[key]=kept;}
    // Additional Illustrated ink never feeds packing, land allocation or structural
    // checks. Independent positional draws preserve all existing fabric and styles.
    yield* illustrate(out, structure, detailSeed);
    return out;
  };

  const bounds = r => {let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;for(const [x,y]of r){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}return {x0,y0,x1,y1};};
  const fits = (a,x,y,r=0) => GM.pip(x,y,a.outer) && GM.distPoly(x,y,a.outer)>r && !a.holes.some(h=>GM.pip(x,y,h)||GM.distPoly(x,y,h)<=r);
  // A small irregular, lobed footprint. Its entire extent is bounded by r; callers
  // test that disc, including holes, rather than just accepting a centre point.
  function foliage(x,y,r,D,stretch=1,angle=0,leafy=false) {
    const ring=[],c=Math.cos(angle),s=Math.sin(angle);
    for(let j=0;j<16;j++){const a=j*Math.PI/8,q=r*(j%2?D.range(leafy?.5:.82,leafy?.83:.93):D.range(.94,1)),u=Math.cos(a)*q,v=Math.sin(a)*q*stretch;ring.push([x+u*c-v*s,y+u*s+v*c]);}
    return ring;
  }
  // Jittered world lattice: no repeated plot template, no draw-time randomness.
  // The adaptive step bounds tested candidates even on very large frames. Yield
  // rejected candidates too, so thin/holed areas cannot create a long sync unit.
  function* samples(a,step,seed,key) {
    const b=bounds(a.outer),nx=Math.ceil((b.x1-b.x0)/step),ny=Math.ceil((b.y1-b.y0)/step);
    for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
      const x=b.x0+(i+.5)*step,y=b.y0+(j+.5)*step,D=V.localRng(seed,'fabric-detail',x+key,y-key);
      yield {x:x+D.range(-.46,.46)*step,y:y+D.range(-.46,.46)*step,D};
    }
  }
  function tufts(out,x,y,D,size=1,count=3){
    for(let j=0;j<count;j++){const u=x+D.range(-2,2)*size,v=y+D.range(-1.5,1.5)*size,h=D.range(.4,1)*size;out.push([[u-h*.5,v+h*.2],[u,v-h],[u+h*.3,v-h*.3]]);}
  }
  function* illustrate(out,S,seed){
    Object.assign(out,{hedgeCrowns:[[],[],[]],hedgeLight:[],hedgeGrain:[],hedgeBoughs:[],hedgeShadow:[],landWash:[[],[],[]],landGrass:[],landBloom:[],landScrub:[],cropMarks:[],yardGreen:[],yardWear:[],yardGrass:[],yardShrub:[],yardStone:[],yardPath:[],gardenSoil:[],gardenLeaf:[],workDetail:[],workLight:[],verge:[],vergeGrass:[],commonPath:[],pondGrowth:[],pondReed:[]});
    const noise=C.noise(C.hash(seed,8241)),seen=new Set();let n=0,marks=0;
    // Canonical boundary segments suppress duplicate foliage on shared parcel
    // edges. Three interleaved tones let adjoining crowns overlap without the
    // even-odd compound-fill holes that overlapping same-path circles would make.
    const total=out.hedges.reduce((s,h)=>s+V.line(h).length,0),step=Math.max(1.65,total/11000);let hedgeCount=0;
    for(const hedge of out.hedges)for(let j=0;j+1<hedge.length;j++){
      let a=hedge[j],b=hedge[j+1];if(a[0]>b[0]||a[0]===b[0]&&a[1]>b[1])[a,b]=[b,a];
      const key=[...a,...b].map(x=>Math.round(x*100)).join(',');if(seen.has(key))continue;seen.add(key);
      const len=Math.hypot(b[0]-a[0],b[1]-a[1]);if(len<.2)continue;const tx=(b[0]-a[0])/len,ty=(b[1]-a[1])/len,count=Math.max(1,Math.ceil(len/step));
      for(let k=0;k<count;k++){
        if(hedgeCount>=16000)break;
        const t=(k+.5)/count,x=a[0]+(b[0]-a[0])*t,y=a[1]+(b[1]-a[1])*t,D=V.localRng(seed,'fabric-detail',x+311,y-311),growth=noise(x/19,y/19);
        if(D()<(growth<.35?.2:.045))continue;
        const r=D.range(.7,1.55)*(growth>.6?1.15:.85)*1.13,offset=D.range(-.4,.4),along=D.range(-.3,.3),cx=x+tx*along-ty*offset,cy=y+ty*along+tx*offset;
        out.hedgeCrowns[k%3].push(foliage(cx,cy,r,D,.8,Math.atan2(ty,tx),true));
        hedgeCount++;
        out.hedgeBoughs.push([[x-tx*r*.65,y-ty*r*.65],[x+tx*r*.65,y+ty*r*.65]]);
        out.hedgeShadow.push([[x-tx*r*.65+.5,y-ty*r*.65+.6],[x+tx*r*.65+.5,y+ty*r*.65+.6]]);
        if(D()<.8)out.hedgeLight.push(foliage(cx-r*.22,cy-r*.25,r*.43,D,.72,0,true));
        // Short, reusable leaf strokes break the smooth bead reading at holding
        // zoom. Their enclosing disc stays in the canopy's inner half, with at
        // most four marks per crown; they never become individual DOM leaves.
        const leaves=D()<.5?2:4;
        for(let j=0;j<leaves;j++){const a=D.range(0,Math.PI*2),d=D.range(.08,.3)*r,u=cx+Math.cos(a)*d-r*.1,v=cy+Math.sin(a)*d-r*.12,q=D.range(.1,.2)*r;out.hedgeGrain.push([[u-q,v],[u,v-q*.6],[u+q*.5,v-q*.2]]);}
        if(++n%64===0)yield;
      }
      if(++n%64===0)yield;
    }
    // Vegetation and mottled ground stay on their accepted use, including holes.
    // Open is the clearing's underpaint: give it no marks over other land uses.
    const units=S.landUse.filter(u=>!['open','market'].includes(u.use)),boxes=units.flatMap(u=>u.areas.map(a=>({u,a,b:bounds(a.outer)}))),boxArea=boxes.reduce((s,{b})=>s+(b.x1-b.x0)*(b.y1-b.y0),0),spacing=Math.max(13,Math.sqrt(boxArea/12000));
    for(const {u,a}of boxes){
      for(const {x,y,D}of samples(a,spacing,seed,791)){
        const g=noise(x/55,y/55),wood=u.use==='wood'||u.use==='coppice',crop=u.use==='arable',r=D.range(2.5,7)*(wood?1.2:1);
        if(fits(a,x,y,r)&&D()<.5){
          const tone=crop?0:wood?2:g>.5?1:2;
          out.landWash[tone].push(foliage(x,y,r,D,crop?.35:.65,crop?u.dir:D.range(0,Math.PI)));
          if(crop){for(let j=0;j<4;j++){const px=x+D.range(-r*.5,r*.5),py=y+D.range(-r*.5,r*.5),d=D.range(.25,.65);out.cropMarks.push([[px,py],[px+Math.cos(u.dir)*d,py+Math.sin(u.dir)*d]]);}}
          else{tufts(out.landGrass,x,y,D,wood?.35:.45,5);if(u.use==='meadow'||u.use==='pasture'||u.use==='green'){if(D()<.36)for(let k=0;k<4;k++){const p=[x+D.range(-3,3),y+D.range(-3,3)];if(fits(a,...p,.3))out.landBloom.push([p,[p[0]+.18,p[1]+.1]]);}}if(g>.55&&D()<(wood?.55:.14))out.landScrub.push(foliage(x,y,D.range(.8,1.5),D));}
        }
        if(++n%32===0)yield;
      }
    }
    const buildings=new Map();for(const b of out.buildings){const key=b.holding??b.site;let list=buildings.get(key);if(!list)buildings.set(key,list=[]);list.push(b.ring);}
    // Worn entries connect existing doors/frontages only. Private gardens and
    // props never appear inside plotless accommodation; its shared paths remain.
    for(const h of [...S.holdings,...(S.sites??[])]){
      const own=buildings.get(h.id)??[],a={outer:h.ring,holes:own},c=V.ringPoint(h.ring),D=V.localRng(seed,'fabric-detail',c[0]+412,c[1]-412),F=frameOf(h),site=!!h.buildings;
      const clear=(x,y,r)=>fits(a,x,y,r)&&!out.ponds.some(p=>GM.pip(x,y,p)||GM.distPoly(x,y,p)<r);
      // Ragged grass tongues reclaim quiet plot corners, rather than imposing
      // another rectangular yard or a supplementary private parcel.
      for(let k=0;k<Math.min(36,Math.ceil(Math.abs(GM.area(h.ring))/95));k++){
        const p=F.at(D.range(1,Math.max(1,F.w-1)),D.range(1,Math.max(1,F.d-1))),r=D.range(1.2,3.4);
        if(clear(...p,r)){const edge=GM.distPoly(...p,h.ring);if(!site&&edge<r+3){out.yardGreen.push(foliage(...p,r,D,.65));if(D()<.2)out.yardShrub.push(foliage(...p,D.range(.4,.8),D));}tufts(out.yardGrass,...p,D,.3,4);if(D()<.15)out.yardStone.push(foliage(...p,.22,D,.65));}
      }
      const paths=site?h.access:[];
      if(!site&&own.length){const gate=F.at(F.w*.5,.25),r=own[0],edges=r.map((p,i)=>[p,r[(i+1)%r.length]]),entry=edges.map(([p,q])=>[(p[0]+q[0])/2,(p[1]+q[1])/2]).sort((p,q)=>Math.hypot(p[0]-gate[0],p[1]-gate[1])-Math.hypot(q[0]-gate[0],q[1]-gate[1]))[0],dist=Math.hypot(entry[0]-gate[0],entry[1]-gate[1]),end=dist>.9?[entry[0]+(gate[0]-entry[0])*.6/dist,entry[1]+(gate[1]-entry[1])*.6/dist]:gate;
        const mid=[(gate[0]+end[0])*.5+D.range(-.25,.25),(gate[1]+end[1])*.5+D.range(-.25,.25)],path=[gate,mid,end];
        if(dist>1&&V.insideSite(h.ring,path)&&own.every(r=>path.slice(1).every((p,j)=>V.segmentClear(path[j],p,r,.15))))paths.push(path);
      }
      for(const path of paths)out.yardPath.push(path);
      // Earth scuffs follow existing working yards; each island is small and
      // irregular so the underlying accepted surface remains legible.
      for(let k=0;k<5;k++){const p=F.at(D.range(1,Math.max(1,F.w-1)),D.range(1,Math.max(1,Math.min(F.d-1,24)))),r=D.range(1,2.8);if(clear(...p,r)&&out.yards.some(y=>GM.pip(...p,y)))out.yardWear.push(foliage(...p,r,D,.5));}
      // Restrained small working marks: logs in timber yards, stone/ore at a
      // forge or mine, and a few bundled stacks on agricultural working ground.
      if(!site&&['woodyard','mine','smithy','farmstead','fold','landing'].includes(h.kind))for(let k=0;k<3;k++){
        const p=F.at(D.range(2,Math.max(2,F.w-2)),D.range(6,Math.max(6,Math.min(F.d-2,26))));if(!clear(...p,1.5)||!out.yards.some(y=>GM.pip(...p,y)))continue;
        const timber=h.kind==='woodyard'||h.kind==='farmstead',r=timber?1.1:.55;
        out.workDetail.push(foliage(...p,r,D,timber?.4:.8));out.workLight.push([[p[0]-r*.6,p[1]-.2],[p[0]+r*.5,p[1]-.25]]);
      }
      yield;
    }
    // Rows retain the existing bed direction; soil strips and irregular missing
    // plants make kitchen beds read at holding zoom without a garden stamp.
    const bedLength=out.beds.reduce((sum,b)=>sum+V.line(b).length,0),plantStep=Math.max(1.05,bedLength/7000);
    for(const bed of out.beds){
      const L=V.line(bed),left=[],right=[];if(L.length<=1.3)continue;const stops=Math.max(1,Math.ceil((L.length-1.2)/2.5));
      for(let j=0;j<=stops;j++){const p=L.at(.6+(L.length-1.2)*j/stops),D=V.localRng(seed,'fabric-detail',p.x+96,p.y-96),r=D.range(.32,.46);left.push([p.x-p.ty*r,p.y+p.tx*r]);right.push([p.x+p.ty*r,p.y-p.tx*r]);}
      const soil=[...left,...right.reverse()];
      if(soil.length>=4&&out.gardens.some(g=>V.insideSite(g,[...soil,soil[0]])))out.gardenSoil.push(soil);
      for(let s=.9;s<L.length-.9;s+=plantStep){if(++marks>7000)break;const p=L.at(s),D=V.localRng(seed,'fabric-detail',p.x+97,p.y-97),r=D.range(.25,.42);if(D()<.2)continue;
        if(out.gardens.some(g=>fits({outer:g,holes:[]},p.x,p.y,r)))out.gardenLeaf.push(foliage(p.x,p.y,r,D,.7));
        if(++n%64===0)yield;
      }
      if(++n%16===0)yield;
    }
    // Soft banks and grasses are beside accepted routes, never a second road.
    const length=(S.routes??[]).reduce((s,r)=>s+V.line(r.points).length,0),vergeStep=Math.max(6,length/2400);
    const occupied=[...S.holdings,...(S.sites??[])].map(h=>({outer:h.ring,holes:[]}));
    const index=new Map(),cell=40,put=(a)=>{const b=bounds(a.outer);for(let y=Math.floor(b.y0/cell);y<=Math.floor(b.y1/cell);y++)for(let x=Math.floor(b.x0/cell);x<=Math.floor(b.x1/cell);x++){const key=x+','+y;if(!index.has(key))index.set(key,[]);index.get(key).push(a);}};occupied.forEach(put);
    const clearing=S.landUse.filter(u=>u.use==='open').flatMap(u=>u.areas),openBoxArea=clearing.reduce((s,a)=>{const b=bounds(a.outer);return s+(b.x1-b.x0)*(b.y1-b.y0);},0),openStep=Math.max(14,Math.sqrt(openBoxArea/6000));
    for(const a of clearing)for(const {x,y,D}of samples(a,openStep,seed,792)){
      const r=D.range(1.5,3.5),near=index.get(Math.floor(x/cell)+','+Math.floor(y/cell))??[];
      if(fits(a,x,y,r)&&!near.some(h=>GM.pip(x,y,h.outer)||GM.distPoly(x,y,h.outer)<r)&&!boxes.some(({a,b})=>x>=b.x0-r&&x<=b.x1+r&&y>=b.y0-r&&y<=b.y1+r&&(GM.pip(x,y,a.outer)||GM.distPoly(x,y,a.outer)<r)&&!a.holes.some(h=>GM.pip(x,y,h)&&GM.distPoly(x,y,h)>r))){
        out.landWash[noise(x/55,y/55)>.5?1:2].push(foliage(x,y,r,D,.6));tufts(out.landGrass,x,y,D,.4,5);
      }
      if(++n%32===0)yield;
    }
    for(const route of S.routes??[]){const L=V.line(route.points);for(let s=2;s<L.length;s+=vergeStep){const p=L.at(s),D=V.localRng(seed,'fabric-detail',p.x+128,p.y-128);for(const side of [-1,1]){const d=V.halfWidth(route)+D.range(1.4,2.8),x=p.x-p.ty*d*side,y=p.y+p.tx*d*side,r=D.range(.6,1.1),near=index.get(Math.floor(x/cell)+','+Math.floor(y/cell))??[];
        if(!near.some(a=>GM.pip(x,y,a.outer)||GM.distPoly(x,y,a.outer)<r)&&boxes.some(({u,a,b})=>u.use!=='wood'&&x>=b.x0&&x<=b.x1&&y>=b.y0&&y<=b.y1&&fits(a,x,y,r))){out.verge.push(foliage(x,y,r,D,.55,Math.atan2(p.ty,p.tx)));tufts(out.vergeGrass,x,y,D,.7,2);}}
      if(++n%32===0)yield;}}
    // Informal wear crosses an existing green only between actual route contacts.
    // It carries no graph/travel meaning and is omitted when any hole intervenes.
    for(const u of S.landUse.filter(u=>u.use==='green'||u.use==='common'))for(const a of u.areas){const contacts=[];for(const r of S.routes??[]){const L=V.line(r.points);for(const v of [0,L.length/2,L.length]){const p=L.at(v);if(GM.distPoly(p.x,p.y,a.outer)<12){const q=V.line([...a.outer,a.outer[0]]).nearest(p.x,p.y);contacts.push([q.x,q.y]);break;}}}if(contacts.length>=2){const centre=V.ringPoint(a.outer),path=[contacts[0],centre,contacts[contacts.length-1]];if(Math.hypot(contacts[0][0]-contacts.at(-1)[0],contacts[0][1]-contacts.at(-1)[1])>20&&V.insideSite(a.outer,path)&&a.holes.every(h=>path.slice(1).every((p,j)=>V.segmentClear(path[j],p,h,1))))out.commonPath.push(path);}yield;}
    const pondBudget={left:1600};for(const pond of out.ponds){yield* bankGrowth(out,{outer:pond,holes:[]},seed,false,pondBudget);}
    yield* yardObjects(out,S,seed);
  }

  const PROP_SIZE={barrel:[.9,.9],crate:[1.05,.85],cart:[2.3,4],table:[2,1.2],bench:[2,.55],logs:[3.3,1.6],planks:[3.4,1.25],sacks:[1.6,1.3],straw:[2.1,1.8],rubble:[2,1.5],leanTo:[2.8,3.1]};
  const PROP_POOLS={farmstead:['barrel','cart','logs','straw','sacks','leanTo'],cottage:['barrel','logs','bench','crate'],shared:['barrel','logs','bench','crate'],manor:['barrel','cart','table','sacks','leanTo'],inn:['table','table','barrel','bench','cart'],workshop:['table','planks','crate','barrel','leanTo'],storehouse:['crate','crate','barrel','sacks','cart'],smithy:['rubble','rubble','barrel','planks','cart'],mine:['rubble','rubble','cart','planks','sacks'],woodyard:['logs','logs','planks','table','cart','leanTo'],fisher:['barrel','barrel','crate','table','leanTo'],landing:['barrel','crate','planks','sacks','cart'],fold:['straw','barrel','logs'],church:['bench','logs','barrel'],precinct:['barrel','table','sacks','leanTo']};
  // Identifiable metre-scale yard equipment. Pure drawing components are grouped
  // by ink, never added to the structural building/household list or stored map.
  function propDrawing(out,kind,at,D){
    const rect=(key,x,y,w,h)=>out[key].push([at(x,y),at(x+w,y),at(x+w,y+h),at(x,y+h)]);
    const line=(key,pts)=>out[key].push(pts.map(p=>at(...p)));
    const oval=(key,x,y,rx,ry)=>out[key].push(Array.from({length:16},(_,j)=>at(x+Math.cos(j*Math.PI/8)*rx,y+Math.sin(j*Math.PI/8)*ry)));
    const [w,h]=PROP_SIZE[kind];
    out.propShadow.push([at(-w/2,-h/2),at(w/2,-h/2),at(w/2,h/2),at(-w/2,h/2)].map(p=>[p[0]+.35,p[1]+.32]));
    if(kind==='barrel'){
      oval('propTimber',0,0,.42,.42);oval('propLight',-.07,-.07,.3,.3);
      line('propDark',[[-.35,-.15],[.35,-.15]]);line('propDark',[[-.35,.18],[.35,.18]]);line('propFine',[[-.17,-.32],[-.17,.32]]);line('propFine',[[.12,-.32],[.12,.32]]);
    }else if(kind==='crate'){
      rect('propTimber',-.5,-.4,1,.8);line('propLightLine',[[-.45,-.3],[.42,-.3],[.42,.32]]);line('propDark',[[-.4,-.3],[.4,.3]]);line('propDark',[[-.4,.3],[.4,-.3]]);
    }else if(kind==='cart'){
      rect('propTimber',-.76,-1.2,1.52,2);rect('propLight',-.6,-1.05,1.2,1.7);
      rect('propMetal',-1.1,-.6,.27,.9);rect('propMetal',.83,-.6,.27,.9);
      line('propDark',[[-.75,-1.1],[-.75,.8],[.75,.8],[.75,-1.1]]);
      for(const x of [-.36,.36])line('propDark',[[x,.8],[x*.6,1.9]]);
      for(const y of [-.65,-.15,.35])line('propFine',[[-.6,y],[.6,y]]);
      if(D()<.55){oval('propSack',-.3,-.5,.26,.37);oval('propSack',.28,-.2,.26,.37);}
    }else if(kind==='table'||kind==='bench'){
      rect('propDarkFill',-.9,-h/2,.22,h+.16);rect('propDarkFill',.68,-h/2,.22,h+.16);rect('propTimber',-1,-h/2,2,h);rect('propLight',-.9,-h/2,.13,h);
      line('propFine',[[-.9,0],[.9,0]]);if(kind==='table'&&D()<.6){oval('propClay',.35,.05,.15,.15);oval('propSack',-.4,0,.23,.2);}
    }else if(kind==='logs'||kind==='planks'){
      const count=kind==='logs'?4:5;
      for(let j=0;j<count;j++){const y=-h/2+j*h/count,dx=D.range(-.1,.1);rect('propTimber',-w/2+.15+dx,y,w-.3-D.range(0,.25),h/count*.85);line('propLightLine',[[-w/2+.22+dx,y+.08],[w/2-.3,y+.08]]);if(kind==='logs')oval('propSack',w/2-.2,y+h/count*.4,.13,h/count*.37);}
    }else if(kind==='sacks'||kind==='straw'){
      for(let j=0;j<3;j++){const x=j<2?(j?1:-1)*w*.27:0,y=j<2?-h*.27:h*.27;oval(kind==='straw'?'propStraw':'propSack',x,y,w*.22,h*.24);line('propFine',[[x-.15,y-.1],[x+.14,y+.1]]);}
    }else if(kind==='rubble'){
      for(let j=0;j<7;j++){const x=D.range(-.7,.7),y=D.range(-.45,.45),r=D.range(.14,.32);out.propStone.push([at(x-r,y),at(x-r*.3,y-r*.7),at(x+r*.7,y-r*.35),at(x+r,y+r*.4),at(x-r*.5,y+r*.65)]);}
    }else if(kind==='leanTo'){
      rect('propDarkFill',-1.35,-1.45,2.7,2.9);rect('propRoof',-1.4,-1.55,2.8,3.1);rect('propRoofShade',0,-1.55,1.4,3.1);line('propLightLine',[[-1.3,-1.4],[-1.3,1.4]]);line('propDark',[[0,-1.5],[0,1.5]]);
      for(const y of [-.9,-.2,.5,1.2])line('propFine',[[-1.3,y],[1.3,y]]);
    }
  }
  function* yardObjects(out,S,seed){
    const polygons=['propShadow','propTimber','propLight','propDarkFill','propMetal','propSack','propStraw','propClay','propStone','propRoof','propRoofShade'],lines=['propDark','propFine','propLightLine'];
    for(const key of [...polygons,...lines])out[key]=[];out.props=[];
    const occupants=[...S.holdings,...(S.sites??[])],quota=Math.min(9,Math.max(1,Math.floor(5000/Math.max(1,occupants.length)))),byOwner=new Map();
    for(const b of out.buildings){const id=b.holding??b.site;if(!byOwner.has(id))byOwner.set(id,[]);byOwner.get(id).push(b.ring);}
    const areas=out.gardens.concat(out.ponds,out.orchards).map(r=>({r,b:bounds(r)})),yards=out.yards.map(r=>({r,b:bounds(r)})),access=out.yardPath.map(r=>({r,b:bounds(r)}));
    const overlaps=(a,b)=>a.x0<=b.x1&&a.x1>=b.x0&&a.y0<=b.y1&&a.y1>=b.y0;
    for(const h of occupants){
      const buildings=byOwner.get(h.id)??[];if(!buildings.length)continue;
      const c=V.ringPoint(h.ring),D=V.localRng(seed,'fabric-detail',c[0]+814,c[1]-814),pool=PROP_POOLS[h.kind]??PROP_POOLS[h.buildings?'shared':'cottage'],used=[],area=Math.abs(GM.area(h.ring)),target=Math.min(quota,Math.max(2,Math.floor(Math.sqrt(area)/5))),F=frameOf(h);
      const hb=bounds(h.ring),boxes=areas.filter(a=>overlaps(a.b,hb)).map(a=>a.r),paths=access.filter(a=>overlaps(a.b,hb)).map(a=>a.r),ground=yards.filter(a=>overlaps(a.b,hb));
      for(let trial=0;trial<48&&used.length<target&&out.props.length<5000;trial++){
        const kind=pool[Math.floor(D()*pool.length)],[w,d]=PROP_SIZE[kind];let x,y,tx,ty;
        if(trial%4!==3){
          const b=buildings[Math.floor(D()*buildings.length)],j=Math.floor(D()*b.length),a=b[j],q=b[(j+1)%b.length],len=Math.hypot(q[0]-a[0],q[1]-a[1]);tx=(q[0]-a[0])/len;ty=(q[1]-a[1])/len;
          const t=D.range(.15,.85),mx=a[0]+(q[0]-a[0])*t,my=a[1]+(q[1]-a[1])*t,side=GM.pip(mx-ty,my+tx,b)?-1:1,gap=d/2+D.range(.6,1.5);x=mx-ty*gap*side;y=my+tx*gap*side;
        }else{const p=F.at(D.range(2,Math.max(2,F.w-2)),D.range(2,Math.max(2,Math.min(F.d-2,28)))),q=F.at(Math.min(F.w,F.w*.5+1),0),a=F.at(F.w*.5,0),len=Math.hypot(q[0]-a[0],q[1]-a[1]);if(!len)continue;[x,y]=p;tx=(q[0]-a[0])/len;ty=(q[1]-a[1])/len;}
        const at=(a,b)=>[x+tx*a-ty*b,y+ty*a+tx*b],margin=.65,hull=[at(-w/2-margin,-d/2-margin),at(w/2+margin,-d/2-margin),at(w/2+margin,d/2+margin),at(-w/2-margin,d/2+margin)],closed=[...hull,hull[0]];
        if(!V.insideSite(h.ring,closed)||[...buildings,...boxes,...used].some(r=>V.ringsOverlap(hull,r))||paths.some(p=>p.slice(1).some((q,j)=>!V.segmentClear(p[j],q,hull,.55))))continue;
        // Bare working ground or a usable place beside a wall. Never scatter
        // equipment across a garden, field or shared door corridor.
        if(!ground.some(({r,b})=>x>=b.x0&&x<=b.x1&&y>=b.y0&&y<=b.y1&&GM.pip(x,y,r))&&!buildings.some(r=>GM.distPoly(x,y,r)<d/2+2))continue;
        used.push(hull);out.props.push({holding:h.id,kind,ring:hull});propDrawing(out,kind,at,D);
      }
      yield;
    }
  }

  function* bankGrowth(out,area,seed,marsh,budget={left:1200}){
    const L=V.line([...area.outer,area.outer[0]]),step=Math.max(2.5,L.length/1200);let n=0;
    for(let s=0;s<L.length&&budget.left>0;s+=step){const p=L.at(s),D=V.localRng(seed,'fabric-detail',p.x+518,p.y-518);if(D()<.22)continue;budget.left--;
      const normal=GM.pip(p.x-p.ty,p.y+p.tx,area.outer)?-1:1,d=D.range(.4,1.3),x=p.x-p.ty*d*normal,y=p.y+p.tx*d*normal;
      out.pondGrowth.push(foliage(x,y,D.range(.5,1.15),D,.65));tufts(out.pondReed,x,y,D,marsh?1.4:1.1,3);if(++n%32===0)yield;
    }
  }
  // Physical margins are read only for presentation. Freshwater lakes and
  // marshes get reeds; sea and hard cliff/ice edges do not. This uses
  // the same neutral frame in Lab and production, never a new water polygon.
  V.shoreFabricSteps=function*(F,seed){
    const out={pondGrowth:[],pondReed:[],rockMark:[]},hard=[...F.exclusions.filter(a=>a.type==='steep'),...F.covers.filter(a=>a.type==='rock')],blocked=(x,y)=>hard.some(a=>GM.pip(x,y,a.outer)&&!a.holes.some(h=>GM.pip(x,y,h))),budget={left:2400};
    for(const a of [...(F.standing?.lakes??[]),...F.exclusions.filter(a=>a.type==='marsh')]){
      const ink={pondGrowth:[],pondReed:[]};yield* bankGrowth(ink,a,seed,true,budget);
      out.pondGrowth.push(...ink.pondGrowth.filter(r=>!r.some(p=>blocked(...p))));out.pondReed.push(...ink.pondReed.filter(r=>!r.some(p=>blocked(...p))));yield;
    }
    // River ink follows displaced presentation curves, not these raw physical
    // channel segments. Do not invent a second curve or put bank shrubs in its
    // painted channel. Pond/wetland outlines above are actual closed shorelines.
    let n=0;
    const rock=F.covers.filter(a=>a.type==='rock'),boxArea=rock.reduce((s,a)=>{const b=bounds(a.outer);return s+(b.x1-b.x0)*(b.y1-b.y0);},0),rockStep=Math.max(10,Math.sqrt(boxArea/2000));
    for(const a of rock)for(const {x,y,D}of samples(a,rockStep,seed,793)){if(fits(a,x,y,1.5))for(let k=0;k<3;k++){const px=x+D.range(-1,1),py=y+D.range(-1,1),r=D.range(.2,.7);out.rockMark.push([[px-r,py],[px,py-r*.4],[px+r*.7,py+.1]]);}if(++n%32===0)yield;}
    return out;
  };

  // Drawing marks at exact channel intersections of accepted crossing sections.
  // The deck follows the actual route to both banks; no independent crossing is
  // invented and no graph/travel edge is added by this derived presentation.
  V.crossingMarks=function(F,S){
    const marks=[];
    for(const route of S.routes){if(!route.crossing)continue;const L=V.line(route.points),seen=[];
      for(const ch of F.channels)for(let j=0;j+1<ch.length;j++)for(let k=0;k+1<route.points.length;k++){
        const a=ch[j],b=ch[j+1],p=route.points[k],q=route.points[k+1],hit=GM.segInt(...p,...q,a.x,a.y,b.x,b.y);if(!hit)continue;
        const x=p[0]+(q[0]-p[0])*hit.t,y=p[1]+(q[1]-p[1])*hit.t,s=L.nearest(x,y).s,hw=a.hw+(b.hw-a.hw)*hit.u;
        if(seen.some(t=>Math.abs(t-s)<Math.max(5,hw*2)))continue;seen.push(s);
        const sine=Math.abs((q[0]-p[0])*(b.y-a.y)-(q[1]-p[1])*(b.x-a.x))/(Math.hypot(q[0]-p[0],q[1]-p[1])*Math.hypot(b.x-a.x,b.y-a.y)||1),reach=hw/Math.max(.15,sine)+2;
        const width=V.halfWidth(route)*2+.8,start=Math.max(0,s-reach),end=Math.min(L.length,s+reach),steps=Math.max(2,Math.ceil((end-start)/5)),deck=[],left=[],right=[];
        for(let n=0;n<=steps;n++){const v=L.at(start+(end-start)*n/steps);deck.push([v.x,v.y]);left.push([v.x-v.ty*width/2,v.y+v.tx*width/2]);right.push([v.x+v.ty*width/2,v.y-v.tx*width/2]);}
        marks.push({kind:route.crossing,deck,left,right,width});
      }
    }return marks;
  };

  function building(out, F, h, role, a, b, length, into, roof) {
    const T = F.local(a + length / 2), ring = [T(a, b), T(a + length, b), T(a + length, b + into), T(a, b + into)];
    if (!inside(h.ring, ring)) return null;
    const ridge = length >= into ? [T(a, b + into / 2), T(a + length, b + into / 2)] : [T(a + length / 2, b), T(a + length / 2, b + into)];
    const made = { holding: h.id, role, ring, ridge, roof }; out.buildings.push(made); return made;
  }
  // The rear of a lot from `b` metres in: its croft, grazed or planted, behind the toft, running back to the lot's own rear.
  function croft(out, h, F, b) { if (b > F.d - 8) return; out.crofts.push([...along(0, F.w).map(a => F.at(a, Math.max(.15 * F.depthAt(a), Math.min(b, .9 * F.depthAt(a))))), ...h.ring.slice(h.frontage).map(p => p.slice())]); }
  // A band of the lot between `b0` and `b1` metres in, from `a` along for `length` metres, following the edge's bends.
  function rect(F, a, b0, length, into) { const places = along(a, a + length); return [...places.map(x => F.at(x, b0)), ...places.reverse().map(x => F.at(x, b0 + into))]; }

  function holding(out, h, seed,detailSeed=seed) {
    const [cx, cy] = centroid(h.ring), R = V.localRng(seed, 'fabric', cx, cy), D = V.localRng(detailSeed, 'fabric-detail', cx, cy), F = frameOf(h), { w, d } = F;
    const thatch = (p) => R() < p ? 'thatch' : R() < .6 ? 'shingle' : 'tile';
    if (h.kind === 'church') return church(out, h, R, D);
    // Boundaries: crofts are hedged where they meet each other and the fields; a manor, a precinct and a fold walled;
    // a landing and a mine are open working ground.
    if (h.kind === 'manor' || h.kind === 'precinct' || h.kind === 'fold') out.walls.push([...h.ring, h.ring[0]].map(p => p.slice()));
    else if (h.kind !== 'landing' && h.kind !== 'mine') out.hedges.push([...h.ring.slice(h.frontage - 1), h.ring[0]].map(p => p.slice()));
    if (WORKS[h.kind]) return WORKS[h.kind](out, h, F, R, D, thatch);
    if (h.kind === 'cottage' || h.kind === 'parsonage') {
      // A narrow toft takes its house gable-on to the street.
      const gable = h.kind === 'cottage' && (R() < .25 || w < 11.5), along = Math.min(w - 3, gable ? R.range(5.5, 6.5) : h.kind === 'parsonage' ? R.range(11, 14) : R.range(8.5, 12.5)), into = gable ? R.range(9, 12) : R.range(5, 6.4);
      const a = Math.max(1.5, Math.min(w - along - 1.5, (w - along) * R.range(.15, .85))), b = R.range(1.2, 3.4);
      if (!building(out, F, h, 'house', a, b, along, into, thatch(.85))) return;
      if (R() < .45) building(out, F, h, 'shed', R() < .5 ? 1.5 : Math.max(1.5, w - 6.5), b + into + R.range(3, 7), R.range(3.5, 5), R.range(3, 4.5), thatch(.7));
      if (h.kind === 'parsonage') { garden(out, F, h, b + into + 2, Math.min(d - 6, b + into + 2 + d * .32), D); croft(out, h, F, b + into + 4 + d * .32); croftTrees(out, F, h, b + into + 4 + d * .32, d - 3, D, 4); return; }
      return rear(out, h, F, b + into + 1.5, D, 'cottage');
    }
    if (h.kind === 'farmstead' && d < w * 1.8 && d >= 24) {
      // A compound: the house on the street, the barn across the back and a byre along one side, closing the yard between.
      const len = Math.min(w - 4, R.range(13, 19)), into = R.range(6, 7.2), b = R.range(1.5, 3), a = Math.max(1.5, (w - len) * R.range(.2, .8));
      if (!building(out, F, h, 'longhouse', a, b, len, into, thatch(.9))) return;
      const bl = Math.min(w - 4, R.range(16, 24)), bi = R.range(8, 9.5), bb = Math.max(b + into + 7, d - bi - 2);
      building(out, F, h, 'barn', Math.max(2, (w - bl) * R.range(.2, .8)), bb, bl, bi, thatch(.75));
      const left = R() < .5, side = Math.max(4, bb - b - into - 3);
      if (side >= 6) building(out, F, h, 'byre', left ? 1.5 : w - 7.5, b + into + 1.5, 6, Math.min(12, side), thatch(.85));
      out.yards.push(rect(F, 1.2, b + into + .6, w - 2.4, Math.max(4, bb - b - into - 1)));
      return rear(out, h, F, bb + bi + .8, D, 'compound');
    }
    if (h.kind === 'farmstead') {
      const left = R() < .5, along = R.range(13, 19), into = R.range(6, 7.2), b = R.range(1.5, 3.4), a = left ? R.range(1.5, 3.5) : Math.max(1.5, w - along - R.range(1.5, 3.5));
      if (!building(out, F, h, 'longhouse', a, b, along, into, thatch(.9))) return;
      let yardEnd = b + into + 6;
      if (R() < .6 && w > 24) { // barn gable-on to the street, beside the house: an L around the yard
        const ba = left ? Math.min(w - 10.5, a + along + R.range(3, 6)) : Math.max(1.5, a - 9.5 - R.range(3, 6)), bb = R.range(3, 8), bl = R.range(15, 21);
        if (building(out, F, h, 'barn', ba, bb, R.range(8, 9.5), bl, thatch(.75))) yardEnd = Math.max(yardEnd, bb + bl + 2);
      } else { // barn across the back of the yard
        const bb = b + into + R.range(9, 13), bl = Math.min(w - 4, R.range(16, 22));
        if (building(out, F, h, 'barn', Math.max(2, (w - bl) * R.range(.2, .8)), bb, bl, R.range(8, 9), thatch(.75))) yardEnd = Math.max(yardEnd, bb + 10);
      }
      if (R() < .7) { const sa = left ? Math.max(1.5, w - 7) : 1.5; if (building(out, F, h, 'byre', sa, b + into + R.range(2, 5), R.range(5, 6), R.range(8, 11), thatch(.85))) yardEnd = Math.max(yardEnd, b + into + 14); }
      out.yards.push(rect(F, 1.2, b + into + .6, w - 2.4, Math.max(4, Math.min(d - 4, yardEnd) - b - into - .6)));
      return rear(out, h, F, yardEnd + 1, D, 'strip');
    }
    if (h.kind === 'manor') {
      const along = R.range(20, 24), into = R.range(9, 10), a = (w - along) / 2, b = R.range(7, 10);
      if (!building(out, F, h, 'hall', a, b, along, into, R() < .5 ? 'tile' : 'stone')) return;
      building(out, F, h, 'wing', R() < .5 ? a - 2 : a + along - 7, b - 3, 9, into + 6, 'tile');
      building(out, F, h, 'barn', R.range(3, 8), b + into + 18, R.range(22, 26), R.range(8.5, 9.5), thatch(.6));
      building(out, F, h, 'dovecote', w - 10, b + into + 6, 5, 5, 'stone');
      out.yards.push(rect(F, 2, b + into + 1, w - 4, 16));
      garden(out, F, h, b + into + 30, Math.min(d - 18, b + into + 42), D);
      croft(out, h, F, d - 18);
      croftTrees(out, F, h, d - 16, d - 3, D, 9, true);
      return;
    }
    if (h.kind === 'smithy') {
      building(out, F, h, 'house', 1.5, R.range(1.5, 3), 7, 8.5, thatch(.8));
      building(out, F, h, 'forge', Math.min(w - 6.5, 10), R.range(1, 2.5), 5.5, 6, R() < .5 ? 'tile' : 'stone');
      out.yards.push(rect(F, 1, 11, w - 2, Math.min(8, d - 12)));
      return;
    }
    if (h.kind === 'inn') {
      const along = Math.min(w - 4, R.range(16, 20));
      building(out, F, h, 'inn', (w - along) / 2, R.range(1, 2.5), along, R.range(7, 8), R() < .5 ? 'tile' : 'thatch');
      building(out, F, h, 'stable', 2, 16, Math.min(w - 4, R.range(12, 14)), 6, 'thatch');
      out.yards.push(rect(F, 1.2, 10, w - 2.4, 6));
      croft(out, h, F, 24);
      croftTrees(out, F, h, 24, d - 3, D, 2);
      return;
    }
    if (h.kind === 'mill') {
      const into = R.range(12, 14), along = R.range(9, 11);
      building(out, F, h, 'mill', (w - along) / 2, Math.max(4, d - into - 1.2), along, into, R() < .5 ? 'stone' : 'shingle');
      building(out, F, h, 'house', 2, 2, 10, 6, 'thatch');
      out.yards.push(rect(F, 1.2, 8.5, w - 2.4, Math.max(3, d - into - 10)));
    }
  }

  // Work holdings of the livelihoods, laid from their street edge as the farmsteads are.
  const WORKS = {
    // A fisher's cottage: a small house, often gable-on, a net yard with its drying racks, a little garden behind.
    fisher(out, h, F, R, D, thatch) {
      const { w, d } = F, gable = R() < .5 || w < 11, len = Math.min(w - 3, gable ? R.range(5, 6) : R.range(7.5, 10)), into = gable ? R.range(8, 10) : R.range(4.6, 5.8), a = Math.max(1.5, (w - len) * R.range(.2, .8)), b = R.range(1, 2.6);
      if (!building(out, F, h, 'house', a, b, len, into, thatch(.8))) return;
      rear(out, h, F, b + into + 1.5, D, 'fisher');
    },
    // The landing: the strand or bank where boats are drawn up, a boathouse or two at its head, net racks along it.
    landing(out, h, F, R, D) {
      const { w } = F, dmid = F.depthAt(w / 2);
      for (let a = 3; a + 8 < w; a += R.range(9, 14)) building(out, F, h, 'boathouse', a, 1.5, R.range(5, 6.5), Math.min(dmid - 5, R.range(7, 9)), R() < .5 ? 'thatch' : 'shingle'), a += 4;
      out.yards.push([...h.ring].map(p => p.slice()));
      for (let a = 4; a + 3 < w; a += D.range(5, 8)) { const deep = F.depthAt(a), T = F.local(a), len = D.range(4.5, 6.5), wide = D.range(1.6, 2.1), b = deep - len - .8; if (b < 8) continue;
        out.boats.push([T(a - wide / 2, b + len * .15), T(a, b), T(a + wide / 2, b + len * .15), T(a + wide / 2, b + len), T(a - wide / 2, b + len)]); }
      for (let a = 2; a + 6 < w; a += 14) { const T = F.local(a + 3), b = Math.min(F.depthAt(a) - 3, 11); if (b > 6) out.racks.push([T(a, b), T(a + 6, b)]); }
    },
    // A craftsman's workshop on the street beside his house, a small yard behind.
    workshop(out, h, F, R, D, thatch) {
      const { w, d } = F, house = Math.min(w * .55, R.range(6.5, 8.5)), shop = Math.min(w - house - 3.5, R.range(4.5, 6.5));
      if (!building(out, F, h, 'house', 1.5, R.range(.8, 2), house, R.range(6, 7.5), thatch(.6))) return;
      if (shop > 3) building(out, F, h, 'workshop', house + 2.5, R.range(.8, 1.6), shop, R.range(5, 6.5), R() < .5 ? 'tile' : 'shingle');
      out.yards.push(rect(F, 1, 9, w - 2, Math.min(7, d - 10))); garden(out, F, h, 17, Math.min(d - 4, 17 + d * .3), D);
    },
    // A storehouse: one long range on the street, gable to the yard, with a cart yard behind.
    storehouse(out, h, F, R) {
      const { w, d } = F, len = Math.min(w - 3, R.range(14, 19));
      building(out, F, h, 'store', (w - len) / 2, R.range(1, 2), len, R.range(7.5, 9), R() < .6 ? 'tile' : 'stone');
      out.yards.push(rect(F, 1.2, 11.5, w - 2.4, Math.max(4, d - 14)));
    },
    // A guest house by the precinct's gate: a long range with a stable across its yard.
    guesthouse(out, h, F, R, D, thatch) {
      const { w, d } = F, len = Math.min(w - 4, R.range(17, 22));
      if (!building(out, F, h, 'guesthouse', (w - len) / 2, R.range(1, 2.5), len, R.range(7, 8), R() < .6 ? 'tile' : 'stone')) return;
      building(out, F, h, 'stable', 2, 19, Math.min(w - 4, R.range(12, 15)), 6, thatch(.7)); out.yards.push(rect(F, 1.2, 10, w - 2.4, 8));
      garden(out, F, h, 27, Math.min(d - 3, 37), D);
    },
    // A woodyard on its timber track at the edge of the village: the woodward's house, a saw shed over its pit, stacks.
    woodyard(out, h, F, R, D, thatch) {
      const { w, d } = F;
      building(out, F, h, 'house', 1.5, R.range(1.2, 2.5), R.range(8, 10), R.range(5.5, 6.5), thatch(.8));
      building(out, F, h, 'saw', w - 11, R.range(4, 8), R.range(8, 10), R.range(5, 6), 'shingle');
      out.yards.push(rect(F, 1.2, 10, w - 2.4, Math.max(6, d - 12)));
      for (let k = 0; k < 7; k++) { const T = F.local(D.range(3, w - 9)), a0 = D.range(3, w - 9), b0 = D.range(14, Math.max(15, d - 6)), len = D.range(5, 8), wide = D.range(1.6, 2.6), stack = [T(a0, b0), T(a0 + len, b0), T(a0 + len, b0 + wide), T(a0, b0 + wide)];
        if (inside(h.ring, stack)) out.stacks.push(stack); }
    },
    // A fold: the walled village pen, a herd's hut in one corner.
    fold(out, h, F, R) { building(out, F, h, 'shed', 1.5, 1.5, R.range(3.5, 4.5), R.range(3, 4), 'thatch'); },
    // A mine or quarry: the headframe or whim over the shaft, the ore yard, sheds and a smithy, spoil heaps on the far side.
    mine(out, h, F, R, D) {
      const { w, d } = F;
      out.yards.push(rect(F, 1, 1, w - 2, Math.max(6, d * .45)));
      building(out, F, h, 'headframe', w / 2 - 3, d * .3, 6, 6, 'shingle');
      building(out, F, h, 'shed', 2, 2, R.range(8, 11), R.range(5, 6), 'shingle'); building(out, F, h, 'forge', w - 9, 2, R.range(5.5, 7), R.range(5, 6), 'stone');
      for (let k = 0; k < 3; k++) { const c = F.at(D.range(w * .2, w * .8), D.range(d * .6, d * .85)), r = D.range(4, 7), pts = [];
        for (let m = 0; m < 9; m++) { const a = m * 2 * Math.PI / 9, q = r * D.range(.75, 1.15); pts.push([c[0] + Math.cos(a) * q, c[1] + Math.sin(a) * q * .8]); }
        if (inside(h.ring, pts)) out.spoil.push(pts); }
    },
    // A religious house: its church (nave, crossing tower, transepts and choir) east–west, the cloister and its ranges to the
    // south, a gatehouse on the street, a barn, gardens, an orchard and a fishpond.
    precinct(out, h, F, R, D) {
      const [cx, cy] = V.ringPoint(h.ring), scale = Math.min(1, Math.sqrt(Math.abs(GM.area(h.ring)) / 14000));
      const nave = 34 * scale, wide = 10 * scale, choir = 16 * scale, arm = 11 * scale, x0 = cx - (nave + wide + choir) / 2, y0 = cy - 14 * scale;
      const box = (role, x, y, a, b, roof = 'stone') => { const r = [[x, y], [x + a, y], [x + a, y + b], [x, y + b]]; if (!inside(h.ring, r)) return null; const long = a >= b;
        out.buildings.push({ holding: h.id, role, ring: r, ridge: role === 'tower' || role === 'cross' ? null : long ? [[x, y + b / 2], [x + a, y + b / 2]] : [[x + a / 2, y], [x + a / 2, y + b]], roof }); return r; };
      if (!box('church', x0, y0 - wide / 2, nave, wide)) return;
      box('tower', x0 + nave, y0 - wide / 2, wide, wide); box('transept', x0 + nave, y0 - wide / 2 - arm, wide, arm); box('transept', x0 + nave, y0 + wide / 2, wide, arm);
      box('chancel', x0 + nave + wide, y0 - wide * .4, choir, wide * .8);
      const cl = 24 * scale, gx = x0 + nave - cl - 2, gy = y0 + wide / 2 + 1;
      out.gardens.push([[gx + 5, gy + 5], [gx + cl - 5, gy + 5], [gx + cl - 5, gy + cl - 5], [gx + 5, gy + cl - 5]]);
      box('range', gx, gy + cl - 5, cl, 5, 'tile'); box('range', gx - 5, gy, 5, cl, 'tile'); box('range', gx + cl, gy + 5, 6, cl - 5, 'tile');
      building(out, F, h, 'gatehouse', F.w / 2 - 4, 1, 8, 6, 'stone');
      building(out, F, h, 'barn', 4, F.d - 16, R.range(22, 28), 9, 'thatch');
      garden(out, F, h, F.d * .72, F.d - 22, D);
      croftTrees(out, F, h, F.d * .55, F.d - 4, D, 12, true);
      const pc = F.at(F.w * .82, F.d * .62), pr = 7 * scale, pond = []; for (let m = 0; m < 10; m++) { const a = m * Math.PI / 5; pond.push([pc[0] + Math.cos(a) * pr * 1.6, pc[1] + Math.sin(a) * pr]); }
      if (inside(h.ring, pond) && !out.buildings.some(b => b.holding === h.id && b.ring.some(p => GM.pip(p[0], p[1], pond)))) out.ponds.push(pond);
    },
  };
  // A green's pond, or a market's cross and stalls, at the place's own point.
  function place(out, u, area, seed) {
    const [cx, cy] = V.ringPoint(area.outer), D = V.localRng(seed, 'fabric-detail', cx + 2, cy + 2), A = V.areaOf(area);
    if (u.use === 'green' && A > 9000) { const r = Math.min(14, Math.sqrt(A) * .07), pond = []; for (let m = 0; m < 10; m++) { const a = m * Math.PI / 5, q = r * D.range(.85, 1.1); pond.push([cx + Math.cos(a) * q * 1.3, cy + Math.sin(a) * q]); }
      if (pond.every(p => GM.pip(p[0], p[1], area.outer) && GM.distPoly(p[0], p[1], area.outer) > 4)) out.ponds.push(pond); }
    if (u.use === 'market') {
      out.buildings.push({ holding: null, role: 'cross', ring: [[cx - 1.2, cy - 1.2], [cx + 1.2, cy - 1.2], [cx + 1.2, cy + 1.2], [cx - 1.2, cy + 1.2]], ridge: null, roof: 'stone' });
      for (let k = 0; k < 8; k++) { const x = cx + D.range(-.4, .4) * Math.sqrt(A), y = cy + D.range(-.3, .3) * Math.sqrt(A), a = D.range(2.5, 4), b = D.range(2, 3), r = [[x, y], [x + a, y], [x + a, y + b], [x, y + b]];
        if (r.every(p => GM.pip(p[0], p[1], area.outer) && GM.distPoly(p[0], p[1], area.outer) > 2) && Math.hypot(x - cx, y - cy) > 5) out.buildings.push({ holding: null, role: 'stall', ring: r, ridge: null, roof: 'shingle' }); }
    }
  }
  // The ground behind the house or yard (owner refinement, Stage 3): not always a long tidy private garden. By the
  // holding's kind and how much ground it has left, drawn at the holding's own place: a patch garden, an orchard, a
  // paddock, rough backland, a short croft, a work yard (a fisher's net yard with its racks), or nothing at all.
  const REAR = { cottage: [['patch', .3], ['orchard', .15], ['croft', .15], ['rough', .2], ['yard', .1], ['none', .1]],
    compound: [['paddock', .35], ['orchard', .25], ['yard', .25], ['rough', .15]], strip: [['croft', .45], ['paddock', .25], ['orchard', .2], ['rough', .1]],
    fisher: [['work', .5], ['patch', .3], ['none', .2]] };
  function rear(out, h, F, b0, D, kind) {
    const rem = F.d - b0; if (rem < 4) return;
    let r = D(), choice = 'none'; for (const [c, p] of REAR[kind]) { if (r < p) { choice = c; break; } r -= p; }
    if (choice === 'croft' && rem < 18) choice = 'patch';
    const b1 = Math.min(F.d - 1.5, b0 + rem), full = (b) => rect(F, 1.2, b0, F.w - 2.4, b - b0);
    if (choice === 'patch') { const wide = F.w * D.range(.35, .75), a = D() < .5 ? 1.4 : F.w - 1.4 - wide, deep = Math.min(rem - 1.5, D.range(5, 11)), plot = rect(F, a, b0 + .5, wide, deep);
      if (inside(h.ring, plot)) { out.gardens.push(plot); for (let b = b0 + 1.5; b < b0 + deep - .5; b += D.range(1.9, 2.6)) out.beds.push(along(a + .5, a + wide - .5).map(x => F.at(x, b))); }
      if (rem - deep > 6 && D() < .5) out.rough.push(rect(F, 1.2, b0 + deep + 1, F.w - 2.4, rem - deep - 2.5)); }
    else if (choice === 'orchard') { const plot = full(b1); out.orchards.push(plot);
      for (let b = b0 + 3; b < b1 - 2; b += D.range(5.5, 7)) for (let a = 3; a < F.w - 2.5; a += D.range(5.5, 7)) { const p = F.at(a + D.range(-.6, .6), b); if (GM.pip(p[0], p[1], h.ring)) out.trees.push([p[0], p[1], D.range(1.6, 2.2)]); } }
    else if (choice === 'paddock') { out.crofts.push(full(b1)); if (rem > 14 && D() < .5) building(out, F, h, 'shed', D() < .5 ? 1.5 : F.w - 6, b1 - 5, 4.5, 3.5, 'thatch'); }
    else if (choice === 'rough') { out.rough.push(full(b1)); croftTrees(out, F, h, b0 + 2, b1 - 1, D, 2); }
    else if (choice === 'croft') { croft(out, h, F, b0); croftTrees(out, F, h, b0, b1 - 1, D, 3); }
    else if (choice === 'yard') out.yards.push(full(Math.min(b1, b0 + 12)));
    else if (choice === 'work') { const y1 = Math.min(b1, b0 + 10); out.yards.push(full(y1)); for (let y = b0 + 2; y < y1 - 1; y += 3) out.racks.push(along(2, F.w - 2).map(x => F.at(x, y))); }
  }
  // A kitchen garden: a plot behind the house with its beds across it.
  function garden(out, F, h, b0, b1, D) {
    if (b1 - b0 < 4 || F.w < 6) return;
    const plot = rect(F, 1.4, b0, F.w - 2.8, b1 - b0); if (!inside(h.ring, plot)) return;
    out.gardens.push(plot);
    const step = D.range(1.9, 2.6);
    for (let b = b0 + step / 2; b < b1 - .5; b += step) out.beds.push(along(1.9, F.w - 1.9).map(a => F.at(a, b)));
  }
  function croftTrees(out, F, h, b0, b1, D, most, rows) {
    if (b1 - b0 < 4) return;
    const count = rows ? most : Math.floor(D() * (most + 1));
    for (let k = 0; k < count; k++) {
      const p = rows ? F.at(3 + (F.w - 6) * ((k % 3) + .5) / 3, b0 + (b1 - b0) * (Math.floor(k / 3) + .5) / Math.ceil(count / 3)) : F.at(D.range(2.5, F.w - 2.5), D.range(b0, b1));
      if (GM.pip(p[0], p[1], h.ring)) out.trees.push([p[0], p[1], D.range(1.8, 2.8)]);
    }
  }
  // The parish church: nave, chancel to the east and tower to the west, standing east–west
  // in its walled churchyard wherever the frontage lies, with yews about it.
  function church(out, h, R, D) {
    out.walls.push([...h.ring, h.ring[0]].map(p => p.slice()));
    // Where the churchyard's own middle will not hold it (a yard cut by its neighbours), places along its street edge are tried.
    const F = frameOf(h), places = [V.ringPoint(h.ring), F.at(F.w / 2, F.depthAt(F.w / 2) / 2), F.at(F.w / 2, 18), F.at(F.w * .3, 20), F.at(F.w * .7, 20)];
    for (const [cx, cy] of places) for (const scale of [1, .85, .72]) {
      const nave = R.range(18, 23) * scale, wide = R.range(7.5, 8.8) * scale, chancel = R.range(7, 9) * scale, cw = wide * .74, tower = R.range(5.6, 6.6) * scale, total = tower + nave + chancel, x0 = cx - total / 2;
      const parts = [['tower', x0, cy - tower / 2, tower, tower], ['church', x0 + tower, cy - wide / 2, nave, wide], ['chancel', x0 + tower + nave, cy - cw / 2, chancel, cw]];
      const rings = parts.map(([, x, y, a, b]) => [[x, y], [x + a, y], [x + a, y + b], [x, y + b]]);
      if (!rings.every(r => r.every(p => GM.pip(p[0], p[1], h.ring) && GM.distPoly(p[0], p[1], h.ring) > 2.5))) continue;
      parts.forEach(([role], k) => { const r = rings[k], [a, b, c, d] = r, long = role !== 'tower'; out.buildings.push({ holding: h.id, role, ring: r, ridge: long ? [[(a[0] + d[0]) / 2, (a[1] + d[1]) / 2], [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2]] : null, roof: 'stone' }); });
      for (let k = 0; k < 4; k++) { const ang = D.range(0, 2 * Math.PI), r = D.range(total * .55, total * .9), p = [cx + Math.cos(ang) * r, cy + Math.sin(ang) * r * .7]; if (GM.pip(p[0], p[1], h.ring) && GM.distPoly(p[0], p[1], h.ring) > 2) out.trees.push([p[0], p[1], D.range(2.6, 3.6)]); }
      return;
    }
  }

  // Strips of an open-field furlong: dividing lines along its plough direction, at a strip
  // width drawn for the furlong, clipped to its outline (holes included).
  function strips(out, area, dir, seed) {
    const [cx, cy] = centroid(area.outer), D = V.localRng(seed, 'fabric-detail', cx, cy), width = D.range(9, 17), c = Math.cos(dir), s = Math.sin(dir);
    // Into the furlong's frame: x along the strips, y across them.
    const rings = [area.outer, ...area.holes].map(r => r.map(([x, y]) => [(x - cx) * c + (y - cy) * s, -(x - cx) * s + (y - cy) * c]));
    let lo = Infinity, hi = -Infinity; for (const r of rings) for (const p of r) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }
    const back = (x, y) => [cx + x * c - y * s, cy + x * s + y * c];
    out.fieldEdges.push([...area.outer,area.outer[0]]);
    for(let y=lo+1.5;y<hi-1;y+=2.6){
      const xs=[];for(const r of rings)for(let k=0,m=r.length-1;k<r.length;m=k++){const [ax,ay]=r[m],[bx,by]=r[k];if((ay>y)!==(by>y))xs.push(ax+(y-ay)*(bx-ax)/(by-ay));}xs.sort((a,b)=>a-b);
      for(let k=0;k+1<xs.length;k+=2)if(xs[k+1]-xs[k]>5)out.fieldFurrows.push([back(xs[k]+1.4,y),back(xs[k+1]-1.4,y)]);
    }
    for (let y = lo + width * D.range(.3, .9); y < hi - width * .3; y += width * D.range(.85, 1.15)) {
      const xs = [];
      for (const r of rings) for (let k = 0, m = r.length - 1; k < r.length; m = k++) { const [ax, ay] = r[m], [bx, by] = r[k]; if ((ay > y) !== (by > y)) xs.push(ax + (y - ay) * (bx - ax) / (by - ay)); }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) if (xs[k + 1] - xs[k] > 6) out.strips.push([back(xs[k] + 1.2, y), back(xs[k + 1] - 1.2, y)]);
    }
  }
  function scatter(out, area, seed, density, most = 40, size = [2.6, 4]) {
    const [cx, cy] = centroid(area.outer), D = V.localRng(seed, 'fabric-detail', cx + 1, cy + 1), count = Math.min(most, Math.floor(V.areaOf(area) * density));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of area.outer) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    for (let k = 0, tries = 0; k < count && tries < count * 6; tries++) {
      const p = [D.range(x0, x1), D.range(y0, y1)];
      if (GM.pip(p[0], p[1], area.outer) && !area.holes.some(h => GM.pip(p[0], p[1], h)) && GM.distPoly(p[0], p[1], area.outer) > 4) { out.trees.push([p[0], p[1], D.range(size[0], size[1])]); k++; }
    }
  }
})();
