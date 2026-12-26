/* eslint-disable */
// Village refinement and the stored structure: field tracks trimmed back to the last land
// they serve (a track that serves none is dropped), the planar route graph read into stored
// sections and nodes, every holding bound to the section it fronts, and stable IDs for the
// units a later local edit would start from. Draws from `refine` only where it must choose.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab, GM = C.geom;
  (V.initialisers = V.initialisers || {})['refine'] = initialise;

  V.trimTracks = function (P, land) {
    const { site } = P, { label, codes } = land, reach = 10;
    const served = (x, y) => { for (let dy = -reach; dy <= reach; dy += site.c) for (let dx = -reach; dx <= reach; dx += site.c) { const i = site.at(x + dx, y + dy); if (i >= 0 && label[i] && label[i] !== codes.WOOD) return true; } return false; };
    let changed = false;
    P.routes = P.routes.filter(r => {
      if (r.class !== 'track') return true;
      // Only a dangling end is trimmed: a way joined to others at both ends is kept whole, and one joined
      // only at its end (a back lane meeting its street beyond the row) is trimmed from its start.
      const attached = (p) => P.routes.some(o => o !== r && V.line(o.points).nearest(p[0], p[1]).d < 1.5), head = attached(r.points[0]), tail = attached(r.points[r.points.length - 1]);
      if (head && tail) return true;
      if (tail) r.points.reverse();
      const L = V.line(r.points), fronted = P.holdings.filter(h => h.front?.route === r).map(h => Math.max(L.nearest(...h.ring[0]).s, L.nearest(...h.ring[h.frontage - 1]).s) + 6);
      for (const o of P.routes) if (o !== r) for (const e of [o.points[0], o.points[o.points.length - 1]]) { const q = L.nearest(e[0], e[1]); if (q.d < 1.5) fronted.push(q.s + 2); }
      let cut = fronted.length ? Math.max(...fronted) : 0;
      for (let s = L.length; s > cut; s -= 5) { const p = L.at(s); if (served(p.x, p.y)) { cut = Math.min(L.length, s + 5); break; } }
      if (cut < 25 && !fronted.length) { changed = true; return false; }
      if (cut < L.length - 1) { const end = L.at(cut); r.points = [...r.points.filter((_, k) => L.cum[k] < cut - .5), [end.x, end.y]]; changed = true; }
      return true;
    });
    if (!changed) return;
    // Corridors again from the routes that remain; what a track gave up returns to the land.
    const before = [];
    for (let i = 0; i < site.n; i++) if (P.occ[i] === V.ROUTE) { before.push(i); P.occ[i] = 0; P.owner[i] = 0; }
    for (const r of P.routes) V.markCorridor(site, P.occ, P.owner, r, r.seq);
    V.healLand(P, land, before.filter(i => P.occ[i] === 0));
  };

  // Which stored section a holding fronts: the nearest section of the route it was laid out
  // along, within its verge; where that route shares its ground with another, the nearest.
  function frontOf(h, sections) {
    // A shared site's gate can be at one end of a broad frontage. Bind its actual
    // entry, not a frontage midpoint across a graph junction on another section.
    const m = h.site?.access?.[0]?.[0] ?? V.frontMid(h), seq = h.front?.route?.seq, nearest = (list) => { let best = null;
      for (const s of list) { const d = V.line(s.points).nearest(m[0], m[1]).d - V.halfWidth(s); if (d <= 6.5 && (!best || d < best.d)) best = { d, id: s.id }; } return best?.id ?? null; };
    return nearest(sections.filter(s => s.plans?.has(seq))) ?? nearest(sections);
  }
  // Where a section passes water: an inherited road over Region water is that road's own
  // crossing; any other route over a local stream is a ford.
  // Exactly, with the router's own water test: Region water or standing water first, then local streams.
  function crossingOf(site, s) {
    for (let k = 0; k + 1 < s.points.length; k++) if (!V.waterClear(site.F, s.points[k], s.points[k + 1], false, 0)) return 'inherited';
    for (let k = 0; k + 1 < s.points.length; k++) if (!V.waterClear(site.F, s.points[k], s.points[k + 1], true, 0)) return 'ford';
    return null;
  }
  function crossingOfRaster(site, s) {
    let river = false, local = false;
    for (let k = 0; k + 1 < s.points.length; k++) { const [a, b] = [s.points[k], s.points[k + 1]], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let t = 0; t <= len; t += 2) { const i = site.at(a[0] + (b[0] - a[0]) * t / (len || 1), a[1] + (b[1] - a[1]) * t / (len || 1)); if (i < 0) continue; if (site.river[i]) river = true; else if (site.G.water[i]) local = true; } }
    return river ? 'inherited' : local ? 'ford' : null;
  }

  V.structureOf = function (P, units) {
    const { site } = P, graph = V.routeGraph(P.routes, site.F), sections = graph.sections;
    for (const s of sections) { const crossing = crossingOf(site, s); if (crossing) s.crossing = crossing; }
    // A street or lane that ends with no holding on it is a way out to the land: a track.
    const ends = new Set(graph.nodes.filter(nd => nd.role === 'end').map(nd => nd.id)), fronted = new Set(P.holdings.map(h => frontOf(h, sections)));
    for (const s of sections) if ((s.class === 'lane' || s.class === 'street') && (ends.has(s.a) || ends.has(s.b)) && !fronted.has(s.id)) s.class = 'track';
    // Clusters: the nucleus, then each hamlet that holds a holding (in hamlet order), then each outlying farmstead.
    let holdingCount = 0, siteCount = 0;
    const identities = P.holdings.map(h => h.site ? 'va-' + (++siteCount) : 'vh-' + (++holdingCount));
    const hid = k => identities[k], clusters = [{ id: 'vc-1', kind: 'nucleus', centre: [P.core.x, P.core.y], holdings: [], sites: [] }], byPlan = new Map([['nucleus', 'vc-1']]);
    for (const hm of P.hamlets ?? []) if (P.holdings.some(h => h.cluster === hm.id)) { const id = 'vc-' + (clusters.length + 1); byPlan.set(hm.id, id); clusters.push({ id, kind: 'hamlet', centre: hm.centre.slice(), holdings: [], sites: [] }); }
    const occupants = P.holdings.map((h, k) => {
      let cluster = byPlan.get(h.cluster) ?? 'vc-1';
      if (h.cluster === 'outlying') { cluster = 'vc-' + (clusters.length + 1); clusters.push({ id: cluster, kind: 'farmstead', centre: V.ringPoint(h.ring), holdings: [], sites: [] }); }
      clusters.find(c => c.id === cluster)[h.site ? 'sites' : 'holdings'].push(hid(k));
      return { id: hid(k), kind: h.kind, cluster, households: h.households, front: frontOf(h, sections), frontage: h.frontage, ring: h.ring.map(p => p.slice()),
        ...(h.site ? { buildings: h.site.buildings, access: h.site.access, court: h.site.court } : {}) };
    });
    const holdings = occupants.filter((h, k) => !P.holdings[k].site), sites = occupants.filter((h, k) => P.holdings[k].site);
    const members = (id) => occupants.map((h, k) => h.cluster === id ? k : -1).filter(k => k >= 0);
    for (const c of clusters) c.outline = c.kind === 'farmstead' ? [{ outer: holdings.find(h => h.id === c.holdings[0]).ring.map(p => p.slice()), holes: [] }]
      : V.clusterOutline(site, P.occ, P.holdings, members(c.id), c.kind === 'nucleus');
    const landUse = units.map((u, k) => ({ id: 'vl-' + (k + 1), ...u }));
    const landmarks = [], mark = (kind, extra) => landmarks.push({ id: 'vk-' + (landmarks.length + 1), kind, ...extra });
    const centre = V.ringPoint;
    for (const kind of ['church', 'chapel', 'manor', 'mill', 'precinct', 'landing', 'mine']) P.holdings.forEach((h, k) => { if (h.kind === kind) mark(kind, { holding: hid(k), point: centre(h.ring) }); });
    for (const u of landUse) if (u.use === 'green' || u.use === 'market') mark(u.use, { landUse: u.id, point: V.ringPoint(u.areas[0].outer) });
    // Bridgeheads: where an inherited road crosses Region water, the crossing is a landmark of its section (no village way
    // invents another). Fords of local streams stay section flags.
    for (const s of sections) if (s.crossing === 'inherited') for (let k = 0; k + 1 < s.points.length; k++) if (!V.waterClear(site.F, s.points[k], s.points[k + 1], false, 0)) {
      mark('bridge', { route: s.id, point: [(s.points[k][0] + s.points[k + 1][0]) / 2, (s.points[k][1] + s.points[k + 1][1]) / 2] }); break; }
    const structure={ clusters, holdings, sites, nodes: graph.nodes, routes: sections, landUse, landmarks };
    if(P.palisade)structure.palisade={ring:P.palisade.ring,members:P.palisade.members.map(hid),gates:V.palisadeGates(P.palisade.ring,sections)};
    return { structure, graph };
  };

  // In how many unconnected parts the planned ways lie, read from the same planar graph the structure is stored from.
  function networkParts(P){const g=V.routeGraph(P.routes,P.site.F),up=new Map(g.nodes.map(n=>[n.id,n.id])),find=k=>{while(up.get(k)!==k)k=up.get(k);return k;};for(const s of g.sections)up.set(find(s.a),find(s.b));return new Set(g.nodes.map(n=>find(n.id))).size;}
  // Take up the stretches of way outside the line that only led back to it. What is left of each way stays; the network is
  // read again after every one, and a stretch it turns out to need is put back.
  function dropSpare(P,spare,ring){
    const parts=()=>networkParts(P);let changed=false;
    for(const {points} of spare){
      const before=P.routes.slice(),count=parts(),D=V.line(points),next=[];
      for(const r of before){
        const L=V.line(r.points);if(r.class==='road'&&!r.approach){next.push(r);continue;}
        // Where this way runs on the stretch, by arc length.
        let from=Infinity,to=-Infinity;for(let s=0;s<=D.length;s+=1.5){const p=D.at(s),q=L.nearest(p.x,p.y);if(q.d<.3){from=Math.min(from,q.s);to=Math.max(to,q.s);}}
        if(to-from<6){next.push(r);continue;}
        const piece=(a,b)=>{const p=L.at(a),q=L.at(b);return [[p.x,p.y],...r.points.filter((_,k)=>L.cum[k]>a+.05&&L.cum[k]<b-.05),[q.x,q.y]];};
        let kept=false;for(const [a,b] of [[0,from],[to,L.length]])if(b-a>12){next.push(kept?{...r,seq:++P.seq,points:piece(a,b)}:Object.assign(Object.create(Object.getPrototypeOf(r)),r,{points:piece(a,b)}));kept=true;}
      }
      P.routes=next;if(parts()>count){P.routes=before;continue;}
      changed=true;const live=new Map(next.map(r=>[r.seq,r]));
      for(const h of P.holdings)if(h.front&&!next.includes(h.front.route))h.front={...h.front,route:live.get(h.front.route.seq)??h.front.route};
      P.fronts=P.fronts.filter(f=>next.includes(f.route));
      // What is left of the way inside ends a few steps past the last home or junction on it.
      for(const r of next){if(before.includes(r)||r.class==='road')continue;
        for(const atStart of [true,false]){const pts=atStart?r.points.slice().reverse():r.points,end=pts.at(-1),L=V.line(pts);if(Math.min(D.nearest(...end).d,GM.distPoly(...end,ring))>14||next.some(o=>o!==r&&V.line(o.points).nearest(...end).d<1.5))continue;
          let last=0;for(const h of P.holdings)if(h.front?.route===r)for(const p of h.ring.slice(0,h.frontage))last=Math.max(last,L.nearest(...p).s);for(const o of next)if(o!==r)for(const p of [o.points[0],o.points.at(-1)]){const q=L.nearest(...p);if(q.d<1.5)last=Math.max(last,q.s);}
          if(last<8||L.length-last<20)continue;const cut=L.at(last+7),kept=[...pts.filter((_,k)=>L.cum[k]<last+6.5),[cut.x,cut.y]],whole=r.points;r.points=atStart?kept.reverse():kept;if(parts()>count)r.points=whole;}
      }
    }
    if(!changed)return;
    for(let i=0;i<P.site.n;i++)if(P.occ[i]===V.ROUTE){P.occ[i]=0;P.owner[i]=0;}
    for(const r of P.routes)V.markCorridor(P.site,P.occ,P.owner,r,r.seq);if(P.router)P.router.stale=true;
  }
  // A street or lane that only pokes through the line, serving nobody beyond it, ends inside instead of asking for a gate.
  function trimStubs(P,ring){
    let changed=false;
    for(const r of P.routes){
      if(r.class!=='lane'&&r.class!=='street')continue;
      for(const atStart of [true,false]){
        const points=atStart?r.points.slice().reverse():r.points,end=points.at(-1),L=V.line(points);
        if(GM.pip(...end,ring)||P.routes.some(o=>o!==r&&V.line(o.points).nearest(...end).d<1.5))continue;
        let last=-1;for(let j=0;j+1<points.length;j++)for(let k=0;k<ring.length;k++){const h=GM.segInt(...points[j],...points[j+1],...ring[k],...ring[(k+1)%ring.length]);if(h)last=Math.max(last,L.cum[j]+h.t*(L.cum[j+1]-L.cum[j]));}
        if(last<40||L.length-last>75)continue;const keep=last-9;
        const served=P.holdings.some(h=>h.front?.route===r&&h.ring.slice(0,h.frontage).some(p=>L.nearest(...p).s>keep-2)),joined=P.routes.some(o=>o!==r&&[o.points[0],o.points.at(-1)].some(p=>{const q=L.nearest(...p);return q.d<1.5&&q.s>keep-2;}));
        if(served||joined)continue;
        const cut=L.at(keep),next=[...points.filter((_,k)=>L.cum[k]<keep-.5),[cut.x,cut.y]],whole=r.points,count=networkParts(P);r.points=atStart?next.reverse():next;
        // A way that only crosses it, with no end on it, needs it too.
        if(networkParts(P)>count){r.points=whole;continue;}changed=true;
      }
    }
    if(!changed)return;
    for(let i=0;i<P.site.n;i++)if(P.occ[i]===V.ROUTE){P.occ[i]=0;P.owner[i]=0;}
    for(const r of P.routes)V.markCorridor(P.site,P.occ,P.owner,r,r.seq);if(P.router)P.router.stale=true;
  }
  // An enclosure of the inhabited core, planned before the countryside. The line follows a convex envelope of the homes it
  // protects at a short, even distance, rounded as a whole: no per-building tracing. It takes in the whole nucleus where
  // one line can; an open village, one of many satellites, or a nucleus strung out along its roads is enclosed at its
  // core only, and the homes beyond stay outside. The wall reserves ground; road openings bind to the FINAL graph sections.
  // Returns the households that gave up their ground to it and need homes outside.
  V.reservePalisade=function(P){
    if(P.composition.palisade!=='timber')return 0;
    const {composition:Q,site,demand}=P,F=site.F,centre=[P.core.x,P.core.y],away=h=>Math.hypot(...V.ringPoint(h.ring).map((v,k)=>v-centre[k])),homes=list=>list.reduce((n,h)=>n+h.households,0);
    const nucleus=P.holdings.filter(h=>h.cluster==='nucleus').map(h=>({h,d:away(h)})).sort((a,b)=>a.d-b.d),inner=homes(nucleus.map(n=>n.h)),total=homes(P.holdings);
    if(!inner){P.notes.push('Palisade omitted: no homes stand together at the core.');return 0;}
    const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    const half=ps=>{const out=[];for(const p of ps){while(out.length>1&&cross(out.at(-2),out.at(-1),p)<=0)out.pop();out.push(p);}return out;};
    const hull=points=>{const ps=points.slice().sort((a,b)=>a[0]-b[0]||a[1]-b[1]);return [...half(ps).slice(0,-1),...half(ps.slice().reverse()).slice(0,-1)];};
    // Enough of the village to be its enclosure: most of its people, or at least a third of those who live at its core.
    const enough=list=>{const n=homes(list);return n>=total*.55||n>=inner*.34;};
    const coreOnly=Q.compactness==='open'||Q.dispersion==='many'||Q.core==='dense',shares=coreOnly?[.8,.68,.9,.57,1]:[1,.88,.76,.64,.54];
    const plain=new Set(['cottage','farmstead','fisher','frontage','row','court']),graph=V.routeGraph(P.routes,F),places=(P.places??[]).map(p=>[...p.ring,...(p.lane?.points??[])]);
    const ringLength=ring=>ring.reduce((s,p,k)=>{const q=ring[(k+1)%ring.length];return s+Math.hypot(q[0]-p[0],q[1]-p[1]);},0);
    // What the line does to the ways: every opening, and every stretch that leaves by one opening only to return by another
    // nearby. The part of the network outside is walked from each opening; a short way round is a detour, not a road out.
    const waysOf=ring=>{
      const gates=[],detours=[],pieces=[],links=new Map(),link=(a,b,points,section)=>{const length=V.line(points).length;for(const [u,v,q] of [[a,b,points],[b,a,points.slice().reverse()]]){if(!links.has(u))links.set(u,[]);links.get(u).push({to:v,length,points:q,section});}};
      const most=Math.min(340,110+ringLength(ring)*.2);
      for(const s of graph.sections){
        const cuts=[];let at=0;
        for(let j=0;j+1<s.points.length;j++){const a=s.points[j],b=s.points[j+1],len=Math.hypot(b[0]-a[0],b[1]-a[1]);
          for(let k=0;k<ring.length;k++){const h=GM.segInt(...a,...b,...ring[k],...ring[(k+1)%ring.length]);if(h)cuts.push({s:at+h.t*len,p:[a[0]+(b[0]-a[0])*h.t,a[1]+(b[1]-a[1])*h.t]});}at+=len;}
        if(!cuts.length&&!GM.pip(...s.points[0],ring)&&s.points.every((p,k)=>!k||Math.min(GM.distPoly(...p,ring),GM.distPoly(...s.points[k-1],ring))>most))continue;
        cuts.sort((x,y)=>x.s-y.s);const L=V.line(s.points),stops=[{s:0,id:s.a,p:s.points[0]},...cuts.map(c=>{gates.push(c.p);return {...c,id:'g'+(gates.length-1)};}),{s:L.length,id:s.b,p:s.points.at(-1)}];
        for(let k=0;k+1<stops.length;k++){const u=stops[k],v=stops[k+1];if(v.s-u.s<.05)continue;const m=L.at((u.s+v.s)/2);pieces.push([u.id,v.id]);if(GM.pip(m.x,m.y,ring))continue;
          link(u.id,v.id,[u.p,...s.points.filter((_,n)=>L.cum[n]>u.s+.01&&L.cum[n]<v.s-.01),v.p],s);}
      }
      gates.forEach((_,g)=>{const from='g'+g,seen=new Map([[from,{d:0,points:[]}]]),heap=new C.Heap();heap.push(0,from);
        while(heap.size){const id=heap.pop(),d=heap.key,here=seen.get(id);if(d>here.d+1e-9||d>most)continue;if(id!==from&&id[0]==='g'){if(+id.slice(1)>g)detours.push({points:here.points,steps:here.steps,key:g+':'+id});continue;}
          for(const e of links.get(id)??[]){const next=d+e.length;if(next<=most&&next<(seen.get(e.to)?.d??Infinity)){seen.set(e.to,{d:next,points:[...here.points,...e.points],steps:[...(here.steps??[]),{from:id,...e}]});heap.push(next,e.to);}}}
      });
      // The part of a detour that can go: from one of its openings to the first place anything else needs it, where it is a
      // village way no home stands on. The rest of the network keeps every place it served, by the other opening.
      const spare=d=>{let found=null;for(const steps of [d.steps,d.steps.slice().reverse().map(e=>({...e,from:e.to,to:e.from,points:e.points.slice().reverse()}))]){
        const arm=[];for(const e of steps){if(e.section.class==='road'&&!e.section.local||e.section.class==='track'&&arm.length||e.section.crossing||P.holdings.some(h=>onWay(h,e.points)))break;arm.push(e);if(e.to[0]==='g'||(links.get(e.to)?.length??0)>2)break;}
        const last=arm.at(-1);if(!last||last.to[0]!=='g'&&(links.get(last.to)?.length??0)<=2)continue;
        // Both ends must still reach each other without it; a lane whose only way in runs outside keeps it.
        const gone=new Set(arm.flatMap(e=>[e.from+'|'+e.to,e.to+'|'+e.from])),up=new Map(),find=k=>{if(!up.has(k))up.set(k,k);while(up.get(k)!==k)k=up.get(k);return k;};for(const [u,v] of pieces)if(!gone.has(u+'|'+v))up.set(find(u),find(v));if(find(arm[0].from)!==find(last.to))continue;const points=arm.flatMap((e,k)=>k?e.points.slice(1):e.points),length=V.line(points).length;if(!found||length>found.length)found={points,length};}
        return found;};
      return {gates,detours,spare};
    };
    const onWay=(h,points)=>{const m=h.site?.access?.[0]?.[0]??V.frontMid(h);return V.line(points).nearest(...m).d<7;};
    // A short water fence closes a gap; a wall standing in the river along a whole side is taken only if nothing else fits.
    const wading=ring=>{let wet=0;ring.forEach((p,k)=>{const q=ring[(k+1)%ring.length],len=Math.hypot(q[0]-p[0],q[1]-p[1]);for(let s=0;s<len;s+=4){const i=site.at(p[0]+(q[0]-p[0])*s/len,p[1]+(q[1]-p[1])*s/len);if(i>=0&&(site.river[i]||site.G.water[i]))wet+=4;}});return wet;};
    // With `clearing`, the few ordinary homes that stand on the line are taken down for it instead of stopping it.
    const attempt=(members,setback,clearing=false)=>{
      // Homes straddling the line join the enclosure while they lie near it; the line never chases every home down every road.
      const limit=Math.max(...members.map(h=>away(h)))*1.25+30,kept=[],taken=new Set();let first=0;
      const round=(p,r)=>Array.from({length:16},(_,k)=>[p[0]+Math.cos(k*Math.PI/8)*r,p[1]+Math.sin(k*Math.PI/8)*r]);
      const include=(points,r)=>{for(const p of points)kept.push(...round(p,r));};
      for(let pass=0;pass<14;pass++){
        const outline=hull(members.flatMap(h=>h.ring));if(outline.length<3)return null;
        const cloud=[...outline.flatMap(p=>round(p,setback)),...kept];
        const ring=V.simplifyWay(GM.chaikin(hull(cloud),2,true),.5).map(p=>p.map(x=>Math.round(x*1000)/1000)),area=Math.abs(GM.area(ring));first||=area;
        if(ring.length>128||!V.simpleRing(ring)||ring.some(p=>p[0]<8||p[1]<8||p[0]>F.W-8||p[1]>F.H-8))return null;
        const touched=P.holdings.filter(h=>ring.some((p,k)=>!V.segmentClear(p,ring[(k+1)%ring.length],h.ring,3)));
        const near=h=>clearing&&!members.includes(h)&&plain.has(h.kind)&&h!==P.mine?.h,gone=clearing?P.holdings.filter(h=>near(h)&&(touched.includes(h)||GM.pip(...V.ringPoint(h.ring),ring)&&h.ring.some(p=>GM.distPoly(...p,ring)<16.2))):[];
        if(clearing&&touched.length&&touched.every(near)){if(homes(gone)>Math.max(3,total*.18))return null;}
        // An inn, mill or church at the edge is worth a longer reach than one more cottage.
        else if(touched.length){const rest=touched.filter(h=>!near(h));if(rest.some(h=>members.includes(h)||h.cluster!=='nucleus'||away(h)>limit+(plain.has(h.kind)?0:75)))return null;members.push(...rest);continue;}
        // Homes the line already takes in belong to it, wherever they were founded.
        const within=P.holdings.filter(h=>!members.includes(h)&&!gone.includes(h)&&h.cluster==='nucleus'&&GM.pip(...V.ringPoint(h.ring),ring));if(within.length){members.push(...within);continue;}
        if(members.some(h=>h.ring.some(p=>!GM.pip(...p,ring)||GM.distPoly(...p,ring)<16)))return null;
        // A green or market place, with the lane round it, lies wholly inside or wholly outside.
        const cut=places.findIndex((points,k)=>!taken.has(k)&&points.some(p=>GM.pip(...p,ring))&&points.some(p=>!GM.pip(...p,ring)||GM.distPoly(...p,ring)<6));
        if(cut>=0){taken.add(cut);include(places[cut],9);continue;}
        // A way that slips out and back in is taken inside, while that adds little ground.
        const ways=waysOf(ring),near2=area<first*1.5&&pass<11?ways.detours.find(d=>{const id='d'+d.points[0].map(Math.round)+d.points.at(-1).map(Math.round),deep=Math.max(...d.points.map(p=>GM.distPoly(...p,ring)));if(taken.has(id)||deep>(ways.spare(d)?26:62))return false;taken.add(id);return true;}):null;
        if(near2){include(near2.points,15);continue;}
        const spare=ways.detours.map(ways.spare);
        // The physical cliff/ice mask owns unsafe ground. A semantic hillside gradient is not another exclusion. Timber can
        // span channels and wet ground; standing water and actual hard exclusions remain forbidden.
        if(ring.some((p,k)=>{const q=ring[(k+1)%ring.length],len=Math.hypot(q[0]-p[0],q[1]-p[1]);if(!V.waterClear({...F,channels:[],watercourses:[]},p,q,true,.3))return true;for(let s=0;s<=len;s+=3){const i=site.at(p[0]+(q[0]-p[0])*s/(len||1),p[1]+(q[1]-p[1])*s/(len||1));if(i<0||site.G.standing[i]||site.G.hard[i])return true;}return false;}))return null;
        const openings=V.palisadeGates(ring,P.routes);if(openings.some(g=>g.width>30))return null;
        // Openings that crowd together leave a scrap of wall between them.
        let crowded=0;for(let i=0;i<openings.length;i++)for(let j=i+1;j<openings.length;j++)if(Math.hypot(openings[i].point[0]-openings[j].point[0],openings[i].point[1]-openings[j].point[1])<(openings[i].width+openings[j].width)/2+9)crowded++;
        // Ground enclosed for each piece of ground lived on: a wall round fields and distant rows is no village wall.
        const lived=members.reduce((s,h)=>s+Math.abs(GM.area(h.ring)),0)+[...taken].reduce((s,k)=>s+(typeof k==='number'?Math.abs(GM.area(P.places[k].ring)):0),0),loose=Math.max(0,area/lived-2.4);
        return {ring,members,gone,spare:spare.filter(Boolean),cost:spare.reduce((s,d)=>s+(d?3:22),0)+crowded*12+openings.length*1.5+openings.reduce((s,g)=>s+Math.max(0,g.width-9),0)*.7+wading(ring)*.15+loose*15+homes(gone)/total*90+(cut>=0?20:0)};
      }
      return null;
    };
    // The best of the bounded choices, not the first that fits: the whole core close to its homes is preferred, and a line
    // that cuts across roads, crowds its gates or stands in water has to be worth it.
    let best=null;
    const weigh=(list,first)=>{for(const clearing of [false,true]){
      list.forEach((share,k)=>(clearing?[21,18,26,32]:[22,18,26,32,40,54]).forEach((setback,step)=>{
        const rank=(first+k)*3+step*1.2+(clearing?6:0);if(best&&best.cost<=rank)return;
        let n=0;const members=[];for(const {h} of nucleus){if(n>=inner*share-1e-9&&members.length)break;members.push(h);n+=h.households;}
        if(!enough(members))return;
        const made=attempt(members,setback,clearing);if(!made)return;made.cost+=rank;if(!best||made.cost<best.cost-1e-9)best=made;
      }));
      if(best&&best.cost<20)break;
    }};
    weigh(shares,0);
    // A village strung out along its roads has no one line round most of its homes that is not mostly fields. Its centre has.
    if(!best||best.cost>34)weigh([.47,.38],shares.length);
    if(best){
      const made=best;
      const moved=homes(made.gone);
      if(made.gone.length){
        // Take the cleared homes out of the shared plan: the list every phase holds, then the ground each of them held.
        const at=new Map(P.holdings.map((h,k)=>[k+1,h])),kept=P.holdings.filter(h=>!made.gone.includes(h)),index=new Map(kept.map((h,k)=>[h,k+1]));
        for(let i=0;i<site.n;i++)if(P.occ[i]>0)P.occ[i]=index.get(at.get(P.occ[i]))??0;
        P.holdings.splice(0,P.holdings.length,...kept);for(const f of P.fronts)for(const side of f.sides)f.rows[side]=[];if(P.router)P.router.stale=true;
      }
      P.palisade={ring:made.ring,members:made.members.map(h=>P.holdings.indexOf(h))};
      dropSpare(P,made.spare,made.ring);trimStubs(P,made.ring);
      const outside=total-homes(made.members);if(outside>0)P.notes.push(`The palisade encloses the core and ${homes(made.members)} of ${total} households; the others live outside it.`);
      for(let k=0;k<made.ring.length;k++)V.cellsNearSegment(site.G,...made.ring[k],...made.ring[(k+1)%made.ring.length],8.5,(i)=>{if(P.occ[i]===0)P.occ[i]=V.RESERVED;});
      return moved;
    }
    P.notes.push('Palisade omitted: no enclosing line keeps clearance from the homes, the frame and unsafe terrain.');
    return 0;
  };
  V.palisadeGates=function(ring,routes){
    const gates=[];
    for(const route of routes)for(let j=0;j+1<route.points.length;j++)for(let k=0;k<ring.length;k++){
      const a=route.points[j],b=route.points[j+1],p=ring[k],q=ring[(k+1)%ring.length],hit=GM.segInt(...a,...b,...p,...q);if(!hit)continue;
      const point=[a[0]+(b[0]-a[0])*hit.t,a[1]+(b[1]-a[1])*hit.t].map(v=>Math.round(v*1000)/1000);
      if(gates.some(g=>g.route===(route.id??String(route.seq))&&Math.hypot(g.point[0]-point[0],g.point[1]-point[1])<.05))continue;
      const sine=Math.abs((b[0]-a[0])*(q[1]-p[1])-(b[1]-a[1])*(q[0]-p[0]))/(Math.hypot(b[0]-a[0],b[1]-a[1])*Math.hypot(q[0]-p[0],q[1]-p[1])||1);
      gates.push({route:route.id??String(route.seq),point,width:Math.ceil((V.halfWidth(route)*2+3)/Math.max(.05,sine)*1000)/1000});
    }return gates;
  };
})();
