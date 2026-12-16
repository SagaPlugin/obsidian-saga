/* eslint-disable */
// Village physical input. One neutral frame shape from two adapters: Saga's accepted
// point-anchored child frame, read through City Lab's shared strict reader, and Lab
// synthetic presets built to the same shape. Ground rasters are derived planning
// samples of that frame; the frame's vector geometry stays the only authority.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab, GM = C.geom;
  (V.initialisers = V.initialisers || {})['physical'] = initialise;
  const need = (ok, s) => { if (!ok) throw new Error('Village physical input: ' + s); };
  const finite = (v) => typeof v === 'number' && Number.isFinite(v);
  const ring = (r) => Array.isArray(r) && r.length >= 3 && r.every(p => Array.isArray(p) && p.length === 2 && p.every(finite));
  const area = (p) => p && ring(p.outer) && Array.isArray(p.holes) && p.holes.every(ring);

  // Saga child frame. The shared reader owns every physical check; Village adds none
  // of its own geometry and never reads urban/municipal payload.
  V.fromSaga = function (doc, filename = '') {
    let f, p;
    try {
      f = C.readSagaFrame(doc, true);
      if (!(typeof doc.generator.seed === 'string' && doc.generator.seed.length > 0)) throw new Error('Invalid map seed.');
      p = C.readSagaPhysical(doc, f);
    } catch (error) { need(false, String(error.message || error).replace(/^Saga City import: /, '')); }
    const channels = p.channels || (p.R ? [p.R] : []);
    return V.validateFrame({
      kind: 'village-physical-1',
      source: { mode: 'saga', filename, mapId: doc.mapId, locationPath: doc.locationPath, revision: doc.revision, mapSeed: doc.generator.seed,
        ...(f.held ? { parentMapId: f.held.parentMapId, parentObjectId: f.held.parentObjectId, continuityRevision: f.held.continuityRevision, transform: structuredClone(f.tr) } : { independent: true }),
        physicalRevisions: Object.fromEntries(Object.entries(p.layers).map(([k, l]) => [k, l.revision])), settlement: f.settlement ? 'city-profile-ignored' : null },
      W: f.W, H: f.H, point: p.M.slice(), sites: p.sites, triangles: p.triangles, heights: p.heights,
      ...(p.standing ? { drySites: p.mask.map((v, i) => v > 0 && !p.lakeCells.has(i)) } : {}),
      channels: channels.map(c => c.map(q => ({ x: q.x, y: q.y, hw: q.hw }))),
      // Identity per channel: an inherited Region watercourse carries lineage; a local stream does not.
      watercourses: channels.map((_, j) => ({ kind: p.layers.rivers.features[j].kind, inherited: !!p.rivers.lineage?.[j] || !f.held && p.layers.rivers.features[j].kind !== 'stream' })),
      standing: p.standing ? { land: p.standing.land, lakes: p.standing.lakes } : null, coastal: !!p.coastal,
      roads: p.roads.map(r => ({ id: r.id, class: r.class, points: r.points, entrances: r.entrances })),
      exclusions: p.exclusions, covers: p.covers,
    });
  };

  // The generation request a saved Village map holds (Saga's `generator.v2.village` and the
  // `village` layer salt): its seed, Profile and population reading. The Lab and Saga's worker
  // both read a saved map through this, so they generate from exactly the same request.
  V.villageRequest = function (doc) {
    const v = doc?.generator?.v2, r = v?.village;
    need(r && r.version === 1 && r.profile && r.population, 'This map holds no Village request.');
    const profile = {}; for (const key of Object.keys(V.PROFILE_CHOICES)) if (r.profile[key] !== null && r.profile[key] !== undefined && !(key==='supporting'&&r.profile[key]==='none')) profile[key] = r.profile[key];
    const p = r.population, population = p.source === 'lore' ? { lore: { state: 'valid', value: p.value } } : p.source === 'provisional' ? { provisional:p.value } : p.source === 'region' ? { region: p.value } : {};
    const salt = v.salts?.village ?? 0; need(Number.isSafeInteger(salt) && salt >= 0, 'Invalid Village salt.');
    return { seed: { mapSeed: doc.generator.seed, salt }, profile, population, detailSalt:r.detailSalt??0 };
  };

  // The neutral contract both adapters satisfy. Strict; never repairs.
  V.validateFrame = function (F) {
    need(F && F.kind === 'village-physical-1' && F.source && ['saga', 'synthetic'].includes(F.source.mode), 'Unsupported physical frame.');
    need(finite(F.W) && finite(F.H) && F.W >= 500 && F.H >= 500 && F.W <= 80000 && F.H <= 80000, 'Invalid frame dimensions.');
    need(Array.isArray(F.point) && F.point.length === 2 && F.point.every(finite) && F.point[0] >= 0 && F.point[0] <= F.W && F.point[1] >= 0 && F.point[1] <= F.H, 'The Village point lies outside its frame.');
    const n = F.sites?.length;
    need(n >= 3 && F.sites.every(s => s.length === 2 && s.every(v => finite(v) && v >= 0 && v <= 1)) && F.heights?.length === n && F.heights.every(h => finite(h) && h >= 0 && h <= 1), 'Invalid physical mesh.');
    need(Array.isArray(F.triangles) && F.triangles.length && F.triangles.every(t => t.length === 3 && new Set(t).size === 3 && t.every(i => Number.isSafeInteger(i) && i >= 0 && i < n)), 'Invalid mesh triangles.');
    need(F.drySites === undefined || F.drySites.length === n, 'Invalid dry-site mask.');
    need(Array.isArray(F.channels) && F.channels.every(c => c.length >= 2 && c.every(q => finite(q.x) && finite(q.y) && finite(q.hw) && q.hw > 0)), 'Invalid watercourse.');
    need(Array.isArray(F.watercourses) && F.watercourses.length === F.channels.length && F.watercourses.every(w => ['river-major', 'river', 'stream'].includes(w.kind) && typeof w.inherited === 'boolean' && (w.kind === 'stream' || w.inherited)), 'Invalid watercourse identity: a river must be inherited.');
    need(F.standing === null || F.standing && Array.isArray(F.standing.land) && F.standing.land.every(area) && Array.isArray(F.standing.lakes) && F.standing.lakes.every(area), 'Invalid standing water.');
    need(Array.isArray(F.roads) && F.roads.every(r => typeof r.id === 'string' && ['primary', 'secondary', 'trail'].includes(r.class) && r.points.length >= 2 && r.points.every(q => q.length === 2 && q.every(finite)) && Array.isArray(r.entrances)), 'Invalid inherited road.');
    need(Array.isArray(F.exclusions) && F.exclusions.every(p => ['marsh', 'steep'].includes(p.type) && area(p)) && Array.isArray(F.covers) && F.covers.every(p => ['forest', 'rock'].includes(p.type) && area(p)), 'Invalid terrain exclusions or cover.');
    return F;
  };

  // Lab synthetic presets, built to the same frame contract as Saga input. They
  // exercise geography categories; they are not an idealized production generator.
  // `relief` is the target mean Saga slope (maps-v2-taxonomy.ts classes: gentle .55,
  // hilly 1.1, steep 2.4, sheer 4.5). One unit of Saga slope is a height change of
  // 1/180,000 per metre, the same scale the shared sampler reads from real frames.
  const PRESETS = {
    inland: { W: 1600, H: 1200, relief: 0.6, roads: [['north', 'secondary', [[760, 0], [800, 380], [810, 640]]], ['east', 'trail', [[1600, 520], [1150, 590], [810, 640]]]], covers: [['forest', [[60, 60], [460, 40], [520, 300], [120, 360]]]] },
    river: { W: 1600, H: 1200, relief: 0.45, river: { y: 560, amp: 90, hw: 14 }, roads: [['west', 'secondary', [[0, 700], [520, 690], [820, 650]]], ['south', 'trail', [[880, 1200], [860, 900], [820, 650]]]] },
    woodland: { W: 1600, H: 1200, relief: 0.8, roads: [['track', 'trail', [[0, 600], [700, 620], [1600, 560]]]], covers: [['forest', [[0, 0], [1600, 0], [1600, 420], [1000, 470], [400, 380], [0, 450]]], ['forest', [[0, 820], [700, 760], [1600, 860], [1600, 1200], [0, 1200]]]] },
    upland: { W: 1600, H: 1200, relief: 2.6, roads: [['pass', 'trail', [[0, 900], [600, 760], [1000, 520]]]], covers: [['rock', [[1050, 80], [1500, 120], [1560, 480], [1150, 420]]]] },
    valley: { W: 1600, H: 1200, relief: 2, valley: true, river: { y: 600, amp: 40, hw: 5 }, roads: [['valley', 'trail', [[0, 640], [800, 610], [1600, 590]]]] },
    roadless: { W: 1600, H: 1200, relief: 1.2, roads: [], covers: [['forest', [[1000, 700], [1500, 640], [1580, 1120], [980, 1150]]]] },
    lake: { W: 1600, H: 1200, relief: 0.4, lakes: [[[880, 300], [1300, 260], [1420, 560], [1180, 760], [900, 640]]], roads: [['shore', 'trail', [[0, 820], [600, 760], [840, 700]]]] },
    coast: { W: 1600, H: 1200, relief: 0.4, shore: [[0, 0], [1180, 0], [1080, 260], [1150, 560], [980, 860], [1050, 1200], [0, 1200]], roads: [['coast', 'trail', [[0, 600], [600, 610], [900, 640]]]] },
    marsh: { W: 1600, H: 1200, relief: 0.05, roads: [], exclusions: [['marsh', [[0, 0], [1600, 0], [1600, 1200], [0, 1200]]]] },
    large: { W: 4800, H: 3600, relief: 0.6, river: { y: 1900, amp: 240, hw: 18 }, roads: [['west', 'primary', [[0, 1500], [1400, 1560], [2400, 1700]]], ['north', 'secondary', [[2500, 0], [2450, 900], [2400, 1700]]]] },
  };
  V.SYNTHETIC = Object.keys(PRESETS);

  function entrancesOf(points, W, H) {
    const out = [];
    for (const k of [0, points.length - 1]) {
      const p = points[k], q = points[k ? k - 1 : 1];
      if (Math.min(p[0], W - p[0], p[1], H - p[1]) > .01) continue;
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]), s = k === 0 ? 1 : -1;
      out.push({ point: p.slice(), direction: [(q[0] - p[0]) / d * s, (q[1] - p[1]) / d * s], entering: k === 0 });
    }
    return out;
  }

  // `opts.point` places the Village point by hand (an authored Region point need not sit on an ideal site); it is
  // validated like any point and never moved.
  V.synthetic = function (name, seed = 1, opts = {}) {
    const P = PRESETS[name]; need(P, 'Unknown synthetic preset ' + name + '.');
    const { W, H } = P, rnd = V.stream(seed >>> 0, 'synthetic'), noise = C.noise(V.streamSeed(seed >>> 0, 'synthetic'));
    // A jittered lattice whose boundary sites stay on the frame edge, so the mesh
    // covers the frame exactly. Two triangles per quad keep the topology valid.
    const step = Math.max(40, Math.round(Math.max(W, H) / 48)), nx = Math.ceil(W / step), ny = Math.ceil(H / step), sites = [], heights = [], triangles = [];
    const id = (i, j) => j * (nx + 1) + i;
    const river = P.river ? Array.from({ length: Math.ceil(W / 40) + 1 }, (_, k) => { const x = Math.min(W, k * 40); return { x, y: P.river.y + P.river.amp * Math.sin(x / W * Math.PI * 1.6 + .4), hw: P.river.hw }; }) : null;
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const ex = i === 0 || i === nx, ey = j === 0 || j === ny;
      const x = Math.min(W, i * step + (ex ? 0 : rnd.range(-.28, .28) * step)), y = Math.min(H, j * step + (ey ? 0 : rnd.range(-.28, .28) * step));
      const unit = 1 / 180000;
      let h = .35 + P.relief * unit * 520 * 2.4 * (noise(x / 520, y / 520, 3) - .5);
      if (P.valley) h += P.relief * unit * (H / 2) * Math.pow(Math.abs(y - H / 2) / (H / 2), 1.4);
      if (river) { let d = Infinity; for (let k = 0; k + 1 < river.length; k++) d = Math.min(d, GM.ptSeg(x, y, river[k].x, river[k].y, river[k + 1].x, river[k + 1].y).d); h -= .5 * unit * 160 * Math.exp(-d / 160); }
      sites.push([x / W, y / H]); heights.push(Math.max(0, Math.min(1, h)));
    }
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const a = id(i, j), b = id(i + 1, j), c = id(i, j + 1), d = id(i + 1, j + 1);
      if ((i + j) % 2) triangles.push([a, b, d], [a, d, c]); else triangles.push([a, b, c], [b, d, c]);
    }
    const poly = (pts) => ({ outer: pts.map(p => p.slice()), holes: [] });
    // A coast is the dry land polygon; everything outside it is sea, as in Saga's standing water.
    const coastLand = P.shore ? [poly(P.shore)] : null;
    const lakes = (P.lakes || []).map((r, k) => ({ ...poly(r), id: 'synthetic-lake-' + k }));
    const standing = coastLand || lakes.length ? { land: coastLand || [poly([[0, 0], [W, 0], [W, H], [0, H]])], lakes } : null;
    // Same point rule as a Region point: the preset's settlement position, on dry ground.
    const point = opts.point ? opts.point.slice() : name === 'marsh' ? [W / 2, H / 2] : P.roads.length ? P.roads[0][2].at(-1).slice() : [W * .45, H * .55];
    return V.validateFrame({
      kind: 'village-physical-1', source: { mode: 'synthetic', preset: name, seed: seed >>> 0, ...(opts.point ? { point: opts.point.slice() } : {}) }, W, H, point, sites, triangles, heights,
      channels: river ? [river] : [], watercourses: river ? [P.river.hw >= 10 ? { kind: 'river', inherited: true } : { kind: 'stream', inherited: false }] : [], standing, coastal: !!P.shore,
      roads: P.roads.map(([rid, cls, pts]) => ({ id: 'synthetic-road-' + rid, class: cls, points: pts.map(p => p.slice()), entrances: entrancesOf(pts, W, H) })),
      exclusions: (P.exclusions || []).map(([type, pts]) => ({ type, ...poly(pts) })), covers: (P.covers || []).map(([type, pts]) => ({ type, ...poly(pts) })),
    });
  };

  // Planning raster cell: the finest of 5/10/15/20 m within 1.5 million cells.
  V.CELLS = [5, 10, 15, 20];
  V.MAX_CELLS = 1500000;
  V.cellFor = (W, H) => V.CELLS.find(c => Math.ceil(W / c) * Math.ceil(H / c) <= V.MAX_CELLS) ?? null;

  // Derived ground raster. Relief uses the shared sampler (hull fringe extension);
  // water, exclusions and cover are point samples of the stored vector geometry.
  // A generator: yields 'frame' between row batches so a caller can stop cooperatively.
  V.groundSteps = function* (F, c) {
    need(c, 'The frame exceeds the planning raster capacity (20 m within ' + V.MAX_CELLS + ' cells).');
    const { W, H } = F, nx = Math.ceil(W / c), ny = Math.ceil(H / c), n = nx * ny;
    const G = { W, H, c, nx, ny, n, cx: i => Math.min(W, ((i % nx) + .5) * c), cy: i => Math.min(H, (Math.floor(i / nx) + .5) * c) };
    G.idx = (x, y) => x < 0 || y < 0 || x > W || y > H ? -1 : Math.min(ny - 1, Math.floor(y / c)) * nx + Math.min(nx - 1, Math.floor(x / c));
    G.elev = new Float32Array(n); G.slopeN = new Float32Array(n);
    C.sampleSagaRelief(G, F, true);
    yield 'frame';
    for (const key of ['water', 'standing', 'wet', 'hard', 'cover', 'buildable']) G[key] = new Uint8Array(n);
    G.waterDist = new Float32Array(n).fill(Infinity);
    // Channels: bounded influence boxes per segment (600 m), as City's large branch.
    for (const r of F.channels) for (let k = 0; k + 1 < r.length; k++) {
      const a = r[k], b = r[k + 1], reach = 600 + Math.max(a.hw, b.hw);
      for (let y = Math.max(0, Math.floor((Math.min(a.y, b.y) - reach) / c)); y <= Math.min(ny - 1, Math.floor((Math.max(a.y, b.y) + reach) / c)); y++)
        for (let x = Math.max(0, Math.floor((Math.min(a.x, b.x) - reach) / c)); x <= Math.min(nx - 1, Math.floor((Math.max(a.x, b.x) + reach) / c)); x++) {
          const i = y * nx + x, hit = GM.ptSeg(G.cx(i), G.cy(i), a.x, a.y, b.x, b.y), d = hit.d - (a.hw + (b.hw - a.hw) * hit.t);
          if (d < G.waterDist[i]) G.waterDist[i] = d;
        }
    }
    yield 'frame';
    // Polygons by scanline at cell centres: even-odd over outer and hole rings, the
    // same membership as inside-outer-and-no-hole for the reader's validated areas.
    // Filled in reverse so the first listed polygon wins where two overlap.
    const fill = (list, mask, value) => { for (let j = list.length - 1; j >= 0; j--) {
      const p = list[j], rings = [p.outer, ...p.holes], ys = p.outer.map(q => q[1]), v = typeof value === 'function' ? value(p) : value;
      for (let y = Math.max(0, Math.floor(Math.min(...ys) / c)); y <= Math.min(ny - 1, Math.floor(Math.max(...ys) / c)); y++) {
        const py = G.cy(y * nx), xs = [];
        for (const r of rings) for (let k = 0, m = r.length - 1; k < r.length; m = k++) { const [ax, ay] = r[m], [bx, by] = r[k]; if ((ay > py) !== (by > py)) xs.push(ax + (py - ay) * (bx - ax) / (by - ay)); }
        xs.sort((a, b) => a - b);
        for (let s = 0; s + 1 < xs.length; s += 2) for (let x = Math.max(0, Math.ceil(xs[s] / c - .5)); x < nx && (x + .5) * c < xs[s + 1]; x++) mask[y * nx + x] = v;
      }
    } };
    const land = new Uint8Array(n), lake = new Uint8Array(n), excluded = new Uint8Array(n);
    if (F.standing) { fill(F.standing.land, land, 1); fill(F.standing.lakes, lake, 1); }
    fill(F.exclusions, excluded, p => p.type === 'marsh' ? 1 : 2); fill(F.covers, G.cover, p => p.type === 'forest' ? 1 : 2);
    yield 'frame';
    for (let i = 0; i < n; i++) {
      // Conservative planning mask: a cell whose circumscribed disc touches a channel.
      let water = G.waterDist[i] <= c / Math.SQRT2;
      if (F.standing && (lake[i] || !land[i])) { water = true; G.standing[i] = 1; G.waterDist[i] = Math.min(G.waterDist[i], 0); }
      G.water[i] = water ? 1 : 0; G.wet[i] = excluded[i] === 1 ? 1 : 0; G.hard[i] = excluded[i] === 2 ? 1 : 0;
      // Saga's physical-ground contract: water, wetland, ice and sea cliff exclude
      // building; slope alone restricts through cost, never a second prohibition.
      G.buildable[i] = water || excluded[i] ? 0 : 1;
    }
    return G;
  };

  // Scalar summary of the ground. No geometry is published from the raster.
  V.groundSummary = function (G, F) {
    const ha = G.c * G.c / 1e4, S = C.SAGA_SLOPE, classes = { level: 0, gentle: 0, hilly: 0, steep: 0, sheer: 0 };
    let buildable = 0, water = 0, wet = 0, hard = 0, forest = 0, rock = 0, slope = 0;
    for (let i = 0; i < G.n; i++) {
      water += G.water[i]; wet += G.wet[i]; hard += G.hard[i]; forest += G.cover[i] === 1; rock += G.cover[i] === 2;
      if (!G.buildable[i]) continue;
      buildable++; const s = G.slopeN[i] * S.steep; slope += s;
      classes[s < S.gentle ? 'level' : s < S.hilly ? 'gentle' : s < S.steep ? 'hilly' : s < S.sheer ? 'steep' : 'sheer']++;
    }
    const at = G.idx(...F.point);
    let nearest = Infinity;
    if (!G.buildable[at]) for (let i = 0; i < G.n; i++) if (G.buildable[i]) nearest = Math.min(nearest, Math.hypot(G.cx(i) - F.point[0], G.cy(i) - F.point[1]));
    // Distance to standing water from its cells: land polygons also run along the frame edge, which is no shore.
    const fin = (d) => Number.isFinite(d) ? d : null;
    let shore = Infinity;
    if (F.standing) for (let i = 0; i < G.n; i++) if (G.standing[i]) shore = Math.min(shore, Math.hypot(G.cx(i) - F.point[0], G.cy(i) - F.point[1]));
    const widest = F.channels.reduce((m, r) => Math.max(m, ...r.map(q => q.hw * 2)), 0);
    return {
      cell: G.c, frameHa: G.n * ha, buildableHa: buildable * ha, waterHa: water * ha, wetHa: wet * ha, hardHa: hard * ha, forestHa: forest * ha, rockHa: rock * ha,
      meanSlope: buildable ? slope / buildable : 0, slopeHa: Object.fromEntries(Object.entries(classes).map(([k, v]) => [k, v * ha])),
      point: { buildable: !!G.buildable[at], nearestBuildableM: G.buildable[at] ? 0 : fin(nearest), channelDistM: fin(G.waterDist[at]), shoreDistM: fin(shore) },
      water: { channels: F.channels.length, inheritedChannels: F.watercourses.filter(w => w.inherited).length, widestChannelM: widest, lakes: F.standing?.lakes.length || 0, coastal: !!F.coastal },
      approaches: { roads: F.roads.length, entrances: F.roads.reduce((s, r) => s + r.entrances.length, 0), classes: [...new Set(F.roads.map(r => r.class))].sort() },
    };
  };
})();
