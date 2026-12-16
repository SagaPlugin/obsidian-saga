/* eslint-disable */
// Saga City Structure Lab, Phase D: neighbourhood street networks. Quays, the
// wall lane, an institutional precinct and the planned lattice are laid first;
// the remaining streets grow outward from existing streets, each step taking
// its rules from the neighbourhood it stands in.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['streets'] = initialise;
  const GM = L.geom;
  const COS35 = Math.cos((35 * Math.PI) / 180), COS38 = Math.cos((38 * Math.PI) / 180);

  // Local street grammars. Lengths in metres, angles in radians.
  const GRAMMAR = {
    organic: { seg: [28, 42], branch: [40, 70], jit: 0.3, drift: 0.004, gap: 24, maxGen: 7, cross: 0.35 },
    roadside: { seg: [38, 52], branch: [58, 95], jit: 0.1, drift: 0.0012, gap: 32, maxGen: 3, cross: 0.3 },
    infill: { seg: [36, 50], branch: [52, 86], jit: 0.2, drift: 0.0025, gap: 28, maxGen: 5, cross: 0.4 },
    waterfront: { seg: [34, 46], branch: [50, 82], jit: 0.12, drift: 0.001, gap: 28, maxGen: 4, cross: 0.4, field: 'river' },
    terrain: { seg: [40, 54], branch: [85, 130], jit: 0.15, drift: 0.002, gap: 36, maxGen: 3, cross: 0.3, field: 'contour' },
  };
  L.GRAMMAR = GRAMMAR;
  // Roadside development (imported generation). A lane on no cycle bounds no face and so holds no block; its ground is
  // built up only for a purpose: frontage of a ribbon or inherited approach (plot depth plus half the way), the clearance
  // between a wall and its lane, or the site of a terminal purpose at a lane's end. Radii and depths are metres.
  L.ROADSIDE = {
    depth: { local: 20, secondary: 21, primary: 23 }, clearance: 16, spacing: 300,
    site: { mine: 24, quarry: 28, logging: 24, timber: 24, mill: 22, farmstead: 26 },
    kinds: ['mine', 'quarry', 'logging', 'timber', 'mill', 'farmstead'],
  };
  // A spur that local growth or a survey left, and that cleanup may therefore remove: never a Region road, crossing,
  // public boundary, connector, quay, wall lane or principal street.
  L.prunableSpur = (e) => !(e.route >= 0) && !e.inherited && !e.bridge && !e.plaza && !e.connector && !e.quay && !e.lane && e.kind !== 'primary';

  L.localStreets = function (T, G, S, cfg, rnd) {
    const { c, nx, ny } = T;
    const R = T.river?.pts;
    const NB = S.neighbourhoods;
    const foundingNetwork=new Set(G.live().flatMap(e=>[e.a,e.b]));
    const order = cfg.streetOrder || 0, historyLane = cfg.historyLane || 1;
    const structuralPattern=cfg.profileStructure;
    const refined = structuralPattern || cfg.large || order || historyLane !== 1 || cfg.recentExpansion || T.channels && !T.river || !!S.defences || (cfg.centreCount||1)>1;
    // One grammar per real neighbourhood. Survey directions come from the
    // principal graph before local additions, not a global axis or a new lattice.
    // The neutral calibration uses the exact existing objects and random draws.
    // Imported grammar. Every Profile uses this one engine branch. A neighbourhood keeps its own history's grammar
    // (`N.grammar`: a Hillside is still roadside or infill), ordered by Street regularity, scaled by Age, District
    // density, fortification and gentle Character hints, and adapted to its slope by `N.relief`: longer lanes, fewer
    // branches and contour-following on genuine hillsides, never a separate grammar that overrides the choice.
    const importedGrammar = (N) => {
      const base = GRAMMAR[N.grammar || N.character];
      if (!base) return base;
      const surveyed = cfg.pattern === 'planned' && N.episode === 1;
      const quarter = cfg.large && N.episode !== 1 ? Math.max(.85, Math.min(1.15, Math.sqrt(15000 / cfg.large.density))) * (N.role === 'merchant' ? .9 : N.role === 'residential' || N.role === 'suburb' ? 1.08 : 1) : 1;
      const density = Math.pow(cfg.districtGrain || 1, N.episode === 1 ? .7 : 1);
      const transition = N.fringe === undefined ? 1 : 1 - (cfg.suburbs === 'none' ? .16 : cfg.suburbs === 'few' ? .08 : 0) * N.fringe;
      const hint = 1 + (cfg.character === 'agricultural' ? .12 : cfg.character === 'industrial' ? .06 : 0) * (N.fringe || 0);
      const lane = (N.episode === 1 || N.episode === 3 ? historyLane : 1) * (cfg.demandLane || 1) * quarter * density * transition * hint * (N.intramural ? cfg.intramural : 1);
      const irr = cfg.irregularity, r = N.relief || 0;
      const strength = cfg.regularity * (N.episode === 1 ? Math.min(1, .5 + .3 * cfg.regularity / .85 + (cfg.character === 'administrative' ? .15 : 0)) : 1) * (S.foundation.origins.some(o => o.share !== undefined) ? .85 : 1);
      // Regularity orders streets without changing how many there are: spacing evenness, jitter, curvature, stagger and
      // axis lock vary; segment length, branching generations and through-crossings keep the grammar's own density.
      const branchMean = (base.branch[0] + base.branch[1]) / 2, spread = .3 + .9 * irr;
      const p = { ...base, seg: base.seg.map(v => v * lane),
        branch: base.branch.map(v => (branchMean + (v - branchMean) * spread) * lane),
        jit: base.jit * (.15 + 1.2 * irr), drift: base.drift * (.1 + 1.9 * irr), gap: base.gap * lane,
        maxGen: Math.max(2, base.maxGen - Math.round(r)), cross: base.cross * (1 - .15 * r),
        order: strength, stagger: .05 + .4 * irr, snap: .35 + .3 * strength,
      };
      if (r > .05 && base.field !== 'river') { p.field = 'contour'; p.contour = r * (1 - .5 * strength); }
      else if (base.field === 'contour') p.field = undefined;
      if (strength && N.episode !== 1 && p.field !== 'river') {
        // Ordered quarters keep their nearest principal street's bearing. (Locking a hillside quarter to its
        // contour left steep ground poorly served; the contour field bends its lanes instead.)
        const near = G.nearestOnEdges(N.x, N.y, 600, e => e.kind !== 'local' && !e.bridge && !e.plaza);
        if (near) { const A = G.nodes[near.e.a], B = G.nodes[near.e.b]; p.axis = Math.atan2(B.y - A.y, B.x - A.x); }
      }
      // An ordinary historic core takes no axis, even for Regular streets. Its lanes already leave their principal
      // streets squarely (low jitter, drift and stagger); locking them to one bearing was measured (parameter review,
      // 2026-11-13) and lowered the core's right-angled corners, because principal streets bend through a core.
      // City core shape: streets on a shaped core's ground follow its outline, running with it and squarely to it
      // (rings and radials in a circle or star, a grid in a square), more strictly the more regular the City is. This
      // takes precedence over the quarter's own bearing and over contours; a quay still follows its water.
      if (S.coreShape && !surveyed && p.field !== 'river' && S.coreShape.inside(T.idx(N.x, N.y))) {
        p.field = 'shape'; p.axis = undefined; p.shapeHold = .6 + .35 * cfg.regularity / .85;
        p.jit *= .6; p.drift *= .5;
        // Inside an enclosing outline the whole ground is the City's: lanes branch further, so little of it stays open.
        if (S.coreShape.enclose) { p.maxGen = base.maxGen + 3; p.cross = Math.min(.65, base.cross + .2); }
      }
      if (surveyed && p.field !== 'river') {
        const near = G.nearestOnEdges(N.x, N.y, 600, e => e.kind !== 'local' && !e.bridge && !e.plaza);
        const a = near && G.nodes[near.e.a], b = near && G.nodes[near.e.b];
        p.axis = near ? Math.atan2(b.y - a.y, b.x - a.x) : Math.atan2(S.nrm[1], S.nrm[0]);
        p.order = .95; p.jit = .025; p.drift = .0001; p.stagger = .04; p.cross = .75; p.planned = true; p.snap = .6; p.field = undefined;
        const pitch = (p.branch[0] + p.branch[1]) / 2; p.branch = [pitch * .96, pitch * 1.04];
      }
      return p;
    };
    const grammars = NB.map((N) => {
      if (T.imported) return importedGrammar(N);
      const base = GRAMMAR[N.character];
      const surveyed=cfg.pattern==='planned' && N.episode===1;
      if (!base || (!cfg.profileStructure && !surveyed && !cfg.large && !order && historyLane === 1 && cfg.demandLane === 1)) return base;
      if (!T.imported && !order && historyLane === 1) return base;
      const quarter=cfg.large&&N.episode!==1?Math.max(.85,Math.min(1.15,Math.sqrt(15000/cfg.large.density)))*(N.role==='merchant'?.9:N.role==='residential'||N.role==='suburb'?1.08:1):1;
      const density=Math.pow(cfg.districtGrain||1,N.episode===1?.55:1);
      const transition=N.fringe===undefined?1:1-(cfg.suburbs==='none'?.16:cfg.suburbs==='few'?.08:0)*N.fringe;
      const lane = (N.episode === 1 || N.episode === 3 ? historyLane : 1) * (cfg.demandLane || 1)*quarter*density*transition;
      // Independently founded quarters retain more local angular variation,
      // even when their approach corridors happen to share a bearing. Regular
      // remains stronger than Mixed without surveying the whole City as one grid.
      // At small demand, independently founded quarters also retain the angular
      // variation of their shorter frontage grain instead of repeatedly locking
      // every short lane to the same regional bearing.
      const strength = order > 0 ? (order === 1 ? .35 : .65) * (N.episode === 1 ? (order === 1 ? .3 : .55) : 1) * (S.foundation.origins.some(o=>o.share!==undefined)?.8*(cfg.demandLane||1):1) : 0;
      const spread = order < 0 ? 1.7 : 1 - strength * .8;
      const branchMean = (base.branch[0] + base.branch[1]) / 2;
      const p = { ...base, seg: base.seg.map(v => v * lane),
        branch: base.branch.map(v => (branchMean + (v - branchMean) * spread) * lane),
        jit: base.jit * (1 - strength), drift: base.drift * (1 - strength),
        gap: base.gap * lane, order: strength, stagger: order < 0 ? .42 : .3 * (1 - strength),
      };
      if (strength && N.episode !== 1 && !p.field) {
        const near = G.nearestOnEdges(N.x, N.y, 600, e => e.kind !== 'local' && !e.bridge && !e.plaza);
        if (near) {
          const A = G.nodes[near.e.a], B = G.nodes[near.e.b];
          p.axis = Math.atan2(B.y - A.y, B.x - A.x);
        }
      }
      if(surveyed && !p.field) {
        const near=G.nearestOnEdges(N.x,N.y,600,e=>e.kind!=='local'&&!e.bridge&&!e.plaza);
        const a=near&&G.nodes[near.e.a],b=near&&G.nodes[near.e.b];
        p.axis=near?Math.atan2(b.y-a.y,b.x-a.x):Math.atan2(S.nrm[1],S.nrm[0]);
        p.order=.95;p.jit=.025;p.drift=.0001;p.stagger=.04;p.cross=.75;p.planned=true;
        const pitch=(p.branch[0]+p.branch[1])/2;p.branch=[pitch*.96,pitch*1.04];
      }
      return p;
    });
    const grammarAt = (x, y) => {
      const i = T.idx(x, y);
      if (i < 0 || !T.dev[i]) return null;
      const k = T.nb[i];
      return k >= 0 ? grammars[k] : GRAMMAR.infill;
    };
    const wallSegs = L.defenceStructures(S).flatMap(L.wallSegments);
    const inReserved = (x, y) => S.reserved.some((r) => GM.pip(x, y, r.poly));
    const crossesWall = (ax, ay, bx, by) => wallSegs.some((s) => GM.segInt(ax, ay, bx, by, s[0][0], s[0][1], s[1][0], s[1][1]));
    const devAt = (x, y) => { const i = T.idx(x, y); return i >= 0 ? T.dev[i] : 0; };
    const epAt = (ax, ay, bx, by) => devAt((ax + bx) / 2, (ay + by) / 2) || 3;
    const dryRaster = (ax, ay, bx, by) => {
      const cuts = [0, 1];
      for (const [a, b] of [[ax, bx], [ay, by]]) {
        if (a === b) continue;
        for (let v = (Math.floor(Math.min(a, b) / c) + 1) * c; v < Math.max(a, b); v += c) cuts.push((v - a) / (b - a));
      }
      cuts.sort((a, b) => a - b);
      return cuts.slice(1).every((t, k) => { const at = (cuts[k] + t) / 2; return T.canDev(T.idx(ax + (bx - ax) * at, ay + (by - ay) * at)); });
    };

    // A street may run here: dry buildable ground, clear of reserved spaces and the wall.
    const passable = (ax, ay, bx, by, needDev) => {
      if (T.drySegment && !T.drySegment(ax, ay, bx, by)) return false;
      if (refined && (T.channels || structuralPattern)) {
        // Sampling alone can miss a short diagonal through an excluded cell.
        // Refined parameter grammars test every traversed raster interval. The
        // neutral accepted grammar retains its exact bank clearance/replay.
        if (!dryRaster(ax, ay, bx, by)) return false;
      }
      const len = Math.hypot(bx - ax, by - ay), st = Math.max(2, Math.ceil(len / (T.channels ? 2 : 8)));
      for (let k = 1; k <= st; k++) {
        const x = ax + ((bx - ax) * k) / st, y = ay + ((by - ay) * k) / st;
        const i = T.idx(x, y);
        if (i < 0 || !T.canDev(i)) return false;
        // A street may cross a glacis (never grow into it): it joins suburbs beyond to the ways through the gates.
        if (needDev && k >= st / 2 && !T.dev[i] && !(T.glacis && T.glacis[i])) return false;
        if (k < st && inReserved(x, y)) return false;
      }
      // Imported streets may end on a reservation's boundary, never inside it (a survey point or bud inside a precinct).
      if (T.imported && S.reserved.some((r) => GM.pip(bx, by, r.poly) && GM.distPoly(bx, by, r.poly) > 1.5)) return false;
      return !crossesWall(ax, ay, bx, by);
    };
    const charAt = (x, y) => {
      const i = T.idx(x, y);
      if (i < 0 || !T.dev[i]) return null;
      const k = T.nb[i];
      return k >= 0 ? NB[k].character : 'infill';
    };
    const angleOK = (N, dx, dy, minCos) => {
      for (const e of N.e) {
        const O = G.nodes[e.a === N.id ? e.b : e.a];
        const l = Math.hypot(O.x - N.x, O.y - N.y) || 1;
        if ((dx * (O.x - N.x) + dy * (O.y - N.y)) / l > minCos) return false;
      }
      return true;
    };

    // --- Streets that follow a given line (quay, wall lane), wherever ground and network allow.
    const nearParallel = (p, q, continuation=false) => {
      const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const dx = (q[0] - p[0]) / l, dy = (q[1] - p[1]) / l;
      for (const e of G.query(mx - 30, my - 30, mx + 30, my + 30)) {
        const A = G.nodes[e.a], B = G.nodes[e.b];
        if(continuation&&[A,B].some((N,k)=>{const atP=Math.hypot(N.x-p[0],N.y-p[1])<1e-5,atQ=Math.hypot(N.x-q[0],N.y-q[1])<1e-5;if(!atP&&!atQ)return false;const other=k?A:B,end=atP?q:p;return (other.x-N.x)*(end[0]-N.x)+(other.y-N.y)*(end[1]-N.y)<0;}))continue;
        if (GM.ptSeg(mx, my, A.x, A.y, B.x, B.y).d > 24) continue;
        const el = Math.hypot(B.x - A.x, B.y - A.y) || 1;
        if (Math.abs((dx * (B.x - A.x) + dy * (B.y - A.y)) / el) > 0.8) return true;
      }
      return false;
    };
    const followLine = (raw, attrs) => {
      const pts = [];
      for (const p of raw) if (!pts.length || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) >= 14) pts.push(p);
      let run = [];
      const flush = () => {
        if (run.length >= 3) for (let k = 0; k + 1 < run.length; k++) {
          const p = run[k], q = run[k + 1];
          // Wall lanes/quays must not split off a tiny immutable bridge stub.
          // Graph insertion also resolves endpoints within 3 m of an edge.
          // Imported generation applies the same guard on every branch: a stub under 4 m fails planarity.
          if ((refined || T.imported) && G.query(Math.min(p[0], q[0]) - 3, Math.min(p[1], q[1]) - 3, Math.max(p[0], q[0]) + 3, Math.max(p[1], q[1]) + 3).some(e => {
            if (!e.bridge) return false;
            const A = G.nodes[e.a], B = G.nodes[e.b], len = G.len(e);
            const hit = GM.segInt(...p, ...q, A.x, A.y, B.x, B.y);
            const positions = hit ? [hit.u] : [];
            for (const end of [p, q]) { const near = GM.ptSeg(...end, A.x, A.y, B.x, B.y); if (near.d <= 3) positions.push(near.t); }
            return positions.some(t => Math.min(t, 1 - t) * len > .01 && Math.min(t, 1 - t) * len < 6);
          })) continue;
          G.insertSegment(...p, ...q, Object.assign({ episode: epAt(...p, ...q) }, attrs));
        }
        run = [];
      };
      for (let k = 0; k + 1 < pts.length; k++) {
        const p = pts[k], q = pts[k + 1];
        const ok = devAt(p[0], p[1]) && devAt(q[0], q[1]) && passable(p[0], p[1], q[0], q[1], true) && !nearParallel(p, q);
        if (ok) { if (!run.length) run.push(p); run.push(q); } else flush();
      }
      flush();
    };
    for (const R of T.channels || (T.river ? [T.river.pts] : [])) for (const s of [1, -1]) {
      const pts = [];
      for (let k = 0; k < R.length; k += 2) pts.push([R[k].x - R[k].ty * s * (R[k].hw + 16), R[k].y + R[k].tx * s * (R[k].hw + 16)]);
      followLine(pts, { kind: 'secondary', quay: true });
    }
    // Production town walls keep their inner access lane. An automatic exterior lane traced the entire wall/glacis
    // as a conspicuous outline, even through unbuilt ground. Suburbs use their ordinary streets and gate approaches.
    // Precinct/citadel access and the frozen synthetic presets retain their existing lanes.
    for (const wall of L.defenceStructures(S)) for (const off of wall.enclosing || T.imported && wall.kind === 'town' ? [14] : [14, T.imported && cfg.glacis ? -(cfg.glacis + 6) : -14]) {
      const w = wall.polygon, sgn = GM.area(w) > 0 ? 1 : -1, m = w.length;
      const inset = [];
      for (let k = 0; k < m; k++) {
        const a = w[wall.closed ? (k+m-1)%m : Math.max(0,k-1)], b = w[k], d = w[wall.closed ? (k+1)%m : Math.min(m-1,k+1)];
        const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, l2 = Math.hypot(d[0] - b[0], d[1] - b[1]) || 1;
        const n1 = [(-(b[1] - a[1]) / l1) * sgn, ((b[0] - a[0]) / l1) * sgn], n2 = [(-(d[1] - b[1]) / l2) * sgn, ((d[0] - b[0]) / l2) * sgn];
        let mx = n1[0] + n2[0], my = n1[1] + n2[1];
        const ml = Math.hypot(mx, my) || 1;
        mx /= ml; my /= ml;
        const k2 = off / Math.max(0.5, mx * n1[0] + my * n1[1]);
        inset.push([b[0] + mx * k2, b[1] + my * k2]);
      }
      const pts = [];
      for (let k = 0; k < m-(wall.closed?0:1); k++) {
        const a = inset[k], b = inset[(k + 1) % m];
        const steps = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 32));
        for (let s = 0; s < steps; s++) pts.push([a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps]);
      }
      pts.push(wall.closed?pts[0]:inset[m-1]);
      followLine(pts, { kind: 'local', lane: true });
    }
    // A shaped core that no closed wall traces keeps a street just inside its outline, so the shape is part of the
    // street plan and bounds real blocks, with or without defences. A wall on the outline has its own lane above.
    if (S.coreShape && S.coreShape.R > 40 && !L.defenceStructures(S).some(w => w.closed && w.polygon === S.coreShape.course)) {
      const ring = S.coreShape.outline(-14), pts = [];
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k], b = ring[(k + 1) % ring.length], steps = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 32));
        for (let s = 0; s < steps; s++) pts.push([a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps]);
      }
      pts.push(pts[0]);
      followLine(pts, { kind: 'local', lane: true });
    }

    // --- Institutions the accepted statistics ask for (imported generation): markets, halls, temples, monasteries,
    // barracks and strongholds as reserved squares and precincts on developed ground, each joined to the network by a
    // street of its own, before local streets grow round them. Founding squares, centres and defended courts already
    // count. Demand is bounded (`L.institutionDemand`) and by area; a kind with no valid site is left unplaced and
    // noted, never forced. Sites are chosen by purpose (a hall near the market, a minster in the old core, a monastery
    // at the edge, barracks and a castle by the wall) with a positional hash, not a sequential draw.
    const placeInstitutions = () => {
      const demand = T.imported.institutions || {}, seedOf = T.imported.info.urbanSeed, radius = Math.sqrt(T.imported.target * 1e6 / Math.PI);
      const size = Math.max(.75, Math.min(1.15, cfg.squareScale || 1)), walls = L.defenceStructures(S), town = walls.filter(w => w.closed && w.kind === 'town');
      const have = { market: 0, hall: 0, temple: 0, monastery: 0, stronghold: 0, barracks: 0 };
      for (const r of S.reserved) {
        if (r.type === 'institution') { if (have[r.kind] !== undefined) have[r.kind]++; }
        else if (r.market || r.id === 'market' || /^(historic-market|district-centre|river-access)/.test(r.id)) have.market++;
      }
      const hint = { market: cfg.character === 'trading' ? 1.15 : 1, hall: cfg.character === 'administrative' ? 1.2 : 1, temple: cfg.character === 'religious' ? 1.25 : 1, monastery: cfg.character === 'religious' ? 1.15 : 1, barracks: cfg.character === 'military' ? 1.2 : 1, stronghold: cfg.character === 'military' ? 1.1 : 1 };
      let room = Math.max(1, Math.floor(T.imported.target * 100 / 8)), placed = 0;
      const notes = [], step = Math.max(1, Math.round((cfg.large ? 40 : 20) / c)), market = S.reserved[0].poly, mx = GM.centroid(market);
      const reach = (x, y) => Math.hypot(x - S.M[0], y - S.M[1]) / radius;
      // Distance to the nearest defensive course, as a raster (`L.chamfer`) so candidate scoring stays bounded.
      let wallDist = null;
      if (walls.length) { const lab = new Int16Array(T.n).fill(-1); for (const w of walls) for (const [a, b] of L.wallSegments(w)) { const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (c / 2))); for (let s = 0; s <= steps; s++) { const i = T.idx(a[0] + (b[0] - a[0]) * s / steps, a[1] + (b[1] - a[1]) * s / steps); if (i >= 0) lab[i] = 0; } } wallDist = L.chamfer(T, lab).dist; }
      const nearWall = (x, y) => wallDist ? wallDist[T.idx(x, y)] : Infinity;
      const insideTown = (x, y) => town.some(w => GM.pip(x, y, w.polygon));
      const others = kind => S.reserved.filter(r => kind === 'market' ? r.type !== 'institution' : r.type === 'institution' && r.kind === kind).map(r => GM.centroid(r.poly));
      const apart = (x, y, spaced) => Math.min(1, Math.min(Infinity, ...spaced.map(p => Math.hypot(x - p[0], y - p[1]))) / 400);
      const kinds = [
        { kind: 'hall', half: [15, 12], ok: (x, y, i) => T.dev[i] === 1 && Math.hypot(x - mx[0], y - mx[1]) > 50 && Math.hypot(x - mx[0], y - mx[1]) < 240 * cfg.centreScale, score: (x, y) => -Math.hypot(x - mx[0], y - mx[1]) / 240, spacing: 200 },
        { kind: 'temple', half: [20, 15], ok: (x, y, i, k) => k === 0 && have.temple === 0 ? T.dev[i] === 1 && Math.hypot(x - mx[0], y - mx[1]) > 105 * cfg.centreScale && Math.hypot(x - mx[0], y - mx[1]) < 260 * Math.max(1, cfg.centreScale) : reach(x, y) < 1.1, score: (x, y, i, spaced) => .3 * apart(x, y, spaced), spacing: 220, later: [13, 10] },
        { kind: 'monastery', half: [26, 20], ok: (x, y) => reach(x, y) > .5 && reach(x, y) < 1.05, score: (x, y, i) => -Math.abs(reach(x, y) - .8) + (T.riverDist[i] < 120 ? .2 : 0), spacing: 300 },
        { kind: 'barracks', half: [19, 14], ok: (x, y) => town.length ? nearWall(x, y) > 30 && nearWall(x, y) < 120 && insideTown(x, y) : reach(x, y) > .3 && reach(x, y) < .85, score: (x, y) => town.length ? -nearWall(x, y) / 120 : -Math.abs(reach(x, y) - .55), spacing: 250 },
        { kind: 'stronghold', half: [18, 16], ok: (x, y) => town.length ? nearWall(x, y) > 30 && nearWall(x, y) < 100 && insideTown(x, y) : reach(x, y) > .2 && reach(x, y) < .75, score: (x, y, i) => 40 * T.elev[i] - (town.length ? nearWall(x, y) / 100 : 0), spacing: 300 },
        { kind: 'market', half: [16, 12], ok: (x, y, i) => T.dev[i] >= 2 && T.roadDist[i] < 60 && reach(x, y) < 1.05, score: (x, y, i) => -T.roadDist[i] / 60, spacing: 280 },
      ];
      // A planned composition (a ring round its focus) keeps its sectors whole: no institution is set inside it.
      const rings = new Set(S.planned.filter(P => P.focus).map(P => P.id)), inRing = i => i >= 0 && rings.has(T.plannedId[i]);
      const clear = (poly, ctr, bank) => {
        if (!poly.concat([ctr]).every(p => { const i = T.idx(p[0], p[1]); return i >= 0 && T.dev[i] > 0 && T.canDev(i) && T.bank[i] === bank && !T.glacis?.[i] && !inRing(i) && !inReserved(p[0], p[1]) && nearWall(p[0], p[1]) > 24; })) return false;
        if (S.reserved.some(r => GM.distPoly(ctr[0], ctr[1], r.poly) < 40 || r.poly.some(p => GM.pip(p[0], p[1], poly)))) return false;
        if (poly.some((a, k) => T.drySegment && !T.drySegment(...a, ...poly[(k + 1) % poly.length]))) return false;
        const span = Math.max(...poly.map(p => Math.hypot(p[0] - ctr[0], p[1] - ctr[1]))) + 20;
        for (const e of G.query(ctr[0] - span, ctr[1] - span, ctr[0] + span, ctr[1] + span)) {
          const A = G.nodes[e.a], B = G.nodes[e.b], steps = Math.max(2, Math.ceil(Math.hypot(B.x - A.x, B.y - A.y) / 8));
          for (let s = 0; s <= steps; s++) { const x = A.x + ((B.x - A.x) * s) / steps, y = A.y + ((B.y - A.y) * s) / steps; if (Math.abs(x - ctr[0]) > span || Math.abs(y - ctr[1]) > span) continue; if (GM.pip(x, y, poly) || GM.distPoly(x, y, poly) < 16) return false; }
        }
        return true;
      };
      // Up to two links from opposite sides: a precinct hanging from one street would leave its face annular, open
      // ground rather than blocks, whereas two links divide the face it stands in.
      const linksOf = (poly, ctr) => {
        const found = [];
        for (let k = 0; k < poly.length; k++) {
          const a = poly[k], b = poly[(k + 1) % poly.length], x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2, ox = x - ctr[0], oy = y - ctr[1], ol = Math.hypot(ox, oy);
          const hit = G.firstHit(x, y, x + (ox / ol) * 170, y + (oy / ol) * 170, -1, -1);
          // A link runs over developed ground only: outside the footprint it would be a street the countryside does not know.
          const along = Math.max(2, Math.ceil(hit ? hit.t * 170 / (c / 2) : 2)), developed = hit && Array.from({ length: along + 1 }, (_, s) => T.idx(x + (hit.x - x) * s / along, y + (hit.y - y) * s / along)).every(i => i >= 0 && T.dev[i] > 0);
          if (!hit || hit.e.plaza || hit.e.bridge) continue;
          // Meet a junction within 13 m rather than split a street beside it: a sub-6 m stretch would later be contracted.
          const A = G.nodes[hit.e.a], B = G.nodes[hit.e.b], end = [A, B].find(v => Math.hypot(v.x - hit.x, v.y - hit.y) < 13), at = end ? { x: end.x, y: end.y } : hit;
          if (developed && hit.t * 170 > 14 && passable(x, y, at.x, at.y, false)) found.push({ hit: { ...hit, x: at.x, y: at.y }, x, y, side: k });
        }
        found.sort((a, b) => a.hit.t - b.hit.t || a.side - b.side);
        const first = found[0], second = first && found.find(l => (l.side - first.side + 4) % 4 === 2) || found.find(l => l !== first);
        return first ? [first, ...(second ? [second] : [])] : [];
      };
      for (const spec of kinds) {
        // A founding stronghold or citadel court already is the City's stronghold; a castle is added only without one.
        const want = spec.kind === 'stronghold' ? (have.stronghold || S.reserved.some(r => r.kind === 'stronghold') ? 0 : Math.min(1, demand.stronghold || 0)) : Math.max(0, Math.min(demand[spec.kind] || 0, 6) - have[spec.kind]);
        if (!want) continue;
        let made = 0;
        for (let k = 0; k < want && room > 0; k++) {
          const candidates = [], spaced = others(spec.kind);
          for (let y = step; y < ny; y += step) for (let x = step; x < nx; x += step) {
            const i = y * nx + x, px = T.cx(i), py = T.cy(i);
            if (!T.dev[i] || T.glacis?.[i] || inRing(i) || !spec.ok(px, py, i, k) || spaced.some(p => Math.hypot(px - p[0], py - p[1]) < (spec.spacing || 0) * (cfg.centreScale || 1))) continue;
            candidates.push({ x: px, y: py, i, score: spec.score(px, py, i, spaced) + .15 * L.hash(seedOf, x, y, 401 + k) / 4294967296 });
          }
          candidates.sort((a, b) => b.score - a.score || a.i - b.i);
          let done = false;
          for (const q of candidates.slice(0, 48)) {
            const near = G.nearestOnEdges(q.x, q.y, 400, e => e.kind !== 'local' && !e.bridge && !e.plaza);
            let rot = near ? Math.atan2(G.nodes[near.e.b].y - G.nodes[near.e.a].y, G.nodes[near.e.b].x - G.nodes[near.e.a].x) : Math.atan2(S.nrm[1], S.nrm[0]);
            rot += (L.hash(seedOf, q.i, 409) / 4294967296 - .5) * .9 * cfg.irregularity;
            const half = (k > 0 || have[spec.kind] > 0) && spec.later ? spec.later : spec.half, s = size * hint[spec.kind];
            const ax = [Math.cos(rot), Math.sin(rot)], bx = [-ax[1], ax[0]], ctr = [q.x, q.y];
            const poly = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => [ctr[0] + ax[0] * u * half[0] * s + bx[0] * v * half[1] * s, ctr[1] + ax[1] * u * half[0] * s + bx[1] * v * half[1] * s]);
            if (!clear(poly, ctr, T.bank[q.i])) continue;
            const links = linksOf(poly, ctr);
            if (!links.length) continue;
            const episode = T.dev[q.i] || 1, wind = L.compass(q.x - S.M[0], q.y - S.M[1]);
            for (let j = 0; j < 4; j++) G.insertSegment(poly[j][0], poly[j][1], poly[(j + 1) % 4][0], poly[(j + 1) % 4][1], { kind: 'local', plaza: true, episode });
            for (const link of links) G.insertSegment(link.x, link.y, link.hit.x, link.hit.y, { kind: 'local', episode });
            const count = have[spec.kind] + made, id = spec.kind === 'temple' && count === 0 ? 'minster' : spec.kind + '-' + (count + 1);
            const name = spec.kind === 'temple' ? (count === 0 ? 'Minster Close' : wind + ' Church') : spec.kind === 'hall' ? (count === 0 ? 'Town Hall' : wind + ' Hall') : spec.kind === 'monastery' ? wind + ' Abbey' : spec.kind === 'barracks' ? wind + ' Barracks' : spec.kind === 'stronghold' ? wind + ' Castle' : wind + ' Market';
            S.reserved.push(spec.kind === 'market' ? { id, type: 'square', name, poly, market: true } : { id, type: 'institution', kind: spec.kind, name, poly });
            made++; placed++; room--; done = true; break;
          }
          if (!done) break;
        }
        if (made < want) notes.push(spec.kind + ' ' + made + ' of ' + want);
      }
      S.notes.push('Institutions placed from the accepted statistics: ' + placed + (notes.length ? '; unplaced for want of a valid accessible site: ' + notes.join(', ') : '') + '.');
    };
    if (T.imported) placeInstitutions();
    // --- An institutional precinct in the old core, joined to the nearest street.
    for (let tries = 0; tries < 80 && cfg.precinct && !T.imported; tries++) {
      const ang = rnd.range(0, 6.283), d = rnd.range(105, 230) * cfg.centreScale, rot = rnd.range(0, 3.1416);
      const ctr = [S.M[0] + Math.cos(ang) * d, S.M[1] + Math.sin(ang) * d];
      const poly = S.quad(ctr, [Math.cos(rot), Math.sin(rot)], rnd.range(36, 46), rnd.range(26, 34), 4);
      const good = poly.concat([ctr]).every((p) => {
        const i = T.idx(p[0], p[1]);
        return i >= 0 && T.dev[i] === 1 && T.bank[i] === S.foundation.homeComponent && (!S.wall || (GM.pip(p[0], p[1], S.wall) && GM.distPoly(p[0], p[1], S.wall) > 32)) && (!S.defences || S.defences.every(w=>L.wallDistance(...p,w)>32));
      });
      if (!good || GM.distPoly(ctr[0], ctr[1], S.reserved[0].poly) < 70) continue;
      let clash = false;
      for (const e of G.query(ctr[0] - 80, ctr[1] - 80, ctr[0] + 80, ctr[1] + 80)) {
        const A = G.nodes[e.a], B = G.nodes[e.b];
        const steps = Math.max(2, Math.ceil(Math.hypot(B.x - A.x, B.y - A.y) / 8));
        for (let s = 0; s <= steps && !clash; s++) {
          const x = A.x + ((B.x - A.x) * s) / steps, y = A.y + ((B.y - A.y) * s) / steps;
          if (Math.abs(x - ctr[0]) > 90 || Math.abs(y - ctr[1]) > 90) continue;
          if (GM.pip(x, y, poly) || GM.distPoly(x, y, poly) < 16) clash = true;
        }
        if (clash) break;
      }
      if (clash) continue;
      let link = null;
      for (let k = 0; k < 4; k++) {
        const a = poly[k], b = poly[(k + 1) % 4];
        const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
        const ox = mx - ctr[0], oy = my - ctr[1], ol = Math.hypot(ox, oy);
        const hit = G.firstHit(mx, my, mx + (ox / ol) * 170, my + (oy / ol) * 170, -1, -1);
        if (hit && hit.t * 170 > 14 && (!link || hit.t < link.hit.t) && passable(mx, my, hit.x, hit.y, false)) link = { hit, mx, my };
      }
      if (!link) continue;
      for (let k = 0; k < 4; k++) G.insertSegment(poly[k][0], poly[k][1], poly[(k + 1) % 4][0], poly[(k + 1) % 4][1], { kind: 'local', plaza: true, episode: 1 });
      G.insertSegment(link.mx, link.my, link.hit.x, link.hit.y, { kind: 'local', episode: 1 });
      S.reserved.push({ id: 'minster', type: 'institution', name: 'Minster Close', poly });
      break;
    }

    // --- Planned extension: a limited lattice aligned with the road it was laid out from.
    let surveyCandidates=0,surveySegments=0;
    const surveyLimit=Math.min(1500000,Math.max(20000,T.dev.reduce((s,v)=>s+(v?1:0),0)*4));
    for (const P of S.planned) {
      if(P.survey) {
        // The same planned-street stage now surveys real grown quarters. The
        // raster domain, public ground, walls and physical water clip each edge;
        // no rectangle is added to the footprint or used as substitute blocks.
        const transition=1-(cfg.suburbs==='none'?.16:cfg.suburbs==='few'?.08:0)*P.fringe;
        const quarter=cfg.large&&P.episode!==1?Math.max(.85,Math.min(1.15,Math.sqrt(15000/cfg.large.density)))*P.roleGrain:1;
        const grain=(cfg.demandLane||1)*(cfg.districtGrain||1)*([1,3].includes(P.episode)?historyLane:1)*quarter*transition*(P.intramural?cfg.intramural:1);
        const du=82*grain*(P.grid?.u||1),dv=62*grain*(P.grid?.v||1);
        const spread=cfg.surveySpread;
        // The survey draws from its own place (`L.localRng`), never from the order other quarters were laid out in.
        const pr=L.localRng(T.imported.info.urbanSeed,P.cx??P.x,P.cy??P.y,17);
        // A composition's sharp polygon corners can fall in the next cell, outside its raster domain: within one cell of
        // its own ground still counts, so corner vertices, sides and spokes are laid. Grids keep the exact domain.
        const own=i=>i>=0&&T.plannedId[i]===P.id,inside=p=>{const i=T.idx(...p);if(own(i))return true;if(!P.focus||i<0)return false;const x=i%nx,y=(i/nx)|0;for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const xx=x+dx,yy=y+dy;if(xx>=0&&yy>=0&&xx<nx&&yy<ny&&own(yy*nx+xx))return true;}return false;};
        const seg=(p,q,domain=true,collector=false)=>{
          if(!passable(...p,...q,true))return;
          const steps=Math.max(1,Math.ceil(Math.hypot(q[0]-p[0],q[1]-p[1])/(c*.5)));
          if(domain&&Array.from({length:steps+1},(_,k)=>k/steps).some(t=>!inside([p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t])))return;
          if(nearParallel(p,q,true))return;
          G.insertSegment(...p,...q,{kind:collector?'secondary':'local',planned:true,episode:P.episode});
          surveySegments++;
        };
        const visit=()=>{if(++surveyCandidates>surveyLimit)throw new Error('City planned streets exceed the bounded survey work budget. No partial layout can be accepted.');};
        if(P.focus) {
          const tau=Math.PI*2,{factor,sectors}=L.surveyShape(P.layout);
          const polar=i=>{const dx=T.cx(i)-P.cx,dy=T.cy(i)-P.cy,u=dx*P.tx+dy*P.ty,v=dx*P.ux+dy*P.uy,angle=(Math.atan2(v,u)+tau)%tau;return [Math.hypot(u,v)/factor(angle),angle];};
          // Broad sectors leave usable frontage at the innermost ring.
          // The centre is an existing civic/institutional reservation; spokes
          // never subdivide it into tiny triangular pretend building blocks.
          const step=tau/sectors;
          const offset=pr.range(-1,1)*Math.min(spread*P.ringPitch,P.ringPitch-64);
          const radii=P.bands===1?[P.innerRadius,P.outerRadius]:[P.innerRadius,P.innerRadius+P.ringPitch+offset,P.outerRadius];
          const pos=(a,b)=>{const angle=b*step,r=radii[a]*factor(angle),u=Math.cos(angle)*r,v=Math.sin(angle)*r;return [P.cx+P.tx*u+P.ux*v,P.cy+P.ty*u+P.uy*v];};
          const lower=value=>{let lo=0,hi=radii.length;while(lo<hi){const m=(lo+hi)>>1;if(radii[m]<value)lo=m+1;else hi=m;}return lo;};
          const candidates=new Set();
          // Enumerate only ring vertices covered by occupied cells. Angular
          // wrap and polygon corners are included; no empty radial envelope is
          // scanned, even for thin or geographically separated quarters.
          for(const i of P.cellIndices){visit();const [r,angle]=polar(i),pad=c*1.6,angular=Math.asin(Math.min(1,pad/Math.max(pad,r)))/step;
            for(let a=lower(r-pad);a<radii.length&&radii[a]<=r+pad;a++)for(let b=Math.ceil(angle/step-angular);b<=Math.floor(angle/step+angular);b++){const j=(b%sectors+sectors)%sectors;if(inside(pos(a,j)))candidates.add(a*sectors+j);}}
          delete P.cellIndices;
          const lattice=[...candidates].sort((a,b)=>a-b);
          for(const k of lattice){visit();const a=Math.floor(k/sectors),b=k%sectors,p=pos(a,b),q=pos(a,(b+1)%sectors);
            if(inside(p)&&inside(q)){
              const parts=P.layout==='radial'?Math.max(1,Math.ceil(radii[a]*step/32)):1;
              let from=p;for(let j=1;j<=parts;j++){const angle=(b+j/parts)*step,r=radii[a]*factor(angle),to=[P.cx+(P.tx*Math.cos(angle)+P.ux*Math.sin(angle))*r,P.cy+(P.ty*Math.cos(angle)+P.uy*Math.sin(angle))*r];seg(from,to,true,a%4===0);from=to;}
            }
            if(a+1<radii.length&&inside(p)&&inside(pos(a+1,b)))seg(p,pos(a+1,b),true);
          }
          // Imported: a polygonal band with fewer than six sectors (a triangle), or whose sectors would exceed the largest
          // block, gains a spoke at each sector's middle, so its ground becomes blocks rather than three vast wedges or open
          // faces. Circular rings keep their parts above.
          if(T.imported&&P.layout!=='radial'){
            const sectorM2=sectors/2*Math.sin(tau/sectors)*(radii[radii.length-1]**2-radii[0]**2)/sectors/(radii.length-1);
            if(sectors<6||sectorM2>cfg.maxBlock*.8)for(let b=0;b<sectors;b++)for(let a=0;a+1<radii.length;a++){
              const at=(r,angle)=>{const k=radii[r]*factor(angle);return [P.cx+(P.tx*Math.cos(angle)+P.ux*Math.sin(angle))*k,P.cy+(P.ty*Math.cos(angle)+P.uy*Math.sin(angle))*k];},angle=(b+.5)*step,p=at(a,angle),q=at(a+1,angle);
              if(inside(p)&&inside(q))seg(p,q,true);
            }
          }
          // Join clipped spokes/rings to the real corridor or neighbouring
          // streets, using the same passability and graph insertion as grids.
          for(const k of lattice){visit();const a=Math.floor(k/sectors),b=k%sectors,p=pos(a,b),N=G.findNode(...p,3);if(!N||!inside(p))continue;
            const angle=b*step,dx=P.tx*Math.cos(angle)+P.ux*Math.sin(angle),dy=P.ty*Math.cos(angle)+P.uy*Math.sin(angle);
            for(const sign of [-1,1]){const next=a+sign;if(next>=0&&next<radii.length&&inside(pos(next,b)))continue;const distance=du*1.25,hit=G.firstHit(N.x,N.y,N.x+sign*dx*distance,N.y+sign*dy*distance,N.id,-1);if(!hit||hit.e.bridge||hit.t*distance<9)continue;const A=G.nodes[hit.e.a],B=G.nodes[hit.e.b],end=[A,B].find(v=>Math.hypot(v.x-hit.x,v.y-hit.y)<13);seg([N.x,N.y],end?[end.x,end.y]:[hit.x,hit.y],false);}
          }
          continue;
        }
        const na=Math.ceil(P.Lu/du)+1,nbv=Math.ceil(P.Lv/dv)+1;
        const ua=[0],vb=[0];
        for(let k=1;k<=na;k++){ua[k]=ua[k-1]+du*pr.range(1-spread,1+spread);ua[-k]=ua[-k+1]-du*pr.range(1-spread,1+spread);}
        for(let k=1;k<=nbv;k++){vb[k]=vb[k-1]+dv*pr.range(1-spread,1+spread);vb[-k]=vb[-k+1]-dv*pr.range(1-spread,1+spread);}
        const pos=(a,b)=>[P.x+P.tx*ua[a]+P.ux*vb[b],P.y+P.ty*ua[a]+P.uy*vb[b]];
        // Enumerate the lattice from occupied cells. Thin or separated quarters
        // may have a very large empty bounding rectangle; scanning it per
        // quarter would spend work on land that cannot receive a street.
        const lower=(axis,lo,hi,value)=>{while(lo<hi){const mid=(lo+hi)>>1;if(axis[mid]<value)lo=mid+1;else hi=mid;}return lo;};
        const candidates=new Set(),pad=c*(Math.abs(P.tx)+Math.abs(P.ty))/2+1e-7;
        for(const i of P.cellIndices) {
          if(++surveyCandidates>surveyLimit)throw new Error('City planned streets exceed the bounded survey work budget. No partial layout can be accepted.');
          const dx=T.cx(i)-P.x,dy=T.cy(i)-P.y,v=dx*P.ux+dy*P.uy,u=dx*P.tx+dy*P.ty;
          for(let a=lower(ua,-na,na,u-pad);a<na&&ua[a]<=u+pad;a++)for(let b=lower(vb,-nbv,nbv,v-pad);b<nbv&&vb[b]<=v+pad;b++)if(inside(pos(a,b)))candidates.add((a+na)*2*nbv+b+nbv);
        }
        delete P.cellIndices;
        const lattice=[...candidates].sort((a,b)=>a-b),indices=k=>[Math.floor(k/(2*nbv))-na,k%(2*nbv)-nbv];
        const mod=(a,b)=>(a%b+b)%b;
        const collector=(a,b,da)=>da?b===Math.round(P.centreV/dv)||mod(b,P.grid?.avenues||5)===0:a===Math.round(P.centreU/du)||mod(a,P.grid?.avenues||5)===0;
        for(const k of lattice) {
          if(++surveyCandidates>surveyLimit)throw new Error('City planned streets exceed the bounded survey work budget. No partial layout can be accepted.');
          const [a,b]=indices(k);
          const p=pos(a,b);if(!inside(p))continue;
          for(const [da,db]of [[1,0],[0,1]]){
            const avenue=collector(a,b,da);
            // Some cross streets stop at the next street, forming long blocks
            // and T junctions. The perpendicular mesh and avenues stay intact.
            if(db&&P.grid?.merge&&!avenue&&mod(a,P.grid.merge)===1&&mod(Math.floor(b/3),2)===0)continue;
            const q=pos(a+da,b+db);if(inside(q))seg(p,q,true,avenue);
          }
        }
        for(const k of lattice) {
          if(++surveyCandidates>surveyLimit)throw new Error('City planned streets exceed the bounded survey work budget. No partial layout can be accepted.');
          const [a,b]=indices(k);
          const p=pos(a,b),N=G.findNode(...p,3);if(!N||!inside(p))continue;
          for(const [da,db,dx,dy,pitch]of [[1,0,P.tx,P.ty,du],[-1,0,-P.tx,-P.ty,du],[0,1,P.ux,P.uy,dv],[0,-1,-P.ux,-P.uy,dv]]) {
            if(inside(pos(a+da,b+db)))continue;
            const reach=pitch*1.25,hit=G.firstHit(N.x,N.y,N.x+dx*reach,N.y+dy*reach,N.id,-1);
            if(!hit||hit.e.bridge||hit.t*reach<9)continue;
            const A=G.nodes[hit.e.a],B=G.nodes[hit.e.b],end=[A,B].find(v=>Math.hypot(v.x-hit.x,v.y-hit.y)<13);
            seg([N.x,N.y],end?[end.x,end.y]:[hit.x,hit.y],false);
          }
        }
        continue;
      }
      const du = rnd.range(84, 100), dv = rnd.range(56, 66);
      const na = Math.ceil(P.Lu / du) + 1, nbv = Math.ceil(P.Lv / dv) + 1;
      // Block lengths vary a little from row to row and column to column.
      const ua = [rnd.range(-0.3, 0.3) * du - (na + 0.5) * du], vb = [0];
      for (let k = 1; k <= 2 * na + 1; k++) ua.push(ua[k - 1] + du * rnd.range(0.8, 1.22));
      for (let k = 1; k <= nbv + 1; k++) vb.push(vb[k - 1] + dv * rnd.range(0.85, 1.2));
      const pos = (a, b) => [P.x + P.tx * ua[a + na] + P.ux * vb[b], P.y + P.ty * ua[a + na] + P.uy * vb[b]];
      const inside = (a, b) => {
        if (b < 1) return false;
        const p = pos(a, b), i = T.idx(p[0], p[1]);
        return i >= 0 && T.plannedId[i] === P.id;
      };
      const attrs = { kind: 'local', planned: true, episode: 4 };
      const seg = (p, q) => { if (passable(p[0], p[1], q[0], q[1], false)) G.insertSegment(p[0], p[1], q[0], q[1], attrs); };
      for (let a = -na; a <= na; a++) for (let b = 1; b <= nbv; b++) {
        if (!inside(a, b)) continue;
        if (inside(a + 1, b)) seg(pos(a, b), pos(a + 1, b));
        if (inside(a, b + 1)) seg(pos(a, b), pos(a, b + 1));
      }
      // Join the open lattice ends to whatever street lies just beyond them.
      const dirs = [[1, 0, P.tx, P.ty, du], [-1, 0, -P.tx, -P.ty, du], [0, 1, P.ux, P.uy, dv], [0, -1, -P.ux, -P.uy, dv]];
      for (let a = -na; a <= na; a++) for (let b = 1; b <= nbv; b++) {
        if (!inside(a, b)) continue;
        const p = pos(a, b);
        const N = G.findNode(p[0], p[1], 3);
        if (!N) continue;
        for (const [da, db, dx, dy, step] of dirs) {
          if (inside(a + da, b + db)) continue;
          const reach = step * (db === -1 ? 1.7 : 0.95);
          const hit = G.firstHit(N.x, N.y, N.x + dx * reach, N.y + dy * reach, N.id, -1);
          if (!hit || hit.e.bridge || hit.t * reach < 8) continue;
          const A = G.nodes[hit.e.a], B = G.nodes[hit.e.b];
          let tx = hit.x, ty = hit.y;
          for (const E of [A, B]) if (Math.hypot(E.x - hit.x, E.y - hit.y) < 13) { tx = E.x; ty = E.y; }
          seg([N.x, N.y], [tx, ty]);
        }
      }
      let sq = null;
      for (let a = -na; a <= na; a++) for (let b = 1; b <= nbv; b++) {
        if (!(inside(a, b) && inside(a + 1, b) && inside(a, b + 1) && inside(a + 1, b + 1))) continue;
        const score = -Math.abs((ua[a + na] + ua[a + na + 1]) / 2 - P.Lu / 2) / du - Math.abs(b - 2.5) * 0.7;
        if (!sq || score > sq.score) sq = { a, b, score };
      }
      if (sq) S.reserved.push({ id: 'new-market-' + P.id, type: 'square', name: 'New Market', poly: [pos(sq.a, sq.b), pos(sq.a + 1, sq.b), pos(sq.a + 1, sq.b + 1), pos(sq.a, sq.b + 1)] });
    }

    // --- Grown streets.
    // Imported buds draw from their own stream, seeded by where and how they start (`L.localRng`): a street grows the
    // same way wherever its surroundings are the same, so a calibration pass or a Profile change reshapes the network
    // locally instead of reshuffling every later draw. Synthetic presets keep the single sequential stream.
    const local = T.imported ? (x, y, k) => L.localRng(T.imported.info.urbanSeed, x, y, k) : null;
    const heap = new L.Heap();
    const push = (b) => {
      const N = G.nodes[b.node];
      heap.push((devAt(N.x, N.y) || 5) * 1e5 + b.len + b.gen * 40 + (b.r || rnd)() * 10, b);
    };
    const newBud = (node, ang, gen, len, p) => {
      const N = G.nodes[node], r = local ? local(N.x, N.y, 13 + gen * 31 + Math.round(((ang % 6.2832) + 6.2832) % 6.2832 * 4)) : rnd;
      return {
        node, ang, gen, len,
        sL: r.range(0, p.branch[0] * 0.7), sR: r.range(0, p.branch[0] * 0.7),
        nL: r.range(p.branch[0], p.branch[1]), nR: r.range(p.branch[0], p.branch[1]),
        curv: r.range(-1, 1) * p.drift, ...(local ? { r } : {}),
      };
    };

    // A new street may not run close beside another street heading the same way.
    let pgap = 30;
    const crowded = (N, bx, by, gap, hitEdge, E) => {
      const mx = (N.x + bx) / 2, my = (N.y + by) / 2;
      const l = Math.hypot(bx - N.x, by - N.y) || 1;
      const dx = (bx - N.x) / l, dy = (by - N.y) / l;
      for (const e of G.query(mx - gap, my - gap, mx + gap, my + gap)) {
        if (e === hitEdge || e.a === N.id || e.b === N.id || (E && (e.a === E.id || e.b === E.id))) continue;
        const A = G.nodes[e.a], B = G.nodes[e.b];
        if (GM.ptSeg(mx, my, A.x, A.y, B.x, B.y).d > gap) continue;
        const el = Math.hypot(B.x - A.x, B.y - A.y) || 1;
        if (Math.abs((dx * (B.x - A.x) + dy * (B.y - A.y)) / el) > 0.9) return true;
      }
      return false;
    };
    // Splitting moves the structural check's water samples (generate.js, check 3). An imported street beside a channel
    // is never split where either half would sample the conservative water mask: that layout would be refused.
    const wetSplit = (e, x, y) => T.imported && !T.vectorWater && !e.bridge && [G.nodes[e.a], G.nodes[e.b]].some((P) => { for (let k = 1; k < 6; k++) { const i = T.idx(P.x + (x - P.x) * k / 6, P.y + (y - P.y) * k / 6); if (i >= 0 && T.water[i]) return true; } return false; });
    // A detached quarter may need to cross its own streets before reaching the market's network.
    // Planar insertion joins those crossings; bridges and shallow junctions still refuse the whole line.
    const clearThrough = (N, x, y) => {
      const dx = x - N.x, dy = y - N.y, len = Math.hypot(dx, dy);
      if (!len) return false;
      for (const e of G.query(Math.min(N.x, x), Math.min(N.y, y), Math.max(N.x, x), Math.max(N.y, y))) {
        const A = G.nodes[e.a], B = G.nodes[e.b], hit = GM.segInt(N.x, N.y, x, y, A.x, A.y, B.x, B.y);
        if (!hit || hit.t < 1e-7 || hit.t > 1 - 1e-7) continue;
        const el = Math.hypot(B.x - A.x, B.y - A.y);
        if (e.bridge || !el || Math.abs((dx * (B.x - A.x) + dy * (B.y - A.y)) / (len * el)) > COS35) return false;
      }
      return true;
    };
    // Join node N to the street it has met, as a clean junction or not at all.
    const link = (N, E, through = false) => {
      if (E.id === N.id || G.edgeBetween(N.id, E.id)) return null;
      const d = Math.hypot(E.x - N.x, E.y - N.y);
      if (d < 9) return null;
      const ux = (E.x - N.x) / d, uy = (E.y - N.y) / d;
      if (!angleOK(E, -ux, -uy, COS35) || !angleOK(N, ux, uy, COS35)) return null;
      if (through ? !clearThrough(N, E.x, E.y) : G.firstHit(N.x, N.y, E.x, E.y, N.id, E.id)) return null;
      if (!passable(N.x, N.y, E.x, E.y, false) || crowded(N, E.x, E.y, pgap, null, E)) return null;
      const attrs={ kind: 'local', episode: epAt(N.x, N.y, E.x, E.y), ...(grammarAt((N.x+E.x)/2,(N.y+E.y)/2)?.planned?{planned:true}:{}) };
      // A ring/spoke end can lie exactly on a new connector. Floating endpoint
      // intersection tests alone can miss that junction; use the shared planar
      // arranger to retain it rather than drawing across an existing corner.
      if(structuralPattern)G.insertSegment(N.x,N.y,E.x,E.y,attrs,.0001);else G.addEdge(N.id,E.id,attrs);
      return E;
    };
    const connect = (N, dx, dy, hit, maxPerp, through = false) => {
      const e = hit.e;
      if (e.bridge || e.dead) return null;
      if (Math.hypot(hit.x - N.x, hit.y - N.y) < 9) return null;
      const A = G.nodes[e.a], B = G.nodes[e.b];
      const E = Math.hypot(hit.x - A.x, hit.y - A.y) < Math.hypot(hit.x - B.x, hit.y - B.y) ? A : B;
      if (Math.hypot(hit.x - E.x, hit.y - E.y) < 13) return link(N, E, through);
      const el = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      let px = hit.x, py = hit.y;
      if (Math.abs((dx * (B.x - A.x) + dy * (B.y - A.y)) / el) > 0.77) {
        // Too shallow a meeting: drop a perpendicular onto the street instead.
        const f = GM.ptSeg(N.x, N.y, A.x, A.y, B.x, B.y);
        if (f.t < 0.1 || f.t > 0.9 || f.d < 12 || f.d > maxPerp) return null;
        if (!angleOK(N, (f.x - N.x) / f.d, (f.y - N.y) / f.d, COS35)) return null;
        px = f.x; py = f.y;
      }
      const h2 = G.firstHit(N.x, N.y, px, py, N.id, -1);
      if (through ? !clearThrough(N, px, py) : h2 && h2.e !== e && h2.t < (cfg.large?1-1e-9:.98)) return null;
      if (!passable(N.x, N.y, px, py, false) || crowded(N, px, py, pgap, e)) return null;
      if (wetSplit(e, px, py)) return null;
      const m = G.splitEdge(e, px, py);
      const attrs={ kind: 'local', episode: epAt(N.x, N.y, px, py), ...(grammarAt((N.x+px)/2,(N.y+py)/2)?.planned?{planned:true}:{}) };
      if(structuralPattern)G.insertSegment(N.x,N.y,m.x,m.y,attrs,.0001);else G.addEdge(N.id,m.id,attrs);
      return m;
    };

    // A clipped survey may leave a real lattice component just short of its
    // founding corridor. Connect its boundary through actual grown dry ground
    // before organic buds and cleanup, rather than losing whole served quarters
    // or enlarging demographic demand to compensate for disconnected streets.
    let surveyLinks=0,surveyLinkAttempts=0;
    if(surveyCandidates) {
      const reached=new Set(),stack=[...foundingNetwork];
      while(stack.length){const id=stack.pop();if(reached.has(id))continue;reached.add(id);for(const e of G.nodes[id].e)stack.push(e.a===id?e.b:e.a);}
      const visited=new Set(reached),reach=180*(cfg.demandLane||1)*(cfg.districtGrain||1);
      for(const first of G.nodes) {
        if(visited.has(first.id)||!first.e.some(e=>e.planned))continue;
        const component=[],queue=[first.id];visited.add(first.id);
        while(queue.length){const id=queue.pop(),N=G.nodes[id];component.push(N);for(const e of N.e){const to=e.a===id?e.b:e.a;if(!visited.has(to)){visited.add(to);queue.push(to);}}}
        const candidates=[];
        for(const N of component)if(N.e.length<=2) {
          const near=G.nearestOnEdges(N.x,N.y,reach,e=>!e.bridge&&reached.has(e.a)&&reached.has(e.b));
          if(near&&near.d>=9&&passable(N.x,N.y,near.x,near.y,true))candidates.push({N,near});
        }
        candidates.sort((a,b)=>a.near.d-b.near.d||a.N.id-b.N.id);
        for(const {N,near}of candidates.slice(0,16)) {
          surveyLinkAttempts++;pgap=24*(cfg.districtGrain||1);
          const d=Math.hypot(near.x-N.x,near.y-N.y),linked=connect(N,(near.x-N.x)/d,(near.y-N.y)/d,{...near,x:near.x,y:near.y},reach);
          if(linked){surveyLinks++;for(const n of component)reached.add(n.id);reached.add(linked.id);visited.add(linked.id);break;}
        }
      }
    }

    // Buds along every existing street inside developed ground.
    const specs = [];
    for (const e of G.live()) {
      if (e.bridge || e.planned) continue;
      const A = G.nodes[e.a], B = G.nodes[e.b];
      const len = G.len(e);
      const ch = charAt((A.x + B.x) / 2, (A.y + B.y) / 2);
      if (!ch || ch === 'planned') continue;
      const p = grammarAt((A.x + B.x) / 2, (A.y + B.y) / 2);
      const spacing = (p.branch[0] + p.branch[1]) / 2;
      if (len < 0.55 * spacing) continue;
      const cnt = Math.max(1, Math.round(len / spacing));
      const tx = (B.x - A.x) / len, ty = (B.y - A.y) / len;
      const ts = [[], []], er = local ? local((A.x + B.x) / 2, (A.y + B.y) / 2, 11) : rnd;
      for (let s = 0; s < 2; s++) for (let k = 0; k < cnt; k++) {
        const stagger = p.stagger ?? .3;
        let t = (k + 0.5 + (e.plaza ? 0 : er.range(-stagger, stagger))) / cnt;
        if (s === 1) for (const o of ts[0]) if (Math.abs(o - t) * len < 14) t = o;
        if (t * len < 12 || (1 - t) * len < 12) continue;
        ts[s].push(t);
        const sg = s ? -1 : 1;
        specs.push({ x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t, ang: Math.atan2(tx * sg, -ty * sg) + er.range(-1, 1) * p.jit * 0.6, p });
      }
    }
    for (const s of specs) {
      const near = G.nearestOnEdges(s.x, s.y, 1.5);
      if (!near) continue;
      const hit = G.findNode(near.x, near.y, 2);
      if (!hit && wetSplit(near.e, near.x, near.y)) continue;
      const N = hit || G.splitEdge(near.e, near.x, near.y);
      push(newBud(N.id, s.ang, 0, 0, s.p));
    }

    const steer = (ang, x, y, p) => {
      const i = T.idx(x, y);
      if (p.axis !== undefined) {
        let d = ang - p.axis;
        d -= Math.round(d / (Math.PI / 2)) * (Math.PI / 2);
        // Retain a corridor's own bearing at a markedly different frontage;
        // survey alignment must not turn a through-lane across its neighbours.
        if (Math.abs(d) < (p.snap ?? .35)) ang -= d * p.order;
      }
      if (i < 0 || !p.field) return ang;
      let target;
      if (p.field === 'shape') {
        target = S.coreShape.tangentAt(x, y);
        if (target === null) return ang;
        let d = ang - target;
        d -= Math.round(d / (Math.PI / 2)) * (Math.PI / 2);
        return ang - d * p.shapeHold;
      }
      if (p.field === 'river') {
        const r = (T.riverDirections || R)[T.riverIdx[i]];
        target = Math.atan2(r.ty, r.tx);
        let d = ang - target;
        d -= Math.round(d / (Math.PI / 2)) * (Math.PI / 2);
        return ang - d * 0.6;
      }
      const xx = i % nx, yy = (i / nx) | 0;
      const gx = T.elev[yy * nx + Math.min(xx + 1, nx - 1)] - T.elev[yy * nx + Math.max(xx - 1, 0)];
      const gy = T.elev[Math.min(yy + 1, ny - 1) * nx + xx] - T.elev[Math.max(yy - 1, 0) * nx + xx];
      // Imported ground below Saga's `gentle` slope has no contour worth following.
      if (T.imported ? T.slopeN[i] * L.SAGA_SLOPE.steep < L.SAGA_SLOPE.gentle || Math.hypot(gx, gy) < 1e-9 : Math.hypot(gx, gy) < (T.relief ? .00001 : .2)) return ang;
      target = Math.atan2(gx, -gy);
      let d = ang - target;
      d -= Math.round(d / Math.PI) * Math.PI;
      return Math.abs(d) < 0.95 ? ang - d * (p.contour ?? 0.5) : ang;
    };

    let guard = 0;
    const grownCells=cfg.large||T.shore||T.relief||surveyCandidates?T.dev.reduce((s,v)=>s+(v?1:0),0):0;
    const stepLimit=cfg.large?Math.min(1000000,Math.max(40000,Math.ceil(grownCells*c*c/10000*50))):cfg.maxSteps;
    while (heap.size && guard++ < stepLimit) {
      const b = heap.pop();
      const N = G.nodes[b.node];
      const ch = charAt(N.x, N.y);
      if (!ch || ch === 'planned') continue;
      const p = grammarAt(N.x, N.y), br = b.r || rnd;
      pgap = p.branch[0] * 0.6;
      const len = br.range(p.seg[0], p.seg[1]);
      const ang = steer(b.ang + b.curv * len, N.x, N.y, p);
      const dx = Math.cos(ang), dy = Math.sin(ang);
      if (!angleOK(N, dx, dy, COS38)) continue;
      const reach = len * 1.75;
      const hit = G.firstHit(N.x, N.y, N.x + dx * reach, N.y + dy * reach, N.id, -1);
      if (hit) {
        const m = connect(N, dx, dy, hit, len * 1.8);
        if (m && !hit.e.plaza && br() < p.cross) {
          const nb2 = newBud(m.id, ang, b.gen, b.len + hit.t * reach, p);
          nb2.curv = b.curv;
          push(nb2);
        }
        continue;
      }
      const tx = N.x + dx * len, ty = N.y + dy * len;
      const tch = charAt(tx, ty);
      if (!tch || tch === 'planned' || !passable(N.x, N.y, tx, ty, true) || crowded(N, tx, ty, pgap, null)) continue;
      const near = G.nearestOnEdges(tx, ty, Math.min(p.gap, 0.8 * len), (e) => e.a !== N.id && e.b !== N.id);
      if (near) {
        const d = Math.hypot(near.x - N.x, near.y - N.y);
        if (d > 9 && ((near.x - N.x) * dx + (near.y - N.y) * dy) / d > 0.5 && angleOK(N, (near.x - N.x) / d, (near.y - N.y) / d, COS35)) {
          connect(N, (near.x - N.x) / d, (near.y - N.y) / d, near, len * 1.8);
        }
        continue;
      }
      const m = G.addNode(tx, ty);
      G.addEdge(N.id, m.id, { kind: 'local', episode: epAt(N.x, N.y, tx, ty), ...(p.planned?{planned:true}:{}) });
      const total = b.len + len;
      b.sL += len; b.sR += len;
      if (b.gen < p.maxGen) {
        if (b.sL >= b.nL) { push(newBud(m.id, ang - Math.PI / 2 + br.range(-1, 1) * p.jit, b.gen + 1, total, p)); b.sL = 0; b.nL = br.range(p.branch[0], p.branch[1]); }
        if (b.sR >= b.nR) { push(newBud(m.id, ang + Math.PI / 2 + br.range(-1, 1) * p.jit, b.gen + 1, total, p)); b.sR = 0; b.nR = br.range(p.branch[0], p.branch[1]); }
      }
      b.node = m.id; b.ang = ang; b.len = total;
      if (br() < 0.15) b.curv = br.range(-1, 1) * p.drift;
      push(b);
    }
    if (heap.size) S.notes.push('Street growth stopped at its step limit.');
    if(cfg.large||T.shore||T.relief||surveyCandidates)S.streetBudget={used:guard,limit:stepLimit,pending:heap.size,grownHa:grownCells*c*c/10000,...(surveyCandidates?{surveyCandidates,surveySegments,surveyLimit,surveyLinks,surveyLinkAttempts}:{})};

    // --- Dead ends: join them onward where a street lies ahead, drop short stubs.
    const peripheral = (N) => {
      for (let k = 0; k < 8; k++) if (!devAt(N.x + Math.cos((k * Math.PI) / 4) * 45, N.y + Math.sin((k * Math.PI) / 4) * 45)) return true;
      return false;
    };
    // With `purposeless`, a dead end is trimmed back over every edge that predicate names, whatever its length, until
    // a junction or an edge with a purpose; trees take one pass per branching level.
    const cleanup = (extend, purposeless) => {
      for (let pass = 0; pass < (purposeless ? 256 : 5); pass++) {
        let changed = false;
        for (const N of G.nodes) {
          if (N.e.length !== 1) continue;
          const e = N.e[0];
          if (e.kind === 'primary' || e.bridge || e.plaza || e.connector || T.imported && e.route >= 0) continue;
          const O = G.nodes[e.a === N.id ? e.b : e.a];
          const l = Math.hypot(N.x - O.x, N.y - O.y) || 1;
          const dx = (N.x - O.x) / l, dy = (N.y - O.y) / l;
          if (extend) {
            const hit = G.firstHit(N.x, N.y, N.x + dx * 85, N.y + dy * 85, N.id, -1);
            if (hit && connect(N, dx, dy, hit, 70)) { changed = true; continue; }
          }
          const chain = [];
          let len = 0, cur = N, prev = null;
          for (;;) {
            const ne = cur.e.find((x) => x !== prev);
            if (!ne || ne.kind === 'primary' || ne.bridge || ne.plaza || ne.connector || T.imported && ne.route >= 0) break;
            if (purposeless && !purposeless(ne)) break;
            chain.push(ne);
            len += G.len(ne);
            cur = G.nodes[ne.a === cur.id ? ne.b : ne.a];
            prev = ne;
            if (cur.e.length !== 2) break;
          }
          if (purposeless ? chain.length > 0 : len < 55 || (!peripheral(N) && len < 130)) {
            for (const x of chain) G.removeEdge(x);
            changed = true;
          }
        }
        if (!changed) break;
      }
    };
    pgap = 24;
    cleanup(true);

    // Imported generation first tries to join each detached street component (grown from a quay, a lane beyond a
    // glacis or an isolated bud) to the network reached from the market, by one real street over developed ground or
    // a glacis, never through a wall, water or reservation. A roadless fortified holding can have no inherited
    // approach near a suburb after removal of the automatic exterior wall lane. Only there, try a second bounded
    // reach with real planar junctions before discarding the quarter. At most thirty-two tries per reach/component.
    if (T.imported) {
      const roots = [G.findNode(S.M[0], S.M[1], 120), ...(S.islands || []).map(a => G.findNode(...a.M, 120))].filter(Boolean);
      const reached = new Set(), stack = roots.map(n => n.id);
      const spread = () => { while (stack.length) { const id = stack.pop(); if (reached.has(id)) continue; reached.add(id); for (const e of G.nodes[id].e) stack.push(e.a === id ? e.b : e.a); } };
      spread();
      const components = [], seen = new Set(reached);
      for (const first of G.nodes) {
        if (seen.has(first.id) || !first.e.length) continue;
        const nodes = [], queue = [first.id]; seen.add(first.id);
        while (queue.length) { const id = queue.pop(); nodes.push(G.nodes[id]); for (const e of G.nodes[id].e) { const o = e.a === id ? e.b : e.a; if (!seen.has(o)) { seen.add(o); queue.push(o); } } }
        if (nodes.length >= 3) components.push(nodes);
      }
      components.sort((a, b) => b.length - a.length || a[0].id - b[0].id);
      pgap = 24 * (cfg.districtGrain || 1);
      for (const component of components) {
        if (component.some(N => reached.has(N.id))) continue;
        const reaches = !S.entrances.length && cfg.glacis > 0 ? [180, 320] : [180];
        for (const reach of reaches) {
          const tries = [];
          // Every reached street whose joining line is clear and passable, not only the nearest (possibly across a wall).
          for (const N of component) if (N.e.length <= 3) for (const e of G.query(N.x - reach, N.y - reach, N.x + reach, N.y + reach)) {
            if (e.dead || e.bridge || !reached.has(e.a) || !reached.has(e.b)) continue;
            const A = G.nodes[e.a], B = G.nodes[e.b], f = GM.ptSeg(N.x, N.y, A.x, A.y, B.x, B.y);
            if (f.d < 9 || f.d > reach || crossesWall(N.x, N.y, f.x, f.y) || !passable(N.x, N.y, f.x, f.y, false)) continue;
            tries.push({ N, near: { e, x: f.x, y: f.y, t: f.t, d: f.d } });
          }
          tries.sort((a, b) => a.near.d - b.near.d || a.N.id - b.N.id || a.near.e.id - b.near.e.id);
          for (const { N, near } of tries.slice(0, 32)) {
            const d = Math.hypot(near.x - N.x, near.y - N.y);
            if (connect(N, (near.x - N.x) / d, (near.y - N.y) / d, { ...near }, reach, reach > 180)) { for (const n of component) stack.push(n.id); spread(); break; }
          }
          if (component.some(N => reached.has(N.id))) break;
        }
      }
    }
    // Anything left unattached to the main network is dropped and reported.
    const start = G.findNode(S.M[0], S.M[1], 120);
    if (start) {
      const roots=[start,...(S.islands||[]).map(a=>G.findNode(...a.M,120)).filter(Boolean)];
      const seen = new Set(roots.map(n=>n.id));
      const stack = roots.slice();
      while (stack.length) {
        const N = stack.pop();
        for (const e of N.e) { const O = G.nodes[e.a === N.id ? e.b : e.a]; if (!seen.has(O.id)) { seen.add(O.id); stack.push(O); } }
      }
      let lost = 0;
      for (const e of G.live()) if (!seen.has(e.a)) { lost += G.len(e); G.removeEdge(e); }
      if (lost > 400) S.notes.push(Math.round(lost) + ' m of street could not be joined to the network and was removed.');
    }
    const geographical=!!(structuralPattern||T.shore||T.relief||S.riverAccess?.length);
    if(S.riverAccess?.length||structuralPattern)for(const e of G.live())if(e.bridge) {
      const a=G.nodes[e.a],b=G.nodes[e.b];
      // Street junctions can subdivide the dry abutment of a local crossing.
      // Only its real water span is a bridge; dry pieces remain ordinary roads
      // and may share a single junction through the usual bounded contraction.
      if(T.drySegment?.(a.x,a.y,b.x,b.y)&&(structuralPattern?S.bridges:S.riverAccess).some(s=>GM.ptSeg(a.x,a.y,...s.a,...s.b).d<.01&&GM.ptSeg(b.x,b.y,...s.a,...s.b).d<.01))e.bridge=false;
    }
    const relocated=(poly,from,to)=>poly.map(p=>Math.hypot(p[0]-from.x,p[1]-from.y)<.02?[to.x,to.y]:p).filter((p,k,ring)=>Math.hypot(p[0]-ring[(k+ring.length-1)%ring.length][0],p[1]-ring[(k+ring.length-1)%ring.length][1])>.01);
    const clearPublic=(a,b,edge)=>S.reserved.every(r=>{
      const from=G.nodes[edge.a===b.id?edge.b:edge.a],changed=r.poly.some(p=>Math.hypot(p[0]-from.x,p[1]-from.y)<.02),poly=changed?relocated(r.poly,from,a):r.poly;
      if(changed&&(poly.length<3||Math.abs(GM.area(poly))<20))return false;
      for(let k=0;changed&&k<poly.length;k++) {
        const p=poly[k],q=poly[(k+1)%poly.length];
        if(T.drySegment&&!T.drySegment(...p,...q))return false;
        if(poly.some((v,j)=>j>k+1&&!(k===0&&j===poly.length-1)&&GM.segInt(...p,...q,...v,...poly[(j+1)%poly.length])))return false;
        if(wallSegs.some(([v,w])=>GM.ptSeg(...p,...v,...w).d<6))return false;
      }
      const cuts=[0,1];for(let k=0;k<poly.length;k++){const hit=GM.segInt(a.x,a.y,b.x,b.y,...poly[k],...poly[(k+1)%poly.length]);if(hit)cuts.push(hit.t);}
      cuts.sort((a,b)=>a-b);
      return cuts.slice(1).every((t,k)=>{const f=(cuts[k]+t)/2,x=a.x+(b.x-a.x)*f,y=a.y+(b.y-a.y)*f;return !GM.pip(x,y,poly)||GM.distPoly(x,y,poly)<.5;});
    });
    // Public boundary vertices and their graph junction are one geometry. A
    // bounded junction contraction may refine both together, after proving the
    // candidate public polygon, water clearance and defensive separation.
    const relocatePublic=(from,to)=>{for(const r of S.reserved)r.poly=relocated(r.poly,from,to);};
    // Principal terrain routing already permits dry marsh/gradient approaches.
    // Contraction must keep their continuous water proof without treating an
    // existing arterial as newly developable residential ground.
    for (let pass = 0; pass < (T.channels || geographical ? 4 : 1); pass++) {
      let contracted = false;
      const pending=G.live(),limit=pending.length*4;
      for (let k=0;k<pending.length;k++) {const e=pending[k];if (!e.dead && !e.bridge && G.len(e) < 6) {
        const before=G.edges.length;
        if (G.contract(e, T.drySegment || structuralPattern ? (a, b, edge) => !edge.bridge && (!T.drySegment || T.drySegment(a.x, a.y, b.x, b.y)) && (!refined || dryRaster(a.x, a.y, b.x, b.y) || geographical&&edge.kind==='primary'&&!edge.plaza) && (!geographical||clearPublic(a,b,edge)) : undefined, refined||geographical ? N=>N.e.some(edge=>edge.bridge) : undefined, !!S.defences || !!cfg.large || geographical, geographical, geographical?relocatePublic:undefined) !== false) contracted = true;
        // Planar reinsertion may split another tiny junction stretch. Visit
        // those new edges in this bounded work queue rather than leave a last-
        // pass arterial sliver or discard part of an inherited route.
        if(structuralPattern)for(let j=before;j<G.edges.length;j++){const added=G.edges[j];if(!added.dead&&!added.bridge&&G.len(added)<6)pending.push(added);}
        if(pending.length>limit)throw new Error('City junction contraction exceeds its bounded work budget. No partial layout can be accepted.');
      }}
      if (!contracted) break;
    }
    S.cleanup = () => cleanup(false);

    // --- Detached clusters (imported generation), read once faces are classified. Growth can leave a cluster of blocks
    // whose built ground lies apart from the town's, reached only by a lane. Developed quarters stay; smaller
    // offshoots use the sparse Suburbs draw, and the others return their ground to the land. A part holding a
    // centre, public space, quay or wall is the town's structure and always stays, and a removal that would cut off a
    // Region road, crossing or other protected street is refused; streets left unreachable go with the cluster.
    S.offshoots = (faces) => {
      const acyclic = G.acyclicEdges(), built = new Uint8Array(T.n), rr = Math.ceil(26 / c);
      for (const f of faces) {
        if (f.type === 'open' || f.type === 'sliver') continue;
        for (let j = Math.max(0, Math.floor(f.bbox[1] / c)); j <= Math.min(ny - 1, Math.floor(f.bbox[3] / c)); j++) for (let i = Math.max(0, Math.floor(f.bbox[0] / c)); i <= Math.min(nx - 1, Math.floor(f.bbox[2] / c)); i++) { const q = j * nx + i; if (T.canDev(q) && GM.pip((i + .5) * c, (j + .5) * c, f.poly)) built[q] = 1; }
      }
      // The ground the footprint keeps without any spur's band: blocks and the bands of streets on cycles.
      for (const e of G.edges) { if (e.dead || e.bridge || acyclic.has(e)) continue; const A = G.nodes[e.a], B = G.nodes[e.b], steps = Math.max(1, Math.ceil(G.len(e) / (c * .75)));
        for (let s = 0; s <= steps; s++) { const x = A.x + (B.x - A.x) * s / steps, y = A.y + (B.y - A.y) * s / steps, ci = Math.floor(x / c), cj = Math.floor(y / c);
          for (let dj = -rr; dj <= rr; dj++) for (let di = -rr; di <= rr; di++) { const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= nx || j >= ny || Math.hypot((i + .5) * c - x, (j + .5) * c - y) > 26) continue; const q = j * nx + i; if (T.dev[q]) built[q] = 1; } } }
      const part = new Int32Array(T.n).fill(-1), sizes = [], first = []; let parts = 0;
      for (let s0 = 0; s0 < T.n; s0++) { if (!built[s0] || part[s0] >= 0) continue; const queue = [s0]; part[s0] = parts; let size = 0;
        for (let h = 0; h < queue.length; h++) { const q = queue[h], x = q % nx, y = (q / nx) | 0; size++; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy, k = yy * nx + xx; if (xx >= 0 && yy >= 0 && xx < nx && yy < ny && built[k] && part[k] < 0) { part[k] = parts; queue.push(k); } } }
        sizes.push(size); first.push(s0); parts++; }
      const at = (x, y) => { const i = T.idx(x, y); return i >= 0 ? part[i] : -1; }, town = new Set();
      for (const p of [S.M, ...(S.islands || []).map(a => a.M), ...S.centres.map(q => [q.x, q.y])]) town.add(at(p[0], p[1]));
      for (const r of S.reserved) for (const p of r.poly) town.add(at(p[0], p[1]));
      for (const e of G.edges) if (!e.dead && (e.quay || e.lane || e.plaza)) { town.add(at(G.nodes[e.a].x, G.nodes[e.a].y)); town.add(at(G.nodes[e.b].x, G.nodes[e.b].y)); }
      for (const w of L.defenceStructures(S)) for (const p of w.polygon) town.add(at(p[0], p[1]));
      const blocks = new Set(), blockCounts = new Map(); for (const f of faces) if (f.type === 'block') { const k = at(f.ctr[0], f.ctr[1]); if (k >= 0) { blocks.add(k); blockCounts.set(k, (blockCounts.get(k) || 0) + 1); } }
      const apart = [...blocks].filter(k => !town.has(k)).sort((a, b) => sizes[b] - sizes[a] || a - b);
      // A developed quarter is part of the City's demand, even across open ground.
      // Only small isolated offshoots use the established sparse retention draw.
      const seed = (T.imported.info?.urbanSeed ?? 0) >>> 0, stays = k => (blockCounts.get(k) >= 3 && sizes[k] * T.c * T.c >= 6000) || (Math.imul(seed ^ Math.imul(first[k] + 1, 2654435761), 2246822519) >>> 0) / 4294967296 < (cfg.offshootKeep ?? .15);
      const kept = apart.filter(stays).length, roots = [S.M, ...(S.islands || []).map(a => a.M)].map(p => G.findNode(p[0], p[1], 120)).filter(Boolean);
      let dropped = 0;
      for (const k of apart.filter(k => !stays(k))) {
        const done = G.attempt(() => {
          for (const e of G.live()) { const A = G.nodes[e.a], B = G.nodes[e.b]; if (L.prunableSpur(e) && at((A.x + B.x) / 2, (A.y + B.y) / 2) === k) G.removeEdge(e); }
          const seen = new Set(roots.map(N => N.id)), stack = roots.map(N => N.id);
          while (stack.length) { const v = stack.pop(); for (const e of G.nodes[v].e) { const o = e.a === v ? e.b : e.a; if (!seen.has(o)) { seen.add(o); stack.push(o); } } }
          const lost = G.live().filter(e => !seen.has(e.a));
          if (lost.some(e => !L.prunableSpur(e))) return null;
          for (const e of lost) G.removeEdge(e);
          return true;
        }, () => true);
        if (done) dropped++;
      }
      return { clusters: apart.length, kept, dropped };
    };

    // --- Purposes of spur lanes (imported generation), read once blocks are final. A spur keeps its ground only for a
    // purpose: ribbon frontage of a principal way on episode-2 ground, an inherited approach or connector, the clearance
    // between a wall and its lane, or access to a terminal site the accepted Profile and physical ground justify. A few
    // others remain bare tracks without built ground; the rest are trimmed by `cleanup` and their ground returns to the land.
    S.purposes = (blockFaces) => {
      const R = L.ROADSIDE, input = T.imported, acyclic = G.acyclicEdges(), loose = e => acyclic.has(e) && L.prunableSpur(e);
      const sample = (e, fn) => { const A = G.nodes[e.a], B = G.nodes[e.b], k = Math.max(1, Math.ceil(G.len(e) / (c / 2))); for (let s = 0; s <= k; s++) fn(T.idx(A.x + (B.x - A.x) * s / k, A.y + (B.y - A.y) * s / k)); return k + 1; };
      const share = (e, test) => { let hit = 0; const all = sample(e, i => { if (i >= 0 && test(i)) hit++; }); return hit / all; };
      // A connecting road does not establish another quarter. Only existing
      // street-bounded building ground can support the short frontage beside it.
      const frontageReach = 35, quarterSize = 100, quarters = new Map(), frontageCache = new Map();
      for (const f of blockFaces) if (f.type === 'block') {
        for (let y = Math.floor((f.bbox[1] - frontageReach) / quarterSize); y <= Math.floor((f.bbox[3] + frontageReach) / quarterSize); y++)
          for (let x = Math.floor((f.bbox[0] - frontageReach) / quarterSize); x <= Math.floor((f.bbox[2] + frontageReach) / quarterSize); x++) {
            const key = x + ',' + y; if (!quarters.has(key)) quarters.set(key, []); quarters.get(key).push(f);
          }
      }
      const frontage = e => {
        if (frontageCache.has(e)) return frontageCache.get(e);
        const A = G.nodes[e.a], B = G.nodes[e.b], steps = Math.max(1, Math.ceil(G.len(e) / 20)); let near = 0;
        for (let s = 0; s <= steps; s++) {
          const x = A.x + (B.x - A.x) * s / steps, y = A.y + (B.y - A.y) * s / steps, i = T.idx(x, y);
          if (i < 0 || !T.dev[i]) continue;
          if ((quarters.get(Math.floor(x / quarterSize) + ',' + Math.floor(y / quarterSize)) || []).some(f => GM.pip(x, y, f.poly) || GM.distPoly(x, y, f.poly) <= frontageReach)) near++;
        }
        const allowed = near / (steps + 1) > .5; frontageCache.set(e, allowed); return allowed;
      };
      const parent = new Map(), treeOf = new Map(), trees = [];
      for (const e0 of G.edges) {
        if (e0.dead || !loose(e0) || treeOf.has(e0)) continue;
        const t = { edges: [], nodes: new Set(), roots: [], tips: [] }, queue = [e0]; treeOf.set(e0, t);
        while (queue.length) { const e = queue.pop(); t.edges.push(e); for (const v of [e.a, e.b]) { t.nodes.add(v); for (const o of G.nodes[v].e) if (loose(o) && !treeOf.has(o)) { treeOf.set(o, t); queue.push(o); } } }
        for (const v of [...t.nodes].sort((a, b) => a - b)) { const N = G.nodes[v], out = N.e.filter(o => !loose(o)); if (out.length) t.roots.push(v); else if (N.e.length === 1) t.tips.push(v); }
        const order = t.roots.slice(); for (const r of order) parent.set(r, null);
        for (let h = 0; h < order.length; h++) { const v = order[h]; for (const o of G.nodes[v].e) { if (treeOf.get(o) !== t) continue; const w = o.a === v ? o.b : o.a; if (parent.has(w)) continue; parent.set(w, { node: v, edge: o }); order.push(w); } }
        trees.push(t);
      }
      const purpose = new Map(), keep = new Set();
      const toRoot = (v, mark) => { for (let p = parent.get(v); p; p = parent.get(p.node)) { keep.add(p.edge); if (!purpose.has(p.edge)) purpose.set(p.edge, mark); } };
      for (const e of acyclic) {
        if (e.dead || e.bridge || e.plaza) continue;
        if (e.route >= 0 || e.inherited || e.connector) purpose.set(e, 'approach');
        else if (e.lane) purpose.set(e, 'clearance');
        // Ribbon frontage lines principal ways only; a local lane never gains houses because ribbon ground lies beside it.
        else if (e.kind !== 'local' && !e.quay && share(e, i => T.dev[i] === 2) >= .6) purpose.set(e, 'ribbon');
      }
      for (const [e, p] of [...purpose]) if (p === 'ribbon' && treeOf.has(e)) { keep.add(e); toRoot(parent.get(e.a)?.edge === e ? e.a : e.b, 'link'); }
      // Terminal sites, bounded by the accepted statistics: industry workforces, farmland and a water course for mills.
      const workers = id => (input.industries || []).find(i => i.id === id)?.workers || 0, timber = workers('timber');
      const left = { mine: Math.min(4, Math.ceil(workers('mining') / 800)), quarry: Math.min(4, Math.ceil(workers('quarrying') / 800)), wood: Math.min(4, Math.ceil(timber / 800)),
        mill: T.channels || T.river ? 2 : 0, farmstead: input.farmlandKm2 > 0 ? Math.min(4, Math.ceil(input.farmlandKm2 / 50)) : 0 };
      // Inside enclosing walls nothing is built outside them: no works at the end of a lane out of town.
      let total = cfg.enclosing ? 0 : Math.max(1, Math.min(12, Math.round(input.target * 100 / 60))) + (cfg.character === 'industrial' ? 2 : 0);
      const bucket = 100, faces = new Map();
      for (const f of blockFaces) for (let y = Math.floor(f.bbox[1] / bucket); y <= Math.floor(f.bbox[3] / bucket); y++) for (let x = Math.floor(f.bbox[0] / bucket); x <= Math.floor(f.bbox[2] / bucket); x++) { const k = x + ',' + y; if (!faces.has(k)) faces.set(k, []); faces.get(k).push(f); }
      const inBlock = (x, y) => (faces.get(Math.floor(x / bucket) + ',' + Math.floor(y / bucket)) || []).some(f => GM.pip(x, y, f.poly));
      const developedAround = (x, y) => { let d = 0, all = 0; for (let a = 0; a < 16; a++) for (const r of [30, 60]) { all++; const j = T.idx(x + Math.cos(a * Math.PI / 8) * r, y + Math.sin(a * Math.PI / 8) * r); if (j >= 0 && T.dev[j]) d++; } return d / all; };
      const placeSite = (tip, kind) => {
        const r = R.site[kind], N = G.nodes[tip], P = G.nodes[parent.get(tip).node], l = Math.hypot(N.x - P.x, N.y - P.y) || 1, ux = (N.x - P.x) / l, uy = (N.y - P.y) / l;
        for (const f of [.9, 0]) {
          const x = N.x + ux * r * f, y = N.y + uy * r * f, i = T.idx(x, y); if (i < 0 || !T.canDev(i) || inReserved(x, y) || inBlock(x, y)) continue;
          let ok = 0, all = 0; for (let yy = y - r + c / 2; yy < y + r; yy += c) for (let xx = x - r + c / 2; xx < x + r; xx += c) { if (Math.hypot(xx - x, yy - y) > r) continue; all++; const j = T.idx(xx, yy); if (j >= 0 && T.canDev(j) && !inReserved(xx, yy) && !inBlock(xx, yy)) ok++; }
          // Enough built ground to survive as an outline: the footprint drops loops under 700 m².
          if (all && ok / all >= .7 && ok * c * c >= 1200) return { x, y };
        }
        return null;
      };
      const length = v => { let s = 0; for (let p = parent.get(v); p; p = parent.get(p.node)) s += G.len(p.edge); return s; };
      const candidates = [];
      for (const t of trees) for (const v of t.tips) if (parent.get(v) && !keep.has(parent.get(v).edge)) { const N = G.nodes[v]; candidates.push({ v, around: developedAround(N.x, N.y), length: length(v) }); }
      candidates.sort((a, b) => a.around - b.around || b.length - a.length || a.v - b.v);
      const records = [], sites = [];
      for (const cand of candidates) {
        if (total <= 0) break;
        const N = G.nodes[cand.v], i = T.idx(N.x, N.y), cover = T.coverAt ? T.coverAt(N.x, N.y) : '', hilly = cover === 'rock' || T.slopeN[i] * L.SAGA_SLOPE.steep >= L.SAGA_SLOPE.steep;
        const wet = T.riverDist[i] > 0 && T.riverDist[i] <= 40, outside = cand.around <= .5;
        const kinds = [['mine', 'mine', hilly], ['quarry', 'quarry', hilly], ['mill', 'mill', wet], ['logging', 'wood', cover === 'forest' && outside], ['timber', 'wood', cover === 'forest' && !outside], ['farmstead', 'farmstead', cover !== 'forest' && !hilly && outside]];
        for (const [kind, quota, ground] of kinds) {
          if (!ground || left[quota] <= 0) continue;
          const site = placeSite(cand.v, kind); if (!site || sites.some(s => Math.hypot(s.x - site.x, s.y - site.y) < R.spacing)) continue;
          left[quota]--; total--; sites.push({ kind, ...site });
          const path = [cand.v]; for (let p = parent.get(cand.v); p; p = parent.get(p.node)) path.push(p.node);
          keep.add(parent.get(cand.v).edge); if (!purpose.has(parent.get(cand.v).edge)) purpose.set(parent.get(cand.v).edge, 'access'); toRoot(cand.v, 'access');
          records.push({ purpose: 'terminal', nodes: path.reverse(), site: { kind, x: site.x, y: site.y } });
          break;
        }
      }
      // A few lanes without a visible purpose stay as bare tracks out of town (to some place the map does not draw),
      // with no built ground: about one tree in seven, pointing outward, apart from each other and from the sites.
      // The choice is a fixed hash of the urban seed and the tip, so no random draw is consumed.
      const seed = (input.info?.urbanSeed ?? 0) >>> 0, hash = v => (Math.imul(seed ^ Math.imul(v + 1, 2654435761), 2246822519) >>> 0) / 4294967296;
      const open = trees.filter(t => !t.edges.some(e => keep.has(e))), tracks = [];
      let allowance = cfg.enclosing ? 0 : Math.round(open.length * .15);
      for (const cand of candidates.filter(x => x.around <= .5 && !keep.has(parent.get(x.v).edge)).sort((a, b) => hash(a.v) - hash(b.v) || a.v - b.v)) {
        if (allowance <= 0) break;
        const N = G.nodes[cand.v]; if (tracks.some(t => Math.hypot(t.x - N.x, t.y - N.y) < R.spacing) || sites.some(t => Math.hypot(t.x - N.x, t.y - N.y) < R.spacing)) continue;
        if (keep.has(parent.get(cand.v).edge)) continue;
        allowance--; tracks.push({ x: N.x, y: N.y });
        const path = [cand.v]; for (let p = parent.get(cand.v); p; p = parent.get(p.node)) path.push(p.node);
        keep.add(parent.get(cand.v).edge); if (!purpose.has(parent.get(cand.v).edge)) purpose.set(parent.get(cand.v).edge, 'track'); toRoot(cand.v, 'track');
        records.push({ purpose: 'track', nodes: path.reverse() });
      }
      // Trim every spur lane without a purpose, tip first, through the shared dead-end cleanup.
      let pruned = 0; for (const t of trees) for (const e of t.edges) if (!keep.has(e)) pruned += G.len(e);
      cleanup(false, e => loose(e) && !keep.has(e));
      // Preserve connecting streets, without making their full length building frontage.
      for (const e of G.live()) if (loose(e) && (!purpose.has(e) || purpose.get(e) === 'link') && share(e, i => T.dev[i] > 0) > .5) purpose.set(e, 'approach');
      // Only block-adjacent frontage chains are exported to the building fabric.
      const runOf = new Set();
      for (const e0 of G.edges) {
        const p = purpose.get(e0); if (e0.dead || runOf.has(e0) || !(p === 'ribbon' || p === 'approach') || !frontage(e0)) continue;
        const same = e => !e.dead && purpose.get(e) === p && frontage(e);
        const extend = (start, from) => { const out = []; let v = start, prev = from; for (;;) { const next = G.nodes[v].e.filter(e => e !== prev && same(e)); if (next.length !== 1 || G.nodes[v].e.filter(same).length !== 2 || runOf.has(next[0])) break; prev = next[0]; runOf.add(prev); v = prev.a === v ? prev.b : prev.a; out.push(v); } return out; };
        runOf.add(e0);
        const nodes = [...extend(e0.a, e0).reverse(), e0.a, e0.b, ...extend(e0.b, e0)];
        records.push({ purpose: p, nodes });
      }
      for (const r of records) {
        const votes = new Map(); for (const v of r.nodes) { const i = T.idx(G.nodes[v].x, G.nodes[v].y), k = i >= 0 ? T.nb[i] : -1; if (k >= 0) votes.set(k, (votes.get(k) || 0) + 1); }
        r.hood = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? -1;
      }
      // A site the final outline does not hold is given up, and its access lane with it, through the same cleanup.
      const drop = (record) => {
        record.dropped = true;
        const along = r => { const out = new Set(); for (let i = 1; i < r.nodes.length; i++) { const e = G.edgeBetween(r.nodes[i - 1], r.nodes[i]); if (e) out.add(e); } return out; };
        const mine = along(record), others = new Set(); for (const r of records) if (!r.dropped) for (const e of along(r)) others.add(e);
        cleanup(false, e => mine.has(e) && !others.has(e) && loose(e) && purpose.get(e) !== 'ribbon');
      };
      const band = e => { if (!acyclic.has(e)) return 26; const p = purpose.get(e); return p === 'ribbon' || p === 'approach' ? frontage(e) ? R.depth[e.kind] || R.depth.local : Math.max(6, c * .75) : p === 'clearance' ? -1 : 0; };
      return { band, records, sites, pruned, drop };
    };
  };
})();
