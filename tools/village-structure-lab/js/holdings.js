/* eslint-disable */
// Village streets and holdings, planned together: inherited approaches as the first arms of
// the nucleus, local streets where too few arms meet, lots along street frontage growing out
// from the core in bounded rounds, back lanes behind long rows, field tracks into the land,
// outlying farmsteads and a mill where water allows. Draws from `access` and `holdings`.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab, GM = C.geom;
  (V.initialisers = V.initialisers || {})['holdings'] = initialise;

  // Frontage range and depth in metres; a depth of 0 takes the depth of the lot's row.
  V.LOTS = { church: { w: [44, 44], d: 52 }, manor: { w: [64, 64], d: 70 }, parsonage: { w: [22, 26], d: 0 }, smithy: { w: [17, 17], d: 26 }, inn: { w: [26, 30], d: 0 },
    mill: { w: [26, 26], d: 30 }, farmstead: { w: [24, 42], d: 0 }, cottage: { w: [11, 22], d: 0 }, outlying: { w: [40, 40], d: 56 },
    fisher: { w: [9, 14], d: 0, f: .5 }, workshop: { w: [10, 15], d: 0, f: .65 }, storehouse: { w: [16, 22], d: 30 }, guesthouse: { w: [26, 30], d: 42 },
    precinct: { w: [120, 120], d: 125 }, woodyard: { w: [34, 40], d: 44 }, fold: { w: [22, 22], d: 22 }, chapel: { w: [25, 25], d: 24 } };
  V.HOUSEHOLDS = { farmstead: 1, cottage: 1, manor: 2, parsonage: 1, smithy: 1, inn: 1, mill: 1, church: 0, fisher: 1, workshop: 1, storehouse: 0, guesthouse: 1, precinct: 2, woodyard: 1, fold: 0, landing: 0, mine: 0, chapel: 0 };
  V.HOLDING_KINDS = ['farmstead', 'cottage', 'manor', 'parsonage', 'smithy', 'inn', 'mill', 'church', 'fisher', 'workshop', 'storehouse', 'guesthouse', 'precinct', 'woodyard', 'fold', 'landing', 'mine', 'chapel'];
  // Area limits of a usable holding (m²), where its kind is not an ordinary toft and croft.
  V.LOT_AREA = { precinct: [4000, 24000], mine: [800, 9000], landing: [150, 6000], woodyard: [600, 4000], fold: [150, 1200], manor: [1500, 12000] };
  const VERGE = 2.5;

  // The plan state shared by the planning phases; transient, never part of the model.
  V.plan = function (site, seed, demand, core) {
    return { site, seed, demand, core, occ: new Int32Array(site.n), owner: new Int32Array(site.n), routes: [], fronts: [], holdings: [], green: null, mill: null, notes: [], seq: 0,
      rnd: { access: V.stream(seed, 'access'), holdings: V.stream(seed, 'holdings'), refine: V.stream(seed, 'refine') } };
  };
  function addRoute(P, route) {
    route.seq = ++P.seq; P.routes.push(route);
    V.markCorridor(P.site, P.occ, P.owner, route, route.seq);
    if (P.router) P.router.refresh();
    return route;
  }
  function addFront(P, route, points, sides, start = 8) {
    const front = { route, line: V.line(points), sides, hw: V.halfWidth(route), start: {}, depth: {}, rows: {} };
    // Toft and croft: the house plot on the street and its long croft behind, 70–105 m deep.
    for (const side of sides) { front.start[side] = start; front.depth[side] = Math.round(P.rnd.holdings.range(70, 105)); front.rows[side] = []; }
    P.fronts.push(front); return front;
  }
  const angle = (x, y) => Math.atan2(y, x), wrap = (a) => (a % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  V.addRoute = addRoute; V.addFront = addFront;
  // Withdraw a way laid in this plan that could not be completed (before any lot fronts it): its fronts go, and every
  // corridor is marked again from the ways that remain.
  V.dropRoute = function (P, route) {
    P.routes = P.routes.filter(r => r !== route); P.fronts = P.fronts.filter(f => f.route !== route);
    for (let i = 0; i < P.site.n; i++) if (P.occ[i] === V.ROUTE) { P.occ[i] = 0; P.owner[i] = 0; }
    for (const r of P.routes) V.markCorridor(P.site, P.occ, P.owner, r, r.seq);
    P.router?.refresh();
  };

  // After Village-owned network planning, the regular/survey-guided strategy keeps its road alignment; the near-core part
  // becomes the arms of the nucleus. Local streets are added only where fewer than three arms
  // meet, along the contour for a roadless village. Returns the hub the arms leave from.
  V.planStreets = function (P) {
    const { site, core } = P, F = site.F;
    if(V.planVillageNetwork(P))return;
    P.router = V.router(site, P.occ, P.holdings,{regular:P.style?.regular});
    let hub = null, best = Infinity;
    for (const r of F.roads) {
      const points=V.inheritedWay(site,r,F.roads,P.style?.regular);
      addRoute(P, { class: 'road', road: r.id, roadClass: r.class, points, origin: 'inherited' });
      const q = V.line(points).nearest(core.x, core.y); if (q.d < best) { best = q.d; hub = [q.x, q.y]; }
    }
    if (!hub || best > 80) hub = [core.x, core.y];
    P.hub = hub;
    for (const route of P.routes) {
      const L = V.line(route.points), q = L.nearest(hub[0], hub[1]);
      if (q.d > 140) continue;
      // Arms run outward from the place nearest the hub, toward either end of the road.
      const here = [q.x, q.y], inner = route.points.filter((_, k) => L.cum[k] > q.s + .5), outer = route.points.filter((_, k) => L.cum[k] < q.s - .5).reverse();
      if (q.s > 40) addFront(P, route, [here, ...outer.map(p => p.slice())], [-1, 1]);
      if (L.length - q.s > 40) addFront(P, route, [here, ...inner.map(p => p.slice())], [-1, 1]);
    }
    // Arms leaving the hub, by direction 60 m out.
    const arms = () => P.fronts.filter(f => Math.hypot(f.line.points[0][0] - hub[0], f.line.points[0][1] - hub[1]) < 45).map(f => { const p = f.line.at(60); return angle(p.x - hub[0], p.y - hub[1]); });
    // A form may lay out its own axis first (a planned street), want fewer arms (a linear village's two) or longer ones.
    const form = P.streets ?? {}; if (form.axis) { form.axis(P); hub = P.hub; }
    const wanted = form.wanted ?? (P.demand.hamlet ? 2 : 3), length = form.length ?? Math.max(110, P.demand.coreRadius * 1.25), widen = form.widen ?? true;
    // A village away from its road joins it by a street of its own.
    if (F.roads.length && best > 80 && !P.joined) {
      const joined = P.router.route(hub, (j) => P.occ[P.router.cellAt(j)] === V.ROUTE, { most: 600 });
      // The join ends where it first meets a road: a taut line may otherwise run on beside it.
      if (joined) { const roads = P.routes.filter(r => r.class === 'road'), L = V.line(joined.points), meet = Math.max(...roads.map(V.halfWidth)) + V.halfWidth({ class: 'street' }) + 1.5;
        let cut = L.length; for (let s = 0; s <= L.length; s += 1) { const p = L.at(s); if (roads.some(r => V.line(r.points).nearest(p.x, p.y).d < meet)) { cut = s; break; } }
        const kept = cut < L.length ? [...joined.points.filter((_, k) => L.cum[k] < cut - .5), [L.at(cut).x, L.at(cut).y]] : joined.points;
        const pts = V.snapEnd(kept.length >= 2 ? kept : joined.points, roads, false), route = addRoute(P, { class: 'street', points: pts, origin: 'local' }); addFront(P, route, pts, [-1, 1]); }
    }
    const widest = () => { const held = arms().map(wrap).sort((a, b) => a - b); let gap = 0; for (let k = 0; k < held.length; k++) gap = Math.max(gap, (k + 1 < held.length ? held[k + 1] : held[0] + 2 * Math.PI) - held[k]); return held.length ? gap : 2 * Math.PI; };
    for (let guard = 0; guard < 3 && (arms().length < wanted || widen && arms().length >= 3 && P.demand.households >= 30 && widest() >= 2.6); guard++) {
      const held = arms().map(wrap).sort((a, b) => a - b);
      let dir;
      if (!held.length) { const f = site.fall(site.at(hub[0], hub[1])), contour = f[0] || f[1] ? angle(-f[1], f[0]) : P.rnd.access.range(0, Math.PI); dir = wrap(contour); }
      else if (held.length === 1) dir = wrap(held[0] + Math.PI);
      else { let gap = -1; for (let k = 0; k < held.length; k++) { const a = held[k], b = k + 1 < held.length ? held[k + 1] : held[0] + 2 * Math.PI; if (b - a > gap) { gap = b - a; dir = wrap(a + gap / 2); } } }
      // A new arm leaves the hub well away from every other arm: one leaving within 35° of another
      // would run alongside it for tens of metres, a doubled way.
      const leaving = (pts) => { const p = V.line(pts).at(20); return angle(p.x - hub[0], p.y - hub[1]); };
      const near = P.fronts.filter(f => Math.hypot(f.line.points[0][0] - hub[0], f.line.points[0][1] - hub[1]) < 45).map(f => leaving(f.line.points));
      const apart = (pts) => near.every(a => Math.abs(Math.atan2(Math.sin(leaving(pts) - a), Math.cos(leaving(pts) - a))) > .6);
      let made = null;
      for (const [turn, scale] of [[0, 1], [.35, .8], [-.35, .8], [0, .6]]) {
        const a = dir + turn, target = [Math.max(20, Math.min(F.W - 20, hub[0] + Math.cos(a) * length * scale)), Math.max(20, Math.min(F.H - 20, hub[1] + Math.sin(a) * length * scale))];
        const at = site.at(target[0], target[1]); if (!site.open(at) || P.occ[at] > 0) continue;
        made = P.router.route(hub, target, { most: length * 4 }); if (made && made.points.length >= 2 && apart(made.points)) break; made = null;
      }
      // On a roadless river bench the contour's first long targets may all
      // fall across protected water. Only when no way exists yet, survey a
      // bounded set of shorter bearings through the same terrain router.
      // Successful established layouts never enter this recovery path.
      if (!made && !P.routes.length) {
        for (const reach of [Math.min(length * .6, 160), 70]) {
          for (let k = 1; k < 16; k++) {
            const a = dir + k * Math.PI / 8, target = [hub[0] + Math.cos(a) * reach, hub[1] + Math.sin(a) * reach], at = site.at(...target);
            if (at < 0 || !site.open(at) || P.occ[at] > 0) continue;
            const trial = P.router.route(hub, target, { most: length * 4 });
            if (trial && trial.points.length >= 2 && apart(trial.points)) { made = trial; break; }
          }
          if (made) break;
        }
      }
      if (!made) break;
      const pts = made.points.length >= 2 ? made.points : null; if (!pts) break;
      const route = addRoute(P, { class: 'street', points: pts, origin: 'local' }); addFront(P, route, pts, [-1, 1]);
    }
  };

  // Branch lanes: where the arms alone cannot hold the village near its core, lanes leave an
  // arm at an angle and run out toward the fields, laid out before any lot so the nucleus
  // grows as a branching cluster rather than in parallel rows. Lots face both sides.
  V.planBranches = function (P) {
    if(P.networkPrepared)return 0;
    const { site, core } = P, F = site.F, R = P.rnd.access, r = P.demand.coreRadius, arms = P.fronts.filter(f => f.route.class !== 'track');
    const reach = r * 1.6, capacity = arms.reduce((s, f) => s + f.sides.length * Math.max(0, Math.min(f.line.length, reach) - 12) / 24, 0);
    let wanted = Math.min(Math.max(4, Math.ceil(P.demand.households / 35)), 10, Math.max(0, Math.ceil((P.demand.households * 1.15 - capacity) / (2 * r * .9 / 24))));
    const made = [];
    for (let round = 0; wanted > 0 && round < 5; round++) for (const f of [...arms].sort((a, b) => b.line.length - a.line.length)) {
      if (wanted <= 0) break;
      const side = (round + made.length) % 2 ? 1 : -1, s = r * R.range(.35, .7) + round * r * .3; if (s > f.line.length - 30) continue;
      const p = f.line.at(s), n = [-p.ty * side, p.tx * side], turn = R.range(.6, 1.05), dir = [p.tx * Math.cos(turn) + n[0] * Math.sin(turn), p.ty * Math.cos(turn) + n[1] * Math.sin(turn)];
      const len = r * R.range(.85, 1.15), target = [Math.max(20, Math.min(F.W - 20, p.x + dir[0] * len)), Math.max(20, Math.min(F.H - 20, p.y + dir[1] * len))], ti = site.at(target[0], target[1]);
      if (ti < 0 || !site.open(ti) || P.occ[ti] !== 0 || made.some(m => Math.hypot(m[0] - p.x, m[1] - p.y) < 70)) continue;
      const route = P.router.route([p.x, p.y], target, { most: len * 3 }); if (!route || route.points.length < 2 || V.line(route.points).length < 60 || V.runsAlong(route.points, 'lane', P.routes)) continue;
      const added = addRoute(P, { class: 'lane', points: route.points, origin: 'local' }); addFront(P, added, route.points, [-1, 1], 10);
      made.push([p.x, p.y]); wanted--;
    }
    return made.length;
  };

  // A green where three or more arms meet at the hub of a village of some size: the wedge
  // between the two neighbouring arms with the most open angle (40–140°), bounded by them and
  // by a third side, set back from both ways. Lots face it across the ways.
  // `kind` 'market' lays a trading village's market place the same way; `scale` enlarges a common-centred village's green.
  V.planGreen = function (P, kind = 'green', scale = 1) {
    const { site, hub } = P, arms = P.fronts.filter(f => Math.hypot(f.line.points[0][0] - hub[0], f.line.points[0][1] - hub[1]) < 45);
    if (arms.length < 3 || P.demand.population < (kind === 'market' ? 80 : 150)) return null;
    const reach = Math.round(Math.min(85, 45 + P.demand.households * .35) * P.rnd.holdings.range(.85, 1.1) * scale), around = arms.map(f => ({ f, a: wrap(angle(f.line.at(50).x - hub[0], f.line.at(50).y - hub[1])) })).sort((p, q) => p.a - q.a);
    let pair = null, widest = 0;
    for (let k = 0; k < around.length; k++) { const p = around[k], q = around[(k + 1) % around.length], gap = wrap(q.a - p.a); if (gap >= .7 && gap <= 2.45 && gap > widest) { widest = gap; pair = [p.f, q.f]; } }
    if (!pair) return null;
    const inset = (f, s, toward) => { const p = f.line.at(s), n = [-p.ty, p.tx], side = (n[0] * (toward[0] - p.x) + n[1] * (toward[1] - p.y)) >= 0 ? 1 : -1, o = f.hw + VERGE; return { side, at: [p.x + n[0] * side * o, p.y + n[1] * side * o] }; };
    const far = [pair[0].line.at(reach), pair[1].line.at(reach)], mid = [(far[0].x + far[1].x) / 2, (far[0].y + far[1].y) / 2];
    const a0 = inset(pair[0], 6, mid), a1 = inset(pair[0], reach, mid), b1 = inset(pair[1], reach, mid), b0 = inset(pair[1], 6, mid);
    const outer = [a0.at, a1.at, b1.at, b0.at];
    if (Math.abs(GM.area(outer)) < 900) return null;
    const cells = []; let bad = false;
    V.cellsInPolygon(site.G, [outer], i => { if (!site.open(i) || P.occ[i] > 0 || site.G.wet[i]) bad = true; cells.push(i); });
    if (bad || !cells.length) return null;
    for (const i of cells) if (P.occ[i] === 0) P.occ[i] = V.RESERVED;
    const place = { kind, ring: outer, point: [(a0.at[0] + a1.at[0] + b1.at[0] + b0.at[0]) / 4, (a0.at[1] + a1.at[1] + b1.at[1] + b0.at[1]) / 4] };
    (P.places ??= []).push(place); if (kind === 'market') pair[0].market = pair[1].market = true;
    pair[0].start[a0.side] = Math.max(pair[0].start[a0.side], reach + 4); pair[1].start[b0.side] = Math.max(pair[1].start[b0.side], reach + 4);
    P.router.refresh();
    return place;
  };

  // The direction of a frontage line at `s`, across 4 m: neighbouring lots that meet at one place share one side line, and
  // the verge never kinks at a bend's vertex.
  const tangentAt = (L, s) => { const a = L.at(Math.max(0, s - 2)), b = L.at(Math.min(L.length, s + 2)), dx = b.x - a.x, dy = b.y - a.y, m = Math.hypot(dx, dy); return m > 1e-9 ? [dx / m, dy / m] : [a.tx, a.ty]; };
  // Lot geometry: a simple polygon whose first `frontage` corners are its street edge along the verge between two places
  // of the frontage, bends included. Each side runs square to the street where it starts, so neighbours meeting at one place
  // share a side line; the rear runs toward depth `d` and is cut short where the ground, a way, a reservation, another
  // lot or the frame stops it. Returns { ring, frontage, depth } or null when no usable lot fits.
  // `opts.toWater` lets a compound run down to the water's edge (exactly, never into it): a landing.
  function lotRing(P, f, side, s0, w, d, opts = {}) {
    const { site } = P, F = site.F, G = site.G, o = f.hw + (opts.verge ?? VERGE), L = f.line, rays = []; let count = Math.max(2, Math.ceil(w / 3));
    // `opts.fan` turns each ray part way outward from a centre where it already leads away from it, so plots fan out from a
    // cluster's middle; a ray's direction depends only on its place, so neighbours still share their side.
    // `opts.marks` are places the street edge must pass exactly (gates on a bend), beside the even samples.
    const stations = Array.from({ length: count + 1 }, (_, k) => s0 + w * k / count);
    if (opts.marks) { for (const s of opts.marks) if (s > s0 + .05 && s < s0 + w - .05) stations.push(s); stations.sort((a, b) => a - b); for (let k = stations.length - 2; k > 0; k--) if (stations[k] - stations[k - 1] < .02 || stations[k + 1] - stations[k] < .02) stations.splice(k, 1); count = stations.length - 1; }
    for (let k = 0; k <= count; k++) { const s = stations[k], p = L.at(s), t = tangentAt(L, s); let n = [-t[1] * side, t[0] * side]; const at = [p.x + n[0] * o, p.y + n[1] * o];
      if (opts.fan) { const r = [at[0] - opts.fan.centre[0], at[1] - opts.fan.centre[1]], rl = Math.hypot(r[0], r[1]);
        if (rl > 1 && (n[0] * r[0] + n[1] * r[1]) / rl > .2) { const m = [n[0] + opts.fan.k * r[0] / rl, n[1] + opts.fan.k * r[1] / rl], ml = Math.hypot(m[0], m[1]); n = [m[0] / ml, m[1] / ml]; } }
      rays.push({ o: at, n, ...(opts.depthAt ? { d: opts.depthAt(s, at, n) } : {}) }); }
    // The street edge runs one way along the frontage: a verge sample that falls back behind the last (a kink of the
    // street) is dropped with its ray.
    { const A = rays[0].o, B = rays[count].o, cl = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, u = [(B[0] - A[0]) / cl, (B[1] - A[1]) / cl]; let last = -Infinity;
      for (let k = 0; k <= count; k++) { const a = (rays[k].o[0] - A[0]) * u[0] + (rays[k].o[1] - A[1]) * u[1]; if (k && k < count && a <= last + (opts.marks ? .01 : .5)) rays[k].drop = true; else last = a; }
      const kept = rays.filter(r => !r.drop); rays.length = 0; rays.push(...kept); }
    count = rays.length - 1;
    const xs = rays.map(r => r.o[0]), ys = rays.map(r => r.o[1]), box = [Math.min(...xs) - d, Math.min(...ys) - d, Math.max(...xs) + d, Math.max(...ys) + d];
    const lots = P.holdings.filter(h => h.box[0] < box[2] && h.box[2] > box[0] && h.box[1] < box[3] && h.box[3] > box[1]), ways = [];
    for (const r of P.routes) { const hw = V.halfWidth(r) + 1; for (let k = 0; k + 1 < r.points.length; k++) { const a = r.points[k], b = r.points[k + 1];
      if (Math.max(a[0], b[0]) + hw >= box[0] && Math.min(a[0], b[0]) - hw <= box[2] && Math.max(a[1], b[1]) + hw >= box[1] && Math.min(a[1], b[1]) - hw <= box[3]) ways.push([a, b, hw]); } }
    const blocked = (x, y, from) => { if (x < 2 || y < 2 || x > F.W - 2 || y > F.H - 2) return true; const i = site.at(x, y);
      if (i < 0 || !site.open(i) && !(opts.toWater && G.water[i] && !G.hard[i]) || G.wet[i] || P.occ[i] === V.RESERVED || opts.maxSlope !== undefined && site.slope[i] >= opts.maxSlope) return true;
      if (opts.toWater && !V.waterClear(F, from, [x, y], true, .6)) return true;
      return ways.some(([a, b, hw]) => GM.ptSeg(x, y, a[0], a[1], b[0], b[1]).d < hw) || lots.some(h => GM.pip(x, y, h.ring) && GM.distPoly(x, y, h.ring) > .05); };
    // Two metres a step, the last refined to one: every obstacle (a way's corridor, a lot, a raster cell) is thicker than that.
    const free = (r, t, from) => !blocked(r.o[0] + r.n[0] * t, r.o[1] + r.n[1] * t, [r.o[0] + r.n[0] * from, r.o[1] + r.n[1] * from]);
    for (const r of rays) { const most = r.d ?? d; let t = 0; while (t + 2 <= most && free(r, t + 2, t)) t += 2; if (t + 1 <= most && free(r, t + 1, t)) t += 1; r.len = t; }
    // A short ray shortens its neighbours by no more than a few metres a step, so the rear is cut cleanly, not in spikes.
    for (let pass = 0; pass < 2; pass++) for (let k = 0; k <= count; k++) rays[k].len = Math.min(rays[k].len, (rays[k - 1]?.len ?? Infinity) + 5, (rays[k + 1]?.len ?? Infinity) + 5);
    // On the inside of a bend the rays converge: each stops short of where it would cross its neighbour.
    for (let pass = 0; pass < 2; pass++) for (let k = 0; k < count; k++) { const a = rays[k], b = rays[k + 1], h = GM.segInt(a.o[0], a.o[1], a.o[0] + a.n[0] * a.len, a.o[1] + a.n[1] * a.len, b.o[0], b.o[1], b.o[0] + b.n[0] * b.len, b.o[1] + b.n[1] * b.len);
      if (h) { a.len *= h.t * .85; b.len *= h.u * .85; } }
    const sides = Math.min(rays[0].len, rays[count].len), mean = rays.reduce((s, r) => s + r.len, 0) / rays.length, aim = d;
    if (sides < (opts.least ?? Math.max(14, aim * .4)) || mean < (opts.meanLeast ?? aim * .5)) return null;
    const front = GM.simplify(rays.map(r => r.o), opts.marks ? .02 : .25), rear = GM.simplify(rays.map(r => [r.o[0] + r.n[0] * r.len, r.o[1] + r.n[1] * r.len]).reverse(), 1.5);
    const ring = [...front, ...rear];
    return V.simpleRing(ring) && Math.abs(GM.area(ring)) >= 160 ? { ring, frontage: front.length, depth: Math.max(...rays.map(r => r.len)) } : null;
  }
  // The cells a lot takes, or null on physical exclusions, another holding,
  // a route/reservation or outside the frame. Semantic slopes guide adaptation;
  // they must not erase otherwise buildable upland. `toWater` is landing-only
  // (the ring is still tested exactly against the actual water).
  function lotCells(P, ring, opts = {}) {
    const { site } = P, F = site.F;
    if (!V.simpleRing(ring) || ring.some(([x, y]) => x < 2 || y < 2 || x > F.W - 2 || y > F.H - 2)) return null;
    const box = [Math.min(...ring.map(p => p[0])), Math.min(...ring.map(p => p[1])), Math.max(...ring.map(p => p[0])), Math.max(...ring.map(p => p[1]))];
    for (const h of P.holdings) { const b = h.box; if (b[0] >= box[2] || box[0] >= b[2] || b[1] >= box[3] || box[1] >= b[3]) continue; if (V.ringsOverlap(ring, h.ring)) return null; }
    // Exactly on dry ground: no edge comes within 30 cm of a watercourse's bank or standing water.
    for (let k = 0; k < ring.length; k++) if (!V.waterClear(F, ring[k], ring[(k + 1) % ring.length], true, .3)) return null;
    // Exactly clear of every way by its half-width and a metre, finer than the raster's corridors.
    for (const r of P.routes) { const hw = V.halfWidth(r) + 1;
      for (let k = 0; k + 1 < r.points.length; k++) { const a = r.points[k], b = r.points[k + 1];
        if (Math.max(a[0], b[0]) + hw < box[0] || Math.min(a[0], b[0]) - hw > box[2] || Math.max(a[1], b[1]) + hw < box[1] || Math.min(a[1], b[1]) - hw > box[3]) continue;
        if (!V.segmentClear(a, b, ring, hw)) return null; } }
    const cells = []; let bad = 0;
    V.cellsInPolygon(site.G, [ring], i => { cells.push(i); if (!site.open(i) && !(opts.toWater && site.G.water[i] && !site.G.hard[i]) || P.occ[i] !== 0 || site.G.wet[i]) bad++; });
    return !bad && cells.length >= Math.abs(GM.area(ring)) / (site.c * site.c) * .6 ? cells : null;
  }
  // `lot` is { ring, frontage, depth }: the polygon, how many of its first corners are its street edge, and its deepest side.
  function take(P, kind, lot, cells, extra) {
    const k = P.holdings.length, ring = lot.ring; for (const i of cells) P.occ[i] = k + 1;
    if (P.router) P.router.stale = true;
    const box = [Math.min(...ring.map(p => p[0])), Math.min(...ring.map(p => p[1])), Math.max(...ring.map(p => p[0])), Math.max(...ring.map(p => p[1]))];
    const h = { kind, ring, frontage: lot.frontage, depth: lot.depth, box, households: V.HOUSEHOLDS[kind] ?? 1, cluster: 'nucleus', ...extra }; P.holdings.push(h); return h;
  }
  V.lotRing = lotRing; V.lotCells = lotCells; V.takeLot = take;

  // Where a special holding may stand: an inn on a through road (or any road of a trading village), a manor a little
  // way from the core, a guest house near its precinct's gate; others anywhere their turn comes.
  V.sited = function (P, kind, f, near, p) {
    if (kind === 'inn') return f.route.class === 'road' && (f.route.roadClass !== 'trail' || P.composition?.livelihood === 'trade') || !!f.market;
    if (kind === 'manor') return near > 45;
    if (kind === 'guesthouse') { const g = P.precinct && V.frontMid(P.precinct); return !g || Math.hypot(p[0] - g[0], p[1] - g[1]) < 160; }
    if (kind === 'storehouse' || kind === 'workshop') return f.route.class !== 'track';
    return true;
  };

  // Back lanes: behind each row of five or more crofts, a way along their ends that joins the
  // network near the core and runs on out into the fields: rear access and the way to the
  // strips. Lots face its outer side only if the village still needs ground (then it is a lane).
  V.planBackLanes = function (P, reachM) {
    const { site } = P, made = [];
    for (const f of [...P.fronts]) {
      if (f.route.class === 'lane' || f.route.class === 'track') continue;
      for (const side of f.sides) {
        const row = f.rows[side]; if (row.length < 5) continue;
        const lots = row.map(k => P.holdings[k]), s0 = Math.min(...lots.map(h => h.s)), last = lots.reduce((a, b) => a.s > b.s ? a : b), s1 = last.s + last.w;
        const off = f.hw + VERGE + Math.max(...lots.map(h => h.depth)) + 3.5;
        const steps = Math.max(1, Math.ceil((s1 - s0) / 10)), pts = [];
        for (let k = 0; k <= steps; k++) { const p = f.line.at(s0 + (s1 - s0) * k / steps); pts.push([p.x - p.ty * side * off, p.y + p.tx * side * off]); }
        // Keep the longest passable run that reaches the outer end.
        const ok = (p) => { const i = site.at(p[0], p[1]); return i >= 0 && !site.river[i] && site.open(i) && !site.G.wet[i] && (P.occ[i] === 0 || P.occ[i] === V.ROUTE); };
        let from = pts.length - 1; while (from > 0 && ok(pts[from - 1]) && ok(pts[from])) from--;
        const run = pts.slice(from); if (run.length < 2 || !ok(run[run.length - 1]) || V.line(run).length < 60) continue;
        if (!run.every(ok) || !run.every((p, k) => !k || V.holdingsNear(P.holdings, run[k - 1], p, 1).every(h => V.segmentClear(run[k - 1], p, h.ring, .5)))) continue;
        // The inner end joins the network near the core, or failing that the street beyond the row.
        const network = (j) => P.occ[P.router.cellAt(j)] === V.ROUTE, inner = P.router.route(run[0], network, { most: 160, toward: [P.core.x, P.core.y] });
        // An inner join that runs back along the lane's own row is no join: the street beyond the row is used instead.
        const R0 = V.line(run), alongside = inner && inner.points.some(p => Math.hypot(p[0] - run[0][0], p[1] - run[0][1]) > 10 && R0.nearest(p[0], p[1]).d < 6);
        let points = inner && !alongside && inner.points.length >= 2 ? [...V.snapEnd(inner.points, P.routes, false).reverse(), ...run.slice(1)] : null;
        if (!points) { const out = f.line.at(s1 + 4), last = run[run.length - 1], joint = [out.x, out.y]; if (!V.holdingsNear(P.holdings, last, joint, 1).every(h => V.segmentClear(last, joint, h.ring, .5))) continue; points = [...run, joint]; }
        // The direct outer join (and a snapped inner join) did not pass through
        // the router. Check its complete geometry against protected water.
        if (points.some((p, k) => k && !V.waterClear(site.F, points[k - 1], p, false, 0))) continue;
        if (V.runsAlong(points, 'lane', P.routes)) continue;
        const route = addRoute(P, { class: 'track', points, origin: 'local', backOf: f.route.seq });
        // On out into the land along the arm, as a field track of its own.
        const end = f.line.at(s1), target = [Math.max(15, Math.min(site.F.W - 15, run[run.length - 1][0] + end.tx * reachM * .7)), Math.max(15, Math.min(site.F.H - 15, run[run.length - 1][1] + end.ty * reachM * .7))];
        const ti = site.at(target[0], target[1]), onward = inner && !alongside && ti >= 0 && site.open(ti) && P.occ[ti] === 0 ? P.router.route(run[run.length - 1], target, { most: reachM * 3 }) : null;
        const field = onward && onward.points.length >= 2 && !V.runsAlong(onward.points, 'track', P.routes) ? addRoute(P, { class: 'track', points: onward.points, origin: 'local' }) : null;
        const front = addFront(P, route, run, [side], 6); front.reserve = true; made.push({ front, f, side, s1, route, field });
      }
    }
    return made;
  };

  // Field tracks: from the outer end of each back lane on into the land, and into every wide
  // angular gap between the village's arms, routed back to the network from the field edge.
  // `opts.cls` lays droves instead (out past the fields to the grazing), `opts.most` bounds how many.
  V.planTracks = function (P, reachM, lanes, opts = {}) {
    const { site, core } = P, F = site.F, clamp = (p) => [Math.max(15, Math.min(F.W - 15, p[0])), Math.max(15, Math.min(F.H - 15, p[1]))];
    const tracks = [], network = (j) => P.occ[P.router.cellAt(j)] === V.ROUTE;
    const open = (p) => { const i = site.at(p[0], p[1]); return i >= 0 && site.open(i) && P.occ[i] === 0 && !site.G.wet[i]; };
    for (const lane of lanes) { if (lane.route.class === 'track') tracks.push(lane.route); if (lane.field) tracks.push(lane.field); }
    const spokes = P.routes.filter(r => r.class !== 'track').map(r => { const L = V.line(r.points), q = L.nearest(core.x, core.y); if (q.d > 160) return null; const far = L.at(q.s + 150 <= L.length ? q.s + 150 : Math.max(0, q.s - 150)); return wrap(angle(far.x - core.x, far.y - core.y)); }).filter(a => a !== null);
    for (const t of tracks) { const p = t.points[t.points.length - 1]; spokes.push(wrap(angle(p[0] - core.x, p[1] - core.y))); }
    spokes.sort((a, b) => a - b);
    const gaps = [];
    for (let k = 0; k < spokes.length; k++) { const a = spokes[k], b = k + 1 < spokes.length ? spokes[k + 1] : spokes[0] + 2 * Math.PI, gap = b - a; if (gap >= 1.4) { const count = gap >= 2.8 ? 2 : 1; for (let m = 1; m <= count; m++) gaps.push(a + gap * m / (count + 1)); } }
    if (!spokes.length) gaps.push(0, 2.1, 4.2);
    // Droves go out through the widest gaps between the ways, however narrow those are.
    if (opts.most) { gaps.length = 0; const all = spokes.map((a, k) => { const b = k + 1 < spokes.length ? spokes[k + 1] : spokes[0] + 2 * Math.PI; return { mid: a + (b - a) / 2, gap: b - a }; }).sort((p, q) => q.gap - p.gap || p.mid - q.mid);
      for (const g of all.slice(0, opts.most)) gaps.push(g.mid); if (!spokes.length) gaps.push(0, 3.1); gaps.splice(opts.most); }
    for (const dir of gaps) {
      let made = null;
      for (const scale of [1, .8, .6]) { const t = clamp([core.x + Math.cos(dir) * reachM * scale, core.y + Math.sin(dir) * reachM * scale]); if (!open(t)) continue;
        made = P.router.route(t, network, { most: reachM * 3, toward: [core.x, core.y] }); if (made && made.points.length >= 2 && !V.runsAlong(made.points, opts.cls ?? 'track', P.routes)) break; made = null; }
      if (!made) continue;
      const pts = V.snapEnd(made.points.reverse(), P.routes, true); if (!V.fordableLine(F, pts)) continue;
      tracks.push(addRoute(P, { class: opts.cls ?? 'track', points: pts, origin: 'local' }));
    }
    return tracks;
  };

  // Outlying farmsteads: a few full holdings out along the tracks, in their own fields.
  V.planOutlying = function (P, tracks, from, count) {
    let placed = 0;
    for (const t of tracks) {
      if (placed >= count) break;
      const f = addFront(P, t, t.points, [-1, 1], 0), w = V.LOTS.outlying.w[0], d = V.LOTS.outlying.d;
      let done = false;
      for (let s = 20; s < f.line.length - w - 10 && !done; s += 12) {
        const p = f.line.at(s), r = Math.hypot(p.x - P.core.x, p.y - P.core.y); if (r < from || r > from + 340) continue;
        for (const side of [1, -1]) { const lot = lotRing(P, f, side, s, w, d), cells = lot && lotCells(P, lot.ring);
          if (cells) { take(P, 'farmstead', lot, cells, { front: f, side, s, w, cluster: 'outlying' }); f.rows[side].push(P.holdings.length - 1); placed++; done = true; break; } }
      }
    }
    return placed;
  };

  // A mill on the nearest usable bank of a watercourse within reach of the hub, with its own
  // lane. The watercourse is used as it is: no leat, channel or crossing is invented.
  V.planMill = function (P) {
    const { site, hub } = P, G = site.G, banks = [];
    for (let i = 0; i < site.n; i += 2) {
      const d = G.waterDist[i]; if (!(d >= 6 && d <= 16) || !site.open(i) || P.occ[i] !== 0 || G.wet[i]) continue;
      const r = Math.hypot(site.x(i) - hub[0], site.y(i) - hub[1]); if (r <= 450) banks.push({ i, r });
    }
    // The nearest usable bank first, then up to nine more at least 40 m apart.
    banks.sort((a, b) => a.r - b.r || a.i - b.i); const tried = [];
    for (const b of banks) {
      if (tried.length >= 10) break; const x = site.x(b.i), y = site.y(b.i); if (tried.some(([tx, ty]) => Math.hypot(tx - x, ty - y) < 40)) continue; tried.push([x, y]);
      const made = millAt(P, b.i); if (made) return made;
    }
    return null;
  };
  function millAt(P, best) {
    const { site, hub } = P, F = site.F, x = site.x(best), y = site.y(best); let q = null;
    F.channels.forEach(ch => { for (let k = 0; k + 1 < ch.length; k++) { const p = GM.ptSeg(x, y, ch[k].x, ch[k].y, ch[k + 1].x, ch[k + 1].y); if (!q || p.d < q.d) q = { ...p, hw: ch[k].hw }; } });
    if (!q || q.d < 1) return null;
    const nW = [(x - q.x) / q.d, (y - q.y) / q.d], tW = [-nW[1], nW[0]], w = V.LOTS.mill.w[0], d = V.LOTS.mill.d, base = [q.x + nW[0] * (q.hw + 3), q.y + nW[1] * (q.hw + 3)];
    // Corners: landward front start and end, then the bank. The mill stands at the water's edge.
    const ring = [[base[0] - tW[0] * w / 2 + nW[0] * d, base[1] - tW[1] * w / 2 + nW[1] * d], [base[0] + tW[0] * w / 2 + nW[0] * d, base[1] + tW[1] * w / 2 + nW[1] * d],
      [base[0] + tW[0] * w / 2, base[1] + tW[1] * w / 2], [base[0] - tW[0] * w / 2, base[1] - tW[1] * w / 2]];
    const cells = lotCells(P, ring); if (!cells) return null;
    const door = [(ring[0][0] + ring[1][0]) / 2 + nW[0] * 4, (ring[0][1] + ring[1][1]) / 2 + nW[1] * 4];
    const doorCell = site.at(door[0], door[1]); if (doorCell < 0 || P.occ[doorCell] > 0) return null;
    const lane = P.router.route(door, (j) => P.occ[P.router.cellAt(j)] === V.ROUTE, { most: 900, toward: hub });
    // The mill is not yet a holding the router avoids: its own lane must keep clear of it.
    const points = lane && lane.points.length >= 2 ? V.snapEnd(lane.points, P.routes, false) : null;
    if (!points || !points.every((p, k) => !k || V.segmentClear(points[k - 1], p, ring, .3)) || V.runsAlong(points, 'lane', P.routes)) return null;
    const route = addRoute(P, { class: 'lane', points, origin: 'local' });
    const f = addFront(P, route, route.points, [], 0);
    const h = take(P, 'mill', { ring, frontage: 2, depth: d }, cells, { front: f, side: 0, s: 0, w, cluster: 'nucleus' });
    P.mill = h; return h;
  }
})();
