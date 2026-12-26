/* eslint-disable */
// Village livelihoods as structure: what each primary livelihood asks of the land and the holdings, the work places
// it needs (a landing on genuine parent water, a mine on rock or steep ground, timber tracks into the woods, a market,
// a precinct, droves and a fold), their access, and the supporting and mixed activities built from the same parts.
// Assessment of the ground (shore, landing shelter, mine site) is deterministic; choices draw from the phase's stream.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab, GM = C.geom;
  (V.initialisers = V.initialisers || {})['livelihoods'] = initialise;

  // Demand by primary livelihood: the share of households that are farmsteads, and the arable, meadow and common a
  // village asks for relative to an agricultural one. Pragmatic plausibility, not economics.
  V.LIVELIHOOD = {
    agriculture: { farm: .32, arable: 1, meadow: 1, common: 1 },
    fishing: { farm: .12, arable: .4, meadow: .7, common: .6 },
    forestry: { farm: .2, arable: .55, meadow: .8, common: .7 },
    mining: { farm: .14, arable: .45, meadow: .6, common: .6 },
    trade: { farm: .18, arable: .6, meadow: .9, common: .7 },
    pastoral: { farm: .5, arable: .35, meadow: 1.8, common: 3.2 },
    religious: { farm: .26, arable: 1, meadow: 1, common: 1 },
    mixed: { farm: .26, arable: .8, meadow: 1, common: 1.1 },
  };
  // Which activity a mixed village's second cluster lives by: the first the ground offers.
  V.secondaryOf = (ground, landing) => landing ? 'fishing' : ground.forestHa >= 20 ? 'forestry' : ground.rockHa >= 2 || ground.meanSlope >= 1.4 ? 'mining' : ground.approaches.roads ? 'trade' : 'pastoral';
  // The work places of an activity, primary or supporting.
  V.worksOf = (activity, primary) => ({ fishing: ['landing'], forestry: primary ? ['timber', 'timber', 'woodyard', 'woodyard'] : ['timber', 'woodyard'], mining: ['mine'], trade: ['market'],
    pastoral: primary ? ['drove', 'drove', 'fold'] : ['drove', 'fold'], religious: ['precinct'], agriculture: [] })[activity] ?? [];

  // Distance to genuine parent water, the shore a landing can use: standing water (lake or sea) and inherited Region
  // watercourses. Local streams are not fishing water. Chamfer distance over the planning raster, to 320 m.
  V.shoreField = function (site) {
    const { G, F, n, nx, ny, c } = site, dist = new Float32Array(n).fill(Infinity), heap = new C.Heap();
    for (let i = 0; i < n; i++) if (G.standing[i]) { dist[i] = 0; heap.push(0, i); }
    F.channels.forEach((ch, j) => { if (!F.watercourses[j].inherited) return;
      for (let k = 0; k + 1 < ch.length; k++) V.cellsNearSegment(G, ch[k].x, ch[k].y, ch[k + 1].x, ch[k + 1].y, 320 + ch[k].hw, (i, d, t) => { const e = Math.max(0, d - (ch[k].hw + (ch[k + 1].hw - ch[k].hw) * t)); if (e < dist[i]) dist[i] = e; }); });
    const STEPS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    while (heap.size) { const i = heap.pop(); if (heap.key > dist[i] + 1e-9) continue; const x = i % nx, y = (i - x) / nx;
      for (const [dx, dy, w] of STEPS) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue; const j = yy * nx + xx, d = dist[i] + w * c; if (d < dist[j] && d <= 320) { dist[j] = d; heap.push(d, j); } } }
    // Bilinear between cell centres, so the distance is continuous and its iso-lines smooth.
    const cell = (i, j) => i < 0 || j < 0 || i >= nx || j >= ny ? Infinity : dist[j * nx + i];
    const at = (x, y) => { const u = x / c - .5, v = y / c - .5, i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
      return (cell(i, j) * (1 - fu) + cell(i + 1, j) * fu) * (1 - fv) + (cell(i, j + 1) * (1 - fu) + cell(i + 1, j + 1) * fu) * fv; };
    // Toward the water: the downhill direction of the distance, by central differences across two cells.
    const toward = (x, y) => { const gx = at(x + 2 * c, y) - at(x - 2 * c, y), gy = at(x, y + 2 * c) - at(x, y - 2 * c), m = Math.hypot(gx, gy); return Number.isFinite(m) && m > 1e-9 ? [-gx / m, -gy / m] : null; };
    return { dist, at, toward };
  };

  // A landing for boats on genuine parent water, within 450 m of the Village point: open, dry, gently sloping ground at
  // the water's edge with room inland for a waterfront. A river landing is a staithe; on a lake a landing is sheltered;
  // on the sea a cove that encloses most of the water seen from it is a harbour, an open shore only a beach where boats
  // are drawn up. No inlet, quay into the water or channel is invented. Null where no shore is usable.
  V.assessLanding = function (site, shore) {
    const { G, F, n } = site; let best = null;
    for (let i = 0; i < n; i += 1) {
      const d = shore.dist[i]; if (!(d >= 2 && d <= 12) || !site.open(i) || G.wet[i] || site.slope[i] >= site.S.hilly) continue;
      const x = site.x(i), y = site.y(i), r = Math.hypot(x - F.point[0], y - F.point[1]); if (r > 450 || x < 60 || y < 60 || x > F.W - 60 || y > F.H - 60) continue;
      const w = shore.toward(x, y); if (!w) continue;
      // Room inland: open ground 25–60 m back from the water.
      let room = 0; for (const b of [25, 40, 60]) { const j = site.at(x - w[0] * b, y - w[1] * b); if (j >= 0 && site.open(j) && !G.wet[j]) room++; }
      if (room < 3) continue;
      const score = r * .004 + site.slope[i] * 1.5;
      if (!best || score < best.score - 1e-9) best = { i, x, y, w, score };
    }
    if (!best) return null;
    const { x, y, w } = best, river = !G.standing[site.at(x + w[0] * 20, y + w[1] * 20)];
    const inLake = F.standing?.lakes.some(l => GM.pip(x + w[0] * 30, y + w[1] * 30, l.outer));
    let kind = river ? 'river' : inLake ? 'lake' : 'beach', shelter = null;
    if (kind === 'beach') {
      // Shelter: of the rays from the landing that run out over water, the share that meet land again within 600 m.
      let wet = 0, closed = 0;
      for (let k = 0; k < 32; k++) { const a = k * Math.PI / 16, t = [Math.cos(a), Math.sin(a)]; if (t[0] * w[0] + t[1] * w[1] < .2) continue;
        let water = false, land = false; for (let s = 15; s <= 600; s += 10) { const j = site.at(x + t[0] * s, y + t[1] * s); if (j < 0) break; if (G.standing[j]) water = true; else if (water) { land = true; break; } }
        if (water) { wet++; if (land) closed++; } }
      shelter = wet ? closed / wet : 0; if (shelter >= .5) kind = 'harbour';
    }
    return { x, y, w, kind, shelter, water: river ? 'river' : inLake ? 'lake' : 'sea' };
  };
  V.LANDING_NOTE = { river: 'A river landing (staithe) on the inherited river serves the boats.', lake: 'A landing on the lake shore serves the boats.',
    harbour: 'A sheltered cove of the coast serves as the harbour.', beach: 'The coast here is open, with no sheltered harbour within reach: boats are drawn up on the beach below the village. No inlet or quay is invented.' };

  // A mine or quarry: on rock the Region maps, else on the steepest workable ground beyond the houses and up to 620 m from
  // the core (a local inference, disclosed), the nearer of like sites first, so the village and its work are seen together.
  // Its compound needs open ground; up to five well-spaced sites are tried for a lane.
  V.mineSites = function (site, core, least = 200) {
    const { G, F } = site, out = [];
    for (let y = 30; y < F.H - 30; y += 20) for (let x = 30; x < F.W - 30; x += 20) {
      const r = Math.hypot(x - core.x, y - core.y); if (r < least || r > 620) continue;
      const i = site.at(x, y); if (i < 0 || !site.open(i) || G.wet[i] || G.water[i]) continue;
      // Workable: the compound's ground about the site is open (never sheer, wet or water).
      let workable = true; for (let dy = -30; dy <= 30 && workable; dy += 6) for (let dx = -30; dx <= 30 && workable; dx += 6) { if (dx * dx + dy * dy > 900) continue; const j = site.at(x + dx, y + dy); if (j < 0 || !site.open(j) || G.wet[j] || G.water[j]) workable = false; }
      if (!workable) continue;
      let rock = 0; for (let dy = -40; dy <= 40; dy += 20) for (let dx = -40; dx <= 40; dx += 20) { const j = site.at(x + dx, y + dy); if (j >= 0 && G.cover[j] === 2) rock++; }
      out.push({ x, y, rock: rock > 0, score: rock * 1.5 + 3 * Math.min(1, site.slope[i] / site.S.steep) - r * .0055 });
    }
    out.sort((a, b) => b.score - a.score || a.x - b.x || a.y - b.y);
    const chosen = []; for (const s of out) { if (chosen.length >= 5) break; if (chosen.some(c => Math.hypot(c.x - s.x, c.y - s.y) < 90)) continue; chosen.push(s); }
    return chosen;
  };
  // Where timber is hauled from: the bearing with the most woodland 150–500 m out, and a point in it.
  V.timberTargets = function (site, core, count) {
    const { G, F } = site, out = [];
    for (let k = 0; k < 16; k++) { const a = k * Math.PI / 8; let woods = 0, far = null;
      for (let r = 150; r <= 500; r += 25) { const x = core.x + Math.cos(a) * r, y = core.y + Math.sin(a) * r, i = site.at(x, y); if (i < 0 || x < 20 || y < 20 || x > F.W - 20 || y > F.H - 20) break; if (G.cover[i] === 1) woods++; if (site.open(i) && !G.wet[i]) far = [x, y]; }
      if (far) out.push({ a, woods, at: far }); }
    out.sort((p, q) => q.woods - p.woods || p.a - q.a);
    const chosen = []; for (const t of out) { if (chosen.length >= count) break; if (chosen.some(c => Math.abs(Math.atan2(Math.sin(c.a - t.a), Math.cos(c.a - t.a))) < 1.1)) continue; chosen.push(t); }
    return chosen;
  };

  // The waterfront: a street along the shore about 24 m inland, following the water's edge both ways from the landing,
  // with holdings on its landward side (fishers' cottages) and the landing and drying grounds between it and the water.
  // As a linear fishing village's axis it is the village's spine; otherwise it is the fishing quarter, joined to the network.
  V.planWaterfront = function (P, opts = {}) {
    const { site } = P, F = site.F, G = site.G, shore = P.shore, landing = P.landing; if (!landing || !shore) return null;
    const D = 24, step = 8, hw = V.WIDTH.street / 2, length = opts.length ?? Math.max(90, Math.min(520, (opts.households ?? 30) * 7));
    const ok = (p) => { const i = site.at(p[0], p[1]); return i >= 0 && site.open(i) && !G.wet[i] && !site.river[i] && (P.occ[i] === 0 || P.occ[i] === V.ROUTE) && p[0] > 15 && p[1] > 15 && p[0] < F.W - 15 && p[1] < F.H - 15; };
    // Onto the iso-line `D` m from the water, moving only along `w` (across the way the street is walking).
    const onto = (p, w) => { for (let k = 0; k < 5; k++) { const e = shore.at(p[0], p[1]) - D; if (!Number.isFinite(e)) return null; if (Math.abs(e) < 1) return p; p = [p[0] + w[0] * e, p[1] + w[1] * e]; } return Math.abs(shore.at(p[0], p[1]) - D) < 5 ? p : null; };
    const start = onto([landing.x - landing.w[0] * (D - 6), landing.y - landing.w[1] * (D - 6)], landing.w); if (!start || !ok(start)) return null;
    // Each walked point keeps its arc distance from the start (`arc`); the other way's points count as negative arc.
    const walk = (sign) => { const out = []; let p = start, prev = null, run = 0, arc = 0;
      for (let s = 0; s < length / 2; s += step) { const w = shore.toward(p[0], p[1]); if (!w) break; let t = [-w[1] * sign, w[0] * sign];
        if (prev && t[0] * prev[0] + t[1] * prev[1] < .65) break; const q = onto([p[0] + t[0] * step, p[1] + t[1] * step], w); if (!q || !ok(q) || !V.waterClear(F, p, q, true, hw + 4)) break;
        // Each step goes on along the shore: where the shore line turns back on itself (a narrow headland) the street stops.
        if ((q[0] - p[0]) * t[0] + (q[1] - p[1]) * t[1] < step * .15) break;
        run = P.occ[site.at(q[0], q[1])] === V.ROUTE ? run + step : 0; if (run > 14) break;
        // Round a lake or a bay the street stops before it would come back beside itself: no point more than 25 m back
        // along the street (either way from the start) may lie within 13 m.
        const here = arc + Math.hypot(q[0] - p[0], q[1] - p[1]);
        if ([...a0, ...out].some(o => here + o.arc > 25 && (o.sign !== sign || here - o.arc > 25) && Math.hypot(o[0] - q[0], o[1] - q[1]) < 13)) break;
        q.arc = here; q.sign = sign; arc = here; out.push(q); prev = t; p = q; }
      return out; };
    const a0 = [], a = walk(1); a0.push(...a); const b = walk(-1), raw = [...b.reverse(), start, ...a]; if (raw.length < 6) return null;
    let pts = GM.chaikin(GM.simplify(raw, 3), 2, false); if (!pts.every((p, k) => !k || V.waterClear(F, pts[k - 1], p, true, hw + 3))) return null;
    if (P.holdings.some(h => pts.some((p, k) => k && !V.segmentClear(pts[k - 1], p, h.ring, hw + 1)))) return null;
    // The shore decides this street's line, so it can meet another way at a shallow angle and run on beside it. The
    // structural check's own measure finds that stretch; the street keeps its longer part clear of it and joins below.
    for (let guard = 0; guard < 6; guard++) {
      const span = V.doubledSpan(P, pts, 'street'); if (!span) break;
      const L = V.line(pts), a = span[0], b = L.length - span[1]; if (Math.max(a, b) < 60 || guard === 5) return null;
      const cut = (from, to) => { const p = L.at(from), q = L.at(to); return [[p.x, p.y], ...pts.filter((_, k) => L.cum[k] > from + .5 && L.cum[k] < to - .5), [q.x, q.y]]; };
      pts = a >= b ? cut(0, a) : cut(span[1], L.length);
    }
    const route = V.addRoute(P, { class: 'street', points: pts, origin: 'local', waterfront: true }), L = V.line(pts), at = L.nearest(start[0], start[1]);
    // Landward is the side away from the water.
    const m = L.at(at.s), landward = (-m.ty * landing.w[0] + m.tx * landing.w[1]) > 0 ? -1 : 1;
    const fronts = [[[at.x, at.y], ...pts.filter((_, k) => L.cum[k] > at.s + .5)], [[at.x, at.y], ...pts.filter((_, k) => L.cum[k] < at.s - .5).reverse()]].filter(f => f.length >= 2 && V.line(f).length > 20)
      .map(points => { const f = V.addFront(P, route, points, [V.line(points).at(1).tx * m.tx + V.line(points).at(1).ty * m.ty > 0 ? landward : -landward], 8); f.homes = 'fisher'; f.cluster = opts.cluster ?? 'nucleus'; return f; });
    // Joined to the network where it does not already meet it; one that cannot be joined is not laid at all.
    const others = P.routes.filter(r => r !== route);
    if (others.length && !others.some(r => r.points.some((p, k) => k && pts.some((q, j) => j && GM.segInt(...r.points[k - 1], ...p, ...pts[j - 1], ...q))))) {
      const end = opts.axis ? [at.x, at.y] : [L.nearest(P.core.x, P.core.y).x, L.nearest(P.core.x, P.core.y).y];
      const join = P.router.route(end, (j) => { const i = P.router.cellAt(j); return P.occ[i] === V.ROUTE && P.owner[i] !== route.seq; }, { most: 2000, toward: P.hub });
      if (!join || join.points.length < 2 || V.runsAlong(join.points, 'street', others)) { V.dropRoute(P, route); return null; }
      const jp = V.snapEnd(V.snapEnd(join.points, [route], true), others, false), r = V.addRoute(P, { class: 'street', points: jp, origin: 'local' }); V.addFront(P, r, jp, [-1, 1], 10).weight = opts.axis ? 2.5 : 1;
    }
    P.waterfront = { route, landward, start: [at.x, at.y], s: at.s, fronts };
    // As the axis, the hub moves to the landing and the other arms fill after it.
    if (opts.axis) { P.hub = [at.x, at.y]; P.joined = true; for (const f of P.fronts) if (!fronts.includes(f)) f.weight = 2.5; }
    return route;
  };

  // The lane to a mine and its compound at the lane's end: tried at up to five sites until one is reachable and its
  // ground holds the compound (headframe or quarry face, ore yard, sheds, spoil).
  V.planMine = function (P) {
    const { site } = P;
    const hw = V.WIDTH.lane / 2;
    // The largest compound any of the sites holds: a mining village's own workings are a landmark, a supporting pit is smaller.
    const sites = V.mineSites(site, P.core, Math.max(130, Math.min(260, P.demand.coreRadius * .95 + 45)));
    for (const [w, d] of P.composition.livelihood === 'mining' ? [[92, 70], [72, 56], [54, 44], [42, 36], [31, 27]] : [[60, 48], [46, 38], [36, 32], [31, 27]]) for (const s of sites) {
      // The compound stands on the workable ground about the site, its gate toward the village; the lane runs to the gate.
      const tl = Math.hypot(P.core.x - s.x, P.core.y - s.y) || 1, t = [(P.core.x - s.x) / tl, (P.core.y - s.y) / tl], u = [-t[1], t[0]];
      const g = [s.x + t[0] * d / 2, s.y + t[1] * d / 2], ring = [[g[0] + u[0] * w / 2, g[1] + u[1] * w / 2], [g[0] - u[0] * w / 2, g[1] - u[1] * w / 2], [g[0] - u[0] * w / 2 - t[0] * d, g[1] - u[1] * w / 2 - t[1] * d], [g[0] + u[0] * w / 2 - t[0] * d, g[1] + u[1] * w / 2 - t[1] * d]];
      if (P.routes.some(r => r.points.some((p, k) => k && !V.segmentClear(r.points[k - 1], p, ring, V.halfWidth(r) + 1)))) continue;
      const cells = V.lotCells(P, ring, { steep: true }); if (!cells) continue;
      const E = [g[0] + t[0] * (hw + 2.5), g[1] + t[1] * (hw + 2.5)], lane = P.router.route(E, (j) => P.occ[P.router.cellAt(j)] === V.ROUTE, { most: 3000, toward: [P.core.x, P.core.y] });
      if (!lane || lane.points.length < 2 || V.runsAlong(lane.points, 'lane', P.routes)) continue;
      const points = V.snapEnd(lane.points, P.routes, false).reverse();
      if (!points.every((p, k) => !k || V.segmentClear(points[k - 1], p, ring, k === points.length - 1 ? .3 : hw + 1)) || V.doubledSpan(P, points, 'lane')) continue;
      const made = { lot: { ring, frontage: 2, depth: d }, cells, w };
      const route = V.addRoute(P, { class: 'lane', points, origin: 'local', works: 'mine' });
      const f = V.addFront(P, route, points, [-1, 1], 10); f.homes = 'cottage';
      const h = V.takeLot(P, 'mine', made.lot, made.cells, { front: f, side: 0, s: V.line(points).length, w: made.w, cluster: 'nucleus' });
      P.mine = { h, rock: s.rock }; return h;
    }
    return null;
  };
  // Works laid out in the access phase, once the streets and places stand: the waterfront (fishing), the mine and its
  // lane (mining), timber tracks into the woods (forestry), a market (trade). Droves and the fold come with the field
  // tracks; woodyards, the landing and the precinct are holdings laid in the holdings phase.
  V.planWorksAccess = function (P) {
    const works = P.works, notes = P.notes;
    if (works.includes('landing') && !P.waterfront) { const r = V.planWaterfront(P, { households: P.fishers ?? 20, cluster: P.fisherCluster }); if (!r) notes.push('No waterfront street could follow the shore near the landing; the landing is reached from the village.'); }
    if (works.includes('mine') && !V.planMine(P)) notes.push('No workable mine site could be reached from the village within the frame.');
    if (works.includes('market') && !(P.places ?? []).some(p => p.kind === 'market')) {
      const arms = P.fronts.filter(f => f.route.class !== 'track' && Math.hypot(f.line.points[0][0] - P.hub[0], f.line.points[0][1] - P.hub[1]) < 45).length;
      if (!(arms >= 3 && V.planGreen(P, 'market')) && !V.planPlace(P, 'market', Math.max(.25, Math.min(.8, P.demand.households * .004)))) notes.push('No open ground beside the hub held a market place.');
    }
    const timber = works.filter(w => w === 'timber').length;
    if (timber) {
      const network = (j) => P.occ[P.router.cellAt(j)] === V.ROUTE; P.timber = [];
      for (const t of V.timberTargets(P.site, P.core, timber)) { const ti = P.site.at(...t.at); if (ti < 0 || P.occ[ti] !== 0) continue;
        const made = P.router.route(t.at, network, { most: 1500, toward: [P.core.x, P.core.y] }); if (!made || made.points.length < 2 || V.runsAlong(made.points, 'track', P.routes)) continue;
        const pts = V.snapEnd(made.points.reverse(), P.routes, true); if (!V.fordableLine(P.site.F, pts)) continue;
        P.timber.push(V.addRoute(P, { class: 'track', points: pts, origin: 'local', works: 'timber' })); }
      if (!P.timber.length) notes.push('No timber track could reach the woods from the village.');
    }
  };

  // Work holdings of the holdings phase: the landing on the shore below the waterfront, a fish cellar beside it,
  // woodyards on the timber tracks at the edge of the village, the village fold on a drove where it leaves the nucleus.
  V.placeWorks = function (P) {
    let placed = 0;
    if (P.waterfront && P.works.includes('landing')) {
      const wf = P.waterfront, f = V.addFront(P, wf.route, wf.route.points, [-wf.landward], 0), L = f.line;
      f.cluster = wf.fronts[0]?.cluster ?? 'nucleus';
      // The landing runs from the waterfront's verge down to the water's edge, some 15–20 m, nearest the assessed landing
      // place first and anywhere along the waterfront where the bank allows.
      const offsets = [0]; for (let k = 10; k < L.length; k += 10) offsets.push(-k, k);
      for (const w of [48, 38, 28]) { let done = false;
        for (const ds of offsets) { const s0 = wf.s - w / 2 + ds; if (s0 < 2 || s0 + w > L.length - 2) continue;
          const lot = V.lotRing(P, f, -wf.landward, s0, w, 28, { toWater: true, least: 6, meanLeast: 7 }), cells = lot && V.lotCells(P, lot.ring, { toWater: true });
          if (cells) { P.landingHolding = V.takeLot(P, 'landing', lot, cells, { front: f, side: -wf.landward, s: s0, w, cluster: f.cluster }); f.rows[-wf.landward].push(P.holdings.length - 1); placed++; done = true; break; } }
        if (done) break; }
    }
    if (P.timber?.length) for (const t of P.timber) {
      if (P.holdings.filter(h => h.kind === 'woodyard').length >= P.works.filter(w => w === 'woodyard').length) break;
      const f = V.addFront(P, t, t.points, [-1, 1], 0), size = V.LOTS.woodyard;
      for (let s = 14; s < Math.min(160, f.line.length - size.w[0] - 6); s += 8) { let done = false;
        for (const side of [1, -1]) { const lot = V.lotRing(P, f, side, s, size.w[0], size.d), cells = lot && V.lotCells(P, lot.ring);
          if (cells) { V.takeLot(P, 'woodyard', lot, cells, { front: f, side, s, w: size.w[0], cluster: 'nucleus' }); f.rows[side].push(P.holdings.length - 1); placed++; done = true; break; } }
        if (done) break; }
    }
    return placed;
  };
  // The fold: a walled pen where a drove leaves the nucleus, where the village's beasts are gathered and strays pounded.
  V.placeFold = function (P, droves) {
    for (const d of droves) { const f = V.addFront(P, d, d.points, [-1, 1], 0), size = V.LOTS.fold;
      for (let s = 20; s < Math.min(220, f.line.length - size.w[0] - 6); s += 8) for (const side of [1, -1]) {
        const lot = V.lotRing(P, f, side, s, size.w[0], size.d), cells = lot && V.lotCells(P, lot.ring);
        if (cells) { V.takeLot(P, 'fold', lot, cells, { front: f, side, s, w: size.w[0], cluster: 'nucleus' }); f.rows[side].push(P.holdings.length - 1); return true; } } }
    return false;
  };
})();
