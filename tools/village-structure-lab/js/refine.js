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
    for (const kind of ['church', 'manor', 'mill', 'precinct', 'landing', 'mine']) P.holdings.forEach((h, k) => { if (h.kind === kind) mark(kind, { holding: hid(k), point: centre(h.ring) }); });
    for (const u of landUse) if (u.use === 'green' || u.use === 'market') mark(u.use, { landUse: u.id, point: V.ringPoint(u.areas[0].outer) });
    // Bridgeheads: where an inherited road crosses Region water, the crossing is a landmark of its section (no village way
    // invents another). Fords of local streams stay section flags.
    for (const s of sections) if (s.crossing === 'inherited') for (let k = 0; k + 1 < s.points.length; k++) if (!V.waterClear(site.F, s.points[k], s.points[k + 1], false, 0)) {
      mark('bridge', { route: s.id, point: [(s.points[k][0] + s.points[k + 1][0]) / 2, (s.points[k][1] + s.points[k + 1][1]) / 2] }); break; }
    const structure={ clusters, holdings, sites, nodes: graph.nodes, routes: sections, landUse, landmarks };
    if(P.palisade)structure.palisade={ring:P.palisade.ring,members:P.palisade.members.map(hid),gates:V.palisadeGates(P.palisade.ring,sections)};
    return { structure, graph };
  };

  // A broad enclosure of the inhabited core, planned before the countryside.
  // Offset a convex envelope, then round its corners: no per-building tracing.
  // The wall reserves ground; road openings bind to the FINAL graph sections.
  V.reservePalisade=function(P){
    if(P.composition.palisade!=='timber')return;
    const dense=P.composition.core==='dense',centre=[P.core.x,P.core.y],reach=P.demand.coreRadius*1.05,F=P.site.F;
    const core=P.holdings.filter(h=>h.cluster==='nucleus'&&(!dense||Math.hypot(...V.ringPoint(h.ring).map((v,k)=>v-centre[k]))<=reach));
    const housed=core.reduce((n,h)=>n+h.households,0),total=P.holdings.reduce((n,h)=>n+h.households,0),omit=reason=>P.notes.push('Palisade omitted: '+reason);
    if(P.composition.compactness==='open'||P.composition.dispersion==='many'||housed<total*.55||!housed)return omit('the inhabited core is too open or dispersed for one enclosure.');
    const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    const half=ps=>{const out=[];for(const p of ps){while(out.length>1&&cross(out.at(-2),out.at(-1),p)<=0)out.pop();out.push(p);}return out;};
    const hull=points=>{const ps=points.slice().sort((a,b)=>a[0]-b[0]||a[1]-b[1]);return [...half(ps).slice(0,-1),...half(ps.slice().reverse()).slice(0,-1)];};
    for(const setback of [80,60,42,32,24]){
      const members=core.slice();
      // A bounded occupied-ground closure can include a neighbour straddling
      // the broad envelope. It never traces individual building perimeters or
      // extends the core down every approach to capture all peripheral homes.
      for(let pass=0;pass<(dense?5:1);pass++){
        const outline=hull(members.flatMap(h=>h.ring));if(outline.length<3)break;
        const cloud=outline.flatMap(p=>Array.from({length:16},(_,k)=>[p[0]+Math.cos(k*Math.PI/8)*setback,p[1]+Math.sin(k*Math.PI/8)*setback]));
        const ring=V.simplifyWay(GM.chaikin(hull(cloud),1,true),.6).map(p=>p.map(x=>Math.round(x*1000)/1000));
        if(ring.length>128||!V.simpleRing(ring)||ring.some(p=>p[0]<8||p[1]<8||p[0]>F.W-8||p[1]>F.H-8))break;
        const touched=P.holdings.filter(h=>ring.some((p,k)=>!V.segmentClear(p,ring[(k+1)%ring.length],h.ring,3)));
        if(touched.length){
          if(!dense||touched.some(h=>members.includes(h)||Math.hypot(...V.ringPoint(h.ring).map((v,k)=>v-centre[k]))>P.demand.coreRadius*1.8))break;
          members.push(...touched);continue;
        }
        if(members.some(h=>h.ring.some(p=>!GM.pip(...p,ring)||GM.distPoly(...p,ring)<16)))break;
        // The physical cliff/ice mask owns unsafe ground. A semantic hillside
        // gradient is not another exclusion. Timber can span channels and wet
        // ground; standing water and actual hard exclusions remain forbidden.
        if(ring.some((p,k)=>{const q=ring[(k+1)%ring.length],len=Math.hypot(q[0]-p[0],q[1]-p[1]);if(!V.waterClear({...F,channels:[],watercourses:[]},p,q,true,.3))return true;for(let s=0;s<=len;s+=3){const i=P.site.at(p[0]+(q[0]-p[0])*s/(len||1),p[1]+(q[1]-p[1])*s/(len||1));if(i<0||P.site.G.standing[i]||P.site.G.hard[i])return true;}return false;}))break;
        const gates=V.palisadeGates(ring,P.routes);if(gates.some(g=>g.width>30))break;
        P.palisade={ring,members:members.map(h=>P.holdings.indexOf(h))};
        for(let k=0;k<ring.length;k++)V.cellsNearSegment(P.site.G,...ring[k],...ring[(k+1)%ring.length],2,(i)=>{if(P.occ[i]===0)P.occ[i]=V.RESERVED;});
        return;
      }
    }
    omit('no enclosing line keeps clearance from occupied ground, the frame and unsafe terrain.');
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
