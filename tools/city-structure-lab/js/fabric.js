/* eslint-disable */
// Saga City Structure Lab: buildings and detailed urban morphology.
// A pure, deterministic derivation from an accepted structure: parcels front the
// actual streets of each block, buildings stand on parcels by neighbourhood
// character, district role, development history and Profile, and yards, gardens,
// trees, market stalls and carts follow from the same ground. Nothing here changes
// streets, blocks, reservations or statistics; it is not part of `L.generate`.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['fabric'] = initialise;

  // Building functions follow Saga's CITY_BUILDING_FUNCTIONS order; outbuildings are ancillary.
  const FN = { residential: 0, workshop: 1, shop: 2, market: 3, warehouse: 4, inn: 5, civic: 6, religious: 7, military: 8, outbuilding: 9 };
  const FUNCTIONS = ['residential', 'workshop', 'shop', 'market', 'warehouse', 'inn', 'civic', 'religious', 'military'];
  // Roof coverings. Roof shapes: 0 gable along the part's long axis, 1 hipped, 2 pyramid.
  const MATERIALS = ['terracotta', 'ochre', 'brown', 'slate', 'blue', 'thatch', 'tile'];
  const M = { terracotta: 0, ochre: 1, brown: 2, slate: 3, blue: 4, thatch: 5, tile: 6 };
  const YARD = { court: 0, garden: 1, open: 2, beds: 3, earth: 4 };
  const GROUND = { court: 0, garden: 1, green: 2, yard: 3, earth: 4, scrub: 5, spoil: 6, quarry: 7 };
  // Small works at a terminal site: log stacks, cut stone and saw pits (rectangles), and charcoal clamps (discs).
  const WORK = { log: 0, stone: 1, sawpit: 2 };
  // Close-up detail (presentation geometry, each from its own stream): goods in working yards, a step before a door, a gate to a
  // yard, rocks and tufts in rough grass and a crane on a quay where boats are worked. Rectangles; a barrel's are its radius.
  const PROP = { crate: 0, barrel: 1, sacks: 2, woodpile: 3, barrow: 4, step: 5, gate: 6, rock: 7, tuft: 8, crane: 9 };
  const LANDMARK_KINDS = ['market', 'hall', 'temple', 'monastery', 'stronghold', 'barracks', 'dock'];
  // Footprint sizes in metres for significant structures: along and across.
  const LANDMARK_SIZE = { market: [44, 16], hall: [46, 34], temple: [60, 38], monastery: [76, 60], stronghold: [70, 60], barracks: [70, 44], dock: [80, 44] };
  // Parts on a frame from -1 to 1 along the structure and across it, with roof and role.
  const LANDMARK_PARTS = {
    market: [[-1, -1, 1, 1, 1]],
    hall: [[-1, .5, 1, 1, 0], [-1, -1, 1, -.5, 0], [-1, -.5, -.6, .5, 0], [.6, -.5, 1, .5, 0]],
    temple: [[-.7, -.36, .62, .36, 0], [-1, -.44, -.7, .44, 2], [.08, .36, .4, 1, 0], [.08, -1, .4, -.36, 0], [.62, -.26, .9, .26, 1]],
    monastery: [[-1, .5, .8, 1, 0], [-1, -.6, -.72, .5, 0], [-1, -.88, .1, -.6, 0], [-.18, -.6, .1, .5, 0], [.45, -.88, 1, -.2, 1]],
    stronghold: [[.1, -.42, .68, .42, 2], [-.8, .9, .8, 1, 0], [-.8, -1, .8, -.9, 0], [-1, -.74, -.93, .74, 0], [.93, -.74, 1, .74, 0], [-1, .74, -.8, 1, 2], [.8, .74, 1, 1, 2], [-1, -1, -.8, -.74, 2], [.8, -1, 1, -.74, 2]],
    barracks: [[-1, .52, 1, 1, 0], [-1, -.24, 1, .24, 0], [-1, -1, 1, -.52, 0]],
    dock: [[-1, .14, -.4, 1, 0], [-.3, .14, .3, 1, 0], [.4, .14, 1, 1, 0], [-1, -1, -.4, -.14, 0], [-.3, -1, .3, -.14, 0], [.4, -1, 1, -.14, 0]],
  };
  const LANDMARK_FN = { market: FN.market, hall: FN.civic, temple: FN.religious, monastery: FN.religious, stronghold: FN.military, barracks: FN.military, dock: FN.warehouse };
  // Ground widths of public ways, metres: a block stands back half of each.
  // Index 4 is a wall course: its clearance, never a surface (see `WALL_CLEAR`).
  const WAY = [0, 4, 6.5, 10, 15];
  const WALL_CLEAR = 7.5;
  // Light falls from the north-west of the sheet (canvas y runs down).
  const LIGHT = [-Math.SQRT1_2, -Math.SQRT1_2];
  L.FABRIC = { FN, FUNCTIONS, MATERIALS, YARD, GROUND, WORK, PROP, LANDMARK_KINDS, WAY, WALL_CLEAR, LIGHT, VERSION: 1 };

  // ---------------------------------------------------------------- helpers
  const mix = (h, v) => { h = Math.imul(h ^ (v | 0), 0x9e3779b1); return (h ^ (h >>> 15)) >>> 0; };
  const seedOf = (seed, x, y, salt) => mix(mix(mix(seed >>> 0, Math.round(x * 2)), Math.round(y * 2)), salt);
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const area = (r) => { let s = 0; for (let i = 0, n = r.length; i < n; i++) { const a = r[i], b = r[(i + 1) % n]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
  const pip = (r, x, y) => { let c = false; for (let i = 0, n = r.length, j = n - 1; i < n; j = i++) { const a = r[i], b = r[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const centroid = (r) => { let x = 0, y = 0, s = 0; for (let i = 0, n = r.length; i < n; i++) { const a = r[i], b = r[(i + 1) % n], w = a[0] * b[1] - b[0] * a[1]; x += (a[0] + b[0]) * w; y += (a[1] + b[1]) * w; s += w; } return Math.abs(s) < 1e-9 ? [r[0][0], r[0][1]] : [x / (3 * s), y / (3 * s)]; };
  const pick = (rnd, weights) => { let t = 0; for (const w of weights) t += w; let v = rnd() * t; for (let i = 0; i < weights.length; i++) { v -= weights[i]; if (v < 0) return i; } return weights.length - 1; };

  // An oriented rectangle: centre, unit axis u (v is its left normal), half extents.
  const rect = (cx, cy, ux, uy, hu, hv) => ({ cx, cy, ux, uy, hu, hv, r: Math.hypot(hu, hv) });
  // From a front corner `a`, along unit `u`, inward unit `n`, width w and depth d.
  const fromFront = (ax, ay, ux, uy, nx, ny, w, d) => { const R = rect(ax + ux * w / 2 + nx * d / 2, ay + uy * w / 2 + ny * d / 2, ux, uy, w / 2, d / 2); R.nx = nx; R.ny = ny; return R; };
  const corners = (R) => { const vx = R.nx ?? -R.uy, vy = R.ny ?? R.ux, a = R.ux * R.hu, b = R.uy * R.hu, c = vx * R.hv, d = vy * R.hv;
    return [[R.cx - a - c, R.cy - b - d], [R.cx + a - c, R.cy + b - d], [R.cx + a + c, R.cy + b + d], [R.cx - a + c, R.cy - b + d]]; };
  // Separating axes for two oriented rectangles; touching within `eps` is not overlap.
  const overlap = (A, B, eps) => {
    const dx = B.cx - A.cx, dy = B.cy - A.cy;
    if (dx * dx + dy * dy > (A.r + B.r) * (A.r + B.r)) return false;
    const ax = [[A.ux, A.uy], [-A.uy, A.ux], [B.ux, B.uy], [-B.uy, B.ux]];
    for (const [px, py] of ax) {
      const ra = A.hu * Math.abs(A.ux * px + A.uy * py) + A.hv * Math.abs(-A.uy * px + A.ux * py);
      const rb = B.hu * Math.abs(B.ux * px + B.uy * py) + B.hv * Math.abs(-B.uy * px + B.ux * py);
      if (Math.abs(dx * px + dy * py) >= ra + rb - eps) return false;
    }
    return true;
  };
  // Distance from segment AB to an oriented rectangle (0 when they meet).
  const segRect = (ax, ay, bx, by, R) => {
    const vx = -R.uy, vy = R.ux, toL = (x, y) => [(x - R.cx) * R.ux + (y - R.cy) * R.uy, (x - R.cx) * vx + (y - R.cy) * vy];
    const [pu, pv] = toL(ax, ay), [qu, qv] = toL(bx, by), hu = R.hu, hv = R.hv;
    // Liang-Barsky against the box.
    let t0 = 0, t1 = 1; const du = qu - pu, dv = qv - pv, clip = (p, q) => { if (Math.abs(p) < 1e-12) return q >= 0; const t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } return true; };
    if (clip(-du, pu + hu) && clip(du, hu - pu) && clip(-dv, pv + hv) && clip(dv, hv - pv) && t0 <= t1) return 0;
    const box = (u, v) => Math.hypot(Math.max(0, Math.abs(u) - hu), Math.max(0, Math.abs(v) - hv));
    let d = Math.min(box(pu, pv), box(qu, qv));
    const l2 = du * du + dv * dv;
    for (const [cu, cv] of [[-hu, -hv], [hu, -hv], [hu, hv], [-hu, hv]]) { const t = l2 > 0 ? clamp(((cu - pu) * du + (cv - pv) * dv) / l2, 0, 1) : 0; d = Math.min(d, Math.hypot(pu + du * t - cu, pv + dv * t - cv)); }
    return d;
  };
  const inRect = (R, x, y, pad) => { const dx = x - R.cx, dy = y - R.cy; return Math.abs(dx * R.ux + dy * R.uy) <= R.hu + pad && Math.abs(-dx * R.uy + dy * R.ux) <= R.hv + pad; };
  // Long axis first, so a gable ridge runs along the longer side.
  const along = (R) => (R.hu >= R.hv ? R : rect(R.cx, R.cy, -R.uy, R.ux, R.hv, R.hu));

  /** A ring drawn in by a distance per side, each side moved inward and cut where it meets the next; null where
   * the move leaves no clean ring. The same construction Saga uses for drawn block ground. */
  L.fabricInset = function (ring, by) {
    const n = ring.length; if (n < 3) return null;
    let twice = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) { const a = ring[i], b = ring[(i + 1) % n]; twice += a[0] * b[1] - b[0] * a[1]; x0 = Math.min(x0, a[0]); x1 = Math.max(x1, a[0]); y0 = Math.min(y0, a[1]); y1 = Math.max(y1, a[1]); }
    if (Math.abs(twice) < 1e-9) return null;
    const turn = twice >= 0 ? 1 : -1; let lines = [];
    for (let i = 0; i < n; i++) { const a = ring[i], b = ring[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]), m = by[i] || 0; if (l < 1e-6) continue;
      const tx = (b[0] - a[0]) / l, ty = (b[1] - a[1]) / l; lines.push([a[0] - ty * turn * m, a[1] + tx * turn * m, tx, ty, b[0] - ty * turn * m, b[1] + tx * turn * m]); }
    const crosses = (a, b, c, d) => { const s = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]); return s(a, b, c) * s(a, b, d) < -1e-12 && s(c, d, a) * s(c, d, b) < -1e-12; };
    for (let pass = 0; pass < 6; pass++) {
      const m = lines.length, out = []; if (m < 3) return null;
      for (let i = 0; i < m; i++) { const p = lines[(i + m - 1) % m], q = lines[i], cr = p[2] * q[3] - p[3] * q[2];
        if (Math.abs(cr) < 1e-6) { if (p[2] * q[2] + p[3] * q[3] < 0) return null; out.push([p[4], p[5]]); continue; }
        const t = ((q[0] - p[0]) * q[3] - (q[1] - p[1]) * q[2]) / cr; out.push([p[0] + p[2] * t, p[1] + p[3] * t]); }
      const kept = lines.filter((line, i) => { const a = out[i], b = out[(i + 1) % m]; return (b[0] - a[0]) * line[2] + (b[1] - a[1]) * line[3] > 1e-6; });
      if (kept.length < m) { lines = kept; continue; }
      let inner = 0;
      for (let i = 0; i < m; i++) { const a = out[i], b = out[(i + 1) % m]; if (a[0] < x0 - 1e-6 || a[0] > x1 + 1e-6 || a[1] < y0 - 1e-6 || a[1] > y1 + 1e-6 || !pip(ring, a[0], a[1])) return null; inner += a[0] * b[1] - b[0] * a[1]; }
      for (let i = 0; i < m; i++) { const a = out[i], b = out[(i + 1) % m];
        if (!pip(ring, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) return null;
        for (let j = i + 2; j < m; j++) if (!(i === 0 && j === m - 1) && crosses(a, b, out[j], out[(j + 1) % m])) return null;
        for (let j = 0; j < n; j++) if (crosses(a, b, ring[j], ring[(j + 1) % n])) return null; }
      return inner * turn > 0 && Math.abs(inner) < Math.abs(twice) ? out : null;
    }
    return null;
  };

  /** Roof facets of one part: each facet's ring and its outward horizontal normal. Shared by every renderer. */
  L.roofFacets = function (cx, cy, ux, uy, hl, hw, roof, emit) {
    const vx = -uy, vy = ux, P = (a, b) => [cx + ux * a + vx * b, cy + uy * a + vy * b];
    if (roof === 0) {
      emit([P(-hl, -hw), P(hl, -hw), P(hl, 0), P(-hl, 0)], -vx, -vy);
      emit([P(-hl, 0), P(hl, 0), P(hl, hw), P(-hl, hw)], vx, vy);
      return;
    }
    const r = roof === 2 ? 0 : Math.max(0, hl - hw);
    emit([P(-hl, -hw), P(hl, -hw), P(r, 0), P(-r, 0)], -vx, -vy);
    emit([P(-r, 0), P(r, 0), P(hl, hw), P(-hl, hw)], vx, vy);
    emit([P(hl, -hw), P(hl, hw), P(r, 0)], ux, uy);
    emit([P(-hl, hw), P(-hl, -hw), P(-r, 0)], -ux, -uy);
  };
  /** 0 lit, 1 half-lit, 2 shaded, by a facet's outward normal against the light. */
  L.roofTone = (fx, fy) => { const t = fx * LIGHT[0] + fy * LIGHT[1]; return t > .3 ? 0 : t < -.3 ? 2 : 1; };
  /** Ridge and hip lines of one part, as segments [ax, ay, bx, by]. */
  L.roofLines = function (cx, cy, ux, uy, hl, hw, roof, emit) {
    const vx = -uy, vy = ux, P = (a, b) => [cx + ux * a + vx * b, cy + uy * a + vy * b];
    if (roof === 0) { const a = P(-hl, 0), b = P(hl, 0); emit(a[0], a[1], b[0], b[1]); return; }
    const r = roof === 2 ? 0 : Math.max(0, hl - hw), a = P(-r, 0), b = P(r, 0);
    if (r > 0) emit(a[0], a[1], b[0], b[1]);
    for (const [s, t, e] of [[-1, -1, a], [-1, 1, a], [1, -1, b], [1, 1, b]]) { const c = P(s * hl, t * hw); emit(e[0], e[1], c[0], c[1]); }
  };

  // ---------------------------------------------------------------- styles
  /** How a neighbourhood builds: plot width/depth, building depth, attachment, and the
   * likelihood of rear buildings, wings, courtyards, hipped roofs, gardens and vacant lots. */
  function styleOf(hood, P, rnd) {
    const s = { w: 7, depth: 18, fill: .75, bdepth: 10, attached: .85, front: 0, back: .25, wing: .2, court: .04, hip: .14, garden: .5, interior: .5, vacant: .025, storeys: 2, wide: .06, regular: false, jitter: .22, eaves: .55 };
    const set = (o) => Object.assign(s, o);
    switch (hood.character) {
      case 'organic': set({ w: 6.2, depth: 18, fill: .95, bdepth: 11, attached: .96, back: .45, garden: .28, interior: .25, storeys: 2.6, jitter: .3, eaves: .6 }); break;
      case 'roadside': set({ w: 7.6, depth: 32, fill: .92, bdepth: 9.5, attached: .7, back: .3, garden: .85, interior: .9, storeys: 1.7, jitter: .26, eaves: .55 }); break;
      case 'infill': set({ w: 7, depth: 20, fill: .85, bdepth: 10, attached: .88, back: .32, garden: .5, interior: .5, storeys: 2.1, eaves: .6 }); break;
      case 'planned': set({ w: 8.4, depth: 22, fill: .9, bdepth: 11, attached: .93, back: .18, garden: .62, interior: .7, storeys: 2.4, regular: true, wide: .03, jitter: .04 }); break;
      case 'waterfront': set({ w: 9.5, depth: 22, fill: .85, bdepth: 12, attached: .86, back: .35, garden: .2, interior: .2, storeys: 2.3, wide: .2, eaves: .7 }); break;
      case 'terrain': set({ w: 8, depth: 17, fill: .7, bdepth: 8.5, attached: .52, back: .14, garden: .72, interior: .8, storeys: 1.6, jitter: .3, eaves: .45 }); break;
    }
    if (hood.episode === 1) set({ storeys: s.storeys + .3, attached: Math.min(.98, s.attached + .04) });
    switch (hood.role) {
      case 'market': set({ w: s.w * .9, storeys: s.storeys + .4, garden: s.garden - .15, interior: s.interior - .15 }); break;
      case 'merchant': set({ w: s.w * 1.55, court: s.court + .28, hip: s.hip + .25, garden: s.garden + .2, interior: s.interior + .15, storeys: s.storeys + .3, attached: s.attached - .1, bdepth: s.bdepth * 1.15 }); break;
      case 'civic': set({ w: s.w * 1.35, court: s.court + .15, hip: s.hip + .3, storeys: s.storeys + .2 }); break;
      case 'temple': set({ garden: s.garden + .2, interior: s.interior + .2 }); break;
      case 'harbour': set({ w: s.w * 1.2, wide: s.wide + .15, garden: s.garden - .2, interior: s.interior - .2 }); break;
      case 'craft': set({ back: s.back + .3, w: s.w * 1.05, garden: s.garden - .12 }); break;
      case 'poor': set({ w: s.w * .76, depth: s.depth * .8, fill: .97, bdepth: s.bdepth * .76, attached: s.attached + .1, garden: s.garden - .22, interior: s.interior - .25, storeys: s.storeys - .5, back: s.back + .16, hip: s.hip - .1 }); break;
      case 'suburb': set({ w: s.w * 1.7, attached: .14, front: 3, garden: .95, interior: .95, storeys: 1.3, vacant: s.vacant + .02, bdepth: s.bdepth * .85, fill: .6 }); break;
      case 'citadel': case 'garrison': set({ w: s.w * 1.3, garden: s.garden - .3, interior: s.interior - .3 }); break;
    }
    // Profile: District Density, prosperity, wealth and Growth Pressure.
    if (P.density === 0) set({ w: s.w * 1.22, attached: s.attached - .25, garden: s.garden + .2, interior: s.interior + .2, vacant: s.vacant + .02, fill: s.fill - .2 });
    else if (P.density === 2) set({ w: s.w * .88, attached: s.attached + .07, depth: s.depth * 1.1, back: s.back + .14, garden: s.garden - .3, interior: s.interior - .38, fill: s.fill + .05 });
    set({ hip: s.hip + P.prosperity * .05, court: s.court + Math.max(0, P.prosperity - 1) * .03 + (hood.role === 'merchant' ? P.wealth * .05 : 0), vacant: s.vacant + [.045, .012, 0, -.015][P.pressure] });
    if (P.age >= 2 && !s.regular) s.jitter += .06;
    // Street regularity Regular (Profile): unsurveyed quarters keep their own plot sizes and building types, with evener
    // widths and a straighter street front. Surveyed quarters are regular already; other Cities are unchanged.
    const ordered = P.regular && !s.regular;
    if (ordered) set({ jitter: s.jitter * .4, wide: s.wide * .5 });
    // Prosperity is the neighbourhood's own district's. Poorer ground has bare yards and kitchen plots rather than
    // lawns, fewer trees, more lean-tos and a more ragged street front; only the well-off pave courts or keep lawns.
    const p = clamp(P.prosperity | 0, 0, 3);
    set({ garden: s.garden * [.32, .66, .95, 1.12][p], interior: s.interior * [.22, .55, .9, 1.1][p], back: s.back + [.16, .07, 0, 0][p], jitter: s.jitter + [.1, .05, .02, 0][p] * (s.regular ? .3 : 1),
      rag: (s.regular ? .1 : [.9, .6, .35, .18][p]) + (P.age >= 2 ? .15 : 0), lawn: [0, .04, .3, .55][p], paved: [0, .08, .5, .85][p], trees: [.25, .6, 1, 1.15][p], leanTo: [.45, .25, .08, .03][p], wealth: p });
    if (ordered) s.rag *= .45;
    // Beyond the walls: the poor suburb outside the gates, smaller and closer-built, whatever the City's wealth.
    if (hood.extramural) set({ w: s.w * .85, bdepth: s.bdepth * .85, storeys: s.storeys - .5, hip: s.hip - .1, court: 0, wing: s.wing * .5, back: s.back + .12, leanTo: s.leanTo + .15, attached: s.attached - .1 });
    s.attached = clamp(s.attached, .05, .99); s.garden = clamp(s.garden, .03, .97); s.interior = clamp(s.interior, 0, 1);
    s.back = clamp(s.back, 0, .8); s.hip = clamp(s.hip, 0, .85); s.court = clamp(s.court, 0, .6); s.vacant = clamp(s.vacant, 0, .1);
    s.storeys = clamp(s.storeys, 1, 4); s.fill = clamp(s.fill, .4, 1); s.leanTo = clamp(s.leanTo, 0, .7);
    // One builder's habit per neighbourhood: how often a row's ridges run along its street.
    s.eaves = s.regular ? (rnd() < .7 ? .95 : .08) : clamp(s.eaves + (rnd() - .5) * .3, .1, .9);
    return s;
  }

  /** Roof covering weights: climate first, then district role and history. */
  function paletteOf(hood, P, rnd) {
    const w = P.climate === 'hot' ? [6, 1.6, .5, .1, .05, .15, 1.6] : P.climate === 'cold' ? [.5, .15, 2.4, 4, 1.2, 1.6, .7] : [5, .45, 1.5, .45, .25, .4, 2.6];
    const k = (m, f) => { w[m] *= f; };
    switch (hood.role) {
      case 'merchant': case 'civic': k(M.blue, 2.6); k(M.slate, 2); k(M.ochre, 1.6); k(M.thatch, .1); break;
      case 'temple': k(M.blue, 1.8); k(M.slate, 1.5); break;
      case 'poor': k(M.thatch, 3.5); k(M.brown, 2); k(M.blue, .3); k(M.slate, .5); break;
      case 'suburb': k(M.thatch, 3); k(M.brown, 1.6); k(M.blue, .4); break;
      case 'craft': k(M.brown, 2); k(M.slate, 1.4); break;
      case 'harbour': k(M.brown, 1.8); k(M.slate, 1.6); break;
      case 'citadel': case 'garrison': k(M.slate, 2.4); k(M.brown, 1.4); break;
      case 'market': k(M.terracotta, 1.4); k(M.tile, 1.4); k(M.thatch, .4); break;
    }
    if (hood.character === 'organic') { k(M.tile, 1.5); k(M.brown, 1.3); k(M.thatch, .6); }
    if (hood.character === 'planned') { k(M.ochre, 1.6); k(M.slate, 1.3); k(M.thatch, .2); }
    if (hood.character === 'roadside' || hood.character === 'terrain') k(M.thatch, 1.6);
    if (P.age >= 2) { k(M.brown, 1.3); k(M.tile, 1.3); } else if (P.age === 0) { k(M.ochre, 1.4); k(M.terracotta, 1.2); }
    if (P.prosperity >= 3) { k(M.thatch, .2); k(M.slate, 1.4); k(M.blue, 1.4); } else if (P.prosperity === 2) { k(M.thatch, .45); k(M.slate, 1.2); } else if (P.prosperity === 1) { k(M.thatch, 1.4); k(M.brown, 1.3); k(M.blue, .5); } else { k(M.thatch, 3.2); k(M.brown, 2); k(M.slate, .3); k(M.blue, .15); k(M.ochre, .4); }
    if (hood.extramural) { k(M.thatch, 2.4); k(M.brown, 1.6); k(M.blue, .25); k(M.slate, .5); }
    // A local yard or quarry favours one covering in each neighbourhood.
    k(pick(rnd, w), 2.2);
    return w;
  }

  // ---------------------------------------------------------------- generation
  /** Building fabric for one accepted structure. `input` is the neutral form both the
   * standalone Lab and Saga's production adapter build (see README). Yields between
   * small batches of blocks; the result holds compact typed arrays. */
  L.fabricSteps = function* (input, progress) {
    const P = Object.assign({ density: 1, prosperity: 1, wealth: 1, age: 1, pressure: 1, climate: 'temperate' }, input.profile || {});
    const seed = input.seed >>> 0, hoods = input.hoods, blocks = input.blocks, nh = hoods.length;
    const out = { parts: [], meta: [], buildings: [], parcels: [], yard: [], grounds: [], groundKind: [], trees: [], stalls: [], stallColour: [], carts: [], wells: [], props: [], propKind: [], landmarks: [], landmarkKind: [], landmarkOf: [] };
    const prop = (kind, R) => { if (out.propKind.length < 160000) { out.props.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.propKind.push(kind); } };
    const centres = (input.centres || []).filter((c) => c), gates = input.gates || [];
    // City scale for centrality: the radius of a disc of the blocks' ground.
    let total = 0; for (const b of blocks) total += Math.abs(area(b.ring));
    const reach = Math.max(120, Math.sqrt(total / Math.PI));
    const centrality = (x, y) => { let d = Infinity; for (const c of centres) d = Math.min(d, Math.hypot(c[0] - x, c[1] - y)); return centres.length ? clamp(1 - d / reach, 0, 1) : .5; };

    // Prepared blocks: counter-clockwise in the shoelace sense, inward normals, frontage.
    const prepared = blocks.map((b, i) => {
      let ring = b.ring, front = b.front, setback = b.setback, quay = b.quay || [];
      if (area(ring) < 0) { ring = ring.slice().reverse(); const rev = (a) => a.length ? ring.map((_, k) => a[(ring.length - 2 - k + ring.length) % ring.length]) : a; front = rev(front); setback = rev(setback); quay = rev(quay); }
      const c = centroid(ring);
      return { i, ring, front, setback, quay, hood: b.hood, c, centr: centrality(c[0], c[1]), area: Math.abs(area(ring)) };
    });
    // Closed walls separate the City from its suburbs: a neighbourhood with most of its blocks outside every closed
    // circuit is extramural. Prosperity is each neighbourhood's own district's, the Profile's where none is given.
    const circuits = (input.walls || []).filter((w) => w.length >= 3), outside = new Float64Array(nh), counted = new Float64Array(nh);
    if (circuits.length) for (const B of prepared) if (B.hood >= 0) { counted[B.hood]++; if (!circuits.some((w) => pip(w, B.c[0], B.c[1]))) outside[B.hood]++; }
    const facts = hoods.map((h, i) => { const extramural = counted[i] > 0 && outside[i] / counted[i] >= .5, own = h.prosperity ?? P.prosperity;
      return { ...h, extramural, prosperity: extramural ? 0 : own }; });
    // Roadside ground (a spur lane kept for a purpose): plots and works outside every block stand on the built-up
    // footprint (rings read even-odd), clear of every way, block, square and precinct. Buckets of 64 m index them.
    const roadside = input.roadside || [], footprint = input.footprint || [], index = (items, box) => { const m = new Map(); items.forEach((it, i) => { const [x0, y0, x1, y1] = box(it); for (let y = Math.floor(y0 / 64); y <= Math.floor(y1 / 64); y++) for (let x = Math.floor(x0 / 64); x <= Math.floor(x1 / 64); x++) { const k = x + ',' + y; let l = m.get(k); if (!l) m.set(k, l = []); l.push(i); } }); return m; };
    const near = (m, R) => { const out = new Set(); for (let y = Math.floor((R.cy - R.r) / 64); y <= Math.floor((R.cy + R.r) / 64); y++) for (let x = Math.floor((R.cx - R.r) / 64); x <= Math.floor((R.cx + R.r) / 64); x++) for (const i of m.get(x + ',' + y) || []) out.add(i); return out; };
    const ringBox = (r) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of r) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); } return [x0, y0, x1, y1]; };
    const taken = roadside.length ? [...blocks.map((b) => b.ring), ...(input.spaces || []).map((s) => s.ring), ...(input.institutions || []).map((s) => s.ring)] : [];
    const takenAt = index(taken, ringBox), ways = input.ways || [], waysAt = index(ways, (w) => [Math.min(w[0], w[2]), Math.min(w[1], w[3]), Math.max(w[0], w[2]), Math.max(w[1], w[3])]);
    const footAt = index(footprint, ringBox);
    const built = (x, y) => { let inside = false; for (const i of footAt.get(Math.floor(x / 64) + ',' + Math.floor(y / 64)) || []) if (pip(footprint[i], x, y)) inside = !inside; return inside; };
    /** A rectangle on roadside ground: on the footprint, off every block, square and precinct, `pad` clear of every way. */
    const roadsideClear = (R, pad) => {
      if (!built(R.cx, R.cy) || corners(R).some(([x, y]) => !built(x, y))) return false;
      for (const i of near(takenAt, R)) { const r = taken[i]; if (pip(r, R.cx, R.cy) || corners(R).some(([x, y]) => pip(r, x, y))) return false; for (let k = 0; k < r.length; k++) if (segRect(r[k][0], r[k][1], r[(k + 1) % r.length][0], r[(k + 1) % r.length][1], R) < .25) return false; }
      for (const i of near(waysAt, { cx: R.cx, cy: R.cy, r: R.r + 6 })) { const w = ways[i]; if (segRect(w[0], w[1], w[2], w[3], R) < WAY[w[4]] / 2 + pad) return false; }
      return true;
    };
    // Each side of a ribbon or developed approach is laid out like a block side, after every block.
    const ribbons = [];
    for (const r of roadside) if ((r.purpose === 'ribbon' || r.purpose === 'approach') && r.hood >= 0 && r.hood < nh && r.pts.length >= 2) for (const side of [1, -1]) {
      const m = r.pts[r.pts.length >> 1], c = [m[0] + side * .5, m[1]];
      ribbons.push({ ribbon: true, pts: r.pts, cls: r.cls, side, hood: r.hood, c, centr: centrality(c[0], c[1]), area: 0 });
    }
    // Per-neighbourhood style and its first plot width against the accepted statistics.
    const frontage = new Float64Array(nh), styles = [], palettes = [], range = [];
    for (const B of prepared) { if (B.hood < 0) continue; const r = B.ring; for (let k = 0; k < r.length; k++) if (B.front[k] > 0) frontage[B.hood] += Math.max(0, Math.hypot(r[(k + 1) % r.length][0] - r[k][0], r[(k + 1) % r.length][1] - r[k][1]) - 4); }
    for (const B of ribbons) for (let k = 0; k + 1 < B.pts.length; k++) frontage[B.hood] += Math.max(0, Math.hypot(B.pts[k + 1][0] - B.pts[k][0], B.pts[k + 1][1] - B.pts[k][1]) - 4);
    for (let h = 0; h < nh; h++) {
      const Ph = { ...P, prosperity: facts[h].prosperity }, rnd = L.rng(seedOf(seed, h, nh, 11)), s = styleOf(facts[h], Ph, rnd), target = hoods[h].target;
      // A neighbourhood's character bounds its plots; within that, statistics set their width.
      range.push([Math.max(4.1, s.w * .45), Math.min(36, s.w * 3.4)]); s.base = s.w;
      if (target > 0 && frontage[h] > 0) s.w = clamp(.62 * frontage[h] / target / (1 + s.wide * .8), range[h][0], range[h][1]);
      styles.push(s); palettes.push(paletteOf(facts[h], Ph, L.rng(seedOf(seed, h, nh, 13))));
    }

    // ---- 1. Parcels along each block's street frontage.
    // One block's plots, from its own seed and its neighbourhood's current plot width.
    // Plots on both sides of every ribbon, indexed so that one side's plots never cover another's. A re-plot retires
    // that side's earlier plots by its generation.
    const ribbonHeld = new Map(), generation = new Map();
    const plotRibbon = (q) => {
      const B = prepared[q], s = styles[B.hood], rnd = L.rng(seedOf(seed, B.c[0], B.c[1], 31)), list = [], gen = (generation.get(q) || 0) + 1, P = B.pts;
      generation.set(q, gen);
      const free = (R) => { if (!roadsideClear(R, .25)) return false; for (let y = Math.floor((R.cy - R.r) / 64); y <= Math.floor((R.cy + R.r) / 64); y++) for (let x = Math.floor((R.cx - R.r) / 64); x <= Math.floor((R.cx + R.r) / 64); x++) for (const h of ribbonHeld.get(x + ',' + y) || []) if (generation.get(h.q) === h.gen && overlap(h.R, R, .06)) return false; return true; };
      const hold = (R) => { for (let y = Math.floor((R.cy - R.r) / 64); y <= Math.floor((R.cy + R.r) / 64); y++) for (let x = Math.floor((R.cx - R.r) / 64); x <= Math.floor((R.cx + R.r) / 64); x++) { const k = x + ',' + y; let l = ribbonHeld.get(k); if (!l) ribbonHeld.set(k, l = []); l.push({ q, gen, R }); } };
      let last = -1;
      for (let k = 0; k + 1 < P.length; k++) {
        const a = P[k], b = P[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 6) continue;
        const cls = B.cls[k] || 1, ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, nx = -uy * B.side, ny = ux * B.side, off = WAY[cls] / 2 + .27;
        // A plot's depth is the roadside frontage the footprint keeps beside this class of way.
        const room = Math.max(8, ((L.ROADSIDE?.depth[cls === 3 ? 'primary' : cls === 2 ? 'secondary' : 'local']) || 20) - WAY[cls] / 2 - 1.5);
        const sx = B.side > 0 ? a : b, dx = B.side > 0 ? ux : -ux, dy = B.side > 0 ? uy : -uy, ox = sx[0] + nx * off, oy = sx[1] + ny * off;
        for (let t = 2; t < len - 3;) {
          let w = s.w * (1 + (rnd() * 2 - 1) * s.jitter); w = Math.max(3.6, Math.min(w, len - 2 - t));
          const want = Math.min(room, Math.max(s.depth * (.85 + rnd() * .3) * .7, 9));
          let placed = null;
          for (const df of [1, .75, .55]) { const d = want * df; if (d < 5) break; for (const wf of [1, .72]) { const ww = w * wf; if (ww < 3.6) continue; const R = fromFront(ox + dx * t, oy + dy * t, dx, dy, nx, ny, ww, d); if (free(R)) { placed = { R, w: ww, d }; break; } } if (placed) break; }
          if (!placed) { t += 2.5; last = -1; continue; }
          const id = list.length;
          list.push({ R: placed.R, ax: ox + dx * t, ay: oy + dy * t, ux: dx, uy: dy, nx, ny, w: placed.w, d: placed.d, block: q, hood: B.hood, edge: k, cls, quay: false, prev: last, next: -1, fn: FN.residential, absorbed: false, centr: B.centr, corner: false, ribbon: true });
          if (last >= 0) list[last].next = id;
          hold(placed.R); last = id; t += placed.w;
        }
        last = -1;
      }
      return list;
    };
    const plot = (q) => {
      const B = prepared[q], list = [];
      if (B.ribbon) return plotRibbon(q);
      if (B.hood < 0) return list;
      const s = styles[B.hood], rnd = L.rng(seedOf(seed, B.c[0], B.c[1], 1)), r = B.ring, n = r.length, held = [];
      const margin = (k) => (B.setback[k] || 0) + .25;
      // Ways that pass the block without bounding it (a principal street grazing a sharp corner): a plot clears them too.
      const box = ringBox(r), passing = [...near(waysAt, { cx: (box[0] + box[2]) / 2, cy: (box[1] + box[3]) / 2, r: Math.hypot(box[2] - box[0], box[3] - box[1]) / 2 + 8 })].map((i) => ways[i]);
      const valid = (R) => {
        if (!pip(r, R.cx, R.cy)) return false;
        for (const w of passing) if (segRect(w[0], w[1], w[2], w[3], R) < WAY[w[4]] / 2) return false;
        for (let k = 0; k < n; k++) { const a = r[k], b = r[(k + 1) % n], m = margin(k), reach = R.r + m;
          // Sides farther than the rectangle's reach cannot come within its margin.
          if (Math.min(a[0], b[0]) > R.cx + reach || Math.max(a[0], b[0]) < R.cx - reach || Math.min(a[1], b[1]) > R.cy + reach || Math.max(a[1], b[1]) < R.cy - reach) continue;
          const ex = b[0] - a[0], ey = b[1] - a[1], t = clamp(((R.cx - a[0]) * ex + (R.cy - a[1]) * ey) / (ex * ex + ey * ey || 1), 0, 1), d = Math.hypot(R.cx - a[0] - t * ex, R.cy - a[1] - t * ey);
          if (d >= reach) continue;
          if (d < m + Math.min(R.hu, R.hv) || segRect(a[0], a[1], b[0], b[1], R) < m) return false; }
        for (let i = held.length - 1; i >= 0; i--) if (overlap(held[i], R, .06)) return false;
        return true;
      };
      // Thickness of the block inward from a point: to the first other side, halved where that side also fronts a way.
      const thickness = (x, y, nx, ny, self) => {
        let best = Infinity, side = -1;
        for (let k = 0; k < n; k++) { if (k === self) continue; const a = r[k], b = r[(k + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], den = nx * ey - ny * ex; if (Math.abs(den) < 1e-9) continue;
          const t = ((a[0] - x) * ey - (a[1] - y) * ex) / den, u = ((a[0] - x) * ny - (a[1] - y) * nx) / den; if (t > .01 && u >= 0 && u <= 1 && t < best) { best = t; side = k; } }
        if (side < 0) return 0;
        return B.front[side] > 0 ? best / 2 - (margin(side) + 1) / 2 : best - margin(side) - .5;
      };
      const order = [];
      for (let k = 0; k < n; k++) if (B.front[k] > 0) { const a = r[k], b = r[(k + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l >= 4) order.push([k, l]); }
      order.sort((x, y) => (B.front[y[0]] + (B.quay[y[0]] ? .5 : 0)) - (B.front[x[0]] + (B.quay[x[0]] ? .5 : 0)) || y[1] - x[1] || x[0] - y[0]);
      for (const [k, len] of order) {
        const a = r[k], b = r[(k + 1) % n], ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, nx = -uy, ny = ux, off = margin(k) + .02;
        const ox = a[0] + nx * off, oy = a[1] + ny * off, quay = !!B.quay[k];
        const baseW = quay ? Math.max(s.w, 11) : s.w, baseD = quay ? Math.max(s.depth, 18) : s.depth;
        let t = 0, last = -1;
        while (t < len - 3) {
          let w = baseW * (s.regular ? 1 : 1 + (rnd() * 2 - 1) * s.jitter);
          if (rnd() < s.wide) w *= 1.7 + rnd() * .5;
          w = Math.max(3.6, Math.min(w, len - t));
          const mx = ox + ux * (t + w / 2), my = oy + uy * (t + w / 2), room = thickness(mx + nx * .2, my + ny * .2, nx, ny, k);
          const dWant = Math.min(Math.max(baseD * (s.regular ? 1 : .85 + rnd() * .3), room * s.fill), room, 60);
          let placed = null;
          if (dWant >= 4.5) for (const df of [1, .78, .58]) {
            const d = dWant * df; if (d < 4.5) break;
            for (const wf of [1, .72]) {
              const ww = w * wf; if (ww < 3.6) continue;
              const R = fromFront(ox + ux * t, oy + uy * t, ux, uy, nx, ny, ww, d);
              if (valid(R)) { placed = { R, w: ww, d }; break; }
            }
            if (placed) break;
          }
          if (!placed) { t += 1.8; last = -1; continue; }
          const id = list.length;
          list.push({ R: placed.R, ax: ox + ux * t, ay: oy + uy * t, ux, uy, nx, ny, w: placed.w, d: placed.d, block: q, hood: B.hood, edge: k, cls: B.front[k], quay, prev: last, next: -1, fn: FN.residential, absorbed: false, centr: B.centr, corner: t < 1 || t + placed.w > len - 1 });
          if (last >= 0) list[last].next = id;
          held.push(placed.R); last = id; t += placed.w;
        }
      }
      // A block with no room along any way still holds one building where its ground allows.
      if (!list.length && B.area > 60) {
        let k0 = 0, lmax = 0; for (let k = 0; k < n; k++) { const l = Math.hypot(r[(k + 1) % n][0] - r[k][0], r[(k + 1) % n][1] - r[k][1]); if (l > lmax) { lmax = l; k0 = k; } }
        const a = r[k0], b = r[(k0 + 1) % n], ux = (b[0] - a[0]) / lmax, uy = (b[1] - a[1]) / lmax;
        for (let f = 1; f > .2; f *= .8) { const hu = Math.min(lmax * .4, 10) * f, hv = Math.min(Math.sqrt(B.area) * .3, 6) * f, R = rect(B.c[0], B.c[1], ux, uy, hu, hv); R.nx = -uy; R.ny = ux;
          if (hu >= 2 && hv >= 2 && valid(R)) { list.push({ R, ax: B.c[0] - ux * hu + uy * hv, ay: B.c[1] - uy * hu - ux * hv, ux, uy, nx: -uy, ny: ux, w: hu * 2, d: hv * 2, block: q, hood: B.hood, edge: k0, cls: 0, quay: false, prev: -1, next: -1, fn: FN.residential, absorbed: false, centr: B.centr, corner: false }); break; } }
      }
      return list;
    };
    for (const B of ribbons) { B.i = prepared.length; prepared.push(B); }
    // Fixed work batches: plotting, two neighbourhood reviews (including their conditional replotting),
    // functions, construction, precincts, terminal sites, squares, carts, waterfront and packing.
    // Reporting observes the existing work; it consumes no random values and adds no yield points.
    const batchCounts = [Math.ceil(prepared.length / 8), 2 * nh, Math.ceil(nh / 4), Math.ceil(prepared.length / 6), (input.institutions || []).length,
      roadside.filter((r) => r.site).length, Math.ceil((input.spaces || []).length / 4), 1, 1, 1];
    const batchOffsets = []; let batchTotal = 0;
    for (const count of batchCounts) { batchOffsets.push(batchTotal); batchTotal += count; }
    const report = (phase, done) => { if (progress) progress(batchOffsets[phase] + done, batchTotal); };
    report(0, 0);
    const plotted = new Array(prepared.length), members = Array.from({ length: nh }, () => []);
    for (let q = 0; q < prepared.length; q++) { if (q % 8 === 0) { report(0, q / 8); yield; } plotted[q] = plot(q); if (prepared[q].hood >= 0) members[prepared[q].hood].push(q); }
    // Plots lost at corners and to crooked ground are found only by laying them out: two bounded
    // corrections move each neighbourhood's plot width toward its accepted count, within its character.
    for (let pass = 0; pass < 2; pass++) for (let h = 0; h < nh; h++) {
      report(1, pass * nh + h);
      const target = hoods[h].target; if (!(target > 0) || !members[h].length) continue;
      let have = 0; for (const q of members[h]) have += plotted[q].length;
      const ratio = have / target, s = styles[h]; if (ratio > .92 && ratio < 1.1 || !have) continue;
      const w = clamp(s.w * Math.pow(ratio, .9), range[h][0], range[h][1]); if (Math.abs(w - s.w) < .05) continue;
      s.w = w; for (let i = 0; i < members[h].length; i++) { if (i % 8 === 0) yield; plotted[members[h][i]] = plot(members[h][i]); }
    }
    const parcels = [], local = [];
    for (let q = 0; q < prepared.length; q++) { const base = parcels.length, list = plotted[q]; local.push(list.map((_, i) => base + i));
      for (const X of list) { if (X.prev >= 0) X.prev += base; if (X.next >= 0) X.next += base; parcels.push(X); } }

    // ---- 2. Functions: each neighbourhood's accepted counts on its most suitable plots.
    report(2, 0);
    yield;
    const byHood = Array.from({ length: nh }, () => []);
    for (let p = 0; p < parcels.length; p++) byHood[parcels[p].hood].push(p);
    const gateNear = (x, y) => { let d = Infinity; for (const g of gates) d = Math.min(d, Math.hypot(g[0] - x, g[1] - y)); return d; };
    const assigned = new Array(FUNCTIONS.length).fill(0), wanted = new Array(FUNCTIONS.length).fill(0);
    for (let h = 0; h < nh; h++) {
      if (h % 4 === 0) { report(2, h / 4); yield; }
      const list = byHood[h]; if (!list.length) continue;
      const rnd = L.rng(seedOf(seed, h, list.length, 21)), role = hoods[h].role, counts = hoods[h].functions;
      const n = list.length, quota = new Array(FUNCTIONS.length).fill(0);
      if (counts) for (let f = 1; f < FUNCTIONS.length; f++) quota[f] = counts[f] || 0;
      else { const share = { [FN.workshop]: role === 'craft' ? .25 : .1, [FN.shop]: role === 'market' || role === 'merchant' ? .2 : .06, [FN.warehouse]: role === 'harbour' ? .12 : .015, [FN.inn]: .012, [FN.civic]: role === 'civic' ? .03 : .004, [FN.religious]: role === 'temple' ? .03 : .006, [FN.military]: role === 'garrison' || role === 'citadel' ? .04 : .002 };
        for (const f in share) quota[f] = Math.round(n * share[f]); }
      // Institutions already stand on their precincts; markets are public squares and their stalls.
      quota[FN.market] = 0;
      for (let f = 1; f < FUNCTIONS.length; f++) wanted[f] += quota[f];
      const jitter = list.map(() => rnd());
      const score = (f, p, j) => { const X = parcels[p], g = gates.length ? clamp(1 - gateNear(X.R.cx, X.R.cy) / 150, 0, 1) : 0;
        switch (f) {
          case FN.warehouse: return (X.quay ? 6 : 0) + X.w * .12 + (X.cls === 1 ? .5 : 0) + (1 - X.centr) * .8 + j;
          case FN.inn: return X.cls * 1.2 + g * 2.5 + X.centr + (X.corner ? .6 : 0) + j;
          case FN.shop: return X.cls * 1.3 + X.centr * 2.2 + (X.corner ? .8 : 0) + j * 1.2;
          case FN.workshop: return (X.cls === 1 ? 1.2 : 0) + (1 - X.centr) + X.d * .03 + j * 1.5;
          case FN.civic: return X.cls * 1.4 + X.centr * 2 + (X.corner ? 1.2 : 0) + X.w * .05 + j;
          case FN.religious: return X.centr * .5 + (X.corner ? .8 : 0) + j * 2;
          case FN.military: return g * 3 + X.w * .05 + j;
        } return j; };
      const free = new Set(list);
      for (const f of [FN.warehouse, FN.inn, FN.civic, FN.military, FN.religious, FN.shop, FN.workshop]) {
        // Rare functions may not exceed a share of the plots: the rest are counted, not forced.
        const cap = f === FN.shop || f === FN.workshop ? Math.floor(n * .45) : Math.ceil(n * .08), want = Math.min(quota[f], cap);
        if (!want) continue;
        const ranked = list.map((p, i) => [p, score(f, p, jitter[i])]).filter(([p]) => free.has(p)).sort((x, y) => y[1] - x[1] || x[0] - y[0]);
        for (let i = 0; i < want && i < ranked.length; i++) { parcels[ranked[i][0]].fn = f; free.delete(ranked[i][0]); assigned[f]++; }
      }
      // Large functions take in the plot beside them along the same street.
      for (const p of list) { const X = parcels[p]; if (X.absorbed) continue;
        const need = X.fn === FN.warehouse ? 12 : X.fn === FN.inn || X.fn === FN.civic || X.fn === FN.military ? 14 : 0;
        if (need && X.w < need && X.next >= 0) { const Y = parcels[X.next]; if (!Y.absorbed && Y.fn === FN.residential && Y.block === X.block) {
          const w = X.w + Y.w, d = Math.min(X.d, Y.d); X.w = w; X.d = d; X.R = fromFront(X.ax, X.ay, X.ux, X.uy, X.nx, X.ny, w, d); Y.absorbed = true; X.next = Y.next; } } }
    }

    // ---- 3. Buildings, yards, trees and block ground.
    const addPart = (R, roof, material, storeys, building, keep) => { const A = keep && roof === 0 ? R : along(R); out.parts.push(A.cx, A.cy, A.ux, A.uy, A.hu, A.hv); out.meta.push(A.hu - A.hv < .6 && roof === 1 ? 2 : roof, material, storeys, 0); out.owner = out.owner || []; out.owner.push(building); };
    const building = (fn, hood, parcel, form) => { out.buildings.push({ fn, hood, parcel, first: out.parts.length / 6, count: 0, form }); return out.buildings.length - 1; };
    const finish = (b) => { out.buildings[b].count = out.parts.length / 6 - out.buildings[b].first; };
    const tree = (x, y, r, tone) => out.trees.push(x, y, r, tone);
    const sub = (X, u0, v0, w, d) => { const R = fromFront(X.ax + X.ux * u0 + X.nx * v0, X.ay + X.uy * u0 + X.ny * v0, X.ux, X.uy, X.nx, X.ny, w, d); return R; };
    let mainBuildings = 0;
    // Plots the statistics widened hold larger, deeper and taller buildings; plots they narrowed hold smaller ones.
    for (const s of styles) { const grow = clamp(s.w / s.base, .6, 2.6); s.bdepth *= clamp(Math.sqrt(grow), .78, 1.55); s.wing = clamp(s.wing + Math.max(0, grow - 1) * .35, 0, .8); s.court = clamp(s.court + Math.max(0, grow - 1.3) * .15, 0, .6); s.storeys = Math.min(4.5, s.storeys + Math.max(0, grow - 1) * .8); if (P.density === 2) s.attached = Math.max(s.attached, .9); }
    // Accepted buildings the street frontage cannot hold stand behind it: rear houses in deep yards, as many as are missing.
    // Plots beyond the accepted count stay open: gardens and yards rather than a building on every plot.
    const presentationYard = [], presentationGround = [], hiddenTrees = [];
    const deficit = new Float64Array(nh), surplus = new Float64Array(nh), left = new Float64Array(nh);
    for (const X of parcels) if (!X.absorbed) left[X.hood]++;
    for (let h = 0; h < nh; h++) { const t = hoods[h].target || 0, built = left[h] * (1 - styles[h].vacant); deficit[h] = Math.max(0, t - built); surplus[h] = t > 0 ? Math.min(Math.max(0, built - t), .2 * left[h]) : 0; }
    for (let q = 0; q < prepared.length; q++) {
      if (q % 6 === 0) { report(3, q / 6); yield; }
      const B = prepared[q]; if (B.hood < 0) continue;
      const s = styles[B.hood], pal = palettes[B.hood], rnd = L.rng(seedOf(seed, B.c[0], B.c[1], 2)), list = local[q];
      // One builder's covering per block, mixed with the neighbourhood's.
      const blockMat = pick(rnd, pal), mat = () => (rnd() < .7 ? blockMat : pick(rnd, pal));
      const treeStart = out.trees.length / 4, yardStart = out.yard.length, groundStart = out.groundKind.length;
      const core = !B.ribbon && !facts[B.hood].extramural && !['suburb','temple','civic','citadel','garrison'].includes(hoods[B.hood].role) && ['organic','infill','planned','waterfront'].includes(hoods[B.hood].character);
      const urbanity = core ? clamp(.45 + P.density * .17 + P.age * .025 + P.pressure * .025 - s.wealth * .035, .3, .94) : 0;
      const finishSurface = () => {
        for (let i = yardStart; i < out.yard.length; i++) presentationYard[i] = urbanity && hashOf(seedOf(seed, out.parcels[i*6], out.parcels[i*6+1], 771), 771) < urbanity && [YARD.garden,YARD.beds].includes(out.yard[i]) ? (s.wealth > 1 ? YARD.court : YARD.earth) : out.yard[i];
        for (let i = groundStart; i < out.groundKind.length; i++) presentationGround[i] = urbanity && [GROUND.garden,GROUND.scrub].includes(out.groundKind[i]) ? (s.wealth > 1 ? GROUND.court : GROUND.earth) : out.groundKind[i];
        for (let i = treeStart; i < out.trees.length / 4; i++) hiddenTrees[i] = urbanity && hashOf(seedOf(seed, out.trees[i*4], out.trees[i*4+1], 773), 773) < urbanity ? 1 : 0;
      };
      const solids = [];
      for (const p of list) {
        const X = parcels[p]; if (X.absorbed) continue;
        left[X.hood]--;
        const storeys = clamp(Math.round(s.storeys + X.centr * 1.2 + (rnd() - .5) * 1.2 - (X.fn === FN.workshop ? .6 : 0)), 1, 5);
        const open = X.fn === FN.residential && !X.corner && X.cls < 3 && surplus[X.hood] > 0 && rnd() < surplus[X.hood] / Math.max(1, left[X.hood] + 1) * 1.6;
        if (open) surplus[X.hood]--;
        // Houses along a ribbon keep a garden behind them more often than town plots do.
        const garden = open || rnd() < (X.ribbon ? Math.max(.7, s.garden) : s.garden), yard = garden ? (rnd() < s.lawn ? YARD.garden : YARD.beds) : (rnd() < s.paved ? YARD.court : YARD.earth);
        out.parcels.push(X.R.cx, X.R.cy, X.ux, X.uy, X.R.hu, X.R.hv); out.yard.push(yard);
        // A ragged street front: each house stands a little in or out of its neighbours' line.
        const w = X.w, d = X.d, front = Math.min(s.front * (.6 + rnd() * .8) + rnd() * s.rag, Math.max(0, d - 6));
        if (open || X.fn === FN.residential && rnd() < s.vacant && !X.corner) { if (rnd() < .6 * s.trees) tree(X.R.cx + (rnd() - .5) * w * .5, X.R.cy + (rnd() - .5) * d * .5, 2 + rnd() * 1.6, (rnd() * 3) | 0); continue; }
        const attached = X.fn === FN.warehouse || X.fn === FN.inn || X.fn === FN.civic || rnd() < s.attached;
        const gap = attached ? 0 : Math.min(w * .32, 1.4 + rnd() * 2.4), shift = attached ? 0 : (rnd() < .5 ? 0 : gap);
        const bw = w - gap;
        let bd = Math.min(s.bdepth * (.85 + rnd() * .3), d - front - 1.2);
        if (X.fn === FN.warehouse) bd = Math.min(d - front - .8, 11 + rnd() * 6);
        if (bd < 4) bd = d - front;
        if (bd < 3.2 || bw < 3) continue;
        const b = building(X.fn, B.hood, out.parcels.length / 6 - 1, 0); mainBuildings++;
        let m = mat(), roof = rnd() < s.hip ? 1 : 0;
        if (X.fn === FN.warehouse) { m = rnd() < .6 ? M.brown : M.slate; roof = rnd() < .15 ? 1 : 0; }
        else if (X.fn === FN.civic) { m = rnd() < .5 ? M.blue : M.tile; roof = 1; }
        else if (X.fn === FN.religious) m = rnd() < .6 ? M.blue : M.slate;
        else if (X.fn === FN.military) { m = M.slate; roof = 0; }
        else if (X.fn === FN.inn) m = rnd() < .5 ? M.tile : M.terracotta;
        // On the quay: stores, net lofts and boathouses, roofed in timber or slate, their ridges along the water.
        const waterside = X.quay && (X.fn === FN.residential || X.fn === FN.shop || X.fn === FN.workshop) && rnd() < .65;
        if (waterside) { m = [M.brown, M.brown, M.slate, M.tile][(rnd() * 4) | 0]; roof = 0; bd = Math.min(d - front - .8, Math.max(bd, 9 + rnd() * 5)); }
        const st = X.fn === FN.warehouse ? Math.max(2, storeys) : storeys;
        const eaves = roof === 0 && (waterside || rnd() < s.eaves);
        const place = (R, roofOf, keep) => { addPart(R, roofOf, m, st, b, keep); solids.push(R); };
        const yardDepth = d - front - bd;
        const courtyard = bw >= 13 && d - front >= 17 && (X.fn === FN.inn || X.fn === FN.civic || rnd() < s.court);
        if (X.fn === FN.religious && bw >= 6) {
          // A chapel: its nave runs back from the street, a small tower at its front.
          const nw = Math.min(bw * .62, 9), nd = Math.min(d - front - 1, 12 + rnd() * 8), o = shift + (bw - nw) / 2;
          place(sub(X, o, front + nw * .45, nw, nd - nw * .45), 0); const tw = nw * .5; place(sub(X, o + (nw - tw) / 2, front, tw, nw * .45), 2);
        } else if (courtyard) {
          const r1 = 5 + rnd() * 2, depth = Math.min(d - front - 1, 14 + rnd() * 8);
          place(sub(X, shift, front, bw, r1), roof); place(sub(X, shift, front + depth - r1, bw, r1), roof);
          place(sub(X, shift, front + r1, r1, depth - 2 * r1), 0); place(sub(X, shift + bw - r1, front + r1, r1, depth - 2 * r1), 0);
        } else {
          place(sub(X, shift, front, bw, bd), roof, eaves && bd < bw * 2.2);
          // A rear wing on one side where the yard is deep enough.
          if (yardDepth >= 6 && rnd() < s.wing + (X.fn === FN.inn ? .5 : 0)) {
            const ww = Math.max(3.2, bw * (.35 + rnd() * .2)), wd = Math.min(yardDepth - 1.5, 4 + rnd() * 6), side = rnd() < .5 ? 0 : bw - ww;
            if (wd >= 3) place(sub(X, shift + side, front + bd, ww, wd), 0);
          }
        }
        // A lean-to against the back of a poorer house.
        if (!courtyard && X.fn !== FN.religious && yardDepth >= 4 && rnd() < s.leanTo) {
          const lw = Math.max(2.4, bw * (.35 + rnd() * .4)), ld = Math.min(yardDepth - 1, 2.2 + rnd() * 1.6), side = rnd() < .5 ? 0 : bw - lw, R = sub(X, shift + side, front + bd + .05, lw, ld);
          if (ld >= 1.8 && !solids.some((o) => overlap(o, R, .05))) { addPart(R, 0, rnd() < .6 ? M.thatch : M.brown, 1, b); solids.push(R); }
        }
        finish(b);
        // A workshop, stable or store at the back of the yard.
        const behind = d - front - (courtyard ? Math.min(d - front - 1, 22) : bd);
        // A court behind the street front may hold two such houses, one behind the other.
        for (let n = 0, room = behind, back = d - .5; n < 2 && deficit[X.hood] > 0 && room >= 7.5 && X.fn === FN.residential && rnd() < Math.min(.94, deficit[X.hood] / Math.max(1, left[X.hood] + 1) / (n ? 2 : 1)); n++) {
          const hw = Math.max(3.8, w * (.65 + rnd() * .35)), hd = Math.min(room - 2.5, 4.5 + rnd() * 3), side = rnd() < .5 ? 0 : w - hw, R = sub(X, side, back - hd, hw, hd);
          if (hd < 3.6 || solids.some((o) => overlap(o, R, .05))) break;
          const rb = building(FN.residential, B.hood, out.parcels.length / 6 - 1, 0); addPart(R, rnd() < .25 ? 1 : 0, mat(), Math.max(1, st - 1), rb); solids.push(R); finish(rb); mainBuildings++; deficit[X.hood]--;
          room -= hd + 2.5; back -= hd + 2.5;
        }
        for (let n = 0, more = behind > 26 ? 2 : 1; n < more; n++) {
          if (behind < 6 || rnd() >= s.back + Math.min(.35, Math.max(0, behind - 10) / 40) + (X.fn === FN.workshop ? .45 : 0)) continue;
          const ow = Math.max(3, w * (.45 + rnd() * .5)), od = Math.min(behind - 2, 3.5 + rnd() * (X.fn === FN.workshop ? 6 : 3.5)), side = rnd() < .5 ? 0 : w - ow, at = n ? d - behind + 2 + rnd() * Math.max(0, behind / 2 - od) : d - od - .4;
          if (od < 2.8) continue;
          const R = sub(X, side, at, ow, od); let clear = true; for (const o of solids) if (overlap(o, R, .05)) { clear = false; break; }
          if (clear) { const ob = building(FN.outbuilding, B.hood, out.parcels.length / 6 - 1, 1); addPart(R, rnd() < .2 ? 1 : 0, rnd() < .4 ? M.brown : m, 1, ob); solids.push(R); finish(ob); }
        }
        // A garden's tree or two at the back of the plot.
        if (garden && yardDepth >= 4) { const count = (yardDepth > 10 && rnd() < .5 ? 2 : rnd() < .55 ? 1 : 0) * (rnd() < s.trees ? 1 : 0);
          for (let c = 0; c < count; c++) { const rr = 1.8 + rnd() * 1.8, u = rr * .6 + rnd() * Math.max(.1, w - rr * 1.2), v = d - Math.min(yardDepth - .5, rr + rnd() * (yardDepth - rr)), x = X.ax + X.ux * u + X.nx * v, y = X.ay + X.uy * u + X.ny * v;
            if (!solids.some((o) => inRect(o, x, y, rr * .4))) tree(x, y, rr, (rnd() * 3) | 0); } }
        // Close-up detail of the plot from its own stream, so that no other draw moves: a step before the door, a gate to the yard
        // beside a detached house, and a few goods in the yard of a working house. Each is left out where it would not fit.
        const pr = L.rng(seedOf(seed, X.R.cx, X.R.cy, 53)), mine = [];
        const free = (R, own) => (!own || corners(R).every(([x, y]) => inRect(X.R, x, y, -.05))) && !solids.some((o) => overlap(o, R, .02)) && !mine.some((o) => overlap(o, R, .02));
        if (X.cls > 0 && pr() < (X.fn === FN.residential ? .42 : .8)) { const u = shift + bw * (.22 + pr() * .56), R = sub(X, u - .6, front - .45, 1.2, .45); if (free(R, false)) { prop(PROP.step, R); mine.push(R); } }
        if (X.cls > 0 && !attached && gap >= 1.2 && pr() < .65) { const R = sub(X, (shift > 0 ? 0 : bw) + .2, .05, gap - .4, .32); if (free(R, false)) { prop(PROP.gate, R); mine.push(R); } }
        const goods = X.fn === FN.workshop ? .85 : X.fn === FN.warehouse ? .9 : X.fn === FN.inn ? .8 : X.fn === FN.shop ? .6 : X.fn === FN.residential ? (yard === YARD.earth || yard === YARD.court ? .22 : .07) : 0;
        if (pr() < goods) {
          const set = X.fn === FN.workshop ? (pr() < .5 ? [PROP.woodpile, PROP.barrel] : [PROP.crate, PROP.barrel, PROP.barrel]) : X.fn === FN.warehouse ? [PROP.crate, PROP.crate, PROP.crate, PROP.crate].slice(0, 2 + ((pr() * 3) | 0))
            : X.fn === FN.inn ? [PROP.barrel, PROP.barrel, PROP.barrel, PROP.barrow] : X.fn === FN.shop ? [PROP.crate, PROP.sacks, PROP.crate] : [[PROP.woodpile], [PROP.barrel], [PROP.crate, PROP.barrel]][(pr() * 3) | 0];
          // The yard behind the house, or else the passage beside it.
          const from = d - behind + .4, room = d - .4 - from, side = !attached && gap >= 1.6 ? (shift > 0 ? [0, shift] : [bw, w]) : null;
          let u = .5 + pr() * Math.max(0, w - 3), v = from + pr() * Math.max(0, room - 1.2);
          if (room < 1.1 && side) { u = side[0] + .3; v = front + bd * (.4 + pr() * .4); }
          if (room >= 1.1 || side) for (const kind of set) {
            const [hu, hv] = kind === PROP.woodpile ? [1.4 + pr() * .6, .55] : kind === PROP.barrow ? [1.05, .52] : kind === PROP.barrel ? [.5 + pr() * .08, 0] : kind === PROP.sacks ? [.58, .4] : [.58 + pr() * .18, 0];
            const t = (pr() - .5) * (kind === PROP.barrow ? 2.4 : .5), c = Math.cos(t), s2 = Math.sin(t), ax = X.ux * c - X.uy * s2, ay = X.uy * c + X.ux * s2;
            const R = rect(X.ax + X.ux * (u + hu) + X.nx * (v + (hv || hu)), X.ay + X.uy * (u + hu) + X.ny * (v + (hv || hu)), ax, ay, hu, hv || hu);
            if (free(R, true)) { prop(kind, R); mine.push(R); }
            u += 2 * hu + .25 + pr() * .35; if (pr() < .3) { v += 2 * (hv || hu) + .2; u -= hu * 2; }
          }
        }
      }
      if (B.ribbon) { finishSurface(); continue; }
      // Block ground: the drawn-in block as garden or court, and trees on its open middle.
      const inset = L.fabricInset(B.ring, B.setback.map((v) => (v || 0) + .1));
      const greenBlock = rnd() < s.interior;
      // Green middles are orchards and meadows for the comfortable, rough grass for the poor; bare ones are paved or packed earth.
      let kind = -1;
      if (inset && inset.length >= 3) { kind = greenBlock ? (s.wealth >= 1 || rnd() < .3 ? GROUND.garden : GROUND.scrub) : rnd() < s.paved ? GROUND.court : GROUND.earth; out.grounds.push(inset); out.groundKind.push(kind); }
      const ground = inset || B.ring, plotted = list.map((p) => parcels[p].R);
      if (greenBlock && B.area > 400) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of ground) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
        const step = 7.5, density = (list.length ? .32 : .5) * s.trees; let planted = 0;
        for (let y = y0 + step / 2; y < y1 && planted < 80; y += step) for (let x = x0 + step / 2; x < x1 && planted < 80; x += step) {
          const px = x + (rnd() - .5) * step * .8, py = y + (rnd() - .5) * step * .8, rr = 2 + rnd() * 2.2;
          if (rnd() > density || !pip(ground, px, py) || plotted.some((R) => inRect(R, px, py, .5)) || solids.some((R) => inRect(R, px, py, rr * .5))) continue;
          tree(px, py, rr, (rnd() * 3) | 0); planted++;
        }
      }
      // Rough grass in a poor block's middle: a few stones and tufts, from the block's own detail stream.
      if (kind === GROUND.scrub && B.area > 200) {
        const pr = L.rng(seedOf(seed, B.c[0], B.c[1], 57)); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of inset) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
        const spot = (pad) => { for (let tries = 0; tries < 4; tries++) { const x = x0 + pr() * (x1 - x0), y = y0 + pr() * (y1 - y0); if (pip(inset, x, y) && !plotted.some((R) => inRect(R, x, y, pad)) && !solids.some((R) => inRect(R, x, y, pad))) return [x, y]; } return null; };
        for (let n = 0, many = Math.min(3, (B.area / 900) | 0) + (pr() < .5 ? 1 : 0); n < many; n++) { const at = spot(1); if (!at) continue; for (let m = 0, cluster = 1 + ((pr() * 3) | 0); m < cluster; m++) { const r = .3 + pr() * .5, a = pr() * Math.PI * 2; prop(PROP.rock, rect(at[0] + Math.cos(a) * m * .9, at[1] + Math.sin(a) * m * .9, Math.cos(a), Math.sin(a), r, r * (.7 + pr() * .3))); } }
        for (let n = 0, many = Math.min(9, 2 + (B.area / 300) | 0); n < many; n++) { const at = spot(.5); if (at) prop(PROP.tuft, rect(at[0], at[1], 1, 0, .45 + pr() * .35, .45)); }
      }
      finishSurface();
    }

    // ---- 4. Precincts: significant structures and their grounds.
    report(4, 0);
    yield;
    for (let k = 0; k < (input.institutions || []).length; k++) {
      report(4, k);
      yield;
      const I = input.institutions[k], ring = area(I.ring) < 0 ? I.ring.slice().reverse() : I.ring, rnd = L.rng(seedOf(seed, ...centroid(ring), 3));
      const setback = ring.map(() => 3), ground = L.fabricInset(ring, setback) || ring;
      out.grounds.push(ground); out.groundKind.push(I.kind === 'temple' || I.kind === 'monastery' ? GROUND.green : I.kind === 'stronghold' || I.kind === 'barracks' ? GROUND.yard : GROUND.court);
      const parts = landmark(ring, I.kind, rnd);
      const b = building(LANDMARK_FN[I.kind] ?? FN.civic, -1, -1, 2), m = I.kind === 'temple' || I.kind === 'monastery' ? M.blue : I.kind === 'hall' ? M.tile : I.kind === 'market' ? M.terracotta : I.kind === 'dock' ? M.brown : M.slate;
      for (const [R, roof] of parts) addPart(R, roof, m, I.kind === 'temple' ? 4 : 3, b);
      finish(b);
      // The composition's frame, for close-up detail drawn from its parts (a crossing tower, a cloister walk, a keep's platform).
      if (parts.frame) { out.landmarks.push(...parts.frame); out.landmarkKind.push(LANDMARK_PARTS[I.kind] ? LANDMARK_KINDS.indexOf(I.kind) : 1); out.landmarkOf.push(b); }
      if (I.kind === 'temple' || I.kind === 'monastery' || I.kind === 'hall') {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of ground) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
        for (let y = y0 + 4; y < y1; y += 8) for (let x = x0 + 4; x < x1; x += 8) { const px = x + (rnd() - .5) * 5, py = y + (rnd() - .5) * 5, rr = 2.2 + rnd() * 2;
          if (rnd() < (I.kind === 'hall' ? .2 : .45) && pip(ground, px, py) && !parts.some(([R]) => inRect(R, px, py, rr * .6))) tree(px, py, rr, (rnd() * 3) | 0); }
      }
    }

    // ---- 4b. Terminal sites at the ends of their lanes: a mine head and its spoil heap, a quarry pit with cut stone, a
    // logging camp with log stacks and charcoal clamps, a timber yard with its saw pit, a water mill, a farmstead. Every
    // part stands on the site's own built ground, clear of the ways and of every other part, or is left out.
    out.works = []; out.workKind = []; out.clamps = []; let works = 0, siteBatch = 0;
    for (const r of roadside) {
      if (!r.site) continue;
      report(5, siteBatch++);
      yield;
      const S = r.site, rad = (L.ROADSIDE?.site[S.kind]) || 24, rnd = L.rng(seedOf(seed, S.x, S.y, 41)), ux = S.dir[0], uy = S.dir[1], vx = -uy, vy = ux, hood = r.hood >= 0 && r.hood < nh ? r.hood : -1;
      const solids = [], at = (a, b) => [S.x + ux * a + vx * b, S.y + uy * a + vy * b];
      const room = (R) => roadsideClear(R, .5) && !solids.some((o) => overlap(o, R, .3));
      const box = (a, b, hu, hv, turn) => { const [x, y] = at(a, b); return turn ? rect(x, y, vx, vy, hu, hv) : rect(x, y, ux, uy, hu, hv); };
      const mat = (list) => list[(rnd() * list.length) | 0];
      let b = -1;
      const house = (a, bb, hu, hv, roof, material, storeys, fn, turn) => { for (const f of [1, .8]) { const R = box(a, bb, hu * f, hv * f, turn); if (!room(R)) continue; if (b < 0) b = building(fn, hood, -1, 3); addPart(R, roof, material, storeys, b); solids.push(R); return R; } return null; };
      const work = (kind, a, bb, hu, hv, turn) => { const R = box(a, bb, hu, hv, turn); if (!room(R)) return false; out.works.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.workKind.push(kind); solids.push(R); return true; };
      // Ground drawn as an irregular oval, kept only where all of it lies on the site.
      const patch = (kind, a, bb, ra, rb) => { const ring = []; for (let k = 0; k < 12; k++) { const t = k / 12 * Math.PI * 2, f = .8 + rnd() * .35; ring.push(at(a + Math.cos(t) * ra * f, bb + Math.sin(t) * rb * f)); } if (ring.every(([x, y]) => built(x, y))) { out.grounds.push(ring); out.groundKind.push(kind); return true; } return false; };
      const shrink = rad * .8;
      if (S.kind === 'mine') {
        patch(GROUND.yard, 0, 0, shrink * .7, shrink * .55);
        patch(GROUND.spoil, rad * .25, rad * .45 * (rnd() < .5 ? 1 : -1), rad * .42, rad * .3);
        house(-rad * .15, -rad * .15, 4.2, 3, 0, mat([M.slate, M.brown]), 2, FN.workshop);
        house(rad * .2, -rad * .2, 1.6, 1.6, 2, M.brown, 3, FN.workshop);
        house(-rad * .35, rad * .2, 2.6, 1.8, 0, mat([M.brown, M.thatch]), 1, FN.workshop);
      } else if (S.kind === 'quarry') {
        patch(GROUND.quarry, rad * .2, 0, rad * .55, rad * .4);
        for (let n = 0, many = 3 + ((rnd() * 4) | 0); n < many; n++) work(WORK.stone, -rad * .45 + rnd() * rad * .2, (rnd() - .5) * rad * .8, .9 + rnd() * .5, .7 + rnd() * .3);
        house(-rad * .5, rad * (rnd() < .5 ? .45 : -.45), 3, 2.2, 0, M.brown, 1, FN.workshop);
      } else if (S.kind === 'logging' || S.kind === 'timber') {
        const yard = S.kind === 'timber';
        patch(yard ? GROUND.yard : GROUND.earth, 0, 0, shrink * .75, shrink * .6);
        house(-rad * .35, -rad * .3, yard ? 6 : 2.6, yard ? 3 : 2, 0, mat(yard ? [M.brown, M.slate] : [M.thatch, M.brown]), 1, FN.workshop);
        if (!yard || rnd() < .4) house(-rad * .3, rad * .32, 2.4, 1.9, 0, mat([M.thatch, M.brown]), 1, FN.workshop);
        for (let n = 0, many = yard ? 5 + ((rnd() * 4) | 0) : 3 + ((rnd() * 3) | 0); n < many; n++) work(WORK.log, rad * (.05 + rnd() * .35), (rnd() - .5) * rad * 1.1, 2 + rnd() * 1.2, .6 + rnd() * .3, rnd() < .3);
        if (yard) work(WORK.sawpit, rad * .1, rad * .45 * (rnd() < .5 ? 1 : -1), 2.6, .7);
        else for (let n = 0, many = 2 + ((rnd() * 3) | 0); n < many; n++) for (let tries = 0; tries < 3; tries++) { const [x, y] = at(rad * (.1 + rnd() * .45), (rnd() - .5) * rad * 1.2), cr = 2 + rnd() * 1.2, R = rect(x, y, 1, 0, cr, cr); if (room(R)) { out.clamps.push(x, y, cr); solids.push(R); break; } }
      } else if (S.kind === 'mill') {
        patch(GROUND.yard, 0, 0, shrink * .65, shrink * .5);
        const mill = house(rad * .15, 0, 5, 3.5, 0, mat([M.tile, M.brown, M.slate]), 2, FN.workshop);
        if (mill) work(WORK.log, rad * .15 + 5.6, 0, .5, 2.2);
        house(-rad * .35, rad * .3, 3.4, 2.4, 0, mat([M.thatch, M.brown, M.tile]), 1, FN.residential);
      } else if (S.kind === 'farmstead') {
        patch(GROUND.yard, 0, 0, shrink * .5, shrink * .45);
        house(-rad * .15, -rad * .38, 5, 3, 0, mat([M.thatch, M.brown, M.tile]), 1, FN.residential);
        house(rad * .3, 0, 3.6, 6.5, 0, mat([M.thatch, M.brown]), 1, FN.workshop);
        house(-rad * .2, rad * .4, 3, 2, 0, M.thatch, 1, FN.workshop);
        for (let n = 0; n < 6; n++) { const [x, y] = at(-rad * (.55 + rnd() * .3), (rnd() - .5) * rad * 1.2), rr = 1.8 + rnd() * 1.4; if (built(x, y) && !solids.some((o) => inRect(o, x, y, rr * .5))) tree(x, y, rr, (rnd() * 3) | 0); }
      }
      if (b >= 0) { finish(b); works++; }
    }

    // ---- 5. Squares: market stalls in rows, a well or fountain, a few carts.
    for (let k = 0; k < (input.spaces || []).length; k++) {
      if (k % 4 === 0) { report(6, k / 4); yield; }
      const S = input.spaces[k], ring = area(S.ring) < 0 ? S.ring.slice().reverse() : S.ring, c = centroid(ring), rnd = L.rng(seedOf(seed, c[0], c[1], 4)), n = ring.length;
      let lmax = 0, ux = 1, uy = 0; for (let i = 0; i < n; i++) { const a = ring[i], b = ring[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > lmax) { lmax = l; ux = (b[0] - a[0]) / l; uy = (b[1] - a[1]) / l; } }
      const vx = -uy, vy = ux; let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (const p of ring) { const u = (p[0] - c[0]) * ux + (p[1] - c[1]) * uy, v = (p[0] - c[0]) * vx + (p[1] - c[1]) * vy; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
      const clear = Math.min(u1 - u0, v1 - v0) * (S.kind === 'market' ? .16 : .22), fill = S.kind === 'market' ? .72 : .14;
      const edgeOk = (R, pad) => { if (!pip(ring, R.cx, R.cy)) return false; for (let i = 0; i < n; i++) { const a = ring[i], b = ring[(i + 1) % n]; if (segRect(a[0], a[1], b[0], b[1], R) < pad) return false; } return true; };
      // Stalls stand in single rows with a gap between neighbours and an aisle before each row, facing the middle of the square,
      // which stays open. Rows are let in runs: a run is let or empty as a whole, its stalls are of one size and mostly of one
      // canvas. A stall's axis is turned so its front (its left side) faces the square's middle.
      const sd = 3.6, aisle = 6.5;
      for (let v = v0 + 3; v < v1 - 3; v += sd + aisle) { let left = 0, let_ = false, canvas = 0, sw = 4.6;
        for (let u = u0 + 3; u < u1 - 3; u += sw + 1.1) {
          if (left <= 0) { left = 2 + ((rnd() * 4) | 0); let_ = rnd() < fill; canvas = (rnd() * 5) | 0; sw = 4.2 + rnd() * 1.4; } left--;
          if (!let_) continue;
          const x = c[0] + ux * (u + sw / 2) + vx * (v + sd / 2), y = c[1] + uy * (u + sw / 2) + vy * (v + sd / 2);
          if (Math.hypot(x - c[0], y - c[1]) < clear) continue;
          const facing = v + sd / 2 > 0 ? -1 : 1, R = rect(x, y, ux * facing, uy * facing, sw / 2, sd / 2); if (!edgeOk(R, 1.5)) continue;
          out.stalls.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.stallColour.push(rnd() < .2 ? (rnd() * 5) | 0 : canvas);
        }
      }
      if (clear > 3) out.wells.push(c[0], c[1], Math.min(3.2, clear * .35));
      const carts = S.kind === 'market' ? 2 + ((rnd() * 4) | 0) : (rnd() * 2) | 0;
      for (let i = 0; i < carts; i++) { const a = rnd() * Math.PI * 2, d = clear * (.6 + rnd() * .5), x = c[0] + Math.cos(a) * d, y = c[1] + Math.sin(a) * d, t = rnd() * Math.PI, R = rect(x, y, Math.cos(t), Math.sin(t), 1.4, .8);
        if (edgeOk(R, 1)) out.carts.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); }
    }

    // ---- 6. Carts on the principal ways near markets and gates.
    report(7, 0);
    yield;
    const markets = (input.spaces || []).filter((S) => S.kind === 'market').map((S) => centroid(S.ring));
    let carts = 0;
    for (const e of input.streets || []) {
      if (carts >= 600) break;
      const [ax, ay, bx, by, cls] = e; if (cls < 2) continue;
      const len = Math.hypot(bx - ax, by - ay); if (len < 8) continue;
      const ux = (bx - ax) / len, uy = (by - ay) / len, rnd = L.rng(seedOf(seed, (ax + bx) / 2, (ay + by) / 2, 6));
      for (let t = 6; t < len - 6 && carts < 600; t += 22 + rnd() * 26) {
        const x = ax + ux * t, y = ay + uy * t;
        let near = Infinity; for (const m of markets) near = Math.min(near, Math.hypot(m[0] - x, m[1] - y));
        const busy = clamp(1 - near / 260, 0, 1) * .7 + (gates.length ? clamp(1 - gateNear(x, y) / 90, 0, 1) * .5 : 0);
        if (rnd() > busy * (cls === 3 ? 1 : .5)) continue;
        const side = (rnd() < .5 ? -1 : 1) * (WAY[cls] / 2 - 1.1);
        out.carts.push(x - uy * side, y + ux * side, ux, uy, 1.4, .75); carts++;
      }
    }

    // ---- 7. Waterfront: decked piers on their pilings and boats moored along piers and deep quays.
    report(8, 0);
    yield;
    out.docks = []; out.boats = [];
    const boat = (x, y, ux, uy, hl, hb) => { if (out.boats.length < 6 * 500) out.boats.push(x, y, ux, uy, hl, hb); };
    for (let k = 0; k < (input.piers || []).length; k++) {
      // A pier may cross a beach before it reaches water: boats lie only beyond `wet` metres from its land end.
      const [ax, ay, bx, by, wetFrom] = input.piers[k], len = Math.hypot(bx - ax, by - ay); if (len < 4) continue;
      const ux = (bx - ax) / len, uy = (by - ay) / len, rnd = L.rng(seedOf(seed, ax, ay, 7)), hw = 3.2;
      // The deck from a little inland to a T-head over deep water.
      const L0 = -2, L1 = len + 1.5, R = rect(ax + ux * (L0 + L1) / 2, ay + uy * (L0 + L1) / 2, ux, uy, (L1 - L0) / 2, hw); out.docks.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv);
      if (len > 25) { const T = rect(bx + ux * 2.5, by + uy * 2.5, -uy, ux, Math.min(12, len * .3), 2.5); out.docks.push(T.cx, T.cy, T.ux, T.uy, T.hu, T.hv);
        // Now and then a crane on the head toward one end, its jib out over the water beyond (the pier's own detail stream).
        const pr = L.rng(seedOf(seed, ax, ay, 61)); if (pr() < .5) { const s = pr() < .5 ? 1 : -1, off = T.hu * .55; prop(PROP.crane, rect(T.cx - uy * s * off, T.cy + ux * s * off, ux, uy, 1.2, 1.2)); } }
      for (let t = Math.max(len * .3, (wetFrom ?? len * .5) + 6); t < len - 4; t += 11 + rnd() * 6) for (const side of [-1, 1]) {
        if (rnd() > .7) continue; const hl = 3.5 + rnd() * 2.5, hb = 1.3 + rnd() * .7, off = hw + hb + .5;
        boat(ax + ux * t - uy * side * off, ay + uy * t + ux * side * off, ux, uy, hl, hb);
      }
    }
    // Cargo on the quay's landward edge: crates, barrels and bales where boats are worked.
    out.cargo = [];
    for (const Q of input.quays || []) for (let i = 0; i + 1 < Q.pts.length; i++) {
      const [ax, ay] = Q.pts[i], [bx, by] = Q.pts[i + 1], reach = Q.reach[i] || 0, len = Math.hypot(bx - ax, by - ay); if (!reach || len < 12) continue;
      const ux = (bx - ax) / len, uy = (by - ay) / len, land = -Math.sign(reach), rnd = L.rng(seedOf(seed, ax, ay, 9));
      for (let t = 5 + rnd() * 10; t < len - 5; t += 20 + rnd() * 20) { if (rnd() > .4 || out.cargo.length >= 6 * 1500) continue;
        for (let n = 0, many = 2 + ((rnd() * 4) | 0); n < many; n++) { const s2 = .55 + rnd() * .4, along = t + (rnd() - .5) * 4, off = 2.2 + rnd() * 1.6;
          out.cargo.push(ax + ux * along - uy * land * off, ay + uy * along + ux * land * off, ux, uy, s2, s2 * (.7 + rnd() * .4)); } }
    }
    // A quay's boats lie on its water side where the stored water is deep enough to hold them.
    for (const Q of input.quays || []) for (let i = 0; i + 1 < Q.pts.length; i++) {
      const [ax, ay] = Q.pts[i], [bx, by] = Q.pts[i + 1], reach = Q.reach[i] || 0, len = Math.hypot(bx - ax, by - ay); if (Math.abs(reach) < 8 || len < 10) continue;
      const ux = (bx - ax) / len, uy = (by - ay) / len, side = Math.sign(reach), rnd = L.rng(seedOf(seed, ax, ay, 8));
      for (let t = 6 + rnd() * 10; t < len - 6; t += 18 + rnd() * 22) {
        if (rnd() > .45) continue; const hb = 1.2 + rnd() * .7, hl = 3 + rnd() * 2.5, off = 4.5 + hb; if (off + hb > Math.abs(reach)) continue;
        boat(ax + ux * t - uy * side * off, ay + uy * t + ux * side * off, ux, uy, hl, hb);
      }
    }
    // Quay faces with the side their water lies on, and now and then a crane on the quay where boats are worked, from each
    // stretch's own stream. A crane's axis points over the water; it keeps clear of the cargo stacked on the apron.
    out.quayEdges = []; let cranes = 0;
    for (const Q of input.quays || []) for (let i = 0; i + 1 < Q.pts.length; i++) {
      const [ax, ay] = Q.pts[i], [bx, by] = Q.pts[i + 1], reach = Q.reach[i] || 0, len = Math.hypot(bx - ax, by - ay); if (!reach || len < 3) continue;
      out.quayEdges.push(ax, ay, bx, by, Math.sign(reach));
      if (Math.abs(reach) < 8 || len < 24 || cranes >= 400) continue;
      const pr = L.rng(seedOf(seed, ax, ay, 59)); if (pr() > .3) continue;
      const ux = (bx - ax) / len, uy = (by - ay) / len, wx = -uy * Math.sign(reach), wy = ux * Math.sign(reach);
      for (let tries = 0; tries < 3; tries++) { const t = len * (.25 + pr() * .5), x = ax + ux * t - wx * 1.2, y = ay + uy * t - wy * 1.2;
        let clear = true; for (let c = 0; c < out.cargo.length && clear; c += 6) if (Math.hypot(out.cargo[c] - x, out.cargo[c + 1] - y) < 2.8) clear = false;
        if (clear) { prop(PROP.crane, rect(x, y, wx, wy, 1.3, 1.3)); cranes++; break; } }
    }

    // ---- Pack.
    report(9, 0);
    const f32 = (a) => Float32Array.from(a), u8 = (a) => Uint8Array.from(a);
    const nParts = out.parts.length / 6, meta = out.meta;
    const roof = new Uint8Array(nParts), material = new Uint8Array(nParts), storeys = new Uint8Array(nParts);
    for (let i = 0; i < nParts; i++) { roof[i] = meta[i * 4]; material[i] = meta[i * 4 + 1]; storeys[i] = meta[i * 4 + 2]; }
    const offsets = new Uint32Array(out.grounds.length + 1); let at = 0;
    for (let i = 0; i < out.grounds.length; i++) { offsets[i] = at; at += out.grounds[i].length * 2; }
    offsets[out.grounds.length] = at; const coords = new Float32Array(at); at = 0;
    for (const g of out.grounds) for (const p of g) { coords[at++] = p[0]; coords[at++] = p[1]; }
    const nb = out.buildings.length, bFn = new Uint8Array(nb), bForm = new Uint8Array(nb), bFirst = new Uint32Array(nb), bCount = new Uint8Array(nb), bHood = new Int32Array(nb), bParcel = new Int32Array(nb);
    out.buildings.forEach((b, i) => { bFn[i] = b.fn; bForm[i] = b.form; bFirst[i] = b.first; bCount[i] = b.count; bHood[i] = b.hood; bParcel[i] = b.parcel; });
    const byFunction = {}; FUNCTIONS.forEach((name, f) => { byFunction[name] = 0; }); let outbuildings = 0, landmarks = 0, siteWorks = 0;
    for (let i = 0; i < nb; i++) { if (bForm[i] === 1) outbuildings++; else if (bForm[i] === 2) landmarks++; else if (bForm[i] === 3) siteWorks++; else byFunction[FUNCTIONS[bFn[i]]]++; }
    const civicKind = new Uint8Array(nb), civic = input.civic;
    if (civic) { const remaining = [civic.halls, civic.courts, civic.schools, civic.granaries]; let kind = 0;
      for (let i=0;i<nb;i++) if (bFn[i]===FN.civic && bForm[i]===0) { while(kind<4 && !remaining[kind]) kind++; if(kind<4) { civicKind[i]=kind+1; remaining[kind]--; } }
    }
    const targetTotal = hoods.reduce((sum, h) => sum + (h.target || 0), 0);
    const result = {
      version: 1,
      presentationYard: u8(out.yard.map((v,i) => presentationYard[i] ?? v)), presentationGround: u8(out.groundKind.map((v,i) => presentationGround[i] ?? v)), hiddenTrees: u8(out.trees.filter((_,i) => i % 4 === 0).map((_,i) => hiddenTrees[i] || 0)),
      parts: f32(out.parts), roof, material, storeys, owner: Uint32Array.from(out.owner || []),
      civicKind,
      buildings: { fn: bFn, form: bForm, first: bFirst, count: bCount, hood: bHood, parcel: bParcel },
      parcels: f32(out.parcels), yard: u8(out.yard),
      grounds: { kind: u8(out.groundKind), offsets, coords },
      trees: f32(out.trees), stalls: f32(out.stalls), stallColour: u8(out.stallColour), carts: f32(out.carts), wells: f32(out.wells), docks: f32(out.docks), boats: f32(out.boats), cargo: f32(out.cargo), works: f32(out.works), workKind: u8(out.workKind), clamps: f32(out.clamps),
      props: f32(out.props), propKind: u8(out.propKind), quayEdges: f32(out.quayEdges), landmarks: f32(out.landmarks), landmarkKind: u8(out.landmarkKind), landmarkOf: Uint32Array.from(out.landmarkOf),
      summary: { buildings: mainBuildings, target: targetTotal, byFunction, wanted: Object.fromEntries(FUNCTIONS.map((name, f) => [name, wanted[f]])), outbuildings, landmarks, works: siteWorks, parcels: out.parcels.length / 6, trees: out.trees.length / 4, stalls: out.stalls.length / 6, carts: out.carts.length / 6, boats: out.boats.length / 6, extramural: facts.filter((f) => f.extramural).length },
    };
    report(9, 1); return result;
  };
  /** Drained synchronously, for the standalone Lab and checks. */
  L.fabric = function (input) { const it = L.fabricSteps(input); let s; do { s = it.next(); } while (!s.done); return s.value; };

  // A significant structure on its precinct: its kind's composition, along the precinct's longest side, as large
  // as its kind is built and no larger than the ground allows. Parts are [rect, roof].
  function landmark(ring, kind, rnd) {
    const n = ring.length, parts = LANDMARK_PARTS[kind] || LANDMARK_PARTS.hall, size = LANDMARK_SIZE[kind] || LANDMARK_SIZE.hall;
    let lmax = 0, ux = 1, uy = 0; for (let i = 0; i < n; i++) { const a = ring[i], b = ring[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > lmax) { lmax = l; ux = (b[0] - a[0]) / l; uy = (b[1] - a[1]) / l; } }
    const fits = (R) => { if (!pip(ring, R.cx, R.cy)) return false; for (let i = 0; i < n; i++) { const a = ring[i], b = ring[(i + 1) % n]; if (segRect(a[0], a[1], b[0], b[1], R) < 3) return false; } return true; };
    // The middle that stands farthest from the precinct's sides.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of ring) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    let cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, best = -1;
    for (let j = 1; j < 10; j++) for (let i = 1; i < 10; i++) { const x = x0 + (x1 - x0) * i / 10, y = y0 + (y1 - y0) * j / 10; if (!pip(ring, x, y)) continue;
      let d = Infinity; for (let k = 0; k < n; k++) { const a = ring[k], b = ring[(k + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], t = clamp(((x - a[0]) * ex + (y - a[1]) * ey) / (ex * ex + ey * ey || 1), 0, 1); d = Math.min(d, Math.hypot(x - a[0] - t * ex, y - a[1] - t * ey)); }
      if (d > best) { best = d; cx = x; cy = y; } }
    const turn = rnd() < .5 ? 1 : -1;
    let hu = size[0] / 2, hv = size[1] / 2;
    for (let step = 0; step < 24; step++) {
      const vx = -uy * turn, vy = ux * turn, out = [];
      for (const [a, b, c, d, roof] of parts) { const mu = (a + c) / 2 * hu, mv = (b + d) / 2 * hv, R = rect(cx + ux * turn * mu + vx * mv, cy + uy * turn * mu + vy * mv, ux, uy, (c - a) / 2 * hu, (d - b) / 2 * hv); out.push([R, roof]); }
      // The frame: centre, the composition's own axis (its parts' first coordinate) and half extents.
      if (out.every(([R]) => fits(R))) { out.frame = [cx, cy, ux * turn, uy * turn, hu, hv]; return out; }
      hu *= .88; hv *= .88; if (hu < 4 || hv < 3) break;
    }
    return [];
  }

  // ---------------------------------------------------------------- drawing
  // Inks in paint order within each layer. Colours belong to the renderer (CSS classes in Saga,
  // the Lab palette standalone); strokes give their ground width in metres.
  const INKS = ['ground-court', 'ground-garden', 'ground-green', 'ground-yard', 'ground-earth', 'ground-scrub', 'ground-spoil', 'ground-quarry', 'garth', 'garth-path', 'precinct-wall', 'sawpit', 'yard-court', 'yard-garden', 'yard-beds', 'yard-earth', 'bed-row', 'hedge', 'plot', 'tick',
    'tuft', 'rock-shade', 'rock', 'rock-light', 'step', 'gate', 'deck', 'plank', 'piling', 'quay-coping', 'quay-joint', 'quay-face', 'mooring-post', 'mooring-top', 'shadow', 'tree-shadow',
    ...MATERIALS.flatMap((m) => [0, 1, 2].map((t) => 'roof-' + m + '-' + t)), 'plan', 'plan-minor', 'plan-landmark', 'weather-light', 'weather-dark', 'course', 'course-thatch', 'hatch', 'shade-edge', 'edge', 'ridge', 'chimney', 'chimney-top',
    'arcade', 'column', 'keep-top', 'crenel', 'curtain-walk', 'passage', 'spire-shadow', 'spire-0', 'spire-1', 'spire-2', 'plan-line', 'stall-table', 'goods-0', 'goods-1', 'goods-2', 'stall-0', 'stall-1', 'stall-2', 'stall-3', 'stall-4', 'stall-shade', 'stall-stripe', 'stall-ridge',
    'cart', 'cargo', 'crate', 'crate-top', 'barrel', 'barrel-top', 'sack', 'woodpile', 'log-end', 'wheel', 'crane-jib', 'crane-hook', 'log', 'stone', 'clamp', 'boat', 'boat-dark', 'boat-red', 'boat-deck', 'thwart', 'cover', 'sail', 'mast',
    'well-basin', 'well', 'well-rim', 'well-spout', 'tree-0', 'tree-1', 'tree-2', 'tree-dark', 'tree-light'];
  const STROKE = { plot: .22, edge: .28, ridge: .32, 'well-rim': .5, 'bed-row': .35, plank: .12, course: .1, 'course-thatch': .14, hatch: .12, hedge: .55, 'stall-stripe': .45, 'stall-ridge': .14,
    'garth-path': 1, 'precinct-wall': .9, tick: .14, tuft: .12, 'quay-joint': .08, 'quay-face': .3, 'shade-edge': .5, arcade: .3, 'curtain-walk': 1.1, 'plan-line': .14, 'log-end': .1, 'crane-jib': .4, thwart: .12, sail: .32 };
  const INK = Object.fromEntries(INKS.map((n, i) => [n, i]));
  const ROOF = MATERIALS.map((m) => [0, 1, 2].map((t) => INK['roof-' + m + '-' + t]));
  const GROUND_INK = [INK['ground-court'], INK['ground-garden'], INK['ground-green'], INK['ground-yard'], INK['ground-earth'], INK['ground-scrub'], INK['ground-spoil'], INK['ground-quarry']];
  const WORK_INK = [INK.log, INK.stone, INK.sawpit];
  const YARD_INK = [INK['yard-court'], INK['yard-garden'], INK['yard-garden'], INK['yard-beds'], INK['yard-earth']];
  // Pixels per metre at which detail appears: roof facets and shadows, then lines, stalls and carts, then roof courses.
  // Close-up props (goods, rocks, posts) appear between the line and the course detail.
  const DETAIL = { facets: .18, lines: .45, props: 1.8, courses: 3 };
  // Half a pixel: a tree whose crown is smaller is not drawn at that reading.
  const SPECK = .25;
  /** How a cartographic style draws the same fabric: presentation switches only, never geometry. `roofs` is 'shaded' (three
   * tones by facet), 'flat' (one tone per covering) or 'plan' (footprints by form, for a survey); `edges` and `plots` are 'lines'
   * (from the line detail), 'facets' (from the facet detail) or 'none'; `courses` draws tile and thatch courses close up, and
   * `weather` a light or dark wash on some roofs; `hatch` hatches landmark footprints; `coverage` draws a distant reading as each
   * pixel's share of roof or crown (a sink's `splat`) multiplied by its value, rather than as single-tone shapes. Close up (from
   * the line detail), `crowns` draws a tree as a lobed crown lit from the light with a shaded side, `chimneys` stands a chimney
   * on some ridges (from the course detail), `hedges` edges garden plots, and `awnings` stripes market stalls along a ridge.
   * `props` draws goods in working yards, doorsteps, yard gates and stones and tufts in rough grass (from the prop detail).
   * `ornaments` draws a landmark's own detail from its composition: 'illustrated' (a crossing tower, a cloister walk round its
   * garth, a keep's platform and wall walks, a court's fountain and gateway, a market hall's arcade and a churchyard wall),
   * 'atlas' (the churchyard wall, garth and fountain only) or 'survey' (outlines of garth and walk, and crossing and keep marked
   * by diagonals); `waterfront` draws quay faces the same three ways (stone coping, mooring posts and cranes; a face line; a face
   * line with posts) and `boats` 'varied' draws boats as rowing, fishing and cargo boats by their own hash. `ticks` marks each
   * plot's street corners for a survey and `shade` darkens the edges of each footprint away from the light for an atlas.
   * The default is the accepted drawing the Lab shows. */
  const STYLE = { shadows: true, treeShadows: true, roofs: 'shaded', edges: 'lines', ridges: true, plots: 'lines', beds: true, courses: false, weather: false, hatch: false, stalls: true, coverage: 0, crowns: false, chimneys: false, hedges: false, awnings: false,
    props: false, ornaments: 'none', waterfront: 'none', boats: 'plain', ticks: false, shade: false };
  /** A part's or tree's own small hash, for presentation choices that must not draw from any generation stream. */
  const hashOf = (i, salt) => (Math.imul((i + 1) ^ Math.imul(salt, 0x27d4eb2d), 0x9e3779b1) >>> 0) / 4294967296;
  L.FABRIC.INKS = INKS; L.FABRIC.STROKE = STROKE; L.FABRIC.DETAIL = DETAIL; L.FABRIC.STYLE = STYLE;
  /** Layers drawn in order beneath one another across all chunks: ground, shadows, roofs, trees. */
  L.FABRIC.LAYERS = 4;
  const range = (n) => { const a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = i; return a; };
  /** The surface of a public way by its class (1 lane, 2 street, 3 main), the prosperity of the City (0–3) and
   * whether it lies outside the City's walls: flagstone, cobbles, gravel or beaten earth. */
  L.streetSurface = function (cls, prosperity, extramural) {
    const p = Math.max(0, (prosperity | 0) - (extramural ? 2 : 0));
    if (cls >= 3) return p >= 3 ? 'flag' : p >= 1 ? 'cobble' : 'gravel';
    if (cls === 2) return p >= 2 ? 'cobble' : p === 1 ? 'gravel' : 'dirt';
    return p >= 3 ? 'cobble' : p === 2 ? 'gravel' : 'dirt';
  };
  /** Every item of a fabric as one chunk. Saga splits fabrics spatially (`L.fabricChunks`). */
  L.fabricAll = (F) => ({ grounds: range(F.grounds.kind.length), parcels: range(F.yard.length), parts: range(F.roof.length), trees: range(F.trees.length / 4), stalls: range(F.stallColour.length), carts: range(F.carts.length / 6), wells: range(F.wells.length / 3), docks: range(F.docks.length / 6), boats: range(F.boats.length / 6), cargo: range(F.cargo.length / 6), works: range((F.works || []).length / 6), clamps: range((F.clamps || []).length / 3), props: range((F.propKind || []).length), quays: range((F.quayEdges || []).length / 5), landmarks: range((F.landmarkKind || []).length) });
  /** Items grouped in square cells of `size` metres by where they stand, each with the box of everything it draws. */
  L.fabricChunks = function (F, size) {
    const cells = new Map(), get = (x, y) => { const k = Math.floor(x / size) + ',' + Math.floor(y / size); let c = cells.get(k); if (!c) { c = { grounds: [], parcels: [], parts: [], trees: [], stalls: [], carts: [], wells: [], docks: [], boats: [], cargo: [], works: [], clamps: [], props: [], quays: [], landmarks: [], box: [Infinity, Infinity, -Infinity, -Infinity] }; cells.set(k, c); } return c; };
    const grow = (c, x0, y0, x1, y1) => { const b = c.box; if (x0 < b[0]) b[0] = x0; if (y0 < b[1]) b[1] = y0; if (x1 > b[2]) b[2] = x1; if (y1 > b[3]) b[3] = y1; };
    const g = F.grounds;
    for (let i = 0; i < g.kind.length; i++) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let j = g.offsets[i]; j < g.offsets[i + 1]; j += 2) { const x = g.coords[j], y = g.coords[j + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } const c = get((x0 + x1) / 2, (y0 + y1) / 2); c.grounds.push(i); grow(c, x0, y0, x1, y1); }
    const rects = (arr, list, pad) => { for (let i = 0; i * 6 < arr.length; i++) { const o = i * 6, r = Math.hypot(arr[o + 4], arr[o + 5]) + pad, c = get(arr[o], arr[o + 1]); c[list].push(i); grow(c, arr[o] - r, arr[o + 1] - r, arr[o] + r, arr[o + 1] + r); } };
    rects(F.parcels, 'parcels', 0); rects(F.parts, 'parts', 6); rects(F.stalls, 'stalls', 0); rects(F.carts, 'carts', 0); rects(F.docks, 'docks', 2); rects(F.boats, 'boats', 2); rects(F.cargo, 'cargo', 0); if (F.works) rects(F.works, 'works', 0);
    // A crane's jib reaches over the water beyond its housing; a quay face is drawn along its stretch, a landmark's detail over its frame.
    if (F.props) rects(F.props, 'props', 7); if (F.landmarks) rects(F.landmarks, 'landmarks', 4);
    for (let i = 0; F.quayEdges && i * 5 < F.quayEdges.length; i++) { const Q = F.quayEdges, o = i * 5, c = get((Q[o] + Q[o + 2]) / 2, (Q[o + 1] + Q[o + 3]) / 2); c.quays.push(i); grow(c, Math.min(Q[o], Q[o + 2]) - 5, Math.min(Q[o + 1], Q[o + 3]) - 5, Math.max(Q[o], Q[o + 2]) + 5, Math.max(Q[o + 1], Q[o + 3]) + 5); }
    for (let i = 0; i * 4 < F.trees.length; i++) { const x = F.trees[i * 4], y = F.trees[i * 4 + 1], r = F.trees[i * 4 + 2] * 1.6, c = get(x, y); c.trees.push(i); grow(c, x - r, y - r, x + r, y + r); }
    for (let i = 0; F.clamps && i * 3 < F.clamps.length; i++) { const x = F.clamps[i * 3], y = F.clamps[i * 3 + 1], r = F.clamps[i * 3 + 2] + .5, c = get(x, y); c.clamps.push(i); grow(c, x - r, y - r, x + r, y + r); }
    for (let i = 0; i * 3 < F.wells.length; i++) { const x = F.wells[i * 3], y = F.wells[i * 3 + 1], r = F.wells[i * 3 + 2] + 1, c = get(x, y); c.wells.push(i); grow(c, x - r, y - r, x + r, y + r); }
    const keys = [...cells.keys()].sort();
    return keys.map((key) => { const c = cells.get(key); return { grounds: Uint32Array.from(c.grounds), parcels: Uint32Array.from(c.parcels), parts: Uint32Array.from(c.parts), trees: Uint32Array.from(c.trees), stalls: Uint32Array.from(c.stalls), carts: Uint32Array.from(c.carts), wells: Uint32Array.from(c.wells), docks: Uint32Array.from(c.docks), boats: Uint32Array.from(c.boats), cargo: Uint32Array.from(c.cargo), works: Uint32Array.from(c.works), clamps: Uint32Array.from(c.clamps), props: Uint32Array.from(c.props), quays: Uint32Array.from(c.quays), landmarks: Uint32Array.from(c.landmarks), box: c.box }; });
  };
  /** Tile or thatch courses of one part: lines parallel to each eave, across the facet it bounds, `s` metres apart. */
  const courses = (cx, cy, ux, uy, hu, hv, roof, s, emit) => {
    const vx = -uy, vy = ux, P = (a, b) => [cx + ux * a + vx * b, cy + uy * a + vy * b], line = (a, b, c, d) => { const p = P(a, b), q = P(c, d); emit(p[0], p[1], q[0], q[1]); };
    for (let d = s; d < hv - s * .4; d += s) { const v = hv - d, l = roof === 0 ? hu : hu - d; if (l <= 0) break; line(-l, v, l, v); line(-l, -v, l, -v); }
    if (roof !== 0) for (let d = s; d < hv - s * .4; d += s) { const u = hu - d, w = hv - d; if (w <= 0) break; line(u, -w, u, w); line(-u, -w, -u, w); }
  };
  /** Draws one layer of one chunk into a sink at `k` pixels per metre, in a cartographic `style` (see `STYLE`). The sink receives
   * `move(ink, x, y)`, `line(x, y)`, `close()`, `dot(ink, x, y, r)` and `seg(ink, ax, ay, bx, by)` in metres, and where it has one,
   * `splat(ink, x, y, ex, ey, area)`: an item's area spread evenly over its box of half extents `ex`, `ey`. */
  L.drawFabric = function (F, C, layer, k, sink, style) {
    const S = style ? Object.assign({}, STYLE, style) : STYLE, cover = S.coverage > 0 && typeof sink.splat === 'function';
    const quad = (ink, A, o) => { const cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], a = ux * hu, b = uy * hu, c = -uy * hv, d = ux * hv;
      sink.move(ink, cx - a - c, cy - b - d); sink.line(cx + a - c, cy + b - d); sink.line(cx + a + c, cy + b + d); sink.line(cx - a + c, cy - b + d); sink.close(); };
    const outline = (ink, A, o) => { const cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], a = ux * hu, b = uy * hu, c = -uy * hv, d = ux * hv;
      sink.seg(ink, cx - a - c, cy - b - d, cx + a - c, cy + b - d); sink.seg(ink, cx + a - c, cy + b - d, cx + a + c, cy + b + d); sink.seg(ink, cx + a + c, cy + b + d, cx - a + c, cy - b + d); sink.seg(ink, cx - a + c, cy - b + d, cx - a - c, cy - b - d); };
    const splat = (ink, A, o) => { const ux = Math.abs(A[o + 2]), uy = Math.abs(A[o + 3]), hu = A[o + 4], hv = A[o + 5]; sink.splat(ink, A[o], A[o + 1], ux * hu + uy * hv, uy * hu + ux * hv, 4 * hu * hv); };
    const at = (v) => v === 'lines' ? DETAIL.lines : v === 'facets' ? DETAIL.facets : Infinity;
    // A survey draws a footprint by its form: ordinary buildings, outbuildings and works, and landmarks.
    const planInk = (i) => { const form = F.buildings.form[F.owner[i]]; return form === 2 ? INK['plan-landmark'] : form === 0 ? INK.plan : INK['plan-minor']; };
    const P = F.parts, A6 = (x, y, ux, uy, hu, hv) => [x, y, ux, uy, hu, hv];
    const facet = (inks) => (ring, fx, fy) => { sink.move(inks[L.roofTone(fx, fy)], ring[0][0], ring[0][1]); for (let j = 1; j < ring.length; j++) sink.line(ring[j][0], ring[j][1]); sink.close(); };
    // A landmark's frame (its composition's centre, axis and half extents; see `landmark`), a point (a, b) of it from -1 to 1,
    // and a box of it from (a0, b0) to (a1, b1) drawn in by `inset` metres.
    const frame = (i) => { const A = F.landmarks, o = i * 6; return { cx: A[o], cy: A[o + 1], ux: A[o + 2], uy: A[o + 3], hu: A[o + 4], hv: A[o + 5], kind: F.landmarkKind[i], b: F.landmarkOf[i] }; };
    const fp = (R, a, b) => [R.cx + R.ux * a * R.hu - R.uy * b * R.hv, R.cy + R.uy * a * R.hu + R.ux * b * R.hv];
    const fbox = (R, a0, b0, a1, b1, inset) => { const [x, y] = fp(R, (a0 + a1) / 2, (b0 + b1) / 2); return A6(x, y, R.ux, R.uy, Math.max(.2, (a1 - a0) / 2 * R.hu - (inset || 0)), Math.max(.2, (b1 - b0) / 2 * R.hv - (inset || 0))); };
    // A monastery's cloister: the court between its ranges, and the covered walk round its garth.
    const CLOISTER = [-.72, -.6, -.18, .5], walkOf = (R) => clamp(Math.min(.27 * R.hu, .55 * R.hv) * .3, 1.4, 2.8);
    const diagonals = (ink, A) => { const [x, y, ux, uy, hu, hv] = A, vx = -uy, vy = ux; sink.seg(ink, x - ux * hu - vx * hv, y - uy * hu - vy * hv, x + ux * hu + vx * hv, y + uy * hu + vy * hv); sink.seg(ink, x - ux * hu + vx * hv, y - uy * hu + vy * hv, x + ux * hu - vx * hv, y + uy * hu - vy * hv); };
    const fountain = (x, y, r, rich) => { if (rich) sink.dot(INK['well-basin'], x, y, r + .55); sink.dot(INK.well, x, y, r); sink.dot(INK['well-rim'], x, y, r * .55); if (rich) sink.dot(INK['well-spout'], x, y, Math.max(.25, r * .18)); };
    if (layer === 0) {
      const g = F.grounds;
      for (const i of C.grounds) { const o = g.offsets[i], e = g.offsets[i + 1]; sink.move(GROUND_INK[F.presentationGround?.[i] ?? g.kind[i]], g.coords[o], g.coords[o + 1]); for (let j = o + 2; j < e; j += 2) sink.line(g.coords[j], g.coords[j + 1]); sink.close(); }
      for (const i of C.works || []) if (F.workKind[i] === WORK.sawpit) quad(INK.sawpit, F.works, i * 6);
      // Yards are finer than a pixel at a distant reading; the block's own ground carries them.
      if (k >= DETAIL.facets) for (const i of C.parcels) quad(YARD_INK[F.presentationYard?.[i] ?? F.yard[i]] ?? INK['yard-court'], F.parcels, i * 6);
      // Kitchen-garden beds in rows down the plot.
      if (S.beds && k >= DETAIL.lines) for (const i of C.parcels) { if ((F.presentationYard?.[i] ?? F.yard[i]) !== YARD.beds) continue; const A = F.parcels, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux;
        for (let t = -hu + .9; t < hu - .4; t += 1.3) sink.seg(INK['bed-row'], cx + ux * t - vx * hv * .2, cy + uy * t - vy * hv * .2, cx + ux * t + vx * hv * .92, cy + uy * t + vy * hv * .92); }
      // Hedges round garden plots: the plot's whole edge, drawn just inside it.
      if (S.hedges && k >= DETAIL.lines) for (const i of C.parcels) { const y = F.presentationYard?.[i] ?? F.yard[i]; if (y !== YARD.garden && y !== YARD.beds) continue; const A = F.parcels, o = i * 6;
        const shrunk = [A[o], A[o + 1], A[o + 2], A[o + 3], Math.max(.3, A[o + 4] - .3), Math.max(.3, A[o + 5] - .3)]; outline(INK.hedge, shrunk, 0); }
      // Piers: plank decks over their pilings.
      for (const i of C.docks) quad(INK.deck, F.docks, i * 6);
      if (k >= DETAIL.facets) for (const i of C.docks) { const A = F.docks, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux;
        for (let t = -hu + 1.5; t < hu; t += 3.2) for (const sd of [-1, 1]) sink.dot(INK.piling, cx + ux * t + vx * sd * (hv + .15), cy + uy * t + vy * sd * (hv + .15), .4);
        if (k >= DETAIL.lines) for (let t = -hu + .55; t < hu; t += 1.1) sink.seg(INK.plank, cx + ux * t - vx * hv, cy + uy * t - vy * hv, cx + ux * t + vx * hv, cy + uy * t + vy * hv); }
      // A plot's sides and back; its front is the street line.
      if (k >= at(S.plots)) for (const i of C.parcels) { const A = F.parcels, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux;
        sink.seg(INK.plot, cx - ux * hu - vx * hv, cy - uy * hu - vy * hv, cx - ux * hu + vx * hv, cy - uy * hu + vy * hv); sink.seg(INK.plot, cx - ux * hu + vx * hv, cy - uy * hu + vy * hv, cx + ux * hu + vx * hv, cy + uy * hu + vy * hv); sink.seg(INK.plot, cx + ux * hu + vx * hv, cy + uy * hu + vy * hv, cx + ux * hu - vx * hv, cy + uy * hu - vy * hv); }
      // A survey marks each plot's two street corners with a short slash across the street line.
      if (S.ticks && k >= DETAIL.lines) for (const i of C.parcels) { const A = F.parcels, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux, dx = (ux - vx) * .5, dy = (uy - vy) * .5;
        for (const s of [-1, 1]) { const x = cx + ux * hu * s - vx * hv, y = cy + uy * hu * s - vy * hv; sink.seg(INK.tick, x - dx, y - dy, x + dx, y + dy); } }
      if (S.ornaments !== 'none' && k >= DETAIL.lines) {
        // A churchyard wall round a temple's or monastery's green (no other precinct has one).
        const g = F.grounds; for (const i of C.grounds) if (g.kind[i] === GROUND.green) { const o = g.offsets[i], e = g.offsets[i + 1], ink = S.ornaments === 'survey' ? INK['plan-line'] : INK['precinct-wall'];
          for (let j = o; j < e; j += 2) { const n = j + 2 < e ? j + 2 : o; sink.seg(ink, g.coords[j], g.coords[j + 1], g.coords[n], g.coords[n + 1]); } }
        for (const i of C.landmarks || []) { const R = frame(i);
          // A cloister garth: grass within the walk, crossed by two paths to a well in its middle; a survey outlines it.
          if (R.kind === 3) { const G = fbox(R, ...CLOISTER, walkOf(R));
            if (S.ornaments === 'survey') outline(INK['plan-line'], G, 0);
            else { quad(INK.garth, G, 0); if (S.ornaments === 'illustrated') { const [x, y, ux, uy, hu, hv] = G; sink.seg(INK['garth-path'], x - ux * hu, y - uy * hu, x + ux * hu, y + uy * hu); sink.seg(INK['garth-path'], x + uy * hv, y - ux * hv, x - uy * hv, y + ux * hv); fountain(x, y, Math.min(1.1, hu * .25, hv * .25), true); } } }
          // A hall's court: a fountain in its middle.
          if (R.kind === 1 && S.ornaments !== 'survey') { const [x, y] = fp(R, 0, 0); fountain(x, y, clamp(Math.min(.6 * R.hu, .5 * R.hv) * .16, 1, 2.4), S.ornaments === 'illustrated'); }
        } }
      // Close-up props on the ground: a step before a door, a gate to a yard, stones and tufts in rough grass.
      if (S.props && k >= DETAIL.props) for (const i of C.props || []) { const kind = F.propKind[i], A = F.props, o = i * 6, x = A[o], y = A[o + 1], r = A[o + 4];
        if (kind === PROP.step || kind === PROP.gate) { if (k >= DETAIL.courses) quad(kind === PROP.step ? INK.step : INK.gate, A, o); }
        else if (kind === PROP.rock) { sink.dot(INK['rock-shade'], x - LIGHT[0] * r * .28, y - LIGHT[1] * r * .28, r); sink.dot(INK.rock, x, y, r * .86); sink.dot(INK['rock-light'], x + LIGHT[0] * r * .32, y + LIGHT[1] * r * .32, r * .42); }
        else if (kind === PROP.tuft) for (const a of [-.55, 0, .55]) { const t = a + (hashOf(i, 3) - .5) * .4, l = r * (a ? .8 : 1); sink.seg(INK.tuft, x + a * .12, y, x + a * .12 + Math.sin(t) * l, y - Math.cos(t) * l); } }
      // Quay faces: stone coping along the water with its joints, the face itself and mooring posts (Illustrated); a face line for
      // an atlas; a face line with its posts for a survey. The face lies at the water's side of the drawn quay.
      if (S.waterfront !== 'none' && k >= DETAIL.lines) for (const i of C.quays || []) { const Q = F.quayEdges, o = i * 5, ax = Q[o], ay = Q[o + 1], bx = Q[o + 2], by = Q[o + 3], side = Q[o + 4], len = Math.hypot(bx - ax, by - ay); if (len < .5) continue;
        const ux = (bx - ax) / len, uy = (by - ay) / len, wx = -uy * side, wy = ux * side, at = (t, off) => [ax + ux * t + wx * off, ay + uy * t + wy * off], FACE = 3.9;
        if (S.waterfront === 'illustrated') { const [x, y] = at(len / 2, FACE - .38); quad(INK['quay-coping'], A6(x, y, ux, uy, len / 2, .38), 0);
          if (k >= DETAIL.courses) for (let t = .7; t < len; t += 1.4) { const p = at(t, FACE - .76), q = at(t, FACE); sink.seg(INK['quay-joint'], p[0], p[1], q[0], q[1]); } }
        const p = at(0, FACE), q = at(len, FACE); sink.seg(INK['quay-face'], p[0], p[1], q[0], q[1]);
        if (S.waterfront !== 'atlas' && k >= DETAIL.props) for (let t = 1.5 + hashOf(i, 5) * 4; t < len - 1; t += 7 + hashOf(i * 31 + Math.round(t), 9) * 5) { const [x, y] = at(t, FACE - 1.1); sink.dot(INK['mooring-post'], x, y, .26); if (S.waterfront === 'illustrated') sink.dot(INK['mooring-top'], x + LIGHT[0] * .07, y + LIGHT[1] * .07, .13); } }
    } else if (layer === 1) {
      if (k < DETAIL.facets && !cover) return;
      // With coverage, a distant wood's crowns and their shadows are its shading, pixel by pixel.
      if (S.treeShadows) for (const i of C.trees) { if (F.hiddenTrees?.[i]) continue; const T = F.trees, r = T[i * 4 + 2], x = T[i * 4] - LIGHT[0] * r * .55, y = T[i * 4 + 1] - LIGHT[1] * r * .55;
        // Under a quarter of a pixel a shadow's offset cannot show: the crown's own coverage is the wood's tone.
        if (cover && r * k < .6) { if (r * k >= .25) sink.splat(INK['tree-shadow'], x, y, r, r, Math.PI * r * r); } else if (k >= DETAIL.facets) sink.dot(INK['tree-shadow'], x, y, r); }
      if (k < DETAIL.facets || !S.shadows) return;
      // A shadow falls away from the light by the building's height.
      for (const i of C.parts) { const o = i * 6, h = (F.storeys[i] * 3 + 2) * .32, cx = P[o] - LIGHT[0] * h, cy = P[o + 1] - LIGHT[1] * h, ux = P[o + 2], uy = P[o + 3], hu = P[o + 4], hv = P[o + 5], a = ux * hu, b = uy * hu, c = -uy * hv, d = ux * hv;
        sink.move(INK.shadow, cx - a - c, cy - b - d); sink.line(cx + a - c, cy + b - d); sink.line(cx + a + c, cy + b + d); sink.line(cx - a + c, cy - b + d); sink.close(); }
      if (S.awnings) for (const i of C.stalls) { const A = F.stalls, o = i * 6; quad(INK.shadow, [A[o] - LIGHT[0] * .7, A[o + 1] - LIGHT[1] * .7, A[o + 2], A[o + 3], A[o + 4], A[o + 5]], 0); }
      for (const i of C.docks) { const A = F.docks, o = i * 6, cx = A[o] - LIGHT[0] * 1.2, cy = A[o + 1] - LIGHT[1] * 1.2, ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], a = ux * hu, b = uy * hu, c = -uy * hv, d = ux * hv;
        sink.move(INK.shadow, cx - a - c, cy - b - d); sink.line(cx + a - c, cy + b - d); sink.line(cx + a + c, cy + b + d); sink.line(cx - a + c, cy - b + d); sink.close(); }
      // Goods and barrows cast a short shadow, a crane's housing a longer one.
      if (k >= DETAIL.props) for (const i of C.props || []) { const kind = F.propKind[i], crane = kind === PROP.crane; if (crane ? S.waterfront !== 'illustrated' : !S.props || kind > PROP.barrow) continue;
        const A = F.props, o = i * 6, h = crane ? 2.4 : .32, x = A[o] - LIGHT[0] * h, y = A[o + 1] - LIGHT[1] * h; if (kind === PROP.barrel) sink.dot(INK.shadow, x, y, A[o + 4]); else quad(INK.shadow, A6(x, y, A[o + 2], A[o + 3], A[o + 4], A[o + 5]), 0); }
    } else if (layer === 2) {
      const plan = S.roofs === 'plan', flat = S.roofs === 'flat';
      // A distant reading draws each roof in its covering's middle tone: together they colour the built-up ground. With coverage,
      // each pixel takes the share of it that roofs cover, so sub-pixel roofs read as the mass they form, not as speckle.
      if (k < DETAIL.facets) { for (const i of C.parts) { const ink = plan ? planInk(i) : ROOF[F.material[i]][1]; if (cover) splat(ink, P, i * 6); else quad(ink, P, i * 6); } return; }
      if (plan || flat) for (const i of C.parts) quad(plan ? planInk(i) : ROOF[F.material[i]][1], P, i * 6);
      else for (const i of C.parts) { const o = i * 6, inks = ROOF[F.material[i]];
        L.roofFacets(P[o], P[o + 1], P[o + 2], P[o + 3], P[o + 4], P[o + 5], F.roof[i], (ring, fx, fy) => { sink.move(inks[L.roofTone(fx, fy)], ring[0][0], ring[0][1]); for (let j = 1; j < ring.length; j++) sink.line(ring[j][0], ring[j][1]); sink.close(); }); }
      // Weathering: a light or a dark wash on some roofs, by the part's own index, so neighbouring roofs of one covering differ.
      if (S.weather && !plan) for (const i of C.parts) { const w = (Math.imul(i + 1, 0x9e3779b1) >>> 0) % 7; if (w < 2) quad(w ? INK['weather-dark'] : INK['weather-light'], P, i * 6); }
      if (S.courses && !plan && k >= DETAIL.courses) for (const i of C.parts) { const o = i * 6, thatch = F.material[i] === M.thatch, ink = thatch ? INK['course-thatch'] : INK.course;
        courses(P[o], P[o + 1], P[o + 2], P[o + 3], P[o + 4], P[o + 5], F.roof[i], thatch ? 1.25 : .8, (ax, ay, bx, by) => sink.seg(ink, ax, ay, bx, by)); }
      // Landmark footprints hatched across their parts.
      if (S.hatch && k >= DETAIL.lines) for (const i of C.parts) { if (F.buildings.form[F.owner[i]] !== 2) continue; const o = i * 6, cx = P[o], cy = P[o + 1], ux = P[o + 2], uy = P[o + 3], hu = P[o + 4], hv = P[o + 5], vx = -uy, vy = ux;
        for (let t = -hu + 1.2; t < hu; t += 1.6) sink.seg(INK.hatch, cx + ux * t - vx * hv, cy + uy * t - vy * hv, cx + ux * t + vx * hv, cy + uy * t + vy * hv); }
      if (k >= at(S.edges)) for (const i of C.parts) outline(INK.edge, P, i * 6);
      if (S.ridges && !plan && k >= DETAIL.lines) for (const i of C.parts) { const o = i * 6; L.roofLines(P[o], P[o + 1], P[o + 2], P[o + 3], P[o + 4], P[o + 5], F.roof[i], (ax, ay, bx, by) => sink.seg(INK.ridge, ax, ay, bx, by)); }
      // Chimneys: on about one roof in three, a stack on the ridge a third of the way along it.
      if (S.chimneys && !plan && k >= DETAIL.courses) for (const i of C.parts) { const o = i * 6, hu = P[o + 4], hv = P[o + 5]; if (hu * hv < 12 || F.material[i] === M.thatch || hashOf(i, 7) > .36) continue;
        const t = (hashOf(i, 11) < .5 ? -1 : 1) * (F.roof[i] === 0 ? hu * .55 : Math.max(0, hu - hv) * .8), cx = P[o] + P[o + 2] * t, cy = P[o + 1] + P[o + 3] * t;
        quad(INK.chimney, [cx, cy, P[o + 2], P[o + 3], .45, .4], 0); sink.dot(INK['chimney-top'], cx, cy, .18); }
      // An atlas's shaded edges: the sides of each footprint that face away from the light, drawn just outside it.
      if (S.shade && k >= DETAIL.lines) for (const i of C.parts) { const o = i * 6, cx = P[o], cy = P[o + 1], ux = P[o + 2], uy = P[o + 3], hu = P[o + 4], hv = P[o + 5], vx = -uy, vy = ux;
        for (const [nx, ny, h, w] of [[ux, uy, hu, hv], [-ux, -uy, hu, hv], [vx, vy, hv, hu], [-vx, -vy, hv, hu]]) { if (nx * LIGHT[0] + ny * LIGHT[1] > -.2) continue; const tx = -ny, ty = nx, mx = cx + nx * (h + .25), my = cy + ny * (h + .25);
          sink.seg(INK['shade-edge'], mx - tx * w, my - ty * w, mx + tx * w, my + ty * w); } }
      // A landmark's own detail, from its composition's frame and parts.
      if (S.ornaments !== 'none' && k >= DETAIL.lines) for (const i of C.landmarks || []) { const R = frame(i), first = F.buildings.first[R.b], count = F.buildings.count[R.b], rich = S.ornaments === 'illustrated', survey = S.ornaments === 'survey';
        // A temple's crossing tower where nave and transepts meet, leaded, with its shadow on the roofs; a survey marks the crossing.
        if (R.kind === 2) { const s = Math.min(.15 * R.hu, .34 * R.hv), [x, y] = fp(R, .24, 0), T = A6(x, y, R.ux, R.uy, s, s);
          if (survey) diagonals(INK['plan-line'], T);
          else if (rich) { quad(INK['spire-shadow'], A6(x - LIGHT[0] * s * .8, y - LIGHT[1] * s * .8, R.ux, R.uy, s, s), 0); L.roofFacets(x, y, R.ux, R.uy, s, s, 2, facet([INK['spire-0'], INK['spire-1'], INK['spire-2']]));
            outline(INK.edge, T, 0); L.roofLines(x, y, R.ux, R.uy, s, s, 2, (ax, ay, bx, by) => sink.seg(INK.ridge, ax, ay, bx, by)); } }
        // A monastery's cloister walk: a lean-to round the garth, sloping to it, with its arcade and columns; a survey outlines it.
        if (R.kind === 3 && !survey && rich) { const C4 = fbox(R, ...CLOISTER), walk = walkOf(R), [x, y, ux, uy, hu, hv] = C4, vx = -uy, vy = ux, inks = ROOF[F.material[first]];
          const strip = (u0, v0, u1, v1, nx, ny) => quad(inks[L.roofTone(nx, ny)], A6(x + ux * (u0 + u1) / 2 + vx * (v0 + v1) / 2, y + uy * (u0 + u1) / 2 + vy * (v0 + v1) / 2, ux, uy, (u1 - u0) / 2, (v1 - v0) / 2), 0);
          strip(-hu, -hv, -hu + walk, hv, ux, uy); strip(hu - walk, -hv, hu, hv, -ux, -uy); strip(-hu + walk, -hv, hu - walk, -hv + walk, vx, vy); strip(-hu + walk, hv - walk, hu - walk, hv, -vx, -vy);
          const G = A6(x, y, ux, uy, hu - walk, hv - walk); outline(INK.arcade, G, 0);
          if (k >= DETAIL.courses) for (const [a0, b0, a1, b1] of [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]]) { const gx = G[4], gy = G[5], l = Math.hypot((a1 - a0) * gx, (b1 - b0) * gy), n = Math.max(1, Math.round(l / 2.2));
            for (let j = 0; j < n; j++) { const f = j / n, a = (a0 + (a1 - a0) * f) * gx, b = (b0 + (b1 - b0) * f) * gy; sink.dot(INK.column, x + ux * a + vx * b, y + uy * a + vy * b, .22); } } }
        // A stronghold: its keep and towers as stone platforms behind a parapet of merlons, its curtains with a wall walk along
        // them; a survey marks the keep.
        if (R.kind === 4) for (let p = first; p < first + count; p++) { const o = p * 6, cx = P[o], cy = P[o + 1], ux = P[o + 2], uy = P[o + 3], hu = P[o + 4], hv = P[o + 5], vx = -uy, vy = ux;
          if (F.roof[p] === 2) { if (survey) { if (hu * hv > 40) { outline(INK['plan-line'], A6(cx, cy, ux, uy, hu*.65, hv*.65), 0); diagonals(INK['plan-line'], A6(cx, cy, ux, uy, hu*.65, hv*.65)); } continue; }
            quad(INK['keep-top'], A6(cx, cy, ux, uy, Math.max(.2,hu - .7), Math.max(.2,hv - .7)), 0);
            if(hu*hv>40) { const top=A6(cx,cy,ux,uy,hu*.65,hv*.65); if(rich) L.roofFacets(...top,1,facet(ROOF[F.material[p]])); else quad(ROOF[F.material[p]][1],top,0); outline(INK.edge,top,0); }
            if(!rich) continue;
            if (k >= DETAIL.courses) for (const [a0, b0, a1, b1] of [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]]) { const l = Math.hypot((a1 - a0) * hu, (b1 - b0) * hv), n = Math.max(2, Math.round(l / 1.5));
              for (let j = 0; j < n; j++) { const f = (j + .5) / n, a = (a0 + (a1 - a0) * f) * (hu - .35), b = (b0 + (b1 - b0) * f) * (hv - .35); quad(INK.crenel, A6(cx + ux * a + vx * b, cy + uy * a + vy * b, ux, uy, .3, .3), 0); } } }
          else if (rich && hv < hu * .25) sink.seg(INK['curtain-walk'], cx - ux * hu, cy - uy * hu, cx + ux * hu, cy + uy * hu); }
        // A hall's gateway: a passage through the range on its forward side into the court.
        if (R.kind === 1 && rich) { const [x, y] = fp(R, 0, -.75), w = Math.min(1.8, .1 * R.hu), d = .25 * R.hv + .3, vx = -R.uy, vy = R.ux; quad(INK.passage, A6(x, y, R.ux, R.uy, w, d), 0);
          for (const s of [-1, 1]) sink.seg(INK.edge, x + R.ux * w * s - vx * d, y + R.uy * w * s - vy * d, x + R.ux * w * s + vx * d, y + R.uy * w * s + vy * d); }
      }
      // Role-specific architecture, bounded by each existing part. No ground, allocation or random draws.
      if (k >= DETAIL.lines) for (const i of C.parts) {
        const b = F.owner[i], fn = F.buildings.fn[b]; if (fn === FN.residential || fn === FN.outbuilding) continue;
        const o=i*6, x=P[o], y=P[o+1], ux=P[o+2], uy=P[o+3], hu=P[o+4], hv=P[o+5];
        if (Math.min(hu,hv)*k < 2 || Math.min(hu,hv)<1) continue;
        const point=(a,b)=>[x+ux*hu*a-uy*hv*b,y+uy*hu*a+ux*hv*b];
        const stroke=plan?INK['plan-line']:INK.edge;
        const line=(a,b,c,d)=>sink.seg(stroke,...point(a,b),...point(c,d));
        const box=(a,b,w,h,ink)=>{ const q=point(a,b), A=A6(q[0],q[1],ux,uy,hu*w,hv*h); if(plan) outline(stroke,A,0); else {if(!flat && ink===ROOF[F.material[i]][0]) L.roofFacets(...A,1,facet(ROOF[F.material[i]])); else quad(ink,A,0);outline(stroke,A,0);} };
        const roof=ROOF[F.material[i]][flat?1:0], civic=F.civicKind?.[b] || 0;
        // Loading hoods and paired vents distinguish stores/granaries from domestic gables.
        if(fn===FN.warehouse || civic===4) {
          box(0,-.56,.22,.33,roof); line(-.22,-.89,.22,-.89);
          for(const a of [-.58,.58]) {box(a,0,.12,.22,plan?stroke:INK['chimney-top']);line(a-.1,0,a+.1,0);}
        } else if(fn===FN.workshop) {
          box(-.35,0,.16,.24,INK.chimney); box(.38,0,.27,.18,roof); line(.14,0,.62,0);
        } else if(fn===FN.shop || fn===FN.market) {
          box(0,-.68,.76,.2,roof); for(let a=-.6;a<.7;a+=.3)line(a,-.88,a,-.48);
        } else if(fn===FN.inn || civic===3) {
          for(const a of [-.55,0,.55]) {box(a,-.5,.13,.26,roof);line(a-.13,-.5,a,-.76);line(a,-.76,a+.13,-.5);}
          if(fn===FN.inn) box(.6,.35,.12,.14,INK.chimney);
        } else if(fn===FN.civic) {
          box(0,0,.22,.3,roof);line(-.22,-.3,.22,.3);line(.22,-.3,-.22,.3);
          if(civic===2)for(const a of [-.65,-.4,.4,.65])box(a,-.7,.06,.12,INK.column);
        } else if(fn===FN.religious) {
          // Narrow chapel roofs retain a bell lantern rather than receiving a new tower footprint.
          if(hu*hv>8){box(-.55,0,.15,.24,roof);line(-.7,-.24,-.4,.24);line(-.4,-.24,-.7,.24);}
        } else if(fn===FN.military && F.buildings.form[b]!==2) {
          for(const a of [-.6,0,.6]) {box(a,-.6,.13,.22,roof);box(a,.6,.13,.22,roof);}
        }
      }
      if (S.stalls && S.awnings && k >= DETAIL.lines) for (const i of C.stalls) { const A = F.stalls, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux, tx = cx + vx * (hv + .45), ty = cy + vy * (hv + .45);
        quad(INK['stall-table'], [tx, ty, ux, uy, hu * .8, .42], 0);
        if (k >= DETAIL.courses) for (let t = -hu * .7; t < hu * .7; t += .55) { const g = hashOf(i * 31 + Math.round(t * 4), 17); if (g < .7) sink.dot(INK['goods-' + ((g * 10) % 3 | 0)], tx + ux * t, ty + uy * t, .16 + g * .08); } }
      if (S.stalls) for (const i of C.stalls) quad(INK['stall-' + F.stallColour[i]], F.stalls, i * 6);
      // Awnings close up: a pitched canvas whose side away from the light is in shade, a ridge along it, stripes on about one
      // stall in four, and a table of goods before its front (its left side).
      if (S.stalls && S.awnings && k >= DETAIL.lines) for (const i of C.stalls) { const A = F.stalls, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux;
        const away = vx * LIGHT[0] + vy * LIGHT[1] > 0 ? -1 : 1;
        quad(INK['stall-shade'], [cx + vx * away * hv / 2, cy + vy * away * hv / 2, ux, uy, hu, hv / 2], 0);
        if (hashOf(i, 13) < .27) for (let t = -hu + .55; t < hu - .3; t += 1.1) sink.seg(INK['stall-stripe'], cx + ux * t - vx * hv, cy + uy * t - vy * hv, cx + ux * t + vx * hv, cy + uy * t + vy * hv);
        sink.seg(INK['stall-ridge'], cx - ux * hu, cy - uy * hu, cx + ux * hu, cy + uy * hu); }
      for (const i of C.carts) { quad(INK.cart, F.carts, i * 6); if (!S.props || k < DETAIL.props) continue; const A = F.carts, o = i * 6, x = A[o], y = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux;
        // Close up a cart is its bed within its sides, a wheel at either side and the shafts before it.
        quad(INK['crate-top'], A6(x, y, ux, uy, hu - .16, hv - .16), 0); for (const sd of [-1, 1]) { quad(INK.wheel, A6(x - ux * hu * .1 + vx * sd * (hv + .08), y - uy * hu * .1 + vy * sd * (hv + .08), ux, uy, .45, .09), 0);
          sink.seg(INK['log-end'], x + ux * hu + vx * sd * hv * .55, y + uy * hu + vy * sd * hv * .55, x + ux * (hu + 1.3) + vx * sd * hv * .3, y + uy * (hu + 1.3) + vy * sd * hv * .3); } }
      for (const i of C.cargo) quad(INK.cargo, F.cargo, i * 6);
      // Goods in working yards: crates with their lids, barrels with their heads, sacks, a stack of split logs, a handcart on its
      // wheels; and a crane on a quay, its housing roofed and its jib out over the water.
      if (k >= DETAIL.props) for (const i of C.props || []) { const kind = F.propKind[i], A = F.props, o = i * 6, x = A[o], y = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux;
        if (kind === PROP.crane) { if (S.waterfront === 'none') continue; const jx = x + ux * 6.5, jy = y + uy * 6.5;
          if (S.waterfront === 'illustrated') { L.roofFacets(x, y, ux, uy, hu, hv, 2, facet(ROOF[M.brown])); outline(INK.edge, A, o); sink.seg(INK['crane-jib'], x + ux * hu * .4, y + uy * hu * .4, jx, jy); sink.dot(INK['crane-hook'], jx, jy, .3); }
          else { outline(INK['plan-line'], A, o); sink.seg(INK['plan-line'], x, y, jx, jy); } continue; }
        if (!S.props || kind > PROP.barrow) continue;
        if (kind === PROP.crate) { quad(INK.crate, A, o); if (k >= DETAIL.courses) quad(INK['crate-top'], A6(x, y, ux, uy, hu * .68, hv * .68), 0); }
        else if (kind === PROP.barrel) { sink.dot(INK.barrel, x, y, hu); sink.dot(INK['barrel-top'], x + LIGHT[0] * hu * .14, y + LIGHT[1] * hu * .14, hu * .64); }
        else if (kind === PROP.sacks) { sink.dot(INK.sack, x - ux * hu * .42, y - uy * hu * .42, hv); sink.dot(INK.sack, x + ux * hu * .45, y + uy * hu * .45, hv * .9); }
        else if (kind === PROP.woodpile) { quad(INK.woodpile, A, o); if (k >= DETAIL.courses) for (let t = -hv + .21; t < hv; t += .28) sink.seg(INK['log-end'], x - ux * hu + vx * t, y - uy * hu + vy * t, x + ux * hu + vx * t, y + uy * hu + vy * t); }
        else if (kind === PROP.barrow) { quad(INK.cart, A6(x - ux * hu * .1, y - uy * hu * .1, ux, uy, hu * .8, hv), 0); for (const s of [-1, 1]) quad(INK.wheel, A6(x + ux * hu * .25 + vx * s * (hv + .07), y + uy * hu * .25 + vy * s * (hv + .07), ux, uy, .3, .07), 0);
          if (k >= DETAIL.courses) for (const s of [-1, 1]) sink.seg(INK['log-end'], x - ux * hu * .9 + vx * s * hv * .7, y - uy * hu * .9 + vy * s * hv * .7, x - ux * hu * 1.35 + vx * s * hv * .7, y - uy * hu * 1.35 + vy * s * hv * .7); } }
      // Log stacks, cut stone and charcoal clamps at terminal sites.
      for (const i of C.works || []) if (F.workKind[i] !== WORK.sawpit) quad(WORK_INK[F.workKind[i]], F.works, i * 6);
      for (const i of C.clamps || []) sink.dot(INK.clamp, F.clamps[i * 3], F.clamps[i * 3 + 1], F.clamps[i * 3 + 2]);
      // Boats: a hull pointed at the bow, its open deck within.
      for (const i of C.boats) { const A = F.boats, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hl = A[o + 4], hb = A[o + 5], vx = -uy, vy = ux;
        // Varied close up, by the boat's own hash and size: a double-ended rowing boat with its thwarts, a fishing boat with its mast
        // and furled sail, or a cargo boat with its hold under canvas; hulls tarred, bare or red-brown. Bow either way along its berth.
        if (S.boats === 'varied' && k >= DETAIL.lines) { const h = hashOf(i, 21), type = hl < 4 ? 0 : h < .5 ? 1 : 2, dir = hashOf(i, 22) < .5 ? 1 : -1, hull = [INK.boat, INK['boat-dark'], INK['boat-red']][(hashOf(i, 23) * 3) | 0];
          const B = (a, b, f) => [cx + ux * a * hl * f * dir + vx * b * hb * f, cy + uy * a * hl * f * dir + vy * b * hb * f];
          const shape = type === 0 ? [[-1, 0], [-.55, -1], [.55, -1], [1, 0], [.55, 1], [-.55, 1]] : type === 1 ? [[-1, -.8], [.45, -1], [1, 0], [.45, 1], [-1, .8]] : [[-1, -.9], [.3, -1], [1, 0], [.3, 1], [-1, .9]];
          for (const [ink, f] of [[hull, 1], [INK['boat-deck'], type === 0 ? .74 : .64]]) { const pts = shape.map(([a, b]) => B(a, b, f)); sink.move(ink, pts[0][0], pts[0][1]); for (let j = 1; j < pts.length; j++) sink.line(pts[j][0], pts[j][1]); sink.close(); }
          if (k < DETAIL.props) continue;
          if (type === 0) for (const a of [-.32, .3]) { const p = B(a, -.8, 1), q = B(a, .8, 1); sink.seg(INK.thwart, p[0], p[1], q[0], q[1]); }
          else { if (type === 2) { const [x, y] = B(-.2, 0, 1); quad(INK.cover, A6(x, y, ux * dir, uy * dir, hl * .42, hb * .52), 0); }
            const m = B(type === 1 ? .2 : .42, 0, 1), s = B(type === 1 ? -.7 : -.1, 0, 1); if (type === 1) sink.seg(INK.sail, m[0], m[1], s[0], s[1]); sink.dot(INK.mast, m[0], m[1], .2); }
          continue; }
        for (const [ink, f] of [[INK.boat, 1], [INK['boat-deck'], .62]]) { const P2 = (a, b) => [cx + ux * a * hl * f + vx * b * hb * f, cy + uy * a * hl * f + vy * b * hb * f], pts = [P2(-1, -.8), P2(.45, -1), P2(1, 0), P2(.45, 1), P2(-1, .8)];
          sink.move(ink, pts[0][0], pts[0][1]); for (let j = 1; j < pts.length; j++) sink.line(pts[j][0], pts[j][1]); sink.close(); } }
      for (const i of C.wells) { const W = F.wells, x = W[i * 3], y = W[i * 3 + 1], r = W[i * 3 + 2];
        // Close up in a detailed style, a fountain: a stone basin about the water, a ripple and a spout in its middle.
        if (S.awnings && k >= DETAIL.lines) { sink.dot(INK['well-basin'], x, y, r + .55); sink.dot(INK.well, x, y, r); sink.dot(INK['well-rim'], x, y, r * .55); sink.dot(INK['well-spout'], x, y, Math.max(.25, r * .18)); continue; }
        sink.dot(INK.well, x, y, r); if (k >= DETAIL.lines) sink.dot(INK['well-rim'], x, y, r); }
    } else if (layer === 3) {
      const lobed = S.crowns && k >= DETAIL.lines;
      for (const i of C.trees) { if (F.hiddenTrees?.[i]) continue; const T = F.trees, x = T[i * 4], y = T[i * 4 + 1], r = T[i * 4 + 2], ink = INK['tree-' + T[i * 4 + 3]];
        if (cover && r * k < .6) { sink.splat(ink, x, y, r, r, Math.PI * r * r); continue; }
        if (r * k < SPECK) continue;
        if (!lobed || r * k < 3) { sink.dot(ink, x, y, r); continue; }
        // A crown of four to seven lobes about a core, each its own size and reach, its shaded side away from the light and two to
        // four lit leaves toward it. Every choice is the tree's own hash, so no two neighbours repeat one figure.
        const turn = hashOf(i, 3) * Math.PI * 2, lobes = 4 + ((hashOf(i, 4) * 4) | 0), light = Math.atan2(LIGHT[1], LIGHT[0]);
        sink.dot(ink, x, y, r * (.55 + hashOf(i, 6) * .12));
        for (let j = 0; j < lobes; j++) { const a = turn + j * Math.PI * 2 / lobes + (hashOf(i, 20 + j) - .5) * .7, reach = r * (.34 + hashOf(i, 30 + j) * .16); sink.dot(ink, x + Math.cos(a) * reach, y + Math.sin(a) * reach, r * (.44 + hashOf(i, 40 + j) * .16)); }
        const shade = hashOf(i, 8) * .5 - .25; sink.dot(INK['tree-dark'], x + Math.cos(light + Math.PI + shade) * r * (.22 + hashOf(i, 2) * .14), y + Math.sin(light + Math.PI + shade) * r * (.22 + hashOf(i, 2) * .14), r * (.38 + hashOf(i, 12) * .16));
        for (let j = 0, lit = 2 + ((hashOf(i, 14) * 3) | 0); j < lit; j++) { const a = light + (j - (lit - 1) / 2) * .7 + (hashOf(i, 5 + j) - .5) * .5, reach = r * (.3 + hashOf(i, 50 + j) * .2); sink.dot(INK['tree-light'], x + Math.cos(a) * reach, y + Math.sin(a) * reach, r * (.16 + hashOf(i, 9 + j) * .14)); } }
    }
  };

  // ---------------------------------------------------------------- standalone Lab input
  /** The neutral fabric input from a Lab model: blocks with the class and setback of every side,
   * neighbourhoods, reservations, principal ways, centres and gates. Saga builds the same form from its stored layer. */
  L.fabricInput = function (model, profile) {
    const key = (x, y) => x + ',' + y, cls = new Map(), quay = new Set();
    const nodes = model.nodes, edge = (a, b) => { const A = key(a.x, a.y), B = key(b.x, b.y); return A < B ? A + '|' + B : B + '|' + A; };
    const rank = { primary: 3, secondary: 2, local: 1 };
    for (const s of model.streets) { if (s.bridge) continue; const k = edge(nodes[s.a], nodes[s.b]), c = s.plaza ? 2 : rank[s.kind] || 1; if ((cls.get(k) || 0) < c) cls.set(k, c); if (s.quay) quay.add(k); }
    const walls = new Set();
    for (const w of model.walls ? (Array.isArray(model.walls) ? model.walls : [model.walls]) : []) { const p = w.polygon, closed = w.closed !== false; for (let i = 0; i + (closed ? 0 : 1) < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; walls.add(edge({ x: a[0], y: a[1] }, { x: b[0], y: b[1] })); } }
    const blocks = model.blocks.filter((b) => b.neighbourhood >= 0).map((b) => {
      const r = b.polygon, n = r.length, front = [], setback = [], q = [];
      for (let i = 0; i < n; i++) { const k = edge({ x: r[i][0], y: r[i][1] }, { x: r[(i + 1) % n][0], y: r[(i + 1) % n][1] }), c = cls.get(k) || 0;
        front.push(c); setback.push(walls.has(k) ? WALL_CLEAR : WAY[c] / 2); q.push(quay.has(k)); }
      return { ring: r, front, setback, quay: q, hood: b.neighbourhood };
    });
    const hoods = model.neighbourhoods.map((h) => ({ character: h.character, episode: h.episode, role: model.districts[h.district]?.role || null, target: 0, functions: null }));
    const spaces = [], institutions = [];
    for (const s of model.publicSpaces) { if (s.type === 'institution') institutions.push({ kind: s.kind || 'temple', ring: s.polygon }); else spaces.push({ kind: s.id === 'market' ? 'market' : 'square', ring: s.polygon }); }
    const streets = model.streets.filter((s) => !s.bridge && (s.kind === 'primary' || s.kind === 'secondary')).map((s) => [nodes[s.a].x, nodes[s.a].y, nodes[s.b].x, nodes[s.b].y, rank[s.kind]]);
    const gates = []; for (const w of model.walls ? (Array.isArray(model.walls) ? model.walls : [model.walls]) : []) for (const g of w.gates) gates.push([g.x, g.y]);
    const circuits = []; for (const w of model.walls ? (Array.isArray(model.walls) ? model.walls : [model.walls]) : []) if (w.closed !== false) circuits.push(w.polygon);
    const piers = (model.harbours || []).map((h) => [h.piers[0][0], h.piers[0][1], h.piers[1][0], h.piers[1][1], Math.hypot(h.piers[1][0] - h.piers[0][0], h.piers[1][1] - h.piers[0][1]) * .5]);
    // Spur lanes kept for a purpose: frontage chains with each segment's class, and terminal sites facing along their lane.
    const roadside = (model.roadside || []).map((r) => {
      const pts = r.nodes.map((v) => [nodes[v].x, nodes[v].y]), cls_ = pts.slice(1).map((p, i) => cls.get(edge({ x: pts[i][0], y: pts[i][1] }, { x: p[0], y: p[1] })) || 1);
      const a = pts[pts.length - 2], b = pts[pts.length - 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return { purpose: r.purpose, pts, cls: cls_, hood: r.neighbourhood, ...(r.site ? { site: { kind: r.site.kind, x: r.site.x, y: r.site.y, dir: [(b[0] - a[0]) / l, (b[1] - a[1]) / l] } } : {}) };
    });
    const ways = model.streets.map((s) => [nodes[s.a].x, nodes[s.a].y, nodes[s.b].x, nodes[s.b].y, s.plaza ? 2 : rank[s.kind] || 1]);
    for (const w of model.walls ? (Array.isArray(model.walls) ? model.walls : [model.walls]) : []) { const p = w.polygon, closed = w.closed !== false; for (let i = 0; i + (closed ? 0 : 1) < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; ways.push([a[0], a[1], b[0], b[1], 4]); } }
    return { seed: model.meta.seed, profile: profile || {}, hoods, blocks, spaces, institutions, streets, walls: circuits, piers, quays: [], roadside, footprint: roadside.length ? model.footprint.loops : [], ways, centres: model.centres.filter((c) => c.identity !== 'access').map((c) => [c.x, c.y]), gates };
  };
})();
