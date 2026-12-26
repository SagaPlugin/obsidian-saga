/* eslint-disable */
// Saga City Structure Lab, Phases A and B: founding anchor at a river crossing,
// regional entrances, and the principal street skeleton routed over the terrain.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['skeleton'] = initialise;
  const GM = L.geom;

  const WINDS = ['East', 'South-east', 'South', 'South-west', 'West', 'North-west', 'North', 'North-east'];
  L.compass = (dx, dy) => WINDS[((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8];

  // Least-cost path over the cell grid. Road cells may be discounted so routes share corridors.
  function astar(T, s, g, mult, road, disc) {
    const { nx, ny, n, c } = T;
    const gs = new Float32Array(n).fill(Infinity), came = new Int32Array(n).fill(-1), closed = new Uint8Array(n);
    const hp = new L.Heap();
    const gx = g % nx, gy = (g / nx) | 0;
    const hmin = road ? disc : 1;
    gs[s] = 0;
    hp.push(0, s);
    while (hp.size) {
      const u = hp.pop();
      if (closed[u]) continue;
      closed[u] = 1;
      if (u === g) break;
      const ux = u % nx, uy = (u / nx) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const x = ux + dx, y = uy + dy;
          if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
          const v = y * nx + x;
          if (closed[v]) continue;
          let m = mult[v];
          if (!(m < Infinity)) continue;
          if (dx && dy && (!(mult[uy * nx + x] < Infinity) || !(mult[y * nx + ux] < Infinity))) continue;
          if (road && road[v]) m *= disc;
          const ng = gs[u] + (dx && dy ? 1.4142 : 1) * c * m;
          if (ng < gs[v]) {
            gs[v] = ng; came[v] = u;
            hp.push(ng + Math.hypot(x - gx, y - gy) * c * hmin, v);
          }
        }
      }
    }
    if (s !== g && came[g] < 0) return null;
    const path = [];
    for (let q = g; q >= 0; q = came[q]) { path.push(q); if (q === s) break; }
    return path.reverse();
  }

  // Straighten a cell path: keep only the bends the terrain cost justifies.
  function pull(T, path, mult, road, disc) {
    const c = T.c;
    const cost = (i) => (road && road[i] ? mult[i] * disc : mult[i]);
    const pc = new Float64Array(path.length);
    for (let k = 1; k < path.length; k++) {
      pc[k] = pc[k - 1] + Math.hypot(T.cx(path[k]) - T.cx(path[k - 1]), T.cy(path[k]) - T.cy(path[k - 1])) * cost(path[k]);
    }
    const line = (a, b) => {
      const ax = T.cx(a), ay = T.cy(a), bx = T.cx(b), by = T.cy(b);
      const len = Math.hypot(bx - ax, by - ay), steps = Math.max(1, Math.ceil(len / (c * 0.5)));
      if (T.drySegment && !T.drySegment(ax, ay, bx, by)) return Infinity;
      let sum = 0;
      for (let s = 1; s <= steps; s++) {
        const i = T.idx(ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps);
        const m = i < 0 ? Infinity : cost(i);
        if (!(m < Infinity)) return Infinity;
        sum += (m * len) / steps;
      }
      return sum;
    };
    const out = [0];
    let i = 0;
    const last = path.length - 1;
    while (i < last) {
      let j = last;
      for (; j > i + 1; j--) if (line(path[i], path[j]) <= (pc[j] - pc[i]) * 1.06 + 1) break;
      out.push(j);
      i = j;
    }
    return out;
  }

  L.buildSkeleton = function (T, G, cfg, rnd) {
    const { W, H, c, nx, n } = T;
    const R = T.river?.pts;
    const S = { notes: [], reserved: [], centres: [], entrances: [], routes: [], planned: [], wall: null };
    const inland = T.imported?.founding === 'crossroads' || T.marketFounding;
    const generalApproaches = T.imported && (T.shore || T.relief || T.imported.roads.some(r => r.entrances.length !== 1) || !T.imported.roads.some(r => r.class !== 'trail') || inland && T.channels);
    let M, F, B1, B2, nrm, tan, X, homeComponent, importedAnchor = null;

    // Founding is the only strategy boundary. Routing, historical growth,
    // neighbourhoods, the planar graph and face extraction remain shared.
    if (inland) {
      const anchor = L.sagaMarketAnchor(T, cfg);
      M = anchor.M; nrm = anchor.nrm; tan = [-nrm[1], nrm[0]];
      cfg.squareScale = anchor.squareScale;
      const offset = Math.hypot(M[0] - T.imported.M[0], M[1] - T.imported.M[1]);
      if (offset) S.notes.push('Market square sited ' + Math.round(offset) + ' m from the accepted City point to avoid excluded terrain. The source point is retained.');
      S.M = M; S.nrm = nrm; S.tan = tan;
      homeComponent = anchor.component;
      if(anchor.influences?.length)S.influences=anchor.influences;
    } else {

    // --- Founding anchor: the best crossing near the middle of the map.
    const landScore = (p, s) => {
      let k = 0;
      for (let d = 60; d <= 420; d += 40) {
        for (let o = -240; o <= 240; o += 80) {
          const i = T.idx(p.x - p.ty * s * (p.hw + d) + p.tx * o, p.y + p.tx * s * (p.hw + d) + p.ty * o);
          if (i >= 0 && !T.water[i] && !T.steep[i]) k++;
        }
      }
      return k;
    };
    X = null;
    if (T.imported) {
      importedAnchor = L.sagaAnchor(T);
      X = { k: importedAnchor.k, a: 1, b: 0 };
      const offset = Math.hypot(importedAnchor.M[0] - T.imported.M[0], importedAnchor.M[1] - T.imported.M[1]);
      if (offset > 0) S.notes.push('Market square sited ' + Math.round(offset) + ' m from the accepted City point to avoid excluded terrain. The source point is retained.');
      if (importedAnchor.squareScale < cfg.squareScale) S.notes.push('Market square reduced to fit the available buildable site.');
      cfg.squareScale = importedAnchor.squareScale;
    }
    if (!T.imported) {
    for (const box of [[0.36, 0.64, 0.36, 0.64], [0.3, 0.7, 0.28, 0.72], [0.2, 0.8, 0.18, 0.82]]) {
      for (let k = 3; k < R.length - 3; k++) {
        const p = R[k];
        if (p.x < W * box[0] || p.x > W * box[1] || p.y < H * box[2] || p.y > H * box[3]) continue;
        const a = landScore(p, 1), b = landScore(p, -1);
        const score = Math.min(a, b) + Math.max(a, b) * 0.5 - p.hw * 1.5 - Math.hypot(p.x - W / 2, p.y - H / 2) * 0.04 + rnd() * 6;
        if (Math.min(a, b) >= 30 && (!X || score > X.score)) X = { k, score, a, b };
      }
      if (X) break;
    }
    }
    if (!X) throw new Error('No usable river crossing: both banks need buildable ground near the middle of the map.');
    const xp = R[X.k];
    const side = X.a >= X.b ? 1 : -1;
    nrm = importedAnchor ? importedAnchor.nrm : [-xp.ty * side, xp.tx * side]; tan = importedAnchor ? importedAnchor.tan : [xp.tx, xp.ty];
    if (!T.imported) for (let i = 0; i < n; i++) if (T.marsh[i] && Math.hypot(T.cx(i) - xp.x, T.cy(i) - xp.y) < 300) T.marsh[i] = 0;
    const at = (d, o) => [xp.x + nrm[0] * d + tan[0] * (o || 0), xp.y + nrm[1] * d + tan[1] * (o || 0)];
    B1 = importedAnchor ? importedAnchor.B1 : at(xp.hw + 16); B2 = importedAnchor ? importedAnchor.B2 : at(-(xp.hw + 16));
    M = importedAnchor ? importedAnchor.M : null;
    if (!T.imported) {
    const mo = rnd.range(-45, 45);
    for (const d of [rnd.range(125, 170), 115, 95]) {
      const p = at(xp.hw + d * cfg.centreScale, mo);
      const i = T.idx(p[0], p[1]);
      if (i >= 0 && T.canDev(i)) { M = p; break; }
    }
    }
    if (!M) throw new Error('No buildable ground for the market beside the crossing.');
    F = importedAnchor ? importedAnchor.F : at(-(xp.hw + rnd.range(75, 100)));
    S.X = importedAnchor ? importedAnchor.X : [xp.x, xp.y]; S.xk = X.k; S.nrm = nrm; S.tan = tan; S.M = M; S.F = F; S.B1 = B1; S.B2 = B2;
    S.mainBank = T.bank[T.idx(M[0], M[1])];
    S.farBank = T.bank[T.idx(F[0], F[1])];
    homeComponent = S.mainBank;
    }
    // Component labels describe usable connected ground, not fabricated banks.
    // Only the river foundation has a second origin and distance penalty.
    S.foundation = { strategy: inland ? 'crossroads' : 'river-crossing', homeComponent,
      origins: [{ point: M, component: homeComponent, budget: 'b1', distancePenalty: 0 },
        ...(inland ? [] : [{ point: F, component: S.farBank, budget: 'b1far', distancePenalty: 150 }])] };
    if(S.influences)S.foundation.strategy=S.influences.join('+');
    S.islands=T.shore?L.sagaIslandAnchors(T,cfg,M):[];

    // --- Routing fields.
    T.bridge = new Uint8Array(n);
    T.townBridge = new Uint8Array(n);
    T.road = new Uint8Array(n);
    T.mult = new Float32Array(n);
    // Land-only costs: approach roads stay on their own bank and never borrow a bridge.
    const land = new Float32Array(n);
    const refreshMult = () => {
      for (let i = 0; i < n; i++) {
        // Imported routing reads Saga's slope friction, like growth; synthetic presets keep their own slope scale.
        T.mult[i] = inland && !T.canDev(i) ? Infinity : T.water[i] ? (T.bridge[i] ? 1.2 : Infinity) : T.steep[i] ? 9 : T.marsh[i] ? 7 : (T.imported ? 1 + 1.2 * L.slopeFriction(T.slopeN[i] * L.SAGA_SLOPE.steep) : 1 + 4 * Math.min(T.slopeN[i], 1)) * (T.riverDist[i] < 14 ? 2.5 : 1);
        if(T.relief && Number.isFinite(T.mult[i]))T.mult[i]*=1+Math.min(5,Math.max(0,T.slopeN[i]-.25));
        land[i] = T.water[i] ? Infinity : T.mult[i];
      }
    };
    const markBridge = (a, b) => {
      const i0 = Math.floor((Math.min(a[0], b[0]) - 2 * c) / c), i1 = Math.floor((Math.max(a[0], b[0]) + 2 * c) / c);
      const j0 = Math.floor((Math.min(a[1], b[1]) - 2 * c) / c), j1 = Math.floor((Math.max(a[1], b[1]) + 2 * c) / c);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const q = T.idx((i + 0.5) * c, (j + 0.5) * c);
        if (q >= 0 && GM.ptSeg((i + 0.5) * c, (j + 0.5) * c, a[0], a[1], b[0], b[1]).d <= 1.05 * c) T.bridge[q] = 1;
      }
    };
    const raster = (a, b) => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]), steps = Math.max(1, Math.ceil(len / (c * 0.5)));
      for (let s = 0; s <= steps; s++) {
        const i = T.idx(a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps);
        if (i >= 0) T.road[i] = 1;
      }
    };
    const street = (a, b, attrs) => { G.insertSegment(a[0], a[1], b[0], b[1], attrs); raster(a, b); };

    if (!inland) markBridge(B1, B2);
    refreshMult();
    const tributaryBridges = [];
    // A road that enters on the river comes ashore at its landing (saga-import.js, `sagaRiverside`): `landingAt` is that point.
    const landings = T.imported ? T.imported.roads.flatMap(r => r.landings || []) : [];
    const landingAt = p => landings.find(l => Math.hypot(l.a[0] - p[0], l.a[1] - p[1]) < .05)?.b;
    if (T.imported) for (const bridge of L.sagaTributaryCrossings(T, generalApproaches||!!cfg.large,!!cfg.large)) {
      if(cfg.large&&!inland) {
        // Two methods can locate the same inherited bridgehead less than a
        // metre apart. Retain the founding junction on that exact road line;
        // do not create a protected sub-metre bridge edge between duplicates.
        const dx=bridge.b[0]-bridge.a[0],dy=bridge.b[1]-bridge.a[1],length=Math.hypot(dx,dy);
        for(const end of ['a','b'])for(const p of [B1,B2])if(Math.hypot(bridge[end][0]-p[0],bridge[end][1]-p[1])<4&&Math.abs((p[0]-bridge.a[0])*dy-(p[1]-bridge.a[1])*dx)/length<1e-6)bridge[end]=p.slice();
        if(Math.hypot(bridge.a[0]-bridge.b[0],bridge.a[1]-bridge.b[1])<1e-7)continue;
      }
      const a = bridge.a, b = bridge.b;
      if (landings.some(l => [a, b].some(p => GM.ptSeg(...p, ...l.a, ...l.b).d < 4))) continue;
      const path = astar(T, T.idx(...a), T.idx(...b), land, null, 1);
      const length = path ? path.slice(1).reduce((s, q, k) => s + Math.hypot(T.cx(q) - T.cx(path[k]), T.cy(q) - T.cy(path[k])), 0) : Infinity;
      if ((!cfg.large||T.canDev(T.idx(...a))&&T.canDev(T.idx(...b)))&&length <= Math.hypot(b[0] - a[0], b[1] - a[1]) * 1.3) continue;
      // Do not duplicate the founding span where a confluence shares its road.
      if (!cfg.large && !inland && [bridge.a, bridge.b].every(p => GM.ptSeg(...p, ...B1, ...B2).d < 1)) continue;
      if (!cfg.large && !inland && importedAnchor && GM.ptSeg(...importedAnchor.X,...bridge.a,...bridge.b).d < 1) continue;
      tributaryBridges.push(bridge); markBridge(bridge.a, bridge.b);
    }
    refreshMult();
    if (!inland) street(B1, B2, { kind: 'primary', bridge: true, episode: 0, route: -1 });
    for (const bridge of tributaryBridges) street(bridge.a, bridge.b, { kind: 'primary', bridge: true, episode: 0, route: -1 });
    for (const l of landings) { tributaryBridges.push({ ...l, name: 'River landing' }); markBridge(l.a, l.b); }
    if (!T.imported) {
      street(M, B1, { kind: 'primary', episode: 0, route: -1 });
      street(B2, F, { kind: 'primary', episode: 0, route: -1 });
    }

    // Route from a point to a goal; with truncate, stop where an existing road is first met.
    const addRoute = (from, goal, attrs, opt) => {
      const s = T.idx(from[0], from[1]), g = T.idx(goal[0], goal[1]);
      if (s < 0 || g < 0) return false;
      if (T.channels || T.marketFounding) {
        const bridges = [...(inland ? [] : [{ a: B1, b: B2 }]), ...tributaryBridges];
        // With arterials, a route that must change bank tries the crossings nearest its own ends first, so it never
        // goes round by a distant bridge when a closer one serves.
        if (cfg.arterials && T.imported) { const way = b => Math.min(Math.hypot(from[0] - b.a[0], from[1] - b.a[1]) + Math.hypot(goal[0] - b.b[0], goal[1] - b.b[1]), Math.hypot(from[0] - b.b[0], from[1] - b.b[1]) + Math.hypot(goal[0] - b.a[0], goal[1] - b.a[1])); bridges.sort((x, y) => way(x) - way(y)); }
        const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < .01;
        if(cfg.large&&bridges.some(b=>GM.ptSeg(...from,...b.a,...b.b).d<1e-6&&GM.ptSeg(...goal,...b.a,...b.b).d<1e-6)) {
          // A preserved road bend can split an already accepted bridge span.
          // Insert its genuine subspan through the same graph, retaining both
          // the junction and inherited identity instead of routing off wet ground.
          street(from,goal,{...attrs,bridge:true});return true;
        }
        if (bridges.some(b => (near(from, b.a) && near(goal, b.b)) || (near(from, b.b) && near(goal, b.a)))) return true;
        if (T.bank[s] !== T.bank[g]) {
          const queue = [{ bank: T.bank[s], steps: [] }], seen = new Set([T.bank[s]]);
          for (let k = 0; k < queue.length; k++) {
            const at = queue[k];
            if (at.bank === T.bank[g]) {
              let p = from;
              for (const step of at.steps) { if (!addRoute(p, step.a, attrs, { ...opt, truncate: false })) return false; p = step.b; }
              return addRoute(p, goal, attrs, { ...opt, truncate: false });
            }
            for (const b of bridges) for (const [a, z] of [[b.a, b.b], [b.b, b.a]]) {
              const bank = T.bank[T.idx(...z)];
              if (T.bank[T.idx(...a)] === at.bank && !seen.has(bank)) { seen.add(bank); queue.push({ bank, steps: [...at.steps, { a, b: z }] }); }
            }
          }
          return false;
        }
      }
      if (T.imported && !inland && !T.channels && T.bank[s] && T.bank[g] && T.bank[s] !== T.bank[g]) {
        const near = T.bank[s] === S.mainBank ? B1 : B2, far = T.bank[s] === S.mainBank ? B2 : B1;
        return addRoute(from, near, attrs, { ...opt, truncate: false }) && addRoute(far, goal, attrs, { ...opt, truncate: false });
      }
      const road = opt.disc < 1 ? T.road : null;
      const mult = opt.mult || (T.imported || opt.truncate ? land : T.mult);
      let path = astar(T, s, g, mult, road, opt.disc);
      // Streams that rise inside the frame leave one connected bank, so the bank labels above see no reason to cross:
      // the way by land then runs round the stream's head, across the whole map. With arterials (imported), a route
      // whose land path is missing or more than 1.3 times the direct way (and 200 m longer) is planned before anything
      // is laid: `planWay` compares the land path with ways over the accepted crossings (the two most promising at each
      // step, three crossings deep) by their real routed lengths, and the shortest is built leg by leg. Crossings are
      // the accepted ones only: none is made here.
      if (cfg.arterials && T.imported && !opt.planned) {
        const crossings = [...(inland ? [] : [{ a: B1, b: B2 }]), ...tributaryBridges];
        const planWay = (p, q, depth) => {
          const found = astar(T, T.idx(...p), T.idx(...q), mult, road, opt.disc), direct = Math.hypot(q[0] - p[0], q[1] - p[1]);
          let run = Infinity; if (found) { run = 0; for (let k = 1; k < found.length; k++) run += Math.hypot(T.cx(found[k]) - T.cx(found[k - 1]), T.cy(found[k]) - T.cy(found[k - 1])); }
          let best = found ? { legs: [[p, q]], length: run } : null;
          if (depth >= 3 || !crossings.length || run <= Math.max(direct * 1.3, direct + 200)) return best;
          const options = [];
          for (const c of crossings) for (const [u, v] of [[c.a, c.b], [c.b, c.a]]) { const way = Math.hypot(u[0] - p[0], u[1] - p[1]) + Math.hypot(v[0] - u[0], v[1] - u[1]) + Math.hypot(q[0] - v[0], q[1] - v[1]); if (way < run * .9 && Math.hypot(u[0] - p[0], u[1] - p[1]) > 1 && Math.hypot(v[0] - q[0], v[1] - q[1]) > 1) options.push({ way, u, v }); }
          for (const o of options.sort((x, y) => x.way - y.way).slice(0, 2)) {
            const first = planWay(p, o.u, depth + 1); if (!first) continue;
            const second = planWay(o.v, q, depth + 1); if (!second) continue;
            const length = first.length + Math.hypot(o.v[0] - o.u[0], o.v[1] - o.u[1]) + second.length;
            if (!best || length < best.length) best = { legs: [...first.legs, ...second.legs], length };
          }
          return best;
        };
        const plan = crossings.length ? planWay(from, goal, 0) : null;
        if (plan && plan.legs.length > 1) {
          if (opt.maxDetour && plan.length > Math.hypot(goal[0] - from[0], goal[1] - from[1]) * opt.maxDetour) return false;
          let done = true;
          plan.legs.forEach(([p, q], k) => { if (Math.hypot(q[0] - p[0], q[1] - p[1]) > 1) done = addRoute(p, q, attrs, { ...opt, planned: true, maxDetour: undefined, truncate: k === plan.legs.length - 1 ? opt.truncate : false }) && done; });
          return done;
        }
      }
      if (!path) return false;
      if(opt.maxDetour) {
        let distance=0;for(let k=1;k<path.length;k++)distance+=Math.hypot(T.cx(path[k])-T.cx(path[k-1]),T.cy(path[k])-T.cy(path[k-1]));
        if(distance>Math.hypot(goal[0]-from[0],goal[1]-from[1])*opt.maxDetour)return false;
      }
      let end = goal;
      if (opt.truncate) {
        for (let k = 1; k < path.length; k++) {
          if (!T.road[path[k]]) continue;
          const px = T.cx(path[k]), py = T.cy(path[k]);
          if (Math.hypot(px - from[0], py - from[1]) < 4 * c) continue;
          const near = G.nearestOnEdges(px, py, 2.6 * c);
          if (!near) continue;
          const node = G.findNode(near.x, near.y, 1.5 * c);
          end = node ? [node.x, node.y] : [near.x, near.y];
          path = path.slice(0, k + 1);
          break;
        }
      }
      const keep = path.length > 1 ? pull(T, path, mult, road, opt.disc) : [0];
      const pts = keep.map((k) => [T.cx(path[k]), T.cy(path[k])]);
      pts[0] = from;
      if (pts.length < 2) pts.push(end); else pts[pts.length - 1] = end;
      // Imported: a routed point within 5 m of the route's own start or end would leave a degenerate stub of street there
      // (a planarity fault that refused the whole City). It is dropped; the route keeps its ends.
      if (T.imported && cfg.arterials) { const close = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 5;
        while (pts.length > 2 && close(pts[pts.length - 2], pts[pts.length - 1])) pts.splice(pts.length - 2, 1);
        while (pts.length > 2 && close(pts[0], pts[1])) pts.splice(1, 1); }
      for (let k = 0; k + 1 < pts.length; k++) street(pts[k], pts[k + 1], attrs);
      return true;
    };
    // Adapted generation only: a road that exists is passable. Where terrain classes or bank labels leave an inherited
    // road no route, it is laid over any ground that is not water (a causeway over wetland, at a cost), ending at the
    // first street it meets. Only open water with no accepted crossing can still part a road from its City.
    const forceRoute = (from, goal, attrs) => {
      const a = T.idx(...from), b = T.idx(...goal); if (a < 0 || b < 0) return false;
      const open = new Float32Array(n); for (let i = 0; i < n; i++) open[i] = T.water[i] ? (T.bridge[i] ? 1.2 : Infinity) : Number.isFinite(land[i]) ? land[i] : 12;
      let path = astar(T, a, b, open, T.road, .45); if (!path) return false;
      let end = goal;
      for (let k = 1; k < path.length; k++) { if (!T.road[path[k]] || Math.hypot(T.cx(path[k]) - from[0], T.cy(path[k]) - from[1]) < 4 * c) continue;
        const near = G.nearestOnEdges(T.cx(path[k]), T.cy(path[k]), 2.6 * c); if (!near) continue;
        const node = G.findNode(near.x, near.y, 1.5 * c); end = node ? [node.x, node.y] : [near.x, near.y]; path = path.slice(0, k + 1); break; }
      const pts = (path.length > 1 ? pull(T, path, open, T.road, .45) : [0]).map(k => [T.cx(path[k]), T.cy(path[k])]);
      pts[0] = from; if (pts.length < 2) pts.push(end); else pts[pts.length - 1] = end;
      for (let k = 0; k + 1 < pts.length; k++) street(pts[k], pts[k + 1], attrs);
      S.notes.push('An inherited road was laid over ground its terrain class excludes, to keep it joined to the City.');
      return true;
    };
    if(cfg.large || T.shore || T.relief) S.addRoute=addRoute;
    // Growth extends roadless ways out through walls laid later (growth.js); the same terrain router does it.
    if(T.imported) S.routeWay=(a,b,attrs,opt)=>addRoute(a,b,attrs,{...opt,mult:clearOfReserved()});
    // Land costs with the interiors of reserved squares and precincts closed: later links route round public ground.
    const clearOfReserved = () => {
      const mult = Float32Array.from(land);
      for (const r of S.reserved) {
        const xs = r.poly.map(p => p[0]), ys = r.poly.map(p => p[1]);
        for (let y = Math.max(0, Math.floor(Math.min(...ys) / c)); y <= Math.min(T.ny - 1, Math.floor(Math.max(...ys) / c)); y++) for (let x = Math.max(0, Math.floor(Math.min(...xs) / c)); x <= Math.min(nx - 1, Math.floor(Math.max(...xs) / c)); x++) {
          const i = y * nx + x; if (GM.pip(T.cx(i), T.cy(i), r.poly) && GM.distPoly(T.cx(i), T.cy(i), r.poly) > c) mult[i] = Infinity;
        }
      }
      return mult;
    };

    S.riverAccess=[];
    if(T.marketFounding)for(const bridge of L.sagaLocalRiverAccess(T,M)) {
      const path=astar(T,T.idx(...M),T.idx(...bridge.a),land,null,1);
      if(!path)continue;
      tributaryBridges.push(bridge);markBridge(bridge.a,bridge.b);refreshMult();
      street(bridge.a,bridge.b,{kind:'primary',bridge:true,episode:0,route:-1});
      if(!addRoute(M,bridge.a,{kind:'primary',episode:0,route:-1},{disc:1,truncate:false})||!addRoute(bridge.b,bridge.F,{kind:'primary',episode:0,route:-1},{disc:1,truncate:false}))throw new Error('City river access: a physical bridge cannot retain its dry approaches.');
      S.riverAccess.push(bridge);
      const reach=Math.min(1800,Math.sqrt(T.imported.target*1e6/Math.PI)*.5),axis=Math.atan2(bridge.axis[1],bridge.axis[0]);
      for(const angle of [axis+Math.PI,axis+Math.PI*.5,axis-Math.PI*.5]) {
        for(const share of [1,.75,.5]) {
          const p=[bridge.F[0]+Math.cos(angle)*reach*share,bridge.F[1]+Math.sin(angle)*reach*share],i=T.idx(...p);
          if(!T.canDev(i)||T.bank[i]!==bridge.bank)continue;
          if(addRoute(bridge.F,p,{kind:'primary',episode:0,route:-1},{disc:1,truncate:false,maxDetour:1.8}))break;
        }
      }
    }
    if(S.riverAccess.length)S.influences=[...(S.influences||[]),'river-crossing'];

    if (T.imported) {
      if (!inland && (!addRoute(M, B1, { kind: 'primary', episode: 0, route: -1 }, { disc: 1, truncate: true }) || !addRoute(B2, F, { kind: 'primary', episode: 0, route: -1 }, { disc: 1, truncate: true }))) throw new Error('Saga City import: bridgeheads cannot connect to the accepted centre.');
      const internalRadius = Math.sqrt(T.imported.target * 1e6 / Math.PI) * .85;
      if (!T.imported.roads.some(r => r.points.some(p => Math.hypot(p[0]-M[0],p[1]-M[1]) > internalRadius))) {
        // A City whose Region gives it no route out still has principal streets: the ways its own ground, history and
        // Profile justify, from the market towards the ground it can grow over. They seed the same roadside and
        // neighbourhood pipeline and end inside the holding, never at an invented Region entrance or frame edge.
        //  - Directions: 48 bearings are walked from the market. A bearing scores by the usable connected ground it
        //    reaches, its mean Saga slope friction and a waterside it leads to; the seed perturbs the choice more for
        //    Irregular streets than Regular ones.
        //  - Count: the Pattern's (a Market gathers more ways), more for a trading City or an ancient one, fewer for a
        //    young one (a street town along one through-way), more for a large one.
        //  - Order: Regular and planned founding lay the ways on the square's axes, Mixed leans towards them,
        //    Irregular ways bend once by a seeded offset. Cross links between neighbouring ways follow Regularity and
        //    Age; a young town has none. No fixed angle, count or ring is imposed.
        const radius = internalRadius, seedOf = T.imported.info.urbanSeed, unit = (...v) => L.hash(seedOf, ...v) / 4294967296;
        const axis = Math.atan2(nrm[1], nrm[0]), reg = cfg.regularity || 0, irr = cfg.irregularity ?? 1, axial = reg >= .8 || cfg.pattern === 'planned' || cfg.growth === 'planned';
        const rays = [];
        for (let k = 0; k < 48; k++) {
          const angle = axis + k * Math.PI / 24;
          let reach = 0, usable = 0, samples = 0, friction = 0, water = false;
          for (let d = 20; d <= radius * 1.15; d += 10) {
            const p = [M[0] + Math.cos(angle) * d, M[1] + Math.sin(angle) * d], i = T.idx(...p);
            if (i < 0 || Math.min(p[0], W - p[0], p[1], H - p[1]) < 80) break;
            samples++;
            if (T.canDev(i) && T.bank[i] === homeComponent) { usable++; friction += L.slopeFriction(T.slopeN[i] * L.SAGA_SLOPE.steep); if (usable / samples >= .8) reach = d; }
            // A way leads to the waterside, not across it.
            else if (T.water[i]) { water = true; break; }
            if (samples > 6 && usable / samples < .6) break;
          }
          const toAxis = Math.abs(Math.atan2(Math.sin(4 * (angle - axis)), Math.cos(4 * (angle - axis)))) / 4;
          rays.push({ k, angle, reach, water, axisGap: toAxis, score: Math.min(1, reach / radius) - .18 * (usable ? friction / usable : 9) + (water ? .12 : 0) + (reg > 0 && reg < .8 ? .2 * (1 - toAxis / (Math.PI / 4)) : 0) });
        }
        // A way follows a broad corridor of good ground, not one lucky bearing: scores are smoothed over the
        // neighbouring bearings, and the seed only breaks near-ties.
        const smooth = rays.map((r, k) => (rays[(k + 47) % 48].score + 2 * r.score + rays[(k + 1) % 48].score) / 4);
        rays.forEach((r, k) => { r.score = smooth[k] + .01 * unit(k, 211); });
        const count = Math.max(2, Math.min(cfg.large ? 7 : 5, ({ market: 3, waterfront: 2, fortress: 2, institutional: 2, planned: 4 }[cfg.pattern] || 3) + (cfg.character === 'trading' ? 1 : 0) + (cfg.age === 'ancient' || cfg.age === 'old' ? 1 : cfg.age === 'young' ? -1 : 0) + (cfg.large ? 2 : 0)));
        const gap = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
        const chosen = [], separation = Math.max(Math.PI * 2 / 9, .8 * Math.PI * 2 / count);
        const usable = rays.filter(r => r.reach >= Math.max(80, radius * .2)).sort((a, b) => b.score - a.score || a.k - b.k);
        const pool = usable.filter(r => !axial || r.axisGap < .01 || count > 4 && Math.abs(r.axisGap - Math.PI / 4) < .01);
        // Constrained ground (a stream dividing the holding, a narrow spur) may leave few long bearings. A town keeps at
        // least three ways where its ground allows, closer together if need be: its walls need gates and its growth access.
        const tips = [];
        // One way, built whole or not at all: a bend that succeeds before its last leg fails leaves no stub behind.
        const build = (r) => {
          const length = Math.min(radius, r.reach) * (1 - .12 * irr * unit(r.k, 223));
          let goal = null;
          for (let d = length; d >= 40 && !goal; d -= 10) { const p = [M[0] + Math.cos(r.angle) * d, M[1] + Math.sin(r.angle) * d], i = T.idx(...p); if (T.canDev(i) && T.bank[i] === homeComponent) goal = [T.cx(i), T.cy(i)]; }
          if (!goal) return false;
          const roadBefore = T.road.slice();
          const made = G.attempt(() => {
            let from = M;
            // Mixed and Irregular ways wander: seeded lateral offsets at a third and two thirds of their length, in
            // proportion to irregularity. Regular ways run straight where the ground allows.
            if (irr > .2 && length > 160) for (const [t, salt] of [[.34, 227], [.67, 239]]) {
              const off = (unit(r.k, salt) - .5) * 2 * .16 * length * irr, b = [M[0] + Math.cos(r.angle) * length * t - Math.sin(r.angle) * off, M[1] + Math.sin(r.angle) * length * t + Math.cos(r.angle) * off], i = T.idx(...b);
              if (T.canDev(i) && T.bank[i] === homeComponent && addRoute(from, [T.cx(i), T.cy(i)], { kind: 'primary', episode: 0, route: -1 }, { disc: 1, truncate: false, maxDetour: 1.6 })) from = [T.cx(i), T.cy(i)];
            }
            return addRoute(from, goal, { kind: 'primary', episode: 0, route: -1 }, { disc: 1, truncate: false, maxDetour: 1.6 }) || null;
          }, () => true);
          if (!made) { T.road.set(roadBefore); return false; }
          tips.push({ angle: r.angle, goal, k: r.k });
          return true;
        };
        // Constrained ground (a stream dividing the holding, a narrow spur) may leave few long bearings. A town keeps at
        // least three ways where its ground allows, closer together if need be: its walls need gates and its growth access.
        for (const [spacing, least, from] of [[separation, count, pool], [Math.PI * 5 / 18, Math.min(count, 3), usable]]) for (const r of from) {
          if (chosen.length >= least) break;
          if (chosen.includes(r) || chosen.some(c => gap(c.angle, r.angle) < spacing)) continue;
          // A young town's second way leaves the market roughly opposite its first: one through-street.
          if (cfg.recentExpansion && chosen.length === 1 && gap(chosen[0].angle, r.angle) < Math.PI * .75) continue;
          if (build(r)) chosen.push(r);
        }
        // Cross links between neighbouring ways, where Regularity and Age give a reason and the ground allows.
        const linking = cfg.recentExpansion ? 0 : Math.min(1, (axial ? 1 : reg > 0 ? .5 : .3) + (cfg.age === 'ancient' ? .2 : 0));
        tips.sort((a, b) => ((a.angle - axis) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - ((b.angle - axis) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI));
        for (let k = 0; k < tips.length && tips.length > 2; k++) {
          const a = tips[k], b = tips[(k + 1) % tips.length], g = gap(a.angle, b.angle);
          if (g < Math.PI * .28 || g > Math.PI * .85 || unit(a.k, b.k, 229) >= linking) continue;
          const rho = radius * (axial ? .55 : .4 + .3 * unit(a.k, b.k, 233));
          const at = t => { const p = [M[0] + Math.cos(t.angle) * rho, M[1] + Math.sin(t.angle) * rho], near = G.nearestOnEdges(p[0], p[1], 80, e => e.kind === 'primary' && !e.bridge && !e.plaza); return near ? [near.x, near.y] : null; };
          const pa = at(a), pb = at(b);
          if (!pa || !pb || Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < 80 || T.drySegment && !T.drySegment(...pa, ...pb)) continue;
          addRoute(pa, pb, { kind: 'secondary', episode: 0, route: -1, connector: true }, { disc: 1, truncate: false, maxDetour: 1.5, mult: clearOfReserved() });
        }
        S.roadlessWays = tips.map(t => ({ angle: t.angle, goal: t.goal }));
        S.notes.push('Roadless holding: ' + tips.length + ' internal principal ways from the market, chosen by ground, Profile and seed.');
      }
      let approaches = generalApproaches ? T.imported.roads.slice().sort((a,b) => ['primary','secondary','trail'].indexOf(a.class) - ['primary','secondary','trail'].indexOf(b.class)) : T.imported.roads;
      // The City's own arterials (imported, `cfg.arterials`). Region roads end at the City's point, so followed whole they
      // all met in the market as straight spokes. A City now lays a principal network of its own before any Region road
      // is routed: a collector ring of five to twelve irregular stations at about half its accepted radius, on buildable
      // home ground, and two to four main streets from the market out to ring stations, on bearings chosen to lie between
      // the Region roads rather than along them. Every Region road that ends at the City's point then keeps its frame
      // entrance and its inherited line as far as the City's edge and joins that network there (`hub`), never the market
      // itself. A Market foundation lets its foremost road line up with a main street on about four seeds in ten.
      const feeders = new Set(), toward = new Map(), cityReach = Math.sqrt(T.imported.target * 1e6 / Math.PI); let hub = null;
      // The graph nodes joined to the market by streets as they stand.
      const marketReach = () => { const seen = new Set(), start = G.findNode(M[0], M[1], 3) || (() => { const near = G.nearestOnEdges(M[0], M[1], 60); return near ? G.nodes[near.e.a] : null; })();
        if (!start) return seen; const stack = [start.id]; seen.add(start.id);
        while (stack.length) { const id = stack.pop(); for (const e of G.nodes[id].e) { const to = e.a === id ? e.b : e.a; if (!seen.has(to)) { seen.add(to); stack.push(to); } } }
        return seen; };
      if (cfg.arterials && cityReach >= 140) {
        const home = T.bank[T.idx(...M)], land0 = T.landComponent ? T.landComponent[T.idx(...M)] : undefined, ends = [];
        const gap = (a, b) => { const d = Math.abs(a - b) % (2 * Math.PI); return d > Math.PI ? 2 * Math.PI - d : d; };
        for (const road of approaches) {
          if (road.entrances.length > 1) continue;
          const p = road.entrances.length ? road.entrances[0].point : road.points[0], first = Math.hypot(p[0] - road.points[0][0], p[1] - road.points[0][1]) < Math.hypot(p[0] - road.points[road.points.length - 1][0], p[1] - road.points[road.points.length - 1][1]);
          const tail = first ? road.points[road.points.length - 1] : road.points[0], i = T.idx(...(landingAt(p) || p));
          if (Math.hypot(tail[0] - T.imported.M[0], tail[1] - T.imported.M[1]) > 60 && Math.hypot(tail[0] - M[0], tail[1] - M[1]) > 60) continue;
          if (i < 0 || land0 !== undefined && T.landComponent[i] !== land0 || !inland && T.bank[i] === S.farBank || Math.hypot(p[0] - M[0], p[1] - M[1]) < cityReach * .9) continue;
          // `arrive`: the bearing from the market at which the road reaches the City's edge (1.1 radii), which a bending road's
          // frame entrance does not give.
          const line = first ? road.points : road.points.slice().reverse(); let at = p;
          walk: for (let k = 0; k + 1 < line.length; k++) { const a = line[k], b = line[k + 1], steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 20));
            for (let q = 0; q <= steps; q++) { const x = a[0] + (b[0] - a[0]) * q / steps, y = a[1] + (b[1] - a[1]) * q / steps; if (Math.hypot(x - M[0], y - M[1]) <= Math.max(140, cityReach * 1.1)) { at = [x, y]; break walk; } } }
          ends.push({ road, angle: Math.atan2(p[1] - M[1], p[0] - M[0]), arrive: Math.atan2(at[1] - M[1], at[0] - M[0]) });
        }
        if (ends.length) {
          const seedOf = T.imported.info.urbanSeed, unit = (a, b) => L.hash(seedOf, a, b) / 4294967296;
          const rho = cityReach * (.46 + .14 * unit(3, 263)), count = Math.max(5, Math.min(12, Math.round(2 * Math.PI * rho / 320))), phase = unit(5, 269) * 2 * Math.PI / count, ring = [];
          for (let k = 0; k < count; k++) {
            const angle = phase + k * 2 * Math.PI / count + (unit(k, 281) - .5) * Math.PI / count, r = rho * (.82 + .36 * unit(k, 271)); let point = null;
            for (const f of [1, .85, .7, .55]) { const q = [M[0] + Math.cos(angle) * r * f, M[1] + Math.sin(angle) * r * f], i = T.idx(...q);
              if (i >= 0 && T.canDev(i) && T.bank[i] === home && (land0 === undefined || T.landComponent[i] === land0) && Math.min(q[0], q[1], W - q[0], H - q[1]) > 80 && T.riverDist[i] > 30) { point = [T.cx(i), T.cy(i)]; break; } }
            ring.push(point ? { angle, point } : null);
          }
          for (let k = 0; k < count; k++) {
            const a = ring[k], b = ring[(k + 1) % count]; if (!a || !b || T.drySegment && !T.drySegment(...a.point, ...b.point)) continue;
            if (addRoute(a.point, b.point, { kind: 'secondary', episode: 0, route: -1, connector: true }, { disc: 1, truncate: false, maxDetour: 1.5 })) a.joined = b.joined = true;
          }
          const stations = ring.filter(p => p && p.joined);
          if (stations.length >= 3) {
            const want = cfg.recentExpansion ? 2 : cityReach > 700 ? 4 : 3, chosen = [];
            const foremost = ends.slice().sort((a, b) => ['primary', 'secondary', 'trail'].indexOf(a.road.class) - ['primary', 'secondary', 'trail'].indexOf(b.road.class))[0];
            // About half the main streets are laid toward a Region road, foremost roads first, so that road and main street meet
            // end to end across the ring; the rest take the widest gaps between the roads, as before. (A Market foundation's
            // first main street already did this on four seeds in ten; that draw is kept so its Cities keep their first choice.)
            if (cfg.pattern === 'market' && unit(7, 277) < .4) { const p = stations.slice().sort((a, b) => gap(a.angle, foremost.angle) - gap(b.angle, foremost.angle))[0]; chosen.push(p); p.toward = foremost; }
            const order = ends.slice().sort((a, b) => ['primary', 'secondary', 'trail'].indexOf(a.road.class) - ['primary', 'secondary', 'trail'].indexOf(b.road.class) || unit(Math.round(Math.cos(a.arrive) * 1000), 283) - unit(Math.round(Math.cos(b.arrive) * 1000), 283));
            for (const e of order) { if (chosen.length >= Math.ceil(want / 2)) break;
              const p = stations.filter(o => !chosen.includes(o) && gap(o.angle, e.arrive) < Math.PI * 1.2 / count && !chosen.some(c => gap(c.angle, o.angle) < Math.PI * .3)).sort((a, b) => gap(a.angle, e.arrive) - gap(b.angle, e.arrive))[0];
              if (p && !chosen.some(c => c.toward === e)) { chosen.push(p); p.toward = e; } }
            const ranked = stations.map(p => ({ p, clear: Math.min(...ends.map(e => gap(e.angle, p.angle))) + .3 * unit(Math.round(p.point[0] / 40), Math.round(p.point[1] / 40)) })).sort((a, b) => b.clear - a.clear);
            for (const spacing of [Math.PI * .45, Math.PI * .3]) for (const { p } of ranked) { if (chosen.length >= want) break; if (chosen.includes(p) || chosen.some(o => gap(o.angle, p.angle) < spacing)) continue; chosen.push(p); }
            let ways = 0;
            for (const p of chosen) if (addRoute(M, p.point, { kind: 'primary', episode: 0, route: -1 }, { disc: 1, truncate: false, maxDetour: 1.7 })) { ways++; p.main = true; }
            // A main street laid between the roads would stop at the ring, a wide street ending on a collector. It runs on
            // through its station to the City's edge on its own bearing, where the ground allows, and ends at the first road it
            // meets or as the way out of town. One laid toward a road ends where that road joins it.
            for (const p of chosen) { if (!p.main || p.toward) continue;
              const reach = Math.hypot(p.point[0] - M[0], p.point[1] - M[1]), bearing = Math.atan2(p.point[1] - M[1], p.point[0] - M[0]);
              for (const f of [1, .9, .8]) { const d = cityReach * f; if (d < reach + 60) break;
                const q = [M[0] + Math.cos(bearing) * d, M[1] + Math.sin(bearing) * d], i = T.idx(...q);
                if (i < 0 || !T.canDev(i) || T.bank[i] !== home || land0 !== undefined && T.landComponent[i] !== land0 || Math.min(q[0], q[1], W - q[0], H - q[1]) < 80 || T.riverDist[i] <= 30) continue;
                if (addRoute(p.point, [T.cx(i), T.cy(i)], { kind: 'primary', episode: 0, route: -1 }, { disc: 1, truncate: false, maxDetour: 1.4 })) break; } }
            // The ring is open wherever water or a long detour parted two stations, so it can stand in pieces. A piece no
            // main street reaches is first joined to a reached station by another collector; a station that still has no
            // street to the market is not offered to any road. (A road joined to such a piece would be a detached
            // network, discarded later with its entrance.)
            const reached = () => { const seen = marketReach(); return p => { const N = G.findNode(p.point[0], p.point[1], 3); return !!N && seen.has(N.id); }; };
            if (ways) {
              let on = reached();
              for (const p of stations) { if (on(p)) continue;
                const near = stations.filter(o => on(o)).sort((a, b) => Math.hypot(a.point[0] - p.point[0], a.point[1] - p.point[1]) - Math.hypot(b.point[0] - p.point[0], b.point[1] - p.point[1]))[0];
                if (near && addRoute(p.point, near.point, { kind: 'secondary', episode: 0, route: -1, connector: true }, { disc: 1, truncate: false, maxDetour: 2 })) on = reached(); }
              const live = stations.filter(on); stations.length = 0; stations.push(...live);
            }
            if (ways && stations.length) { hub = stations; for (const e of ends) { feeders.add(e.road.id); const p = stations.find(o => o.main && o.toward === e); if (p) toward.set(e.road.id, p); } S.notes.push('City arterials: a collector ring of ' + stations.length + ' stations and ' + ways + ' main streets from the market; ' + ends.length + ' inherited roads join them at the City’s edge.'); }
          }
        }
      }
      // An inherited road's own crossings. A Region road is a line that exists: where one of its straight legs crosses a
      // channel that no accepted crossing spans, and the way round by land is more than 1.3 times the leg (and 200 m
      // longer), the road is carried over the water where its own line crosses it, as a bridge between the nearest
      // buildable points either side, and the leg is routed bank by bank. Without this a road junction lying between
      // two streams and the frame had no way out but round the streams' heads, across the whole map. Standing water
      // (sea, lake) is never bridged, only channels, and only on the inherited line itself.
      const legOf = (p, q, attrs) => {
        const direct = Math.hypot(q[0] - p[0], q[1] - p[1]), go = () => addRoute(p, q, attrs, { disc: .45, truncate: false });
        if (!cfg.arterials || !T.channels || direct < 30) return go();
        const found = astar(T, T.idx(...p), T.idx(...q), land, null, 1); let run = Infinity;
        if (found) { run = 0; for (let k = 1; k < found.length; k++) run += Math.hypot(T.cx(found[k]) - T.cx(found[k - 1]), T.cy(found[k]) - T.cy(found[k - 1])); }
        if (run <= Math.max(direct * 1.3, direct + 200)) return go();
        const at = d => [p[0] + (q[0] - p[0]) * d / direct, p[1] + (q[1] - p[1]) * d / direct], wet = d => { const i = T.idx(...at(d)); return i < 0 || !!T.water[i]; }, dry = d => { const i = T.idx(...at(d)); return i >= 0 && T.canDev(i); };
        const spans = [];
        for (let d = 0; d <= direct; d += 2) {
          if (!wet(d)) continue;
          let d0 = d, d1 = d; while (d1 + 2 <= direct && wet(d1 + 2)) d1 += 2;
          let a = null, b = null;
          for (let back = d0 - 12; back >= Math.max(0, d0 - 80) && !a; back -= 4) if (dry(back)) a = at(back);
          for (let on = d1 + 12; on <= Math.min(direct, d1 + 80) && !b; on += 4) if (dry(on)) b = at(on);
          if (!a && dry(0) && d0 <= 12) a = p.slice(); if (!b && dry(direct) && direct - d1 <= 12) b = q.slice();
          if (!a || !b || T.dryStandingSegment && !T.dryStandingSegment(...a, ...b)) return go();
          const held = tributaryBridges.find(c => [c.a, c.b].every(e => GM.ptSeg(...e, ...a, ...b).d < 30) || [a, b].every(e => GM.ptSeg(...e, c.a[0], c.a[1], c.b[0], c.b[1]).d < 30));
          spans.push(held ? { a: Math.hypot(held.a[0] - p[0], held.a[1] - p[1]) <= Math.hypot(held.b[0] - p[0], held.b[1] - p[1]) ? held.a : held.b, b: Math.hypot(held.a[0] - p[0], held.a[1] - p[1]) <= Math.hypot(held.b[0] - p[0], held.b[1] - p[1]) ? held.b : held.a, held: true } : { a, b });
          d = d1 + 80;
        }
        if (!spans.length) return go();
        let ok = true, from = p;
        for (const span of spans) {
          if (!span.held) { const bridge = { a: span.a, b: span.b, name: 'Inherited road crossing', road: attrs.inherited };
            tributaryBridges.push(bridge); markBridge(bridge.a, bridge.b); refreshMult(); street(bridge.a, bridge.b, { kind: 'primary', bridge: true, episode: 0, route: -1 });
            S.notes.push('An inherited road was carried over a channel on its own line.'); }
          if (Math.hypot(span.a[0] - from[0], span.a[1] - from[1]) > 1) ok = addRoute(from, span.a, attrs, { disc: .45, truncate: false, planned: true }) && ok;
          from = span.b;
        }
        if (Math.hypot(q[0] - from[0], q[1] - from[1]) > 1) ok = addRoute(from, q, attrs, { disc: .45, truncate: false, planned: true }) && ok;
        return ok;
      };
      // Adapted generation (generate.js) keeps every inherited road and its frame entrance and frees only its path
      // inside the map: a lead or bend the ground refuses is given up and the road is routed over the ground there is.
      const lenient = !!T.imported.adapt;
      for (const road of approaches) for (const entrance of road.entrances.length ? road.entrances.slice(0, 1) : [{ point: road.points[0], entering: true, internal: true,
        direction: (() => { const a = road.points[0], b = road.points[1], d = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; })() }]) {
        const p = entrance.point, id = S.routes.length;
        const localMarket=T.landComponent && T.landComponent[T.idx(...p)]!==T.landComponent[T.idx(...M)] ? S.islands.find(a=>a.land===T.landComponent[T.idx(...p)])?.M : M;
        if(!localMarket)throw new Error('City geography: inherited approach reaches a land component outside the limited developed holdings.');
        const attrs = { kind: road.class === 'primary' ? 'primary' : 'secondary', episode: 0, route: id, ...(generalApproaches ? { inherited: road.id, sourceClass: road.class } : {}) };
        const name = L.compass(p[0] - M[0], p[1] - M[1]) + ' road ' + (id + 1);
        const landing = landingAt(p), far = !inland && T.bank[T.idx(...(landing || p))] === S.farBank;
        const bridgeEnd=p=>tributaryBridges.some(b=>Math.hypot(p[0]-b.a[0],p[1]-b.a[1])<.01||Math.hypot(p[0]-b.b[0],p[1]-b.b[1])<.01);
        if (!T.canDev(T.idx(...p))&&!bridgeEnd(p)) throw new Error('Saga City import: inherited road entrance is on excluded ground: ' + road.id);
        // Keep accepted bends and initial physical approach bearing. Terrain routing may
        // refine each corridor, crossing water only on the deliberately accepted bridge.
        const forward = Math.hypot(p[0] - road.points[0][0], p[1] - road.points[0][1]) < Math.hypot(p[0] - road.points[road.points.length - 1][0], p[1] - road.points[road.points.length - 1][1]);
        const corridor = tributaryBridges.length ? road.points.flatMap((p, leg) => [p, ...tributaryBridges.filter(b => b.road === road.id && b.leg === leg).flatMap(b => [b.a, b.b])]) : road.points;
        const waypoints = forward ? corridor.slice() : corridor.slice().reverse();
        // Region roads end at the geographical City point. If refined ground
        // moves its square locally, route that final access to the usable square
        // rather than forcing a street through the now-excluded source point.
        if (inland) for (let k = 1; k < waypoints.length; k++) {
          if (Math.hypot(waypoints[k][0] - T.imported.M[0], waypoints[k][1] - T.imported.M[1]) < .05) waypoints[k] = M.slice();
        }
        const sign = entrance.entering ? 1 : -1;
        let approachLength = Math.min(60, Math.hypot(waypoints[1][0] - p[0], waypoints[1][1] - p[1]) / 2);
        if (generalApproaches) approachLength = entrance.internal ? 0 : Math.min(60, Math.hypot(waypoints[1][0]-p[0],waypoints[1][1]-p[1]));
        if(cfg.large&&bridgeEnd(p)&&!T.canDev(T.idx(...p)))approachLength=0;
        // Fine City ground may exclude part of a coarse Region corridor. Keep
        // its entrance/bearing, then let the existing router avoid that ground.
        if (landing) approachLength = 0;
        else if (inland) for (let d = 0; d <= approachLength; d += 2) {
          if (T.canDev(T.idx(p[0] + entrance.direction[0] * sign * d, p[1] + entrance.direction[1] * sign * d))) continue;
          approachLength = d - 4; break;
        }
        if (inland && !landing && !entrance.internal && approachLength < (generalApproaches ? 4 : c)&&!(cfg.large&&bridgeEnd(p))) { if (!lenient) throw new Error('Saga City import: inherited road has no usable inward approach: ' + road.id); approachLength = 0; }
        if (lenient && approachLength > 0) for (let d = 0; d <= approachLength; d += 2) if (!T.canDev(T.idx(p[0] + entrance.direction[0] * sign * d, p[1] + entrance.direction[1] * sign * d))) { approachLength = 0; break; }
        const lead = landing || [p[0] + entrance.direction[0] * sign * approachLength, p[1] + entrance.direction[1] * sign * approachLength];
        if (!landing) for (let d = 0; d <= approachLength; d += 2) if (!T.canDev(T.idx(p[0] + entrance.direction[0] * sign * d, p[1] + entrance.direction[1] * sign * d))&&!(cfg.large&&!approachLength&&bridgeEnd(p))) throw new Error('Saga City import: inherited approach direction runs into water or excluded ground: ' + road.id);
        if (approachLength) street(p, lead, attrs);
        waypoints[0] = lead;
        // Its bridge to the bank is the road's own first stretch, and so is the one it leaves the frame by at its other end.
        if (landing) { street(p, landing, { ...attrs, bridge: true }); waypoints.splice(1, 1); }
        const leaving = waypoints.length > 1 && landingAt(waypoints[waypoints.length - 1]);
        if (leaving) street(leaving, waypoints.pop(), { ...attrs, bridge: true });
        // A feeder follows its inherited line only as far as the City's edge (1.1 accepted radii from the market) or the
        // last buildable point of the bank it entered on, whichever comes first: the Region's line runs on to the City's
        // point, which may lie across water, and following it there sent roads round by whatever crossing existed. From
        // that point it makes for the nearest ring station of its own bank, or, on a bank the ring does not reach, the
        // nearest street the City already has there (a bridgehead); the router ends it at the first street it meets.
        let junction = null, rest = null;
        if (hub && feeders.has(road.id)) {
          const edge = Math.max(140, cityReach * 1.1), out = q => Math.hypot(q[0] - M[0], q[1] - M[1]), bank = T.bank[T.idx(...waypoints[0])];
          const good = q => { const i = T.idx(...q); return i >= 0 && T.canDev(i) && T.bank[i] === bank; };
          let cut = null, last = { k: 0, q: null };
          if (out(waypoints[0]) <= edge) cut = last;
          for (let k = 0; k + 1 < waypoints.length && !cut; k++) {
            const p0 = waypoints[k], p1 = waypoints[k + 1], steps = Math.max(1, Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 20));
            for (let n = 1; n <= steps; n++) {
              const q = [p0[0] + (p1[0] - p0[0]) * n / steps, p0[1] + (p1[1] - p0[1]) * n / steps];
              if (!good(q)) { if (T.bank[T.idx(...q)] !== bank && T.bank[T.idx(...q)] || T.water[T.idx(...q)]) { cut = last; break; } continue; }
              last = { k, q }; if (out(q) <= edge) { cut = last; break; }
            }
          }
          if (cut) {
            const from = cut.q || waypoints[0], near = (list, at) => list.slice().sort((u, v) => Math.hypot(at(u)[0] - from[0], at(u)[1] - from[1]) - Math.hypot(at(v)[0] - from[0], at(v)[1] - from[1]))[0];
            const own = hub.filter(p => T.bank[T.idx(...p.point)] === bank);
            // The main street laid toward this road is its join, where that is no more than half as far again as the nearest station.
            const mine = toward.get(road.id), span = q => Math.hypot(q[0] - from[0], q[1] - from[1]);
            if (own.length) { junction = near(own, p => p.point).point; if (mine && own.includes(mine) && span(mine.point) <= span(junction) * 1.5 + 40) junction = mine.point; }
            else { const held = G.nodes.filter(N => N.e.length && !N.e.some(e => e.route === id) && T.bank[T.idx(N.x, N.y)] === bank && Math.hypot(N.x - M[0], N.y - M[1]) < cityReach * 2.2); if (held.length) { const N = near(held, N => [N.x, N.y]); junction = [N.x, N.y]; } }
            // `rest` keeps the inherited path beyond the cut, with the road's own crossings, in case the turn cannot be made.
            if (junction) { rest = waypoints.slice(cut.k + 1); waypoints.length = cut.k + 1; if (cut.q && Math.hypot(cut.q[0] - waypoints[cut.k][0], cut.q[1] - waypoints[cut.k][1]) > 5) waypoints.push(cut.q); }
          }
        }
        let ok = true;
        for (let k = 0; k + 1 < waypoints.length; k++) {
          if(cfg.large&&Math.hypot(waypoints[k][0]-waypoints[k+1][0],waypoints[k][1]-waypoints[k+1][1])<1e-8)continue;
          if (!T.canDev(T.idx(...waypoints[k + 1]))&&!bridgeEnd(waypoints[k+1])) { if (!lenient || k + 2 >= waypoints.length) throw new Error('Saga City import: an inherited road bend is on excluded ground: ' + road.id); waypoints.splice(k + 1, 1); k--; continue; }
          ok = legOf(waypoints[k], waypoints[k + 1], attrs) && ok;
        }
        const end = waypoints[waypoints.length - 1], former = far ? F : localMarket, last = generalApproaches ? attrs : { kind: 'primary', episode: 0, route: id };
        // The turn onto the City's network may not wander: beyond 1.6 times the direct way the road keeps on toward the market instead.
        let tail = end;
        if (junction && !addRoute(end, junction, last, { disc: .45, truncate: true, maxDetour: 1.6 })) {
          // The turn would wander: the road keeps its whole inherited path instead, crossing water where that path does.
          junction = null;
          for (const next of rest) { if (Math.hypot(next[0] - tail[0], next[1] - tail[1]) < 1e-6) continue; if (!T.canDev(T.idx(...next)) && !bridgeEnd(next)) continue; ok = legOf(tail, next, attrs) && ok; tail = next; }
        }
        // A road that ends at a junction with another Region road, away from the City's point, is carried on by that
        // road: each such stub was led to the market on its own, as parallel roads across the map.
        const shared = cfg.arterials && Math.hypot(tail[0] - M[0], tail[1] - M[1]) > cityReach * 1.3 && T.imported.roads.some(o => o !== road && [o.points[0], o.points[o.points.length - 1]].some(q => Math.hypot(q[0] - tail[0], q[1] - tail[1]) < 1));
        if (!junction && !shared && Math.hypot(tail[0] - former[0], tail[1] - former[1]) > 10) ok = addRoute(tail, former, last, { disc: .45, truncate: !(T.shore || T.relief) }) && ok;
        // The path could not be kept: the road is routed once more from its entrance over whatever ground joins it to the City.
        if (!ok && lenient) ok = addRoute(lead, former, last, { disc: .45, truncate: true }) || forceRoute(lead, former, attrs);
        S.routes.push({ id, name, far, ang: Math.atan2(p[1] - M[1], p[0] - M[0]), weight: road.class === 'primary' ? 1 : .7, connected: ok });
        if (!entrance.internal) S.entrances.push({ id, name, x: p[0], y: p[1], bank: far ? 'far' : 'main', connected: ok, source: road.id, direction: entrance.direction.slice() });
        for (const other of road.entrances.slice(1)) S.entrances.push({ id, name, x: other.point[0], y: other.point[1], bank: !inland && T.bank[T.idx(...other.point)] === S.farBank ? 'far' : 'main', connected: ok, source: road.id, direction: other.direction.slice() });
        if (!ok) throw new Error('Saga City import: inherited approach could not be connected: ' + road.id);
      }
      // Two Region roads that meet at a near-coincident junction can leave a stub of street under 4 m between their
      // nodes: a degenerate edge, which fails planarity and refused the whole City. Where one end of such a stub has only
      // one other street, that street is re-attached to the stub's other node and the stub disappears. Bridges and
      // squares are never touched, and nothing moves by more than the stub's own length.
      if (cfg.arterials) for (const e of G.edges.slice()) {
        if (e.dead || e.bridge || e.plaza || G.len(e) >= 4) continue;
        const end = [e.a, e.b].find(v => G.nodes[v].e.length === 2 && !G.nodes[v].e.some(o => o !== e && (o.bridge || o.plaza)));
        if (end === undefined) continue;
        const keep = end === e.a ? e.b : e.a, other = G.nodes[end].e.find(o => o !== e), far = other.a === end ? other.b : other.a, attrs = G.attrsOf(other);
        if (far === keep || S.entrances.some(q => Math.hypot(q.x - G.nodes[end].x, q.y - G.nodes[end].y) < .01)) continue;
        G.removeEdge(e); G.removeEdge(other); G.addEdge(keep, far, attrs);
      }
      // No inherited road may stand apart from the market's streets: a detached network is discarded later, and its road
      // and entrance with it. A road on the market's land that is not joined is led on from its innermost point to the
      // first street of the City it meets, and failing that straight to the market over any dry ground.
      if (cfg.arterials) for (const route of S.routes) {
        if (route.far) continue;
        const apart = seen => { let best = null; for (const e of G.edges) { if (e.dead || e.route !== route.id) continue; for (const v of [e.a, e.b]) { if (seen.has(v)) return null; const N = G.nodes[v], d = Math.hypot(N.x - M[0], N.y - M[1]); if (!best || d < best.d) best = { d, point: [N.x, N.y] }; } } return best; };
        let loose = apart(marketReach()); if (!loose) continue;
        const i = T.idx(...loose.point); if (i < 0 || T.landComponent && T.landComponent[i] !== T.landComponent[T.idx(...M)]) continue;
        addRoute(loose.point, M, { kind: 'primary', episode: 0, route: route.id }, { disc: .45, truncate: true });
        loose = apart(marketReach()); if (loose) addRoute(loose.point, M, { kind: 'primary', episode: 0, route: route.id }, { disc: 1, truncate: false }) || forceRoute(loose.point, M, { kind: 'primary', episode: 0, route: route.id });
        S.notes.push('An inherited road stood apart from the City’s streets and was led on to join them.');
      }
      // Rank continuity. A Region road that joins the ring on a collector would become a side street there. The collector
      // stretches on each road's shortest way to the market over the principal network (a collector counting half as long
      // again as a main street) are promoted to main streets, so every inherited road has an unbroken way of main rank to
      // the market. Geometry is untouched: only the rank of streets already laid changes.
      if (cfg.arterials && hub) {
        const start = G.findNode(M[0], M[1], 3) || (() => { const near = G.nearestOnEdges(M[0], M[1], 60); return near ? G.nodes[near.e.a] : null; })();
        if (start) {
          const dist = new Map([[start.id, 0]]), via = new Map(), done = new Set();
          for (;;) { let at = -1, best = Infinity; for (const [v, d] of dist) if (!done.has(v) && d < best) { best = d; at = v; } if (at < 0) break; done.add(at);
            for (const e of G.nodes[at].e) { if (e.dead) continue; const to = e.a === at ? e.b : e.a, d = best + G.len(e) * (e.kind === 'primary' || e.route >= 0 ? 1 : 1.5); if (d < (dist.get(to) ?? Infinity)) { dist.set(to, d); via.set(to, e); } } }
          let promoted = 0;
          for (const route of S.routes) { if (route.far) continue; let from = -1, best = Infinity;
            for (const e of G.edges) if (!e.dead && e.route === route.id) for (const v of [e.a, e.b]) if ((dist.get(v) ?? Infinity) < best) { best = dist.get(v); from = v; }
            for (let v = from, e; v >= 0 && (e = via.get(v)); v = e.a === v ? e.b : e.a) if (e.kind === 'secondary' && !e.bridge && !e.plaza) { e.kind = 'primary'; promoted += G.len(e); } }
          if (promoted >= 1) S.notes.push('City arterials: ' + Math.round(promoted) + ' m of collector on the inherited roads’ ways to the market were made main streets.');
        }
      }
      // Town bridges (imported channels). A stream or small river is no edge of a town: it runs through it, and the town
      // bridges it. Streets otherwise never cross water, so ground the City grew over beyond a stream had no street,
      // was discarded as unserved, and left the City squeezed between its streams. Along every channel no wider than
      // a wall can span (`L.WALL_WATER.river`) within 1.25 accepted radii of the market, a bridge is laid square to the
      // channel about every 170 to 300 m, nearest the market first: between buildable points 26 to 86 m from each bank (clear of the quay line 16 m from the water, which then meets the bridge well away from its ends),
      // crossing that one channel once and no standing water, where a bank already reached from the market has no way
      // round by land shorter than three spans and 150 m. Each is a real street: joined on its near side to the first
      // City street toward the market, and led on beyond its far bank for 80 to 170 m (or to the first street there), so
      // growth and local streets continue across. A bridge whose approaches cannot be laid is not built. Bridges are
      // chosen by a positional hash, never the sequential stream, and add no Region road or frame entrance.
      const townChannels = L.cityChannels && L.cityChannels(T);
      if (townChannels && L.WALL_WATER) {
        const seedOf = T.imported.info.urbanSeed, unit = (a, b) => L.hash(seedOf, a, b) / 4294967296, far = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1]);
        const reach = Math.max(260, cityReach * 1.25), spacing = Math.max(170, Math.min(300, cityReach * .4)), most = Math.max(2, Math.min(16, Math.round(cityReach / 90)));
        const attrs = { kind: 'secondary', episode: 0, route: -1, connector: true };
        const routed = (p, q) => { const path = astar(T, T.idx(...p), T.idx(...q), land, null, 1); if (!path) return Infinity; let run = 0; for (let k = 1; k < path.length; k++) run += Math.hypot(T.cx(path[k]) - T.cx(path[k - 1]), T.cy(path[k]) - T.cy(path[k - 1])); return run; };
        const candidates = [];
        for (const R of townChannels) { let run = 60; for (let k = 0; k + 1 < R.length; k++) { const a = R[k], b = R[k + 1], length = Math.hypot(b.x - a.x, b.y - a.y); run += length; if (run < 60 || !(length > 0)) continue;
          const p = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, hw: Math.max(a.hw, b.hw), tx: (b.x - a.x) / length, ty: (b.y - a.y) / length }, d = Math.hypot(p.x - M[0], p.y - M[1]);
          if (p.hw * 2 > L.WALL_WATER.river || d > reach || d < 40) continue;
          run = 0; candidates.push({ p, order: d + spacing * .5 * unit(Math.round(p.x / 20), Math.round(p.y / 20) + 307) }); } }
        candidates.sort((a, b) => a.order - b.order || a.p.x - b.p.x || a.p.y - b.p.y);
        const built = []; let tried = 0;
        for (const { p } of candidates) {
          if (built.length >= most || tried >= most * 4) break;
          const at = [p.x, p.y];
          if (built.some(q => far(q, at) < spacing) || [...(inland ? [] : [{ a: B1, b: B2 }]), ...tributaryBridges].some(q => GM.ptSeg(...at, ...q.a, ...q.b).d < spacing * .7)) continue;
          // A graph without centimetre precision snaps a new street's ends to any node or edge within 3 m (`insertSegment`),
          // which would move a bridge end off the bridge recorded in `S.bridges`. Its ends are chosen where nothing snaps.
          const snaps = q => !G.precision && !!(G.findNode(...q, 3) || G.nearestOnEdges(...q, 3));
          const side = sign => { for (let d = p.hw + 26; d <= p.hw + 86; d += 4) { const q = [p.x - p.ty * d * sign, p.y + p.tx * d * sign], i = T.idx(...q);
            if (i >= 0 && T.canDev(i) && T.canDev(T.idx(p.x - p.ty * (d + 8) * sign, p.y + p.tx * (d + 8) * sign)) && Math.min(q[0], q[1], W - q[0], H - q[1]) > 80 && !snaps(q)) return q; } return null; };
          const a = side(1), b = side(-1); if (!a || !b || T.dryStandingSegment && !T.dryStandingSegment(...a, ...b)) continue;
          if (!G.precision && G.query(Math.min(a[0], b[0]) - 3, Math.min(a[1], b[1]) - 3, Math.max(a[0], b[0]) + 3, Math.max(a[1], b[1]) + 3).some(e => [e.a, e.b].some(id => GM.ptSeg(G.nodes[id].x, G.nodes[id].y, ...a, ...b).d < 3))) continue;
          let lines = 0; for (const r of townChannels) for (let q = 0; q + 1 < r.length; q++) if (GM.segInt(...a, ...b, r[q].x, r[q].y, r[q + 1].x, r[q + 1].y)) lines++;
          if (lines !== 1) continue;
          tried++;
          const span = far(a, b), way = [routed(a, M), routed(b, M)];
          if (!Number.isFinite(Math.min(...way)) || routed(a, b) <= span * 3 + 150) continue;
          const [near, beyond] = way[0] <= way[1] ? [a, b] : [b, a], axis = [(beyond[0] - near[0]) / span, (beyond[1] - near[1]) / span];
          const roadBefore = T.road.slice(), bridgeBefore = T.bridge.slice(), held = tributaryBridges.length;
          // The ends and approaches are found on the planning raster, where a bank cell can read as buildable while the
          // channel's own outline still reaches it. An approach is a street like any other and is held to the same water
          // proof as the final check (`T.drySegment`); a bridge with an approach over water is not built.
          const approachesDry = from => !T.drySegment || G.edges.slice(from).every(e => e.dead || e.bridge || T.drySegment(G.nodes[e.a].x, G.nodes[e.a].y, G.nodes[e.b].x, G.nodes[e.b].y));
          const made = G.attempt(() => {
            const from = G.edges.length;
            tributaryBridges.push({ a: near, b: beyond, name: 'Town bridge' }); markBridge(near, beyond); refreshMult();
            street(near, beyond, { kind: 'secondary', bridge: true, episode: 0, route: -1 });
            if (!addRoute(near, M, attrs, { disc: .45, truncate: true })) return null;
            for (const length of [170, 120, 80]) { const g = [beyond[0] + axis[0] * length, beyond[1] + axis[1] * length], i = T.idx(...g);
              if (i < 0 || !T.canDev(i) || Math.min(g[0], g[1], W - g[0], H - g[1]) < 80) continue;
              if (addRoute(beyond, [T.cx(i), T.cy(i)], attrs, { disc: 1, truncate: true, maxDetour: 1.6 })) return approachesDry(from) || null; }
            return null;
          }, () => true);
          if (!made) { T.road.set(roadBefore); T.bridge.set(bridgeBefore); tributaryBridges.length = held; refreshMult(); continue; }
          for (let i = 0; i < n; i++) if (T.bridge[i] && !bridgeBefore[i]) T.townBridge[i] = 1;
          built.push(at);
        }
        if (built.length) S.notes.push('Town bridges: ' + built.length + ' over the streams that run through the City.');
      }
    } else {
    // --- Regional entrances on the map boundary.
    const cand = [];
    const tryCand = (x, y) => {
      const i = T.idx(x, y);
      if (i < 0 || !T.canDev(i) || T.riverDist[i] < 200) return;
      if (T.bank[i] === S.mainBank || T.bank[i] === S.farBank) cand.push({ x, y, bank: T.bank[i] });
    };
    for (let x = 60; x <= W - 60; x += 60) { tryCand(x, 6); tryCand(x, H - 6); }
    for (let y = 60; y <= H - 60; y += 60) { tryCand(6, y); tryCand(W - 6, y); }
    // An approach is only kept if the terrain lets it reach its centre fairly directly.
    const direct = (p, anchor) => {
      const path = astar(T, T.idx(p.x, p.y), T.idx(anchor[0], anchor[1]), land, null, 1);
      if (!path) return false;
      let len = 0;
      for (let k = 1; k < path.length; k++) len += Math.hypot(T.cx(path[k]) - T.cx(path[k - 1]), T.cy(path[k]) - T.cy(path[k - 1]));
      return len <= 1.3 * Math.hypot(p.x - anchor[0], p.y - anchor[1]);
    };
    const pickEntrances = (bank, anchor, count) => {
      const pool = cand.filter((p) => p.bank === bank).map((p) => ({ p, ang: Math.atan2(p.y - anchor[1], p.x - anchor[0]) }));
      const chosen = [];
      for (let k = 0; k < count; k++) {
        let best = null;
        for (const q of pool) {
          if (q.bad) continue;
          let sep = 1.9;
          for (const o of chosen) {
            let d = Math.abs(q.ang - o.ang);
            if (d > Math.PI) d = 2 * Math.PI - d;
            if (d < sep) sep = d;
          }
          const score = sep + rnd() * 0.6;
          if (sep >= 0.7 && (!best || score > best.score)) best = { q, score };
        }
        if (!best) break;
        if (!direct(best.q.p, anchor)) { best.q.bad = true; k--; continue; }
        chosen.push(best.q);
      }
      return chosen;
    };
    const entr = [];
    for (const q of pickEntrances(S.mainBank, M, cfg.entrMain)) entr.push({ q, anchor: M, far: false });
    for (const q of pickEntrances(S.farBank, F, cfg.entrFar)) entr.push({ q, anchor: F, far: true });
    entr.sort((a, b) => Math.hypot(a.q.p.x - a.anchor[0], a.q.p.y - a.anchor[1]) - Math.hypot(b.q.p.x - b.anchor[0], b.q.p.y - b.anchor[1]));
    for (const en of entr) {
      const id = S.routes.length;
      const p = [en.q.p.x, en.q.p.y];
      let name = L.compass(p[0] - M[0], p[1] - M[1]) + ' road';
      if (S.routes.some((r) => r.name === name)) name = L.compass(p[0] - W / 2, p[1] - H / 2) + ' road';
      for (let k = 2; S.routes.some((r) => r.name === name); k++) name = name.replace(/( \d+)?$/, ' ' + k);
      const ok = addRoute(p, en.anchor, { kind: 'primary', episode: 0, route: id }, { disc: 0.45, truncate: true });
      S.routes.push({ id, name, far: en.far, ang: en.q.ang, weight: (en.far ? 0.7 : 1) * rnd.range(0.75, 1.35), connected: ok });
      S.entrances.push({ id, name, x: p[0], y: p[1], bank: en.far ? 'far' : 'main', connected: ok });
      if (!ok) S.notes.push('Entrance "' + name + '" could not be connected.');
    }
    }

    // --- Cross-town connectors: a partial ring between neighbouring approaches.
    const pointOnRoute = (r, anchor, D) => {
      let best = null, bd = 90;
      for (const e of G.edges) {
        if (e.dead || e.route !== r) continue;
        const A = G.nodes[e.a], B = G.nodes[e.b];
        const len = G.len(e), steps = Math.max(1, Math.round(len / 20));
        for (let s = 0; s <= steps; s++) {
          const x = A.x + ((B.x - A.x) * s) / steps, y = A.y + ((B.y - A.y) * s) / steps;
          const d = Math.abs(Math.hypot(x - anchor[0], y - anchor[1]) - D);
          if (d < bd) { bd = d; best = [x, y]; }
        }
      }
      return best;
    };
    const dry = (a, b) => {
      const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / c);
      for (let s = 0; s <= steps; s++) {
        const i = T.idx(a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps);
        if (i < 0 || T.water[i]) return false;
      }
      return true;
    };
    const pairs = [];
    const main = S.routes.filter((r) => !r.far && r.connected).sort((a, b) => a.ang - b.ang);
    for (let k = 0; k < main.length && main.length > 1; k++) {
      const a = main[k], b = main[(k + 1) % main.length];
      let gap = b.ang - a.ang;
      if (gap < 0) gap += 2 * Math.PI;
      if (gap < 2.0 && a !== b) pairs.push([a, b, rnd()]);
    }
    pairs.sort((p, q) => p[2] - q[2]);
    let made = 0;
    for (const [a, b] of pairs) {
      if (made >= cfg.connectors) break;
      const pa = pointOnRoute(a.id, M, cfg.ringD * rnd.range(0.85, 1.2)), pb = pointOnRoute(b.id, M, cfg.ringD * rnd.range(0.85, 1.2));
      if (!pa || !pb) continue;
      const d = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
      if (d < 160 || d > cfg.ringD * 1.6 || !dry(pa, pb)) continue;
      if (addRoute(pa, pb, { kind: 'secondary', episode: 2, route: -1, connector: true }, { disc: 1, truncate: false })) made++;
    }

    // --- A second, later crossing with its own approach streets.
    S.bridges = [...(inland ? [] : [{ a: B1, b: B2, name: 'Old bridge' }]), ...tributaryBridges];
    if (!inland && rnd() < cfg.secondBridge) {
      const dirs = rnd() < 0.5 ? [1, -1] : [-1, 1];
      for (const s of dirs) {
        const k2 = X.k + s * Math.round(rnd.range(cfg.bridgeGap[0], cfg.bridgeGap[1]) / 20);
        const p = R[k2];
        if (!p || p.x < 250 || p.x > W - 250 || p.y < 250 || p.y > H - 250) continue;
        const pt = (sg, d) => [p.x - p.ty * sg * (p.hw + d), p.y + p.tx * sg * (p.hw + d)];
        const okAt = (q) => { const i = T.idx(q[0], q[1]); return i >= 0 && T.canDev(i); };
        if (![pt(1, 30), pt(1, 140), pt(-1, 30), pt(-1, 140)].every(okAt)) continue;
        const sg = T.bank[T.idx(pt(1, 30)[0], pt(1, 30)[1])] === S.mainBank ? 1 : -1;
        const C1 = pt(sg, 16), C2 = pt(-sg, 16);
        markBridge(C1, C2);
        refreshMult();
        street(C1, C2, { kind: 'secondary', bridge: true, episode: 2, route: -1 });
        // Short bridge streets lead straight inland before the approaches turn toward the centres.
        const I1 = pt(sg, 60), I2 = pt(-sg, 60);
        street(C1, I1, { kind: 'secondary', episode: 2, route: -1 });
        street(C2, I2, { kind: 'secondary', episode: 2, route: -1 });
        const ok1 = addRoute(I1, M, { kind: 'secondary', episode: 2, route: -1 }, { disc: 0.45, truncate: true });
        const ok2 = addRoute(I2, F, { kind: 'secondary', episode: 2, route: -1 }, { disc: 0.45, truncate: true });
        if (!ok1 || !ok2) S.notes.push('The second bridge has an approach that could not be routed.');
        S.bridges.push({ a: C1, b: C2, name: 'New bridge' });
        break;
      }
    }

    // --- Reserved public spaces: carve a square so the streets end on its edge.
    const carve = (poly, attrs) => {
      for (let k = 0; k < poly.length; k++) {
        const a = poly[k], b = poly[(k + 1) % poly.length];
        G.insertSegment(a[0], a[1], b[0], b[1], attrs, cfg.profileStructure ? .01 : undefined);
      }
      for (const e of G.edges) {
        if (e.dead) continue;
        const A = G.nodes[e.a], B = G.nodes[e.b];
        const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
        if (GM.pip(mx, my, poly) && GM.distPoly(mx, my, poly) > 1.5) G.removeEdge(e);
      }
    };
    const quad = (ctr, ax, ha, hb, jit) => {
      const bx = [-ax[1], ax[0]];
      return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => [
        ctr[0] + ax[0] * u * (ha + rnd.range(-jit, jit)) + bx[0] * v * (hb + rnd.range(-jit, jit)),
        ctr[1] + ax[1] * u * (ha + rnd.range(-jit, jit)) + bx[1] * v * (hb + rnd.range(-jit, jit)),
      ]);
    };
    S.quad = quad;
    S.carve = carve;
    const validSquare = poly => poly.every((a, k) => {
      const b = poly[(k + 1) % poly.length], steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4);
      for (let s = 0; s <= steps; s++) if (!T.canDev(T.idx(a[0] + (b[0] - a[0]) * s / steps, a[1] + (b[1] - a[1]) * s / steps))) return false;
      return true;
    });
    const pattern=cfg.pattern||'market';
    const foundingShape={waterfront:[58,24,2],fortress:[30,39,2],institutional:[48,37,0],planned:[38,38,0]}[pattern];
    let mk = foundingShape ? quad(M,nrm,foundingShape[0]*cfg.squareScale,foundingShape[1]*cfg.squareScale,foundingShape[2]) : quad(M, nrm, rnd.range(34, 44) * cfg.squareScale, rnd.range(26, 33) * cfg.squareScale, 6);
    // A square whose corner reaches excluded ground is drawn smaller about the same centre before anything is refused.
    if (T.imported && !validSquare(mk)) for (const f of [.85, .7, .55, .42]) { const smaller = mk.map(p => [M[0] + (p[0] - M[0]) * f, M[1] + (p[1] - M[1]) * f]); if (validSquare(smaller)) { mk = smaller; S.notes.push('The market square was drawn at ' + Math.round(f * 100) + '% of its size to stay on buildable ground.'); break; } }
    if (T.imported && !validSquare(mk)) throw new Error('Saga City import: the accepted city-centre cannot hold the market square on buildable ground.');
    carve(mk, { kind: 'local', plaza: true, episode: 0 });
    S.reserved.push({ id: 'market', type: 'square', name: 'Market', poly: mk });
    if (!inland) {
    const smallSquare = T.imported && T.imported.target < .2 ? cfg.squareScale / .65 : 1;
    const fk = quad(F, nrm, importedAnchor ? 20 * importedAnchor.farSquareScale * smallSquare : 20, importedAnchor ? 17 * importedAnchor.farSquareScale * smallSquare : 17, 4 * smallSquare);
    if (T.imported && !validSquare(fk)) throw new Error('Saga City import: the far bridgehead cannot hold a square on buildable ground.');
    carve(fk, { kind: 'local', plaza: true, episode: 0 });
    S.reserved.push({ id: 'bridge-end', type: 'square', name: 'Bridge End', poly: fk });
    }

    S.centres.push({
      id: 'market', type: 'founding', name: 'Market', x: M[0], y: M[1],
      purpose: inland ? 'Market square on inherited land approaches' : 'Market square at the bridgehead',
      justification: inland ? 'Usable dry ground at the accepted Saga City location, served by actual inherited Region roads.' : T.imported ? 'Buildable square at the accepted Saga City location, connected to inherited Region approaches and their physical river crossing.' : 'Set back from the best river crossing on the bank with more buildable ground, where the regional roads meet the bridge street.',
    });
    if(pattern!=='market') {
      const role=T.imported.roles[0];
      const name={waterfront:'Waterfront exchange',fortress:'Stronghold forecourt',institutional:role==='temple'?'Minster court':'Civic court',planned:'Founding square'}[pattern];
      Object.assign(S.centres[0],{role,name,identity:'principal',purpose:name,justification:'Reviewed '+pattern+' foundation on actual inherited ground and access.'});
      S.reserved[0].name=name;
      S.foundation.origins[0].centre='market';
    }
    if (!inland) S.centres.push({
      id: 'bridge-end', type: 'secondary', name: 'Bridge End', x: F[0], y: F[1],
      purpose: 'Far-bank bridgehead',
      justification: 'Where the far-bank roads gather before the bridge.',
    });
    if(cfg.large||pattern!=='market'){S.centres[0].identity='principal';S.foundation.origins[0].centre='market';if(!inland)S.centres[1].identity='access';}

    for(const [k,a]of S.riverAccess.entries()) {
      const id='river-access-'+k,poly=quad(a.F,a.axis,25,20,0);
      if(!validSquare(poly))throw new Error('City river access: bridgehead square is not buildable.');
      carve(poly,{kind:'local',plaza:true,episode:0});S.reserved.push({id,type:'square',name:'Bridgehead market',poly});
      S.centres.push({id,type:'secondary',identity:'access',name:'Bridgehead market',x:a.F[0],y:a.F[1],purpose:'Opposite-bank access and neighbourhood nucleus',justification:'Short crossing of one physical river, with dry approaches and substantial connected development ground on both banks.'});
      const share=.22/S.riverAccess.length;S.foundation.origins[0].share=(S.foundation.origins[0].share??1)-share;
      S.foundation.origins.push({point:a.F,component:a.bank,budget:'b1',share,distancePenalty:80,centre:id,access:true});
      S.centres[0].identity='principal';S.foundation.origins[0].centre='market';
    }

    if(T.shore)L.sagaWaterfront(T,G,S,cfg,addRoute,validSquare);
    // Additional foundations belong to the existing corridor network. They do
    // not radiate roads from the principal market or turn access squares into
    // historical centres. Stable terrain/route scoring consumes no neutral draws.
    const extraCentres = (cfg.centreCount || 1) - 1;
    const precinct = cfg.fortification === 'citadel' || cfg.wallChoice === 'multiple' && !extraCentres || cfg.wallChoice === 'none' && ['light', 'strong'].includes(cfg.fortification);
    const institutionalFoundation=pattern==='fortress'||pattern==='institutional';
    if (extraCentres || precinct || institutionalFoundation) {
      S.centres[0].identity = 'principal';
      if (!inland) S.centres[1].identity = 'access';
      const radius = Math.sqrt(T.imported.target * 1e6 / Math.PI);
      const places = [M];
      const site = (defensive) => {
        // Prefer the established separated sites. A corridor is still usable
        // when terrain/junctions divide it into short graph edges, or when three
        // historical markets leave no fourth site at town-sized separation.
        // The second search varies sampling and precinct setback, keeping every
        // physical/public clearance proof and the same accepted centre count.
        for (const compact of [false,true]) {
        const candidates = [];
        for (const e of G.live()) {
          if (e.kind === 'local' || e.bridge || e.plaza) continue;
          const a = G.nodes[e.a], b = G.nodes[e.b], length = G.len(e), ax = [(b.x-a.x)/length,(b.y-a.y)/length];
          const distances=[];
          if(compact&&length<=44)distances.push(length/2);
          else for(let d=compact?10:24;d<length-(compact?10:20);d+=20)distances.push(d);
          for (const d of distances) for (const side of defensive ? [1,-1] : [0]) for(const setback of defensive&&compact?[65,100,150,200]:defensive&&(T.shore||T.relief||T.marketFounding&&cfg.large)?[65,100,150]:[cfg.fortification==='citadel'?65:48]) {
            const p = [a.x+ax[0]*d-ax[1]*side*setback, a.y+ax[1]*d+ax[0]*side*setback], i = T.idx(...p);
            const separation = Math.min(...places.map(q => Math.hypot(p[0]-q[0],p[1]-q[1])));
            // A real distant bridgehead is already part of the settlement's
            // access history. Its approaches can support a separate market
            // beyond the square, without treating the square itself as a centre.
            const reach=Math.min(...S.foundation.origins.map(o=>Math.hypot(p[0]-o.point[0],p[1]-o.point[1])+o.distancePenalty));
            if (!T.canDev(i) || separation < Math.max(95, radius * (compact?(defensive?.22:.42):defensive ? (T.shore||T.relief||T.marketFounding&&cfg.large?.22:.45) : .58)) || reach > radius*1.35 || Math.min(p[0],p[1],W-p[0],H-p[1]) < 120) continue;
            const h = Math.max(12, Math.min(27, radius*.065))*(defensive&&cfg.fortification==='citadel'?1.3:1), v = h*.78;
            const poly = [[1,1],[1,-1],[-1,-1],[-1,1]].map(([u,w])=>[p[0]+ax[0]*u*h-ax[1]*w*v,p[1]+ax[1]*u*h+ax[0]*w*v]);
            const buffer = [[1,1],[1,-1],[-1,-1],[-1,1]].map(([u,w])=>[p[0]+ax[0]*u*(h+26)-ax[1]*w*(v+26),p[1]+ax[1]*u*(h+26)+ax[0]*w*(v+26)]);
            if (!validSquare(buffer) || T.drySegment && !buffer.every((p,k)=>T.drySegment(...p,...buffer[(k+1)%4]))) continue;
            if (S.reserved.some(r=>GM.distPoly(...p,r.poly)<85)) continue;
            if (defensive && G.query(p[0]-50,p[1]-50,p[0]+50,p[1]+50).some(e=>{const a=G.nodes[e.a],b=G.nodes[e.b];return GM.ptSeg(...p,a.x,a.y,b.x,b.y).d<Math.hypot(h,v)+12;})) continue;
            const score = -Math.abs(reach-radius*.85)/radius + Math.min(separation/radius,1)*.3 + (T.bank[i]!==homeComponent?.32:0) + (e.kind==='primary'?.12:0) - T.slopeN[i]*.15 + (defensive&&T.relief?.kind==='elevated'?(T.elev[i]-T.relief.height)*12:0);
            candidates.push({p,poly,ax,component:T.bank[i],score,road:[a.x+ax[0]*d,a.y+ax[1]*d],route:e.route});
          }
        }
        candidates.sort((a,b)=>b.score-a.score || a.p[1]-b.p[1] || a.p[0]-b.p[0]);
        if(candidates.length)return candidates[0];
        }
        return null;
      };
      for (let k=0;k<extraCentres;k++) {
        const at=site(false);
        if (!at) throw new Error('City centres: insufficient accessible corridor ground for the requested historical centres.');
        const id='historic-market-'+(k+1), name=L.compass(at.p[0]-M[0],at.p[1]-M[1])+' Market';
        carve(at.poly,{kind:'local',plaza:true,episode:0});
        S.reserved.push({id,type:'square',name,poly:at.poly});
        S.centres.push({id,type:'secondary',identity:'secondary',name,x:at.p[0],y:at.p[1],purpose:'Independent route market and neighbourhood nucleus',justification:'Buildable ground on an established principal corridor'+(at.component!==homeComponent?', reached through the existing physical crossing network.':', serving a distinct approach and its hinterland.')});
        S.foundation.origins.push({point:at.p,component:at.component,budget:'b1',share:.42/extraCentres,distancePenalty:35,centre:id});
        places.push(at.p);
      }
      S.foundation.origins[0].share = (extraCentres ? .58 : 1)-S.foundation.origins.filter(o=>o.access&&o.budget==='b1').reduce((s,o)=>s+o.share,0);
      S.foundation.origins[0].centre = 'market';
      // A Fortress's founding stronghold also serves as its requested defended
      // court/citadel. These responsibilities do not require duplicate forts.
      for(const defensive of [...(precinct?[true]:[]),...(institutionalFoundation&&!(pattern==='fortress'&&precinct)?[false]:[])]) {
        const at=site(true);
        if (!at) throw new Error('City defences: no usable route-side ground for the defended precinct.');
        if (!addRoute(at.p,at.road,{kind:'primary',episode:0,route:-1},{disc:1,truncate:false})) throw new Error('City defences: the defended precinct cannot reach its principal approach.');
        carve(at.poly,{kind:'local',plaza:true,episode:0});
        const kind=pattern==='fortress'||defensive&&cfg.fortification==='citadel'?'stronghold':defensive?'barracks':S.centres[0].role==='temple'?'temple':'hall';
        S.reserved.push({id:defensive?'defended-court':'founding-precinct',type:'institution',kind,name:defensive?(cfg.fortification==='citadel'?'Citadel court':'Defended approach court'):pattern==='fortress'?'Founding stronghold':kind==='temple'?'Founding minster':'Founding hall',poly:at.poly});
        const share=(defensive&&cfg.fortification==='citadel'?.3:.2)*S.foundation.origins[0].share;
        S.foundation.origins[0].share-=share;
        S.foundation.origins.push({point:at.p,component:at.component,budget:'b1',share,distancePenalty:80,...(defensive?{precinct:true}:{institution:true})});
        places.push(at.p);
      }
    }
    if(cfg.large && cfg.large.districtCentres) {
      // Later district nuclei grow on established approaches. These are not
      // additional independently walled founding towns or copies of the core.
      S.centres[0].identity='principal';S.foundation.origins[0].centre='market';
      if(!inland)S.centres[1].identity='access';
      const radius=Math.sqrt(T.imported.target*1e6/Math.PI),places=S.centres.map(p=>[p.x,p.y]);
      const roles=(cfg.large.roles||['merchant','craft','civic','residential']).filter(r=>r!=='market'&&r!=='citadel'&&r!=='garrison');
      const roleNames={merchant:'Exchange',craft:'Craft market',civic:'Civic square',residential:'Outer market',temple:'Temple quarter',poor:'Workers market',suburb:'Caravan market',harbour:'River exchange'};
      for(let k=0;k<cfg.large.districtCentres;k++) {
        let best;
        for(const e of G.live()) {
          if(e.kind==='local'||e.bridge||e.plaza)continue;
          const a=G.nodes[e.a],b=G.nodes[e.b],len=G.len(e),ax=[(b.x-a.x)/len,(b.y-a.y)/len];
          for(let d=80;d<len-60;d+=80) {
            const p=[a.x+ax[0]*d,a.y+ax[1]*d],i=T.idx(...p),reach=Math.hypot(p[0]-M[0],p[1]-M[1]),separation=Math.min(...places.map(q=>Math.hypot(p[0]-q[0],p[1]-q[1])));
            if(!T.canDev(i)||separation<Math.max(350,radius*.22)||reach>radius*.9||reach<radius*.25||Math.min(p[0],p[1],W-p[0],H-p[1])<150)continue;
            const poly=[[1,1],[1,-1],[-1,-1],[-1,1]].map(([u,v])=>[p[0]+ax[0]*u*29-ax[1]*v*23,p[1]+ax[1]*u*29+ax[0]*v*23]);
            const buffer=poly.map(q=>[p[0]+(q[0]-p[0])*2,p[1]+(q[1]-p[1])*2]);
            if(!validSquare(buffer)||T.drySegment&&!buffer.every((p,j)=>T.drySegment(...p,...buffer[(j+1)%4])))continue;
            // A corner within 6 m of another street would leave a sub-metre square side when carved.
            if(poly.some(q=>G.query(q[0]-6,q[1]-6,q[0]+6,q[1]+6).some(o=>o!==e&&!o.dead&&GM.ptSeg(...q,G.nodes[o.a].x,G.nodes[o.a].y,G.nodes[o.b].x,G.nodes[o.b].y).d<6)))continue;
            const score=Math.min(separation/radius,.6)-Math.abs(reach/radius-(k%2?.45:.65))*.6-T.slopeN[i]*.1;
            if(!best||score>best.score)best={p,poly,score,component:T.bank[i]};
          }
        }
        if(!best)break;
        const role=roles[k%roles.length]||'residential',id='district-centre-'+(k+1),name=L.compass(best.p[0]-M[0],best.p[1]-M[1])+' '+roleNames[role];
        carve(best.poly,{kind:'local',plaza:true,episode:2});
        S.reserved.push({id,type:'square',name,poly:best.poly});
        S.centres.push({id,type:'secondary',identity:'secondary',name,x:best.p[0],y:best.p[1],role,phase:2,purpose:roleNames[role],justification:'Later district centre on an inherited approach, incorporated through shared road-led expansion and infill.'});
        S.foundation.origins.push({point:best.p,component:best.component,budget:'b2',share:.18/cfg.large.districtCentres,distancePenalty:110,centre:id,episode:2});places.push(best.p);
      }
      // Cross-city links must shorten an actual accumulated network detour.
      // Geography and inherited corridors decide which pairs warrant a link.
      const centres=S.centres.filter(c=>c.identity==='secondary'),pairs=[];
      const networkDistance=(a,b)=>{const start=G.findNode(a.x,a.y,90),end=G.findNode(b.x,b.y,90);if(!start||!end)return Infinity;const dist=new Map([[start.id,0]]),heap=new L.Heap();heap.push(0,start.id);while(heap.size){const id=heap.pop(),cost=heap.key;if(cost>dist.get(id))continue;if(id===end.id)return cost;for(const e of G.nodes[id].e){const to=e.a===id?e.b:e.a,next=cost+G.len(e);if(next<(dist.get(to)??Infinity)){dist.set(to,next);heap.push(next,to);}}}return Infinity;};
      for(let i=0;i<centres.length;i++)for(let j=0;j<i;j++){const a=centres[i],b=centres[j],span=Math.hypot(a.x-b.x,a.y-b.y);if(span>radius*1.8||span<400||T.bank[T.idx(a.x,a.y)]!==T.bank[T.idx(b.x,b.y)])continue;const detour=networkDistance(a,b);if(detour>span*1.45)pairs.push({a,b,span,benefit:detour/span});}
      pairs.sort((a,b)=>b.benefit-a.benefit||a.span-b.span);let linked=0;
      for(const {a,b,span}of pairs){if(linked>=cfg.large.districtCentres)break;if(networkDistance(a,b)<span*1.4)continue;if(T.drySegment&&!T.drySegment(a.x,a.y,b.x,b.y))continue;const near=c=>{const r=S.reserved.find(r=>r.id===c.id);return r.poly.reduce((p,q)=>Math.hypot(q[0]-(c===a?b.x:a.x),q[1]-(c===a?b.y:a.y))<Math.hypot(p[0]-(c===a?b.x:a.x),p[1]-(c===a?b.y:a.y))?q:p);};if(addRoute(near(a),near(b),{kind:'primary',episode:2,route:-1,connector:true},{disc:1,truncate:false,mult:clearOfReserved()}))linked++;}
      S.notes.push('Metropolitan structure: '+(S.centres.filter(c=>c.id.startsWith('district-centre')).length)+' later district centres; '+linked+' justified cross-city corridors.');
    }
    if(T.shore || T.relief) {
      S.centres[0].identity='principal';
      S.foundation.origins[0].centre='market';
      for(const [k,a] of S.islands.entries()) {
        const id='island-access-'+k,poly=quad(a.M,a.nrm,30*cfg.squareScale,24*cfg.squareScale,0);
        if(!validSquare(poly))throw new Error('City geography: separated holding cannot retain its access square.');
        const radius=Math.min(400,Math.sqrt(T.imported.target*1e6/Math.PI)*.55),tips=[];
        for(let t=0;t<4;t++) {
          const angle=Math.atan2(a.nrm[1],a.nrm[0])+t*Math.PI/2;let goal=a.M;
          for(let d=40;d<=radius;d+=10){const p=[a.M[0]+Math.cos(angle)*d,a.M[1]+Math.sin(angle)*d],i=T.idx(...p);if(!T.canDev(i)||T.bank[i]!==a.component||Math.min(...p,W-p[0],H-p[1])<35)break;goal=[T.cx(i),T.cy(i)];}
          if(goal!==a.M&&addRoute(a.M,goal,{kind:'primary',episode:0,route:-1},{disc:1,truncate:false}))tips.push(goal);
        }
        for(let t=0;t<tips.length;t++)addRoute(tips[t],tips[(t+1)%tips.length],{kind:'secondary',episode:0,route:-1},{disc:1,truncate:false});
        carve(poly,{kind:'local',plaza:true,episode:0});S.reserved.push({id,type:'square',name:'Island exchange',poly});
        S.centres.push({id,type:'secondary',identity:'access',name:'Island exchange',role:'harbour',x:a.M[0],y:a.M[1],purpose:'Local access on a separate inherited land holding',justification:'Physically separated land with its own connected streets, public square and developed blocks.'});
        for(const o of S.foundation.origins)if(o.budget==='b1')o.share=(o.share??1)*.82;
        S.foundation.origins.push({point:a.M,component:a.component,budget:'b1',share:.18,distancePenalty:60,centre:id,access:true});
      }
      for(const r of S.reserved)carve(r.poly,{kind:'local',plaza:true,episode:0});
      S.notes.push('Automatic geographical influences: '+(S.influences||[T.relief?.kind]).filter(Boolean).join(', ')+'.');
    }
    return S;
  };
})();
