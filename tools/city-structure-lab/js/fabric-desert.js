/* eslint-disable */
// Saga City Structure Lab: the Desert theme of a City's buildings, squares and docks and of its farms (`L.FABRIC_THEMES`, see `fabric.js`).
// Flat-roofed houses stand wall to wall round inner courts and fill their plots from the street to the houses behind.
// A house is a four-sided plot whose walls run on to its neighbours'; its ranges, courts and roofs are set out in
// shares of that plot, so they turn with a crooked street and never leave it. Streets, blocks, plots and the choice of
// what stands where come from the shared engine; this file only builds and draws.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['fabric-desert'] = initialise;
  const { FN, M, R_, FENCE, YARD, GROUND, PROP, WAY, LIGHT, clamp, area, pip, pick, seedOf, rect, corners, outlineOf, boxOf, meets, holds, toSegment, rayTo, segOutline, clipTo, swept, at, sub, far, sizeOf, convex, dirOf, lotsOf, precinct, plaza, shades, fitting } = L.FABRIC_KIT;
  const EARTHS = [M.mudbrick, M.clay, M.plaster, M.limewash];
  /** One courtyard house is the home of several households: the share of a City's residential buildings that are drawn. */
  const HOMES = .6;

  /** How a neighbourhood builds. `loose` is how often a house stands apart from its neighbours; `wealth` is 0 to 3. */
  function style(hood, P, rnd) {
    const p = clamp(P.prosperity | 0, 0, 3), s = { w: 12, depth: 24, fill: 1, vacant: .02, storeys: 1.7, wide: .1, regular: false, jitter: .26, loose: .03, green: .3, wealth: p };
    const set = (o) => Object.assign(s, o);
    switch (hood.character) {
      case 'organic': set({ w: 10.8, jitter: .34, storeys: 2.1, green: .2 }); break;
      case 'roadside': set({ w: 11.5, depth: 28, loose: .3, storeys: 1.4, green: .5 }); break;
      case 'planned': set({ w: 13, jitter: .08, regular: true, wide: .05 }); break;
      case 'waterfront': set({ w: 13, storeys: 2, green: .15 }); break;
      case 'terrain': set({ w: 11, loose: .3, storeys: 1.4, green: .45 }); break;
    }
    switch (hood.role) {
      case 'market': set({ w: s.w * .86, storeys: s.storeys + .4, green: s.green - .1 }); break;
      case 'merchant': set({ w: s.w * 1.4, wealth: Math.min(3, p + 1), storeys: s.storeys + .3 }); break;
      case 'civic': set({ w: s.w * 1.25 }); break;
      case 'poor': set({ w: s.w * .68, wealth: 0, storeys: s.storeys - .5, jitter: s.jitter + .08 }); break;
      case 'suburb': set({ w: s.w * 1.25, loose: .6, storeys: 1.2, vacant: s.vacant + .03, green: .7 }); break;
    }
    if (P.density === 0) set({ w: s.w * 1.15, loose: s.loose + .22, green: s.green + .2 }); else if (P.density === 2) set({ w: s.w * .9, loose: s.loose * .4, green: s.green - .1 });
    if (P.age >= 2 && !s.regular) s.jitter += .06;
    if (P.regular && !s.regular) set({ jitter: s.jitter * .4, wide: s.wide * .5 });
    set({ vacant: s.vacant + [.045, .012, 0, -.015][P.pressure] });
    // Beyond the walls: small mud-brick yards, whatever the City's wealth.
    if (hood.extramural) set({ w: s.w * .85, wealth: 0, storeys: s.storeys - .4, loose: s.loose + .2 });
    s.vacant = clamp(s.vacant, 0, .1); s.storeys = clamp(s.storeys, 1, 3.4); s.loose = clamp(s.loose, 0, .8); s.green = clamp(s.green, .08, 1);
    return s;
  }
  /** Weights of mud brick, clay render, plaster and lime wash, by the neighbourhood's own standing. */
  function palette(hood, P, rnd) {
    const p = hood.role === 'poor' || hood.extramural ? 0 : hood.role === 'merchant' ? Math.min(3, P.prosperity + 1) : clamp(P.prosperity | 0, 0, 3);
    const w = [[7, 2.4, .5, .1], [3, 3.4, 2, .4], [1, 2.8, 3.6, 1.2], [.4, 1.8, 3.8, 2.6]][p].slice();
    w[pick(rnd, w)] *= 1.6; return w;
  }
  /** Beaten earth between the houses and gravel on the wider streets; only a wealthy City paves its main ones. */
  const surface = (cls, prosperity, extramural) => { const p = Math.max(0, (prosperity | 0) - (extramural ? 2 : 0)); return cls >= 3 ? (p >= 3 ? 'flag' : 'gravel') : cls === 2 && p >= 1 ? 'gravel' : 'dirt'; };

  // ---------------------------------------------------------------- building
  /** What every building of the theme is built with. `begin` starts a building: its parts are added to `list`, and `roofs()` are those raised since. */
  function builder({ out, rnd, prop, tree, addPart, green }) {
    let parts = [], roofs = [];
    const wall = (a, b) => { if (far(a, b) > .7) { out.fences.push(a[0], a[1], b[0], b[1]); out.fenceKind.push(FENCE.mud); } };
    const round = (kind, p, r) => prop(kind, rect(p[0], p[1], 1, 0, r, r));
    // -- What a lot is built of. A part keeps which of its sides run on into the rest of its house: no parapet stands there.
    const cell = (b, q, roof, material, storeys, open) => { const m = [(q[0][0] + q[3][0]) / 2, (q[0][1] + q[3][1]) / 2], n = [(q[1][0] + q[2][0]) / 2, (q[1][1] + q[2][1]) / 2], l = far(m, n), A = Math.abs(area(q)); if (l < .4 || A < 1) return null;
      const R = rect((m[0] + n[0]) / 2, (m[1] + n[1]) / 2, (n[0] - m[0]) / l, (n[1] - m[1]) / l, l / 2, A / l / 2); addPart(R, roof, material, storeys, b, true, q, open || 0);
      const part = { R, q, storeys, shape: outlineOf(q), held: [] }; parts.push(part); roofs.push(part); return part; };
    /** The ranges round a court on plot `q`, metres deep at the front, right, back and left (0: only a wall). `tall` raises the street range. */
    const ranges = (b, q, [f, r, k, l], roof, material, storeys, tall) => {
      const [W, D] = sizeOf(q), a0 = l / W, a1 = 1 - r / W, b0 = f / D, b1 = 1 - k / D, P = (u, v) => at(q, u, v), C = [P(a0, b0), P(a1, b0), P(a1, b1), P(a0, b1)];
      if (f) cell(b, tall ? [P(0, 0), P(1, 0), P(1, b0), P(0, b0)] : [P(0, 0), P(1, 0), C[1], C[0]], roof, material, storeys + (tall ? 1 : 0), tall ? 0 : (r ? 2 : 0) + (l ? 8 : 0));
      if (r) cell(b, [P(1, tall ? b0 : 0), P(1, 1), C[2], C[1]], roof, material, storeys, (k ? 2 : 0) + (f ? 8 : 0)); else wall(P(1, b0), P(1, b1));
      if (k) cell(b, [P(1, 1), P(0, 1), C[3], C[2]], roof, material, storeys, (l ? 2 : 0) + (r ? 8 : 0)); else wall(C[2], C[3]);
      if (l) cell(b, [P(0, 1), P(0, tall ? b0 : 0), C[0], C[3]], roof, material, storeys, (f ? 2 : 0) + (k ? 8 : 0)); else wall(P(0, b1), P(0, b0));
      return C;
    };
    /** A place for a rectangle of a roof's own axis on one of these roofs, clear of its parapets and of what stands there already. */
    const seat = (parts, hu, hv, tries) => { for (let n = 0; n < (tries || 5); n++) { const T = parts[(rnd() * parts.length) | 0]; if (!T || T.R.hv < hv + .5) continue; const u = (rnd() * 2 - 1) * Math.max(0, T.R.hu - hu - .5), v = (rnd() * 2 - 1) * Math.max(0, T.R.hv - hv - .5), R = rect(T.R.cx + T.R.ux * u - T.R.uy * v, T.R.cy + T.R.uy * u + T.R.ux * v, T.R.ux, T.R.uy, hu, hv);
        if (corners(R).some(([x, y]) => !holds(T.shape, x, y, -.42))) continue; const A = boxOf(rect(R.cx, R.cy, R.ux, R.uy, hu + .25, hv + .25)); if (T.held.some((o) => meets(o, A, 0))) continue; T.held.push(A); return R; } return null; };
    const place = (kind, R) => { if (R) prop(kind, R); return !!R; };
    /** What stands and lies on a house's roofs: a stair head, a room, shade cloth, drying crops, mats, jars, a vine, a dome. */
    const furnish = (parts, g, material) => {
      if (!parts.length) return; const many = parts.reduce((t, p) => t + p.R.hu * p.R.hv * 4, 0) / 90, some = (chance) => rnd() < chance * clamp(many, .45, 1.6);
      const earth_ = material - M.mudbrick; if (some([.14, .32, .42, .46][g])) place(PROP.upper + earth_, seat(parts, 1.9 + rnd() * 1.7, 1.25 + rnd() * .5, 8));
      if (some([.1, 0, .1, .2][g])) { const r = 1.2 + rnd() * .5; place(PROP.dome, seat(parts, r, r)); }
      if (some(.75)) place(PROP.hut + earth_, seat(parts, 1 + rnd() * .35, .8 + rnd() * .25, 8));
      for (let n = many > 1.3 ? 2 : 1; n > 0; n--) if (some([.22, .3, .4, .42][g])) place(PROP.canopy, seat(parts, 1.3 + rnd() * .9, .9 + rnd() * .5));
      if (some([0, .08, .16, .2][g])) place(PROP.pergola, seat(parts, 1.4 + rnd() * .8, 1 + rnd() * .4));
      for (let n = 0; n < 2; n++) if (some([.32, .3, .2, .16][g])) place(PROP.mat, seat(parts, .8 + rnd() * .8, .55 + rnd() * .45));
      if (some(.34)) place(PROP.jars, seat(parts, .7, .35));
    };
    /** A court: its floor, and a pool, a well or a tree where there is room. */
    const court = (C, g, garden) => {
      const [W, D] = sizeOf(C), c = at(C, .5, .5), ux = (C[1][0] - C[0][0]) / (far(C[0], C[1]) || 1), uy = (C[1][1] - C[0][1]) / (far(C[0], C[1]) || 1), size = Math.min(W, D); if (size < 1.6) return;
      const spot = (u, v) => at(C, u, v), palm = (p, r) => tree(p[0], p[1], r, rnd() < .72 ? 3 : (rnd() * 3) | 0);
      if (g >= 2 && size > 2.6) prop(PROP.court, rect(c[0], c[1], ux, uy, Math.max(.8, W / 2 - .7), Math.max(.8, D / 2 - .7)));
      if (garden && size > 5) { for (const [u, v] of [[.25, .28], [.75, .28], [.25, .74], [.75, .74]]) { const p = spot(u, v), bed = rect(p[0], p[1], ux, uy, W * .16, D * .15); out.parcels.push(bed.cx, bed.cy, bed.ux, bed.uy, bed.hu, bed.hv); out.yard.push(YARD.garden); if (rnd() < .85) palm([p[0] + (rnd() - .5) * W * .12, p[1] + (rnd() - .5) * D * .1], 1.5 + rnd() * .9); } }
      if ((g >= 3 || garden) && size > 4 && rnd() < (garden ? .85 : .42) || g === 2 && size > 4.2 && rnd() < .14) prop(PROP.pool, D >= W ? rect(c[0], c[1], -uy, ux, D * (.14 + rnd() * .08), Math.min(W * .14, 1.5)) : rect(c[0], c[1], ux, uy, W * (.14 + rnd() * .08), Math.min(D * .14, 1.5)));
      else if (size > 3.4 && rnd() < .16) out.wells.push(c[0], c[1], .55 + rnd() * .2);
      else if (!garden && size > 2.8 && rnd() < .28 + green * .5) palm(spot(.3 + rnd() * .4, .3 + rnd() * .4), Math.min(size * .42, 1.3 + rnd() * .9));
      if (g < 2 && rnd() < .4) prop(PROP.jars, rect(...spot(.2, .8), ux, uy, .7, .35));
    };
    /** A house on plot `q`: ranges round a court as far as the ground allows, or one block of rooms on a small plot. */
    const house = (b, q, g, material, storeys, tall) => {
      const [W, D] = sizeOf(q), first = roofs.length, long = Math.max(W, D);
      // A great house, or a long one, lies round several courts, one beside or behind the other.
      if (long > 15 && (W * D > 380 || long > Math.min(W, D) * 2.1) && Math.min(W, D) > 5.6) { const f = .4 + rnd() * .2, [p, r] = W > D ? [sub(q, 0, 0, f, 1), sub(q, f, 0, 1, 1)] : [sub(q, 0, 0, 1, f), sub(q, 0, f, 1, 1)]; house(b, p, g, material, storeys, tall); const [w, d] = sizeOf(r);
        // Now and then the inner half of a rich one is a garden court with low ranges about it.
        if (g >= 2 && w > 8.5 && d > 8.5 && rnd() < .4) court(ranges(b, r, [0, w > 13 ? 3 : 0, d > 13 ? 3.2 : 0, w > 13 ? 3 : 0], R_.flat, material, 1, false), 3, true); else house(b, r, g, material, clamp(storeys + ((rnd() * 3) | 0) - 1, 1, 4), false); return roofs.slice(first); }
      if (W < 5.6 || D < 6.4) { cell(b, q, R_.flat, material, storeys + (tall ? 1 : 0)); return roofs.slice(first); }
      const deep = clamp(Math.min(W, D) * (.25 + rnd() * .08), 2.9, 5.2), vary = () => deep * (.88 + rnd() * .26), room = 2.5 + g * .35;
      const front = vary() * 1.12, back = D >= front + deep + room + .3 && (g > 0 || rnd() < .6) ? vary() : 0, both = W >= 2 * deep * 1.1 + room, one = W >= deep + room;
      const side = rnd() < .5, right = both && (g > 0 || rnd() < .4) || one && side ? vary() : 0, leftSide = both && (g > 0 || !right) || one && !side ? vary() : 0;
      const C = ranges(b, q, [front, right, back, leftSide], R_.flat, material, storeys, tall); court(C, g, false);
      return roofs.slice(first);
    };
    return { wall, round, cell, ranges, seat, place, furnish, court, house, begin: (list) => { parts = list; roofs = []; }, roofs: () => roofs };
  }
  /** One block's buildings, courts, yards and trees. Returns how many ordinary buildings stand on it. */
  function block(X) {
    const { B, s, pal, rnd, seed, plots, passing, out, building, finish, addPart, prop, tree, deficit, surplus, left, after, extramural } = X, hood = B.hood;
    let count = 0;
    const earth = pick(rnd, pal), earthOf = (g) => EARTHS[clamp((rnd() < .5 ? earth : pick(rnd, pal)) + (g > s.wealth && rnd() < .5 ? 1 : 0), 0, 3)];
    const lots = lotsOf({ B, s, rnd, plots, passing, out, surplus, left }, YARD.packed), solids = lots.map((lot) => lot.foot);

    let lot = null; const { wall, round, cell, ranges, furnish, court, house, begin, roofs } = builder({ out, rnd, prop, tree, addPart, green: s.green });

    /** A walled yard: beaten earth with a pen, a palm or two and what the house keeps there; beds and palms where there is water to spare. */
    const yard = (b, q, g, material) => {
      const [W, D] = sizeOf(q); if (W < 2.4 || D < 2.4) return; for (let i = 1; i < 4; i++) wall(q[i], q[(i + 1) % 4]);
      const c = at(q, .5, .5), l = far(q[0], q[1]) || 1, ux = (q[1][0] - q[0][0]) / l, uy = (q[1][1] - q[0][1]) / l;
      if (W > 5 && D > 5 && rnd() < s.green * .9) { const bed = rect(c[0], c[1], ux, uy, W * .3, D * .28); out.parcels.push(bed.cx, bed.cy, bed.ux, bed.uy, bed.hu, bed.hv); out.yard.push(YARD.beds); }
      else if (W > 5 && D > 5.5 && rnd() < .5) { const w = Math.min(.5, 3.6 / W), d = Math.min(.45, 2.6 / D), u = rnd() < .5 ? .02 : .98 - w; cell(b, sub(q, u, .97 - d, u + w, .97), R_.shed, M.thatch, 1); roofs().pop(); }
      for (let n = 0, many = W * D > 60 ? 1 + ((rnd() * 3) | 0) : rnd() < .5 ? 1 : 0; n < many; n++) if (rnd() < .35 + s.green) { const p = at(q, .18 + rnd() * .64, .2 + rnd() * .5); tree(p[0], p[1], 1.6 + rnd() * 1.1, rnd() < .75 ? 3 : (rnd() * 3) | 0); }
      if (rnd() < .4) prop(PROP.jars, rect(...at(q, .82, .16), ux, uy, .7, .35));
    };
    /** What lies behind a house: a second house of its own while homes are missing, otherwise a garden court or a yard. */
    const behind = (b, q, g, material) => {
      const [W, D] = sizeOf(q);
      if (deficit[hood] > 0 && D >= 6.5 && W >= 4.5 && rnd() < Math.min(.96, deficit[hood] / Math.max(1, after[hood] + 1))) {
        const v = D > 27 && deficit[hood] > 1 ? .5 : 1, rear = building(FN.residential, hood, lot.id, 0), earth_ = earthOf(g), low = Math.max(0, g - 1); furnish(house(rear, sub(q, 0, 0, 1, v), low, earth_, clamp(Math.round(s.storeys - .4 + rnd() * .8), 1, 3), false), low, earth_); finish(rear); count++; deficit[hood]--;
        if (v < 1) behind(b, sub(q, 0, v, 1, 1), g, material); return; }
      if (g >= 2 && W >= 9 && D >= 9) { const side = 2.9 + rnd(), C = ranges(b, q, [0, W > 13 ? side : 0, D > 13 ? side : 0, W > 13 ? side : 0], R_.flat, material, 1, false); court(C, 3, true); return; }
      yard(b, q, g, material);
    };
    /** Cloth over a shop's counters, bay by bay along the street. */
    const awnings = (q, cls) => { const W = far(q[0], q[1]), bays = Math.max(1, Math.round(W / 3.1)), ux = (q[1][0] - q[0][0]) / W, uy = (q[1][1] - q[0][1]) / W, deep = cls > 1 ? .95 : .62;
      for (let n = 0; n < bays; n++) { if (rnd() < .14) continue; const p = at(q, (n + .5) / bays, 0), d = deep * (.85 + rnd() * .3); prop(PROP.awning, rect(p[0] + uy * d, p[1] - ux * d, ux, uy, W / bays / 2 - .12, d)); } };

    for (lot of lots) {
      const P = lot.P, q = lot.q, [W, D] = sizeOf(q); after[hood]--; begin(lot.parts);
      if (lot.empty || W < 3 || D < 3) { // Open ground between houses: a walled palm garden, or nothing yet.
        for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; if (i) wall(a, b); else { wall(a, at(q, .38, 0)); wall(at(q, .62, 0), b); } }
        if (rnd() < .35 + s.green * .6 && W > 6 && D > 7) { const c = at(q, .5, .52), l = far(q[0], q[1]); out.parcels.push(c[0], c[1], (q[1][0] - q[0][0]) / l, (q[1][1] - q[0][1]) / l, W * .36, D * .36); out.yard.push(YARD.beds); }
        for (let n = 0, many = 2 + ((rnd() * Math.min(7, W * D / 36)) | 0); n < many; n++) { const p = at(q, .14 + rnd() * .72, .14 + rnd() * .72); if (rnd() < .5 + s.green * .5) tree(p[0], p[1], 1.7 + rnd() * 1.3, rnd() < .8 ? 3 : (rnd() * 3) | 0); }
        continue;
      }
      const g = clamp(Math.round(s.wealth + (rnd() - .5) * 1.5), 0, 3), storeys = clamp(Math.round(s.storeys + B.centr * .7 + (rnd() - .5) * 1.5), 1, 4), b = building(P.fn, hood, lot.id, 0); count++;
      let m = earthOf(g), rest = 0; const cut = (want, least) => { const d = D - want < least ? D : want; rest = D - d; return d / D; };
      if (P.fn === FN.warehouse) { // A store: barrel vaults side by side, running in from the street.
        const v = cut(clamp(11 + rnd() * 9, 8, 22), 5), vaults = clamp(Math.round(W / (4 + rnd() * 1.2)), 1, 7); m = rnd() < .6 ? M.clay : m;
        for (let n = 0; n < vaults; n++) cell(b, [at(q, (n + 1) / vaults, 0), at(q, (n + 1) / vaults, v), at(q, n / vaults, v), at(q, n / vaults, 0)], R_.vault, m, 2);
        finish(b); if (rest) yardGoods(sub(q, 0, v, 1, 1)); continue;
      }
      if (P.fn === FN.inn && W > 11 && D > 12) { // An inn for caravans: rooms under a row of small domes round one large court, with a well.
        const v = cut(W * (1.05 + rnd() * .3), 7), h = sub(q, 0, 0, 1, v), deep = clamp(Math.min(W, D * v) * .2, 3.1, 5), C = ranges(b, h, [deep * 1.15, deep, deep, deep], R_.flat, m, Math.min(2, storeys), false);
        const c = at(C, .5, .5), ux = (C[1][0] - C[0][0]) / far(C[0], C[1]), uy = (C[1][1] - C[0][1]) / far(C[0], C[1]), [w, d] = sizeOf(C); prop(PROP.court, rect(c[0], c[1], ux, uy, w / 2 - .5, d / 2 - .5)); out.wells.push(c[0], c[1], clamp(w * .09, .7, 1.3));
        for (const T of roofs()) { const many = Math.floor((T.R.hu * 2 - 1.6) / 3); for (let n = 0; n < many; n++) { const t = (n + .5 - many / 2) * 3, x = T.R.cx + T.R.ux * t, y = T.R.cy + T.R.uy * t; if (holds(T.shape, x, y, -1.15)) round(PROP.dome, [x, y], 1.02); } }
        for (let n = 0; n < 5; n++) { const p = at(C, n % 2 ? .16 : .84, .2 + rnd() * .6); prop([PROP.crate, PROP.sacks, PROP.barrow][(rnd() * 3) | 0], rect(p[0], p[1], ux, uy, .7, .5)); }
        const door = at(q, .5, 0); prop(PROP.door, rect(door[0], door[1], ux, uy, 1.5, .3)); finish(b); if (rest) behind(b, sub(q, 0, v, 1, 1), 0, m); continue;
      }
      if (P.fn === FN.religious) { // A shrine: one domed room behind a walled forecourt.
        const size = Math.min(W * .9, D * .5, 11), v = 1 - size / D * .98, u = size / W / 2; m = M.limewash; yard(b, sub(q, 0, 0, 1, v), 2, m); const T = cell(b, sub(q, .5 - u, v, .5 + u, .995), R_.flat, m, 3);
        if (T) round(PROP.tiled, [T.R.cx, T.R.cy], Math.min(T.R.hu, T.R.hv) * .68); wall(q[0], at(q, .36, 0)); wall(at(q, .64, 0), q[1]); finish(b); continue;
      }
      if (P.fn === FN.workshop && D > 9) { // A workshop: a working yard with its kilns, dye vats or stacks behind a low range.
        const e = cut(11 + rnd() * 6, 6), v = e * clamp((4.2 + rnd()) / (D * e), .2, .5), w = W > 9 ? clamp((3.2 + rnd() * 1.6) / W, .18, .45) : 0, side = rnd() < .5; cell(b, sub(q, 0, 0, 1, v), R_.flat, m, storeys > 2 ? 2 : 1); if (w) cell(b, side ? sub(q, 0, v, w, e) : sub(q, 1 - w, v, 1, e), R_.flat, m, 1);
        furnish(roofs(), 0, m); if (rest) behind(b, sub(q, 0, e, 1, 1), g, m); finish(b); works(w ? side ? sub(q, w, v, 1, e) : sub(q, 0, v, 1 - w, e) : sub(q, 0, v, 1, e)); continue;
      }
      if (P.fn === FN.military && W > 5) { const e = cut(12 + rnd() * 5, 6), size = Math.min(W, 9, D * e * .6), u = rnd() < .5 ? 0 : 1 - size / W, v = size / D; cell(b, sub(q, u, 0, u + size / W, v), R_.flat, m, 4); if (W - size > 3.4) cell(b, u ? sub(q, 0, 0, u, v * .7) : sub(q, size / W, 0, 1, v * .7), R_.flat, m, 1, 0); if (rest) behind(b, sub(q, 0, e, 1, 1), 0, m); finish(b); yard(b, sub(q, 0, v, 1, e), 0, m); continue; }

      // Homes, shops and offices: a court house on the street, with what lies behind it.
      const v = cut(W * [1.05, 1.2, 1.35, 1.45][g] * (.85 + rnd() * .35), 5.5), civic = P.fn === FN.civic; let u0 = 0, u1 = 1;
      // A covered way beside the house leads to the one behind it.
      if (rest >= 6.5 && deficit[hood] > 0 && W > 9.5) { if (rnd() < .5) u0 = 1.4 / W; else u1 = 1 - 1.4 / W; }
      const own = house(b, sub(q, u0, 0, u1, v), civic ? Math.max(2, g) : g, m, storeys, storeys < 4 && rnd() < [.18, .4, .46, .42][g]);
      if (civic) { const T = own[0], r = T && Math.min(T.R.hv * .72, 2.9); if (T && r > 1.1) { const D_ = rect(T.R.cx, T.R.cy, T.R.ux, T.R.uy, r, r); T.held.push(boxOf(D_)); prop(PROP.dome, D_); } }
      furnish(own, g, m); if (P.fn === FN.shop) awnings(q, P.cls); else { const u = u0 + (u1 - u0) * (.25 + rnd() * .5), p = at(q, u, 0); prop(PROP.door, rect(p[0], p[1], P.ux, P.uy, .55, .25)); if (g >= 2 && rnd() < .3) prop(PROP.awning, rect(p[0] - P.nx * .5, p[1] - P.ny * .5, P.ux, P.uy, 1.1, .5)); }
      if (rest) behind(b, sub(q, 0, v, 1, 1), g, m); finish(b);
    }
    function yardGoods(q) { for (let i = 1; i < 4; i++) wall(q[i], q[(i + 1) % 4]); const l = far(q[0], q[1]) || 1; for (let n = 0; n < 4; n++) { const p = at(q, .15 + rnd() * .7, .2 + rnd() * .6); prop(rnd() < .5 ? PROP.crate : PROP.sacks, rect(p[0], p[1], (q[1][0] - q[0][0]) / l, (q[1][1] - q[0][1]) / l, .65, .45)); } }
    function works(q) {
      const [W, D] = sizeOf(q), l = far(q[0], q[1]) || 1, ux = (q[1][0] - q[0][0]) / l, uy = (q[1][1] - q[0][1]) / l, kind = rnd(); for (let i = 1; i < 4; i++) wall(q[i], q[(i + 1) % 4]); if (Math.min(W, D) < 2.6) return;
      if (kind < .34) { // Dye vats, sunk side by side in one block of masonry against a wall.
        const nu = clamp(Math.floor((W - 1) / 1.5), 1, 5), nv = clamp(Math.floor(D * .55 / 1.5), 1, 4), from = rnd() < .5 ? .5 : W - .5 - nu * 1.5; for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const p = at(q, (from + (i + .5) * 1.5) / W, (.5 + (j + .5) * 1.5) / D); prop(PROP.vat, rect(p[0], p[1], ux, uy, .76, .76)); } }
      else if (kind < .7) for (let n = 0, many = W * D > 60 ? 2 : 1; n < many; n++) round(PROP.kiln, at(q, many > 1 ? .28 + n * .44 : .5, .62 + rnd() * .12), Math.min(1.15 + rnd() * .55, Math.min(W, D) * .32));
      for (let n = 0; n < 3; n++) { const p = at(q, .12 + rnd() * .76, .86 - (kind < .34 ? 0 : n * .06)); prop([PROP.woodpile, PROP.jars, PROP.crate][(rnd() * 3) | 0], rect(p[0], p[1], ux, uy, .8, .45)); }
    }

    shades(out, lots.flatMap((o) => o.parts));

    // -- Ground: beaten earth, or paving in a wealthy quarter; palms and small walled gardens on what the houses leave open.
    if (B.ribbon) return count;
    const inset = L.fabricInset(B.ring, B.setback.map((v) => (v || 0) + .1)); if (!inset || inset.length < 3) return count;
    out.grounds.push(inset); out.groundKind.push(GROUND.packed);
    // Rooms, stores and pens are built into the gaps between the houses, square to the nearest of them.
    if (lots.length) { lot = { P: lots[0].P, id: -1, parts: [] }; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of inset) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
      let n = 0; for (let y = y0 + 2; y < y1 && n < 60; y += 5) for (let x = x0 + 2; x < x1 && n < 60; x += 5) { const px = x + (rnd() - .5) * 3, py = y + (rnd() - .5) * 3, a = rnd(), c = rnd(); if (!pip(inset, px, py) || solids.some((o) => holds(o, px, py, 1.4)) || a < s.green * .35) continue;
        let near = lots[0], best = Infinity; for (const o of lots) { const d = far([px, py], [o.foot.cx, o.foot.cy]) - o.foot.r; if (d < best) { best = d; near = o; } }
        for (const size of [1, .72, .52]) { const R = rect(px, py, near.P.ux, near.P.uy, (3.6 + a * 2.6) * size, (3.2 + c * 2.4) * size); R.nx = near.P.nx; R.ny = near.P.ny; const A = boxOf(R); if (R.hv < 1.3 || !A.q.every(([u, v]) => pip(inset, u, v)) || solids.some((o) => meets(o, A, .02)) || inset.some((p) => holds(A, p[0], p[1], 0))) continue;
          // It leans on what stands nearest.
          const dx = near.foot.cx - px, dy = near.foot.cy - py, l = Math.hypot(dx, dy) || 1; let S = A; for (const [vx, vy] of [[dx / l, dy / l], [near.P.nx, near.P.ny], [-near.P.nx, -near.P.ny], [near.P.ux, near.P.uy], [-near.P.ux, -near.P.uy]]) for (let step = .5; step > .1; step /= 2) for (let go = 0; go < 9; go++) { const T = outlineOf(S.q.map(([u, v]) => [u + vx * step, v + vy * step])); if (!T.q.every(([u, v]) => pip(inset, u, v)) || solids.some((o) => meets(o, T, .02))) break; S = T; }
          A.q = S.q; A.cx = S.cx; A.cy = S.cy;
          const b = building(FN.outbuilding, hood, -1, 1), g = Math.min(1, s.wealth); begin(lot.parts); const m = earthOf(g); if (R.hv * R.hu > 11) furnish(house(b, A.q, g, m, 1, false), g, m); else cell(b, A.q, R_.flat, m, 1); finish(b); solids.push(A); n++; break; } } }
    if (B.area > 300) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of inset) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
      const ux = plots[0]?.ux ?? 1, uy = plots[0]?.uy ?? 0; let n = 0;
      for (let y = y0 + 4; y < y1 && n < 90; y += 8) for (let x = x0 + 4; x < x1 && n < 90; x += 8) { const px = x + (rnd() - .5) * 5, py = y + (rnd() - .5) * 5, what = rnd(), r = 1.7 + rnd() * 1.4; if (!pip(inset, px, py)) continue;
        const bed = what < s.green * .3 ? rect(px, py, ux, uy, 3 + r, 2.4 + r * .7) : null, A = bed && boxOf(bed);
        if (bed && A.q.every(([a, c]) => pip(inset, a, c)) && !solids.some((o) => meets(o, A, 0))) { out.parcels.push(bed.cx, bed.cy, bed.ux, bed.uy, bed.hu, bed.hv); out.yard.push(YARD.beds); for (let i = 0; i < 4; i++) wall(A.q[i], i ? A.q[(i + 1) % 4] : [A.q[0][0] * .3 + A.q[1][0] * .7, A.q[0][1] * .3 + A.q[1][1] * .7]); solids.push(A); tree(px, py, r, 3); n++; }
        else if (what < .16 + s.green * .5 && !solids.some((o) => holds(o, px, py, r * .35))) { tree(px, py, r, rnd() < .85 ? 3 : (rnd() * 3) | 0); n++; } } }
    return count;
  }

  // ---------------------------------------------------------------- large buildings
  /** A rectangle about point (u, v) of plot `q`, square to its front: half sizes in metres. */
  const about = (q, u, v, hu, hv) => { const p = at(q, u, v), d = dirOf(q[0], q[1]); return rect(p[0], p[1], d[0], d[1], hu, hv ?? hu); };
  /** What the large buildings share: `X` holds their plot, builder, building, stream and standing (0 to 3). */
  function fittings(X) {
    const { K, prop, rnd, tree } = X;
    /** A pillared walk along sides of a court, open to it. */
    const arcade = (C, sides, m) => { for (const e of sides) { const a = C[e], b = C[(e + 1) % 4], l = far(a, b), d = dirOf(a, b); if (l > 5) prop(PROP.arcade + m - M.mudbrick, rect((a[0] + b[0]) / 2 - d[1] * .95, (a[1] + b[1]) / 2 + d[0] * .95, d[0], d[1], l / 2 - .1, .95)); } };
    /** A gate in the middle of a plot's front: a raised block over its door. */
    const portal = (q, hw, deep, m) => { const [, D] = sizeOf(q); prop(PROP.upper + m - M.mudbrick, about(q, .5, deep / 2 / D, hw, deep / 2 + .35)); prop(PROP.door, about(q, .5, 0, hw * .5, .32)); };
    /** Small domes in a row along one roof, now and then one left out. */
    const row = (T, r, gap, full) => { if (!T || T.R.hv < r + .35) return; const many = Math.floor((T.R.hu * 2 - 1.4) / (2 * r + gap)); for (let n = 0; n < many; n++) { const t = (n + .5 - many / 2) * (2 * r + gap), x = T.R.cx + T.R.ux * t, y = T.R.cy + T.R.uy * t; if (rnd() < full && holds(T.shape, x, y, -r - .25)) { prop(PROP.dome, rect(x, y, 1, 0, r, r)); T.held.push(boxOf(rect(x, y, 1, 0, r, r))); } } };
    const floor = (C, by) => { const [w, d] = sizeOf(C); if (Math.min(w, d) > 2 * by + 1) prop(PROP.court, about(C, .5, .5, w / 2 - by, d / 2 - by)); };
    const palms = (C, spots, r) => { for (const [u, v] of spots) if (rnd() < .85) { const p = at(C, u + (rnd() - .5) * .06, v + (rnd() - .5) * .06); tree(p[0], p[1], r * (.8 + rnd() * .45), 3); } };
    const bed = (C, u, v, hu, hv, kind) => { const R = about(C, u, v, hu, hv); X.out.parcels.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); X.out.yard.push(kind); };
    /** Water in a court: a long pool on its axis, or a round basin. */
    const water = (C, u, v, long) => { const [w, d] = sizeOf(C), p = at(C, u, v), e = dirOf(C[0], C[1]); if (long) prop(PROP.pool, d >= w ? rect(p[0], p[1], -e[1], e[0], d * .22, Math.min(w * .1, 1.9)) : rect(p[0], p[1], e[0], e[1], w * .22, Math.min(d * .1, 1.9))); else X.out.wells.push(p[0], p[1], clamp(Math.min(w, d) * .1, .7, 1.9)); };
    const things = (C, many) => { for (let n = 0; n < many; n++) prop([PROP.sacks, PROP.jars, PROP.crate, PROP.woodpile][(rnd() * 4) | 0], about(C, rnd() < .5 ? .08 : .92, .12 + rnd() * .76, .75, .45)); };
    return { arcade, portal, row, floor, palms, bed, water, things, round: K.round };
  }
  /** Compositions by a precinct's kind. Each fills its plot from wall to wall, in a small form on a small plot and with more courts and towers on a large one. */
  const WORKS = {
    /** A domed hall across the back of a walled forecourt, with a slender tower. */
    temple(X, q) {
      const { K, b, P, rnd, prop } = X, F = fittings(X), [W, D] = sizeOf(q), m = P >= 2 ? M.limewash : P === 1 ? M.plaster : M.clay, e = m - M.mudbrick;
      const deep = clamp(D * (.44 + rnd() * .1), Math.min(5, D * .7), 26), v = 1 - deep / D, r = clamp(Math.min(deep * .34, W * .18), 1.5, 8.5), base = Math.min(r * 1.2, deep / 2 - .6), cu = .5, cv = 1 - deep / 2 / D, form = Math.min(W, D) < 13 ? 0 : (rnd() * 3) | 0, hall = sub(q, 0, v, 1, 1);
      const bays = form === 2 ? Math.max(3, Math.round(W / 4.4)) : 0, roof = bays ? null : K.cell(b, hall, R_.flat, m, 3), tower = clamp(Math.min(W, D) * .075, 1.3, 2.5), side = rnd() < .5;
      for (let n = 0; n < bays; n++) K.cell(b, [at(q, (n + 1) / bays, v), at(q, (n + 1) / bays, 1), at(q, n / bays, 1), at(q, n / bays, v)], R_.vault, m, 3);
      prop(PROP.upper + e, about(q, cu, cv, base)); prop(PROP.tiled, about(q, cu, cv, r));
      // The hall's other bays: a few domes beside the great one, or a field of small ones over the whole roof.
      let stood = 0; if (roof && form === 1) { const s = 1.3, step = 3.4, rows = Math.max(1, Math.floor((deep - 1.2) / step)), many = Math.floor((W - 1.2) / step);
        for (let i = 0; i < rows; i++) for (let j = 0; j < many; j++) { const u = .5 + (j + .5 - many / 2) * step / W, w = cv + (i + .5 - rows / 2) * step / D; if (Math.max(Math.abs(u - cu) * W, Math.abs(w - cv) * D) >= base + s + .35 && rnd() >= .06) { prop(PROP.dome, about(q, u, w, s)); stood++; } } }
      if (roof && !stood) for (const left of [-1, 1]) { const room = W * (left < 0 ? cu : 1 - cu) - base - 1.1, s = clamp(Math.min(room / 2, deep / 4 - .5, r * .5), .8, 2.6), step = 2 * s + .8, many = room < 1.8 ? 0 : Math.floor((room + .81) / step), rows = Math.max(1, Math.floor((deep - 1) / step));
        for (let i = 0; i < rows; i++) for (let j = 0; j < many; j++) prop(PROP.dome, about(q, cu + left * (base + .5 + s + j * step + (room + .8 - many * step) / 2) / W, cv + (i + .5 - rows / 2) * step / D, s)); }
      const wide = W > 21 ? clamp(W * .12, 2.7, 4.4) : 1.1, front = W > 25 && D * v > 12 ? clamp(D * .09, 2.6, 3.8) : 1.1, C = K.ranges(b, sub(q, 0, 0, 1, v), [front, wide, 0, wide], R_.flat, m, 1, false), [w, d] = sizeOf(C);
      F.floor(C, .15); if (wide > 2) F.arcade(C, front > 2 ? [0, 1, 3] : [1, 3], m); if (d > 6) F.arcade(C, [2], m); if (d > 4.4 && w > 5) F.water(C, .5, .45, d > 13 && rnd() < .3);
      F.portal(q, clamp(W * .07, 1.3, 2.6), Math.max(front, 2.1), m); if (w > 10 && d > 7 && rnd() < .3 + P * .2) F.palms(C, [[.16, .22], [.84, .22], [.16, .7], [.84, .7]], 1.7);
      for (const left of W * D > 950 && P >= 2 ? [true, false] : [side]) F.round(PROP.minaret, at(q, left ? (tower + .4) / W : 1 - (tower + .4) / W, D * v > 7 && rnd() < .7 ? v - (tower + .1) / D : (tower + .4) / D), tower);
    },
    /** A sanctuary: rooms under small domes round a garden, with a domed shrine standing in it. */
    monastery(X, q) {
      const { K, b, P, rnd, prop } = X, F = fittings(X), [W, D] = sizeOf(q), m = P >= 2 ? M.plaster : P === 1 ? M.clay : M.mudbrick, s = clamp(Math.min(W, D) * .1, 2.9, 4.6), first = K.roofs().length;
      const C = K.ranges(b, q, [s * .85, s, s, s], R_.flat, m, 1, false), [w, d] = sizeOf(C); for (const T of K.roofs().slice(first)) F.row(T, .95, .7, rnd() < .75 ? .92 : 0);
      F.portal(q, 2.1, s, m); const shrine = clamp(Math.min(w, d) * .4, 4.6, 12), cu = .5 + (rnd() - .5) * .16, cv = 1 - (shrine / 2 + 2.2) / d, S = corners(about(C, cu, cv, shrine / 2)), white = P ? M.limewash : M.plaster; F.arcade(C, [2, 3], m);
      K.cell(b, S, R_.flat, white, 4); prop(PROP.tiled, about(C, cu, cv, shrine * .33)); for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) if (shrine > 6.5) prop(PROP.dome, about(C, cu + u * shrine * .39 / w, cv + v * shrine * .39 / d, shrine * .075)); prop(PROP.door, about(C, cu, cv - shrine / 2 / d, .7, .3));
      F.round(PROP.minaret, at(C, cu + (rnd() < .5 ? -1 : 1) * (shrine / 2 + 2.6) / w, cv + shrine * .2 / d), clamp(shrine * .16, 1.25, 1.9));
      // The garden before it: beds between crossing paths, water where they meet, palms and fruit trees.
      const end = cv - (shrine / 2 + 1.6) / d, mid = end / 2; if (end * d > 5) { const kind = rnd() < .5 ? YARD.garden : YARD.beds; for (const u of [.25, .75]) for (const v of [.5, 1.5]) F.bed(C, u, mid * v, w * .19, mid * d * .36, kind); F.palms(C, [[.14, mid * .4], [.36, mid * .6], [.64, mid * .45], [.86, mid * .55], [.16, mid * 1.5], [.38, mid * 1.4], [.66, mid * 1.6], [.85, mid * 1.45]], 1.9); F.water(C, .5, mid, end * d > 12); }
      F.palms(C, [[.07, .9], [.93, .8]], 2);
    },
    /** A palace: an arcaded court with an audience hall behind it, and on a deep plot a garden court beyond. */
    hall(X, q) {
      const { K, b, P, rnd, prop } = X, F = fittings(X), [W, whole] = sizeOf(q), m = P >= 3 ? M.limewash : P >= 1 ? M.plaster : M.clay, e = m - M.mudbrick, garden = whole > 29 ? .36 : 0, main = sub(q, 0, 0, 1, 1 - garden), D = whole * (1 - garden);
      const front = clamp(D * .18, 2.5, 4.6), wide = clamp(W * .14, 2.5, 4.4), back = clamp(D * .29, 3.4, 8.5), C = K.ranges(b, main, [front, wide, back, wide], R_.flat, m, 2, false), [w, d] = sizeOf(C), roofs = K.roofs().slice(), cv = 1 - back / 2 / D;
      F.floor(C, .15); F.arcade(C, d > 6.4 ? [0, 1, 2, 3] : [1, 3], m); F.water(C, .5, .5, Math.max(w, d) > 9 && rnd() < .7); if (Math.min(w, d) > 7.5) F.palms(C, [[.2, .24], [.8, .24], [.2, .76], [.8, .76]], 1.6);
      const hu = clamp(W * .15, 2, 6.5), hv = back * .4, r = Math.min(hv * .82, hu * .8); prop(PROP.upper + e, about(main, .5, cv, hu, hv)); prop(P >= 2 && rnd() < .5 ? PROP.tiled : PROP.dome, about(main, .5, cv, r));
      for (const u of [-1, 1]) { const at_ = .5 + u * (hu + (W / 2 - hu) * .52) / W; if (W / 2 - hu > 4) prop(rnd() < .75 ? PROP.windcatch : PROP.dome, about(main, at_, cv, clamp(back * .2, .8, 1.3))); if (W > 19) prop(PROP.upper + e, about(main, .5 + u * (.5 - wide / 2 / W), front / 2 / D, wide * .4, front * .36)); }
      F.portal(q, clamp(W * .08, 1.4, 2.6), front, m); for (const n of [0, 1]) K.place(n ? PROP.pergola : PROP.canopy, K.seat([roofs[1], roofs[3]].filter(Boolean), 1.7, 1));
      if (garden) { const G = K.ranges(b, sub(q, 0, 1 - garden, 1, 1), [0, 1.2, 1.2, 1.2], R_.flat, m, 1, false), [gw, gd] = sizeOf(G); for (const u of [.2, .8]) F.bed(G, u, .5, gw * .13, gd * .33, YARD.garden); F.water(G, .5, .5, true); F.palms(G, [[.1, .25], [.3, .3], [.7, .3], [.9, .25], [.12, .75], [.3, .72], [.7, .75], [.88, .72]], 1.8); }
    },
    /** A fortress of mud brick: thick walls with round towers, a gate between two of them, and a keep within. */
    stronghold(X, whole) {
      const { K, b, P, rnd, prop } = X, F = fittings(X), [w0, d0] = sizeOf(whole), q = sub(whole, .7 / w0, .7 / d0, 1 - .7 / w0, 1 - .7 / d0), [W, D] = sizeOf(q), m = P >= 2 ? M.clay : M.mudbrick, e = m - M.mudbrick, thick = clamp(Math.min(W, D) * .075, 1.5, 3), r = clamp(thick * 1.45, 2.3, 4.4), in_ = r * .6;
      const C = K.ranges(b, q, [thick, thick, thick, thick], R_.flat, m, 3, false), [w, d] = sizeOf(C); for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) F.round(PROP.turret, at(q, u ? 1 - in_ / W : in_ / W, v ? 1 - in_ / D : in_ / D), r);
      // Lesser towers midway along the longer walls, and a pair at the gate.
      if (D > 25) for (const u of [in_ * .9 / W, 1 - in_ * .9 / W]) F.round(PROP.turret, at(q, u, .5), r * .8); if (W > 27) F.round(PROP.turret, at(q, .5, 1 - in_ * .9 / D), r * .8);
      const gate = 1.5, g = r * .74; for (const s of [-1, 1]) F.round(PROP.turret, at(q, .5 + s * (gate + g) / W, g * .7 / D), g); prop(PROP.upper + e, about(q, .5, thick / 2 / D, gate, thick / 2 + .3)); prop(PROP.door, about(q, .5, 0, .85, .32));
      const z = Math.min(clamp(Math.min(w, d) * .4, 4.6, 17), Math.min(w, d) * .7), long = Math.min(z * 1.15, w * .62), left = rnd() < .5, u0 = left ? 0 : 1 - long / w, keep = sub(C, u0, 1 - z / d, u0 + long / w, 1);
      if (z > 10.5) { const court = K.ranges(b, keep, [3.2, 3.2, 3.6, 3.2], R_.flat, m, 5, false); F.floor(court, .2); } else K.cell(b, keep, R_.flat, m, 5);
      const [kw, kd] = sizeOf(keep), t = clamp(z * .2, 1.1, 2.3); prop(PROP.tower, about(keep, left ? 1 - (t + .3) / kw : (t + .3) / kw, (t + .3) / kd, t)); if (z > 6) prop(PROP.dome, about(keep, left ? .24 : .76, 1 - Math.min(.3, 1.9 / kd), Math.min(1.4, z * .14)));
      // Rooms against the wall opposite the keep, and what a garrison keeps in its yard.
      const free = w - long; if (free > 6.5 && d > 11) { const deep = Math.min(3.8, free * .42) / w, rooms = K.roofs().length; K.cell(b, sub(C, left ? 1 - deep : 0, .1, left ? 1 : deep, .97), R_.flat, m, 1); K.furnish(K.roofs().slice(rooms), 0, m); }
      // A large yard has stores beside the keep and the commander's own house standing in it.
      const roomy = free > 17 && d > 22, turned = (u) => left ? u : 1 - u; if (roomy) { const from = long + 1.6, many = Math.floor(Math.min(24, free - 7.4) / 3.7); for (let n = 0; n < many; n++) { const a = turned((from + n * 3.7) / w), z_ = turned((from + (n + 1) * 3.7) / w), lo = Math.min(a, z_), hi = Math.max(a, z_); K.cell(b, [at(C, hi, 1 - 7 / d), at(C, hi, 1), at(C, lo, 1), at(C, lo, 1 - 7 / d)], R_.vault, m, 2); }
        const wide = Math.min(15, free * .52) / w, u = turned(long / w + .02), Y = sub(C, left ? u : u - wide, .3, left ? u + wide : u, Math.min(.3 + 12 / d, 1 - 10 / d)), g = Math.min(2, P + 1); K.furnish(K.house(b, Y, g, M.plaster, 2, false), g, M.plaster); }
      F.water(C, turned(roomy ? .24 : .62), roomy ? .17 : .3, false); if (w > 13) for (let n = 0; n < 2 + (w > 26 ? 2 : 0); n++) prop(PROP.canopy, about(C, (left ? .1 : .62) + n * .09, .09, w * .035, 1.1)); F.things(C, 3 + ((rnd() * 4) | 0));
    },
    /** Barracks: long rooms on three sides of a drill yard, with a watch tower at the gate. */
    barracks(X, q) {
      const { K, b, P, rnd, prop } = X, F = fittings(X), [W, D] = sizeOf(q), m = P >= 2 ? M.clay : M.mudbrick, e = m - M.mudbrick, s = clamp(Math.min(W, D) * .15, 3, 5), first = K.roofs().length, C = K.ranges(b, q, [1.3, s, s, s], R_.flat, m, 2, false), [w, d] = sizeOf(C), parts = K.roofs().slice(first), left = rnd() < .5;
      for (const T of parts.slice(1)) K.furnish([T], 0, m); F.arcade(C, [2], m); const t = s * .5; prop(PROP.tower, about(q, left ? t / W : 1 - t / W, t / D, t)); F.portal(q, 1.9, 2.4, m); for (const u of [-1, 1]) F.round(PROP.turret, at(q, .5 + u * 3.1 / W, 1.2 / D), 1.3);
      // On a large yard, a row of stables stands free in it; shade for the horses along one side.
      const far_ = d > 17; if (far_) { const row = K.roofs().length; K.cell(b, sub(C, .2, .56, .8, .56 + 3.7 / d), R_.flat, m, 1); K.furnish(K.roofs().slice(row), 0, m); }
      for (let n = 0, many = Math.min(6, Math.floor(d * .7 / 3.2)); n < many; n++) if (rnd() < .85) { const u = left ? 1 - 1.7 / w : 1.7 / w, R = about(C, u, .16 + n * 3.2 / d, 1.2, 1.35); prop(PROP.canopy, R); } F.water(C, .5, far_ ? .3 : .45, false); F.things(C, 4);
    },
    /** A covered market: a high vaulted street under a line of domes, shops along both its sides. */
    market(X, q) {
      const { K, b, P, rnd, prop } = X, [W, D] = sizeOf(q), F = fittings(X), m = P >= 2 ? M.plaster : P === 1 ? M.clay : M.mudbrick, e = m - M.mudbrick, nave = clamp(D * .36, 3, 5.4), v = (D - nave) / 2 / D, r = nave * .38, step = 2 * r + .7, many = Math.max(1, Math.floor((W - 1.6) / step)), middle = (many / 2) | 0;
      const near = K.cell(b, sub(q, 0, 0, 1, v), R_.flat, m, 1), back = K.cell(b, sub(q, 0, 1 - v, 1, 1), R_.flat, m, 1); K.cell(b, sub(q, 0, v, 1, 1 - v), R_.flat, m, 2);
      for (let n = 0; n < many; n++) { const u = .5 + (n + .5 - many / 2) * step / W, great = n === middle && many > 4; if (great) prop(PROP.upper + e, about(q, u, .5, r * 1.18)); prop(great && P ? PROP.tiled : PROP.dome, about(q, u, .5, great ? r * 1.08 : r * (.86 + rnd() * .14))); }
      for (const T of [near, back]) { F.row(T, clamp(v * D * .3, .7, 1.3), .5 + rnd() * .5, .82); if (T) K.place(PROP.canopy, K.seat([T], 1.3, .8)); }
      // Cloth over the shops outside, bay by bay, and a door at either end of the covered street.
      const ux = dirOf(q[0], q[1]), bays = Math.max(2, Math.round(W / 3)); for (const s of [0, 1]) for (let n = 0; n < bays; n++) { if (rnd() < .2) continue; const p = at(q, (n + .5) / bays, s), out_ = (s ? 1 : -1) * .85; prop(PROP.awning, rect(p[0] - ux[1] * out_, p[1] + ux[0] * out_, ux[0], ux[1], W / bays / 2 - .14, .85)); }
      for (const u of [0, 1]) { const p = at(q, u, .5); prop(PROP.door, rect(p[0], p[1], -ux[1], ux[0], 1.2, .32)); }
    },
  };
  /** A significant structure on its precinct, in place of the shared composition. */
  function landmark({ kind, ring, rnd, prosperity, ways, middle, fn, out, building, finish, addPart, prop, tree }) {
    const q = precinct(ring, ways, middle), parts = []; if (!q) return; const [W, D] = sizeOf(q), b = building(fn, -1, -1, 2), K = builder({ out, rnd, prop, tree, addPart, green: .3 }); K.begin(parts); out.grounds.push(q); out.groundKind.push(GROUND.packed);
    const X = { K, b, P: clamp(prosperity | 0, 0, 3), rnd, prop, out, tree };
    if (Math.min(W, D) < 7.5) { K.cell(b, q, R_.flat, M.clay, 3); prop(kind === 'temple' || kind === 'monastery' ? PROP.tiled : PROP.dome, about(q, .5, .5, Math.min(W, D) * .3)); } else (WORKS[kind === 'monastery' && Math.min(W, D) < 21 ? 'temple' : kind] || WORKS.hall)(X, q); // A sanctuary needs room for its garden.
    shades(out, parts); finish(b);
  }

  /** A public square: on a market with room, a covered bazaar near one side; stalls under cloth in loose groups, goods spread on mats, water and palms. `box` is the square's extent about its middle along (ux, uy) and across. */
  function square({ kind, ring, c, ux, uy, box, rnd, ways, prosperity, out, building, finish, addPart, prop, tree }) {
    const [u0, u1, v0, v1] = box, U = u1 - u0, V = v1 - v0, market = kind === 'market', S = plaza({ ring, c, ux, uy, box, ways }), { spot, held, free } = S;
    let well = [0, 0], open = Math.min(U, V) * .15;
    if (market && U >= 40 && V >= 30 && (prosperity > 0 || U * V > 3500)) { const deep = clamp(V * .25, 9, 14.5), long = clamp(U * (.42 + rnd() * .16), 18, 60); const found = S.site(long, deep, rnd() < .5 ? [1, -1] : [-1, 1]);
      if (found) { const parts = [], b = building(FN.market, -1, -1, 2), K = builder({ out, rnd, prop, tree, addPart, green: 0 }); K.begin(parts); WORKS.market({ K, b, P: clamp(prosperity | 0, 0, 3), rnd, prop, out, tree }, found.A.q); shades(out, parts); finish(b); held.push(outlineOf(corners(rect(found.A.cx, found.A.cy, ux, uy, long / 2 + 1.5, deep / 2 + 4)))); well = [(u0 + u1) / 2 + (rnd() - .5) * U * .14, (v0 + v1) / 2 - found.side * (deep + 6) / 2]; open = Math.min(U, V - deep - 7) * .17; } }
    const hub = spot(well[0], well[1]), basin = clamp(open * .36, 0, 3); if (open > 3) out.wells.push(hub[0], hub[1], basin);
    // Stalls stand in groups that each keep a line of their own, never quite that of the next.
    const fill = market ? .74 : .1; for (let v = v0 + 4.5; v < v1 - 3.5; v += 6.8 + rnd() * 2.2) for (let u = u0 + 3 + rnd() * 3; u < u1 - 4;) { const many = 1 + ((rnd() * 4.4) | 0), lean = (rnd() - .5) * .2, off = (rnd() - .5) * 1.4, hue = rnd() < .4 ? 1 : (rnd() * 5) | 0, let_ = rnd() < fill, sw = 1.65 + rnd() * .85, facing = v > well[1] ? -1 : 1, dx = ux * Math.cos(lean) - uy * Math.sin(lean), dy = uy * Math.cos(lean) + ux * Math.sin(lean), from = spot(u, v + off);
      for (let n = 0; n < many; n++) { const t = sw + n * (2 * sw + .5 + rnd() * .25), x = from[0] + dx * t, y = from[1] + dy * t, hv = 1.25 + rnd() * .5, what = rnd(), R = rect(x, y, dx * facing, dy * facing, sw * (.88 + rnd() * .12), hv), A = boxOf(R); if (!let_ || far([x, y], hub) < open || !free(boxOf(rect(x, y, R.ux, R.uy, R.hu, hv + .9)), 1.6)) continue; held.push(A);
        if (what < .2) { prop(PROP.mat, rect(x, y, R.ux, R.uy, R.hu * .8, hv * .7)); prop(what < .1 ? PROP.jars : PROP.sacks, rect(x - R.uy * hv * 1.1, y + R.ux * hv * 1.1, R.ux, R.uy, .75, .42)); }
        else { out.stalls.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.stallColour.push(what < .4 ? (rnd() * 5) | 0 : hue); if (rnd() < .35) prop([PROP.sacks, PROP.jars, PROP.crate][(rnd() * 3) | 0], rect(x + R.uy * (hv + .6), y - R.ux * (hv + .6), R.ux, R.uy, .7, .42)); } }
      u += many * (2 * sw + .6) + 1.4 + rnd() * 4.5; }
    for (let i = 0, carts = market ? 2 + ((rnd() * 3) | 0) : (rnd() * 2) | 0; i < carts; i++) { const a = rnd() * 6.283, d = Math.max(open, 4) * (.8 + rnd() * .6), t = rnd() * 3.14, A = boxOf(rect(hub[0] + Math.cos(a) * d, hub[1] + Math.sin(a) * d, Math.cos(t), Math.sin(t), 1.4, .8)); if (free(A, 1)) { out.carts.push(A.cx, A.cy, Math.cos(t), Math.sin(t), 1.4, .8); held.push(A); } }
    // Palms give shade along the edges, and about the water of a square without a market.
    for (let n = 0, many = market ? 7 : 12; n < many; n++) { const edge = market || rnd() < .4, a = rnd() * 6.283, p = edge ? spot(rnd() < .5 ? u0 + 3.4 + rnd() * U * .2 : u1 - 3.4 - rnd() * U * .2, rnd() < .5 ? v0 + 3.4 : v1 - 3.4) : [hub[0] + Math.cos(a) * (basin + 3 + rnd() * 5), hub[1] + Math.sin(a) * (basin + 3 + rnd() * 5)], A = boxOf(rect(p[0], p[1], 1, 0, 1.1, 1.1)); if (free(A, 1.4)) { tree(p[0], p[1], 1.7 + rnd() * .8, 3); held.push(A); } }
  }
  /** The head of a pier: a shelter of cloth or matting over part of it, with goods beside it. */
  const pier = (T, rnd, prop) => { const s = rnd() < .5 ? 1 : -1, on = (t, v) => [T.cx + T.ux * t - T.uy * v, T.cy + T.uy * t + T.ux * v]; if (T.hu < 4) return; prop(PROP.canopy, rect(...on(s * T.hu * .45, .3), T.ux, T.uy, T.hu * .36, 1.4)); for (let n = 0; n < 3; n++) prop([PROP.sacks, PROP.jars, PROP.crate][(rnd() * 3) | 0], rect(...on(-s * T.hu * (.2 + n * .24), (rnd() - .5) * 1.8), T.ux, T.uy, .7, .45)); };
  /** What stands on a quay where boats are worked, in place of a crane: a shelter with goods under and beside it. */
  const quay = (x, y, ux, uy, rnd, prop) => { prop(PROP.canopy, rect(x, y, ux, uy, 2 + rnd(), 1.2)); prop(rnd() < .5 ? PROP.jars : PROP.sacks, rect(x + ux * 3.8, y + uy * 3.8, ux, uy, .7, .45)); };

  // ---------------------------------------------------------------- hamlets and farms
  /** One hamlet or farmstead. `S` is the shared engine's own ground: what is free and dry, what is planned, and where its parts go. */
  function homestead({ site, index, rnd, prosperity, out, homes, plan, open, dry, free, hold, frame, building, addPart, prop, tree }) {
    const pal = [[8, 3, .5, 0], [5, 4, 1, .2], [2, 4, 2.5, .6], [1, 3, 3, 1.6]][prosperity], usual = pick(rnd, pal), earth = () => EARTHS[rnd() < .55 ? usual : pick(rnd, pal)], K = builder({ out, rnd, prop: (kind, R) => prop(kind, R), tree: (x, y, r, tone) => tree(x, y, r, tone, true), addPart, green: .5 }), g = Math.min(2, prosperity);
    /** A walled compound on `R`, its first side toward the way: a house round its court and a yard with pens, beds and palms. */
    const compound = (R, share) => { const q = corners(R), [W, D] = sizeOf(q), v = clamp(share, 5.2 / D, .92), b = building(FN.residential, 0, out.yard.length), m = earth(), parts = [], before = rnd() < .45, H = before ? sub(q, 0, 1 - v, 1, 1) : sub(q, 0, 0, 1, v), Y = before ? sub(q, 0, 0, 1, 1 - v) : sub(q, 0, v, 1, 1);
      out.parcels.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.yard.push(YARD.packed); K.begin(parts); K.furnish(K.house(b, H, g, m, rnd() < .25 ? 2 : 1, rnd() < .15), g, m); const h = outlineOf(H), [w, d] = sizeOf(Y); homes.push([h.cx, h.cy, R.ux, R.uy, R.hu, D * v / 2, index]);
      if (d > 2.5) { for (let i = 0; i < 4; i++) { const a = Y[i], c = Y[(i + 1) % 4]; if (i === (before ? 2 : 0)) continue; if (i === (before ? 0 : 2)) { const t = .3 + rnd() * .3, gap = 2.6 / far(a, c), on = (f) => [a[0] + (c[0] - a[0]) * f, a[1] + (c[1] - a[1]) * f]; K.wall(a, on(t)); K.wall(on(t + gap), c); } else K.wall(a, c); }
        const s = rnd() < .5 ? .03 : .97 - Math.min(.5, 3.6 / w); if (d > 4.4) K.cell(b, sub(Y, s, before ? .05 : .95 - Math.min(.5, 2.7 / d), s + Math.min(.5, 3.6 / w), before ? .05 + Math.min(.5, 2.7 / d) : .95), rnd() < .6 ? R_.shed : R_.flat, rnd() < .6 ? M.thatch : m, 1);
        if (d > 6 && rnd() < .6) { const bed = about(Y, s < .5 ? .72 : .28, .5, w * .2, d * .3); out.parcels.push(bed.cx, bed.cy, bed.ux, bed.uy, bed.hu, bed.hv); out.yard.push(YARD.beds); }
        for (let n = 0, many = 1 + ((rnd() * 2.6) | 0); n < many; n++) { const p = at(Y, .15 + rnd() * .7, .2 + rnd() * .6); tree(p[0], p[1], 1.7 + rnd(), 3, true); } prop(PROP.jars, about(Y, .85, .3, .7, .35)); }
      shades(out, parts); plan.add(boxOf(R)); hold(boxOf(R)); return parts; };
    /** A round tower for doves, standing on its own. */
    const dovecote = (x, y) => { const R = rect(x, y, 1, 0, 1.5, 1.5); if (dry(R) && free(R, .6)) { prop(PROP.dovecote, R); hold(boxOf(R)); } };
    const grove = (x, y, many, reach) => { for (let n = 0; n < many; n++) { const a = rnd() * 6.283, d = Math.sqrt(rnd()) * reach; tree(x + Math.cos(a) * d, y + Math.sin(a) * d, 1.8 + rnd() * 1.2, rnd() < .9 ? 3 : (rnd() * 3) | 0); } };
    if (site.kind === 'hamlet') {
      // Compounds close together along both sides of the ways, no two in line or alike.
      const dirs = site.dirs.length ? site.dirs : [[Math.cos(index), Math.sin(index)]], places = [], most = 6 + ((rnd() * 5) | 0); let built = 0;
      for (const [dx, dy] of dirs) for (const side of [-1, 1]) for (let t = 9 + rnd() * 7; t < 84; t += 14 + rnd() * 9) places.push([t + rnd() * 10, dx, dy, side, t]); places.sort((a, b) => a[0] - b[0]);
      for (const [, dx, dy, side, t] of places) { if (built >= most) break; const turn = (rnd() - .5) * .26, c = Math.cos(turn), s = Math.sin(turn), ux = (dx * c - dy * s) * side, uy = (dy * c + dx * s) * side, nx = -uy, ny = ux, hw = 5.4 + rnd() * 3, hd = 7 + rnd() * 4.4, off = 7.4 + rnd() * 3.4;
        for (const f of [1, .8, .62]) { const R = rect(site.x + dx * t + nx * (off + hd * f), site.y + dy * t + ny * (off + hd * f), ux, uy, hw * f, hd * f); if (R.hu < 3 || !open(R)) continue; compound(R, .42 + rnd() * .2); built++; break; } }
      const [dx, dy] = dirs[0], s = rnd() < .5 ? 1 : -1; grove(site.x - dy * 22 * s, site.y + dx * 22 * s, 9 + ((rnd() * 9) | 0), 17); if (built > 3) dovecote(site.x + dx * 12 + dy * 14 * s, site.y + dy * 12 - dx * 14 * s); for (const d of dirs) grove(site.x + d[0] * 46, site.y + d[1] * 46, 7, 34); return; }
    // A farm: one large compound beyond the end of its lane or beside the way, fields' stores and stalls round its yard, a palm grove behind.
    const lead = site.dirs[0] || [1, 0], first = Math.atan2(-lead[1], -lead[0]);
    for (const small of [1, .82, .64, .48]) for (const turn of [0, 1.571, -1.571, .7, -.7, 3.142]) { const a0 = first + turn + (rnd() - .5) * .16, nx = Math.cos(a0), ny = Math.sin(a0), ux = ny, uy = -nx, hu = (11 + rnd() * 3.5) * small, hv = (9.5 + rnd() * 3) * small, R = rect(site.x + nx * (hv + 9), site.y + ny * (hv + 9), ux, uy, hu, hv); if (!open(R)) continue;
      const q = corners(R), [W, D] = sizeOf(q); if (W < 15 || D < 13) { compound(R, .5); grove(R.cx + nx * (hv + 9), R.cy + ny * (hv + 9), 9, 10); return; }
      const b = building(FN.residential, 0, out.yard.length), parts = [], m = earth(), s = clamp(W * .16, 3, 4.4), left = rnd() < .5; out.parcels.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.yard.push(YARD.packed); K.begin(parts); const house = sub(q, 0, 1 - 8.4 / D, 1, 1); K.furnish(K.house(b, house, Math.min(2, g + 1), m, rnd() < .5 ? 2 : 1, false), g, m); const h = outlineOf(house); homes.push([h.cx, h.cy, ux, uy, hu, 4.2, index]);
      // The yard: stalls along one side, stores along the other, a wall with its gate to the way.
      const Y = sub(q, 0, 0, 1, 1 - 8.4 / D), [w, d] = sizeOf(Y), n0 = K.roofs().length; K.cell(b, sub(Y, left ? 0 : 1 - s / w, 0, left ? s / w : 1, 1), R_.flat, m, 1); K.furnish(K.roofs().slice(n0), 0, m); const vaults = d > 7 ? 2 : 1; for (let n = 0; n < vaults; n++) { const v = .08 + n * 4.2 / d, x = left ? 1 - s * 1.15 / w : 0, X = left ? 1 : s * 1.15 / w; if (v + 3.9 / d < 1) K.cell(b, [at(Y, x, v), at(Y, X, v), at(Y, X, v + 3.8 / d), at(Y, x, v + 3.8 / d)], R_.vault, M.clay, 1); }
      const gate = [.5 - 1.7 / w, .5 + 1.7 / w]; K.wall(at(Y, 0, 0), at(Y, gate[0], 0)); K.wall(at(Y, gate[1], 0), at(Y, 1, 0)); K.wall(Y[1], Y[2]); K.wall(Y[3], Y[0]); prop(PROP.tower, about(q, left ? 1 - 1.6 / W : 1.6 / W, 1.6 / D, 1.6)); const c = at(Y, .5, .52); out.wells.push(c[0], c[1], .85); prop(PROP.canopy, about(Y, left ? .36 : .64, .2, 1.8, 1.2)); prop(PROP.jars, about(Y, .4, .85, .7, .35)); prop(PROP.sacks, about(Y, .62, .8, .7, .45)); tree(...at(Y, left ? .66 : .34, .3), 2.2, 3, true);
      shades(out, parts); plan.add(boxOf(R)); hold(boxOf(R));
      // Walled beds beside it, a floor of beaten earth for threshing, and palms behind.
      for (const side of [-1, 1]) { const G = rect(R.cx + ux * side * (hu + 7), R.cy + uy * side * (hu + 7), ux, uy, 5.4, hv * .7); if (rnd() < .75 && open(G)) { const k = corners(G); out.parcels.push(G.cx, G.cy, G.ux, G.uy, G.hu, G.hv); out.yard.push(YARD.beds); for (let i = 0; i < 4; i++) K.wall(k[i], k[(i + 1) % 4]); plan.add(boxOf(G)); for (let n = 0; n < 4; n++) tree(G.cx + ux * (rnd() - .5) * 9 - uy * (rnd() - .5) * hv, G.cy + uy * (rnd() - .5) * 9 + ux * (rnd() - .5) * hv, 1.8 + rnd() * .9, 3, true); }
        else { const F = rect(R.cx + ux * side * (hu + 8), R.cy + uy * side * (hu + 8), ux, uy, 5, 5); if (open(F)) { const ring = []; for (let k = 0; k < 16; k++) { const a = k * .3927, r = 4.6 * (.95 + rnd() * .1); ring.push([F.cx + Math.cos(a) * r, F.cy + Math.sin(a) * r]); } out.grounds.push(ring); out.groundKind.push(GROUND.packed); prop(PROP.sacks, rect(F.cx + 1.5, F.cy + 2, ux, uy, .75, .5)); plan.add(boxOf(F)); } } }
      grove(R.cx + nx * (hv + 13), R.cy + ny * (hv + 13), 14 + ((rnd() * 8) | 0), 15); return; }
    // Hemmed in by water and ways, a farm is only its house.
    for (let n = 0; n < 24; n++) { const a = first + n * 2.4, d = 13 + n * .7, R = rect(site.x + Math.cos(a) * d, site.y + Math.sin(a) * d, Math.sin(a), -Math.cos(a), 4.6, 4.2); if (open(R)) { compound(R, .92); return; } }
  }

  // ---------------------------------------------------------------- drawing
  /** A palm: a ring of narrow fronds about its heart, longer and shorter, each bent a little to one side; its shadow has the same figure. */
  function palm(sink, INK, x, y, r, i, shadow) {
    const h = (salt) => (Math.imul((i + 1) ^ Math.imul(salt, 0x27d4eb2d), 0x9e3779b1) >>> 0) / 4294967296, many = 8 + ((h(3) * 3) | 0), turn = h(4) * 6.283, light = Math.atan2(LIGHT[1], LIGHT[0]);
    for (let n = 0; n < many; n++) { const a = turn + n * 6.283 / many + (h(10 + n) - .5) * .4, l = r * (.86 + h(30 + n) * .36), bend = (h(50 + n) - .5) * .5, c = Math.cos(a), s = Math.sin(a), w = r * .17, mx = x + Math.cos(a + bend * .4) * l * .52, my = y + Math.sin(a + bend * .4) * l * .52;
      const ink = shadow ? INK['tree-shadow'] : Math.cos(a - light) > .15 ? INK['palm-light'] : INK['tree-3'];
      sink.move(ink, x, y); sink.line(mx - s * w, my + c * w); sink.line(x + Math.cos(a + bend) * l, y + Math.sin(a + bend) * l); sink.line(mx + s * w, my - c * w); sink.close(); }
    if (!shadow) sink.dot(INK['palm-heart'], x, y, r * .15);
  }
  const A6 = (x, y, ux, uy, hu, hv) => [x, y, ux, uy, hu, hv];
  /** Draws what is the theme's own in one layer: courts and pools beneath, then its roofs with everything on them. */
  function draw(F, C, layer, k, sink, S, T) {
    const { INK, DETAIL, hashOf, quad, outline } = T, A = F.props, kindOf = F.propKind, rich = S.props;
    if (layer === 0) {
      if (k < DETAIL.lines || !(rich || S.ornaments !== 'none')) return;
      for (const i of C.props) { const o = i * 6; if (kindOf[i] === PROP.court && rich) { quad(INK['court-floor'], A, o); if (k >= DETAIL.props) outline(INK['court-line'], A6(A[o], A[o + 1], A[o + 2], A[o + 3], Math.max(.2, A[o + 4] - .5), Math.max(.2, A[o + 5] - .5)), 0); }
        else if (kindOf[i] === PROP.pool && S.ornaments !== 'survey') { quad(INK['pool-rim'], A6(A[o], A[o + 1], A[o + 2], A[o + 3], A[o + 4] + .35, A[o + 5] + .35), 0); quad(INK.pool, A, o); if (rich && k >= DETAIL.props) quad(INK['pool-light'], A6(A[o] + LIGHT[0] * .1, A[o + 1] + LIGHT[1] * .1, A[o + 2], A[o + 3], A[o + 4] * .55, A[o + 5] * .4), 0); } }
      return;
    }
    const plan = S.roofs === 'plan', flat = S.roofs === 'flat', shaded = !plan && !flat, Q = F.quads, P = F.parts, own = T.own;
    // From afar a roof takes its earth's darkest tone, so that pale houses stand out from pale streets.
    if (k < DETAIL.facets) { for (const i of own) { const ink = plan ? T.planInk(i) : T.ROOF[F.material[i]][2]; if (T.splat) T.splat(ink, P, i * 6); else T.poly(ink, i); } return; }
    const vault = R_.vault, side = (i, e) => { const a = i * 8 + e * 2, b = i * 8 + (e * 2 + 2) % 8, l = Math.hypot(Q[b] - Q[a], Q[b + 1] - Q[a + 1]) || 1; return [Q[a], Q[a + 1], Q[b], Q[b + 1], (Q[b + 1] - Q[a + 1]) / l, (Q[a] - Q[b]) / l, l]; };
    const across = (i, t) => { const o = i * 8, f = (t + 1) / 2; return [Q[o] + (Q[o + 6] - Q[o]) * f, Q[o + 1] + (Q[o + 7] - Q[o + 1]) * f, Q[o + 2] + (Q[o + 4] - Q[o + 2]) * f, Q[o + 3] + (Q[o + 5] - Q[o + 3]) * f]; };
    // The floor of a part: its corners drawn in by `d` metres from every side with a parapet, along the sides that meet there.
    const within = (i, d) => { const o = i * 8, c = [0, 1, 2, 3].map((n) => [Q[o + n * 2], Q[o + n * 2 + 1]]), mask = F.joined[i];
      return c.map((p, n) => { const a = c[(n + 3) % 4], b = c[(n + 1) % 4], la = far(a, p) || 1, lb = far(p, b) || 1, ax = (p[0] - a[0]) / la, ay = (p[1] - a[1]) / la, bx = (b[0] - p[0]) / lb, by = (b[1] - p[1]) / lb, turn = ax * by - ay * bx; if (turn < .2) return p;
        // Moving off the side before means going on along the side after, and the other way round.
        const u = mask >> (n + 3) % 4 & 1 ? 0 : Math.min(d / turn, lb * .4), v = mask >> n & 1 ? 0 : Math.min(d / turn, la * .4); return [p[0] + bx * u - ax * v, p[1] + by * u - ay * v]; }); };
    for (const i of own) {
      const roof = T.ROOF[F.material[i]];
      const parapet = shaded && k >= .7 && F.roof[i] !== vault;
      if (parapet) { // Parapets: the roof in its pale tone, and within them its floor, drawn in wherever an outer wall stands.
        T.poly(roof[0], i); const q = within(i, .42); sink.move(roof[1], ...q[0]); for (let n = 1; n < 4; n++) sink.line(...q[n]); sink.close();
        for (let e = 0; e < 4; e++) { if (F.joined[i] >> e & 1) continue; const [, , , , nx, ny, l] = side(i, e); if (nx * LIGHT[0] + ny * LIGHT[1] <= .2 || l < 2) continue; const a = q[e], b = q[(e + 1) % 4], c = [a[0] - LIGHT[0] * .72, a[1] - LIGHT[1] * .72], d = [b[0] - LIGHT[0] * .72, b[1] - LIGHT[1] * .72]; sink.move(INK['flat-shade'], a[0], a[1]); sink.line(b[0], b[1]); sink.line(d[0], d[1]); sink.line(c[0], c[1]); sink.close(); }
      } else if (plan) T.poly(T.planInk(i), i); else if (flat || F.roof[i] !== vault || k < .3) T.poly(roof[1], i);
      else { // A vault: a lit side, a crown and a shaded side along its whole length.
        const o = i * 6, lit = -P[o + 3] * LIGHT[0] + P[o + 2] * LIGHT[1] > 0 ? 1 : -1;
        for (const [a, b, tone] of [[1, .42, 0], [.42, -.4, 1], [-.4, -1, 2]]) { const p = across(i, a * lit), q = across(i, b * lit); sink.move(roof[tone], p[0], p[1]); sink.line(p[2], p[3]); sink.line(q[2], q[3]); sink.line(q[0], q[1]); sink.close(); } }
      // Weathering is the house's own, so that its ranges stay one roof.
      if (S.weather && !plan) { const w = (Math.imul(F.owner[i] + 1, 0x9e3779b1) >>> 0) % 13; if (w < 6) T.poly(INK[['weather-light', 'weather-dark', 'weather-warm', 'patch-light'][w & 3]], i); }
      if (k >= T.edgesFrom) for (let e = 0; e < 4; e++) if (!(F.joined[i] >> e & 1)) { const [ax, ay, bx, by] = side(i, e); sink.seg(INK.edge, ax, ay, bx, by); }
      if (S.shade && k >= DETAIL.lines) for (let e = 0; e < 4; e++) { const [ax, ay, bx, by, nx, ny] = side(i, e); if (F.joined[i] >> e & 1 || nx * LIGHT[0] + ny * LIGHT[1] > -.2) continue; sink.seg(INK['shade-edge'], ax + nx * .25, ay + ny * .25, bx + nx * .25, by + ny * .25); }
      if (k < DETAIL.lines) continue;
      if (S.hatch && F.buildings.form[F.owner[i]] === 2) { // Hatched square to its own length, as every large building of a survey is.
        const o = i * 6, c = [0, 2, 4, 6].map((n) => [Q[i * 8 + n], Q[i * 8 + n + 1]]), on = (p) => (p[0] - P[o]) * P[o + 2] + (p[1] - P[o + 1]) * P[o + 3], end = Math.max(...c.map(on)); for (let t = Math.min(...c.map(on)) + 1.2; t < end; t += 1.6) { const cut = []; for (let e = 0; e < 4; e++) { const p = c[e], q = c[(e + 1) % 4], a = on(p) - t, z = on(q) - t; if (a < 0 !== z < 0) cut.push(p[0] + (q[0] - p[0]) * a / (a - z), p[1] + (q[1] - p[1]) * a / (a - z)); } if (cut.length === 4) sink.seg(INK.hatch, ...cut); } }
      if (F.roof[i] === vault) { const p = across(i, 0); sink.seg(plan ? INK['plan-line'] : flat ? INK.edge : INK['flat-joint'], p[0], p[1], p[2], p[3]); if (shaded && k >= DETAIL.props) for (let f = .12, n = 0; f < .95; f += .19, n++) { const a = across(i, -1), b = across(i, 1); sink.seg(INK['flat-joint'], a[0] + (a[2] - a[0]) * f, a[1] + (a[3] - a[1]) * f, b[0] + (b[2] - b[0]) * f, b[1] + (b[3] - b[1]) * f); } continue; }
      if (!shaded) continue;
      // Plaster renewed in one place or another.
      if (rich && k >= DETAIL.props && hashOf(i, 61) < .5) { const a = .12 + hashOf(i, 62) * .5, b = Math.min(.9, a + .14 + hashOf(i, 63) * .22), c = .2 + hashOf(i, 64) * .3, d = Math.min(.82, c + .22 + hashOf(i, 65) * .3), o = i * 8, p = (u, v) => at([[Q[o], Q[o + 1]], [Q[o + 2], Q[o + 3]], [Q[o + 4], Q[o + 5]], [Q[o + 6], Q[o + 7]]], u, v), ink = INK[hashOf(i, 67) < .6 ? 'patch-light' : 'weather-dark'], q = [p(a, c), p(b, c + .06), p(b - .03, d), p(a + .04, d - .05)]; sink.move(ink, ...q[0]); for (let n = 1; n < 4; n++) sink.line(...q[n]); sink.close(); }
      const fort = F.buildings.form[F.owner[i]] === 2; if (F.buildings.fn[F.owner[i]] === FN.military && F.storeys[i] > 2 && k >= DETAIL.props) for (let e = 0; e < 4; e++) { if (fort && (F.joined[i] >> e & 1 || e === 2 && F.joined[i])) continue; const [ax, ay, bx, by, nx, ny, l] = side(i, e); for (let t = .6; t < l; t += 1.3) quad(INK[fort ? 'merlon' : 'crenel'], A6(ax + (bx - ax) * t / l - nx * .25, ay + (by - ay) * t / l - ny * .25, (bx - ax) / l, (by - ay) / l, .34, .26), 0); }
    }
    if (k < DETAIL.lines) return;
    const poly = (ink, q) => { sink.move(ink, q[0][0], q[0][1]); for (let n = 1; n < q.length; n++) sink.line(q[n][0], q[n][1]); sink.close(); };
    const shade = (ink, B, h) => poly(ink, swept(corners(rect(B[0], B[1], B[2], B[3], B[4], B[5])), -LIGHT[0] * h, -LIGHT[1] * h));
    for (const i of C.props) {
      const kind = kindOf[i], o = i * 6; if (kind < PROP.court || kind === PROP.court || kind === PROP.pool) continue; const x = A[o], y = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], B = A6(x, y, ux, uy, hu, hv), h = hashOf(i, 21);
      if (kind === PROP.dome || kind === PROP.tiled) { // A dome on its drum, lit from the light; a plan or an atlas draws its circle.
        if (!shaded) { const ink = plan ? INK['plan-line'] : INK.edge; for (let n = 0; n < 10; n++) { const a = n * .6283, b = a + .6283; sink.seg(ink, x + Math.cos(a) * hu, y + Math.sin(a) * hu, x + Math.cos(b) * hu, y + Math.sin(b) * hu); } continue; }
        const d = kind === PROP.tiled ? 'dome-tile-' : 'dome-'; if (hu * k < 1) continue; sink.dot(INK['dome-shade'], x - LIGHT[0] * hu * .42, y - LIGHT[1] * hu * .42, hu); sink.dot(INK['dome-base'], x, y, hu * 1.04); sink.dot(INK[d + 0], x, y, hu * .92); sink.dot(INK[d + 1], x + LIGHT[0] * hu * .14, y + LIGHT[1] * hu * .14, hu * .7); sink.dot(INK[d + 2], x + LIGHT[0] * hu * .34, y + LIGHT[1] * hu * .34, hu * .3); continue; }
      if (kind === PROP.turret || kind === PROP.tower || kind === PROP.minaret || kind === PROP.dovecote) { const square = kind === PROP.tower, ring = kind === PROP.minaret || kind === PROP.dovecote;
        if (!shaded) { const fill = plan ? INK['plan-landmark'] : T.ROOF[M.clay][1], ink = plan ? INK['plan-line'] : INK.edge; if (square) { quad(fill, B, 0); outline(ink, B, 0); } else { sink.dot(fill, x, y, hu); for (let n = 0; n < 12; n++) { const a = n * .5236, b = a + .5236; sink.seg(ink, x + Math.cos(a) * hu, y + Math.sin(a) * hu, x + Math.cos(b) * hu, y + Math.sin(b) * hu); } } continue; }
        // The taller a tower, the longer its shadow over what stands beside it: a slender one throws the longest.
        const long = kind === PROP.minaret ? 6.5 + hu * 2 : kind === PROP.dovecote ? 2.6 : 2.4 + hu * .6, r = hu * .8, dx = -LIGHT[0], dy = -LIGHT[1]; poly(INK['tower-shade'], [[x - dy * r, y + dx * r], [x + dy * r, y - dx * r], [x + dy * r * .8 + dx * long, y - dx * r * .8 + dy * long], [x - dy * r * .8 + dx * long, y + dx * r * .8 + dy * long]]); if (!square) sink.dot(INK['tower-shade'], x + dx * long, y + dy * long, r * .8);
        if (kind === PROP.minaret) { // Its shaft, the gallery round it and a tiled cap, one within the other.
          sink.dot(INK['dome-base'], x, y, hu); sink.dot(INK['dome-1'], x, y, hu * .86); sink.dot(INK['dome-2'], x + LIGHT[0] * hu * .06, y + LIGHT[1] * hu * .06, hu * .7); sink.dot(INK['dome-tile-0'], x, y, hu * .46); sink.dot(INK['dome-tile-1'], x + LIGHT[0] * hu * .08, y + LIGHT[1] * hu * .08, hu * .32); sink.dot(INK['dome-tile-2'], x + LIGHT[0] * hu * .16, y + LIGHT[1] * hu * .16, hu * .14); continue; }
        if (ring) { sink.dot(INK['turret'], x, y, hu); sink.dot(INK['turret-top'], x + LIGHT[0] * hu * .08, y + LIGHT[1] * hu * .08, hu * .84); for (let n = 0; n < 9; n++) { const a = n * .698; sink.dot(INK['kiln-mouth'], x + Math.cos(a) * hu * .56, y + Math.sin(a) * hu * .56, .13); } continue; }
        if (square) { quad(INK.turret, B, 0); quad(INK['turret-top'], A6(x, y, ux, uy, hu - .5, hu - .5), 0); } else { sink.dot(INK.turret, x, y, hu); sink.dot(INK['turret-top'], x, y, hu - .42); }
        if (k < DETAIL.props) continue; if (square) for (let e = 0; e < 4; e++) { const nx = [ux, -uy, -ux, uy][e], ny = [uy, ux, -uy, -ux][e], many = Math.max(2, Math.round(hu * 2 / 1.2)); for (let n = 0; n < many; n++) { const t = ((n + .5) / many * 2 - 1) * (hu - .5); quad(INK.merlon, A6(x + nx * (hu - .72) - ny * t, y + ny * (hu - .72) + nx * t, -ny, nx, .33, .2), 0); } }
        else { const many = Math.max(7, Math.round(6.283 * (hu - .62) / 1.35)); for (let n = 0; n < many; n++) { const a = n * 6.283 / many, c = Math.cos(a), s = Math.sin(a); quad(INK.merlon, A6(x + c * (hu - .62), y + s * (hu - .62), -s, c, .33, .2), 0); } } continue; }
      if (plan && kind >= PROP.arcade && kind < PROP.arcade + 4) { outline(INK['plan-line'], B, 0); continue; }
      if (!rich || !shaded) continue;
      if (kind === PROP.windcatch) { // A square shaft that catches the wind, open to its four quarters.
        shade(INK['upper-shade'], B, 1.5); quad(INK['upper-limewash'], B, 0); outline(INK['upper-edge'], B, 0); if (k >= DETAIL.props) { quad(INK.door, A6(x, y, ux, uy, hu * .62, hv * .62), 0); for (const s of [-1, 1]) sink.seg(INK.pergola, x + (ux - uy * s) * hu * .6, y + (uy + ux * s) * hu * .6, x - (ux - uy * s) * hu * .6, y - (uy + ux * s) * hu * .6); } continue; }
      if (kind >= PROP.arcade && kind < PROP.arcade + 4) { // A walk along a court: a low roof on pillars that open to it.
        shade(INK['upper-shade'], B, .5); quad(INK['upper-' + L.FABRIC.MATERIALS[M.mudbrick + kind - PROP.arcade]], B, 0); const ax = x - uy * hv, ay = y + ux * hv; sink.seg(INK.arcade, ax - ux * hu, ay - uy * hu, ax + ux * hu, ay + uy * hu); if (k >= DETAIL.props) for (let n = 0, many = Math.max(1, Math.round(hu * 2 / 1.9)); n <= many; n++) { const t = (n / many * 2 - 1) * (hu - .25); sink.dot(INK.column, ax + ux * t, ay + uy * t, .24); } continue; }
      if (kind >= PROP.upper) { const up = kind < PROP.hut; shade(INK['upper-shade'], B, up ? .95 : .7); quad(INK['upper-' + L.FABRIC.MATERIALS[M.mudbrick + (kind - PROP.upper & 3)]], B, 0); if (k >= 1.1) outline(INK['upper-edge'], B, 0); if (up && k >= DETAIL.props) quad(INK['upper-floor'], A6(x, y, ux, uy, hu - .3, hv - .3), 0); if (!up && k >= DETAIL.props) quad(INK.door, A6(x + ux * hu * .55, y + uy * hu * .55, ux, uy, hu * .28, hv * .72), 0); continue; }
      if (fitting(kind, i, B, k, sink, T) || k < DETAIL.props) continue;
      if (kind === PROP.pergola) { shade(INK['cloth-shade'], B, .45); for (let t = -hu; t <= hu + .01; t += .6) sink.seg(INK.pergola, x + ux * t + uy * hv, y + uy * t - ux * hv, x + ux * t - uy * hv, y + uy * t + ux * hv); for (let n = 0; n < 6; n++) sink.dot(INK.vine, x + ux * (hashOf(i, 60 + n) - .5) * 1.8 * hu - uy * (hashOf(i, 70 + n) - .5) * 1.7 * hv, y + uy * (hashOf(i, 60 + n) - .5) * 1.8 * hu + ux * (hashOf(i, 70 + n) - .5) * 1.7 * hv, .34 + hashOf(i, 80 + n) * .3); }
    }
  }

  /** A flat-roofed part's shadow: what its own outer walls away from the light throw, `h` metres long. Ranges of one house throw none on each other. */
  function shadow(F, i, h, ink, sink) {
    const Q = F.quads, o = i * 8, dx = -LIGHT[0] * h, dy = -LIGHT[1] * h;
    for (let e = 0; e < 4; e++) { if (F.joined[i] >> e & 1) continue; const a = o + e * 2, b = o + (e * 2 + 2) % 8, ax = Q[a], ay = Q[a + 1], bx = Q[b], by = Q[b + 1]; if ((by - ay) * dx - (bx - ax) * dy <= 0) continue;
      sink.move(ink, ax, ay); sink.line(ax + dx, ay + dy); sink.line(bx + dx, by + dy); sink.line(bx, by); sink.close(); }
  }

  /** Piers of rough stone with a paler edge and posts to moor at, and lighter stages and walks of palm wood on their piles. */
  function decks(F, C, k, sink, S, { INK, DETAIL, quad, outline }) {
    // Their shadow lies on the water beneath them, never on the next deck.
    const A = F.docks; if (S.shadows && k >= DETAIL.facets) for (const i of C.docks) { const o = i * 6; quad(INK['deck-shade'], A6(A[o] - LIGHT[0] * 1.2, A[o + 1] - LIGHT[1] * 1.2, A[o + 2], A[o + 3], A[o + 4], A[o + 5]), 0); }
    for (const i of C.docks) { const o = i * 6, x = A[o], y = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux, stone = hv > 2.3; quad(INK[stone ? 'mole' : 'palm-deck'], A, o); if (k < DETAIL.facets) continue;
      if (!stone) { for (let t = -hu + 1.2; t < hu; t += 2.8) for (const s of [-1, 1]) sink.dot(INK.piling, x + ux * t + vx * s * (hv + .1), y + uy * t + vy * s * (hv + .1), .28); if (k >= DETAIL.lines) for (let t = -hu + .4; t < hu; t += .8) sink.seg(INK['palm-plank'], x + ux * t - vx * hv, y + uy * t - vy * hv, x + ux * t + vx * hv, y + uy * t + vy * hv); continue; }
      if (k < DETAIL.lines) continue; for (const s of [-1, 1]) sink.seg(INK['mole-edge'], x - ux * hu + vx * s * (hv - .3), y - uy * hu + vy * s * (hv - .3), x + ux * hu + vx * s * (hv - .3), y + uy * hu + vy * s * (hv - .3));
      if (k < DETAIL.props || !S.props) continue; for (let t = -hu + .9, n = 0; t < hu; t += 2.6, n++) { const s = [-.35, .3, -.05][n % 3]; sink.seg(INK['mole-joint'], x + ux * t - vx * (hv - .6), y + uy * t - vy * (hv - .6), x + ux * t + vx * hv * s, y + uy * t + vy * hv * s); sink.seg(INK['mole-joint'], x + ux * (t + 1.2) + vx * hv * s, y + uy * (t + 1.2) + vy * hv * s, x + ux * (t + 1.2) + vx * (hv - .6), y + uy * (t + 1.2) + vy * (hv - .6)); } for (let t = -hu + 3; t < hu; t += 6) for (const s of [-1, 1]) sink.dot(INK['mooring-post'], x + ux * t + vx * s * (hv - .7), y + uy * t + vy * s * (hv - .7), .24); }
  }
  /** Stalls: level cloth on poles, a fold or stripes across it, and goods on a mat before it. */
  function stalls(F, C, k, sink, S, { INK, DETAIL, hashOf, quad }) {
    const A = F.stalls; for (const i of C.stalls) { const o = i * 6, x = A[o], y = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux; quad(INK['cloth-' + F.stallColour[i]], A, o); if (k < DETAIL.lines || !S.awnings) continue;
      const h = hashOf(i, 13), step = h < .3 ? .55 : h < .6 ? hu * .67 : hu; for (let t = -hu + step; t < hu - .1; t += step) sink.seg(INK['cloth-fold'], x + ux * t - vx * hv, y + uy * t - vy * hv, x + ux * t + vx * hv, y + uy * t + vy * hv);
      const m = hv + .5; quad(INK['mat-' + ((hashOf(i, 15) * 3) | 0)], A6(x + vx * m, y + vy * m, ux, uy, hu * .78, .4), 0); if (k >= DETAIL.props) for (let t = -hu * .66; t < hu * .7; t += .5) { const g = hashOf(i * 31 + Math.round(t * 4), 17); if (g < .75) sink.dot(INK['goods-' + ((g * 10) % 3 | 0)], x + ux * t + vx * m, y + uy * t + vy * m, .15 + g * .1); } }
  }
  /** A boat close up: a slim open boat with its thwarts, or a broad-sterned one with a raked spar slung across it and cloth over its stern. */
  function boat(F, i, k, sink, { INK, DETAIL, hashOf, quad }) {
    const A = F.boats, o = i * 6, dir = hashOf(i, 22) < .5 ? 1 : -1, x = A[o], y = A[o + 1], ux = A[o + 2] * dir, uy = A[o + 3] * dir, hl = A[o + 4], hb = A[o + 5], small = hl < 3.6, on = (a, b) => [x + ux * a * hl - uy * b * hb, y + uy * a * hl + ux * b * hb], poly = (ink, q) => { sink.move(ink, ...q[0]); for (let n = 1; n < q.length; n++) sink.line(...q[n]); sink.close(); };
    const shape = small ? [[-1, 0], [-.6, -.72], [.35, -.84], [1.05, 0], [.35, .84], [-.6, .72]] : [[-1, -.6], [-.5, -1], [.25, -.94], [.78, -.5], [1.12, 0], [.78, .5], [.25, .94], [-.5, 1], [-1, .6]]; poly(INK[['boat', 'boat-dark', 'boat-red', 'boat'][(hashOf(i, 23) * 4) | 0]], shape.map(([a, b]) => on(a, b))); poly(INK['boat-deck'], shape.map(([a, b]) => on(a * .82, b * .66)));
    if (k < DETAIL.props) return; if (small) { for (const a of [-.34, .22]) sink.seg(INK.thwart, ...on(a, -.6), ...on(a, .6)); return; }
    const c = on(-.62, 0); quad(INK.cover, A6(c[0], c[1], ux, uy, hl * .22, hb * .62), 0); const s = hashOf(i, 24) < .5 ? 1 : -1; sink.seg(INK.sail, ...on(-.72, -.75 * s), ...on(.98, .5 * s)); sink.dot(INK.mast, ...on(.14, -.02), .22);
  }

  L.FABRIC_THEMES.desert = { homes: HOMES, style, palette, surface, block, landmark, square, pier, quay, homestead, draw, decks, stalls, boat, shadow, palm, /** Works at the end of a lane. */ site: { roof: R_.flat, material: M.mudbrick } };
})();
