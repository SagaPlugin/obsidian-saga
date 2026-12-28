/* eslint-disable */
// Saga City Structure Lab: the Chinese theme of a City's buildings, squares and docks and of its farms (`L.FABRIC_THEMES`, see `fabric.js`).
// A home is a walled compound: separate halls about one or more courts, one behind the other, with a gate to the street. Along busy
// streets stand rows of narrow, deep shophouses. Every hall has a tiled or thatched roof under a heavy ridge; a rich one sweeps up at
// its corners. Large buildings are courts of halls on one axis, under glazed roofs that tell them from the grey town. Everything is set
// out in metres on a four-sided plot and turned into shares of it, so it follows a crooked street and never leaves its plot.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['fabric-chinese'] = initialise;
  const { FN, M, R_, FENCE, YARD, GROUND, PROP, LIGHT, clamp, area, pip, pick, rect, corners, outlineOf, boxOf, meets, holds, toSegment, clipTo, swept, at, sub, far, sizeOf, dirOf, frame, facing, about, uneven, lotsOf, precinct, plaza, shades, fitting } = L.FABRIC_KIT;
  const TILES = [M.greytile, M.oldtile, M.darktile, M.thatch];
  /** A compound is the home of several households: the share of a City's residential buildings that are drawn. */
  const HOMES = .75;
  /** What a hall's `joined` says of its ends: a stepped fire wall at its near end, at its far end. */
  const FIRE = { near: 1, far: 2 };
  /** Which glaze a covering's ridges and eaves have; plain tiles have none. */
  const GLAZE = { [M.trimmed]: 'glaze', [M.greenglaze]: 'glaze', [M.goldglaze]: 'gold', [M.blueglaze]: 'azure' };

  /** How a neighbourhood builds. `loose` is how often a home stands apart from its neighbours; `wealth` is 0 to 3; `busy` how often a home on a wide street is a shophouse. */
  function style(hood, P, rnd) {
    const p = clamp(P.prosperity | 0, 0, 3), s = { w: 12.5, depth: 27, fill: 1, vacant: .02, storeys: 1.2, wide: .1, regular: false, jitter: .24, loose: .04, green: .35, wealth: p, busy: .45 };
    const set = (o) => Object.assign(s, o);
    switch (hood.character) {
      case 'organic': set({ w: 11.4, jitter: .3, busy: .6, green: .28 }); break;
      case 'roadside': set({ w: 12, depth: 30, loose: .28, green: .55 }); break;
      case 'planned': set({ w: 14, jitter: .08, regular: true, wide: .05 }); break;
      case 'waterfront': set({ w: 12.5, busy: .7, green: .2 }); break;
      case 'terrain': set({ w: 11.5, loose: .3, green: .5 }); break;
    }
    switch (hood.role) {
      case 'market': set({ w: s.w * .84, busy: .95, green: s.green - .12 }); break;
      case 'merchant': set({ w: s.w * 1.4, wealth: Math.min(3, p + 1), busy: .4, green: s.green + .1 }); break;
      case 'civic': set({ w: s.w * 1.3, busy: .2 }); break;
      case 'craft': set({ busy: s.busy + .1 }); break;
      case 'poor': set({ w: s.w * .7, wealth: 0, jitter: s.jitter + .08, busy: .35 }); break;
      case 'suburb': set({ w: s.w * 1.2, loose: .55, vacant: s.vacant + .03, green: .75, busy: .2 }); break;
    }
    if (P.density === 0) set({ w: s.w * 1.15, loose: s.loose + .2, green: s.green + .2 }); else if (P.density === 2) set({ w: s.w * .9, loose: s.loose * .4, green: s.green - .1, busy: s.busy + .15 });
    if (P.age >= 2 && !s.regular) s.jitter += .06;
    if (P.regular && !s.regular) set({ jitter: s.jitter * .4, wide: s.wide * .5 });
    set({ vacant: s.vacant + [.045, .012, 0, -.015][P.pressure] });
    // Beyond the walls: thatched cottages in small yards, whatever the City's wealth.
    if (hood.extramural) set({ w: s.w * .85, wealth: 0, loose: s.loose + .2, busy: .2, green: s.green + .15 });
    s.vacant = clamp(s.vacant, 0, .1); s.loose = clamp(s.loose, 0, .8); s.green = clamp(s.green, .1, 1); s.busy = clamp(s.busy, 0, 1);
    return s;
  }
  /** Weights of new, weathered and dark clay tiles and of thatch, by the neighbourhood's own standing. */
  function palette(hood, P, rnd) {
    const p = hood.role === 'poor' || hood.extramural ? 0 : hood.role === 'merchant' ? Math.min(3, P.prosperity + 1) : clamp(P.prosperity | 0, 0, 3);
    const w = [[1.2, 2.4, .8, 4.6], [2.6, 3, 1.4, 1.8], [3.4, 2.2, 2.2, .12], [3.2, 1.2, 3, 0]][p].slice();
    w[pick(rnd, w)] *= 1.6; return w;
  }
  /** Beaten earth, with stone slabs on the main streets of a comfortable City and on every street of a wealthy one. */
  const surface = (cls, prosperity, extramural) => { const p = Math.max(0, (prosperity | 0) - (extramural ? 2 : 0)); return cls >= 3 ? (p >= 2 ? 'slab' : p >= 1 ? 'gravel' : 'dirt') : cls === 2 ? (p >= 3 ? 'slab' : p >= 2 ? 'gravel' : 'dirt') : 'dirt'; };

  // ---------------------------------------------------------------- building
  /** What every building of the theme is built with; `begin` starts a list for the halls that follow. */
  function builder({ out, rnd, prop, tree, addPart, green, cover }) {
    let parts = []; const from = out.fences.length;
    const between = (a, b) => a + rnd() * (b - a);
    /** One wall serves both sides of it: none is raised along another of this block. */
    const beside = (x, y) => { const A = out.fences; for (let i = from; i < A.length; i += 4) if (toSegment(x, y, A[i], A[i + 1], A[i + 2], A[i + 3]) < .5) return true; return false; };
    const wall = (a, b, kind) => { if (far(a, b) > .5 && ![.12, .5, .88].every((t) => beside(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))) { out.fences.push(a[0], a[1], b[0], b[1]); out.fenceKind.push(kind ?? FENCE.coped); } };
    const ground = (ring, kind) => { out.grounds.push(ring); out.groundKind.push(kind); };
    const bed = (R) => { out.parcels.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.yard.push(YARD.beds); };
    /** One hall on `q`, its ridge along its first side, which is its front. */
    const hall = (b, q, roof, material, storeys, ends) => { const m = [(q[0][0] + q[3][0]) / 2, (q[0][1] + q[3][1]) / 2], n = [(q[1][0] + q[2][0]) / 2, (q[1][1] + q[2][1]) / 2], l = far(m, n), A = Math.abs(area(q)); if (l < 1 || A < 2) return null;
      const R = rect((m[0] + n[0]) / 2, (m[1] + n[1]) / 2, (n[0] - m[0]) / l, (n[1] - m[1]) / l, l / 2, A / l / 2); addPart(R, roof, material, storeys, b, true, q, ends || 0);
      const part = { R, q, storeys, shape: outlineOf(q), held: [] }; parts.push(part); return part; };
    /** What stands before a hall's front: a stone terrace with steps for a great one, and its pillars under the eave. */
    const front = (T, g, deep) => { if (!T || g < 2) return; const q = T.q, d = dirOf(q[0], q[1]), m = [(q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2], l = far(q[0], q[1]), D = deep ?? .9;
      prop(PROP.terrace, rect(m[0] + d[1] * (D / 2 - .1), m[1] - d[0] * (D / 2 - .1), d[0], d[1], l / 2 - .15, D / 2 + .1)); if (l > 6) prop(PROP.stair, rect(m[0] + d[1] * (D + .3), m[1] - d[0] * (D + .3), d[0], d[1], Math.min(1.5, l * .14), .35));
      prop(g > 2 ? PROP.pillars : PROP.posts, rect(m[0] + d[1] * .28, m[1] - d[0] * .28, d[0], d[1], l / 2 - .35, .1)); };
    /** An uneven ring about a point, for water and for trodden or planted ground. */
    const blob = (x, y, d, rx, ry, rough) => uneven(rnd, x, y, d, rx, ry, rough);
    const leafy = (p, r) => tree(p[0], p[1], r, (rnd() * 3) | 0), pine = (p, r) => tree(p[0], p[1], r, 3), bamboo = (p, r) => tree(p[0], p[1], r, 4);
    /** A row of bamboo along a line, each clump a little off it. */
    const hedge = (a, b, many) => { for (let n = 0; n < many; n++) { const f = (n + .5 + (rnd() - .5) * .5) / many, r = between(.95, 1.55); bamboo([a[0] + (b[0] - a[0]) * f + (rnd() - .5) * .5, a[1] + (b[1] - a[1]) * f + (rnd() - .5) * .5], r); } };
    /** A garden: a pond among rocks with an open pavilion beside it, pines, and bamboo along the wall. A small one has only its trees and rocks. */
    const garden = (b, q, g) => {
      const f = frame(q), { W, D } = f, size = Math.min(W, D); if (size < 2.6) return; ground(f.box(.35, .35, W - .35, D - .35), GROUND.lawn); const d = dirOf(q[0], q[1]), taken = [], clear = (x, y, r) => x > r * .7 && y > r * .7 && x < W - r * .7 && y < D - r * .7 && !taken.some((t) => Math.hypot((x - t[0]) / (t[2] + r * .75), (y - t[1]) / (t[3] + r * .75)) < 1);
      if (size > 7.4 && W * D > 105 && g >= 2 && rnd() < .8) {
        const left = rnd() < .5, x = W * (left ? between(.36, .46) : between(.54, .64)), y = D * between(.42, .58), rx = Math.min(W * .29, 9), ry = Math.min(D * .25, 7), p = f.to(x, y); ground(blob(p[0], p[1], d, rx, ry, .17), GROUND.pond); taken.push([x, y, rx * 1.05, ry * 1.05]);
        for (let n = 0, many = 5 + ((rnd() * 5) | 0), a = rnd() * 6.283; n < many; n++) { a += rnd() < .6 ? .35 : 1.5; const t = f.to(x + Math.cos(a) * rx * 1.16, y + Math.sin(a) * ry * 1.16), r = between(.35, .85), c = rnd() * 3; prop(PROP.rock, rect(t[0], t[1], Math.cos(c), Math.sin(c), r, r)); }
        const h = clamp(size * .17, 1.5, 2.3), px = clamp(x + (left ? 1 : -1) * (rx + h * .6), h + .5, W - h - .5), py = clamp(y + (rnd() - .5) * ry, h + .5, D - h - .5); if (W * D > 170 || rnd() < .5) { hall(b, f.box(px - h, py - h, px + h, py + h), R_.pavilion, g > 2 && rnd() < .4 ? M.trimmed : M.greytile, 1); taken.push([px, py, h * 1.3, h * 1.3]); }
      } else for (let n = 0; n < 3; n++) { const t = f.to(W * between(.2, .8), D * between(.2, .8)), r = between(.3, .7); prop(PROP.rock, rect(t[0], t[1], 1, 0, r, r)); }
      hedge(f.to(1.1, D - 1.2), f.to(W * between(.45, .95), D - 1.2), Math.min(8, Math.round(W * .32)));
      for (let n = 0, many = clamp(Math.round(W * D / 34), 2, 12), tries = 0; n < many && tries < 40; tries++) { const r = between(1.2, 2.3), x = rnd() * W, y = rnd() * (D - 2); if (!clear(x, y, r)) continue; const what = rnd(); if (what < .4) pine(f.to(x, y), r); else if (what < .55) bamboo(f.to(x, y), r * .8); else leafy(f.to(x, y), r); taken.push([x, y, r * .8, r * .8]); n++; }
    };
    /** A court: brick paving, or beaten earth with a path to the hall, and a tree, a well or jars where there is room. */
    const court = (q, g) => {
      const f = frame(q), { W, D } = f, size = Math.min(W, D); if (size < 1.7) return; if (g >= 2 || g === 1 && rnd() < .45) ground(q, GROUND.brick); else if (g === 1) ground(f.box(W / 2 - .55, 0, W / 2 + .55, D), GROUND.brick);
      const plant = (x, y, r) => { const s = r * .62; if (g >= 2) ground(f.box(x - s, y - s, x + s, y + s), GROUND.lawn); const p = f.to(x, y); if (g >= 2 && rnd() < .35) pine(p, r); else leafy(p, r); }, r = clamp(size * .2, .9, 1.75);
      if (size > 4.4 && rnd() < .5 + g * .1) { plant(W * .24, D * between(.28, .72), r); if (W > 6 && rnd() < .55) plant(W * .76, D * between(.28, .72), r * between(.8, 1.1)); }
      else if (size > 3.2 && rnd() < .3 + green * .5) plant(W * (rnd() < .5 ? .25 : .75), D * between(.3, .7), r);
      // A broad court has planted beds on either side of the way through it.
      if (g >= 1 && size > 6 && W > 8) for (const u of [.24, .76]) if (rnd() < .6) { const v = between(.3, .7), a = between(.9, 1.6), c = between(.8, 1.3); ground(f.box(W * u - a, D * v - c, W * u + a, D * v + c), GROUND.lawn); for (let n = 0; n < 3; n++) leafy(f.to(W * u + (n - 1) * a * .62, D * v + (rnd() - .5) * c), between(.45, .75)); }
      if (size > 3.6 && rnd() < .16) { const p = f.to(W * .5, D * between(.4, .62)); out.wells.push(p[0], p[1], .5); }
      if (rnd() < .6 - g * .08) prop(PROP.jars, about(f, W * (rnd() < .5 ? .12 : .88), D * between(.1, .3), .6, .32));
    };
    /** The gate of a compound in its street wall, its middle at `x`: a small tiled roof over two leaves, with lanterns for the rich. */
    const gate = (b, f, x, hw, deep, g, m, y0) => { const y = y0 || 0, T = hall(b, f.box(x - hw, y + .02, x + hw, y + deep), g === 3 || g === 2 && rnd() < .45 ? R_.swept : R_.flush, m, 2); if (y) return T; prop(PROP.door, about(f, x, -.02, hw * .5, .3)); if (g >= 2) for (const s of [-1, 1]) prop(PROP.lantern, about(f, x + s * hw * .82, -.25, .3)); return T; };

    /** A compound on `q`: a gate and a range on the street, then courts between halls, each court with its wings. `rest(quad)` takes ground left behind it. */
    const compound = (b, q, g, m, rest) => {
      const f = frame(q), { W, D, box } = f, rich = g >= 2, near = () => (rnd() < .72 ? m : cover(g)), great = g === 3 && rnd() < .5 ? M.trimmed : m, kind = m === M.thatch || g === 0 && rnd() < .4 ? FENCE.pale : FENCE.coped, e = .42;
      if (W < 6 && D > 12) { shophouse(b, q, g, m, false, rest || (() => {}), 0); return; }
      if (W < 6 || D < 8) { // A cottage: one hall on the street or behind its own yard, and a lean-to if there is room.
        const deep = Math.min(D - .3, clamp(D * .55, 3.4, 5.2)), before = D - deep > 2.4 && rnd() < .4, y = before ? D - deep - .15 : .15; hall(b, box(.3, y, W - .3, y + deep), R_.flush, m, 1);
        for (let i = 1; i < 4; i++) wall(q[i], q[(i + 1) % 4], kind); if (before) { wall(q[0], f.to(W * .3, 0), kind); wall(f.to(W * .3 + 1.6, 0), q[1], kind); } const y0 = before ? .3 : deep + .5, y1 = before ? y - .3 : D - .3; if (y1 - y0 > 2 && W > 4.4) { if (rnd() < .6) hall(b, facing(box(.35, y0, Math.min(2.5, W * .45), y1), 1), R_.lean, rnd() < .5 ? M.thatch : near(), 1); if (rnd() < green) leafy(f.to(W * .72, (y0 + y1) / 2), clamp((y1 - y0) * .3, .9, 1.6)); } return; }
      for (let i = 1; i < 4; i++) wall(q[i], q[(i + 1) % 4], kind);
      const left = rnd() < .5, across = (x, w) => (left ? [x, x + w] : [W - x - w, W - x]), hw = rich ? 1.6 : 1.2, F = D > 13 && (rich || rnd() < (g ? .7 : .25)) ? between(3.2, 3.9) + g * .2 : 0, porter = F && W > 15 && rnd() < .6 ? between(2.8, 4.2) : 0; let y;
      const [g0, g1] = across(porter + .2, 2 * hw), gx = (g0 + g1) / 2;
      if (F) { const [a0, a1] = across(porter + 2 * hw + .4, W - porter - 2 * hw - .8); hall(b, facing(box(a0, .15, a1, F), 2), R_.flush, near(), 1); if (porter) { const [p0, p1] = across(.4, porter - .35); hall(b, facing(box(p0, .15, p1, F), 2), R_.flush, near(), 1); } gate(b, f, gx, hw, F + (rich ? .4 : .1), g, great); y = F + .4; }
      else { wall(q[0], f.to(g0 + .2, 0), kind); wall(f.to(g1 - .2, 0), q[1], kind); if (kind === FENCE.coped) gate(b, f, gx, hw, 1.5, Math.min(1, g), m); y = kind === FENCE.coped ? 1.6 : .3; }
      const deep = 4.3 + g * .55 + rnd() * .9;
      // A rich house has an outer court for strangers, closed by a wall with a second, finer gate.
      if (rich && F && D - y > deep + 10) { const c = between(2.8, 3.8), v = y + c; court(box(e, y, W - e, v - .3), 2); wall(f.to(0, v), f.to(W / 2 - 1.5, v)); wall(f.to(W / 2 + 1.5, v), f.to(W, v)); gate(b, f, W / 2, 1.7, 2.3, g, great, v - 1.15); y = v + .9; }
      let want = clamp(W * between(.38, .58) + (g ? .6 : 0), 3.4, 8.5 + g * 1.3), room = D - .35 - y, h = deep, many = clamp(Math.floor(room / (want + deep + .3)), 0, [1, 2, 3, 4][g]);
      if (!many) { h = clamp(room * .52, 3.2, deep); want = room - h - .2; many = 1; if (want < 1.2) { hall(b, box(e, y, W - e, D - .35), R_.flush, m, 1); return; } }
      let spare = room - many * (want + h + .3); const tail = spare > 6.5 && rest; if (!tail) { const more = Math.min(spare / many, 2.6); want += more * .7; h += more * .25; spare = 0; }
      for (let n = 0; n < many; n++) {
        const c1 = y + want, chief = n === Math.max(0, many - (many > 2 ? 2 : 1)), ww = 2.6 + g * .22 + rnd() * .6, two = W - 2 * (ww + e) >= 3.3 + g * .3, one = W - ww - e >= 3.2, wings = [two && (g > 0 || rnd() < .55) || !two && one && left, two && (g > 0 || rnd() < .55) || !two && one && !left].map((v) => v && want > 4.2 && rnd() > [.3, .12, .04, .02][g]); let x0 = e, x1 = W - e;
        for (const s of [0, 1]) { const y0 = y + (rnd() < .3 ? .9 : .3), y1 = c1 - .35 - rnd() * .3; if (wings[s]) { const T = hall(b, facing(s ? box(W - e - ww, y0, W - e, y1) : box(e, y0, e + ww, y1), s ? 3 : 1), g ? R_.flush : rnd() < .5 ? R_.lean : R_.flush, near(), 1); if (g === 3) front(T, 2, .5); if (s) x1 -= ww + .1; else x0 += ww + .1; }
          else if (rich && want > 2.6 && W > 8.5) { hall(b, facing(s ? box(W - e - 1.4, y, W - e, c1) : box(e, y, e + 1.4, c1), s ? 3 : 1), R_.lean, near(), 1); if (s) x1 -= 1.5; else x0 += 1.5; } }
        court(box(x0, y, x1, c1), g);
        // The hall across the court, lower rooms at its ends.
        const ears = g > 0 && W > 11.5 && rnd() < .75 ? clamp(W * between(.14, .19), 2, 3.6) : 0, top = Math.min(D - .3, c1 + h); if (ears) for (const s of [0, 1]) hall(b, s ? box(W - e - ears, c1 + h * .24, W - e, top - .1) : box(e, c1 + h * .24, e + ears, top - .1), R_.flush, near(), 1);
        const sweeps = g === 3 ? chief || rnd() < .6 : g === 2 && chief && rnd() < .55, T = hall(b, box(e + (ears ? ears + .2 : 0), c1, W - e - (ears ? ears + .2 : 0), top), !sweeps ? R_.flush : chief && g === 3 && W > 14 && rnd() < .4 ? R_.tiered : R_.swept, chief ? great : near(), chief ? (g > 0 && rnd() < .3 ? 3 : 2) : g ? 2 : 1); if (chief || g === 3) front(T, g);
        y = top + .3; }
      if (tail) rest(box(0, y, W, D));
    };
    /** A shophouse, narrow and deep: a hall of two floors on the street, then halls and small light wells by turns. `open` has its counters out. */
    const shophouse = (b, q, g, m, open, rest, fire) => {
      const f = frame(q), { W, D, box } = f; let y = 0, h = Math.min(D, between(5.4, 7.6)); if (D - h < 3) h = D;
      const back = g < 2 && rnd() < .4 ? between(.2, .9) : .05; hall(b, box(.06, back, W - .06, h - .05), R_.flush, m, rnd() < .16 + g * .06 ? 3 : 2, fire); y = h;
      while (D - y > 5.6 && y < 26) { const c = between(1.9, 3.1), side = rnd() < .5, h2 = Math.min(D - y - c, between(3.8, 5.6)); court(box(side ? 1.35 : .1, y, side ? W - .1 : W - 1.35, y + c), Math.min(1, g)); hall(b, facing(side ? box(.1, y, 1.3, y + c) : box(W - 1.3, y, W - .1, y + c), side ? 1 : 3), R_.lean, m, 1); y += c; hall(b, box(.06, y, W - .06, y + h2), R_.flush, rnd() < .7 ? m : cover(g), y < 12 && rnd() < .5 ? 2 : 1, fire); y += h2; if (rnd() < [.55, .3, .2, .2][g]) break; }
      wall(f.to(0, h), q[3]); wall(f.to(W, h), q[2]); wall(q[2], q[3]);
      const hue = rnd(); if (open) { const bays = Math.max(1, Math.round(W / 2.6)); for (let n = 0; n < bays; n++) if (rnd() < .72) prop(PROP.awning, about(f, (n + .5) * W / bays, -.42, W / bays / 2 - .1, .46));
        prop(PROP.sign, about(f, W * (hue < .5 ? .1 : .9), -.75, .16, .62)); if (rnd() < .4) prop(PROP.sign, about(f, W * (hue < .5 ? .62 : .38), -.65, .15, .5)); if (rnd() < .4) prop(PROP.lantern, about(f, W * .5, -.3, .3)); if (rnd() < .4) prop([PROP.sacks, PROP.jars, PROP.crate][(rnd() * 3) | 0], about(f, W * between(.25, .75), -1.15, .6, .36)); }
      else prop(PROP.door, about(f, W * between(.3, .7), -.02, .6, .28));
      if (D - y > 3) rest(box(0, y, W, D));
    };
    /** A shade on roof `q`, thrown by what stands on it. */
    const shade = (ring, q) => { const s = clipTo(ring, q); if (s.length < 3 || Math.abs(area(s)) < .3) return; for (const p of s) out.casts.push(p[0], p[1]); out.castAt.push(out.casts.length); };
    return { between, wall, ground, bed, hall, shade, front, blob, leafy, pine, bamboo, hedge, garden, court, gate, compound, shophouse, begin: (list) => { parts = list; }, parts: () => parts };
  }

  /** One block's buildings, courts, yards and trees. Returns how many ordinary buildings stand on it. */
  function block(X) {
    const { B, s, pal, rnd, plots, out, building, finish, addPart, prop, tree, deficit, left, after } = X, hood = B.hood; let count = 0;
    const usual = pick(rnd, pal), cover = (g) => { const c = rnd() < .55 ? usual : pick(rnd, pal); return TILES[c === 3 && (g >= 2 || rnd() < g * .5) ? 1 : c]; };
    const lots = lotsOf(X, YARD.earth), solids = lots.map((lot) => lot.foot), K = builder({ out, rnd, prop, tree, addPart, green: s.green, cover }), { between, wall, hall } = K;
    const court_ = (ring) => K.ground(ring, GROUND.brick), standing = () => clamp(Math.round(s.wealth + (rnd() - .5) * 1.4), 0, 3);

    /** A yard behind a house: kitchen beds, a shed or a sty, bamboo and a tree or two. */
    const yard = (b, q, g, m) => {
      const f = frame(q), { W, D } = f; for (let i = 1; i < 4; i++) wall(q[i], q[(i + 1) % 4], g ? FENCE.coped : FENCE.pale); if (W < 3 || D < 3) return; const mirrored = rnd() < .5, x = (v) => (mirrored ? W - v : v); let from = .6;
      if (W > 5.5 && D > 4.5 && rnd() < .7) { const w = between(2.6, 3.8), d = Math.min(D - .8, between(2.2, 3.4)), a = x(.4), c = x(.4 + w); hall(b, f.box(Math.min(a, c), D - .4 - d, Math.max(a, c), D - .4), rnd() < .5 ? R_.lean : R_.flush, rnd() < .55 ? M.thatch : m, 1); from = w + 1; }
      if (W - from > 3 && D > 3.6 && rnd() < .35 + s.green * .5) K.bed(about(f, x((from + W - .5) / 2), D * .5, (W - from - .6) / 2, D * .36)); else for (let n = 0, many = clamp(Math.round(W * D / 40), 1, 7); n < many; n++) if (rnd() < .35 + s.green * .5) K.leafy(f.to(x(between(from, W - 1)), D * between(.2, .75)), between(1.2, 2.1));
      if (W * D > 150) { const t = f.to(W * between(.35, .65), D * between(.3, .6)), d = dirOf(q[0], q[1]); if (rnd() < .5) prop(PROP.rack, about(f, W * between(.4, .6), D * .72, Math.min(3, W * .2), .5)); out.wells.push(t[0], t[1], .5); prop(PROP.woodpile, rect(t[0] + d[0] * 4, t[1] + d[1] * 4, d[0], d[1], 1.2, .5)); }
      if (rnd() < s.green * .6) K.hedge(f.to(x(from), D - .9), f.to(x(W - .8), D - .9), Math.max(1, Math.round((W - from) * .3))); if (rnd() < .5) prop(PROP.jars, about(f, x(W - 1), .7, .6, .32));
    };
    /** What lies behind a house: a second home while homes are missing, a garden for the rich, otherwise a yard. */
    const behind = (id, q, g, m) => {
      const [W, D] = sizeOf(q);
      if (deficit[hood] > 0 && D >= 7 && W >= 4.6 && rnd() < Math.min(.95, deficit[hood] / Math.max(1, after[hood] + 1))) { const own = building(FN.residential, hood, id, 0), low = Math.max(0, g - 1), m2 = cover(low); K.compound(own, q, low, m2, (rest) => yard(own, rest, low, m2)); finish(own); count++; deficit[hood]--; return; }
      const own = building(FN.outbuilding, hood, id, 1); if (g >= 2 && W > 5 && D > 5) { for (let i = 1; i < 4; i++) wall(q[i], q[(i + 1) % 4]); K.garden(own, q, g); } else yard(own, q, g, m); finish(own); if (!out.buildings[own].count) out.buildings.pop();
    };
    // What stands behind is a building of its own, begun once the house's own halls are done.
    let waiting = []; const later = (id, g, m) => (q) => { if (sizeOf(q)[1] > 3) waiting.push([id, q, g, m]); };
    const settle = (b) => { finish(b); const list = waiting; waiting = []; for (const args of list) behind(...args); };

    for (const lot of lots) {
      const P = lot.P, q = lot.q, f = frame(q), { W, D } = f, id = lot.id; after[hood]--; K.begin(lot.parts);
      if (lot.empty || W < 3 || D < 3) { // Open ground between houses: kitchen beds, fruit trees and bamboo behind a fence.
        const kind = s.wealth ? FENCE.coped : FENCE.pale; for (let i = 1; i < 4; i++) wall(q[i], q[(i + 1) % 4], kind); wall(q[0], f.to(W * .4, 0), kind); wall(f.to(W * .4 + 1.7, 0), q[1], kind); if (W < 3 || D < 3) continue;
        if (W > 6 && D > 7) K.bed(about(f, W / 2, D * .55, W * .36, D * .3)); for (let n = 0, many = 1 + ((rnd() * Math.min(5, W * D / 45)) | 0); n < many; n++) K.leafy(f.to(W * between(.12, .88), D * between(.08, .3)), between(1.4, 2.3)); if (rnd() < .6) K.hedge(f.to(1, D - 1.1), f.to(W - 1, D - 1.1), Math.max(1, Math.round(W * .28))); continue;
      }
      const g = standing(), m = cover(g), cut = (want, least) => (D - want < least ? D : want);
      if (P.fn === FN.warehouse) { // Stores: long plain roofs side by side, running in from the street, and a yard behind for loading.
        const b = building(P.fn, hood, id, 0), deep = cut(clamp(between(13, 24), 9, 26), 6), many = clamp(Math.round(W / between(5.2, 6.8)), 1, 6), roof = rnd() < .5 ? M.oldtile : M.darktile; count++;
        for (let n = 0; n < many; n++) { const short = rnd() < .3 ? between(0, 2) : 0, x0 = n * W / many, x1 = (n + 1) * W / many; hall(b, facing(f.box(x0 + .1, .1 + short, x1 - .1, deep), 1), R_.flush, rnd() < .8 ? roof : M.greytile, 2); prop(PROP.door, about(f, (x0 + x1) / 2, short, .95, .3)); }
        if (deep < D) { const Y = frame(f.box(0, deep, W, D)); for (let i = 1; i < 4; i++) wall(Y.q[i], Y.q[(i + 1) % 4]); for (let n = 0; n < 5; n++) prop([PROP.crate, PROP.sacks, PROP.barrow][(rnd() * 3) | 0], about(Y, Y.W * between(.12, .88), Y.D * between(.15, .8), .75, .5)); } finish(b); continue;
      }
      if (P.fn === FN.inn && (W <= 9.4 || D <= 13) && W > 3.6 && D > 6) { // An inn on a narrow plot: a tall house with two eaves over the street, rooms along a court behind it.
        const b = building(P.fn, hood, id, 0), h = Math.min(D - .2, clamp(W * .8, 4.8, 7)); count++; hall(b, f.box(.25, .3, W - .25, h), W > 5 ? R_.tiered : R_.swept, m, 3); prop(PROP.door, about(f, W / 2, .05, Math.min(1.1, W * .2), .3)); for (const s2 of [-1, 1]) prop(PROP.lantern, about(f, W / 2 + s2 * Math.min(1.7, W * .33), -.35, .36)); prop(PROP.sign, about(f, W * .92, -.95, .2, .85)); prop(PROP.awning, about(f, W * .3, -.45, W * .2, .45));
        let y = h + .3; if (D - y > 7) { const v = clamp(D - y - 5, 3.5, 9), t = W > 7 ? 2.1 : 1.5; court_(f.box(t + .2, y, W - t - .2, y + v)); for (const s2 of [0, 1]) K.front(hall(b, facing(s2 ? f.box(W - t, y + .2, W - .15, y + v - .2) : f.box(.15, y + .2, t, y + v - .2), s2 ? 3 : 1), t > 2 ? R_.flush : R_.lean, m, 2), 2, .3); y += v; hall(b, f.box(.15, y, W - .15, y + 4.6), R_.flush, m, 2); y += 4.8; }
        wall(f.to(0, h), f.to(0, D)); wall(f.to(W, h), f.to(W, D)); wall(q[2], q[3]); if (D - y > 2.5) later(id, 0, m)(f.box(0, y, W, D)); settle(b); continue;
      }
      if (P.fn === FN.inn && W > 9.4 && D > 13) { // An inn: ranges of two floors behind galleries about one large court, a tall gate, and stables at the back.
        const b = building(P.fn, hood, id, 0), v = cut(clamp(W * between(1.1, 1.4), 14, 30), 7), I = frame(f.box(0, 0, W, v)), t = clamp(W * .2, 2.7, 5); count++;
        const parts = [facing(I.box(.2, .1, W / 2 - 2.1, t), 2), facing(I.box(W / 2 + 2.1, .1, W - .2, t), 2), facing(I.box(.2, t + .3, .2 + t, v - t - .4), 1), facing(I.box(W - .2 - t, t + .3, W - .2, v - t - .4), 3)]; for (const p of parts) { const T = hall(b, p, R_.flush, rnd() < .8 ? m : cover(1), 2); K.front(T, 2, .8); } K.front(hall(b, I.box(.2, v - t, W - .2, v - .2), R_.swept, m, 2), 2, .8);
        hall(b, I.box(W / 2 - 1.95, .02, W / 2 + 1.95, t + .3), R_.swept, m, 3); const C = I.box(t + .3, t + .3, W - t - .3, v - t - .2); K.ground(C, GROUND.brick); const c = frame(C); out.wells.push(...c.to(c.W / 2, c.D * .4), .7); for (let n = 0; n < 4; n++) prop([PROP.barrow, PROP.sacks, PROP.jars][(rnd() * 3) | 0], about(c, c.W * (n % 2 ? .16 : .84), c.D * between(.2, .85), .85, .5)); if (c.W > 7) K.leafy(c.to(c.W * .28, c.D * .7), 1.7);
        prop(PROP.door, about(f, W / 2, -.02, 1.2, .3)); for (const s2 of [-1, 1]) prop(PROP.lantern, about(f, W / 2 + s2 * 1.8, -.35, .36)); prop(PROP.sign, about(f, W / 2 + 3, -.95, .2, .85)); for (const x of [W * .2, W * .8]) prop(PROP.awning, about(f, x, -.45, W * .13, .5));
        if (v < D) { const Y = frame(f.box(0, v, W, D)); for (let i = 1; i < 4; i++) wall(Y.q[i], Y.q[(i + 1) % 4]); hall(b, Y.box(.4, Y.D - 3, W - .4, Y.D - .4), R_.lean, M.thatch, 1); prop(PROP.barrow, about(Y, W * .3, Y.D * .35, 1, .5)); prop(PROP.woodpile, about(Y, W * .72, Y.D * .3, 1.2, .5)); } finish(b); continue;
      }
      if (P.fn === FN.religious) { // A shrine: a small swept hall on its terrace behind ochre walls, an incense burner and old trees before it.
        const b = building(P.fn, hood, id, 0), v = cut(clamp(W * 1.7, 11, 24), 7), S = frame(f.box(0, 0, W, v)), hw = Math.min(W / 2 - .9, 4.6), deep = clamp(v * .34, 3.4, 6.4), y = v - deep - .8; count++; for (let i = 1; i < 4; i++) wall(S.q[i], S.q[(i + 1) % 4]); wall(S.q[0], S.to(W / 2 - 1.2, 0)); wall(S.to(W / 2 + 1.2, 0), S.q[1]);
        K.ground(S.box(.4, .4, W - .4, v - .4), GROUND.brick); if (y > 2.8) K.gate(b, f, W / 2, 1.5, 2, 3, M.trimmed); prop(PROP.terrace, about(S, W / 2, y + deep / 2 - .2, hw + .7, deep / 2 + .9)); K.front(hall(b, S.box(W / 2 - hw, y, W / 2 + hw, y + deep), hw > 3.6 && s.wealth > 1 ? R_.tiered : R_.swept, M.trimmed, 3), 3, 1.1); prop(PROP.burner, about(S, W / 2, y * .58, .55)); for (const x of [.17, .83]) if (W > 7) { const p = S.to(W * x, y * between(.35, .75)); if (rnd() < .6) K.pine(p, between(1.4, 2.1)); else K.leafy(p, between(1.5, 2.3)); }
        if (v < D) later(id, 0, m)(f.box(0, v, W, D)); settle(b); continue;
      }
      if (P.fn === FN.civic && W > 8 && D > 11) { // An office: a gate, a paved forecourt with side rooms, and a hall on its terrace, all on one line; the rooms behind are the officer's.
        const b = building(P.fn, hood, id, 0), v = cut(clamp(W * between(1.15, 1.5), 13, 30), 8), O = frame(f.box(0, 0, W, v)), deep = clamp(v * .27, 4.6, 7.2), y = v - deep - .5, ww = clamp(W * .17, 2.4, 3.6); count++; for (let i = 1; i < 4; i++) wall(O.q[i], O.q[(i + 1) % 4]); wall(O.q[0], O.to(W / 2 - 2.2, 0)); wall(O.to(W / 2 + 2.2, 0), O.q[1]); K.ground(O.box(.4, .3, W - .4, y), GROUND.brick);
        hall(b, O.box(W / 2 - 2.5, .02, W / 2 + 2.5, 3.6), R_.swept, m, 3); prop(PROP.door, about(f, W / 2, -.02, 1.3, .3)); for (const s2 of [-1, 1]) { prop(PROP.lantern, about(f, W / 2 + s2 * 2.2, -.3, .34)); prop(PROP.burner, about(f, W / 2 + s2 * 3.1, -.5, .36)); } for (const s2 of [0, 1]) if (W > 12) K.front(hall(b, facing(s2 ? O.box(W - .4 - ww, 4.4, W - .4, y - .8) : O.box(.4, 4.4, .4 + ww, y - .8), s2 ? 3 : 1), R_.flush, m, 1), 2, .5);
        prop(PROP.terrace, about(O, W / 2, y + deep / 2 - .3, W / 2 - .7, deep / 2 + 1)); K.front(hall(b, O.box(1.2, y, W - 1.2, y + deep), R_.swept, m, 3), 3, 1.4); if (v < D) later(id, Math.max(1, g), m)(f.box(0, v, W, D)); settle(b); continue;
      }
      if (P.fn === FN.workshop && D > 9) { // A workshop: a low range on the street and an open yard with its kilns, vats or drying cloth under it.
        const b = building(P.fn, hood, id, 0), e = cut(between(12, 18), 7), t = clamp(between(3.8, 5), 3, e * .45), w = W > 9 && e - t > 3 ? between(2.6, 3.8) : 0, side = rnd() < .5; count++; hall(b, f.box(.15, .1, W - .15, t), R_.flush, m, rnd() < .3 ? 2 : 1); if (w) hall(b, facing(side ? f.box(.3, t + .4, .3 + w, e - .4) : f.box(W - .3 - w, t + .4, W - .3, e - .4), side ? 1 : 3), rnd() < .6 ? R_.lean : R_.flush, rnd() < .3 ? M.thatch : cover(0), 1);
        prop(PROP.door, about(f, W * between(.3, .7), -.02, 1, .3)); const Y = f.box(side ? (w ? w + .5 : .2) : .2, t + .2, side ? W - .2 : W - (w ? w + .5 : .2), e); for (let i = 1; i < 4; i++) wall([f.q[0], f.q[1], f.to(W, e), f.to(0, e)][i], [f.q[0], f.q[1], f.to(W, e), f.to(0, e)][(i + 1) % 4]); works(Y); if (e < D) later(id, g, m)(f.box(0, e, W, D)); settle(b); continue;
      }
      if (P.fn === FN.military && W > 6) { // A watch house: a tower with two eaves on a brick platform, and a low guardroom beside it.
        const b = building(P.fn, hood, id, 0), size = Math.min(W * .62, 8, D * .6), x0 = rnd() < .5 ? .3 : W - size - .3, v = cut(between(13, 18), 6); count++; prop(PROP.platform, about(f, x0 + size / 2, size / 2 + .3, size / 2)); hall(b, f.box(x0 + 1.2, 1.5, x0 + size - 1.2, size - .9), R_.tiered, M.darktile, 5); const o0 = x0 < 1 ? x0 + size + .4 : .3, o1 = x0 < 1 ? W - .3 : x0 - .4; if (o1 - o0 > 2.4) hall(b, facing(f.box(o0, .2, o1, Math.min(4, D - .3)), 2), R_.flush, m, 1);
        if (size + 1.5 < v) for (const [i, j] of [[1, 2], [2, 3], [3, 0]]) { const c = [f.q[0], f.q[1], f.to(W, v), f.to(0, v)]; wall(c[i], c[j]); } if (v < D) later(id, 0, m)(f.box(0, v, W, D)); settle(b); continue;
      }
      // Rows of shophouses: a shop's plot, and homes over closed shops on a busy street. Each counts as a building while homes are missing; otherwise the row is one, built together.
      const shop = P.fn === FN.shop; if (shop || P.fn === FN.residential && P.cls >= 2 && g < 3 && rnd() < s.busy) {
        const many = clamp(Math.round(W / between(4.6, 5.9)), 1, 6), deep = cut(clamp(between(15, 26), 9, 30), 7), fired = rnd() < g * .22; let x = 0, own = -1; for (let n = 0; n < many; n++) { const x1 = n === many - 1 ? W : (n + 1) * W / many + (rnd() - .5) * 1, fresh = !n || deficit[hood] > 0; if (fresh) { if (n) finish(own); own = building(n || !shop ? FN.residential : FN.shop, hood, id, 0); count++; if (n) deficit[hood]--; } const m2 = n && rnd() < .5 ? cover(g) : m; K.shophouse(own, f.box(x, 0, x1, deep), g, m2, shop || rnd() < .4, (r) => yard(own, r, g, m2), fired ? (n ? 0 : FIRE.near) | FIRE.far : 0); x = x1; } finish(own);
        if (deep < D) behind(id, f.box(0, deep, W, D), g, m); continue; }
      // Homes. A plot much broader than a compound holds several beside one another: more homes while they are missing, otherwise the side courts and the garden of one house.
      const many = clamp(Math.round(W / clamp(D * 1.1, 9.5, 17 + g * 2)), 1, 5), b = building(P.fn, hood, id, 0), first = many > 1 ? (rnd() * many) | 0 : 0, at_ = [0]; count++;
      for (let n = 1; n < many; n++) at_.push((n + (rnd() - .5) * .3) * W / many); at_.push(W); const unit = (n) => f.box(at_[n], 0, at_[n + 1], D); K.compound(b, unit(first), g, m, later(id, g, m)); const homes = []; let garden = 0;
      for (let n = 0; n < many; n++) { if (n === first) continue; const O = unit(n); if (deficit[hood] > 0) { homes.push(O); deficit[hood]--; } else if (g >= 2 && !garden && rnd() < .55) { for (let i = 0; i < 4; i++) wall(O[i], O[(i + 1) % 4]); K.garden(b, O, g); garden++; } else K.compound(b, O, Math.max(0, g - 1), rnd() < .6 ? m : cover(g), later(id, Math.max(0, g - 1), m)); }
      settle(b); for (const O of homes) { const own = building(FN.residential, hood, id, 0), g2 = standing(), m2 = cover(g2); count++; K.compound(own, O, g2, m2, later(id, g2, m2)); settle(own); }
    }
    /** A workshop's yard: dye vats and cloth on racks, or kilns with fuel and wares beside them. */
    function works(q) {
      const f = frame(q), { W, D } = f, kind = rnd(); if (Math.min(W, D) < 2.8) return;
      if (kind < .3) { const nu = clamp(Math.floor((W - 1) / 1.7), 1, 4), nv = clamp(Math.floor(D * .4 / 1.7), 1, 2); for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) prop(PROP.vat, about(f, .9 + i * 1.7, .9 + j * 1.7, .72)); for (let y = nv * 1.7 + 1.3, n = 0; y < D - .8 && n < 5; y += between(1.7, 2.6), n++) { const l = W * between(.28, .44); prop(PROP.rack, about(f, clamp(W * between(.35, .65), l + .4, W - l - .4), y, l, .55)); } }
      else if (kind < .72) { for (let n = 0, many = W * D > 55 ? 2 : 1; n < many; n++) { const p = f.to(W * (many > 1 ? .28 + n * .44 : .5), D * between(.35, .6)), r = Math.min(between(1.2, 1.8), Math.min(W, D) * .32); prop(PROP.kiln, rect(p[0], p[1], 1, 0, r, r)); } prop(PROP.woodpile, about(f, W * .3, D * .88, 1.2, .5)); prop(PROP.jars, about(f, W * .75, D * .86, .9, .4)); }
      else for (let n = 0, many = clamp(Math.round(W * D / 14), 4, 14); n < many; n++) prop([PROP.woodpile, PROP.crate, PROP.jars, PROP.barrow][(rnd() * 4) | 0], about(f, W * between(.12, .88), D * (.1 + .8 * n / many), .95, .45));
    }

    shades(out, lots.flatMap((o) => o.parts));
    // -- Ground: beaten earth, and on what the lots leave open sheds, kitchen beds, bamboo and trees.
    if (B.ribbon) return count;
    const inset = L.fabricInset(B.ring, B.setback.map((v) => (v || 0) + .1)); if (!inset || inset.length < 3) return count; K.ground(inset, GROUND.earth); if (!lots.length || B.area < 150) return count;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of inset) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    const parts = []; let n = 0; K.begin(parts); for (let y = y0 + 2.5; y < y1 && n < 70; y += 6) for (let x = x0 + 2.5; x < x1 && n < 70; x += 6) {
      const px = x + (rnd() - .5) * 4, py = y + (rnd() - .5) * 4, what = rnd(), a = rnd(), c = rnd(); if (!pip(inset, px, py) || solids.some((o) => holds(o, px, py, .7))) continue; let near = lots[0], best = Infinity; for (const o of lots) { const d = far([px, py], [o.foot.cx, o.foot.cy]) - o.foot.r; if (d < best) { best = d; near = o; } }
      const fits = (hu, hv) => { for (const z of [1, .74, .55]) { const R = rect(px, py, near.P.ux, near.P.uy, hu * z, hv * z), A = boxOf(R); if (A.q.every(([u, v]) => pip(inset, u, v)) && !solids.some((o) => meets(o, A, -.25)) && !inset.some((p) => holds(A, p[0], p[1], 0))) return [R, A]; } return null; };
      if (what < .42) { const o = fits(3 + a * 2.6, 2 + c * 1.2); if (o && o[0].hv > 1.3) { const own = building(FN.outbuilding, hood, -1, 1); hall(own, o[1].q, rnd() < .3 ? R_.lean : R_.flush, rnd() < .4 ? M.thatch : cover(0), 1); finish(own); solids.push(o[1]); n++; continue; } }
      if (what < .42 + s.green * .3) { const o = fits(3 + a * 3, 2.4 + c * 2); if (o) { K.bed(o[0]); const k = o[1].q; for (let i = 0; i < 4; i++) wall(k[i], i ? k[(i + 1) % 4] : [k[0][0] * .3 + k[1][0] * .7, k[0][1] * .3 + k[1][1] * .7], FENCE.pale); solids.push(o[1]); n++; continue; } }
      if (what < .5 + s.green * .45) { const r = 1.3 + a * 1.2; if (!solids.some((o) => holds(o, px, py, r * .6))) { if (c < .4) for (let j = 0; j < 3; j++) K.bamboo([px + (rnd() - .5) * 3, py + (rnd() - .5) * 3], between(1, 1.5)); else K.leafy([px, py], r); n++; } } }
    return count;
  }

  // ---------------------------------------------------------------- large buildings
  /** What the large buildings share. `X` holds their building, builder, stream, standing (0 to 3), the colour of their great roofs (`glaze`) and of their walls. */
  function fittings(X) {
    const { K, b, P, rnd, prop } = X, { between, hall, wall } = K, red = P > 0;
    /** Pillars under a hall's eaves, along its sides `sides` (0 is its front). */
    const pillars = (T, sides) => { if (T) for (const e of sides || [0]) { const a = T.q[e], c = T.q[(e + 1) % 4], d = dirOf(a, c), l = far(a, c); if (l > 2) prop(red ? PROP.pillars : PROP.posts, rect((a[0] + c[0]) / 2 + d[1] * .3, (a[1] + c[1]) / 2 - d[0] * .3, d[0], d[1], l / 2 - .3, .1)); } };
    /** A great hall from (x0, y0) to (x1, y1) of a plot, on `steps` terraces of pale stone, one on the other and each reaching further before it, with a stair up its front. */
    const great = (f, x0, y0, x1, y1, roof, m, storeys, steps) => { const cx = (x0 + x1) / 2, hu = (x1 - x0) / 2; for (let n = steps; n > 0; n--) prop(PROP.terrace, about(f, cx, (y0 + y1) / 2 - n * .4, hu + n * .95, (y1 - y0) / 2 + n * 1.15)); if (steps) for (let n = 1; n <= steps; n++) prop(PROP.stair, about(f, cx, y0 - n * 1.55 + .1, Math.min(2.4, hu * .32), .42)); const T = hall(b, f.box(x0, y0, x1, y1), roof, m, storeys); pillars(T, hu > 4 ? [0, 1, 2, 3] : [0]); return T; };
    /** A gate hall across the wall at `y`, its middle at `x`: doors, lanterns and, before a great one, a pair of stone lions. */
    const gate = (f, x, y, hw, deep, roof, m, lions) => { const T = hall(b, f.box(x - hw, y, x + hw, y + deep), roof, m, roof === R_.tiered ? 4 : 3); pillars(T, [0, 2]); prop(PROP.door, about(f, x, y - .02, Math.min(1.5, hw * .4), .3)); for (const s of [-1, 1]) { prop(PROP.lantern, about(f, x + s * hw * .8, y - .3, .3)); if (lions) prop(PROP.statue, about(f, x + s * (hw + .7), y - .15, .42)); } return T; };
    /** Walls round a part of a plot, with an opening of half width `gap[1]` about `gap[0]` in the front one. */
    const enclose = (f, x0, y0, x1, y1, kind, gap) => { const p = f.to(x0, y0), q = f.to(x1, y0), r = f.to(x1, y1), s = f.to(x0, y1); wall(q, r, kind); wall(r, s, kind); wall(s, p, kind); if (gap) { wall(p, f.to(gap[0] - gap[1], y0), kind); wall(f.to(gap[0] + gap[1], y0), q, kind); } else wall(p, q, kind); };
    /** Side halls down both sides of a court from y0 to y1, facing each other over it: long roofs broken into lengths, `w` metres deep. */
    const sides = (f, x0, x1, y0, y1, w, m, o = {}) => { const long = y1 - y0; if (long < 4) return; const many = Math.max(1, Math.round(long / (o.long || 13))); for (const s of [0, 1]) for (let n = 0; n < many; n++) { const a = y0 + n * long / many + (n ? .35 : 0), c = y0 + (n + 1) * long / many, middle = many === 3 && n === 1 || many === 1 && o.fine; const T = hall(b, facing(s ? f.box(x1 - w, a, x1, c) : f.box(x0, a, x0 + w, c), s ? 3 : 1), middle ? R_.swept : o.roof ?? R_.flush, middle ? o.fine ?? m : m, middle ? 3 : 2); if (o.pillars !== false) pillars(T); } };
    /** Trees in loose rows down the plot at each of `xs`, one now and then missing. */
    const rows = (f, xs, y0, y1, step, what, r) => { for (const x of xs) for (let y = y0; y <= y1; y += step * between(.85, 1.15)) if (rnd() < .86) (rnd() < .8 ? what : K.leafy)(f.to(x + (rnd() - .5) * .7, y), r * between(.78, 1.2)); };
    const pagoda = (f, x, y, r, m) => { prop(PROP.terrace, about(f, x, y, r + 1.5)); prop(PROP.terrace, about(f, x, y, r + .8)); prop(PROP.stair, about(f, x, y - r - 1.75, .9, .35)); return hall(b, f.box(x - r, y - r, x + r, y + r), R_.pagoda, m, 9); };
    /** A small square tower with two eaves on a terrace, for a bell or a drum. */
    const belfry = (f, x, y, r, m) => { prop(PROP.terrace, about(f, x, y, r + .7)); return hall(b, f.box(x - r, y - r, x + r, y + r), R_.tiered, m, 4); };
    /** The way up the middle of a court, of pale slabs over its brick. */
    const way = (f, x, y0, y1, hw) => { if (y1 - y0 > 1) prop(PROP.terrace, about(f, x, (y0 + y1) / 2, hw, (y1 - y0) / 2)); };
    const banners = (f, spots) => { for (const [x, y] of spots) prop(PROP.banner, about(f, x, y, .95, .42)); };
    const things = (f, x0, y0, x1, y1, many) => { for (let n = 0; n < many; n++) prop([PROP.sacks, PROP.jars, PROP.crate, PROP.woodpile, PROP.barrow][(rnd() * 5) | 0], about(f, between(x0, x1), between(y0, y1), .8, .46)); };
    return { pillars, great, gate, enclose, sides, rows, pagoda, belfry, way, banners, things, burner: (f, x, y, r) => prop(PROP.burner, about(f, x, y, r)) };
  }
  /** Compositions by a precinct's kind, each on one axis from the gate in its front wall: a small form on a small plot, and more courts, side yards and towers on a large one. */
  const WORKS = {
    /** A temple: a gate, a court with its incense burner, a great hall on its terrace, and a pagoda beside it, behind it or in its court. */
    temple(X, q) {
      const { K, b, P, rnd, prop, glaze: m, walls } = X, F = fittings(X), f = frame(q), { W, D, box } = f, { between, hall, ground } = K, plain = P >= 2 ? M.trimmed : P ? M.greytile : M.oldtile, best = P ? R_.tiered : R_.swept, side = P ? M.trimmed : M.oldtile;
      if (D < 19 || W < 15) { // One hall behind its court; a slender pagoda stands beside it where the plot is broad enough.
        const deep = clamp(D * .36, 3.4, 7.4), y = D - deep - .8, tower = W > 14.5 ? clamp(W * .105, 1.7, 2.5) : 0, turned = rnd() < .5, x0 = tower && !turned ? 2 * tower + 3 : 1.5, x1 = tower && turned ? W - 2 * tower - 3 : W - 1.5, cx = (x0 + x1) / 2, hw = clamp(W * .13, 1.5, 2.6);
        F.enclose(f, 0, .8, W, D, walls, [cx, hw - .2]); ground(box(.5, 1.4, W - .5, D - .5), GROUND.brick); F.gate(f, cx, .5, hw, 2.4, R_.swept, side, false); F.great(f, x0, y, x1, D - .8, x1 - x0 > 5.5 ? best : R_.swept, m, 4, 1); if (tower) F.pagoda(f, turned ? W - tower - 1.7 : tower + 1.7, D - tower - 1.8, tower, m);
        if (y > 5.4) { F.burner(f, cx, (y + 1.6) / 2, .55); F.rows(f, [1.7, W - 1.7], 4.4, y - 2, 4, K.pine, 1.5); } return; }
      const broad = W > 32 && W > D * .85, axis = broad ? clamp(W * .56, 19, 33) : W, turned = rnd() < .5, a0 = broad && !turned ? W - axis : 0, a1 = a0 + axis, cx = (a0 + a1) / 2, gw = clamp(axis * .15, 2.2, 4.8), gd = clamp(D * .1, 3, 4.8), y0 = gd + 1.4;
      F.enclose(f, 0, 1, W, D, walls, [cx, gw - .3]); ground(box(a0 + .5, 1.4, a1 - .5, D - .6), GROUND.brick); F.gate(f, cx, .8, gw, gd, R_.swept, side, P > 1);
      const room = D - 1 - y0, halls = room > 40 ? 3 : room > 23 ? 2 : 1, big = clamp(room * (halls > 2 ? .17 : .25), 5, 10.5), less = big * .74, inCourt = !broad && halls > 1 && rnd() < .45, behind = !broad && !inCourt, tr = clamp(Math.min(axis * .1, room * .075), 1.9, 4), tail = behind ? 2 * tr + 3.4 : 0, open = room - big - (halls - 1) * less - tail, shares = [[1], [1.25, 1], [1.2, 1, .8]][halls - 1], total = shares.reduce((a, c) => a + c, 0) + (behind ? 0 : .22);
      const sw = axis > 19 ? clamp(axis * .125, 2.7, 4.4) : 0, half = clamp(axis * .33, 4.6, Math.min(11.5, axis / 2 - sw - (sw ? 2.2 : 1.5))); let y = y0, end = y0;
      for (let n = 0; n < halls; n++) { const c = open * shares[n] / total, main = n === (halls > 1 ? 1 : 0), d = main ? big : less, hw = main ? half : half * .72; y += c; F.way(f, cx, end + (n ? .5 : .2), y - 1.6, 1.1);
        F.great(f, cx - hw, y, cx + hw, y + d, main ? best : R_.swept, main ? m : n ? m : side, main ? 5 : 3, main && P > 1 ? 2 : 1);
        if (main) { F.burner(f, cx, y - (P > 1 ? 4.6 : 3.2), .75); }
        // A bell tower and a drum tower stand on either side of the first court.
        if (n === 0 && halls > 1) { const r = clamp(axis * .055, 1.3, 2.1), x = axis / 2 - (sw ? sw + 1.3 : 1.4) - r - .7; if (x - r > (inCourt ? tr + 1.6 : gw + .4) && c > 2 * r + 1.6) for (const s of [-1, 1]) F.belfry(f, cx + s * x, y0 + r + .5, r, side); }
        if (n === 0 && inCourt) F.pagoda(f, cx, y0 + c * .5, Math.min(tr, c * .24), m); else if (c > 7) F.rows(f, [cx - half * .52, cx + half * .52], end + 2.4, y - 3, 4.4, K.pine, 1.7);
        end = y += d; }
      if (sw) F.sides(f, a0 + .7, a1 - .7, y0 + 1, Math.min(D - 1.2, end), sw, plain, { fine: m });
      if (behind) { F.pagoda(f, cx, D - 1 - tr - 1.5, tr, m); F.rows(f, [cx - tr - 4, cx + tr + 4], end + 2, D - 3, 4, K.pine, 1.7); }
      if (broad) { // Beside the axis: a yard with the pagoda on a lawn, and the monks' own house and garden behind it.
        const s0 = turned ? axis : 0, s1 = turned ? W : W - axis, w = s1 - s0, r = clamp(Math.min(w * .19, D * .09), 2.1, 4.3), cut = D > 25 ? clamp(D * .5, 4 * r + 4, D - 11) : D, x = turned ? axis : W - axis; K.wall(f.to(x, y0), f.to(x, D), walls); ground(box(s0 + .5, 1.6, s1 - .5, cut - .4), GROUND.lawn); F.way(f, (s0 + s1) / 2, 2.2, cut * .5 - r - 1.5, .9); F.pagoda(f, (s0 + s1) / 2, cut * .5 + .6, r, m); F.rows(f, [s0 + 2, s1 - 2], 3.4, cut - 2.4, 4.6, rnd() < .5 ? K.pine : K.leafy, 1.9);
        if (cut < D) { if (rnd() < .5 && w > 9) K.garden(b, box(s0 + .4, cut, s1 - .4, D - .5), Math.max(2, P)); else K.compound(b, box(s0 + .3, cut, s1 - .3, D - .3), Math.min(2, Math.max(1, P)), M.greytile, (r2) => K.garden(b, r2, 2)); } }
    },
    /** A monastery: halls and courts one behind the other between covered walks, with the monks' rooms, their kitchen beds and a garden at the sides. */
    monastery(X, q) {
      const { K, b, P, rnd, prop, glaze: m, walls } = X, F = fittings(X), f = frame(q), { W, D, box } = f, { between, hall, ground } = K, plain = P >= 2 ? M.trimmed : P ? M.greytile : M.oldtile;
      const strip = W > 33 ? clamp((W - 22) / 2, 5.5, 17) : 0, a0 = strip, a1 = W - strip, axis = a1 - a0, cx = W / 2, gw = clamp(axis * .14, 2.4, 4.4), gd = 4, walk = 2.3, y0 = gd + 1.6, half = clamp(axis / 2 - walk - 1.9, 3.6, 10.5);
      F.enclose(f, 0, 1, W, D, walls, [cx, gw - .3]); F.gate(f, cx, .8, gw, gd, R_.swept, plain, false);
      const room = D - .8 - y0, halls = clamp(Math.round(room / 13.5), 2, 5), deep = clamp(room / halls * .42, 3.8, 6.6), c = (room - halls * deep) / halls, chief = Math.max(0, halls - 2); ground(box(a0 + .4, 1.4, a1 - .4, D - .6), GROUND.brick);
      F.sides(f, a0 + .5, a1 - .5, y0, D - 1, walk, plain, { long: 15 });
      for (let n = 0; n < halls; n++) { const y = y0 + (n + 1) * c + n * deep, top = y - c, main = n === chief, grow = main ? .7 : 0; F.great(f, cx - half - grow, y - grow, cx + half + grow, y + deep, main ? R_.tiered : R_.swept, main || n % 2 ? m : plain, main ? 5 : 3, main ? 2 : 1); const z = c - 3;
        if (z < 2.2) continue; if (n === 0 && z > 5 && half > 5) { const r = Math.min(half * .72, 7), p = f.to(cx, top + .6 + z / 2), d = dirOf(f.q[0], f.q[1]); ground(K.blob(p[0], p[1], d, r, Math.min(z * .4, 4), .06), GROUND.pond); F.way(f, cx, top, y - 1.8, 1); }
        else { F.way(f, cx, top + .4, y - 1.6, 1); for (const s of [-1, 1]) { ground(box(cx + s * half * .58 - half * .3, top + 1, cx + s * half * .58 + half * .3, top + .6 + z), GROUND.lawn); for (let k = 0, many = z > 5 ? 2 : 1; k < many; k++) (n % 2 ? K.leafy : K.pine)(f.to(cx + s * half * between(.45, .7), top + 1 + z * (k + .5) / many), between(1.3, 2)); } F.burner(f, cx, y - (main ? 3.6 : 2.5), .6); } }
      // The monks' rooms, row behind row, each on its narrow court; at the far end the garden on one side and kitchen beds on the other.
      if (strip) for (const s of [0, 1]) { const x0 = s ? a1 + .3 : .5, x1 = s ? W - .5 : a0 - .3, w = x1 - x0, back = D > 34 ? clamp(D * .3, 9, 17) : 0, long = D - 1.4 - back - 1.6, many = Math.max(1, Math.round(long / 8.6)), each = long / many; K.wall(f.to(s ? a1 : a0, y0), f.to(s ? a1 : a0, D), walls);
        for (let n = 0; n < many; n++) { const y = 1.8 + n * each, h = Math.min(4.2, each * .52), T = hall(b, box(x0, y + each - h, x1, y + each - .3), R_.flush, rnd() < .8 ? M.greytile : M.oldtile, 1); F.pillars(T); ground(box(x0 + .4, y + .2, x1 - .4, y + each - h - .5), GROUND.earth); if (each - h > 2.6) for (let k = 0, trees = 1 + (w > 9 ? 1 : 0); k < trees; k++) K.leafy(f.to(x0 + w * (k + between(.3, .7)) / trees, y + (each - h) * .45), between(1.1, 1.6)); }
        if (back) { const y = D - back; if (s === (rnd() < .5 ? 1 : 0) && w > 6 || w > 12) K.garden(b, box(x0, y, x1, D - .4), 2); else { K.bed(about(f, (x0 + x1) / 2, y + back / 2, w / 2 - .6, back / 2 - .8)); K.hedge(f.to(x0 + .6, D - .9), f.to(x1 - .6, D - .9), Math.round(w * .45)); } } }
    },
    /** A palace or government hall: a great gate, a forecourt, a second gate, and the hall of state on its terraces across the great court; offices at the sides, the dwelling and its garden behind. */
    hall(X, q) {
      const { K, b, P, rnd, prop, glaze: m, walls } = X, F = fittings(X), f = frame(q), { W, D, box } = f, { between, hall, ground } = K, plain = P >= 3 ? m : P ? M.trimmed : M.greytile, office = P ? M.greytile : M.oldtile;
      const strip = W > 38 ? clamp(W * .19, 7.5, 13) : 0, a0 = strip, a1 = W - strip, axis = a1 - a0, cx = W / 2, gw = clamp(axis * .16, 2.2, 6.4), gd = clamp(D * .1, Math.min(3, D * .2), 5.4), y0 = gd + 1.6; F.enclose(f, 0, 1, W, D, walls, [cx, gw - .3]); ground(box(.5, 1.4, W - .5, D - .6), GROUND.brick);
      F.gate(f, cx, .8, gw, gd, P > 1 && gd > 3.6 ? R_.tiered : R_.swept, P ? m : office, P > 0); const left = D - .8 - y0, big = Math.min(clamp(left * (left > 30 ? .19 : .3), 4.4, 10.5), left - 1.4), rear = left > 27 ? clamp(left * .12, 4, 6.2) : 0, second = left > 33 ? 3.6 : 0, garden = left > 46 && rnd() < .7 ? clamp(left * .2, 9, 14) : 0;
      const open = left - big - rear - second - garden, first = second ? open * .24 : 0, court = open * (rear ? second ? .5 : .68 : .93), last = open - first - court, y1 = y0 + first, y2 = y1 + second, y3 = y2 + court, steps = P > 1 && court > 9 ? 3 : P ? 2 : 1, half = clamp(axis * .31, 3.8, 14), sw = axis > 17 ? clamp(axis * .12, 2.8, 4.6) : 0;
      if (second) { F.way(f, cx, y0, y1 - .8, 1.5); F.gate(f, cx, y1, gw * .8, second, R_.swept, plain, false); K.wall(f.to(a0, y1 + second / 2), f.to(cx - gw * .8, y1 + second / 2), walls); K.wall(f.to(cx + gw * .8, y1 + second / 2), f.to(a1, y1 + second / 2), walls); F.rows(f, [a0 + 2.4, cx - gw - 1.6, cx + gw + 1.6, a1 - 2.4], y0 + 1.6, y1 - 1.6, 4.2, K.pine, 1.6); }
      F.way(f, cx, y2 + .2, y3 - steps * 1.55 - .3, 1.7); F.great(f, cx - half, y3, cx + half, y3 + big, half > 5 || P > 1 ? R_.tiered : R_.swept, m, 6, steps); if (sw) F.sides(f, a0 + .6, a1 - .6, y2 + 1, axis / 2 - sw - half > 2.4 ? y3 + big * .4 : y3 - 1.1, sw, plain, { fine: P > 1 ? m : undefined });
      if (court > 9) for (const s of [-1, 1]) { F.burner(f, cx + s * half * .55, y3 - steps * 1.55 - 1.4, .55); if (court > 13) F.rows(f, [cx + s * half * .62], y2 + 3, y3 - steps * 1.5 - 4, 4.6, rnd() < .5 ? K.pine : K.leafy, 1.7); }
      if (rear) { const y = y3 + big + last * .82, hw = half * .86; F.great(f, cx - hw, y, cx + hw, y + rear, R_.swept, plain, 3, 1); for (const s of [-1, 1]) { const x0 = s < 0 ? a0 + .7 : cx + hw + 1.6, x1 = s < 0 ? cx - hw - 1.6 : a1 - .7; if (x1 - x0 > 3) hall(b, box(x0, y + .5, x1, y + rear - .4), R_.flush, office, 1); K.leafy(f.to(cx + s * hw * .6, y - last * .36), 1.5); } }
      if (garden) { K.wall(f.to(a0, D - garden - .5), f.to(a1, D - garden - .5), walls); K.garden(b, box(a0 + .3, D - garden, a1 - .3, D - .4), Math.max(2, P)); }
      // Offices and stores down both sides, row behind row across narrow courts.
      if (strip) for (const s of [0, 1]) { const x0 = s ? a1 + .4 : .7, x1 = s ? W - .7 : a0 - .4, w = x1 - x0, long = D - 3, many = Math.max(2, Math.round(long / 9)), each = long / many; K.wall(f.to(s ? a1 : a0, y0), f.to(s ? a1 : a0, D), walls); for (let n = 0; n < many; n++) { const y = 2 + n * each, h = clamp(each * .5, 3.4, 4.8), T = hall(b, box(x0, y + each - h, x1, y + each - .4), n % 3 === 1 ? R_.swept : R_.flush, rnd() < .75 ? office : M.darktile, 2); F.pillars(T); if (rnd() < .8) K.leafy(f.to(x0 + w * between(.25, .75), y + (each - h) * .45), between(1.1, 1.7)); else F.things(f, x0 + 1, y + 1, x1 - 1, y + each - h - .8, 2); } }
    },
    /** A fortress: broad ramparts of grey brick with a tower at each corner and over the gate, a great tower at the back, and quarters and stores round the parade ground. */
    stronghold(X, whole) {
      const { K, b, P, rnd, prop, parts } = X, F = fittings(X), f = frame(whole), { W, D, box, to } = f, { between, hall, ground } = K, size = Math.min(W, D), t = clamp(size * .12, Math.min(2.4, size * .2), 5.4), c = Math.min(t * 1.42, size * .24), g = clamp(W * .1, 2.1, 4.6), cx = W / 2, brick = M.greybrick, tops = [], tile = P > 1 ? M.trimmed : M.darktile, ring = (x0, y0, x1, y1, mask) => hall(b, box(x0, y0, x1, y1), R_.flat, brick, 3, mask);
      ground(box(1, 1, W - 1, D - 1), GROUND.earth);
      // Every length of wall runs between its towers; battlements stand along its outer side only.
      ring(c, 0, cx - g, t, 1); ring(cx + g, 0, W - c, t, 1); ring(c, D - t, W - c, D, 4); ring(0, c, t, D - c, 8); ring(W - t, c, W, D - c, 2);
      const house = (base, x0, y0, x1, y1, roof, m, storeys) => { const T = hall(b, box(x0, y0, x1, y1), roof, m, storeys); F.pillars(T, [0, 1, 2, 3]); if (T) tops.push([T, base]); };
      for (const [x, y, mask] of [[0, 0, 9], [W - c, 0, 3], [W - c, D - c, 6], [0, D - c, 12]]) { const base = ring(x, y, x + c, y + c, mask), i = c * .19; if (c > 3.4) house(base, x + i, y + i, x + c - i, y + c - i, c > 4.6 ? R_.tiered : R_.pavilion, tile, 5); }
      { const base = ring(cx - g, 0, cx + g, t + 1.3, 5), i = .75; prop(PROP.door, about(f, cx, .02, Math.min(1.4, g * .4), .42)); prop(PROP.door, about(f, cx, t + 1.28, Math.min(1.4, g * .4), .42)); house(base, cx - g + i, i, cx + g - i, t + 1.3 - i, g > 3 && P ? R_.tiered : R_.swept, tile, 6); }
      if (D > 34) for (const x of [t * .5, W - t * .5]) prop(PROP.banner, about(f, x, D / 2, .95, .42));
      const x0 = t + 1, x1 = W - t - 1, y0 = t + 1.6, y1 = D - t - 1, w = x1 - x0, d = y1 - y0; if (w < 5 || d < 5) return finishTops();
      // The great tower stands on a platform of its own at the back.
      const kw = clamp(w * .36, 3.6, 13), kd = clamp(d * .3, 3.2, 9.5), ky = y1 - kd - .9; prop(PROP.platform, about(f, cx, ky + kd / 2, Math.max(kw, kd) / 2 + .9)); F.great(f, cx - kw / 2, ky, cx + kw / 2, ky + kd, R_.tiered, P > 1 ? M.greenglaze : M.trimmed, 7, 1);
      F.way(f, cx, y0 + .6, ky - 2.4, 1.2); const wing = (w - kw) / 2 - 1.4;
      if (d > 9 && w > 13) { const deep = clamp(w * .12, 2.8, 4.2); F.sides(f, x0, x1, y0 + .6, wing > 4 ? ky - 1.2 : y1 - .4, deep, M.darktile, { pillars: false });
        if (wing > 4) for (const s of [0, 1]) { const a = s ? cx + kw / 2 + 1.4 : x0, z = s ? x1 : cx - kw / 2 - 1.4, many = Math.max(1, Math.round((z - a) / 5)); for (let n = 0; n < many; n++) hall(b, facing(box(a + n * (z - a) / many + .1, ky + .4, a + (n + 1) * (z - a) / many - .1, y1 - .2), 1), R_.flush, rnd() < .7 ? M.darktile : M.oldtile, 2); } }
      if (d > 26 && w > 24) for (const s of [-1, 1]) { const a = cx + s * w * .19; hall(b, box(a - w * .11, y0 + d * .16, a + w * .11, y0 + d * .16 + 4), R_.flush, M.greytile, 1); hall(b, box(a - w * .11, y0 + d * .16 + 6.4, a + w * .11, y0 + d * .16 + 10.4), R_.flush, M.darktile, 1); }
      F.banners(f, [[cx - 2.6, ky - 2.6], [cx + 2.6, ky - 2.6], [cx - 2.4, y0 + 1.6], [cx + 2.4, y0 + 1.6]]); if (w > 12 && d > 12) X.out.wells.push(...to(cx + w * .2, ky - d * .1), .7); F.things(f, x0 + w * .18, y0 + d * .1, x1 - w * .18, ky - 2, 3 + ((rnd() * 4) | 0)); return finishTops();
      /** A house on the wall shades the walk beside it, on the side away from the light. */
      function finishTops() { const all = parts(); for (const [T, base] of tops) { const at_ = all.indexOf(T); if (at_ >= 0) all.splice(at_, 1); const h = 2.6; for (let e = 0; e < 4; e++) { const a = T.q[e], z = T.q[(e + 1) % 4]; if ((z[1] - a[1]) * -LIGHT[0] - (z[0] - a[0]) * -LIGHT[1] <= 0) continue; K.shade([a, [a[0] - LIGHT[0] * h, a[1] - LIGHT[1] * h], [z[0] - LIGHT[0] * h, z[1] - LIGHT[1] * h], z], base.q); } } }
    },
    /** Barracks: long plain quarters round a drill ground, the commander's hall across it, stables, and a watch tower beside the gate. */
    barracks(X, q) {
      const { K, b, P, rnd, prop } = X, F = fittings(X), f = frame(q), { W, D, box } = f, { between, hall, ground } = K, tile = P ? M.darktile : M.oldtile, cx = W / 2, left = rnd() < .5, deep = clamp(Math.min(W, D) * .17, 2.8, 4.6), hw = clamp(W * .1, 1.7, 3), tower = Math.min(W, D) > 13 ? clamp(Math.min(W, D) * .1, 1.7, 2.7) : 0;
      F.enclose(f, 0, 1, W, D, FENCE.coped, [cx, hw - .2]); ground(box(.4, 1.4, W - .4, D - .4), GROUND.earth); F.gate(f, cx, .8, hw, Math.min(3, D * .2), R_.swept, tile, P > 1); if (tower) { const x = left ? tower + 1 : W - tower - 1; prop(PROP.platform, about(f, x, tower + 1.6, tower + .75)); hall(b, box(x - tower, 1.6, x + tower, 1.6 + 2 * tower), R_.tiered, tile, 6); }
      const top = tower ? 2 * tower + 4 : 4.6, back = D - 1 - deep * 1.25, low = back - 1.2 <= top + 4, half = Math.min(clamp(W * .24, 3.4, 9), low ? W / 2 - deep - 1.6 : 9); F.great(f, cx - half, back, cx + half, D - 1, R_.swept, P > 1 ? M.trimmed : tile, 3, 1); const wing = cx - half - 2.6 - deep;
      F.sides(f, .8, W - .8, top, low ? D - 1 : back - 1.2, deep, tile, { pillars: false, long: 17 }); if (!low && wing > 3.5) for (const s of [0, 1]) hall(b, s ? box(cx + half + 1.6, back + .6, W - 1, D - 1) : box(1, back + .6, cx - half - 1.6, D - 1), R_.flush, tile, 1);
      const x0 = deep + 2.4, x1 = W - deep - 2.4, w = x1 - x0, d = back - top - 2.4; if (w > 17 && d > 17) { // A large ground has more quarters on it, in rows.
        const many = Math.min(3, Math.floor((w - 9) / 9)), z = d * .52; for (let n = 0; n < many; n++) { const x = left ? x0 + n * 7.6 : x1 - 4.2 - n * 7.6; hall(b, facing(box(x, top + d - z, x + 4.2, top + d), left ? 1 : 3), R_.flush, rnd() < .7 ? tile : M.oldtile, 1); } }
      if (d > 5) { F.banners(f, [[cx - 2, top + .4], [cx + 2, top + .4], ...(d > 11 ? [[cx - 3.4, back - 2.6], [cx + 3.4, back - 2.6]] : [])]); X.out.wells.push(...f.to(cx + (left ? 1 : -1) * w * .24, top + d * .3), .65); F.things(f, x0 + 1, top + 1, x1 - 1, top + d * .4, 3); for (let n = 0; n < Math.min(5, w / 4); n++) prop(PROP.rack, about(f, cx + (n - 1.5) * 2.6, top + d * .46, .9, .28)); }
      // Shade for the horses, along the wall beside the gate.
      const s0 = left ? cx + hw + 1.4 : .8, s1 = left ? W - .8 : cx - hw - 1.4; if (s1 - s0 > 5) { hall(b, facing(box(s0, 1.3, s1, 3.7), 2), R_.lean, M.thatch, 1); }
    },
    /** A market hall: a great roof on posts, open on every side, between two lower ones, its goods under the eaves. */
    market(X, q) {
      const { K, b, P, rnd, prop } = X, F = fittings(X), f = frame(q), { W, D, box } = f, { hall } = K, m = P >= 2 ? M.trimmed : P ? M.greytile : M.oldtile, mid = clamp(W * .36, 6, 17), x0 = (W - mid) / 2, x1 = x0 + mid, low = clamp(D * .74, 3, 9.5), y = (D - low) / 2; prop(PROP.terrace, about(f, W / 2, D / 2, W / 2 + .5, D / 2 + .4));
      const posts = (T, sides) => { if (T) for (const e of sides) { const a = T.q[e], c = T.q[(e + 1) % 4], d = dirOf(a, c); prop(P > 1 ? PROP.pillars : PROP.posts, rect((a[0] + c[0]) / 2 + d[1] * .25, (a[1] + c[1]) / 2 - d[0] * .25, d[0], d[1], far(a, c) / 2 - .3, .1)); } };
      posts(hall(b, box(x0, .1, x1, D - .1), P ? R_.tiered : R_.swept, m, 3), [0, 2]); for (const s of [0, 1]) if (x0 > 3) { const n = x0 > 19 ? 2 : 1; for (let k = 0; k < n; k++) { const a = s ? x1 + .25 + k * (x0 - .25) / n : k * (x0 - .25) / n, c = a + (x0 - .25) / n - (n > 1 ? .2 : 0); posts(hall(b, box(a, y, c, y + low), R_.flush, rnd() < .7 ? m : M.greytile, 2), [0, 2]); } }
      for (const s of [0, 1]) for (let x = 1.4; x < W - 1; x += 1.9 + rnd() * 1.4) { const inner = x > x0 && x < x1, v = s ? inner ? D + .5 : y + low + .55 : inner ? -.5 : y - .55; if (rnd() < .6) prop([PROP.sacks, PROP.jars, PROP.crate, PROP.jars][(rnd() * 4) | 0], about(f, x, v, .7, .4)); } for (const x of [x0 + .6, x1 - .6]) prop(PROP.lantern, about(f, x, -.45, .32));
    },
  };
  /** A significant structure on its precinct. Its great roofs are glazed, each temple in one colour of its own; in a poor town they are grey. Yellow belongs to a ruler's seat and to temples. */
  function landmark({ kind, ring, rnd, prosperity, seat, ways, middle, fn, out, building, finish, addPart, prop, tree }) {
    const q = precinct(ring, ways, middle), parts = []; if (!q) return; const [W, D] = sizeOf(q), P = clamp(prosperity | 0, 0, 3), holy = kind === 'temple' || kind === 'monastery', b = building(fn, -1, -1, 2), K = builder({ out, rnd, prop, tree, addPart, green: .35, cover: () => (rnd() < .7 ? M.greytile : M.oldtile) }); K.begin(parts); K.ground(q, GROUND.earth);
    const colour = [M.goldglaze, M.greenglaze, M.blueglaze][(rnd() * 3) | 0], ochre = rnd() < .45, X = { K, b, P, rnd, prop, out, tree, parts: () => parts, glaze: !P ? M.greytile : holy ? colour : seat ? M.goldglaze : M.greenglaze, walls: !P ? FENCE.coped : holy && ochre ? FENCE.ochre : FENCE.red };
    if (Math.min(W, D) < 7.5) K.front(K.hall(b, sub(q, .06, .12, .94, .94), R_.swept, X.glaze, 3), 2); else (WORKS[kind === 'monastery' && Math.min(W, D) < 21 ? 'temple' : kind] || WORKS.hall)(X, q);
    shades(out, parts); finish(b);
  }

  /** A public square: on a market with room, a market hall near one side; stalls under cloth and matting and sellers under paper umbrellas, in loose groups; a small pavilion or a well in the middle. */
  function square({ kind, ring, c, ux, uy, box, rnd, ways, prosperity, out, building, finish, addPart, prop, tree }) {
    const [u0, u1, v0, v1] = box, U = u1 - u0, V = v1 - v0, market = kind === 'market', S = plaza({ ring, c, ux, uy, box, ways }), { spot, held, free } = S, P = clamp(prosperity | 0, 0, 3), parts = []; let well = [0, 0], open = Math.min(U, V) * .15;
    const K = builder({ out, rnd, prop, tree, addPart, green: 0, cover: () => M.greytile }); K.begin(parts); const X = (b) => ({ K, b, P, rnd, prop, out, tree });
    if (market && U >= 40 && V >= 30 && (P > 0 || U * V > 3500)) { const deep = clamp(V * .24, 8.5, 13), long = clamp(U * (.44 + rnd() * .16), 19, 58), found = S.site(long, deep, rnd() < .5 ? [1, -1] : [-1, 1]);
      if (found) { const b = building(FN.market, -1, -1, 2); WORKS.market(X(b), found.A.q); shades(out, parts); finish(b); held.push(outlineOf(corners(rect(found.A.cx, found.A.cy, ux, uy, long / 2 + 1.8, deep / 2 + 3.6)))); well = [(u0 + u1) / 2 + (rnd() - .5) * U * .14, (v0 + v1) / 2 - found.side * (deep + 6) / 2]; open = Math.min(U, V - deep - 7) * .17; } }
    const hub = spot(well[0], well[1]); let basin = 0;
    if (open > 3.2) { const r = clamp(open * .5, 1.7, 2.9), A = boxOf(rect(hub[0], hub[1], ux, uy, r + .8, r + .8)); if ((P || !market) && free(A, 2.5)) { const b = building(FN.market, -1, -1, 2); prop(PROP.terrace, rect(hub[0], hub[1], ux, uy, r + .7, r + .7)); const T = K.hall(b, corners(rect(hub[0], hub[1], ux, uy, r, r)), P > 1 && r > 2.1 ? R_.tiered : R_.pavilion, P > 1 ? M.trimmed : M.greytile, 2); if (T) fittings(X(b)).pillars(T, [0, 1, 2, 3]); finish(b); held.push(A); basin = r + 1; } else { basin = clamp(open * .24, .7, 1.4); out.wells.push(hub[0], hub[1], basin); } }
    // Groups of stalls keep a line of their own; between them and before them sellers sit under umbrellas.
    const umbrella = (x, y) => { const r = .95 + rnd() * .55, A = boxOf(rect(x, y, ux, uy, r, r)); if (!free(A, 1.4) || far([x, y], hub) < open * .8) return; held.push(A); const a = rnd() * 6.283; if (rnd() < .8) prop([PROP.sacks, PROP.jars, PROP.mat][(rnd() * 3) | 0], rect(x + Math.cos(a) * r * .95, y + Math.sin(a) * r * .95, Math.cos(a), Math.sin(a), .62, .38)); prop(PROP.parasol, rect(x, y, Math.cos(a), Math.sin(a), r, r)); };
    const fill = market ? .74 : .08; for (let v = v0 + 4.5; v < v1 - 3.5; v += 6.6 + rnd() * 2.2) for (let u = u0 + 3 + rnd() * 3; u < u1 - 4;) { const many = 1 + ((rnd() * 4.2) | 0), lean = (rnd() - .5) * .16, off = (rnd() - .5) * 1.3, hue = (rnd() * 6) | 0, let_ = rnd() < fill, sw = 1.5 + rnd() * .8, front = v > well[1] ? -1 : 1, dx = ux * Math.cos(lean) - uy * Math.sin(lean), dy = uy * Math.cos(lean) + ux * Math.sin(lean), from = spot(u, v + off);
      for (let n = 0; n < many; n++) { const t = sw + n * (2 * sw + .4 + rnd() * .3), x = from[0] + dx * t, y = from[1] + dy * t, hv = 1.2 + rnd() * .5, what = rnd(), R = rect(x, y, dx * front, dy * front, sw * (.88 + rnd() * .12), hv); if (!let_ || far([x, y], hub) < open) continue; if (what < .2) { umbrella(x, y); if (rnd() < .5) umbrella(x + dx * 2.3, y + dy * 2.3 + .4); continue; } if (!free(boxOf(rect(x, y, R.ux, R.uy, R.hu, hv + .9)), 1.6)) continue; held.push(boxOf(R));
        out.stalls.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.stallColour.push(what < .36 ? (rnd() * 6) | 0 : hue); if (rnd() < .35) prop([PROP.sacks, PROP.jars, PROP.crate][(rnd() * 3) | 0], rect(x + R.uy * (hv + .6), y - R.ux * (hv + .6), R.ux, R.uy, .7, .42)); }
      if (let_ && rnd() < .55) { const p = spot(u + sw * many, v + off + front * 2.9); umbrella(p[0], p[1]); } u += many * (2 * sw + .55) + 1.4 + rnd() * 4.2; }
    for (let i = 0, carts = market ? 2 + ((rnd() * 3) | 0) : (rnd() * 2) | 0; i < carts; i++) { const a = rnd() * 6.283, d = Math.max(open, 4) * (.9 + rnd() * .6), t = rnd() * 3.14, A = boxOf(rect(hub[0] + Math.cos(a) * d, hub[1] + Math.sin(a) * d, Math.cos(t), Math.sin(t), 1.4, .8)); if (free(A, 1)) { out.carts.push(A.cx, A.cy, Math.cos(t), Math.sin(t), 1.4, .8); held.push(A); } }
    for (let n = 0, many = market ? 6 : 13; n < many; n++) { const edge = market || rnd() < .6, a = rnd() * 6.283, p = edge ? spot(rnd() < .5 ? u0 + 3.4 + rnd() * U * .3 : u1 - 3.4 - rnd() * U * .3, rnd() < .5 ? v0 + 3.4 : v1 - 3.4) : [hub[0] + Math.cos(a) * (basin + 3 + rnd() * 5), hub[1] + Math.sin(a) * (basin + 3 + rnd() * 5)], A = boxOf(rect(p[0], p[1], 1, 0, 1.1, 1.1)); if (free(A, 1.4)) { if (rnd() < .3) K.pine(p, 1.5 + rnd() * .6); else K.leafy(p, 1.7 + rnd() * .9); held.push(A); } }
  }
  /** The head of a pier: a shelter of matting over part of it, goods beside it and a lantern on its pole. */
  const pier = (T, rnd, prop) => { const s = rnd() < .5 ? 1 : -1, on = (t, v) => [T.cx + T.ux * t - T.uy * v, T.cy + T.uy * t + T.ux * v]; if (T.hu < 4) return; prop(PROP.matshed, rect(...on(s * T.hu * .45, .2), T.ux, T.uy, T.hu * .34, 1.45)); for (let n = 0; n < 3; n++) prop([PROP.sacks, PROP.jars, PROP.crate][(rnd() * 3) | 0], rect(...on(-s * T.hu * (.16 + n * .24), (rnd() - .5) * 1.8), T.ux, T.uy, .7, .45)); prop(PROP.lantern, rect(...on(-s * (T.hu - .5), 1.6), 1, 0, .32, .32)); };
  /** What stands on a quay where boats are worked, in place of a crane. */
  const quay = (x, y, ux, uy, rnd, prop) => { prop(PROP.matshed, rect(x, y, ux, uy, 2 + rnd() * 1.2, 1.25)); prop(rnd() < .5 ? PROP.jars : PROP.sacks, rect(x + ux * 4, y + uy * 4, ux, uy, .7, .45)); };

  // ---------------------------------------------------------------- hamlets and farms
  /** One hamlet or farmstead: thatched and tiled halls on three sides of a yard, behind a fence or a wall toward the way, with bamboo, kitchen beds and a pond. */
  function homestead({ site, index, rnd, prosperity, out, homes, plan, open, dry, free, hold, building, addPart, prop, tree }) {
    const pal = [[.2, 1.4, .2, 8], [.8, 2.4, .6, 5], [2, 2.6, 1, 3.4], [3, 2, 1.6, 2]][prosperity], usual = pick(rnd, pal), cover = () => TILES[rnd() < .6 ? usual : pick(rnd, pal)], K = builder({ out, rnd, prop, tree: (x, y, r, tone) => tree(x, y, r, tone, true), addPart, green: .6, cover }), { between, hall, wall } = K, F = (b) => fittings({ K, b, P: 0, rnd, prop });
    /** A yard on `R`, its first side toward the way. */
    const yard = (R, great) => { const f = frame(corners(R)), { W, D, box } = f, b = building(FN.residential, 0, out.yard.length), parts = [], m = cover(), walled = m !== M.thatch && rnd() < .3 + prosperity * .2, kind = walled ? FENCE.coped : FENCE.pale, deep = Math.min(D * .42, between(4, 5) + (great ? .8 : 0)), y1 = D - .5 - (D > 15 ? between(1.5, 3) : .2), y0 = y1 - deep;
      out.parcels.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.yard.push(YARD.earth); K.begin(parts); const in_ = W > 14 ? between(1, W * .14) : .5, house = box(in_, y0, W - in_, y1), chief = hall(b, house, great && m !== M.thatch && rnd() < .5 ? R_.swept : R_.flush, m, great ? 2 : 1), h = outlineOf(house); homes.push([h.cx, h.cy, R.ux, R.uy, W / 2 - in_, deep / 2, index]); if (great && chief) F(b).pillars(chief);
      const wing = clamp(W * .2, 2.6, 3.8), from = Math.max(between(.5, 2.6), y0 - between(6, 9.5)), lefts = rnd() < .5 ? [0, 1] : [1, 0]; if (W > 9 && y0 - from > 3) lefts.forEach((s, n) => { if (n && rnd() < (great ? .1 : .4)) return; hall(b, facing(s ? box(W - .5 - wing, from + n * between(0, 1.6), W - .5, y0 - .35) : box(.5, from + n * between(0, 1.6), .5 + wing, y0 - .35), s ? 3 : 1), rnd() < .3 ? R_.lean : R_.flush, n || rnd() < .4 ? M.thatch : cover(), 1); });
      for (let i = 1; i < 4; i++) if (walled || rnd() < .85) wall(f.q[i], f.q[(i + 1) % 4], kind); const g = W * between(.35, .6); wall(f.q[0], f.to(g - 1.3, 0), kind); wall(f.to(g + 1.3, 0), f.q[1], kind); if (walled) hall(b, box(g - 1.4, .02, g + 1.4, 1.5), R_.flush, m, 2);
      if (D - y1 > 1.6) K.hedge(f.to(1, D - 1), f.to(W - 1, D - 1), Math.round(W * .38)); if (y0 > 6 && rnd() < .5) K.bed(about(f, W * (g > W / 2 ? .27 : .73), Math.min(3, y0 * .3), W * .17, Math.min(1.9, y0 * .2))); if (rnd() < .75) K.leafy(f.to(W * (g > W / 2 ? .3 : .7), y0 * .62), between(1.5, 2.3)); if (rnd() < .5) prop(PROP.jars, about(f, W * .5 + 2, y0 - .7, .6, .32)); if (rnd() < .45) prop(PROP.woodpile, about(f, in_ + 1.6, y0 - .7, 1.1, .42));
      if (rnd() < .22) out.wells.push(...f.to(W * .5, y0 * .5), .5); shades(out, parts); const A = boxOf(R); plan.add(A); hold(A); return f; };
    /** A pond with ducks' banks, where the ground is free. */
    const pond = (x, y, ux, uy, rx, ry) => { const R = rect(x, y, ux, uy, rx * 1.3, ry * 1.3); if (!open(R)) return false; out.grounds.push(K.blob(x, y, [ux, uy], rx, ry, .15)); out.groundKind.push(GROUND.pond); for (let n = 0; n < 4; n++) { const a = rnd() * 6.283, r = between(.3, .6); prop(PROP.rock, rect(x + (ux * Math.cos(a) * rx - uy * Math.sin(a) * ry) * 1.17, y + (uy * Math.cos(a) * rx + ux * Math.sin(a) * ry) * 1.17, 1, 0, r, r)); } const A = boxOf(R); plan.add(A); hold(A); return true; };
    const grove = (x, y, many, reach, bamboo) => { for (let n = 0; n < many; n++) { const a = rnd() * 6.283, d = Math.sqrt(rnd()) * reach; tree(x + Math.cos(a) * d, y + Math.sin(a) * d, bamboo ? between(1.1, 1.8) : between(1.7, 2.8), rnd() < (bamboo ? .9 : .15) ? 4 : (rnd() * 4) | 0); } };
    if (site.kind === 'hamlet') {
      const dirs = site.dirs.length ? site.dirs : [[Math.cos(index), Math.sin(index)]], places = [], most = 6 + ((rnd() * 5) | 0); let built = 0;
      for (const [dx, dy] of dirs) for (const side of [-1, 1]) for (let t = 9 + rnd() * 7; t < 86; t += 15 + rnd() * 9) places.push([t + rnd() * 10, dx, dy, side, t]); places.sort((a, b) => a[0] - b[0]);
      for (const [, dx, dy, side, t] of places) { if (built >= most) break; const turn = (rnd() - .5) * .24, c = Math.cos(turn), s = Math.sin(turn), ux = (dx * c - dy * s) * side, uy = (dy * c + dx * s) * side, nx = -uy, ny = ux, hw = 4.8 + rnd() * 4.2, hd = 6.2 + rnd() * 4.6, off = 7.2 + rnd() * 3.8;
        for (const z of [1, .8, .62]) { const R = rect(site.x + dx * t + nx * (off + hd * z), site.y + dy * t + ny * (off + hd * z), ux, uy, hw * z, hd * z); if (R.hu < 3.2 || !open(R)) continue; yard(R, false); built++; break; } }
      // The hamlet's pond, a small shrine under old trees, and bamboo about it all.
      const [dx, dy] = dirs[0], s = rnd() < .5 ? 1 : -1; for (const [a, o] of [[14, 30], [34, 32], [-12, 28]]) if (pond(site.x + dx * a - dy * o * s, site.y + dy * a + dx * o * s, dx, dy, 7 + rnd() * 4, 4.5 + rnd() * 2)) break;
      if (built > 3) for (const [a, o] of [[4, 13], [20, 14], [-16, 12]]) { const R = rect(site.x + dx * a + dy * o * s, site.y + dy * a - dx * o * s, dx * -s, dy * -s, 2.6, 2.3); if (!open(R)) continue; const b = building(FN.outbuilding, 1, -1), parts = []; K.begin(parts); prop(PROP.terrace, R); hall(b, corners(rect(R.cx, R.cy, R.ux, R.uy, 1.9, 1.5)), R_.swept, prosperity ? M.trimmed : M.oldtile, 2); plan.add(boxOf(R)); hold(boxOf(R)); grove(R.cx, R.cy, 4, 8, false); break; }
      for (const d of dirs) { for (const [a, o] of [[36, 27], [50, 25], [22, -29]]) if (rnd() < .75) { const z = o * s; grove(site.x + d[0] * a - d[1] * z, site.y + d[1] * a + d[0] * z, 26, 6.5, true); } grove(site.x + d[0] * 42, site.y + d[1] * 42, 7, 34, false); } return; }
    // A farm: one large yard beyond the end of its lane or beside the way, with a floor for threshing, beds, a pond, and bamboo behind it against the wind.
    const lead = site.dirs[0] || [1, 0], first = Math.atan2(-lead[1], -lead[0]);
    for (const small of [1, .82, .64, .48]) for (const turn of [0, 1.571, -1.571, .7, -.7, 3.142]) { const a0 = first + turn + (rnd() - .5) * .16, nx = Math.cos(a0), ny = Math.sin(a0), ux = ny, uy = -nx, hu = (9.5 + rnd() * 3) * small, hv = (9.5 + rnd() * 2.6) * small, R = rect(site.x + nx * (hv + 9), site.y + ny * (hv + 9), ux, uy, hu, hv); if (!open(R)) continue; yard(R, small > .6);
      const sides = rnd() < .5 ? [1, -1] : [-1, 1], bx = (t, v) => [R.cx + ux * t + nx * v, R.cy + uy * t + ny * v];
      for (const [n, s] of sides.entries()) { if (n === 0) { const p = bx(s * (hu + 7.5), -hv * .25), G = rect(p[0], p[1], ux, uy, 5.8, hv * .55); if (open(G)) { const k = corners(G); K.bed(G); for (let i = 0; i < 4; i++) if (i || rnd() < .4) wall(k[i], k[(i + 1) % 4], FENCE.pale); plan.add(boxOf(G)); } const o = bx(s * (hu + 11), hv * .8); pond(o[0], o[1], ux, uy, 6 + rnd() * 2.5, 4 + rnd() * 1.6); }
        else { const p = bx(s * (hu + 7), -hv * .2), O = rect(p[0], p[1], ux, uy, 5.4, 5); if (open(O)) { out.grounds.push(K.blob(p[0], p[1], [ux, uy], 4.6, 4.2, .05)); out.groundKind.push(GROUND.earth); prop(PROP.sacks, rect(p[0] + 1.6, p[1] + 1.4, ux, uy, .75, .5)); prop(PROP.mat, rect(p[0] - 1.4, p[1] - .6, ux, uy, 1.3, .9)); plan.add(boxOf(O)); } const t = bx(s * (hu + 7), hv * .72), S = rect(t[0], t[1], ux, uy, 3, 1.9); if (open(S)) { const b = building(FN.outbuilding, 1, -1); K.begin([]); hall(b, corners(S), R_.flush, M.thatch, 1); hold(boxOf(S)); plan.add(boxOf(S)); } } }
      const g = bx(0, hv + 7); for (let n = -2; n <= 2; n++) grove(g[0] + ux * n * hu * .42, g[1] + uy * n * hu * .42, 9, 3.8, true); const o = bx(0, -hv - 4); grove(o[0], o[1], 4, 12, false); return; }
    // Hemmed in by water and ways, a farm is only its house.
    for (let n = 0; n < 24; n++) { const a = first + n * 2.4, d = 13 + n * .7, R = rect(site.x + Math.cos(a) * d, site.y + Math.sin(a) * d, Math.sin(a), -Math.cos(a), 4.6, 3.6); if (open(R)) { yard(R, false); return; } }
  }

  // ---------------------------------------------------------------- drawing
  /** A pine (tone 3): uneven pads of needles, one over the other; or a clump of bamboo (tone 4): tufts of narrow leaves. */
  function crown(sink, INK, x, y, r, i, shadow, tone) {
    const h = (salt) => (Math.imul((i + 1) ^ Math.imul(salt, 0x27d4eb2d), 0x9e3779b1) >>> 0) / 4294967296;
    if (tone === 4) { const many = 6 + ((h(3) * 3) | 0); for (let n = 0; n < many; n++) { const a = h(4) * 6.283 + n * 2.4, d = r * .72 * Math.sqrt((n + .4) / many), cx = x + Math.cos(a) * d, cy = y + Math.sin(a) * d; for (let j = 0; j < 4; j++) { const t = h(10 + n) * 6.283 + j * 1.571 + (h(30 + n * 4 + j) - .5) * .9, l = r * (.4 + h(60 + n * 4 + j) * .22), c = Math.cos(t), s = Math.sin(t), w = l * .17, ink = shadow ? INK['tree-shadow'] : (n + j) % 3 ? INK['tree-4'] : INK['bamboo-light'];
          sink.move(ink, cx, cy); sink.line(cx + c * l * .4 - s * w, cy + s * l * .4 + c * w); sink.line(cx + c * l, cy + s * l); sink.line(cx + c * l * .4 + s * w, cy + s * l * .4 - c * w); sink.close(); } } return; }
    const pads = 3 + ((h(3) * 2) | 0), turn = h(4) * 6.283; for (let n = 0; n < pads; n++) { const a = turn + n * 2.2 + h(20 + n), d = n ? r * (.36 + h(25 + n) * .2) : 0, cx = x + Math.cos(a) * d, cy = y + Math.sin(a) * d, size = r * (n ? .5 + h(28 + n) * .16 : .68);
      for (const [ink, f, off] of shadow ? [['tree-shadow', 1, 0]] : [['pine-dark', 1, 0], ['pine', .8, .1], ['pine-light', .42, .28]]) { const px = cx + LIGHT[0] * size * off, py = cy + LIGHT[1] * size * off, points = 9; for (let j = 0; j < points * 2; j++) { const t = a + j * 3.1416 / points, l = size * f * (j % 2 ? .74 : .94 + h(40 + n * 9 + j) * .2), u = px + Math.cos(t) * l, v = py + Math.sin(t) * l; if (j) sink.line(u, v); else sink.move(INK[ink], u, v); } sink.close(); } }
  }
  const A6 = (x, y, ux, uy, hu, hv) => [x, y, ux, uy, hu, hv];
  /** Pixels per metre from which eaves curve and slopes hollow, and from which rows of tiles show. */
  const CURVE = .8, ROWS = 1.25;

  /** Draws what is the theme's own in one layer: terraces and water beneath, then its roofs and what hangs and stands about them. */
  function draw(F, C, layer, k, sink, S, T) {
    const { INK, DETAIL, hashOf, quad, outline } = T, A = F.props, kindOf = F.propKind, rich = S.props;
    if (layer === 0) {
      if (k < DETAIL.lines) return; const G = F.grounds;
      if (rich) for (const i of C.grounds) if (G.kind[i] === GROUND.pond) { const o = G.offsets[i], e = G.offsets[i + 1]; let cx = 0, cy = 0; for (let j = o; j < e; j += 2) { const n = j + 2 < e ? j + 2 : o; cx += G.coords[j] * 2 / (e - o); cy += G.coords[j + 1] * 2 / (e - o); sink.seg(INK['pond-rim'], G.coords[j], G.coords[j + 1], G.coords[n], G.coords[n + 1]); }
          // Shallower water toward the light, and a few leaves of lotus.
          for (let j = o; j < e; j += 2) { const x = cx + (G.coords[j] - cx) * .62 + LIGHT[0] * .5, y = cy + (G.coords[j + 1] - cy) * .62 + LIGHT[1] * .5; if (j === o) sink.move(INK['pond-light'], x, y); else sink.line(x, y); } sink.close(); }
      for (const i of C.props) { const kind = kindOf[i], o = i * 6; if (kind === PROP.terrace) { if (S.roofs === 'plan') outline(INK['plan-line'], A, o); else { quad(INK.terrace, A, o); outline(INK['terrace-edge'], A, o); } }
        else if (kind === PROP.platform) { if (S.roofs === 'plan') outline(INK['plan-line'], A, o); else quad(INK['keep-top'], A, o); if (rich) { const hu = A[o + 4], ux = A[o + 2], uy = A[o + 3]; if (k >= DETAIL.props) for (let e = 0; e < 4; e++) { const nx = [ux, -uy, -ux, uy][e], ny = [uy, ux, -uy, -ux][e]; for (let t = -hu + .5; t < hu; t += 1.1) quad(INK.crenel, A6(A[o] + nx * (hu - .22) - ny * t, A[o + 1] + ny * (hu - .22) + nx * t, -ny, nx, .3, .2), 0); } } }
        else if (kind === PROP.stair && rich && k >= DETAIL.props) { quad(INK.step, A, o); for (const s of [-.3, .3]) sink.seg(INK['terrace-edge'], A[o] - A[o + 2] * A[o + 4] - A[o + 3] * s * A[o + 5], A[o + 1] - A[o + 3] * A[o + 4] + A[o + 2] * s * A[o + 5], A[o] + A[o + 2] * A[o + 4] - A[o + 3] * s * A[o + 5], A[o + 1] + A[o + 3] * A[o + 4] + A[o + 2] * s * A[o + 5]); } }
      return;
    }
    const plan = S.roofs === 'plan', flat = S.roofs === 'flat', shaded = !plan && !flat, Q = F.quads, P = F.parts, own = T.own;
    if (k < DETAIL.facets) { for (const i of own) { const ink = plan ? T.planInk(i) : T.ROOF[F.material[i]][1]; if (T.splat) T.splat(ink, P, i * 6); else T.poly(ink, i); } return; }
    // A survey fills every large building in one ink: rings that lie over one another there must all turn alike.
    let level = false; const ring = (ink, list) => { if (level && area(list) < 0) list = list.slice().reverse(); sink.move(ink, list[0][0], list[0][1]); for (let n = 1; n < list.length; n++) sink.line(list[n][0], list[n][1]); sink.close(); }, seg = (ink, a, b) => sink.seg(ink, a[0], a[1], b[0], b[1]), path = (ink, list) => { for (let n = 1; n < list.length; n++) seg(ink, list[n - 1], list[n]); };
    const curved = shaded && k >= CURVE, rows = S.courses && k >= ROWS ? (k >= DETAIL.courses ? .56 : 1.12) : 0, lines = k >= DETAIL.lines, edged = k >= T.edgesFrom, close = k >= DETAIL.props;
    /** One hipped roof with upturned corners. `at_(s, t)` is a point of it from -1 to 1 along its ridge and across; `r` is where its ridge ends and `g` how
     * far down its gables come (0 for a pointed or fully hipped roof). `under` leaves out its top, for a lower eave. */
    const hipped = (at_, hu, hv, ux, uy, r, g, tones, glazed, under) => {
      const lift = curved ? Math.min(.62, .1 + Math.min(hu, hv) * .14) : 0, cu = lift / hu, cv = lift / hv, side = [[-1 - cu, 1 + cv], [-.74, 1 + cv * .22], [-.4, 1], [.4, 1], [.74, 1 + cv * .22], [1 + cu, 1 + cv]], end = [[1 + cu, -1 - cv], [1 + cu * .24, -.6], [1, 0], [1 + cu * .24, .6], [1 + cu, 1 + cv]], eaves = [];
      for (const t of [-1, 1]) { const e = (curved ? side : [side[0], side[5]]).map(([a, b]) => at_(a, b * t)), top = under ? [at_(r, g * t), at_(-r, g * t)] : g ? [at_(r, g * t), at_(r, 0), at_(-r, 0), at_(-r, g * t)] : r > 0 ? [at_(r, 0), at_(-r, 0)] : [at_(0, 0)]; ring(tones[L.roofTone(-uy * t, ux * t)], [...e, ...top]); eaves.push(e);
        if (curved && hv > 1.4) { const b = under ? (1 + g) / 2 : .58 + g * .2; ring(INK['roof-lift'], [...e, at_(under ? (1 + r) / 2 : Math.max(r, .2) * .5 + .5, b * t), at_(-(under ? (1 + r) / 2 : Math.max(r, .2) * .5 + .5), b * t)]); } }
      for (const s of [-1, 1]) { const e = (curved ? end : [end[0], end[4]]).map(([a, b]) => at_(a * s, b)), top = under || g ? [at_(r * s, g), at_(r * s, -g)] : [at_(r * s, 0)]; ring(tones[L.roofTone(ux * s, uy * s)], [...e, ...top]); eaves.push(e); if (g && !under && lines && curved) { const d = Math.min(.45 / hu, (1 - r) * .4); ring(INK['roof-hollow'], [at_(r * s, -g), at_((r + d) * s, -g), at_((r + d) * s, g), at_(r * s, g)]); } }
      if (rows) { const n = Math.max(2, Math.round(2 * hu / rows)), m = Math.max(2, Math.round(2 * hv / rows)), g_ = under ? g : g || 0; for (let j = 0; j < n; j++) { const s = -1 + (2 * j + 1) / n, a = Math.abs(s), from = a <= r ? (under ? g : 0) : g_ + (a - r) / (1 - r) * (1 - g_); if (from < .93) for (const t of [-1, 1]) seg(INK['tile-row'], at_(s, from * t), at_(s, t)); }
        for (let j = 0; j < m; j++) { const t = -1 + (2 * j + 1) / m, a = Math.abs(t), from = a <= g_ ? r : r + (a - g_) / (1 - g_) * (1 - r); if (from < .93) for (const s of [-1, 1]) seg(INK['tile-row'], at_(from * s, t), at_(s, t)); } }
      if (edged) for (const e of eaves) path(INK.edge, e); if (!lines) return; const cap = glazed ? INK['ridge-' + glazed] : INK['ridge-cap'], thin = glazed ? INK['eave-' + glazed] : INK.verge;
      if (!shaded) { for (const s of [-1, 1]) for (const t of [-1, 1]) seg(plan ? INK['plan-line'] : INK.ridge, at_(r * s, g * t), at_(s, t)); if (!under) { seg(plan ? INK['plan-line'] : INK.ridge, at_(-r, 0), at_(r, 0)); if (g) for (const s of [-1, 1]) seg(plan ? INK['plan-line'] : INK.ridge, at_(r * s, -g), at_(r * s, g)); } return; }
      if (glazed || k >= 1.1) for (const e of eaves) path(glazed ? INK['eave-' + glazed] : INK.eave, e);
      for (const s of [-1, 1]) for (const t of [-1, 1]) seg(thin, at_(r * s, g * t), at_((1 + cu) * s, (1 + cv) * t)); if (under) return;
      if (g) for (const s of [-1, 1]) seg(thin, at_(r * s, -g), at_(r * s, g)); if (r > 0) { const a = at_(-r, 0), b = at_(r, 0); if (curved) sink.seg(INK['ridge-shade'], a[0] - LIGHT[0] * .28, a[1] - LIGHT[1] * .28, b[0] - LIGHT[0] * .28, b[1] - LIGHT[1] * .28); seg(cap, a, b); if (close) for (const p of [a, b]) quad(INK[glazed ? 'ridge-end-' + glazed : 'ridge-end'], A6(p[0], p[1], ux, uy, .24, .42), 0); } else { const p = at_(0, 0); sink.dot(INK[glazed ? 'ridge-end-' + glazed : 'ridge-end'], p[0], p[1], .42); }
    };
    for (const i of own) {
      level = plan && F.buildings.form[F.owner[i]] === 2; const roof = F.roof[i], o = i * 6, q = i * 8, ux = P[o + 2], uy = P[o + 3], hu = P[o + 4], hv = P[o + 5], tones = plan ? [T.planInk(i), T.planInk(i), T.planInk(i)] : flat ? [T.ROOF[F.material[i]][1], T.ROOF[F.material[i]][1], T.ROOF[F.material[i]][1]] : T.ROOF[F.material[i]], thatch = F.material[i] === M.thatch, glazed = GLAZE[F.material[i]];
      const on = (s, t) => { const a = (1 - s) * (1 - t) / 4, b = (1 + s) * (1 - t) / 4, c = (1 + s) * (1 + t) / 4, d = (1 - s) * (1 + t) / 4; return [Q[q] * a + Q[q + 2] * b + Q[q + 4] * c + Q[q + 6] * d, Q[q + 1] * a + Q[q + 3] * b + Q[q + 5] * c + Q[q + 7] * d]; };
      if (roof === R_.swept || roof === R_.tiered || roof === R_.pavilion) {
        const ends = (a, b) => { const d = Math.min(b * .62, a * .45); return [1 - d / a, 1 - d / b]; }; if (roof === R_.pavilion) hipped(on, hu, hv, ux, uy, 0, 0, tones, glazed, false); else if (roof === R_.swept) hipped(on, hu, hv, ux, uy, ...ends(hu, hv), tones, glazed, false);
        else { // A second roof stands in the middle of a lower eave and shades it.
          const d = clamp(hv * .36, .9, 1.7), a = 1 - d / hu, b = 1 - d / hv, inner = (s, t) => on(s * a, t * b); hipped(on, hu, hv, ux, uy, a, b, tones, glazed, true); if (shaded) for (const [s, t, nx, ny] of [[0, -1, uy, -ux], [1, 0, ux, uy], [0, 1, -uy, ux], [-1, 0, -ux, -uy]]) if (nx * LIGHT[0] + ny * LIGHT[1] < -.1) { const p = s ? inner(s, -1) : inner(-1, t), e = s ? inner(s, 1) : inner(1, t), h = d * .72; ring(INK['tier-shade'], [p, e, [e[0] - LIGHT[0] * h, e[1] - LIGHT[1] * h], [p[0] - LIGHT[0] * h, p[1] - LIGHT[1] * h]]); } hipped(inner, hu * a, hv * b, ux, uy, ...ends(hu * a, hv * b), tones, glazed, false); }
      } else if (roof === R_.pagoda) { // Eave above eave, each a little smaller and shading the one below it, up to a gilded finial.
        const n = hashOf(F.owner[i], 71) < .7 ? 8 : 4, tiers = !lines ? 1 : !shaded ? 2 : clamp(Math.round(hu * 1.35) + 1, 3, k >= 1.6 ? 7 : 4), turn = n === 8 ? .3927 : .7854, reach = n === 8 ? 1.04 : 1.39, cx = P[o], cy = P[o + 1], at_ = (r, a) => { const c = Math.cos(a) * r * reach, s = Math.sin(a) * r * reach; return [cx + ux * c - uy * s, cy + uy * c + ux * s]; }, size = (t) => hu * (1 - .72 * t / tiers);
        for (let t = 0; t < tiers; t++) { const r0 = size(t), r1 = t === tiers - 1 ? .02 : size(t + 1), eave = [], top = []; for (let e = 0; e <= n; e++) { const a = turn + e * 6.28319 / n; eave.push(at_(r0, a)); top.push(at_(r1, a)); }
          for (let e = 0; e < n; e++) { const a = turn + (e + .5) * 6.28319 / n, c = Math.cos(a), s = Math.sin(a); ring(tones[L.roofTone(ux * c - uy * s, uy * c + ux * s)], [eave[e], eave[e + 1], top[e + 1], top[e]]); if (lines && shaded && t < tiers - 1) { const away = (ux * c - uy * s) * LIGHT[0] + (uy * c + ux * s) * LIGHT[1] < -.1, w = (r0 - r1) * (away ? .72 : .3), f = (a_) => at_(r1 + w, a_); ring(INK['tier-shade'], [top[e], f(turn + e * 6.28319 / n), f(turn + (e + 1) * 6.28319 / n), top[e + 1]]); } if (lines && k >= 1.6) seg(plan ? INK['plan-line'] : shaded ? INK['tile-row'] : INK.ridge, top[e], eave[e]); }
          if (edged && !t) path(INK.edge, eave); if (lines) path(plan ? INK['plan-line'] : !shaded ? INK.edge : glazed ? INK['eave-' + glazed] : INK.eave, eave); }
        if (lines && shaded) { sink.dot(INK['ridge-end'], cx, cy, hu * .13); sink.dot(INK['ridge-end-gold'], cx, cy, hu * .09); } continue;
      } else if (roof === R_.flat) { // A rampart: a paved walk of grey brick, with battlements along its outer sides.
        T.poly(tones[shaded ? 0 : 1], i); if (rows) for (let j = 1, many = Math.max(2, Math.round(hu)); j < many; j++) { const s = -1 + 2 * j / many; seg(INK['tile-row'], on(s, -1), on(s, 1)); } const c4 = [on(-1, -1), on(1, -1), on(1, 1), on(-1, 1)];
        for (let e = 0; e < 4; e++) { const a = c4[e], z = c4[(e + 1) % 4], d = dirOf(a, z), l = far(a, z), outer = F.joined[i] >> e & 1; if (edged) seg(INK.edge, a, z); if (!outer || !shaded || k < .7) continue; const mid = (t, v) => [a[0] + d[0] * t - d[1] * v, a[1] + d[1] * t + d[0] * v]; ring(tones[2], [mid(0, 0), mid(l, 0), mid(l, .75), mid(0, .75)]); if (close) for (let n = 0, many = Math.max(1, Math.round(l / 1.35)); n < many; n++) { const p = mid((n + .5) * l / many, .3); quad(INK.crenel, A6(p[0], p[1], d[0], d[1], .4, .24), 0); } }
      } else if (roof === R_.lean) { // One slope, falling to the court before it.
        T.poly(tones[L.roofTone(uy, -ux)], i); if (rows && !thatch) for (let j = 0, n = Math.max(2, Math.round(2 * hu / rows)); j < n; j++) { const s = -1 + (2 * j + 1) / n; seg(INK['tile-row'], on(s, -1), on(s, 1)); } if (edged) for (let e = 0; e < 4; e++) sink.seg(INK.edge, Q[q + e * 2], Q[q + e * 2 + 1], Q[q + (e * 2 + 2) % 8], Q[q + (e * 2 + 3) % 8]); if (shaded && lines) seg(thatch ? INK['ridge-straw'] : INK.verge, on(-1, .94), on(1, .94));
      } else { // A plain gable. Thatch hangs over rounded corners; tiles end at a low ridge on either gable, or at a fire wall that stands above them.
        const c = thatch && curved ? Math.min(.55 / hu, .3) : 0, v = thatch && curved ? Math.min(.55 / hv, .3) : 0, fire = F.joined[i]; for (const t of [-1, 1]) { const e = c ? [on(-1, 0), on(-1, (1 - v) * t), on(-1 + c, t), on(1 - c, t), on(1, (1 - v) * t), on(1, 0)] : [on(-1, 0), on(-1, t), on(1, t), on(1, 0)]; ring(tones[L.roofTone(-uy * t, ux * t)], e); if (curved && hv > 1.3) ring(INK['roof-lift'], [on(-1 + c, .56 * t), on(-1 + c, t), on(1 - c, t), on(1 - c, .56 * t)]); if (edged && c) path(INK.edge, e); if (shaded && !thatch && k >= 1.1) seg(INK.eave, on(-1, t), on(1, t)); }
        if (edged && !c) for (let e = 0; e < 8; e += 2) sink.seg(INK.edge, Q[q + e], Q[q + e + 1], Q[q + (e + 2) % 8], Q[q + (e + 3) % 8]);
        if (rows) if (thatch) { if (k >= 1.8) for (const t of [-1, 1]) for (let d = .85; d < hv - .3; d += .85) { const f = d / hv, w = (hashOf(i * 7 + Math.round(d * 9), 41) - .5) * .12; seg(INK['course-thatch'], on(-.97, (f + w) * t), on(.97, (f - w) * t)); } } else for (let j = 0, n = Math.max(2, Math.round(2 * hu / rows)); j < n; j++) { const s = -1 + (2 * j + 1) / n; seg(INK['tile-row'], on(s, -1), on(s, 1)); }
        if (lines) { const a = on(-1, 0), b = on(1, 0); if (!shaded) seg(plan ? INK['plan-line'] : INK.ridge, a, b); else { if (curved) sink.seg(INK['ridge-shade'], a[0] - LIGHT[0] * .26, a[1] - LIGHT[1] * .26, b[0] - LIGHT[0] * .26, b[1] - LIGHT[1] * .26); seg(INK[thatch ? 'ridge-straw' : 'ridge-cap'], a, b);
          if (!thatch) for (const s of [-1, 1]) { const z = s * (1 - .16 / hu); if (fire & (s < 0 ? FIRE.near : FIRE.far)) { const w = s * (1 - .3 / hu); seg(INK['fire-wall'], on(w, -1), on(w, 1)); if (close) { seg(INK['fire-coping'], on(w, -1), on(w, 1)); for (const t of [-.5, .5]) seg(INK['fire-coping'], on(s, t), on(s * (1 - .6 / hu), t)); } } else { if (k >= .8) seg(INK.verge, on(z, -1), on(z, 1)); if (close) { const p = on(s * (1 - .2 / hu), 0); quad(INK['ridge-end'], A6(p[0], p[1], ux, uy, .2, .36), 0); } } } } }
      }
      // A survey hatches a large building square to its own length.
      if (S.hatch && lines && F.buildings.form[F.owner[i]] === 2) for (let j = 1, many = Math.max(2, Math.round(hu * 2 / 1.6)); j < many; j++) { const s = -1 + 2 * j / many; seg(INK.hatch, on(s, -1), on(s, 1)); }
      if (roof === R_.flat) continue;
      // Weathering is the building's own, a renewed patch the hall's.
      if (S.weather && !plan && lines) { const w = (Math.imul(F.owner[i] * 3 + (i & 1) + 1, 0x9e3779b1) >>> 0) % 14; if (w < 8) T.poly(INK[['weather-light', 'weather-dark', 'weather-warm', 'weather-cool'][w & 3]], i); }
      if (rich && close && !thatch && hu > 2.4 && hashOf(i, 61) < .26) { const s = -.7 + hashOf(i, 62), t = hashOf(i, 63) < .5 ? -1 : 1, w = Math.min(.5, (.8 + hashOf(i, 64) * 1.2) / hu), a = .18 + hashOf(i, 65) * .25; ring(INK[hashOf(i, 66) < .5 ? 'patch-light' : 'patch-dark'], [on(s, a * t), on(s + w, a * t), on(s + w, (a + .42) * t), on(s, (a + .42) * t)]); }
      if (S.shade && lines) for (const [a, b, nx, ny] of [[on(-1, -1), on(1, -1), uy, -ux], [on(1, -1), on(1, 1), ux, uy], [on(1, 1), on(-1, 1), -uy, ux], [on(-1, 1), on(-1, -1), -ux, -uy]]) if (nx * LIGHT[0] + ny * LIGHT[1] < -.2) sink.seg(INK['shade-edge'], a[0] + nx * .25, a[1] + ny * .25, b[0] + nx * .25, b[1] + ny * .25);
    }
    if (!lines || !rich || !shaded) return;
    for (const i of C.props) {
      const kind = kindOf[i]; if (kind < PROP.court || !close && (k < CURVE || [PROP.jars, PROP.door, PROP.pillars, PROP.posts, PROP.terrace, PROP.stair].includes(kind))) continue; const o = i * 6, B = [A[o], A[o + 1], A[o + 2], A[o + 3], A[o + 4], A[o + 5]], [x, y, ux, uy, hu, hv] = B; if (fitting(kind, i, B, k, sink, T)) continue;
      if (kind === PROP.pillars || kind === PROP.posts) { if (close) for (let n = 0, many = Math.max(1, Math.round(hu / .95)); n <= many; n++) { const t = (n / many * 2 - 1) * hu; sink.dot(INK[kind === PROP.pillars ? 'pillar-red' : 'pillar-dark'], x + ux * t, y + uy * t, .2); } }
      else if (kind === PROP.parasol) { // Oiled paper over ribs, tipped a little from the light.
        const ink = 'parasol-' + ((hashOf(i, 23) * 3) | 0), many = 10; sink.dot(INK['cloth-shade'], x - LIGHT[0] * hu * .5, y - LIGHT[1] * hu * .5, hu); const p = (n, r) => { const a = n * 6.28319 / many; return [x + (ux * Math.cos(a) - uy * Math.sin(a)) * r, y + (uy * Math.cos(a) + ux * Math.sin(a)) * r]; }; ring(INK[ink], Array.from({ length: many }, (_, n) => p(n, hu))); if (k >= 1.6) for (let n = 0; n < many; n++) { const q = p(n, hu); sink.seg(INK['parasol-rib'], x, y, q[0], q[1]); } if (close) sink.dot(INK['pillar-dark'], x, y, .12); }
      else if (kind === PROP.matshed) { const q = swept(corners(rect(x, y, ux, uy, hu, hv)), -LIGHT[0] * .6, -LIGHT[1] * .6); ring(INK['cloth-shade'], q); quad(INK['mat-cover'], B, 0); if (close) for (let t = -hu + .7; t < hu; t += .8) sink.seg(INK['mat-rib'], x + ux * t + uy * hv, y + uy * t - ux * hv, x + ux * t - uy * hv, y + uy * t + ux * hv); }
      else if (kind === PROP.banner) { const hue = hashOf(i, 23) < .7 ? 0 : 2; ring(INK['sign-shade'], [[x - LIGHT[0] * .5, y - LIGHT[1] * .5], [x + ux * hu * 1.8 - uy * hv - LIGHT[0] * .5, y + uy * hu * 1.8 + ux * hv - LIGHT[1] * .5], [x + ux * hu * 1.5 + uy * hv - LIGHT[0] * .5, y + uy * hu * 1.5 - ux * hv - LIGHT[1] * .5]].reverse()); ring(INK['sign-' + hue], [[x, y], [x + ux * hu * 1.5 + uy * hv, y + uy * hu * 1.5 - ux * hv], [x + ux * hu * 1.8 - uy * hv, y + uy * hu * 1.8 + ux * hv]]); if (close) sink.dot(INK['pillar-dark'], x, y, .2); }
      else if (kind === PROP.statue) { if (!close) continue; sink.dot(INK['tier-shade'], x - LIGHT[0] * hu * .7, y - LIGHT[1] * hu * .7, hu); quad(INK['ridge-end'], A6(x, y, ux, uy, hu * .8, hu), 0); sink.dot(INK['burner-top'], x + uy * hu * .3, y - ux * hu * .3, hu * .5); }
      else if (kind === PROP.sign) { if (k < 1.1) continue; const hue = (hashOf(i, 23) * 3) | 0; quad(INK['sign-shade'], A6(x - LIGHT[0] * .4, y - LIGHT[1] * .4, ux, uy, hu, hv), 0); quad(INK['sign-' + hue], B, 0); if (k >= DETAIL.courses) quad(INK['sign-face'], A6(x, y, ux, uy, hu * .4, hv * .7), 0); }
      else if (kind === PROP.lantern) { if (k < 1.1) continue; sink.dot(INK.lantern, x, y, hu); if (close) sink.dot(INK['lantern-light'], x + LIGHT[0] * hu * .3, y + LIGHT[1] * hu * .3, hu * .42); }
      else if (kind === PROP.burner) { sink.dot(INK['sign-shade'], x - LIGHT[0] * hu * .7, y - LIGHT[1] * hu * .7, hu); sink.dot(INK.burner, x, y, hu); if (close) sink.dot(INK['burner-top'], x + LIGHT[0] * hu * .16, y + LIGHT[1] * hu * .16, hu * .55); }
      else if (kind === PROP.rack) { // Lengths of dyed cloth over poles.
        const many = Math.max(1, Math.round(hu / .8)); for (let n = 0; n < many; n++) { const h = hashOf(i * 17 + n, 27); if (h < .16) continue; const t = (n + .5) / many * 2 * hu - hu, l = hv * (.75 + h * .4); quad(INK['cloth-shade'], A6(x + ux * t - LIGHT[0] * .35, y + uy * t - LIGHT[1] * .35, ux, uy, hu / many * .74, l), 0); quad(INK['cloth-' + [0, 2, 3, 0, 1][(h * 5) | 0]], A6(x + ux * t, y + uy * t, ux, uy, hu / many * .74, l), 0); } if (close) sink.seg(INK['rack-pole'], x - ux * hu, y - uy * hu, x + ux * hu, y + uy * hu); }
    }
  }
  /** A hall's shadow, `h` metres long, together with the ground under it. */
  function shadow(F, i, h, ink, sink) {
    if (F.roof[i] === R_.pagoda) { // A tower's narrows toward its top.
      const A = F.parts, x = A[i * 6], y = A[i * 6 + 1], r = A[i * 6 + 4], dx = -LIGHT[0], dy = -LIGHT[1], end = h * 1.25, p = (s, w) => [x + dx * s - dy * w, y + dy * s + dx * w], q = [p(0, -r), p(end, -r * .3), p(end + r * .5, 0), p(end, r * .3), p(0, r)]; sink.move(ink, q[0][0], q[0][1]); for (let n = 1; n < q.length; n++) sink.line(q[n][0], q[n][1]); sink.close(); return; }
    const Q = F.quads, o = i * 8, q = swept([[Q[o], Q[o + 1]], [Q[o + 2], Q[o + 3]], [Q[o + 4], Q[o + 5]], [Q[o + 6], Q[o + 7]]], -LIGHT[0] * h, -LIGHT[1] * h); sink.move(ink, q[0][0], q[0][1]); for (let n = 1; n < q.length; n++) sink.line(q[n][0], q[n][1]); sink.close(); }

  /** Piers of grey stone slabs with posts to moor at, and lighter stages and walks of planks on their piles. */
  function decks(F, C, k, sink, S, { INK, DETAIL, quad }) {
    // Their shadow lies on the water beneath them, never on the next deck.
    const A = F.docks; if (S.shadows && k >= DETAIL.facets) for (const i of C.docks) { const o = i * 6; quad(INK['deck-shade'], A6(A[o] - LIGHT[0] * 1.2, A[o + 1] - LIGHT[1] * 1.2, A[o + 2], A[o + 3], A[o + 4], A[o + 5]), 0); }
    for (const i of C.docks) { const o = i * 6, x = A[o], y = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux, stone = hv > 2.3, on = (t, v) => [x + ux * t + vx * v, y + uy * t + vy * v], seg = (ink, a, b) => sink.seg(INK[ink], a[0], a[1], b[0], b[1]); quad(INK[stone ? 'pier-slab' : 'stage-deck'], A, o); if (k < DETAIL.facets) continue;
      if (!stone) { for (let t = -hu + 1.2; t < hu; t += 2.6) for (const s of [-1, 1]) { const p = on(t, s * (hv + .1)); sink.dot(INK.piling, p[0], p[1], .26); } if (k >= DETAIL.lines) for (let t = -hu + .45; t < hu; t += .9) seg('stage-plank', on(t, -hv), on(t, hv)); continue; }
      if (k < DETAIL.lines) continue; for (const s of [-1, 1]) seg('pier-edge', on(-hu, s * (hv - .28)), on(hu, s * (hv - .28))); if (k < DETAIL.props || !S.props) continue;
      // Long slabs laid down the pier, their ends breaking joint.
      for (const v of [-.36, 0, .36]) seg('pier-joint', on(-hu, v * hv), on(hu, v * hv)); [-.68, -.18, .18, .68].forEach((v, row) => { for (let t = -hu + 1 + row * .8; t < hu; t += 3) seg('pier-joint', on(t, (v - .17) * hv), on(t, (v + .17) * hv)); }); for (let t = -hu + 3; t < hu; t += 6) for (const s of [-1, 1]) { const p = on(t, s * (hv - .7)); sink.dot(INK['mooring-post'], p[0], p[1], .24); } }
  }
  /** Stalls: level cloth with a stripe or folds across it, or a roof of matting, with goods on a table before it. */
  function stalls(F, C, k, sink, S, { INK, DETAIL, hashOf, quad }) {
    const A = F.stalls; for (const i of C.stalls) { const o = i * 6, x = A[o], y = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux, matting = F.stallColour[i] > 4; quad(INK[matting ? 'mat-cover' : 'cloth-' + F.stallColour[i]], A, o); if (k < DETAIL.lines || !S.awnings) continue;
      const h = hashOf(i, 13), step = matting ? .7 : h < .35 ? .6 : hu * .67; for (let t = -hu + step; t < hu - .1; t += step) sink.seg(INK[matting ? 'mat-rib' : 'cloth-fold'], x + ux * t - vx * hv, y + uy * t - vy * hv, x + ux * t + vx * hv, y + uy * t + vy * hv);
      const m = hv + .45; quad(INK['stall-table'], A6(x + vx * m, y + vy * m, ux, uy, hu * .8, .38), 0); if (k >= DETAIL.props) for (let t = -hu * .66; t < hu * .7; t += .5) { const g = hashOf(i * 31 + Math.round(t * 4), 17); if (g < .75) sink.dot(INK['goods-' + ((g * 10) % 3 | 0)], x + ux * t + vx * m, y + uy * t + vy * m, .15 + g * .1); } }
  }
  /** A boat close up: a small one under a hood of matting, or a junk, blunt at the bow and broad at the stern, under one or two ribbed sails. */
  function boat(F, i, k, sink, { INK, DETAIL, hashOf }) {
    const A = F.boats, o = i * 6, dir = hashOf(i, 22) < .5 ? 1 : -1, x = A[o], y = A[o + 1], ux = A[o + 2] * dir, uy = A[o + 3] * dir, hl = A[o + 4], hb = A[o + 5], small = hl < 4, on = (a, b) => [x + ux * a * hl - uy * b * hb, y + uy * a * hl + ux * b * hb], poly = (ink, q) => { sink.move(INK[ink], ...q[0]); for (let n = 1; n < q.length; n++) sink.line(...q[n]); sink.close(); }, seg = (ink, a, b) => sink.seg(INK[ink], a[0], a[1], b[0], b[1]);
    const shape = small ? [[-1, -.42], [-.5, -.8], [.4, -.76], [1.04, -.3], [1.04, .3], [.4, .76], [-.5, .8], [-1, .42]] : [[-1.04, -.74], [-.6, -1], [.3, -.94], [.86, -.62], [1.02, -.36], [1.02, .36], [.86, .62], [.3, .94], [-.6, 1], [-1.04, .74]];
    poly(['boat', 'boat-dark', 'boat-dark', 'boat-red'][(hashOf(i, 23) * 4) | 0], shape.map(([a, b]) => on(a, b))); poly('boat-deck', shape.map(([a, b]) => on(a * .86, b * .7))); if (k < DETAIL.props) return;
    // The hood of matting, bent over hoops: amidships on a small boat, over the stern of a junk.
    const a0 = small ? -.42 : -.88, a1 = small ? .3 : -.42, w = small ? .74 : .72; poly('mat-cover', [on(a0, -w), on(a1, -w), on(a1, w), on(a0, w)]); for (let n = 0, many = small ? 4 : 3; n <= many; n++) { const a = a0 + (a1 - a0) * n / many; seg('mat-rib', on(a, -w), on(a, w)); } if (small) { seg('thwart', on(.62, -.5), on(.62, .5)); return; }
    // Sails hang on one side of their masts, their battens fanning a little; a moored junk may have them furled along their booms.
    const tack = hashOf(i, 24) < .5 ? 1 : -1, furled = hashOf(i, 25) < .4, sail = 'junk-sail-' + (hashOf(i, 26) < .6 ? 0 : 1), masts = hl > 4.7 ? [[.5, .34, .8], [-.12, .5, 1]] : [[.18, .5, .95]];
    for (const [m, long, wide] of masts) { const lean = tack * .34, foot = [m + long * .42, -lean * wide * .9], tail = [m - long * .62, lean * wide * 1.5];
      if (furled) { const p = on(...foot), q = on(...tail), l = far(p, q) || 1, nx = -(q[1] - p[1]) / l * .3, ny = (q[0] - p[0]) / l * .3, ring = [[p[0] - nx, p[1] - ny], [q[0] - nx, q[1] - ny], [q[0] + nx, q[1] + ny], [p[0] + nx, p[1] + ny]]; poly(sail, ring); for (const t of [.25, .5, .75]) seg('batten', [p[0] + (q[0] - p[0]) * t - nx, p[1] + (q[1] - p[1]) * t - ny], [p[0] + (q[0] - p[0]) * t + nx, p[1] + (q[1] - p[1]) * t + ny]); }
      else { const out_ = tack * 1.25 * wide, q = [on(...foot), on(m + long * .16, foot[1] + out_ * .8), on(tail[0] + long * .2, tail[1] + out_), on(...tail)]; poly(sail, tack > 0 ? q : q.slice().reverse()); for (const t of [0, .2, .4, .6, .8, 1]) seg('batten', [q[0][0] + (q[1][0] - q[0][0]) * t, q[0][1] + (q[1][1] - q[0][1]) * t], [q[3][0] + (q[2][0] - q[3][0]) * t, q[3][1] + (q[2][1] - q[3][1]) * t]); }
      sink.dot(INK.mast, ...on(m, 0), .2); }
  }

  L.FABRIC_THEMES.chinese = { homes: HOMES, style, palette, surface, block, landmark, square, pier, quay, homestead, draw, decks, stalls, boat, shadow, palm: crown, /** Works at the end of a lane. */ site: { roof: R_.flush, material: M.oldtile } };
})();
