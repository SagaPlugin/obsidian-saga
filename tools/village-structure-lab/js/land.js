/* eslint-disable */
// Village land use, planned with the composition: the environment phase ranks the ground
// for cultivation around the core before any street exists (large-scale use first); once
// holdings and access stand, open fields take the best free ground in furlongs grouped into
// three great fields, meadow lies along water, a common skirts the fields, and the Region's
// woods are kept beyond. Outlines are traced from the planning raster and simplified.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab, GM = C.geom;
  (V.initialisers = V.initialisers || {})['land'] = initialise;

  // `open` is the village's cleared ground as one outline, beneath its fields, holdings and
  // ways: what the clearing in the Region's cover is, and what its Region projection shows.
  // `pasture` is a hedged close of a pastoral settlement, `coppice` the managed woods by a forest village, `market` a
  // trading village's market place (as `green` is a village green).
  // `heath` is the rough, worked-over grazing round a mine and beyond a mining or fishing village's few fields.
  V.USES = ['open', 'arable', 'meadow', 'common', 'wood', 'green', 'pasture', 'coppice', 'market', 'heath'];

  // Planning labels of the land raster.
  const FREE = 0, ARABLE = 1, MEADOW = 2, COMMON = 3, WOOD = 4, BALK = 5, COPPICE = 6, PASTURE = 7, HEATH = 8;
  // At most this share of the frame's cultivable ground is ploughed, so a village whose
  // demand exceeds its frame still shows its common and woods (the shortfall is reported).
  V.ARABLE_SHARE = .56;
  // How a village divides its cultivable ground, as shares of it: ploughland, hedged closes, open grazing and heath. Most
  // villages would plough more than their frame holds, so a livelihood that only asked for less still filled the same
  // fields. These shares are therefore the village's own limits; what it does not plough goes to the use named here, and
  // the rest stays woods or natural ground. A supporting activity leans the same way at a smaller scale. Near
  // surroundings are an enclosed home landscape: fewer open fields, more closes, and the woods close in.
  const LAND_PLAN = {
    agriculture: { arable: .56, closes: 0, grazing: 0, heath: 0 }, religious: { arable: .46, closes: .09, grazing: 0, heath: 0 }, mixed: { arable: .43, closes: .05, grazing: .04, heath: 0 },
    trade: { arable: .34, closes: .17, grazing: 0, heath: 0 }, fishing: { arable: .19, closes: 0, grazing: .1, heath: .14 }, forestry: { arable: .2, closes: .03, grazing: 0, heath: 0 },
    mining: { arable: .18, closes: 0, grazing: .03, heath: .34 }, pastoral: { arable: .15, closes: .2, grazing: .42, heath: 0 },
  };
  const LAND_LEAN = { agriculture: { arable: .16 }, pastoral: { arable: -.17, closes: .11, grazing: .13 }, mining: { arable: -.12, heath: .15 }, forestry: { arable: -.1 },
    fishing: { arable: -.08, heath: .05 }, trade: { arable: -.07, closes: .07 }, religious: { arable: -.04, closes: .05 } };
  V.landPlan = function (composition = {}) {
    const plan = { ...(LAND_PLAN[composition.livelihood ?? 'agriculture'] ?? LAND_PLAN.agriculture) }, lean = LAND_LEAN[composition.supporting] ?? {};
    for (const key of Object.keys(lean)) plan[key] = Math.max(key === 'arable' ? .08 : 0, Math.min(.62, plan[key] + lean[key]));
    if (composition.countryside === 'near') { plan.closes += .3 * plan.arable; plan.arable *= .5; plan.near = true; }
    return plan;
  };

  // Environment: one deterministic cultivation key per cell (lower is ploughed first) from
  // distance to the core, a gentle irregularity of the clearing's edge, slope and woods. Hamlets (`centres`) farm the
  // ground about them too; a forest village keeps the woods dearer to clear.
  V.zoneLand = function (site, core, seed, centres = [], composition = {}) {
    const { n, G, S } = site, noise = C.noise(V.streamSeed(seed, 'environment')), key = new Float32Array(n), meadow = new Uint8Array(n);
    // The hay a village needs decides how far its meadow reaches from the water.
    const hay = Math.max(32, Math.min(105, 55 * (V.LIVELIHOOD[composition.livelihood]?.meadow ?? 1) * (composition.supporting === 'pastoral' ? 1.45 : 1)));
    for (let i = 0; i < n; i++) {
      if (!site.open(i) || G.wet[i]) { key[i] = Infinity; continue; }
      const x = site.x(i), y = site.y(i), s = site.slope[i];
      let d = Math.hypot(x - core.x, y - core.y); for (const c of centres) d = Math.min(d, 1.15 * Math.hypot(x - c[0], y - c[1]));
      key[i] = d * (.78 + .44 * noise(x / 210, y / 210, 3)) + 90 * Math.max(0, s - S.gentle) + (G.cover[i] === 1 ? (composition.livelihood === 'forestry' ? 120 : 35) : 0) + (G.cover[i] === 2 ? 400 : 0);
      // Meadow: low ground along water, gently sloping, mown rather than ploughed.
      if (G.waterDist[i] <= hay && s < S.hilly) meadow[i] = 1;
    }
    return { key, meadow, rough: noise };
  };

  // Final allocation of the land raster: labels and the furlong of every ploughed cell.
  V.allocateLand = function* (P, zones) {
    const { site, occ } = P, { n, G, S, nx, ny, c } = site, cellHa = c * c / 1e4, label = new Uint8Array(n), D = P.demand;
    const free = (i) => occ[i] === 0 && site.open(i) && !G.wet[i], CP = P.composition ?? {}, plan = V.landPlan(CP);
    // Ground a mine has opened is never ploughed: the workings lie in rough heath, wider round a mining village's own mine.
    const works = P.mine?.h?.ring, workAt = works && V.ringPoint(works), workReach = CP.livelihood === 'mining' ? 165 : 105, worked = new Uint8Array(n);
    if (works) for (let i = 0; i < n; i++) if (free(i)) { const d = Math.hypot(site.x(i) - workAt[0], site.y(i) - workAt[1]); if (d < workReach * (.8 + .4 * zones.rough(site.x(i) / 60, site.y(i) / 60, 2))) worked[i] = 1; }
    let cultivable = 0; const candidates = [];
    for (let i = 0; i < n; i++) if (free(i) && !zones.meadow[i] && site.slope[i] < S.steep && Number.isFinite(zones.key[i])) { cultivable++; if (!worked[i]) candidates.push(i); }
    candidates.sort((a, b) => zones.key[a] - zones.key[b] || a - b);
    const wanted = Math.min(D.arableHa / cellHa, cultivable * plan.arable, candidates.length) | 0;
    for (let k = 0; k < wanted; k++) label[candidates[k]] = ARABLE;
    const edge = wanted ? zones.key[candidates[wanted - 1]] : 0;
    // Beyond the fields: hedged closes, then open grazing, then heath, each no larger than its people and beasts would use.
    // The band of common between the fields and the woods follows as before.
    const closes = plan.closes ? Math.min((D.farmsteads * 2 + D.households * .35) / cellHa, cultivable * plan.closes) | 0 : 0, extra = plan.grazing ? Math.min(D.households * (CP.livelihood === 'pastoral' ? 3.2 : 1.5) / cellHa, cultivable * plan.grazing) | 0 : 0, rough = plan.heath ? Math.min(D.households * 1.3 / cellHa, cultivable * plan.heath) | 0 : 0;
    // Near surroundings bring some of the closes in among the houses' own fields, nearest the village first.
    const home = plan.near ? closes * .45 | 0 : 0;
    if (home) { const by = candidates.slice(0, wanted).sort((a, b) => Math.hypot(site.x(a) - P.core.x, site.y(a) - P.core.y) - Math.hypot(site.x(b) - P.core.x, site.y(b) - P.core.y) || a - b); for (const i of by.slice(0, home)) label[i] = PASTURE; }
    for (let k = wanted; k < Math.min(candidates.length, wanted + closes); k++) label[candidates[k]] = home && k >= wanted + closes - home ? ARABLE : PASTURE;
    const reach = Math.min(candidates.length - 1, wanted + closes + extra), bare = Math.min(candidates.length - 1, reach + rough), clearing = Math.max(plan.near ? edge * 1.03 + 12 : edge * 1.08 + 25, (extra || closes) && reach >= 0 ? zones.key[candidates[reach]] : 0);
    // Herds graze slopes no plough reaches, so grazing is counted over all open ground: on steep land a share of the
    // cultivable ground alone left a pastoral village almost none.
    let grazed = 0;
    if (plan.grazing) { const keys = []; for (let i = 0; i < n; i++) if (free(i) && Number.isFinite(zones.key[i])) keys.push(zones.key[i]); keys.sort((a, b) => a - b);
      grazed = keys[Math.min(keys.length - 1, wanted + closes + Math.min(D.households * (CP.livelihood === 'pastoral' ? 3.2 : 1.5) / cellHa, keys.length * plan.grazing) | 0)] ?? 0; }
    if (rough) for (let k = reach; k <= bare; k++) if (!label[candidates[k]]) label[candidates[k]] = HEATH;
    for (let i = 0; i < n; i++) if (worked[i] && !zones.meadow[i]) label[i] = HEATH;
    // A forest village composes woods of its own beyond the clearing where the Region maps none (disclosed), and works
    // the nearest of them as coppice.
    const forest = CP.livelihood === 'forestry', coppice = forest || CP.supporting === 'forestry' || CP.secondary === 'forestry';
    yield 'holdings';
    for (let i = 0; i < n; i++) {
      if (label[i] || !free(i)) continue;
      if (zones.meadow[i] && zones.key[i] <= clearing * 1.1) label[i] = MEADOW;
      else if (zones.key[i] <= Math.max(clearing, grazed)) label[i] = COMMON;
      else if (G.cover[i] === 1 || forest && Number.isFinite(zones.key[i])) label[i] = coppice && zones.key[i] <= clearing * 1.45 + 60 ? COPPICE : WOOD;
    }
    // The home common: grazing close to the village where a track or lane leaves the nucleus, on the
    // poorest near ground (damp, sloping or wooded), so the beasts go out to it and back by a way.
    // One contiguous piece, sized to the village, taken from the ploughland before it is divided.
    {
      // Beasts decide its size: a herding village keeps more of it, a mining or fishing one less.
      const herd = Math.min(2, Math.max(.7, D.commonHa / Math.max(1e-9, D.population * V.LAND.commonHead))), want = Math.round(Math.min(8, Math.max(1.5, D.households * .08)) * (herd === 1 ? 1 : herd) / cellHa), ways = new Set(P.routes.filter(r => r.class === 'track' || r.class === 'lane' || r.class === 'drove').map(r => r.seq));
      const poor = (i) => Math.min(200, G.waterDist[i]) * .6 - 40 * site.slope[i] - (G.cover[i] === 1 ? 30 : 0), reach = D.coreRadius * 1.8;
      // Candidates: ploughland beside a track or lane, from the nucleus edge out; best first.
      const candidates = [];
      for (let i = 0; i < n; i++) {
        if (label[i] !== ARABLE) continue; const d = Math.hypot(site.x(i) - P.core.x, site.y(i) - P.core.y); if (d > reach || d < D.coreRadius * .7) continue;
        let byWay = false; { const x = i % nx, y = (i - x) / nx; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < nx && yy < ny && occ[yy * nx + xx] === V.ROUTE && ways.has(P.owner[yy * nx + xx])) byWay = true; } }
        if (byWay) candidates.push({ i, score: d + poor(i) });
      }
      candidates.sort((a, b) => a.score - b.score || a.i - b.i);
      // The ground a common grown from `start` would take: nearest and poorest first, up to its size.
      const grow = (start) => {
        const heap = new C.Heap(), taken = new Uint8Array(n), sx = site.x(start), sy = site.y(start), cells = [];
        heap.push(0, start); taken[start] = 1;
        while (heap.size && cells.length < want) {
          const i = heap.pop(); cells.push(i); const x = i % nx, y = (i - x) / nx;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue; const j = yy * nx + xx;
            if (taken[j] || label[j] !== ARABLE) continue; taken[j] = 1; heap.push(Math.hypot(site.x(j) - sx, site.y(j) - sy) + poor(j) * .3, j); }
        }
        return cells;
      };
      // At most eight well-spaced tries: the first that holds the whole common, else the largest.
      let chosen = null; const tried = [];
      for (const c of candidates) {
        if (tried.length >= 8) break; const x = site.x(c.i), y = site.y(c.i); if (tried.some(([tx, ty]) => Math.hypot(tx - x, ty - y) < 60)) continue; tried.push([x, y]);
        const cells = grow(c.i); if (!chosen || cells.length > chosen.cells.length) chosen = { start: c.i, cells }; if (cells.length >= want) break;
      }
      if (chosen) { for (const i of chosen.cells) label[i] = COMMON; P.homeCommon = { start: chosen.start, cells: chosen.cells.length }; }
    }
    // Furlongs: the open fields divided from a jittered lattice of seeds by geodesic distance
    // over ploughed ground, so no furlong straddles a track, a road or a holding.
    const R = V.stream(P.seed, 'environment'), spacing = D.hamlet ? 125 : 165, seeds = [];
    for (let y = spacing / 2; y < site.F.H; y += spacing) for (let x = spacing / 2; x < site.F.W; x += spacing) {
      const px = x + R.range(-.35, .35) * spacing, py = y + R.range(-.35, .35) * spacing, i = site.at(px, py);
      if (i >= 0 && label[i] === ARABLE) seeds.push(i);
    }
    const owner = new Int32Array(n).fill(-1), dist = new Float32Array(n).fill(Infinity), heap = new C.Heap();
    seeds.forEach((i, k) => { owner[i] = k; dist[i] = 0; heap.push(0, i); });
    const STEPS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    while (heap.size) {
      const i = heap.pop(); if (heap.key > dist[i] + 1e-9) continue;
      const x = i % nx, y = (i - x) / nx;
      for (const [dx, dy, w] of STEPS) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue; const j = yy * nx + xx;
        if (label[j] !== ARABLE) continue; const d = dist[i] + w; if (d < dist[j] - 1e-9) { dist[j] = d; owner[j] = owner[i]; heap.push(d, j); } }
    }
    yield 'holdings';
    // Remnants. Ploughland no seed reached (a piece a road or track cut off) is a furlong of its
    // own; a furlong under 1.5 ha joins the neighbouring furlong it shares most edge with. What
    // still stands alone is a small field when it holds half a hectare and otherwise stays the
    // clearing's natural open ground: a remnant is never relabelled common.
    const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]], around = (i, fn) => { const x = i % nx, y = (i - x) / nx; for (const [dx, dy] of N4) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < nx && yy < ny) fn(yy * nx + xx); } };
    for (let i = 0; i < n; i++) {
      if (label[i] !== ARABLE || owner[i] >= 0) continue;
      const k = seeds.length; seeds.push(i); owner[i] = k; const queue = [i];
      while (queue.length) around(queue.pop(), j => { if (label[j] === ARABLE && owner[j] < 0) { owner[j] = k; queue.push(j); } });
    }
    // Interior pockets of common inside the field zone are leftovers, not commons: ploughable
    // ground joins the furlong beside it; steep ground stays rough grazing only as a real bank.
    const pocket = new Int32Array(n).fill(-1), pockets = [];
    for (let i = 0; i < n; i++) {
      if (label[i] !== COMMON || pocket[i] >= 0) continue;
      const cells = [i], id = pockets.length; pocket[i] = id; let outer = false, steep = 0;
      for (let q = 0; q < cells.length; q++) { const a = cells[q]; if (zones.key[a] > edge) outer = true; if (site.slope[a] >= S.steep) steep++;
        around(a, j => { if (label[j] === COMMON && pocket[j] < 0) { pocket[j] = id; cells.push(j); } else if (label[j] === WOOD || !label[j] && occ[j] === 0) outer = true; }); }
      if (P.homeCommon && cells.includes(P.homeCommon.start)) outer = true;
      pockets.push({ cells, outer, steep });
    }
    for (const p of pockets) {
      if (p.outer) continue;
      if (p.steep > p.cells.length * .5) { if (p.cells.length < .4 / cellHa) for (const i of p.cells) label[i] = FREE; continue; }
      // Grow the neighbouring furlongs into the pocket, cell by cell from their edges.
      const queue = [], seen = new Set(); for (const i of p.cells) around(i, j => { if (label[j] === ARABLE && owner[j] >= 0 && !seen.has(j)) { seen.add(j); queue.push(j); } });
      for (let q = 0; q < queue.length; q++) { const a = queue[q]; around(a, j => { if (label[j] === COMMON && pocket[j] === pocket[p.cells[0]] && site.slope[j] < S.steep) { label[j] = ARABLE; owner[j] = owner[a]; queue.push(j); } }); }
      // What no furlong reached is a small field of its own when large enough, else open ground.
      const rest = p.cells.filter(i => label[i] === COMMON);
      if (rest.length >= .5 / cellHa) { const k = seeds.length; seeds.push(rest[0]); for (const i of rest) if (site.slope[i] < S.steep) { label[i] = ARABLE; owner[i] = k; } else label[i] = FREE; }
      else for (const i of rest) label[i] = FREE;
    }
    const size = new Int32Array(seeds.length); for (let i = 0; i < n; i++) if (label[i] === ARABLE) size[owner[i]]++;
    const least = 1.5 / cellHa, alone = .5 / cellHa, order = seeds.map((_, k) => k).filter(k => size[k] > 0 && size[k] < least).sort((a, b) => size[a] - size[b] || a - b), into = new Int32Array(seeds.length).fill(-1);
    const root = (k) => { while (into[k] >= 0) k = into[k]; return k; };
    // Each furlong's cells, kept as merges happen, so a merge reads only its own ground.
    const cellsOf = seeds.map(() => []); for (let i = 0; i < n; i++) if (label[i] === ARABLE) cellsOf[owner[i]].push(i);
    for (const k of order) {
      if (size[root(k)] >= least) continue;
      const shared = new Map();
      for (const i of cellsOf[k]) { const x = i % nx, y = (i - x) / nx;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue; const j = yy * nx + xx; if (label[j] === ARABLE) { const o = root(owner[j]); if (o !== k) shared.set(o, (shared.get(o) || 0) + 1); } } }
      let best = -1, most = 0; for (const [o, count] of shared) if (count > most || count === most && o < best) { best = o; most = count; }
      if (best >= 0) { into[k] = best; size[best] += size[k]; size[k] = 0; for (const i of cellsOf[k]) cellsOf[best].push(i); cellsOf[k] = []; }
    }
    for (let i = 0; i < n; i++) if (label[i] === ARABLE) { owner[i] = root(owner[i]); if (size[owner[i]] < alone) label[i] = FREE; }
    // A balk of one cell between neighbouring furlongs: the grass headland that parts them.
    for (let i = 0; i < n; i++) {
      if (label[i] !== ARABLE) continue; const x = i % nx, y = (i - x) / nx;
      for (const [dx, dy] of [[1, 0], [0, 1]]) { const xx = x + dx, yy = y + dy; if (xx >= nx || yy >= ny) continue; const j = yy * nx + xx; if (label[j] === ARABLE && owner[j] !== owner[i]) { label[i] = BALK; break; } }
    }
    // Pastoral closes: the pasture divided like the furlongs, from a closer lattice, into hedged fields of their own.
    const closeOf = new Int32Array(n).fill(-1);
    if (closes) {
      const at = [], cs = 70, dist2 = new Float32Array(n).fill(Infinity), q = new C.Heap();
      for (let y = cs / 2; y < site.F.H; y += cs) for (let x = cs / 2; x < site.F.W; x += cs) { const i = site.at(x + R.range(-.3, .3) * cs, y + R.range(-.3, .3) * cs); if (i >= 0 && label[i] === PASTURE && closeOf[i] < 0) { closeOf[i] = at.length; at.push(i); dist2[i] = 0; q.push(0, i); } }
      while (q.size) { const i = q.pop(); if (q.key > dist2[i] + 1e-9) continue; const x = i % nx, y = (i - x) / nx;
        for (const [dx, dy, w] of STEPS) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue; const j = yy * nx + xx; if (label[j] !== PASTURE) continue; const d = dist2[i] + w; if (d < dist2[j] - 1e-9) { dist2[j] = d; closeOf[j] = closeOf[i]; q.push(d, j); } } }
      const size = new Int32Array(at.length); for (let i = 0; i < n; i++) if (label[i] === PASTURE && closeOf[i] >= 0) size[closeOf[i]]++;
      for (let i = 0; i < n; i++) if (label[i] === PASTURE && (closeOf[i] < 0 || size[closeOf[i]] < .3 / cellHa)) label[i] = COMMON;
      // A one-cell hedge-bank between neighbouring closes.
      for (let i = 0; i < n; i++) { if (label[i] !== PASTURE) continue; const x = i % nx, y = (i - x) / nx;
        for (const [dx, dy] of [[1, 0], [0, 1]]) { const xx = x + dx, yy = y + dy; if (xx >= nx || yy >= ny) continue; const j = yy * nx + xx; if (label[j] === PASTURE && closeOf[j] !== closeOf[i]) { label[i] = BALK; break; } } }
    }
    yield 'holdings';
    return { label, owner, seeds, zones, closeOf, cultivableHa: cultivable * cellHa, clearing, codes: { FREE, ARABLE, MEADOW, COMMON, WOOD, BALK, COPPICE, PASTURE, HEATH } };
  };

  // Ground a trimmed or dropped track no longer holds takes the use around it.
  V.healLand = function (P, land, freed) {
    const { nx, ny } = P.site, { label, owner } = land;
    for (const i of freed) {
      const x = i % nx, y = (i - x) / nx, count = new Map(); let from = -1;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue; const j = yy * nx + xx, v = label[j]; if (!v) continue; count.set(v, (count.get(v) || 0) + 1); if (v === ARABLE) from = j; }
      let best = 0, most = 0; for (const [v, k] of count) if (k > most || k === most && v > best) { best = v; most = k; }
      if (best === ARABLE && from >= 0) owner[i] = owner[from];
      label[i] = best === ARABLE ? BALK : best;
    }
  };

  // Stored land-use units traced from the allocated raster.
  V.traceLand = function* (P, land) {
    const { site, occ } = P, { n, S } = site, { label, owner, seeds, zones, clearing, closeOf } = land;
    // Three great fields by bearing from the core, one lying fallow; strips run along each
    // furlong's long axis, or down the fall of the ground where it slopes.
    const Q = V.localRng(P.seed, 'environment', P.core.x, P.core.y), turn = Q.range(0, 2 * Math.PI), fallow = Math.floor(Q() * 3) % 3;
    const stats = seeds.map(() => ({ n: 0, x: 0, y: 0, xx: 0, xy: 0, yy: 0, fx: 0, fy: 0, slope: 0 })), furlongCells = seeds.map(() => []);
    for (let i = 0; i < n; i++) if (label[i] === ARABLE) furlongCells[owner[i]].push(i);
    for (let i = 0; i < n; i++) if (label[i] === ARABLE) { const s = stats[owner[i]], x = site.x(i), y = site.y(i), f = site.fall(i); s.n++; s.x += x; s.y += y; s.xx += x * x; s.xy += x * y; s.yy += y * y; s.fx += f[0]; s.fy += f[1]; s.slope += site.slope[i]; }
    const furlongs = [];
    stats.forEach((s, k) => {
      if (!s.n) return;
      const mx = s.x / s.n, my = s.y / s.n, a = s.xx / s.n - mx * mx, b = s.xy / s.n - mx * my, d = s.yy / s.n - my * my;
      let dir = .5 * Math.atan2(2 * b, a - d);
      if (s.slope / s.n > S.gentle && Math.hypot(s.fx, s.fy) > s.n * .3) dir = Math.atan2(s.fy, s.fx);
      const bearing = ((Math.atan2(my - P.core.y, mx - P.core.x) - turn) % (2 * Math.PI) + 4 * Math.PI) % (2 * Math.PI), field = Math.min(2, Math.floor(bearing / (2 * Math.PI / 3)));
      furlongs.push({ k, field, fallow: field === fallow, dir: ((dir % Math.PI) + Math.PI) % Math.PI, centre: [mx, my] });
    });
    yield 'holdings';
    // The cleared ground: farmland, balks, holdings, reservations and the ways within the clearing.
    const open = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (label[i] && label[i] !== WOOD && label[i] !== COPPICE || occ[i] > 0 || occ[i] === V.RESERVED || occ[i] === V.ROUTE && zones.key[i] <= clearing) open[i] = 1;
    // Specks of ground no use took, wholly inside the clearing, belong to it. Left out, they showed the bare Region ground
    // through the fields and commons of every village on uneven land.
    {
      const seen = new Uint8Array(n), { nx, ny } = site, most = 1.2 / (site.c * site.c / 1e4);
      for (let i = 0; i < n; i++) { if (open[i] || seen[i] || label[i] || occ[i] || !site.open(i)) continue;
        const cells = [i]; seen[i] = 1; let outside = false;
        for (let q = 0; q < cells.length; q++) { const a = cells[q], x = a % nx, y = (a - x) / nx; if (!x || !y || x === nx - 1 || y === ny - 1) outside = true;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const j = (y + dy) * nx + x + dx; if (x + dx < 0 || y + dy < 0 || x + dx >= nx || y + dy >= ny || open[j] || seen[j] || label[j] || occ[j] || !site.open(j)) continue; seen[j] = 1; cells.push(j); } }
        if (!outside && cells.length <= most) for (const a of cells) open[a] = 1; }
    }
    const units = [{ use: 'open', areas: V.traceAreas(site, (i) => open[i] === 1, 4, 2500) }];
    for (const place of P.places ?? []) units.push({ use: place.kind, areas: [{ outer: place.ring.map(p => p.slice()), holes: [] }] });
    for (const f of furlongs) {
      const areas = V.traceAreas(site, (i) => label[i] === ARABLE && owner[i] === f.k, 2.5, 400, true, furlongCells[f.k]);
      // Simplifying an outline can close the narrow notch round a holding standing in the fields; such a holding is then
      // made a hole of the furlong, exactly its own ring, so no field outline ever covers occupied ground.
      for (const a of areas) for (const h of P.holdings) { const c = V.ringPoint(h.ring);
        if (GM.pip(c[0], c[1], a.outer) && GM.distPoly(c[0], c[1], a.outer) > 3 && !a.holes.some(x => GM.pip(c[0], c[1], x) || GM.distPoly(c[0], c[1], x) <= 3)) a.holes.push(h.ring.map(p => p.slice())); }
      // Choose the published angle on the storage grid without rounding past pi.
      if (areas.length) units.push({ use: 'arable', field: 'ABC'[f.field], fallow: f.fallow, dir: Math.floor(f.dir * 1000) / 1000, areas });
    }
    yield 'holdings';
    // Pastoral closes, each a unit of its own.
    const closeCells = new Map(); for (let i = 0; i < n; i++) if (label[i] === PASTURE) { if (!closeCells.has(closeOf[i])) closeCells.set(closeOf[i], []); closeCells.get(closeOf[i]).push(i); }
    for (const k of [...closeCells.keys()].sort((a, b) => a - b)) { const areas = V.traceAreas(site, (i) => label[i] === PASTURE && closeOf[i] === k, 2.5, 1500, true, closeCells.get(k)); if (areas.length) units.push({ use: 'pasture', areas }); }
    yield 'holdings';
    for (const [use, value, tol] of [['meadow', MEADOW, 3], ['common', COMMON, 3], ['heath', HEATH, 4], ['wood', WOOD, 5], ['coppice', COPPICE, 4]]) {
      const areas = V.traceAreas(site, (i) => label[i] === value, tol);
      if (areas.length) units.push({ use, areas });
      yield 'holdings';
    }
    return units;
  };

  V.areaOf = (a) => Math.abs(GM.area(a.outer)) - a.holes.reduce((s, h) => s + Math.abs(GM.area(h)), 0);

  // Outlines of the cells `inside` selects, as areas with holes, simplified to `tol` metres.
  // Marching squares at cell centres (City's shared tracer); nesting decides outer and hole.
  // `cells`, when given, are the cells `inside` selects, so the window is found without scanning the raster.
  V.traceAreas = function (site, inside, tol, least = 400, smooth = true, cells = null) {
    const { nx, ny, c, n } = site; let x0 = nx, y0 = ny, x1 = -1, y1 = -1;
    const grow = (i) => { const x = i % nx, y = (i - x) / nx; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
    if (cells) for (const i of cells) grow(i); else for (let i = 0; i < n; i++) if (inside(i)) grow(i);
    if (x1 < 0) return [];
    // Stair-steps of the raster are simplified away, and corners softened once (sharp geometry, no blur).
    const loops = GM.contourLoops(nx, ny, (i, j) => inside(j * nx + i) ? 1 : 0, .5, c, [x0, y0, x1, y1]).map(l => GM.simplifyClosed(l, tol)).filter(l => l.length >= 3 && Math.abs(GM.area(l)) >= 50)
      .map(l => smooth && l.length >= 4 ? GM.simplifyClosed(GM.chaikin(l, 1, true), tol * .25) : l)
      // The tracer closes loops half a cell beyond the last cell centre: keep every outline inside the frame.
      .map(l => l.map(([x, y]) => [Math.round(Math.max(0, Math.min(site.F.W, x)) * 10) / 10, Math.round(Math.max(0, Math.min(site.F.H, y)) * 10) / 10]));
    loops.sort((a, b) => Math.abs(GM.area(b)) - Math.abs(GM.area(a)));
    const depth = loops.map(() => 0), parent = loops.map(() => -1);
    for (let k = 0; k < loops.length; k++) for (let m = k - 1; m >= 0; m--) if (GM.pip(loops[k][0][0], loops[k][0][1], loops[m])) { parent[k] = m; depth[k] = depth[m] + 1; break; }
    const out = [], index = new Map();
    loops.forEach((l, k) => { if (depth[k] % 2 === 0) { index.set(k, out.length); out.push({ outer: l, holes: [] }); } else if (index.has(parent[k])) out[index.get(parent[k])].holes.push(l); });
    return out.filter(a => V.areaOf(a) >= least);
  };

  // The nucleus's built ground: its holdings, reservations and streets, closed by 10 m.
  V.clusterOutline = function (site, occ, holdings, members, reserved = true) {
    const mark = new Uint8Array(site.n), set = new Set(members.map(k => k + 1));
    for (let i = 0; i < site.n; i++) if (set.has(occ[i]) || reserved && occ[i] === V.RESERVED) mark[i] = 1;
    const grown = new Uint8Array(site.n), { nx, ny } = site, r = 2;
    for (let i = 0; i < site.n; i++) if (mark[i]) { const x = i % nx, y = (i - x) / nx; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < nx && yy < ny && dx * dx + dy * dy <= r * r) grown[yy * nx + xx] = 1; } }
    return V.traceAreas(site, (i) => grown[i] === 1, 4, 1500);
  };
})();
