/* eslint-disable */
// Village composition: how a request resolves (automatic forms), its demand, the planning site
// (raster helpers over the derived ground) and the bounded choice of a core among a few
// deterministic candidates. Draws only from the `compose` stream.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab, GM = C.geom;
  (V.initialisers = V.initialisers || {})['compose'] = initialise;

  // Every form and livelihood of the plan's vocabulary is composed. Automatic choices resolve to the agricultural
  // nucleated village, except that an automatic form follows a chosen livelihood's usual pattern: a fishing village
  // strung along its waterfront, a trading village along its through road, a forest village along its lane into the
  // woods, a pastoral settlement dispersed among its grazing. A locked choice is never changed; capability refuses
  // what the ground cannot hold. `notes` disclose what was resolved automatically.
  V.AUTOMATIC_FORM = { agriculture: 'clustered', fishing: 'linear', forestry: 'linear', mining: 'clustered', trade: 'linear', pastoral: 'dispersed', religious: 'clustered', mixed: 'clustered' };
  V.composition = function (profile, ground) {
    const livelihood = profile.livelihood ?? 'agriculture', notes = [];
    let form = profile.form;
    if (!form) {
      form = V.AUTOMATIC_FORM[livelihood];
      if (livelihood === 'trade' && !ground?.approaches?.roads) form = 'clustered';
      if (form !== 'clustered') notes.push(`Automatic form: ${form}, the usual pattern of a ${livelihood === 'pastoral' ? 'pastoral settlement' : livelihood + ' village'}.`);
    }
    return { ...V.PROFILE_DEFAULTS, ...profile, livelihood, form, supporting: profile.supporting ?? null, automatic: !profile.livelihood || !profile.form, notes, pending: [] };
  };

  // Mean premodern household. Population is relative demand, not a head count to house.
  V.HOUSEHOLD = 4.6;
  // Demand in holdings and the land a household asks for, in hectares (pragmatic
  // plausibility, not historic yields): a husbandman's share of the open fields, a
  // cottar's strips, meadow and common grazing per head.
  V.LAND = { farmstead: 11, cottage: 1.4, meadowHead: .12, commonHead: .3 };
  // The livelihood changes the share of farmsteads, the land asked for and the special holdings; a supporting activity
  // adds its own (agriculture more farms and fields, pastoral more grazing, religious a priory, trade an inn and crafts).
  V.demand = function (population, frame, composition = { livelihood: 'agriculture' }) {
    const P = population.value, households = Math.max(2, Math.round(P / V.HOUSEHOLD)), hamlet = P < V.POPULATION.hamlet;
    const roads = frame.roads.length, through = frame.roads.some(r => r.class !== 'trail'), L = V.LIVELIHOOD[composition.livelihood] ?? V.LIVELIHOOD.agriculture, sup = composition.supporting;
    const religious = composition.livelihood === 'religious', trade = composition.livelihood === 'trade', specials = [];
    if (religious && P >= 60) specials.push('precinct');
    // A religious house needs people to keep it. A smaller place has a chapel of its own instead.
    if (religious && P < 60 || sup === 'religious' && P < 120) specials.push('chapel');
    if (P >= 120 && !religious) specials.push('church');
    if (P >= 250 && !religious) specials.push('manor');
    if (P >= 120 && !religious) specials.push(sup === 'religious' ? 'precinct' : 'parsonage');
    if (households >= 14 || composition.livelihood === 'mining' && households >= 6) specials.push('smithy');
    if (P >= 200 && through || (trade || sup === 'trade') && roads && P >= 80) specials.push('inn');
    if (trade && roads) for (let k = 0; k < Math.min(2, Math.floor(households / 70)); k++) specials.push('inn');
    if (trade) for (let k = 0; k < Math.min(3, 1 + Math.floor(households / 90)); k++) specials.push('storehouse');
    if (trade || sup === 'trade') for (let k = 0; k < Math.min(trade ? 14 : 3, Math.round(households * (trade ? .1 : .04))); k++) specials.push('workshop');
    if (religious && P >= 150) specials.push('guesthouse');
    // A small place is mostly farms. The extra share falls away evenly between 100 and 400 people, so a village that grows
    // never loses farms at a threshold.
    const small = 1 + .7 * Math.max(0, Math.min(1, (400 - P) / 300));
    const share = Math.min(.75, Math.max(L.farm, Math.min(.68, L.farm * small)) + (sup === 'agriculture' ? .1 : 0));
    const farmsteads = Math.max(1, Math.round(households * share)), more = (k) => sup === 'agriculture' && k === 'arable' ? 1.3 : sup === 'pastoral' && k !== 'arable' ? 1.6 : 1;
    const arable = (farmsteads * V.LAND.farmstead + Math.max(0, households - farmsteads) * V.LAND.cottage) * L.arable * more('arable');
    // The nucleus's own ground: tofts and crofts, a little more for a farmstead, and a reach for its streets.
    const density = {open:1.28,balanced:1,compact:.76}[composition.compactness??'balanced'], history={young:1.12,established:1,old:.86}[composition.age??'established'];
    const groundHa = (farmsteads * .3 + Math.max(0, households - farmsteads) * .11 + specials.length * .15)*density*history, coreRadius = Math.sqrt(groundHa * 1e4 / Math.PI);
    return { population: P, households, farmsteads, specials, roads, hamlet, groundHa, coreRadius, arableHa: arable, meadowHa: P * V.LAND.meadowHead * L.meadow * more('meadow'), commonHa: P * V.LAND.commonHead * L.common * more('common'),
      // How far the street frontage of the nucleus may run from its core, in metres.
      reach: Math.min(1500, 70 + 7.5 * households)*Math.sqrt(density*history) };
  };

  // The planning site: the derived ground raster plus the queries every later phase uses.
  // Nothing here is stored; the frame's vector geometry stays the only physical authority.
  V.site = function (F, G) {
    const S = C.SAGA_SLOPE, { nx, ny, c, n } = G, slope = new Float32Array(n), river = new Uint8Array(n);
    let drySlope=0,dryCount=0;
    for (let i = 0; i < n; i++) {slope[i] = G.slopeN[i] * S.steep;if(G.buildable[i]){drySlope+=slope[i];dryCount++;}}
    // Inherited Region water: a route of this village may never cross it except where an
    // inherited road already does. A local stream may be forded.
    F.channels.forEach((r, j) => {
      if (!F.watercourses[j].inherited) return;
      for (let k = 0; k + 1 < r.length; k++) { const a = r[k], b = r[k + 1], reach = Math.max(a.hw, b.hw) + c;
        V.cellsNearSegment(G, a.x, a.y, b.x, b.y, reach, (i, d, t) => { if (d <= a.hw + (b.hw - a.hw) * t + c * .75) river[i] = 1; }); }
    });
    for (let i = 0; i < n; i++) if (G.standing[i]) river[i] = 1;
    const site = { F, G, nx, ny, c, n, slope, river, S, reliefStrength:C.reliefStrength(drySlope/Math.max(1,dryCount)) };
    site.at = (x, y) => G.idx(x, y);
    site.x = (i) => G.cx(i); site.y = (i) => G.cy(i);
    // Physical exclusions own buildability. Saga's semantic hillside slope is
    // development friction, not another cliff mask (the inherited ice/cliff
    // exclusions are already in G.buildable). Contour-aware layout uses it below.
    site.open = (i) => i >= 0 && G.buildable[i] === 1;
    // Unit gradient of the inherited relief at a cell (downhill), or [0,0] on level ground.
    site.fall = (i) => {
      const x = i % nx, y = Math.floor(i / nx), e = (xx, yy) => G.elev[Math.max(0, Math.min(ny - 1, yy)) * nx + Math.max(0, Math.min(nx - 1, xx))];
      const gx = e(x + 1, y) - e(x - 1, y), gy = e(x, y + 1) - e(x, y - 1), m = Math.hypot(gx, gy);
      return m > 1e-12 ? [-gx / m, -gy / m] : [0, 0];
    };
    return site;
  };

  V.convexOverlap = function (A, B) {
    let least = Infinity;
    for (const poly of [A, B]) for (let k = 0; k < poly.length; k++) {
      const p = poly[k], q = poly[(k + 1) % poly.length], len = Math.hypot(q[0] - p[0], q[1] - p[1]); if (len < 1e-9) continue;
      const nx = -(q[1] - p[1]) / len, ny = (q[0] - p[0]) / len, span = (P) => { let lo = Infinity, hi = -Infinity; for (const v of P) { const d = v[0] * nx + v[1] * ny; if (d < lo) lo = d; if (d > hi) hi = d; } return [lo, hi]; };
      const [a0, a1] = span(A), [b0, b1] = span(B), depth = Math.min(a1, b1) - Math.max(a0, b0); if (depth <= 0) return 0; if (depth < least) least = depth;
    }
    return least;
  };
  // Whether two simple polygons overlap: a vertex of one more than `tol` metres inside the other, or two edges crossing
  // properly (at a real angle, away from their ends). Shared sides and touching corners are not overlap.
  V.ringsOverlap = function (A, B, tol = .005) {
    const deep = (p, r) => GM.pip(p[0], p[1], r) && GM.distPoly(p[0], p[1], r) > tol;
    if (A.some(p => deep(p, B)) || B.some(p => deep(p, A))) return true;
    // Coincident rings have no deep vertices or proper edge crossing, but occupy the
    // same ground. An interior point detects this without rejecting a shared side.
    if (deep(V.ringPoint(A),B) || deep(V.ringPoint(B),A)) return true;
    for (let k = 0; k < A.length; k++) { const a = A[k], b = A[(k + 1) % A.length], la = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let m = 0; m < B.length; m++) { const c = B[m], d = B[(m + 1) % B.length], h = GM.segInt(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]); if (!h) continue;
        const lc = Math.hypot(d[0] - c[0], d[1] - c[1]), sin = Math.abs((b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0])) / (la * lc || 1);
        if (sin > .01 && h.t * la > tol && (1 - h.t) * la > tol && h.u * lc > tol && (1 - h.u) * lc > tol) return true; } }
    return false;
  };
  // A simple polygon: at least three distinct corners, no two edges meeting except neighbours at their shared corner, an area.
  V.simpleRing = function (r) {
    const n = r.length; if (n < 3 || Math.abs(GM.area(r)) < 1) return false;
    for (let k = 0; k < n; k++) { const a = r[k], b = r[(k + 1) % n]; if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-3) return false;
      for (let m = k + 1; m < n; m++) { if (m === k + 1 || k === 0 && m === n - 1) continue; const c = r[m], d = r[(m + 1) % n];
        if (GM.segInt(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])) return false; } }
    return true;
  };
  // A point well inside a polygon: its centroid where that lies at least 3 m in, else the deepest of a few candidates
  // (halfway from the centroid to each corner, and in from each edge's middle).
  V.ringPoint = function (r) {
    const c = GM.centroid(r), depth = (p) => GM.pip(p[0], p[1], r) ? GM.distPoly(p[0], p[1], r) : -1;
    if (depth(c) > 3) return c;
    let best = c, most = depth(c);
    for (let k = 0; k < r.length; k++) { const a = r[k], b = r[(k + 1) % r.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]), cands = [[(c[0] + a[0]) / 2, (c[1] + a[1]) / 2]];
      if (len >= 2) for (const s of [1, -1]) for (const d of [8, 4, 1.5]) cands.push([(a[0] + b[0]) / 2 - (b[1] - a[1]) / len * d * s, (a[1] + b[1]) / 2 + (b[0] - a[0]) / len * d * s]);
      for (const p of cands) { const e = depth(p); if (e > most + 1e-9) { most = e; best = p; } } }
    return best;
  };
  // A holding's street edge: the first `frontage` corners of its ring, and the point at its middle.
  V.frontLine = (h) => h.ring.slice(0, h.frontage);
  V.frontMid = (h) => { const L = V.line(V.frontLine(h)), p = L.at(L.length / 2); return [p.x, p.y]; };
  // Whether segment AB stays clear of a polygon by at least `d` metres: exact geometry, finer than the planning raster.
  V.segmentClear = function (a, b, ring, d) {
    // Boxes farther apart than `d` need no edge tests; most calls end here.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of ring) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    const m = Math.max(0, d) + 1e-6; if (Math.max(a[0], b[0]) < x0 - m || Math.min(a[0], b[0]) > x1 + m || Math.max(a[1], b[1]) < y0 - m || Math.min(a[1], b[1]) > y1 + m) return true;
    if (GM.pip(a[0], a[1], ring) || GM.pip(b[0], b[1], ring)) return false;
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k], q = ring[(k + 1) % ring.length];
      if (GM.segInt(a[0], a[1], b[0], b[1], p[0], p[1], q[0], q[1])) return false;
      if (d > 0 && (GM.ptSeg(p[0], p[1], a[0], a[1], b[0], b[1]).d < d || GM.ptSeg(a[0], a[1], p[0], p[1], q[0], q[1]).d < d || GM.ptSeg(b[0], b[1], p[0], p[1], q[0], q[1]).d < d)) return false;
    }
    return true;
  };
  // Whether segment AB keeps clear of water by `margin` metres, exactly: watercourse banks (centre-line
  // distance against half-width) and standing water (inside a lake, or off the land). `local` false
  // leaves local streams out, which a village way may ford.
  V.waterClear = function (F, a, b, local = true, margin = .5) {
    const segDist = (p, q, r, s) => GM.segInt(p[0], p[1], q[0], q[1], r[0], r[1], s[0], s[1]) ? 0 : Math.min(GM.ptSeg(p[0], p[1], r[0], r[1], s[0], s[1]).d, GM.ptSeg(q[0], q[1], r[0], r[1], s[0], s[1]).d, GM.ptSeg(r[0], r[1], p[0], p[1], q[0], q[1]).d, GM.ptSeg(s[0], s[1], p[0], p[1], q[0], q[1]).d);
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    for (const [j, ch] of F.channels.entries()) { if (!local && !F.watercourses[j].inherited) continue;
      for (let k = 0; k + 1 < ch.length; k++) { const p = ch[k], q = ch[k + 1], hw = Math.max(p.hw, q.hw) + margin;
        if (Math.max(p.x, q.x) + hw < x0 || Math.min(p.x, q.x) - hw > x1 || Math.max(p.y, q.y) + hw < y0 || Math.min(p.y, q.y) - hw > y1) continue;
        if (segDist(a, b, [p.x, p.y], [q.x, q.y]) < hw) return false; } }
    if (F.standing) {
      for (const lake of F.standing.lakes) for (const ring of [lake.outer]) if (!V.segmentClear(a, b, ring, margin)) return false;
      const onLand = (p) => F.standing.land.some(l => GM.pip(p[0], p[1], l.outer) && !l.holes.some(h => GM.pip(p[0], p[1], h)));
      if (!onLand(a) || !onLand(b)) return false;
      for (const l of F.standing.land) for (const ring of [l.outer, ...l.holes]) for (let k = 0; k < ring.length; k++) { const p = ring[k], q = ring[(k + 1) % ring.length];
        if (Math.min(p[0], q[0]) > x1 + 1 || Math.max(p[0], q[0]) < x0 - 1 || Math.min(p[1], q[1]) > y1 + 1 || Math.max(p[1], q[1]) < y0 - 1) continue;
        // Frame-edge sides of the land are no shore.
        if (Math.abs(p[0] - q[0]) < 1e-6 && (p[0] < 1 || p[0] > F.W - 1) || Math.abs(p[1] - q[1]) < 1e-6 && (p[1] < 1 || p[1] > F.H - 1)) continue;
        if (GM.segInt(a[0], a[1], b[0], b[1], p[0], p[1], q[0], q[1])) return false; }
    }
    return true;
  };
  // Holdings near a segment, by their boxes (each holding keeps `box`).
  V.holdingsNear = (holdings, a, b, pad) => holdings.filter(h => h.box[0] <= Math.max(a[0], b[0]) + pad && h.box[2] >= Math.min(a[0], b[0]) - pad && h.box[1] <= Math.max(a[1], b[1]) + pad && h.box[3] >= Math.min(a[1], b[1]) - pad);
  // Every raster cell whose centre lies within `reach` of segment AB: cb(index, distance, t).
  V.cellsNearSegment = function (G, ax, ay, bx, by, reach, cb) {
    const { c, nx, ny } = G;
    for (let y = Math.max(0, Math.floor((Math.min(ay, by) - reach) / c)); y <= Math.min(ny - 1, Math.floor((Math.max(ay, by) + reach) / c)); y++)
      for (let x = Math.max(0, Math.floor((Math.min(ax, bx) - reach) / c)); x <= Math.min(nx - 1, Math.floor((Math.max(ax, bx) + reach) / c)); x++) {
        const i = y * nx + x, hit = GM.ptSeg(G.cx(i), G.cy(i), ax, ay, bx, by);
        if (hit.d <= reach) cb(i, hit.d, hit.t);
      }
  };
  // Every cell whose centre lies inside a polygon (even-odd over its rings): cb(index).
  V.cellsInPolygon = function (G, rings, cb) {
    const { c, nx, ny } = G, ys = rings[0].map(q => q[1]);
    for (let y = Math.max(0, Math.floor(Math.min(...ys) / c)); y <= Math.min(ny - 1, Math.floor(Math.max(...ys) / c)); y++) {
      const py = (y + .5) * c, xs = [];
      for (const r of rings) for (let k = 0, m = r.length - 1; k < r.length; m = k++) { const [ax, ay] = r[m], [bx, by] = r[k]; if ((ay > py) !== (by > py)) xs.push(ax + (py - ay) * (bx - ax) / (by - ay)); }
      xs.sort((a, b) => a - b);
      for (let s = 0; s + 1 < xs.length; s += 2) for (let x = Math.max(0, Math.ceil(xs[s] / c - .5)); x < nx && (x + .5) * c < xs[s + 1]; x++) cb(y * nx + x);
    }
  };

  // Score of a core site: open, gently sloping ground around it, near the Village point and
  // its approaches, dry but within reach of water. Sampled on a 10 m lattice within 160 m.
  V.coreScore = (site, x, y) => coreScore(site, x, y, site.F);
  function coreScore(site, x, y, F) {
    let open = 0, total = 0, slope = 0, wet = 0;
    for (let dy = -160; dy <= 160; dy += 10) for (let dx = -160; dx <= 160; dx += 10) {
      if (dx * dx + dy * dy > 160 * 160) continue;
      const i = site.at(x + dx, y + dy); total++;
      if (i < 0) continue;
      if (site.open(i)) { open++; slope += Math.min(site.S.sheer, site.slope[i]); }
      if (site.G.wet[i] || site.G.water[i]) wet++;
    }
    const at = site.at(x, y), own = at >= 0 && site.open(at);
    let road = Infinity;
    for (const r of F.roads) for (let k = 0; k + 1 < r.points.length; k++) road = Math.min(road, GM.ptSeg(x, y, ...r.points[k], ...r.points[k + 1]).d);
    const water = at >= 0 ? site.G.waterDist[at] : Infinity, away = Math.hypot(x - F.point[0], y - F.point[1]);
    return (own ? 1 : -3) + 3 * open / total - .5 * slope / Math.max(1, open) - 2 * wet / total - .006 * away
      + (road < 25 ? .6 : road < 60 ? .3 : 0) + (water > 60 && water < 300 ? .25 : water < 30 ? -1 : 0);
  }
  // The core: the best of seventeen deterministic candidates around the Village point (the
  // point itself, eight directions at 50 m and at 120 m). The point is never moved: the core is
  // where the nucleus is laid out near it. Every candidate and its score is kept for review.
  // A fishing village's core is drawn toward its landing (five more candidates just inland of it); a forest village's
  // toward the woods' edge.
  V.chooseCore = function (site, opts = {}) {
    const F = site.F, [px, py] = F.point, candidates = [{ x: px, y: py }], L = opts.landing;
    for (const r of [50, 120]) for (let k = 0; k < 8; k++) candidates.push({ x: px + r * Math.cos(k * Math.PI / 4), y: py + r * Math.sin(k * Math.PI / 4) });
    if (L) for (const [b, t] of [[45, 0], [70, 0], [70, 60], [70, -60], [110, 0]]) candidates.push({ x: L.x - L.w[0] * b - L.w[1] * t, y: L.y - L.w[1] * b + L.w[0] * t });
    const woods = (x, y) => { let n = 0; for (let k = 0; k < 8; k++) for (const r of [80, 140, 200]) { const i = site.at(x + r * Math.cos(k * Math.PI / 4), y + r * Math.sin(k * Math.PI / 4)); if (i >= 0 && site.G.cover[i] === 1) n++; } return n / 24; };
    const bonus = (x, y) => (L ? -.006 * Math.hypot(x - L.x, y - L.y) : 0) + (opts.forest ? .8 * Math.min(.5, woods(x, y)) : 0);
    const scored = candidates.filter(p => p.x > 40 && p.y > 40 && p.x < F.W - 40 && p.y < F.H - 40).map(p => ({ x: p.x, y: p.y, score: coreScore(site, p.x, p.y, F) + bonus(p.x, p.y) }));
    if (!scored.length) return null;
    let best = scored.reduce((a, b) => b.score > a.score + 1e-9 ? b : a);
    // A single dry cell on a sheer ridge is not room for a neighbourhood. Only
    // constrained nuclei broaden the bounded search to nearby usable benches;
    // the Region point, inherited relief and road spans remain untouched.
    const room=p=>{let n=0,usable=0;for(let y=-25;y<=25;y+=5)for(let x=-25;x<=25;x+=5){if(x*x+y*y>625)continue;n++;const i=site.at(p.x+x,p.y+y);if(i>=0&&site.open(i)&&!site.G.wet[i])usable++;}return usable/n;};
    if(room(best)<.65){
      const extra=[];
      for(const r of [200,300,420])for(let k=0;k<16;k++){const x=px+r*Math.cos(k*Math.PI/8),y=py+r*Math.sin(k*Math.PI/8);if(x>45&&y>45&&x<F.W-45&&y<F.H-45)extra.push({x,y,score:coreScore(site,x,y,F)+bonus(x,y)});}
      for(let dy=-300;dy<=300;dy+=50)for(let dx=-300;dx<=300;dx+=50){if(dx*dx+dy*dy>360*360)continue;const x=px+dx,y=py+dy;if(x>45&&y>45&&x<F.W-45&&y<F.H-45)extra.push({x,y,score:coreScore(site,x,y,F)+bonus(x,y)});}
      scored.push(...extra);
      const lines=F.roads.map(r=>V.line(r.points)),nearRoad=p=>Math.max(0,1-Math.min(35,...lines.map(L=>L.nearest(p.x,p.y).d))/35);
      best=scored.map(p=>({...p,merit:p.score+room(p)*8-nearRoad(p)*2})).reduce((a,b)=>b.merit>a.merit+1e-9?b:a);
    }
    return { x: best.x, y: best.y, score: best.score, candidates: scored.map(p => ({ x: p.x, y: p.y, score: p.score })) };
  };
})();
