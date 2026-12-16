/* eslint-disable */
// Saga City Structure Lab, Phase E: blocks from the faces of the street graph,
// the final developed footprint, and the serialisable structural model.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['blocks'] = initialise;
  const GM = L.geom;

  L.buildModel = function (T, G, S, cfg, settings) {
    const { c, nx, ny, n } = T;
    const compositions=S.planned.filter(P=>P.focus);

    // Outline of a face with dead-end spurs removed; the largest loop is the boundary.
    const outline = (face) => {
      const cnt = new Map();
      for (const h of face.half) cnt.set(h.e.id, (cnt.get(h.e.id) || 0) + 1);
      const hs = face.half.filter((h) => cnt.get(h.e.id) === 1);
      const byFrom = new Map();
      for (const h of hs) { let s = byFrom.get(h.from); if (!s) { s = []; byFrom.set(h.from, s); } s.push(h); }
      const used = new Set();
      let best = null, holes = 0;
      for (const h0 of hs) {
        if (used.has(h0)) continue;
        const loop = [], edges = [];
        let h = h0;
        while (h && !used.has(h)) {
          used.add(h);
          loop.push([G.nodes[h.from].x, G.nodes[h.from].y]);
          edges.push(h.e);
          const nxt = byFrom.get(h.to);
          h = nxt && nxt.find((x) => !used.has(x));
        }
        if (loop.length < 3) continue;
        const a = Math.abs(GM.area(loop));
        if (!best || a > best.a) { if (best) holes += best.a; best = { loop, edges, a }; } else holes += a;
      }
      return best ? { poly: best.loop, edges: best.edges, area: best.a - holes, holes } : null;
    };

    const classify = () => {
      const faces = G.faces();
      let outer = null;
      for (const f of faces) if (!outer || Math.abs(f.area) > Math.abs(outer.area)) outer = f;
      const sign = outer ? -Math.sign(outer.area) : 1;
      const out = [];
      for (const f of faces) {
        if (f === outer || Math.sign(f.area) !== sign) continue;
        const o = outline(f);
        if (!o || o.area < 1) continue;
        const ctr = GM.centroid(o.poly);
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const p of o.poly) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
        const res = S.reserved.find((r) => GM.pip(ctr[0], ctr[1], r.poly) && o.area < Math.abs(GM.area(r.poly)) * 1.3);
        const step = Math.max(c, Math.sqrt(((x1 - x0) * (y1 - y0)) / 500));
        let ins = 0, dev = 0, excluded = 0, glacis = 0;
        const eps = [0, 0, 0, 0, 0];
        for (let y = y0 + step / 2; y < y1; y += step) for (let x = x0 + step / 2; x < x1; x += step) {
          if (!GM.pip(x, y, o.poly)) continue;
          ins++;
          const i = T.idx(x, y);
          if (T.imported && (i < 0 || !T.canDev(i))) excluded++;
          if (i >= 0 && T.dev[i]) { dev++; eps[T.dev[i]]++; }
          if (T.glacis && i >= 0 && T.glacis[i]) glacis++;
        }
        const frac = ins ? dev / ins : (T.dev[T.idx(ctr[0], ctr[1])] ? 1 : 0);
        const per = GM.perimeter(o.poly);
        const composition=compositions.some(P=>T.plannedId[T.idx(...ctr)]===P.id);
        if (T.channels && T.channels.some(r => r.some(p => GM.pip(p.x, p.y, o.poly)) || o.poly.some((a, k) => !T.drySegment(...a, ...o.poly[(k + 1) % o.poly.length])))) excluded++;
        let type;
        if (res) type = res.type;
        // An annular face around an independently reserved court is not a simple
        // block. Keep that actual face open; never export its outer ring over the
        // inner public face or invent a cut that is absent from the street graph.
        else if((S.defences || cfg.large || cfg.profileStructure) && (o.holes>1 || new Set(o.poly.map(p=>p.join(','))).size!==o.poly.length)) type='open';
        else if (L.defenceStructures(S).some(w=>L.wallDistance(...ctr,w)<16) && o.area / per < 22) type = 'open';
        // Nothing is built outside an enclosing wall: a face that a gate junction carries across the course is the
        // open ground of that gate, never a block standing under the wall.
        else if (T.imported && L.defenceStructures(S).some(w => w.enclosing && GM.pip(...ctr, w.polygon) && o.poly.some(p => !GM.pip(...p, w.polygon) && GM.distPoly(...p, w.polygon) > 1))) type = 'open';
        // A face reaching well onto a glacis (growth.js) is open defensive ground, never building ground.
        else if (excluded || frac < 0.5 || o.area > cfg.maxBlock || glacis > ins * .15) type = 'open';
        // A retained corridor can clip the corner of an otherwise roomy radial
        // plan. Merge these shallow faces rather than exporting tiny wedges as
        // building ground. Ordinary and historical faces keep their grammar.
        else if (o.area < 300 || composition&&o.area/per<8 || ((4 * Math.PI * o.area) / (per * per) < 0.09 && o.area < 2000)) type = 'sliver';
        else type = 'block';
        let ep = 1;
        for (let e = 2; e <= 4; e++) if (eps[e] > eps[ep]) ep = e;
        out.push({ type, poly: o.poly, edges: o.edges, area: o.area, ctr, ep, res, composition, bbox: [x0, y0, x1, y1] });
      }
      return out;
    };

    // Slivers are repaired by removing one local street so they merge with a neighbour.
    let faces = classify();
    let repaired = 0;
    for (let pass = 0; pass < 3; pass++) {
      const bad = faces.filter((f) => f.type === 'sliver');
      if (!bad.length) break;
      let removed = 0;
      for (const f of bad) {
        let pick = null;
        for (const e of f.edges) {
          if (e.dead || e.kind !== 'local' || e.plaza || e.planned&&!f.composition || e.lane) continue;
          if (!pick || G.len(e) > G.len(pick)) pick = e;
        }
        if (pick) { G.removeEdge(pick); removed++; }
      }
      if (!removed) break;
      repaired += removed;
      S.cleanup();
      faces = classify();
    }

    // A sliver that cannot be repaired is rejected as a block and left as open ground.
    let rejected = 0;
    for (const f of faces) if (f.type === 'sliver') { f.type = 'open'; rejected++; }

    // Buildable cells inside every block or reserved face.
    const fillFaces = (target) => {
      for (const f of faces) {
        if (f.type === 'open' || f.type === 'sliver') continue;
        const i0 = Math.max(0, Math.floor(f.bbox[0] / c)), i1 = Math.min(nx - 1, Math.floor(f.bbox[2] / c));
        const j0 = Math.max(0, Math.floor(f.bbox[1] / c)), j1 = Math.min(ny - 1, Math.floor(f.bbox[3] / c));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const q = j * nx + i;
          if (!target[q] && T.canDev(q) && GM.pip((i + 0.5) * c, (j + 0.5) * c, f.poly)) target[q] = 1;
        }
      }
    };
    // Retain the earlier block/26 m street-band measure for diagnosis before cleanup.
    // Calibration uses the final served footprint below; discarded quarters cannot satisfy demand.
    let demandCells = 0, offshoots = null;
    if (T.imported) {
      const held = new Uint8Array(n), rr = Math.ceil(26 / c);
      fillFaces(held);
      for (const e of G.edges) { if (e.dead || e.bridge) continue; const A = G.nodes[e.a], B = G.nodes[e.b], steps = Math.max(1, Math.ceil(G.len(e) / (c * 0.75)));
        for (let s = 0; s <= steps; s++) { const x = A.x + ((B.x - A.x) * s) / steps, y = A.y + ((B.y - A.y) * s) / steps, ci = Math.floor(x / c), cj = Math.floor(y / c);
          for (let dj = -rr; dj <= rr; dj++) for (let di = -rr; di <= rr; di++) { const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= nx || j >= ny || Math.hypot((i + 0.5) * c - x, (j + 0.5) * c - y) > 26) continue; const q = j * nx + i; if (T.dev[q]) held[q] = 1; } } }
      for (let q = 0; q < n; q++) if (held[q]) demandCells++;
      offshoots = S.offshoots(faces);
      if (offshoots.dropped) { faces = classify(); for (const f of faces) if (f.type === 'sliver') { f.type = 'open'; rejected++; } }
    }

    // Final developed footprint: grown ground that actually received blocks or streets.
    const fin = new Uint8Array(n);
    fillFaces(fin);
    // Imported generation gives every spur lane's ground a purpose (streets.js `S.purposes`): faces are final here,
    // and trimming a spur changes no face. Streets on a cycle keep the 26 m band; synthetic presets are unchanged.
    const roadside = T.imported ? S.purposes(faces.filter((f) => f.type !== 'open')) : null;
    const courses = roadside ? L.defenceStructures(S) : [];
    // Open faces inside an imported town (undeveloped ground that streets enclose) are ground, not built-up: a street
    // keeps only its own surface on that side (at least three quarters of a cell, so a coarse raster keeps a continuous
    // line rather than scattered cells). The clearance strip between a wall and its lane keeps its band.
    const openGround = roadside ? new Uint8Array(n) : null;
    if (openGround) for (const f of faces) {
      if (f.type !== 'open' || courses.some((w) => L.wallDistance(...f.ctr, w) < 16) && f.area / GM.perimeter(f.poly) < 22) continue;
      for (let j = Math.max(0, Math.floor(f.bbox[1] / c)); j <= Math.min(ny - 1, Math.floor(f.bbox[3] / c)); j++) for (let i = Math.max(0, Math.floor(f.bbox[0] / c)); i <= Math.min(nx - 1, Math.floor(f.bbox[2] / c)); i++)
        if (GM.pip((i + 0.5) * c, (j + 0.5) * c, f.poly)) openGround[j * nx + i] = 1;
    }
    for (const e of G.edges) {
      if (e.dead || e.bridge) continue;
      // A wall lane's clearance strip reaches across the glacis to a lane laid beyond it (imported fortification).
      const band = roadside ? roadside.band(e) : 26, clear = band < 0, reach = clear ? L.ROADSIDE.clearance + (T.imported ? cfg.glacis || 0 : 0) : band;
      if (!reach) continue;
      const rr = Math.ceil(reach / c);
      const A = G.nodes[e.a], B = G.nodes[e.b];
      const len = G.len(e), steps = Math.max(1, Math.ceil(len / (c * 0.75)));
      for (let s = 0; s <= steps; s++) {
        const x = A.x + ((B.x - A.x) * s) / steps, y = A.y + ((B.y - A.y) * s) / steps;
        const ci = Math.floor(x / c), cj = Math.floor(y / c);
        for (let dj = -rr; dj <= rr; dj++) for (let di = -rr; di <= rr; di++) {
          const i = ci + di, j = cj + dj;
          if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
          const d = Math.hypot((i + 0.5) * c - x, (j + 0.5) * c - y);
          if (d > reach) continue;
          const q = j * nx + i;
          if (openGround && openGround[q] && d > Math.max(6, c * .75)) continue;
          // A wall lane on no cycle keeps only the clearance between it and its wall.
          if (clear && !courses.some((w) => L.wallDistance((i + 0.5) * c, (j + 0.5) * c, w) < reach)) continue;
          if (T.dev[q]) fin[q] = 1;
        }
      }
    }
    // A terminal site is built ground of its own at its lane's end, wherever that ground can be built on.
    for (const s of roadside ? roadside.sites : []) {
      const r = L.ROADSIDE.site[s.kind];
      for (let j = Math.max(0, Math.floor((s.y - r) / c)); j <= Math.min(ny - 1, Math.floor((s.y + r) / c)); j++) for (let i = Math.max(0, Math.floor((s.x - r) / c)); i <= Math.min(nx - 1, Math.floor((s.x + r) / c)); i++) {
        const q = j * nx + i; if (Math.hypot((i + .5) * c - s.x, (j + .5) * c - s.y) <= r && T.canDev(q)) fin[q] = 1;
      }
    }
    // A fortified town's glacis (growth.js) is its own open defensive ground, not countryside: it stays within the
    // built-up outline, unbuilt, so no ring of fields or hole in the footprint separates the town from its suburbs.
    if (T.glacis) for (let i = 0; i < n; i++) if (T.glacis[i] && T.canDev(i)) fin[i] = 1;
    let grown = 0, kept = 0;
    for (let i = 0; i < n; i++) { if (T.dev[i]) grown++; if (fin[i]) kept++; }
    T.fin = fin;
    if(cfg.large || cfg.profileStructure) {
      // Street cleanup can leave a narrow coverage fragment with no block of
      // its own and no street inside its raster label. Dissolve that empty
      // neighbourhood into an actually adjacent served quarter. Retain every
      // occupied cell and genuine face; never discard area or relax access.
      const served=new Uint8Array(S.neighbourhoods.length),owns=new Uint8Array(served.length),sizes=new Int32Array(served.length);
      for(let q=0;q<n;q++)if(fin[q]&&T.nb[q]>=0)sizes[T.nb[q]]++;
      for(const f of faces)if(f.type==='block'){const k=T.nb[T.idx(...f.ctr)];if(k>=0)owns[k]=1;}
      for(const e of G.live())if(!e.bridge){const a=G.nodes[e.a],b=G.nodes[e.b],steps=Math.max(1,Math.ceil(G.len(e)/(c/4)));for(let k=0;k<=steps;k++){const q=T.idx(a.x+(b.x-a.x)*k/steps,a.y+(b.y-a.y)*k/steps),id=T.nb[q];if(id>=0)served[id]=1;}}
      // A surveyed face can surround a pre-street neighbourhood seed entirely.
      // Its block and every occupied cell transfer together to adjacent served
      // ground; owning a face alone cannot prove neighbourhood street access.
      const empty=new Set();for(let k=0;k<served.length;k++)if(sizes[k]&&!served[k]&&(!owns[k]||cfg.profileStructure))empty.add(k);
      if(empty.size){const neighbours=new Map(),walls=L.defenceStructures(S).flatMap(L.wallSegments);
        for(let q=0;q<n;q++)if(fin[q]&&empty.has(T.nb[q])){const id=T.nb[q],x=q%nx,y=(q/nx)|0;for(const [dx,dy]of [[1,0],[-1,0],[0,1],[0,-1]]){const xx=x+dx,yy=y+dy;if(xx<0||yy<0||xx>=nx||yy>=ny)continue;const p=yy*nx+xx,to=T.nb[p];if(!fin[p]||to<0||!served[to]||T.bank[p]!==T.bank[q])continue;if(walls.some(([a,b])=>GM.segInt(T.cx(q),T.cy(q),T.cx(p),T.cy(p),...a,...b)))continue;if(!neighbours.has(id))neighbours.set(id,new Map());const votes=neighbours.get(id);votes.set(to,(votes.get(to)||0)+1);}}
        const merged=new Map();for(const [id,votes]of neighbours){const match=[...votes].sort((a,b)=>(S.neighbourhoods[b[0]].district===S.neighbourhoods[id].district)-(S.neighbourhoods[a[0]].district===S.neighbourhoods[id].district)||b[1]-a[1]||a[0]-b[0])[0];if(match)merged.set(id,match[0]);}
        if(merged.size){for(let q=0;q<n;q++)if(fin[q]&&merged.has(T.nb[q]))T.nb[q]=merged.get(T.nb[q]);S.notes.push('Dissolved '+merged.size+' empty street-coverage fragments into adjacent served neighbourhoods; occupied ground retained.');}
      }
    }
    const clipFrame = loop => {
      if (loop.every(p=>p[0]>=0&&p[0]<=T.W&&p[1]>=0&&p[1]<=T.H)) return loop;
      // Ceil-sized raster fringe cells can extend past the physical rectangle.
      // Clip coverage at its actual frame; never scale or clamp accepted ground.
      for (const [axis,bound,sign] of [[0,0,1],[0,T.W,-1],[1,0,1],[1,T.H,-1]]) {
        const next=[];
        for (let k=0;k<loop.length;k++) {
          const a=loop[k],b=loop[(k+1)%loop.length],da=(a[axis]-bound)*sign,db=(b[axis]-bound)*sign;
          if (da>=0) next.push(a);
          if ((da<0)!==(db<0)) { const t=da/(da-db),p=[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];p[axis]=bound;next.push(p); }
        }
        loop=next;
      }
      return loop.filter((p,k)=>{const q=loop[(k+loop.length-1)%loop.length];return Math.hypot(p[0]-q[0],p[1]-q[1])>1e-8;});
    };
    const smooth = (loops, min) => loops.filter((lp) => Math.abs(GM.area(lp)) >= min).map((lp) => clipFrame(GM.chaikin(lp, 2, true)));
    const footprint = smooth(GM.contourLoops(nx, ny, (i, j) => fin[j * nx + i], 0.5, c), 700);
    if (roadside) for (const r of roadside.records) if (r.site && footprint.filter((l) => GM.pip(r.site.x, r.site.y, l)).length % 2 === 0) roadside.drop(r);

    // Neighbourhood outlines from the same footprint.
    const boxes = S.neighbourhoods.map(() => [nx, ny, -1, -1]);
    for (let q = 0; q < n; q++) {
      const k = T.nb[q];
      if (k < 0 || !fin[q]) continue;
      const b = boxes[k], i = q % nx, j = (q / nx) | 0;
      if (i < b[0]) b[0] = i; if (j < b[1]) b[1] = j; if (i > b[2]) b[2] = i; if (j > b[3]) b[3] = j;
    }
    const neighbourhoods = S.neighbourhoods.map((N, k) => ({
      id: N.id, district: N.district, character: N.character, episode: N.episode,
      areaHa: +(N.cells * c * c / 10000).toFixed(2), x: N.x, y: N.y,
      outline: boxes[k][2] < 0 ? [] : smooth(GM.contourLoops(nx, ny, (i, j) => (T.nb[j * nx + i] === k && fin[j * nx + i] ? 1 : 0), 0.5, c, boxes[k]), 300),
    }));

    // Streets with compact node ids.
    const idOf = new Map();
    const nodes = [];
    const nid = (id) => {
      let v = idOf.get(id);
      if (v === undefined) { v = nodes.length; idOf.set(id, v); nodes.push({ id: v, x: G.nodes[id].x, y: G.nodes[id].y }); }
      return v;
    };
    const streets = [];
    for (const e of G.edges) {
      if (e.dead) continue;
      const s = { id: streets.length, a: nid(e.a), b: nid(e.b), kind: e.kind, episode: e.episode || 0 };
      for (const k of ['bridge', 'quay', 'lane', 'plaza', 'planned', 'connector']) if (e[k]) s[k] = true;
      if (e.route >= 0) s.route = e.route;
      if (e.inherited) { s.inherited = e.inherited; s.sourceClass = e.sourceClass; if (e.inheritedRoads) s.inheritedRoads=e.inheritedRoads.slice(); }
      streets.push(s);
    }

    // Wall and gates.
    let walls = null;
    const geographicalAccess=!!(cfg.profileStructure||T.shore||T.relief||S.riverAccess?.length);
    if (S.wall) {
      const gates = [];
      for (let k = 0; k < S.wall.length; k++) {
        const a = S.wall[k], b = S.wall[(k + 1) % S.wall.length];
        for (const e of G.query(a[0], a[1], b[0], b[1])) {
          if (e.kind === 'local' && !geographicalAccess) continue;
          const A = G.nodes[e.a], B = G.nodes[e.b];
          const h = GM.segInt(a[0], a[1], b[0], b[1], A.x, A.y, B.x, B.y);
          if (h && !gates.some((g) => Math.hypot(g.x - h.x, g.y - h.y) < (geographicalAccess ? .01 : 45))) gates.push({ x: h.x, y: h.y, kind: e.bridge ? 'bridge gate' : e.quay ? 'water gate' : 'gate' });
        }
      }
      walls = { polygon: S.wall, gates, ...(T.imported ? { towers: S.wallTowers || 0, ...(T.glacis ? { glacis: cfg.glacis } : {}), ...(S.wallCrossings ? { crossings: S.wallCrossings } : {}) } : {}) };
    }
    if(S.defences) walls=S.defences.map(w0=>{const w=T.glacis?{...w0,glacis:cfg.glacis}:w0;
      const gates=[];
      for(const [a,b]of L.wallSegments(w))for(const e of G.query(...a,...b)) {
        const A=G.nodes[e.a],B=G.nodes[e.b],hit=GM.segInt(...a,...b,A.x,A.y,B.x,B.y);
        if(hit&&!gates.some(g=>Math.hypot(g.x-hit.x,g.y-hit.y)<.01))gates.push({x:hit.x,y:hit.y,kind:e.bridge?'bridge gate':'gate'});
      }
      return {...w,gates};
    });

    const R = T.river?.pts;
    const riverPoly = R ? R.map((p) => [p.x - p.ty * p.hw, p.y + p.tx * p.hw]).concat(R.map((p) => [p.x + p.ty * p.hw, p.y - p.tx * p.hw]).reverse()) : null;
    const mask = (arr) => smooth(GM.contourLoops(nx, ny, (i, j) => arr[j * nx + i], 0.5, c), 400);
    const contours = cfg.large&&T.labContours ? T.labContours : [];
    if(!cfg.large||!T.labContours) {
      let low=Infinity,high=-Infinity;
      if(cfg.large)for(const v of T.hv){low=Math.min(low,v);high=Math.max(high,v);}
      for (let lv = T.imported ? .02 : 6; lv < (T.imported ? 1 : 60); lv += T.imported ? .02 : 7) {
        if(cfg.large&&(lv<low||lv>high))continue;
        for (const lp of GM.contourLoops(nx, ny, (i, j) => T.hv[j * nx + i], lv, c)) if (lp.length > 8) contours.push(GM.chaikin(lp, 1, true));
      }
      if(cfg.large)T.labContours=contours;
    }

    const blocks = [], open = [];
    for (const f of faces) {
      const i = T.idx(f.ctr[0], f.ctr[1]);
      let k = i >= 0 ? T.nb[i] : -1;
      if (f.type === 'block' || f.type === 'sliver') {
        // A concave face's centroid may lie outside its ground, or in a tiny
        // coverage fragment omitted by contour filtering. Ownership comes from
        // the actual retained neighbourhood cells in that face, never a guessed
        // nearest district or a fabricated polygon.
        if (k < 0 || !neighbourhoods[k]?.outline.length) {
          const votes = new Map();
          for (let y = Math.max(0, Math.floor(f.bbox[1] / c)); y <= Math.min(ny-1, Math.floor(f.bbox[3] / c)); y++) for (let x = Math.max(0, Math.floor(f.bbox[0] / c)); x <= Math.min(nx-1, Math.floor(f.bbox[2] / c)); x++) {
            const q = y * nx + x, owner = T.nb[q];
            if (fin[q] && owner >= 0 && neighbourhoods[owner]?.outline.length && GM.pip(T.cx(q), T.cy(q), f.poly)) votes.set(owner, (votes.get(owner) || 0) + 1);
          }
          k = [...votes].sort((a,b) => b[1]-a[1] || a[0]-b[0])[0]?.[0] ?? -1;
          // A block smaller than a raster cell can hold no cell of its own. It belongs to the neighbourhood whose
          // retained ground lies within two cells of it, still actual retained cells rather than a guessed district.
          if (k < 0 && T.imported) {
            for (let y = Math.max(0, Math.floor(f.bbox[1] / c) - 2); y <= Math.min(ny-1, Math.floor(f.bbox[3] / c) + 2); y++) for (let x = Math.max(0, Math.floor(f.bbox[0] / c) - 2); x <= Math.min(nx-1, Math.floor(f.bbox[2] / c) + 2); x++) {
              const q = y * nx + x, owner = T.nb[q];
              if (fin[q] && owner >= 0 && neighbourhoods[owner]?.outline.length && (GM.pip(T.cx(q), T.cy(q), f.poly) || GM.distPoly(T.cx(q), T.cy(q), f.poly) <= 2 * c)) votes.set(owner, (votes.get(owner) || 0) + 1);
            }
            k = [...votes].sort((a,b) => b[1]-a[1] || a[0]-b[0])[0]?.[0] ?? -1;
          }
        }
        blocks.push({ id: blocks.length, polygon: f.poly, areaM2: Math.round(f.area), episode: f.ep, neighbourhood: k, character: k >= 0 ? S.neighbourhoods[k].character : null, sliver: f.type === 'sliver' || undefined });
      } else if (f.type === 'open') open.push({ polygon: f.poly, areaM2: Math.round(f.area) });
    }
    const publicSpaces = S.reserved.map((r) => ({ id: r.id, type: r.type, name: r.name, polygon: r.poly, areaM2: Math.round(Math.abs(GM.area(r.poly))), ...(r.kind?{kind:r.kind}:{}), ...(r.market?{market:true}:{}) }));
    const harbours=[],docked=new Set(),quayNodes=new Set(streets.filter(e=>e.quay).flatMap(e=>[e.a,e.b]));
    for(const h of S.harbours||[]) {
      if(docked.has(h.holding))continue;
      const land=T.landComponent[T.idx(...h.access)],at=nodes.filter(n=>quayNodes.has(n.id)&&T.landComponent[T.idx(n.x,n.y)]===land).sort((a,b)=>Math.hypot(a.x-h.access[0],a.y-h.access[1])-Math.hypot(b.x-h.access[0],b.y-h.access[1]))[0];
      const p=at?[at.x,at.y]:null,b=h.piers[1];
      if(!p||Math.hypot(p[0]-h.access[0],p[1]-h.access[1])>=40||!T.validPier(p,b))continue;
      if(streets.some(e=>e.a!==at.id&&e.b!==at.id&&GM.segInt(...p,...b,nodes[e.a].x,nodes[e.a].y,nodes[e.b].x,nodes[e.b].y)))continue;
      harbours.push({access:at.id,water:h.water,piers:[p,b]});docked.add(h.holding);
    }
    for(const h of harbours)for(const w of walls?Array.isArray(walls)?walls:[walls]:[]) {
      const structure={...w,closed:w.closed??true};
      for(const [a,b]of L.wallSegments(structure)){const hit=GM.segInt(...h.piers[0],...h.piers[1],...a,...b);if(hit&&!T.wetPoint(hit.x,hit.y)&&!w.gates.some(g=>Math.hypot(g.x-hit.x,g.y-hit.y)<.01))w.gates.push({x:hit.x,y:hit.y,kind:'dock gate'});}
    }

    // Roadside chains and terminal sites, on exported nodes. A record belongs to the retained neighbourhood most of its
    // nodes stand in, else to the block nearest its first node; it adds no ground of its own beyond the footprint.
    // Within enclosing walls a chain keeps only its longest run inside them: no frontage stands on the glacis beyond a gate.
    if (roadside && cfg.enclosing) { const towns = L.defenceStructures(S).filter((w) => w.enclosing), within = (v) => towns.some((w) => GM.pip(G.nodes[v].x, G.nodes[v].y, w.polygon));
      for (const r of roadside.records) { let best = [], run = []; for (const v of r.nodes) { if (within(v)) { run.push(v); if (run.length > best.length) best = run.slice(); } else run = []; } if (best.length < 2) r.dropped = true; else r.nodes = best; } }
    const roadsideOut = roadside ? roadside.records.filter((r) => !r.dropped && r.nodes.every((v) => idOf.has(v))).map((r) => {
      let hood = r.hood >= 0 && neighbourhoods[r.hood]?.outline.length ? r.hood : -1;
      if (hood < 0) { const p = G.nodes[r.nodes[0]]; let best = Infinity; for (const b of blocks) { const q = GM.centroid(b.polygon), d = Math.hypot(q[0] - p.x, q[1] - p.y); if (b.neighbourhood >= 0 && d < best) { best = d; hood = b.neighbourhood; } } }
      return { purpose: r.purpose, neighbourhood: hood, nodes: r.nodes.map((v) => idOf.get(v)), ...(r.site ? { site: r.site } : {}) };
    }).filter((r) => r.neighbourhood >= 0) : null;
    // Enough quarters for the accepted statistics (imported). Quarters are named groups of neighbourhoods, and a compact
    // City can have fewer of them than its Profile has statistical districts, which no layout could then represent.
    // The quarter with the most neighbourhoods is divided along its longer side until there are enough, or until none
    // has two neighbourhoods left. Ground, streets and blocks are untouched: only the grouping is finer.
    let districts = S.districts;
    if (T.imported && T.imported.roles) {
      const need = T.imported.roles.length, live = d => neighbourhoods.filter(h => h.district === d.id && h.outline.length);
      let have = districts.filter(d => live(d).length).length, divided = 0;
      if (have < need) districts = districts.map(d => ({ ...d, neighbourhoods: d.neighbourhoods.slice() }));
      while (have < need) {
        const big = districts.map(d => ({ d, hoods: live(d) })).filter(q => q.hoods.length >= 2).sort((a, b) => b.hoods.length - a.hoods.length || a.d.id - b.d.id)[0];
        if (!big) break;
        const span = key => Math.max(...big.hoods.map(h => h[key])) - Math.min(...big.hoods.map(h => h[key])), key = span('x') >= span('y') ? 'x' : 'y';
        const moved = big.hoods.slice().sort((a, b) => a[key] - b[key] || a.id - b.id).slice(Math.ceil(big.hoods.length / 2)), ids = new Set(moved.map(h => h.id)), id = districts.length;
        districts.push({ ...big.d, id, name: big.d.name + (key === 'x' ? ' (east)' : ' (south)'), neighbourhoods: big.d.neighbourhoods.filter(k => ids.has(k)) });
        big.d.neighbourhoods = big.d.neighbourhoods.filter(k => !ids.has(k)); for (const h of moved) h.district = id;
        have++; divided++;
      }
      if (divided) S.notes.push('Quarters divided so each accepted statistical district has ground: ' + divided + ' more.');
    }
    return {
      ...(roadsideOut ? { roadside: roadsideOut } : {}),
      meta: { tool: 'Saga City Structure Lab', version: 1, seed: settings.seed, scale: settings.scale, geography: settings.geography, world: { width: T.W, height: T.H, cell: c }, ...(S.influences?.length?{foundingInfluences:S.influences.slice()}:{} ) },
      geography: {
        ...(T.shore ? {standing:structuredClone(T.imported.standing)} : {}),
        river: R ? { polygon: riverPoly, centreline: R.map((p) => [p.x, p.y]) } : null,
        ...(T.channels ? { [R ? 'tributaries' : 'streams']: (R ? T.channels.slice(1) : T.channels).map(r => ({ centreline: r.map(p => [p.x, p.y]), polygon: r.map(p => [p.x - p.ty * p.hw, p.y + p.tx * p.hw]).concat(r.map(p => [p.x + p.ty * p.hw, p.y - p.tx * p.hw]).reverse()) })) } : {}),
        excluded: { marsh: mask(T.marsh), steep: mask(T.steep) },
        contours,
        crossings: S.bridges.map((b) => ({ name: b.name, a: b.a, b: b.b })),
      },
      centres: S.islands?.length?S.centres.map(c=>({...c,land:T.landComponent[T.idx(c.x,c.y)]})):S.centres,
      ...(S.islands?.length?{components:[{land:T.landComponent[T.idx(...S.M)],centre:'market'},...S.islands.map((a,k)=>({land:a.land,centre:'island-access-'+k}))]}:{}),
      ...(harbours.length?{harbours}:{}),
      entrances: S.islands?.length?S.entrances.map(e=>({...e,land:T.landComponent[T.idx(e.x,e.y)]})):S.entrances,
      nodes:S.islands?.length?nodes.map(n=>({...n,land:T.landComponent[T.idx(n.x,n.y)]})):nodes, streets, publicSpaces,
      districts,
      neighbourhoods, blocks, openGround: open,
      footprint: { loops: footprint, areaHa: +(kept * c * c / 10000).toFixed(1), grownHa: +(grown * c * c / 10000).toFixed(1), ...(T.imported ? { demandHa: +(demandCells * c * c / 10000).toFixed(1) } : {}) },
      walls,
      generation: {
        ...(cfg.large?{capacity:{...cfg.large,cell:c,usableHa:T.water.reduce((s,_,i)=>s+(T.canDev(i)?c*c/10000:0),0)}}:{}),
        ...(S.streetBudget?{streetBudget:S.streetBudget}:{}),
        episodes: cfg.profileStructure?['1 historical core','2 roadside and waterfront growth','3 infill','surveyed quarters retain their actual historical episode']:['1 organic core', '2 roadside and waterfront growth', '3 infill', '4 planned extension'],
        planned: S.planned.map((P) => ({ id: P.id, x: P.x, y: P.y, axis: [P.tx, P.ty], neighbourhood: P.nb,...(P.layout?{layout:P.layout,alignment:P.alignment,centre:[P.cx,P.cy],history:P.history,...(P.focus?{focus:P.focus,innerRadius:P.innerRadius,outerRadius:P.outerRadius,ringPitch:P.ringPitch,sectors:P.sectors,bands:P.bands}:{grid:P.grid})}:{} )})),
        ...(roadside ? { spurs: { prunedM: Math.round(roadside.pruned), terminals: roadside.records.filter((r) => r.site && !r.dropped).length, tracks: roadside.records.filter((r) => r.purpose === 'track').length, offshoots } } : {}),
        sliversRepaired: repaired,
        sliversRejected: rejected,
        notes: S.notes,
      },
    };
  };
})();
