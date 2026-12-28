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
  // Roof coverings. Roof forms run along the part's own axis (`ROOFS`): a gable, a hip, a pyramid, a half hip, a gable
  // behind stepped parapets, a gable crossed by a second one to the street, and a single slope falling away from its house.
  // From `mudbrick` and from `flat` on they belong to themes (`L.FABRIC_THEMES`): a flat roof behind parapets and a barrel vault; and, tiled over a
  // heavy ridge, a plain gable, a hipped gable with upturned corners, the same with a second eave below it, a pointed roof, a single slope
  // and a tower of many eaves; and, in slate, a roof whose eaves draw in and corners sweep out, the same with a smaller one over its middle, a dome of
  // petals, a hall with rounded ends, a pointed cone, a star, a round platform behind battlements and a round of covered walk;
  // and, low and tiled, a single slope against a wall and a roof with a ridge, mitred where it meets the next range; a dome on a square base, and an open half-round theatre;
  // and a steep roof of shingle, boards or turf between gable boards that cross over its ridge, roofs stacked in steps, a tower of logs under a pointed roof, a hall whose long sides curve outward,
  // a stretch of a bank faced with logs, and a roof on posts.
  const MATERIALS = ['terracotta', 'ochre', 'brown', 'slate', 'blue', 'thatch', 'tile', 'mudbrick', 'clay', 'plaster', 'limewash', 'greybrick', 'greytile', 'oldtile', 'darktile', 'trimmed', 'greenglaze', 'goldglaze', 'blueglaze', 'whitestone', 'fieldstone', 'skyslate', 'seaslate', 'duskslate', 'mistslate', 'mossslate', 'honeyslate', 'rustslate', 'turf', 'sunred', 'sunorange', 'sunstraw', 'warmtile', 'worntile', 'marble', 'stucco', 'redtile', 'browntile', 'cutstone', 'roughstone', 'gilded', 'tarshingle', 'silvershingle', 'brownshingle', 'boards', 'blacktar', 'oakshingle', 'logs'];
  const M = Object.fromEntries(MATERIALS.map((name, i) => [name, i]));
  const ROOFS = ['gable', 'hip', 'pyramid', 'half-hip', 'stepped', 'cross', 'shed', 'flat', 'vault', 'flush', 'swept', 'tiered', 'pavilion', 'lean', 'pagoda', 'flared', 'crowned', 'petals', 'apse', 'cone', 'star', 'drum', 'ring', 'inward', 'pitched', 'rotunda', 'theatre', 'timber', 'stave', 'logtower', 'longhall', 'rampart', 'openhall'];
  const R_ = { gable: 0, hip: 1, pyramid: 2, half: 3, stepped: 4, cross: 5, shed: 6, flat: 7, vault: 8, flush: 9, swept: 10, tiered: 11, pavilion: 12, lean: 13, pagoda: 14, flared: 15, crowned: 16, petals: 17, apse: 18, cone: 19, star: 20, drum: 21, ring: 22, inward: 23, pitched: 24, rotunda: 25, theatre: 26, timber: 27, stave: 28, logtower: 29, longhall: 30, rampart: 31, openhall: 32 };
  // What encloses a yard: masonry, a paling fence, a hedge or, in a theme, a wall of mud brick or one under a coping of tiles, whitewashed, red or ochre, or one of pale stone. A theme's channel of light
  // along a street is kept among them and drawn by the theme.
  const FENCE = { wall: 0, pale: 1, hedge: 2, mud: 3, coped: 4, red: 5, ochre: 6, channel: 7, white: 8, /** A theme's row of columns along a street, drawn by the theme too. */ colonnade: 9, /** Woven twigs, and slanting rails: drawn by their theme. */ wattle: 10, rail: 11 };
  const YARD = { court: 0, garden: 1, open: 2, beds: 3, earth: 4, /** Warm packed earth, a theme's; and pale stone among grass. */ packed: 5, pale: 6, /** Pale gravel. */ sand: 7, /** Trodden earth, darker than the streets. */ trodden: 8 };
  const GROUND = { court: 0, garden: 1, green: 2, yard: 3, earth: 4, scrub: 5, spoil: 6, quarry: 7, packed: 8, /** A theme's courts and gardens, which lie over the yard about them. */ brick: 9, lawn: 10, pond: 11, pale: 12, /** A round house's own pavement. */ apron: 13, sand: 14, trodden: 15, /** The floors of its working yards, over the yard about them: mud, soot and gravel. */ mud: 16, soot: 17, gravel: 18 };
  // Small works at a terminal site: log stacks, cut stone and saw pits (rectangles), and charcoal clamps (discs).
  const WORK = { log: 0, stone: 1, sawpit: 2 };
  // Close-up detail (presentation geometry, each from its own stream): goods in working yards, a step before a door, a gate to a
  // yard, rocks and tufts in rough grass and a crane on a quay where boats are worked. Rectangles; a barrel's are its radius.
  const PROP = { crate: 0, barrel: 1, sacks: 2, woodpile: 3, barrow: 4, step: 5, gate: 6, rock: 7, tuft: 8, crane: 9,
    // Drawn by a theme: what stands in a court and on a flat roof, over a shop's front and in a workshop's yard. Round ones are their radius.
    court: 10, pool: 11, dome: 12, tiled: 13, awning: 14, canopy: 15, mat: 16, jars: 17, pergola: 18, kiln: 19, vat: 20, door: 21,
    // A room and a stair head on a roof, each followed by its earth (`mudbrick` and on): four kinds of either.
    upper: 24, hut: 28,
    // A slender tower, a round and a square tower with battlements, a wind catcher, a dovecote, and a pillared walk by its earth.
    minaret: 32, turret: 33, tower: 34, windcatch: 35, dovecote: 36, arcade: 40,
    // A stone terrace with the steps to it, a brick platform, pillars along a front (red or dark), a hanging sign, a paper lantern, an incense burner, and cloth on drying racks.
    terrace: 44, stair: 45, platform: 46, pillars: 47, posts: 48, sign: 49, lantern: 50, burner: 51, rack: 52,
    // A paper umbrella, a shelter of matting, a banner on its pole and a stone figure beside a gate.
    parasol: 53, matshed: 54, banner: 55, statue: 56,
    // A lamp of blue light, a slender round tower on a house, a cloth cut in points over a shop, a round sign, a small flag, a slab over a channel of light and a basin of light.
    lamp: 57, spire: 58, shade: 59, disc: 60, pennant: 61, slab: 62, basin: 63,
    // A slender white tower, a round of steps, a circle of runes and one of set stones, a flight of steps up a platform, a small swept roof on posts, and a pale post.
    whitespire: 64, dais: 65, runes: 66, circle: 67, flight: 68, kiosk: 69, post: 70,
    // A free column, a narrow tiled porch over a shop's front, rows of vines and a flower bed within a low hedge.
    pillar: 71, porch: 72, vines: 73, parterre: 74, altar: 75, figure: 76,
    // A legion's standard, large jars sunk in the ground, a wine press, a round threshing floor and the border of a square's paved middle.
    standard: 77, dolia: 78, press: 79, threshing: 80, border: 81, /** Steps of rough stone, square and round. */ ledge: 82, ring: 83, /** A stretch of a street of logs. */ logs: 84, /** A draw well in a frame of logs. */ draw: 85, /** Boards laid between two houses, beds of herbs; and a smith's hearth, a hide in its frame, a boat on its stocks, a ring of benches and a booth under striped sailcloth. */ walk: 86, herbs: 87, hearth: 88, hides: 89, hull: 90, benches: 91, booth: 92,
    // A floor of boards, a green mound, a round trodden yard, a standing stone, a well under a roof on posts, a post to fight against, a shed for boats, hay on a rack, and a bench round a tree.
    floor: 93, mound: 94, ringyard: 95, menhir: 96, wellhouse: 97, practice: 98, boatshed: 99, hayrack: 100, bench: 101, /** Carved heads over a gable. */ heads: 102 };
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
  L.FABRIC = { FN, FUNCTIONS, MATERIALS, ROOFS, FENCE, YARD, GROUND, WORK, PROP, LANDMARK_KINDS, WAY, WALL_CLEAR, LIGHT, VERSION: 1 };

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
  // In the rectangle's own axes and without allocating: plotting asks this millions of times.
  const segRect = (ax, ay, bx, by, R) => {
    const ux = R.ux, uy = R.uy, hu = R.hu, hv = R.hv, pu = (ax - R.cx) * ux + (ay - R.cy) * uy, pv = (ay - R.cy) * ux - (ax - R.cx) * uy, qu = (bx - R.cx) * ux + (by - R.cy) * uy, qv = (by - R.cy) * ux - (bx - R.cx) * uy;
    const du = qu - pu, dv = qv - pv;
    // Liang-Barsky against the box.
    let t0 = 0, t1 = 1, hit = true;
    if (Math.abs(du) < 1e-12) hit = Math.abs(pu) <= hu; else { const a = (-hu - pu) / du, b = (hu - pu) / du; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b)); }
    if (hit) { if (Math.abs(dv) < 1e-12) hit = Math.abs(pv) <= hv; else { const a = (-hv - pv) / dv, b = (hv - pv) / dv; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b)); } }
    if (hit && t0 <= t1) return 0;
    const pa = Math.max(0, Math.abs(pu) - hu), pb = Math.max(0, Math.abs(pv) - hv), qa = Math.max(0, Math.abs(qu) - hu), qb = Math.max(0, Math.abs(qv) - hv), l2 = du * du + dv * dv;
    let d = Math.min(pa * pa + pb * pb, qa * qa + qb * qb);
    for (let i = 0; i < 4; i++) { const cu = i === 0 || i === 3 ? -hu : hu, cv = i < 2 ? -hv : hv, t = l2 > 0 ? clamp(((cu - pu) * du + (cv - pv) * dv) / l2, 0, 1) : 0, x = pu + du * t - cu, y = pv + dv * t - cv; d = Math.min(d, x * x + y * y); }
    return Math.sqrt(d);
  };
  const inRect = (R, x, y, pad) => { const dx = x - R.cx, dy = y - R.cy; return Math.abs(dx * R.ux + dy * R.uy) <= R.hu + pad && Math.abs(-dx * R.uy + dy * R.ux) <= R.hv + pad; };
  // Convex outlines, corners in the order `corners` gives them (positive shoelace). A house whose side walls meet its
  // neighbours' is one of these rather than a rectangle.
  const outlineOf = (q) => { let cx = 0, cy = 0, r = 0; for (const p of q) { cx += p[0] / q.length; cy += p[1] / q.length; } for (const p of q) r = Math.max(r, Math.hypot(p[0] - cx, p[1] - cy)); return { q, cx, cy, r }; };
  const boxOf = (R) => outlineOf(corners(R));
  /** Whether two convex outlines overlap; touching within `eps` is not overlap. */
  const meets = (A, B, eps) => {
    if (Math.hypot(A.cx - B.cx, A.cy - B.cy) > A.r + B.r) return false;
    for (const q of [A.q, B.q]) for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l < 1e-6) continue;
      const nx = (b[1] - a[1]) / l, ny = (a[0] - b[0]) / l; let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const p of A.q) { const d = p[0] * nx + p[1] * ny; if (d < a0) a0 = d; if (d > a1) a1 = d; } for (const p of B.q) { const d = p[0] * nx + p[1] * ny; if (d < b0) b0 = d; if (d > b1) b1 = d; }
      if (a1 <= b0 + eps || b1 <= a0 + eps) return false; }
    return true;
  };
  /** Whether a point lies in a convex outline widened by `pad`. */
  const holds = (A, x, y, pad) => { if (Math.hypot(x - A.cx, y - A.cy) > A.r + pad) return false; const q = A.q; for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length], ex = b[0] - a[0], ey = b[1] - a[1]; if (ex * (y - a[1]) - ey * (x - a[0]) < -pad * Math.hypot(ex, ey)) return false; } return true; };
  const toSegment = (px, py, ax, ay, bx, by) => { const ex = bx - ax, ey = by - ay, t = clamp(((px - ax) * ex + (py - ay) * ey) / (ex * ex + ey * ey || 1), 0, 1); const x = px - ax - t * ex, y = py - ay - t * ey; return Math.sqrt(x * x + y * y); };
  /** How far along a ray from (x, y) in unit direction (dx, dy) it meets segment AB, or Infinity. */
  const rayTo = (x, y, dx, dy, ax, ay, bx, by) => { const ex = bx - ax, ey = by - ay, den = dx * ey - dy * ex; if (Math.abs(den) < 1e-9) return Infinity; const t = ((ax - x) * ey - (ay - y) * ex) / den, u = ((ax - x) * dy - (ay - y) * dx) / den; return t > -.3 && u >= -1e-6 && u <= 1 + 1e-6 ? Math.max(0, t) : Infinity; };
  /** Distance from segment AB to a convex outline (0 when they meet). */
  const segOutline = (ax, ay, bx, by, A) => { if (holds(A, ax, ay, 0) || holds(A, bx, by, 0)) return 0; const q = A.q, side = (p, r, t) => (r[0] - p[0]) * (t[1] - p[1]) - (r[1] - p[1]) * (t[0] - p[0]), a = [ax, ay], b = [bx, by]; let d = Infinity;
    for (let i = 0; i < q.length; i++) { const c = q[i], e = q[(i + 1) % q.length]; if (side(a, b, c) * side(a, b, e) < 0 && side(c, e, a) * side(c, e, b) < 0) return 0; d = Math.min(d, toSegment(c[0], c[1], ax, ay, bx, by), toSegment(ax, ay, c[0], c[1], e[0], e[1]), toSegment(bx, by, c[0], c[1], e[0], e[1])); } return d; };
  /** The part of convex outline A inside convex outline B (Sutherland-Hodgman); empty where they do not overlap. */
  const clipTo = (A, B) => { let out = A; for (let i = 0; i < B.length && out.length; i++) { const a = B[i], b = B[(i + 1) % B.length], s = (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]), next = [];
    for (let j = 0; j < out.length; j++) { const p = out[j], r = out[(j + 1) % out.length], sp = s(p), sr = s(r); if (sp >= 0) next.push(p); if (sp * sr < 0) { const t = sp / (sp - sr); next.push([p[0] + (r[0] - p[0]) * t, p[1] + (r[1] - p[1]) * t]); } } out = next; } return out; };
  /** A convex outline swept by (dx, dy): the ground its shadow covers together with itself, with the outline's own turn. */
  const swept = (q, dx, dy) => { const n = q.length, out = [], faces = (i) => { const a = q[i], b = q[(i + 1) % n]; return (b[1] - a[1]) * dx - (b[0] - a[0]) * dy > 0; }; let before = faces(n - 1);
    for (let i = 0; i < n; i++) { const p = q[i], next = faces(i), moved = [p[0] + dx, p[1] + dy]; if (before && next) out.push(moved); else if (before) out.push(moved, p); else if (next) out.push(p, moved); else out.push(p); before = next; } return out; };
  /** Metres a building's shadow falls, by its storeys. */
  const fall = (storeys) => (storeys * 3 + 2) * .27;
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
  /** Corner `s`, `t` (-1 to 1 along and across) of the quadrilateral of eight numbers at `o`. */
  const quadPoint = (Q, o, s, t) => { const a = (1 - s) * (1 - t) / 4, b = (1 + s) * (1 - t) / 4, c = (1 + s) * (1 + t) / 4, d = (1 - s) * (1 + t) / 4; return [Q[o] * a + Q[o + 2] * b + Q[o + 4] * c + Q[o + 6] * d, Q[o + 1] * a + Q[o + 3] * b + Q[o + 5] * c + Q[o + 7] * d]; };
  /** Where a roof's end narrows: its ridge's end (0 to 1), and from which height (1 the eaves, .5 a half hip, 0 a gable). */
  const roofEnd = (hu, hv, roof) => roof === R_.hip ? [Math.max(0, hu - hv) / hu, 1] : roof === R_.pyramid ? [0, 1] : roof === R_.half ? [Math.max(.2, 1 - hv * .5 / hu), .5] : [1, 0];
  /** The facets and lines of a roof over a part's true corners. `cuts` are gables that run into one of its slopes, as
   * [side, from, to, depth] in shares of the part: a wing behind, or a cross-gable to the street. `facet(ring, nx, ny)` takes each
   * facet with its outward normal, `line(a, b)` each ridge, hip and valley. */
  L.roofOver = function (Q, o, ux, uy, hu, hv, roof, cuts, facet, line) {
    const P = (s, t) => quadPoint(Q, o, s, t), vx = -uy, vy = ux;
    if (roof === R_.shed) { facet([P(-1, -1), P(1, -1), P(1, 1), P(-1, 1)], vx, vy); return; }
    const [r, h] = roofEnd(hu, hv, roof);
    for (const side of [-1, 1]) {
      const ring = [P(-1, side)];
      for (const c of cuts) if (c[0] === side) { const m = (c[1] + c[2]) / 2, tip = P(m, side * (1 - c[3])), a = P(c[1], side), b = P(c[2], side), e = P(m, side); ring.push(a, tip, b); facet([a, tip, e], -ux, -uy); facet([b, tip, e], ux, uy); if (line) { line(a, tip); line(tip, b); line(tip, e); } }
      ring.push(P(1, side)); if (h > 0 && h < 1) ring.push(P(1, side * h)); ring.push(P(r, 0)); if (r > 0) ring.push(P(-r, 0)); if (h > 0 && h < 1) ring.push(P(-1, side * h));
      facet(ring, vx * side, vy * side);
    }
    if (h > 0) for (const end of [-1, 1]) facet([P(end, -h), P(end, h), P(end * r, 0)], ux * end, uy * end);
    if (!line) return;
    if (r > 0) line(P(-r, 0), P(r, 0));
    if (h > 0) for (const end of [-1, 1]) for (const side of [-1, 1]) line(P(end * r, 0), P(end, side * h));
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
    const w = P.climate === 'hot' ? [6, 1.6, .5, .1, .05, .15, 1.6] : P.climate === 'cold' ? [.5, .15, 2.4, 4, 1.2, 1.6, .7] : [4, 1, 2.3, .75, .3, .6, 2.5];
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
    if (P.prosperity >= 3) { k(M.thatch, .2); k(M.slate, 1.4); k(M.blue, 1.4); } else if (P.prosperity === 2) { k(M.thatch, .45); k(M.slate, 1.2); } else if (P.prosperity === 1) { k(M.thatch, 1.4); k(M.brown, 1.3); k(M.blue, .5); } else { k(M.thatch, 4.5); k(M.brown, 2.2); k(M.terracotta, .6); k(M.tile, .55); k(M.slate, .3); k(M.blue, .15); k(M.ochre, .4); }
    if (hood.extramural) { k(M.thatch, 2.4); k(M.brown, 1.6); k(M.blue, .25); k(M.slate, .5); }
    // A local yard or quarry favours one covering in each neighbourhood.
    k(pick(rnd, w), 1.5);
    return w;
  }

  // A part is its rectangle and its true corners (`q`, in the rectangle's own order), which differ where a side wall runs
  // askew to meet a neighbour. `keep` holds the ridge to the rectangle's own axis; `joined` marks a wing whose roof runs into
  // the slope of its building's first part.
  const putPart = (out, R, roof, material, storeys, building, keep, q, joined) => { const A = keep && roof !== R_.hip ? R : along(R), c = q || corners(R), turn = A === R ? 0 : 1; out.parts.push(A.cx, A.cy, A.ux, A.uy, A.hu, A.hv); for (let i = 0; i < 4; i++) out.quads.push(...c[(i + turn) % 4]); out.meta.push(A.hu - A.hv < .6 && roof === R_.hip ? R_.pyramid : roof, material, storeys, +joined || 0); out.owner = out.owner || []; out.owner.push(building); };

  /** Themes by name: how a City builds where its author chose something other than today's European look (`fabric-desert.js`). A theme
   * gives each neighbourhood's `style` and `palette`, builds a `block` on the plots and functions laid out here, and draws what is its own
   * (`draw`, `palm`). Without one nothing here differs. The kit is what a theme builds with. */
  L.FABRIC_THEMES = {};
  // What themes share: a four-sided plot in shares of its own sides, and a block's plots run on to one another.
  /** Point (u, v) of a four-sided plot: along its street front from 0 to 1, and in from the street from 0 to 1. */
  const at = (q, u, v) => { const a = (1 - u) * (1 - v), b = u * (1 - v), c = u * v, d = (1 - u) * v; return [q[0][0] * a + q[1][0] * b + q[2][0] * c + q[3][0] * d, q[0][1] * a + q[1][1] * b + q[2][1] * c + q[3][1] * d]; };
  const sub = (q, u0, v0, u1, v1) => [at(q, u0, v0), at(q, u1, v0), at(q, u1, v1), at(q, u0, v1)];
  const far = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const sizeOf = (q) => [(far(q[0], q[1]) + far(q[3], q[2])) / 2, (far(q[0], q[3]) + far(q[1], q[2])) / 2];
  const convex = (q) => q.every((a, i) => { const b = q[(i + 1) % 4], c = q[(i + 2) % 4]; return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > 1e-3; });

  /** A theme's lots on one block: each plot as a four-sided figure `q`, its side and back walls run on until they meet the neighbours or the
   * building line. Some stay `empty`, and one that is `loose` keeps a way beside it. `yard` is the ground a lot lies on. */
  const lotsOf = ({ B, s, rnd, plots, passing, out, surplus, left }, yard) => {
    const hood = B.hood, lots = [];
    for (const P of plots) {
      left[hood]--;
      const open = P.fn === FN.residential && !P.corner && P.cls < 3 && surplus[hood] > 0 && rnd() < surplus[hood] / Math.max(1, left[hood] + 1) * .3; if (open) surplus[hood]--;
      out.parcels.push(P.R.cx, P.R.cy, P.ux, P.uy, P.R.hu, P.R.hv); out.yard.push(yard);
      const lot = { P, id: out.parcels.length / 6 - 1, q: corners(P.R), empty: open || P.fn === FN.residential && !P.corner && rnd() < s.vacant, loose: P.fn !== FN.shop && P.fn !== FN.inn && rnd() < s.loose, parts: [] };
      if (lot.loose && P.w > 9) { const g = Math.min(.24, (1.6 + rnd() * 2.6) / P.w); lot.q = rnd() < .5 ? sub(lot.q, g, 0, 1, 1) : sub(lot.q, 0, 0, 1 - g, 1); }
      lot.foot = outlineOf(lot.q); lots.push(lot);
    }
    if (!B.ribbon) {
      const r = B.ring, n = r.length, margin = (k) => (B.setback[k] || 0) + .25;
      const lines = r.map((a, k) => { const b = r[(k + 1) % n], l = far(a, b) || 1, nx = -(b[1] - a[1]) / l * (margin(k) + .02), ny = (b[0] - a[0]) / l * (margin(k) + .02); return [a[0] + nx, a[1] + ny, b[0] + nx, b[1] + ny]; });
      const stands = (A, own) => {
        for (const p of A.q) if (!pip(r, p[0], p[1])) return false;
        for (let k = 0; k < n; k++) { const a = r[k], b = r[(k + 1) % n]; if (toSegment(A.cx, A.cy, a[0], a[1], b[0], b[1]) < A.r + margin(k) && segOutline(a[0], a[1], b[0], b[1], A) < margin(k)) return false; }
        for (const w of passing) if (segOutline(w[0], w[1], w[2], w[3], A) < WAY[w[4]] / 2) return false;
        return !lots.some((o) => o !== own && meets(o.foot, A, .03));
      };
      for (const lot of lots) {
        const P = lot.P, most = lot.loose ? 0 : Math.min(13, 5 + P.w * .6);
        for (const [i, j, dx, dy, reach] of [[0, 3, -P.ux, -P.uy, most], [1, 2, P.ux, P.uy, most], [3, 2, P.nx, P.ny, lot.empty ? 0 : 10]]) {
          if (!reach) continue;
          const a = lot.q[i], b = lot.q[j], len = far(a, b), RAYS = 5, hit = [];
          for (let k = 0; k < RAYS; k++) { const f = (k + .1) / (RAYS - .8), x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f; let t = Infinity;
            for (const o of lots) if (o !== lot && far([x, y], [o.foot.cx, o.foot.cy]) < o.foot.r + reach + 2) for (let e = 0; e < 4; e++) { const c = o.q[e], d = o.q[(e + 1) % 4]; t = Math.min(t, rayTo(x, y, dx, dy, c[0], c[1], d[0], d[1])); }
            for (let e = 0; e < n; e++) if (e !== P.edge) t = Math.min(t, rayTo(x, y, dx, dy, ...lines[e]));
            hit.push(t); }
          if (Math.min(...hit) > reach) continue;
          const skew = len * .5; let f = Math.min(hit[0], reach * 1.25), g = Math.min(hit[RAYS - 1], reach * 1.25); f = Math.min(f, g + skew); g = Math.min(g, f + skew);
          let over = 0; for (let k = 0; k < RAYS; k++) over = Math.max(over, f + (g - f) * k / (RAYS - 1) - hit[k]);
          f = Math.max(0, f - over - .03); g = Math.max(0, g - over - .03); if (f + g < .25) continue;
          for (const part of [1, .85, .65, .45, .25]) { const q = lot.q.slice(); q[i] = [a[0] + dx * f * part, a[1] + dy * f * part]; q[j] = [b[0] + dx * g * part, b[1] + dy * g * part]; const A = outlineOf(q); if (convex(q) && stands(A, lot)) { lot.q = q; lot.foot = A; break; } }
        }
      }
    }
    return lots;
  };
  /** A plot in metres: x along its street front, y in from the street. */
  const frame = (q) => { const [W, D] = sizeOf(q); return { q, W, D, box: (x0, y0, x1, y1) => sub(q, x0 / W, y0 / D, x1 / W, y1 / D), to: (x, y) => at(q, x / W, y / D) }; };
  /** The same ground with another of its sides first: a roof's first side is its front. */
  const facing = (q, k) => [0, 1, 2, 3].map((i) => q[(i + k) % 4]);
  /** A rectangle about point (x, y) of a plot, square to its front: half sizes in metres. */
  const about = (f, x, y, hu, hv) => { const p = f.to(x, y), d = dirOf(f.q[0], f.q[1]); return rect(p[0], p[1], d[0], d[1], hu, hv ?? hu); };
  /** An uneven ring about a point, for water and for trodden or planted ground. */
  const uneven = (rnd, x, y, d, rx, ry, rough) => { const ring = [], p = rnd() * 6.283, r = rnd() * 6.283, many = 16; for (let n = 0; n < many; n++) { const a = n * 6.283 / many, f = 1 + rough * Math.sin(2 * a + p) + rough * .7 * Math.sin(3 * a + r), u = Math.cos(a) * rx * f, v = Math.sin(a) * ry * f; ring.push([x + d[0] * u - d[1] * v, y + d[1] * u + d[0] * v]); } return ring; };
  const dirOf = (a, b) => { const l = far(a, b) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  /** The plot a large building stands on: its precinct drawn in from every way along it, its first side toward the greatest way or else the City's middle. */
  function precinct(ring, ways, middle) {
    const n = ring.length; let front = 0, most = -Infinity;
    const back = ring.map((a, k) => { const b = ring[(k + 1) % n], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; let by = 1.4, call = middle ? -far(m, middle) / 1e4 : 0;
      for (const w of ways) { const half = WAY[w[4]] / 2, off = Math.min(toSegment(w[0], w[1], a[0], a[1], b[0], b[1]), toSegment(w[2], w[3], a[0], a[1], b[0], b[1]), toSegment(m[0], m[1], w[0], w[1], w[2], w[3])); if (off < half + .6) by = Math.max(by, half + .6 - off); if (off < 4 && w[4] < 4) call = Math.max(call, w[4]); }
      if (call > most) { most = call; front = k; } return by; });
    const inner = n === 4 ? L.fabricInset(ring, back) : null; if (inner && inner.length === 4 && convex(inner)) return [0, 1, 2, 3].map((i) => inner[(front + i) % 4]);
    // On ground of another shape, the largest rectangle along that side which stands clear of its edges.
    const a = ring[front], b = ring[(front + 1) % n], d = dirOf(a, b); let cx = 0, cy = 0; for (const p of ring) { cx += p[0] / n; cy += p[1] / n; }
    for (let f = 1; f > .2; f *= .92) { const size = Math.sqrt(Math.abs(area(ring))) * .5 * f, R = rect(cx, cy, d[0], d[1], size * 1.1, size * .9), A = boxOf(R); if (A.q.every((p) => pip(ring, p[0], p[1])) && ring.every((p, k) => segOutline(p[0], p[1], ring[(k + 1) % n][0], ring[(k + 1) % n][1], A) > back[k])) return A.q; }
    return null;
  }
  /** A public square's own ground: `spot(u, v)` in its frame, `free` for what may stand on it (clear of its edges, of what is `held` already and of the mouths of the
   * streets that come in), and `site` for a hall of a given size near the side with the fewest streets, 6 m clear of every edge. `box` is its extent about its middle. */
  function plaza({ ring, c, ux, uy, box, ways }) {
    const [u0, u1, v0, v1] = box, U = u1 - u0, held = [], spot = (u, v) => [c[0] + ux * u - uy * v, c[1] + uy * u + ux * v];
    const clearOfEdge = (A, pad) => A.q.every((p) => pip(ring, p[0], p[1])) && ring.every((p, i) => { const r = ring[(i + 1) % ring.length]; return segOutline(p[0], p[1], r[0], r[1], A) >= pad; });
    const mouths = ways.flatMap((w) => [[w[0], w[1]], [w[2], w[3]]].map((p) => [p, w[4]])).filter(([p, cls]) => cls < 4 && ring.some((a, i) => { const b = ring[(i + 1) % ring.length]; return toSegment(p[0], p[1], a[0], a[1], b[0], b[1]) < 1.5; }));
    const site = (long, deep, sides) => { let best = Infinity, found = null;
      for (const side of sides) for (const shift of [0, -.5, .5, -1, 1]) { const u = (u0 + u1) / 2 + shift * Math.max(0, (U - long) / 2 - 7), v = side > 0 ? v1 - 7 - deep / 2 : v0 + 7 + deep / 2, p = spot(u, v), R = rect(p[0], p[1], ux * side, uy * side, long / 2, deep / 2), A = boxOf(R); if (!clearOfEdge(A, 6)) continue;
        let score = Math.abs(shift); for (const [m, cls] of mouths) if (holds(A, m[0], m[1], 10)) score += cls * 2; if (score < best) { best = score; found = { A, side }; } }
      return found; };
    const free = (A, pad) => clearOfEdge(A, pad) && !held.some((o) => meets(o, A, 0)) && !mouths.some(([m, cls]) => holds(A, m[0], m[1], WAY[cls] / 2 + 1.5));
    return { spot, held, site, free };
  }
  /** A higher roof darkens a lower one beside it, on the side away from the light. */
  function shades(out, all) {
    for (const T of all) if (T.storeys > 1) for (const O of all) { if (T.storeys <= O.storeys) continue; const h = (T.storeys - O.storeys) * 3 * .3; if (far([T.R.cx, T.R.cy], [O.R.cx, O.R.cy]) > T.shape.r + O.shape.r + h) continue;
      const shade = clipTo(swept(T.q, -LIGHT[0] * h, -LIGHT[1] * h), O.q); if (shade.length < 3 || Math.abs(area(shade)) < .5) continue; for (const p of shade) out.casts.push(p[0], p[1]); out.castAt.push(out.casts.length); }
  }
  /** Draws a fitting that themes share (cloth over a shop or a yard, a kiln, a dye vat, a mat, jars, a door), where `kind` is one of them. */
  const fitting = (kind, i, B, k, sink, { INK, DETAIL, hashOf, quad }) => {
    const [x, y, ux, uy, hu, hv] = B, close = k >= DETAIL.props, h = hashOf(i, 21);
    if (kind === PROP.awning || kind === PROP.canopy) { if (k < .8) return true; const hue = Math.min(4, (hashOf(i, 23) * 5.6) | 0); if (kind === PROP.canopy) { const q = swept(corners(rect(...B)), -LIGHT[0] * .5, -LIGHT[1] * .5); sink.move(INK['cloth-shade'], q[0][0], q[0][1]); for (let n = 1; n < q.length; n++) sink.line(q[n][0], q[n][1]); sink.close(); }
      quad(INK['cloth-' + hue], B, 0); if (close) for (let t = -hu + .5; t < hu - .2; t += h < .35 ? .55 : 1.1) sink.seg(INK['cloth-fold'], x + ux * t + uy * hv, y + uy * t - ux * hv, x + ux * t - uy * hv, y + uy * t + ux * hv); return true; }
    if (kind === PROP.kiln) { sink.dot(INK['dome-shade'], x - LIGHT[0] * hu * .5, y - LIGHT[1] * hu * .5, hu); sink.dot(INK.kiln, x, y, hu); sink.dot(INK['dome-1'], x + LIGHT[0] * hu * .25, y + LIGHT[1] * hu * .25, hu * .45); sink.dot(INK['kiln-mouth'], x - LIGHT[0] * hu * .3, y - LIGHT[1] * hu * .3, hu * .24); return true; }
    if (kind === PROP.vat) { quad(INK['vat-rim'], B, 0); sink.dot(INK['vat-' + ((hashOf(i, 25) * 4) | 0)], x, y, hu * (.62 + h * .1)); return true; }
    if (kind === PROP.mat) { if (close) quad(INK['mat-' + ((h * 3) | 0)], B, 0); return true; }
    if (kind === PROP.jars) { if (close) for (let n = 0; n < 3; n++) { const t = (n - 1) * hu * .8; sink.dot(INK.jar, x + ux * t - uy * (n % 2) * .3, y + uy * t + ux * (n % 2) * .3, .3); } return true; }
    if (kind === PROP.door) { if (close) quad(INK.door, B, 0); return true; }
    return false;
  };
  L.FABRIC_KIT = { FN, M, R_, FENCE, YARD, GROUND, PROP, WAY, LIGHT, clamp, area, pip, pick, seedOf, rect, corners, segRect, outlineOf, boxOf, meets, holds, toSegment, rayTo, segOutline, clipTo, swept, at, sub, far, sizeOf, convex, dirOf, frame, facing, about, uneven, lotsOf, precinct, plaza, shades, fitting };

  // ---------------------------------------------------------------- generation
  /** Building fabric for one accepted structure. `input` is the neutral form both the
   * standalone Lab and Saga's production adapter build (see README). Yields between
   * small batches of blocks; the result holds compact typed arrays. */
  L.fabricSteps = function* (input, progress) {
    const P = Object.assign({ density: 1, prosperity: 1, wealth: 1, age: 1, pressure: 1, climate: 'temperate' }, input.profile || {});
    const seed = input.seed >>> 0, hoods = input.hoods, blocks = input.blocks, nh = hoods.length;
    const theme = input.theme ? L.FABRIC_THEMES[input.theme] : null; if (input.theme && !theme) throw new Error('Unknown City theme: ' + input.theme);
    const out = { parts: [], meta: [], buildings: [], parcels: [], yard: [], grounds: [], groundKind: [], trees: [], stalls: [], stallColour: [], carts: [], wells: [], props: [], propKind: [], landmarks: [], landmarkKind: [], landmarkOf: [], quads: [], fences: [], fenceKind: [], casts: [], castAt: [0] };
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
      const Ph = { ...P, prosperity: facts[h].prosperity, city: P.prosperity }, rnd = L.rng(seedOf(seed, h, nh, 11)), s = (theme ? theme.style : styleOf)(facts[h], Ph, rnd), target = hoods[h].target;
      // A neighbourhood's character bounds its plots; within that, statistics set their width.
      range.push([Math.max(4.1, s.w * .45), Math.min(36, s.w * 3.4)]); s.base = s.w;
      if (target > 0 && frontage[h] > 0) s.w = clamp(.62 * frontage[h] / target / (1 + s.wide * .8), range[h][0], range[h][1]);
      styles.push(s); palettes.push((theme ? theme.palette : paletteOf)(facts[h], Ph, L.rng(seedOf(seed, h, nh, 13))));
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
          let w = baseW * (1 + (rnd() * 2 - 1) * (s.regular ? (P.regular ? .12 : .26) : s.jitter));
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
          list.push({ R: placed.R, ax: ox + ux * t, ay: oy + uy * t, ux, uy, nx, ny, w: placed.w, d: placed.d, block: q, hood: B.hood, edge: k, cls: B.front[k], quay, prev: last, next: -1, fn: FN.residential, absorbed: false, centr: B.centr, corner: t < 1 || t + placed.w > len - 1, t, left: len - t - placed.w });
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
    const addPart = (...part) => putPart(out, ...part);
    const building = (fn, hood, parcel, form) => { out.buildings.push({ fn, hood, parcel, first: out.parts.length / 6, count: 0, form }); return out.buildings.length - 1; };
    const finish = (b) => { out.buildings[b].count = out.parts.length / 6 - out.buildings[b].first; };
    const tree = (x, y, r, tone) => out.trees.push(x, y, r, tone);
    const sub = (X, u0, v0, w, d) => { const R = fromFront(X.ax + X.ux * u0 + X.nx * v0, X.ay + X.uy * u0 + X.ny * v0, X.ux, X.uy, X.nx, X.ny, w, d); return R; };
    let mainBuildings = 0;
    // Plots the statistics widened hold larger, deeper and taller buildings; plots they narrowed hold smaller ones.
    if (!theme) for (const s of styles) { const grow = clamp(s.w / s.base, .6, 2.6); s.bdepth *= clamp(Math.sqrt(grow), .78, 1.55); s.wing = clamp(s.wing + Math.max(0, grow - 1) * .35, 0, .8); s.court = clamp(s.court + Math.max(0, grow - 1.3) * .15, 0, .6); s.storeys = Math.min(4.5, s.storeys + Math.max(0, grow - 1) * .8); if (P.density === 2) s.attached = Math.max(s.attached, .9); }
    // Accepted buildings the street frontage cannot hold stand behind it: rear houses in deep yards, as many as are missing.
    // Plots beyond the accepted count stay open: gardens and yards rather than a building on every plot.
    const presentationYard = [], presentationGround = [], hiddenTrees = [];
    const deficit = new Float64Array(nh), surplus = new Float64Array(nh), left = new Float64Array(nh), after = new Float64Array(nh);
    for (const X of parcels) if (!X.absorbed) { left[X.hood]++; after[X.hood]++; }
    for (let h = 0; h < nh; h++) { const t = hoods[h].target || 0, built = left[h] * (1 - styles[h].vacant); deficit[h] = Math.max(0, t - built); surplus[h] = t > 0 ? Math.min(Math.max(0, built - t), .2 * left[h]) : 0; }
    for (let q = 0; q < prepared.length; q++) {
      if (q % 6 === 0) { report(3, q / 6); yield; }
      const B = prepared[q]; if (B.hood < 0) continue;
      const s = styles[B.hood], pal = palettes[B.hood], rnd = L.rng(seedOf(seed, B.c[0], B.c[1], 2)), list = local[q];
      if (theme) {
        const box = B.ribbon ? null : ringBox(B.ring), passing = B.ribbon ? [] : [...near(waysAt, { cx: (box[0] + box[2]) / 2, cy: (box[1] + box[3]) / 2, r: Math.hypot(box[2] - box[0], box[3] - box[1]) / 2 + 8 })].map((i) => ways[i]);
        mainBuildings += theme.block({ B, s, pal, rnd, seed, plots: list.map((p) => parcels[p]).filter((X) => !X.absorbed), passing, out, building, finish, addPart, prop, tree, deficit, surplus, left, after, extramural: facts[B.hood].extramural, role: hoods[B.hood].role });
        continue;
      }
      // One builder's covering per block, mixed with the neighbourhood's.
      const blockMat = pick(rnd, pal), mat = () => (rnd() < .5 ? blockMat : pick(rnd, pal));
      const treeStart = out.trees.length / 4, yardStart = out.yard.length, groundStart = out.groundKind.length;
      const core = !B.ribbon && !facts[B.hood].extramural && !['suburb','temple','civic','citadel','garrison'].includes(hoods[B.hood].role) && ['organic','infill','planned','waterfront'].includes(hoods[B.hood].character);
      // Ground in the town's middle is worked and paved; further out more of it stays green.
      const urbanity = core ? clamp(.45 + P.density * .17 + P.age * .025 + P.pressure * .025 - s.wealth * .035, .3, .94) * clamp(.35 + B.centr * 1.3, .35, 1) : 0;
      const outer = !core || B.centr < .22;
      const finishSurface = () => {
        for (let i = yardStart; i < out.yard.length; i++) presentationYard[i] = urbanity && hashOf(seedOf(seed, out.parcels[i*6], out.parcels[i*6+1], 771), 771) < urbanity * (openPlot.has(i) ? .35 : .85) && [YARD.garden,YARD.beds].includes(out.yard[i]) ? (s.wealth > 1 ? YARD.court : YARD.earth) : out.yard[i];
        for (let i = groundStart; i < out.groundKind.length; i++) presentationGround[i] = urbanity > .4 && hashOf(seedOf(seed, B.c[0], B.c[1], 775), 775) < urbanity && [GROUND.garden,GROUND.scrub].includes(out.groundKind[i]) ? (s.wealth > 1 ? GROUND.court : GROUND.earth) : out.groundKind[i];
        for (let i = treeStart; i < out.trees.length / 4; i++) hiddenTrees[i] = urbanity && !keptTrees.has(i) && hashOf(seedOf(seed, out.trees[i*4], out.trees[i*4+1], 773), 773) < urbanity * .8 ? 1 : 0;
      };
      // Everything solid on this block, as convex outlines, and the plots nothing stands on.
      const openPlot = new Set(), keptTrees = new Set(), solids = [], clearOf = (A, eps) => !solids.some((o) => meets(o, A, eps));
      const spot = (X, u, v) => [X.ax + X.ux * u + X.nx * v, X.ay + X.uy * u + X.ny * v];
      // One enclosure serves both sides of it: none is raised along another that already stands there.
      const fenceStart = out.fences.length, beside = (x, y) => { const A = out.fences; for (let i = fenceStart; i < A.length; i += 4) if (toSegment(x, y, A[i], A[i + 1], A[i + 2], A[i + 3]) < 1.7) return true; return false; };
      const fence = (kind, a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > .6 && !(l > 3 && [.2, .5, .8].every((t) => beside(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)))) { out.fences.push(a[0], a[1], b[0], b[1]); out.fenceKind.push(kind); } };
      // How this block encloses its yards: masonry where the ground is dear, hedges among gardens, palings elsewhere.
      const enclosure = (garden) => { const h = rnd(); if (garden && h < (outer ? .45 : .2)) return FENCE.hedge; return h < (outer ? .55 + s.wealth * .08 : .85) && (s.wealth > 0 && !outer || s.wealth > 1) ? FENCE.wall : FENCE.pale; };

      // -- 3a. Each plot's house: its place on the plot, its height, covering and roof.
      const houses = [], rows = new Map();
      for (const p of list) {
        const X = parcels[p]; if (X.absorbed) continue;
        left[X.hood]--;
        const storeys = clamp(Math.round(s.storeys + X.centr * 1.2 + (rnd() - .5) * 2 - (X.fn === FN.workshop ? .6 : 0)), 1, 5);
        const open = X.fn === FN.residential && !X.corner && X.cls < 3 && surplus[X.hood] > 0 && rnd() < surplus[X.hood] / Math.max(1, left[X.hood] + 1) * 1.6;
        if (open) surplus[X.hood]--;
        // Houses along a ribbon and in the outer quarters keep a garden behind them more often than town plots do.
        const garden = open || rnd() < (X.ribbon ? Math.max(.7, s.garden) : outer ? Math.max(.6, s.garden) : s.garden), yard = garden ? (rnd() < s.lawn ? YARD.garden : YARD.beds) : (rnd() < s.paved ? YARD.court : YARD.earth);
        out.parcels.push(X.R.cx, X.R.cy, X.ux, X.uy, X.R.hu, X.R.hv); out.yard.push(yard);
        // In the outer quarters some rows stand back behind front gardens. A ragged street front besides: each house stands a
        // little in or out of its neighbours' line.
        if (!rows.has(X.edge)) rows.set(X.edge, outer && !X.quay && X.cls < 3 && rnd() < .4 ? 1.4 + rnd() * 2.6 : 0);
        const w = X.w, d = X.d, front = Math.min(s.front * (.6 + rnd() * .8) + rows.get(X.edge) + rnd() * s.rag, Math.max(0, d - 6));
        const H = { X, id: out.parcels.length / 6 - 1, w, d, front, garden, yard, storeys, lf: 0, lb: 0, rf: 0, rb: 0 };
        if (open || X.fn === FN.residential && rnd() < s.vacant && !X.corner) { H.vacant = true; openPlot.add(H.id); houses.push(H); continue; }
        const attached = X.fn === FN.warehouse || X.fn === FN.inn || X.fn === FN.civic || rnd() < (outer ? s.attached * .66 : s.attached);
        // The passage beside a detached house never takes the width a house needs: a narrow plot is built from side to side.
        const gap = attached ? 0 : Math.max(0, Math.min(w - 3.4, outer ? Math.min(w * .42, 1.6 + rnd() * 3.6) : Math.min(w * .32, 1.4 + rnd() * 2.4))), shift = attached ? 0 : (rnd() < .5 ? 0 : gap);
        const bw = w - gap;
        let bd = Math.min(s.bdepth * (.78 + rnd() * .46), d - front - 1.2);
        if (outer && X.fn === FN.residential) bd = Math.min(bd, Math.max(5.4, (d - front) * (.48 + rnd() * .24)));
        if (X.fn === FN.warehouse) bd = Math.min(d - front - .8, 11 + rnd() * 6);
        if (bd < 4) bd = d - front;
        if (bd < 3.2 || bw < 3) { H.vacant = true; H.bare = true; houses.push(H); continue; }
        let m = mat();
        if (X.fn === FN.warehouse) m = rnd() < .6 ? M.brown : M.slate;
        else if (X.fn === FN.civic) m = rnd() < .5 ? M.blue : M.tile;
        else if (X.fn === FN.religious) m = rnd() < .6 ? M.blue : M.slate;
        else if (X.fn === FN.military) m = M.slate;
        else if (X.fn === FN.inn) m = rnd() < .5 ? M.tile : M.terracotta;
        // On the quay: stores, net lofts and boathouses, roofed in timber or slate, their ridges along the water.
        const waterside = X.quay && (X.fn === FN.residential || X.fn === FN.shop || X.fn === FN.workshop) && rnd() < .65;
        if (waterside) { m = [M.brown, M.brown, M.slate, M.tile][(rnd() * 4) | 0]; bd = Math.min(d - front - .8, Math.max(bd, 9 + rnd() * 5)); }
        const st = X.fn === FN.warehouse ? Math.max(2, storeys) : storeys;
        const along_ = bw >= bd || (waterside || rnd() < s.eaves) && bd < bw * 2.2;
        // The roof: hips and half hips, a cross-gable over a broad front, stepped parapets on better gables to the street.
        let roof = R_.gable; const h = rnd(), g = rnd();
        if (X.fn === FN.warehouse) roof = h < .15 ? R_.hip : h < .4 ? R_.half : h < .6 && !along_ ? R_.stepped : R_.gable;
        else if (X.fn === FN.civic) roof = h < .7 ? R_.hip : R_.cross;
        else if (X.fn === FN.military || waterside) roof = h < .3 ? R_.half : R_.gable;
        else if (h < s.hip) roof = g < (m === M.thatch ? .85 : .5) ? R_.half : R_.hip;
        else if (m === M.thatch) roof = g < .5 ? R_.half : R_.gable;
        else if (along_ && bw >= 7.5 && st >= 2 && g < (X.fn === FN.inn ? .7 : .4)) roof = R_.cross;
        else if (st >= 2 && s.wealth > 0 && !outer && g > .74 - s.wealth * .05 - (along_ ? -.14 : 0)) roof = R_.stepped;
        else if (g > .5 && g < .64) roof = R_.half;
        const courtyard = bw >= 13 && d - front >= 17 && (X.fn === FN.inn || X.fn === FN.civic || rnd() < s.court), chapel = X.fn === FN.religious && bw >= 6;
        Object.assign(H, { attached, gap, shift, bw, bd, m, st, along: along_, roof, courtyard, chapel, range: courtyard ? 5 + rnd() * 2 : bd, deep: courtyard ? Math.min(d - front - 1, 14 + rnd() * 8) : bd });
        houses.push(H);
      }

      // -- 3b. Closed rows: a house built against its neighbours widens until its side walls meet the next house, or the building
      // line at a corner, wherever that is near. Walls may run askew, so a row turns with a crooked street. A gap too wide to
      // close stays a yard behind a wall. Nothing leaves the block's own ground, and the number of houses is unchanged.
      const range = (H) => { const X = H.X, a = H.shift, b = H.shift + H.bw; return [spot(X, a - H.lf, H.front), spot(X, b + H.rf, H.front), spot(X, b + H.rb, H.front + H.range), spot(X, a - H.lb, H.front + H.range)]; };
      const standing = houses.filter((H) => !H.vacant && !H.chapel);
      for (const H of standing) { H.foot = outlineOf(range(H)); H.rest = H.courtyard ? boxOf(sub(H.X, H.shift, H.front + H.range, H.bw, H.deep - H.range)) : null; }
      for (const H of houses) if (H.chapel) H.foot = boxOf(sub(H.X, H.shift, H.front, H.bw, Math.min(H.d - H.front - 1, 20)));
      // A house on a corner turns it: a range behind it along the other street, which would otherwise pass a bare yard.
      const firsts = new Map(), lasts = new Map(); if (!B.ribbon) for (const H of houses) { const e = H.X.edge; if (!firsts.has(e) || firsts.get(e).X.t > H.X.t) firsts.set(e, H); if (!lasts.has(e) || lasts.get(e).X.left > H.X.left) lasts.set(e, H); }
      if (!B.ribbon) for (const H of standing) { const X = H.X, n = B.ring.length, room = H.d - .3 - H.front - H.bd; if (H.courtyard || !(X.t >= 0) || room < 3.2 || deficit[X.hood] > 0 && room >= 7.5 || X.fn === FN.warehouse) continue;
        const start = firsts.get(X.edge) === H && X.t < 11 && B.front[(X.edge + n - 1) % n] > 0, end = lasts.get(X.edge) === H && X.left < 11 && B.front[(X.edge + 1) % n] > 0; if (!start && !end || rnd() > (outer ? .5 : .95)) continue;
        const side = start && end ? (rnd() < .5 ? -1 : 1) : start ? -1 : 1, bw = Math.min(H.bw, clamp(H.bw * (.42 + rnd() * .16), 4.2, 7));
        H.flank = { X, side, shift: side < 0 ? H.shift : H.shift + H.bw - bw, bw, front: H.front + H.bd, range: Math.min(room, 15), lf: 0, lb: 0, rf: 0, rb: 0 }; H.flank.foot = outlineOf(range(H.flank)); }
      const built_ = houses.filter((H) => H.foot); for (const H of standing) if (H.flank) built_.push(H.flank); let stands = () => false;
      if (!B.ribbon) {
        const r = B.ring, n = r.length, margin = (k) => (B.setback[k] || 0) + .25, box = ringBox(r);
        const passing = [...near(waysAt, { cx: (box[0] + box[2]) / 2, cy: (box[1] + box[3]) / 2, r: Math.hypot(box[2] - box[0], box[3] - box[1]) / 2 + 8 })].map((i) => ways[i]);
        // The building line of every side: the side itself drawn in by its setback.
        const lines = r.map((a, k) => { const b = r[(k + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / l * (margin(k) + .02), ny = (b[0] - a[0]) / l * (margin(k) + .02); return [a[0] + nx, a[1] + ny, b[0] + nx, b[1] + ny]; });
        stands = (A, own) => {
          for (const p of A.q) if (!pip(r, p[0], p[1])) return false;
          for (let k = 0; k < n; k++) { const a = r[k], b = r[(k + 1) % n]; if (toSegment(A.cx, A.cy, a[0], a[1], b[0], b[1]) < A.r + margin(k) && segOutline(a[0], a[1], b[0], b[1], A) < margin(k)) return false; }
          for (const w of passing) if (segOutline(w[0], w[1], w[2], w[3], A) < WAY[w[4]] / 2) return false;
          for (const O of built_) if (O !== own && (meets(O.foot, A, .04) || O.rest && meets(O.rest, A, .04))) return false;
          return true;
        };
        for (const N of standing) for (const H of N.flank ? [N, N.flank] : [N]) { if (!N.attached && H === N && !N.flank) continue;
          const X = H.X, most = outer ? Math.min(9, 3 + H.bw * .6) : Math.min(12, 4.5 + H.bw * .8), RAYS = 5;
          for (const side of H !== N ? [H.side] : N.attached ? [-1, 1] : [N.flank.side]) {
            const reach = [];
            for (let i = 0; i < RAYS; i++) { const o = spot(X, side < 0 ? H.shift : H.shift + H.bw, H.front + .06 + (H.range - .12) * i / (RAYS - 1)), dx = X.ux * side, dy = X.uy * side; let t = Infinity;
              for (const O of built_) if (O !== H) for (const A of [O.foot, O.rest]) if (A && Math.hypot(A.cx - o[0], A.cy - o[1]) < A.r + most + 2) for (let j = 0; j < A.q.length; j++) { const a = A.q[j], b = A.q[(j + 1) % A.q.length]; t = Math.min(t, rayTo(o[0], o[1], dx, dy, a[0], a[1], b[0], b[1])); }
              for (let k = 0; k < n; k++) if (k !== X.edge) t = Math.min(t, rayTo(o[0], o[1], dx, dy, ...lines[k]));
              reach.push(t); }
            if (Math.min(...reach) > most) continue;
            // The side wall: straight, from the front's reach to the back's, held back where anything stands nearer between them.
            const skew = H.range * .85; let f = Math.min(reach[0], most * 1.25), b = Math.min(reach[RAYS - 1], most * 1.25); f = Math.min(f, b + skew); b = Math.min(b, f + skew);
            let over = 0; for (let i = 0; i < RAYS; i++) over = Math.max(over, f + (b - f) * i / (RAYS - 1) - reach[i]);
            f = Math.max(0, f - over - .03); b = Math.max(0, b - over - .03); if (f + b < .3) continue;
            const was = [H.lf, H.lb, H.rf, H.rb], foot = H.foot;
            for (const part of [1, .85, .65, .45, .25]) { if (side < 0) { H.lf = f * part; H.lb = b * part; } else { H.rf = f * part; H.rb = b * part; } const A = outlineOf(range(H)); if (stands(A, H)) { H.foot = A; break; } [H.lf, H.lb, H.rf, H.rb] = was; H.foot = foot; }
          } }
        // The street front between houses: a wall, a fence or a hedge on the building line, with a gate where the gap is wide.
        for (let k = 0; k < n; k++) { if (!(B.front[k] > 0)) continue; const a = r[k], b = r[(k + 1) % n], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 4) continue;
          const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, off = margin(k) + .3, at = (t) => [a[0] + ux * t - uy * off, a[1] + uy * t + ux * off], STEP = .6, kind = enclosure(outer);
          const free = (p) => { if (!pip(r, p[0], p[1])) return false; for (let j = 0; j < n; j++) if (j !== k && toSegment(p[0], p[1], r[j][0], r[j][1], r[(j + 1) % n][0], r[(j + 1) % n][1]) < margin(j) + .1) return false; for (const w of passing) if (toSegment(p[0], p[1], w[0], w[1], w[2], w[3]) < WAY[w[4]] / 2 + .2) return false; return !built_.some((O) => holds(O.foot, p[0], p[1], .05)); };
          let from = -1; for (let t = 0; t <= len + STEP; t += STEP) { const ok = t <= len && free(at(t)); if (ok && from < 0) from = t; if (!ok && from >= 0) { const to = t - STEP; if (to - from > 1) { if (to - from > 5) { const g = from + 1 + rnd() * (to - from - 3.4); fence(kind, at(from), at(g)); fence(kind, at(g + 1.5), at(to)); } else fence(kind, at(from), at(to)); } from = -1; } }
        }
      }
      for (const H of built_) { solids.push(H.foot); if (H.rest) solids.push(H.rest); }

      // -- 3c. What stands on each plot: the house with its wings, what is built behind it, its enclosure, trees and goods.
      for (const H of houses) {
        const { X, w, d, front, garden, yard } = H, kind = enclosure(garden); after[X.hood]--;
        const bound = (from, all) => { if (X.ribbon && !outer) return; const to = d - .15; if (to - from > 2.4) { fence(kind, spot(X, w - .08, from), spot(X, w - .08, to)); if (all || X.prev < 0) fence(kind, spot(X, .08, from), spot(X, .08, to)); if (all || rnd() < .75) fence(kind, spot(X, .08, to), spot(X, w - .08, to)); } };
        if (H.vacant) {
          bound(.3, true);
          if (H.bare) continue;
          // An open plot is an orchard, a kitchen garden or a yard with a shed on it.
          if (w > 5 && d > 7 && rnd() < .45) { const ow = Math.min(w - 1, 3 + rnd() * 2.5), od = Math.min(d * .4, 2.6 + rnd() * 1.6), R = sub(X, rnd() < .5 ? .4 : w - ow - .4, d - od - .5, ow, od), A = boxOf(R); if (clearOf(A, .05)) { const b = building(FN.outbuilding, B.hood, H.id, 1); addPart(R, rnd() < .5 ? R_.shed : R_.gable, rnd() < .5 ? M.brown : M.thatch, 1, b, true); solids.push(A); finish(b); } }
          for (let n = 0, many = 1 + ((rnd() * Math.min(5, w * d / 45)) | 0); n < many; n++) { const rr = 1.6 + rnd() * 1.5, [x, y] = spot(X, rr + rnd() * Math.max(.1, w - 2 * rr), rr + rnd() * Math.max(.1, d - 2 * rr)); if (rnd() < Math.max(.6, s.trees) && !solids.some((o) => holds(o, x, y, rr * .4))) tree(x, y, rr, (rnd() * 3) | 0); }
          continue;
        }
        const { attached, gap, shift, bw, bd, m, st } = H, b = building(X.fn, B.hood, H.id, 0); mainBuildings++;
        const yardDepth = d - front - bd, u0 = shift - H.lb, u1 = shift + bw + H.rb;
        const place = (R, roof, keep, joined) => { const A = boxOf(R); if (!clearOf(A, .05)) return false; addPart(R, roof, m, st, b, keep, null, joined); solids.push(A); return true; };
        // The street range, with its true corners.
        const main = (roof, keep) => { const l = (H.lf + H.lb) / 2, r = (H.rf + H.rb) / 2; addPart(sub(X, shift - l, front, bw + l + r, H.range), roof, m, st, b, keep, range(H)); };
        if (H.chapel) {
          // A chapel: its nave runs back from the street, a small tower at its front.
          const nw = Math.min(bw * .62, 9), nd = Math.min(d - front - 1, 12 + rnd() * 8), o = shift + (bw - nw) / 2, tw = nw * .5;
          addPart(sub(X, o, front + nw * .45, nw, nd - nw * .45), R_.gable, m, st, b); addPart(sub(X, o + (nw - tw) / 2, front, tw, nw * .45), R_.pyramid, m, st, b);
        } else if (H.courtyard) {
          const r1 = H.range, deep = H.deep, side = [sub(X, shift, front + r1, r1, deep - 2 * r1), sub(X, shift + bw - r1, front + r1, r1, deep - 2 * r1)];
          // Four ranges round a court, their ridges running into the street range; now and then the back is open and only walled.
          main(H.roof === R_.hip ? R_.gable : H.roof, true);
          const closed = X.fn === FN.inn || X.fn === FN.civic || rnd() < .6;
          if (closed) addPart(sub(X, shift, front + deep - r1, bw, r1), H.roof === R_.cross ? R_.gable : H.roof, m, Math.max(1, st - 1), b, true);
          for (const R of side) { const A = closed ? R : fromFront(R.cx - X.ux * R.hu - X.nx * R.hv, R.cy - X.uy * R.hu - X.ny * R.hv, X.ux, X.uy, X.nx, X.ny, R.hu * 2, R.hv * 2 + r1); addPart(A.hv > A.hu ? rect(A.cx, A.cy, X.nx, X.ny, A.hv, A.hu) : A, closed ? R_.gable : R_.half, m, Math.max(1, st - 1), b, true, null, A.hv > A.hu); }
          if (!closed) fence(FENCE.wall, spot(X, shift + r1, front + deep - .2), spot(X, shift + bw - r1, front + deep - .2));
        } else {
          main(H.roof, H.along);
          // Rear wings on one side or both, where the yard is deep enough: an L- or a U-shaped house.
          const joins = H.along && H.roof !== R_.hip;
          if (H.flank) { const W = H.flank, l = (W.lf + W.lb) / 2, r = (W.rf + W.rb) / 2, R = sub(X, W.shift - l, W.front, W.bw + l + r, W.range), [fl, fr, br, bl] = range(W); addPart(rect(R.cx, R.cy, X.nx, X.ny, R.hv, R.hu), rnd() < .4 ? R_.half : R_.gable, m, Math.max(1, st - (rnd() < .5 ? 1 : 0)), b, true, [fr, br, bl, fl], joins); }
          if (yardDepth >= 5 && (!H.flank || bw > 12) && rnd() < s.wing + (outer || deficit[X.hood] > 0 ? 0 : .16) + (X.fn === FN.inn ? .5 : 0)) {
            const first = rnd() < .5 ? 0 : 1, both = bw >= 11.5 && rnd() < .4;
            for (const at of both ? [first, 1 - first] : [first]) {
              const ww = both ? Math.max(3.2, Math.min(5, bw * .3)) : Math.max(3.2, Math.min(7.5, bw * (.35 + rnd() * .2))), wd = Math.min(yardDepth - 1.5, 4 + rnd() * 6); if (wd < 2.8) continue;
              for (const u of [at ? u1 - ww : u0, at ? shift + bw - ww : shift]) { const R = sub(X, u, front + bd, ww, wd), inside = u >= -.02 && u + ww <= w + .02;
                if (!inside && !stands(boxOf(R), H)) continue;
                if (place(joins ? rect(R.cx, R.cy, X.nx, X.ny, R.hv, R.hu) : R, rnd() < .3 ? R_.half : R_.gable, joins, joins)) break; }
            }
          }
        }
        // A lean-to against the back of the house, its single slope falling to the yard.
        if (!H.courtyard && !H.chapel && yardDepth >= 3.6 && rnd() < Math.max(.14, s.leanTo)) {
          const lw = Math.max(2.4, bw * (.35 + rnd() * .4)), ld = Math.min(yardDepth - 1, 2 + rnd() * 1.4), side = rnd() < .5 ? 0 : bw - lw, R = sub(X, shift + side, front + bd + .05, lw, ld), A = boxOf(R);
          if (ld >= 1.6 && clearOf(A, .02)) { addPart(R, R_.shed, rnd() < .4 ? M.thatch : rnd() < .5 ? M.brown : m, 1, b, true); solids.push(A); }
        }
        finish(b);
        // A workshop, stable or store at the back of the yard.
        const behind = d - front - (H.courtyard ? H.deep : bd);
        // A court behind the street front may hold two such houses, one behind the other.
        for (let n = 0, room = behind, back = d - .5; n < 2 && deficit[X.hood] > 0 && room >= 7.5 && X.fn === FN.residential && rnd() < Math.min(.94, deficit[X.hood] / Math.max(1, after[X.hood] + 1) / (n ? 2 : 1)); n++) {
          const hw = Math.max(3.8, w * (.65 + rnd() * .35)), hd = Math.min(room - 2.5, 4.5 + rnd() * 3), side = rnd() < .5 ? 0 : w - hw, R = sub(X, side, back - hd, hw, hd), A = boxOf(R);
          if (hd < 3.6 || !clearOf(A, .05)) break;
          const rb = building(FN.residential, B.hood, H.id, 0); addPart(R, rnd() < .25 ? R_.hip : rnd() < .4 ? R_.half : R_.gable, mat(), Math.max(1, st - 1), rb); solids.push(A); finish(rb); mainBuildings++; deficit[X.hood]--;
          room -= hd + 2.5; back -= hd + 2.5;
        }
        for (let n = 0, more = behind > 26 ? 2 : 1; n < more; n++) {
          if (behind < 5 || rnd() >= s.back + .1 + Math.min(.35, Math.max(0, behind - 10) / 40) + (X.fn === FN.workshop ? .45 : 0)) continue;
          const ow = Math.max(2.6, w * (.3 + rnd() * .55)), od = Math.min(behind - 2, 2.6 + rnd() * (X.fn === FN.workshop ? 6 : 3.2)), side = rnd() < .5 ? .1 : w - ow - .1, at = n ? d - behind + 2 + rnd() * Math.max(0, behind / 2 - od) : d - od - .4;
          if (od < 2.2) continue;
          const R = sub(X, side, at, ow, od), A = boxOf(R);
          if (clearOf(A, .05)) { const ob = building(FN.outbuilding, B.hood, H.id, 1), low = rnd() < .45 && od < 4; addPart(R, low ? R_.shed : rnd() < .3 ? R_.half : R_.gable, rnd() < .35 ? M.brown : rnd() < (s.wealth < 2 ? .45 : .1) ? M.thatch : m, 1, ob, low); solids.push(A); finish(ob); }
        }
        bound(front + bd * .9, false);
        // The passage beside a detached house is closed to the street.
        if (!attached && gap >= 1.2) { const g0 = shift > 0 ? 0 : bw; fence(kind, spot(X, g0 + .1, front + .5), spot(X, g0 + gap - .1, front + .5)); }
        // A garden's trees at the back of the plot.
        if (garden && yardDepth >= 3.4) { const count = (yardDepth > 9 && rnd() < .55 ? 2 + ((rnd() * 2) | 0) : rnd() < (outer ? .75 : .55) ? 1 : 0) * (rnd() < (outer ? Math.max(.75, s.trees) : s.trees) ? 1 : 0);
          for (let c = 0; c < count; c++) { const rr = 1.5 + rnd() * 1.7, u = rr * .6 + rnd() * Math.max(.1, w - rr * 1.2), v = d - Math.min(yardDepth - .5, rr + rnd() * (yardDepth - rr)), [x, y] = spot(X, u, v);
            if (!solids.some((o) => holds(o, x, y, rr * .4))) tree(x, y, rr, (rnd() * 3) | 0); } }
        // Close-up detail of the plot from its own stream, so that no other draw moves: a step before the door, a gate to the yard
        // beside a detached house, and a few goods in the yard of a working house. Each is left out where it would not fit.
        const pr = L.rng(seedOf(seed, X.R.cx, X.R.cy, 53)), mine = [];
        const free = (R, own) => (!own || corners(R).every(([x, y]) => inRect(X.R, x, y, -.05))) && clearOf(boxOf(R), .02) && !mine.some((o) => overlap(o, R, .02));
        if (X.cls > 0 && pr() < (X.fn === FN.residential ? .42 : .8)) { const u = shift + bw * (.22 + pr() * .56), R = sub(X, u - .6, front - .45, 1.2, .45); if (free(R, false)) { prop(PROP.step, R); mine.push(R); } }
        if (X.cls > 0 && !attached && gap >= 1.2 && pr() < .65) { const R = sub(X, (shift > 0 ? 0 : bw) + .2, front + .34, gap - .4, .32); if (free(R, false)) { prop(PROP.gate, R); mine.push(R); } }
        const goods = X.fn === FN.workshop ? .85 : X.fn === FN.warehouse ? .9 : X.fn === FN.inn ? .8 : X.fn === FN.shop ? .6 : X.fn === FN.residential ? (yard === YARD.earth || yard === YARD.court ? .3 : .12) : 0;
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
      // A taller house darkens the roof of a lower one beside it, on the side away from the light.
      for (const T of built_) for (const O of built_) { if (T === O || T.chapel || O.chapel || T.st <= O.st || Math.hypot(T.foot.cx - O.foot.cx, T.foot.cy - O.foot.cy) > T.foot.r + O.foot.r + 1) continue;
        const h = (T.st - O.st) * 3 * .3, shade = clipTo(swept(T.foot.q, -LIGHT[0] * h, -LIGHT[1] * h), O.foot.q); if (shade.length < 3 || Math.abs(area(shade)) < .8) continue;
        for (const p of shade) out.casts.push(p[0], p[1]); out.castAt.push(out.casts.length); }
      // Ground left behind the rows is used, not empty: walled gardens and small orchards set square to the nearest house where a
      // court is large, and now and then a shed or a tree elsewhere.
      if (!B.ribbon && B.area > 160 && houses.length) { const r = B.ring, box = ringBox(r), at = L.rng(seedOf(seed, B.c[0], B.c[1], 63)), kept = list.map((p) => parcels[p]).filter((X) => !X.absorbed).map((X) => boxOf(X.R));
        for (let y = box[1] + 3, n = 0; y < box[3] && n < 40; y += 7.5) for (let x = box[0] + 3; x < box[2] && n < 40; x += 7.5) {
          const px = x + (at() - .5) * 4, py = y + (at() - .5) * 4, what = at(), a = at(), b = at(), tone = (at() * 3) | 0; if (!pip(r, px, py)) continue;
          let X = null, best = Infinity; for (const H of houses) { const d = Math.hypot(H.X.R.cx - px, H.X.R.cy - py); if (d < best) { best = d; X = H.X; } }
          const open_ = (R, pad) => { const A = boxOf(rect(R.cx, R.cy, R.ux, R.uy, R.hu + pad, R.hv + pad)); return clearOf(A, 0) && !kept.some((K) => meets(K, A, .05)) && stands(boxOf(R), null); };
          if (what < .7) { let R = null; for (const f of [1, .75, .55]) { const T = rect(px, py, X.ux, X.uy, (3.6 + a * 4.4) * f, (3.2 + b * 3.6) * f); if (T.hu > 2.9 && T.hv > 2.4 && open_(T, .5)) { R = T; break; } }
            if (R) { const q = corners(R), kind = enclosure(true), id = out.yard.length; out.parcels.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.yard.push(what < .45 ? YARD.beds : s.wealth > 0 ? YARD.garden : YARD.beds); openPlot.add(id); kept.push(boxOf(R)); n++;
              for (let i = 0; i < 4; i++) fence(kind, q[i], i ? q[(i + 1) % 4] : [q[0][0] + (q[1][0] - q[0][0]) * .72, q[0][1] + (q[1][1] - q[0][1]) * .72]);
              for (let t = 0, many = what < .45 ? 1 : 2 + ((a * 3) | 0); t < many; t++) { const u = (at() - .5) * 1.4 * R.hu, v = (at() - .5) * 1.4 * R.hv; out.trees.push(R.cx + R.ux * u - R.uy * v, R.cy + R.uy * u + R.ux * v, 1.5 + at() * 1.2, (at() * 3) | 0); keptTrees.add(out.trees.length / 4 - 1); } continue; } }
          if (what > .9) { const R = rect(px, py, X.ux, X.uy, 1.6 + a * 1.6, 1.3 + b * .9); if (open_(R, .6)) { const ob = building(FN.outbuilding, B.hood, -1, 1); addPart(R, a < .5 ? R_.shed : R_.gable, b < .5 ? M.brown : a < .5 && s.wealth < 2 ? M.thatch : blockMat, 1, ob, true); solids.push(boxOf(R)); finish(ob); n++; } }
          else if (what > .72) { const rr = 1.6 + a * 1.4; if (!solids.some((o) => holds(o, px, py, rr * .6)) && stands(boxOf(rect(px, py, 1, 0, .6, .6)), null)) { out.trees.push(px, py, rr, tone); keptTrees.add(out.trees.length / 4 - 1); n++; } }
        } }
      if (B.ribbon) { finishSurface(); continue; }
      // Block ground: the drawn-in block as garden or court, and trees on its open middle.
      const inset = L.fabricInset(B.ring, B.setback.map((v) => (v || 0) + .1));
      const greenBlock = rnd() < (outer ? Math.max(.6, s.interior) : s.interior);
      // Green middles are orchards and meadows for the comfortable, rough grass for the poor; bare ones are paved or packed earth.
      let kind = -1;
      if (inset && inset.length >= 3) { kind = greenBlock ? (s.wealth >= 1 || rnd() < .3 ? GROUND.garden : GROUND.scrub) : rnd() < s.paved ? GROUND.court : GROUND.earth; out.grounds.push(inset); out.groundKind.push(kind); }
      const ground = inset || B.ring, plotted = list.map((p) => parcels[p].R);
      if (greenBlock && B.area > 400) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of ground) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
        const step = 7.5, density = (list.length ? .32 : .5) * (outer ? Math.max(.7, s.trees) : s.trees); let planted = 0;
        for (let y = y0 + step / 2; y < y1 && planted < 80; y += step) for (let x = x0 + step / 2; x < x1 && planted < 80; x += step) {
          const px = x + (rnd() - .5) * step * .8, py = y + (rnd() - .5) * step * .8, rr = 2 + rnd() * 2.2;
          if (rnd() > density || !pip(ground, px, py) || plotted.some((R) => inRect(R, px, py, .5)) || solids.some((A) => holds(A, px, py, rr * .5))) continue;
          tree(px, py, rr, (rnd() * 3) | 0); planted++;
        }
      }
      // Rough grass in a poor block's middle: a few stones and tufts, from the block's own detail stream.
      if (kind === GROUND.scrub && B.area > 200) {
        const pr = L.rng(seedOf(seed, B.c[0], B.c[1], 57)); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of inset) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
        const spot = (pad) => { for (let tries = 0; tries < 4; tries++) { const x = x0 + pr() * (x1 - x0), y = y0 + pr() * (y1 - y0); if (pip(inset, x, y) && !plotted.some((R) => inRect(R, x, y, pad)) && !solids.some((A) => holds(A, x, y, pad))) return [x, y]; } return null; };
        for (let n = 0, many = Math.min(3, (B.area / 900) | 0) + (pr() < .5 ? 1 : 0); n < many; n++) { const at = spot(1); if (!at) continue; for (let m = 0, cluster = 1 + ((pr() * 3) | 0); m < cluster; m++) { const r = .3 + pr() * .5, a = pr() * Math.PI * 2; prop(PROP.rock, rect(at[0] + Math.cos(a) * m * .9, at[1] + Math.sin(a) * m * .9, Math.cos(a), Math.sin(a), r, r * (.7 + pr() * .3))); } }
        for (let n = 0, many = Math.min(9, 2 + (B.area / 300) | 0); n < many; n++) { const at = spot(.5); if (at) prop(PROP.tuft, rect(at[0], at[1], 1, 0, .45 + pr() * .35, .45)); }
      }
      finishSurface();
    }

    // ---- 4. Precincts: significant structures and their grounds.
    const waysBy = (ring) => { const b = ringBox(ring); return [...near(waysAt, { cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2, r: Math.hypot(b[2] - b[0], b[3] - b[1]) / 2 + 12 })].map((i) => ways[i]); };
    report(4, 0);
    yield;
    for (let k = 0; k < (input.institutions || []).length; k++) {
      report(4, k);
      yield;
      const I = input.institutions[k], ring = area(I.ring) < 0 ? I.ring.slice().reverse() : I.ring, rnd = L.rng(seedOf(seed, ...centroid(ring), 3));
      if (theme?.landmark) { theme.landmark({ kind: I.kind, ring, rnd, prosperity: P.prosperity, seat: input.seat, ways: waysBy(ring), middle: centres[0], fn: LANDMARK_FN[I.kind] ?? FN.civic, out, building, finish, addPart, prop, tree }); continue; }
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
      const house = (a, bb, hu, hv, roof, material, storeys, fn, turn) => { for (const f of [1, .8]) { const R = box(a, bb, hu * f, hv * f, turn); if (!room(R)) continue; if (b < 0) b = building(fn, hood, -1, 3); addPart(R, theme ? theme.site.roof : roof, theme ? theme.site.material : material, storeys, b); solids.push(R); return R; } return null; };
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
      if (theme?.square) { theme.square({ kind: S.kind, ring, c, ux, uy, box: [u0, u1, v0, v1], rnd, ways: waysBy(ring), prosperity: P.prosperity, out, building, finish, addPart, prop, tree }); continue; }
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
    // A theme's lights along the principal ways, from the blocks and quarters beside them.
    if (theme?.lights) theme.lights({ blocks: prepared, hoods: facts, prosperity: P.prosperity, streets: input.streets || [], spaces: input.spaces || [], walls: circuits, quays: input.quays || [], seed, out, prop });

    // ---- 7. Waterfront: decked piers on their pilings and boats moored along piers and deep quays.
    report(8, 0);
    yield;
    out.docks = []; out.boats = [];
    const boat = (x, y, ux, uy, hl, hb) => { if (out.boats.length < 6 * 500) out.boats.push(x, y, ux, uy, hl, hb); };
    for (let k = 0; k < (input.piers || []).length; k++) {
      // A pier may cross a beach before it reaches water: boats lie only beyond `wet` metres from its land end.
      // Below a wall its deck begins at the shore (`start`) instead of at the quay street.
      const [ax, ay, bx, by, wetFrom, start] = input.piers[k], len = Math.hypot(bx - ax, by - ay), over = len - (wetFrom ?? 0); if (len < 4) continue;
      const ux = (bx - ax) / len, uy = (by - ay) / len, rnd = L.rng(seedOf(seed, ax, ay, 7)), hw = 3.2;
      // The deck from a little inland to a T-head over deep water; a short landing stage has none.
      const L0 = start || -2, L1 = len + 1.5, R = rect(ax + ux * (L0 + L1) / 2, ay + uy * (L0 + L1) / 2, ux, uy, (L1 - L0) / 2, hw); out.docks.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv);
      if (over > 25) { const T = rect(bx + ux * 2.5, by + uy * 2.5, -uy, ux, Math.min(12, over * .3), 2.5); out.docks.push(T.cx, T.cy, T.ux, T.uy, T.hu, T.hv);
        // Now and then a crane on the head toward one end, its jib out over the water beyond (the pier's own detail stream).
        const pr = L.rng(seedOf(seed, ax, ay, 61)); if (theme?.pier) theme.pier(T, pr, prop, P.prosperity); else if (pr() < .5) { const s = pr() < .5 ? 1 : -1, off = T.hu * .55; prop(PROP.crane, rect(T.cx - uy * s * off, T.cy + ux * s * off, ux, uy, 1.2, 1.2)); } }
      for (let t = Math.max(len * .3, (wetFrom ?? len * .5) + 6); t < len - 4; t += 11 + rnd() * 6) for (const side of [-1, 1]) {
        if (rnd() > .7) continue; const hl = 3.5 + rnd() * 2.5, hb = 1.3 + rnd() * .7, off = hw + hb + .5, x = ax + ux * t - uy * side * off, y = ay + uy * t + ux * side * off;
        // None lies where a landing passes.
        if ((input.landings || []).some((line) => line.some((p, i) => i && toSegment(x, y, ...line[i - 1], ...p) < hl + 2.4))) continue;
        boat(x, y, ux, uy, hl, hb);
      }
    }
    // Landings along the water's edge join the docks below a wall.
    for (const line of input.landings || []) for (let i = 1; i < line.length; i++) { const [ax, ay] = line[i - 1], [bx, by] = line[i], len = Math.hypot(bx - ax, by - ay); if (len < .5) continue;
      const R = rect((ax + bx) / 2, (ay + by) / 2, (bx - ax) / len, (by - ay) / len, len / 2 + 1, 1.9); out.docks.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); }
    // River landings come laid out, decks and boats alike; a quay's own boats keep off them.
    const stages = input.stages || { decks: [], boats: [], paths: [] }; for (const R of stages.decks) out.docks.push(...R); for (const B of stages.boats) boat(...B);
    for (const ring of stages.paths) { out.grounds.push(ring); out.groundKind.push(GROUND.earth); }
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
        if ([...stages.decks, ...stages.boats].some((o) => Math.hypot(o[0] - ax - ux * t + uy * side * off, o[1] - ay - uy * t - ux * side * off) < o[4] + hl + 1)) continue;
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
        if (clear) { if (theme?.quay) theme.quay(x, y, ux, uy, pr, prop, P.prosperity); else prop(PROP.crane, rect(x, y, wx, wy, 1.3, 1.3)); cranes++; break; } }
    }

    // ---- Pack.
    report(9, 0);
    const f32 = (a) => Float32Array.from(a), u8 = (a) => Uint8Array.from(a);
    const nParts = out.parts.length / 6, meta = out.meta;
    const roof = new Uint8Array(nParts), material = new Uint8Array(nParts), storeys = new Uint8Array(nParts), joined = new Uint8Array(nParts);
    for (let i = 0; i < nParts; i++) { roof[i] = meta[i * 4]; joined[i] = meta[i * 4 + 3]; material[i] = meta[i * 4 + 1]; storeys[i] = meta[i * 4 + 2]; }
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
      version: 1, ...(theme ? { theme: input.theme } : {}),
      presentationYard: u8(out.yard.map((v,i) => presentationYard[i] ?? v)), presentationGround: u8(out.groundKind.map((v,i) => presentationGround[i] ?? v)), hiddenTrees: u8(out.trees.filter((_,i) => i % 4 === 0).map((_,i) => hiddenTrees[i] || 0)),
      parts: f32(out.parts), quads: f32(out.quads), joined, roof, material, storeys, owner: Uint32Array.from(out.owner || []),
      civicKind,
      buildings: { fn: bFn, form: bForm, first: bFirst, count: bCount, hood: bHood, parcel: bParcel },
      parcels: f32(out.parcels), yard: u8(out.yard),
      grounds: { kind: u8(out.groundKind), offsets, coords },
      trees: f32(out.trees), stalls: f32(out.stalls), stallColour: u8(out.stallColour), carts: f32(out.carts), wells: f32(out.wells), docks: f32(out.docks), boats: f32(out.boats), cargo: f32(out.cargo), works: f32(out.works), workKind: u8(out.workKind), clamps: f32(out.clamps),
      props: f32(out.props), propKind: u8(out.propKind), quayEdges: f32(out.quayEdges), landmarks: f32(out.landmarks), landmarkKind: u8(out.landmarkKind), landmarkOf: Uint32Array.from(out.landmarkOf),
      fences: f32(out.fences), fenceKind: u8(out.fenceKind), casts: { offsets: Uint32Array.from(out.castAt), coords: f32(out.casts) },
      summary: { buildings: mainBuildings, target: targetTotal, byFunction, wanted: Object.fromEntries(FUNCTIONS.map((name, f) => [name, wanted[f]])), outbuildings, landmarks, works: siteWorks, parcels: out.parcels.length / 6, trees: out.trees.length / 4, stalls: out.stalls.length / 6, carts: out.carts.length / 6, boats: out.boats.length / 6, extramural: facts.filter((f) => f.extramural).length },
    };
    report(9, 1); return result;
  };
  /** Hamlets and farmsteads beyond the town, built of the same parts: `input` is {theme?, seed, prosperity, climate, sites: [{kind: 'hamlet' |
   * 'farm', x, y, dirs: [[dx, dy]]}], clear(x, y)} in metres, where `dirs` lead along the ways that meet at the site and `clear` says
   * whether ground may be built on (dry, off every way and outside the town). A hamlet stands loosely along its ways, each house on
   * its own fenced garden; a farmstead's house, barn and byre stand round a yard. Every part keeps clear of the others, or is left
   * out. Returns the arrays a fabric draws from, and `homes`, each dwelling as [x, y, ux, uy, hu, hv, site]. Never stored. */
  L.homesteads = function (input) {
    const out = { parts: [], quads: [], meta: [], owner: [], buildings: [], parcels: [], yard: [], fences: [], fenceKind: [], trees: [], grounds: [], groundKind: [], props: [], propKind: [] }, homes = [], prosperity = clamp(input.prosperity | 0, 0, 3), solids = new Map();
    const cells = (A) => { const keys = []; for (let y = Math.floor((A.cy - A.r) / 60); y <= Math.floor((A.cy + A.r) / 60); y++) for (let x = Math.floor((A.cx - A.r) / 60); x <= Math.floor((A.cx + A.r) / 60); x++) keys.push(x + ',' + y); return keys; };
    const free = (R, pad) => { const A = boxOf(rect(R.cx, R.cy, R.ux, R.uy, R.hu + pad, R.hv + pad)); return !cells(A).some((k) => (solids.get(k) || []).some((o) => meets(o, A, 0))); };
    const hold = (A) => { for (const k of cells(A)) { let l = solids.get(k); if (!l) solids.set(k, l = []); l.push(A); } };
    const dry = (R) => { const n = Math.max(1, Math.ceil(R.hu / 4)), m = Math.max(1, Math.ceil(R.hv / 4)); for (let i = -n; i <= n; i++) for (let j = -m; j <= m; j++) if (!input.clear(R.cx + R.ux * R.hu * i / n - R.uy * R.hv * j / m, R.cy + R.uy * R.hu * i / n + R.ux * R.hv * j / m)) return false; return true; };
    // The ground rises to a part from its own frame: centre (a, b) along u and across it, turned a quarter where `turn` asks.
    const frame = (x, y, ux, uy) => (a, b, hu, hv, turn) => { const cx = x + ux * a - uy * b, cy = y + uy * a + ux * b; return turn ? rect(cx, cy, -uy, ux, hu, hv) : rect(cx, cy, ux, uy, hu, hv); };
    const plan = new Set(), named = input.theme ? L.FABRIC_THEMES[input.theme] : null, theme = named?.homestead ? named : null; if (input.theme && !named) throw new Error('Unknown City theme: ' + input.theme); if (theme) Object.assign(out, { casts: [], castAt: [0], wells: [] });
    input.sites.forEach((site, index) => {
      if (theme) { theme.homestead({ site, index, rnd: L.rng(seedOf(input.seed, site.x, site.y, 71)), prosperity, out, homes, plan, dry, free, hold, open: (R) => { const A = boxOf(R); for (const P of plan) if (meets(P, A, .3)) return false; return dry(R) && free(R, .6); },
        building: (fn, form, parcel) => { out.buildings.push({ fn, form, first: out.parts.length / 6, count: 0, parcel }); return out.buildings.length - 1; }, addPart: (...part) => { putPart(out, ...part); out.buildings[part[4]].count++; },
        // A palm of a yard stands on its own ground already; any other keeps clear of what is built.
        prop: (kind, R) => { out.props.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.propKind.push(kind); }, tree: (x, y, r, tone, own) => { if (own || input.clear(x, y) && free(rect(x, y, 1, 0, r * .5, r * .5), 0)) out.trees.push(x, y, r, tone); } }); return; }
      const rnd = L.rng(seedOf(input.seed, site.x, site.y, 71)), pal = paletteOf({ role: 'suburb', character: 'roadside' }, { climate: input.climate, prosperity: Math.min(1, prosperity), age: 1 }, rnd), usual = pick(rnd, pal), mat = () => (rnd() < .55 ? usual : pick(rnd, pal)), barnMat = () => (rnd() < .6 ? M.thatch : M.brown);
      let parcel = -1;
      const start = (form) => { out.buildings.push({ fn: form ? FN.outbuilding : FN.residential, form, first: out.parts.length / 6, count: 0, parcel }); return out.buildings.length - 1; };
      const build = (b, R, roof, material, storeys, joined) => { putPart(out, R, roof, material, storeys, b, true, null, joined); out.buildings[b].count++; hold(boxOf(R)); };
      const ends = () => { const h = rnd(); return h < .42 ? R_.half : h < .55 ? R_.hip : R_.gable; };
      const shed = (R, roof, material) => { if (!dry(R) || !free(R, .5)) return false; build(start(1), R, roof, material, 1); return true; };
      const fence = (kind, a, b, gate) => { if (gate) { const f = .3 + rnd() * .3, g = 2.6 / Math.max(6, Math.hypot(b[0] - a[0], b[1] - a[1])), at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; fence(kind, a, at(f)); fence(kind, at(f + g), b); return; } out.fences.push(a[0], a[1], b[0], b[1]); out.fenceKind.push(kind); };
      const tree = (x, y, r) => { if (input.clear(x, y) && free(rect(x, y, 1, 0, r * .5, r * .5), 0)) out.trees.push(x, y, r, (rnd() * 3) | 0); };
      const goods = (kind, x, y, ux, uy, hu, hv) => { const R = rect(x, y, ux, uy, hu, hv || hu); if (dry(R) && free(R, .1)) { out.props.push(x, y, ux, uy, hu, hv); out.propKind.push(kind); } };
      // A hayrick: a round of thatch on the grass, drawn as a small steep hip.
      const rick = (x, y, ux, uy) => { const r = 1.5 + rnd() * .7, R = rect(x, y, ux, uy, r, r); shed(R, R_.pyramid, M.thatch); };
      const dwelling = (R, storeys) => { const b = start(0), long = R.hu >= R.hv ? R : along(R), m = mat(); build(b, long, m === M.thatch || rnd() < .5 ? ends() : long.hu > 5.2 && rnd() < .5 ? R_.cross : R_.gable, m, storeys); homes.push([R.cx, R.cy, long.ux, long.uy, long.hu, long.hv, index]); return b; };
      // A garden with its enclosure: `R` lies along the way with its near side toward it.
      const croft = (R, house) => { const q = corners(R), kind = rnd() < .5 ? FENCE.hedge : FENCE.pale; parcel = out.yard.length; out.parcels.push(R.cx, R.cy, R.ux, R.uy, R.hu, R.hv); out.yard.push(rnd() < .75 ? YARD.beds : YARD.garden); fence(kind, q[0], q[1], true); for (let i = 1; i < 4; i++) if (rnd() < .9) fence(kind, q[i], q[(i + 1) % 4]); plan.add(boxOf(R)); return house; };
      const open = (R) => { const A = boxOf(R); for (const P of plan) if (meets(P, A, .3)) return false; return dry(R) && free(R, .6); };
      if (site.kind === 'hamlet') {
        // Places along both sides of every way that meets here, nearest first, each a little out of line with the next.
        const dirs = site.dirs.length ? site.dirs : [[Math.cos(index), Math.sin(index)]], places = [], most = 5 + ((rnd() * 5) | 0); let built = 0;
        for (const [dx, dy] of dirs) for (const side of [-1, 1]) for (let t = 9 + rnd() * 9; t < 96; t += 17 + rnd() * 13) places.push([t + rnd() * 10, dx, dy, side, t]);
        places.sort((a, b) => a[0] - b[0]);
        for (const [, dx, dy, side, t] of places) { if (built >= most) break;
          const turn = (rnd() - .5) * .22, c = Math.cos(turn), s = Math.sin(turn), ux = (dx * c - dy * s) * side, uy = (dy * c + dx * s) * side, nx = -uy, ny = ux, hw = 7 + rnd() * 4, hd = 8.5 + rnd() * 5, off = 7.6 + rnd() * 3;
          for (const f of [1, .75, .55]) { const w = hw * f, d = hd * f, R = rect(site.x + dx * t + nx * (off + d), site.y + dy * t + ny * (off + d), ux, uy, w, d); if (!open(R)) continue;
            croft(R); const at = frame(R.cx, R.cy, ux, uy), hu = Math.min(w - .8, 4.2 + rnd() * 2.2), hv = Math.min(d - 1.2, 2.7 + rnd() * .8), endOn = rnd() < .3 && d > hu + 1.5, a = (rnd() - .5) * 2 * Math.max(0, w - (endOn ? hv : hu) - .6), front = -d + (endOn ? hu : hv) + .9 + rnd() * 1.4;
            const b = dwelling(at(a, front, hu, hv, endOn), rnd() < .25 ? 2 : 1); built++;
            // A rear wing now and then, a shed or a rick behind, a few trees.
            if (!endOn && f > .6 && out.meta[out.buildings[b].first * 4] !== R_.hip && rnd() < .3) { const wl = 1.6 + rnd() * 1.2, ww = 1.9 + rnd() * .5, wa = a + (rnd() < .5 ? -1 : 1) * (hu - ww), W = at(wa, front + hv + wl, wl, ww, true); if (front + hv + 2 * wl < d - .4) build(b, W, R_.gable, out.meta[out.buildings[b].first * 4 + 1], 1, true); }
            if (rnd() < .7) shed(at((rnd() < .5 ? -1 : 1) * (w - 2.6), d - 2.2, 1.8 + rnd() * .5, 1.4 + rnd() * .4), rnd() < .5 ? R_.shed : R_.gable, barnMat());
            if (rnd() < .3) rick(at((rnd() - .5) * w, d * .55, 1, 1).cx, at((rnd() - .5) * w, d * .55, 1, 1).cy, ux, uy);
            for (let n = 0, many = (rnd() * 3.4) | 0; n < many; n++) { const T = at((rnd() - .5) * 1.7 * w, (rnd() * .85) * d, 1, 1); tree(T.cx, T.cy, 1.6 + rnd() * 1.5); }
            if (rnd() < .5) { const side = rnd() < .5 ? -1 : 1, G = at(a + side * ((endOn ? hv : hu) + 1.5), front, 1, 1); if (Math.abs(a + side * ((endOn ? hv : hu) + 1.5)) < w - 1.5) goods(rnd() < .6 ? PROP.woodpile : PROP.barrow, G.cx, G.cy, ux, uy, 1.2, .55); }
            break; } }
        // Trees stand about the hamlet, behind its gardens and between them.
        for (let n = 0, many = built * 2; n < many; n++) { const [dx, dy] = dirs[(rnd() * dirs.length) | 0], t = rnd() * 80 - 8, off = (rnd() < .5 ? -1 : 1) * (9 + rnd() * 34), x = site.x + dx * t - dy * off, y = site.y + dy * t + dx * off, r = 1.8 + rnd() * 1.8; if (![...plan].some((P) => holds(P, x, y, r * .7))) tree(x, y, r); }
        return;
      }
      // A farmstead: its yard beyond the end of its lane or beside the way, the house across it, the barn and byre at its sides.
      const lead = site.dirs[0] || [1, 0], first = Math.atan2(-lead[1], -lead[0]); let done = false;
      for (const small of [1, .82, .66]) { for (const turn of [0, Math.PI / 2, -Math.PI / 2, .7, -.7, Math.PI]) { if (done) break;
          const a0 = first + turn + (rnd() - .5) * .16, nx = Math.cos(a0), ny = Math.sin(a0), ux = ny, uy = -nx, yw = (9 + rnd() * 3) * small, yd = (8 + rnd() * 2.5) * small, at = frame(site.x + nx * (yd + 9), site.y + ny * (yd + 9), ux, uy), flip = rnd() < .5 ? -1 : 1;
          const hu = (5.2 + rnd() * 1.8) * small, hv = (3 + rnd() * .6) * small, bu = (6 + rnd() * 2.6) * small, bv = (3.4 + rnd() * .8) * small, house = at((rnd() - .5) * 3, yd + hv, hu, hv), barn = at(flip * (yw + bv), -.5 + rnd() * 2, bu, bv, true);
          if (!open(house) || !dry(at(0, 0, yw, yd)) || !open(barn)) continue; done = true;
          const ring = []; for (let k = 0; k < 14; k++) { const t = k / 14 * Math.PI * 2, f = .94 + rnd() * .2, G = at(Math.sign(Math.cos(t)) * Math.pow(Math.abs(Math.cos(t)), .6) * (yw + .8) * f, Math.sign(Math.sin(t)) * Math.pow(Math.abs(Math.sin(t)), .6) * (yd + .8) * f, 1, 1); ring.push([G.cx, G.cy]); }
          if (ring.every(([x, y]) => input.clear(x, y))) { out.grounds.push(ring); out.groundKind.push(GROUND.earth); }
          // A garden behind the house, with its trees.
          const gd = 5 + rnd() * 3, garden = at((rnd() - .5) * 4, yd + 2 * hv + gd + 1, yw * (.8 + rnd() * .4), gd), b = dwelling(house, rnd() < .35 ? 2 : 1); build(start(1), barn, rnd() < .55 ? R_.half : R_.gable, barnMat(), 2);
          if (open(garden)) { const own = out.buildings[b]; croft(garden); own.parcel = -1; for (let n = 0; n < 4; n++) if (rnd() < .7) { const T = at((rnd() - .5) * 1.7 * garden.hu, yd + 2 * hv + 1.5 + rnd() * 2 * gd, 1, 1); tree(T.cx, T.cy, 1.7 + rnd() * 1.6); } parcel = -1; }
          if (rnd() < .85) shed(at(-flip * (yw + 2.4), (rnd() - .3) * 4, (3.4 + rnd() * 1.8) * small, 2.2, true), rnd() < .4 ? R_.shed : R_.gable, barnMat());
          if (rnd() < .5) shed(at(-flip * yw * .6, -yd + 1.9, 1.9, 1.4), R_.shed, M.brown);
          for (let n = 0, many = (rnd() * 3) | 0; n < many; n++) { const K = at(flip * (yw + 2 * bv + 3 + rnd() * 2), -5 + n * 5.4 + rnd(), 1, 1); rick(K.cx, K.cy, ux, uy); }
          const corner = (a, c) => { const K = at(a, c, 1, 1); return [K.cx, K.cy]; }; if (input.clear(...corner(-yw, -yd - .6)) && input.clear(...corner(yw, -yd - .6))) fence(FENCE.pale, corner(-yw, -yd - .6), corner(yw, -yd - .6), true);
          for (const [kind, w, h] of [[PROP.woodpile, 1.6, .55], [PROP.barrow, 1.05, .52], [PROP.barrel, .55, 0]]) if (rnd() < .6) { const G = at((rnd() - .5) * 1.5 * yw, (rnd() - .5) * 1.2 * yd, 1, 1), t = rnd() * 3; goods(kind, G.cx, G.cy, Math.cos(t), Math.sin(t), w, h); }
        } if (done) break; }
      // Hemmed in by water and ways, a farm is only its house.
      for (let n = 0; n < 24 && !done; n++) { const a = first + n * 2.4, d = 13 + n * .7, R = rect(site.x + Math.cos(a) * d, site.y + Math.sin(a) * d, Math.sin(a), -Math.cos(a), 4.6, 2.8); if (open(R)) { dwelling(R, 1); done = true; } }
    });
    const f32 = (a) => Float32Array.from(a), u8 = (a) => Uint8Array.from(a), column = (c) => u8(out.meta.filter((_, i) => i % 4 === c)), offsets = [0], coords = []; for (const g of out.grounds) { for (const p of g) coords.push(p[0], p[1]); offsets.push(coords.length); }
    const B = out.buildings; return { ...(theme ? { theme: input.theme, wells: f32(out.wells), casts: { offsets: Uint32Array.from(out.castAt), coords: f32(out.casts) } } : {}), homes, parts: f32(out.parts), quads: f32(out.quads), roof: column(0), material: column(1), storeys: column(2), joined: column(3), owner: Uint32Array.from(out.owner), buildings: { fn: u8(B.map((b) => b.fn)), form: u8(B.map((b) => b.form)), first: Uint32Array.from(B.map((b) => b.first)), count: u8(B.map((b) => b.count)), hood: Int32Array.from(B.map(() => -1)), parcel: Int32Array.from(B.map((b) => b.parcel)) },
      parcels: f32(out.parcels), yard: u8(out.yard), grounds: { kind: u8(out.groundKind), offsets: Uint32Array.from(offsets), coords: f32(coords) }, trees: f32(out.trees), fences: f32(out.fences), fenceKind: u8(out.fenceKind), props: f32(out.props), propKind: u8(out.propKind) };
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
  const INKS = ['ground-court', 'ground-garden', 'ground-green', 'ground-yard', 'ground-earth', 'ground-scrub', 'ground-spoil', 'ground-quarry', 'ground-packed', 'ground-pale', 'ground-sand', 'ground-trodden', 'log-dark', 'log-pale', 'log-seam', 'walk', 'walk-seam', 'garth', 'garth-path', 'precinct-wall', 'sawpit', 'yard-court', 'yard-garden', 'yard-beds', 'yard-earth', 'yard-pale', 'yard-sand', 'yard-trodden', 'court-brick', 'court-mud', 'court-gravel', 'court-soot', 'garden-lawn', 'mound-shade', 'mound', 'mound-top', 'ringyard', 'floor', 'floor-seam', 'apron', 'garden-pond', 'pond-light', 'pond-rim', 'basin-rim', 'basin', 'basin-light', 'channel-bed', 'channel', 'channel-light', 'channel-slab', 'court-floor', 'court-line', 'pool-rim', 'pool', 'pool-light', 'ledge', 'terrace', 'terrace-edge', 'rune-floor', 'rune-thin', 'rune', 'bed-soil', 'bed-row', 'fence-shade', 'fence-mud', 'fence-wall', 'fence-coped', 'fence-red', 'fence-ochre', 'fence-white', 'fence-coping', 'fence-pale', 'fence-post', 'hedge', 'hedge-leaf', 'wattle', 'wattle-post', 'rail', 'bloom-0', 'bloom-1', 'bloom-2', 'vine-row', 'vine-leaf', 'threshing-floor', 'threshing-straw', 'threshing-edge', 'stylobate', 'plot', 'tick',
    'tuft', 'rock-shade', 'rock', 'rock-light', 'step', 'gate', 'deck', 'plank', 'deck-shade', 'piling', 'palm-deck', 'palm-plank', 'mole', 'mole-joint', 'mole-edge', 'mole-pale', 'mole-kerb', 'stage-deck', 'stage-plank', 'stage-kerb', 'pier-slab', 'pier-joint', 'pier-edge', 'landing', 'landing-plank', 'jetty', 'jetty-joint', 'jetty-edge', 'quay-coping', 'quay-beam', 'quay-joint', 'quay-face', 'mooring-post', 'mooring-top', 'shadow', 'tree-shadow', 'post-foot',
    ...MATERIALS.flatMap((m) => [0, 1, 2].map((t) => 'roof-' + m + '-' + t)), 'plan', 'plan-minor', 'plan-landmark', 'weather-light', 'weather-dark', 'weather-warm', 'weather-cool', 'patch-light', 'patch-dark', 'roof-lift', 'roof-hollow', 'tier-shade', 'tile-row', 'slate-row', 'tile-rib', 'shingle-row', 'shingle-dark', 'shingle-pale', 'board-seam', 'turf-dark', 'turf-light', 'turf-bloom', 'turf-log', 'flat-joint', 'course', 'course-thatch', 'hatch', 'roof-shade', 'flat-shade', 'pale-joint', 'pale-merlon', 'orchestra', 'seat-row', 'seat-line', 'seat-stair', 'flight', 'flight-line', 'gallery', 'gallery-post', 'parapet', 'parapet-step', 'shade-edge', 'eave', 'eave-glaze', 'eave-gold', 'eave-azure', 'edge', 'slate-edge', 'slate-hip', 'tile-valley', 'tile-hip', 'rib-shade', 'rib', 'ridge', 'fire-wall', 'fire-coping', 'ridge-shade', 'verge', 'ridge-cap', 'ridge-straw', 'ridge-tile', 'dome-step', 'gilt-rib', 'oculus', 'cornice', 'gable-red', 'gable-blue', 'ridge-glaze', 'ridge-gold', 'ridge-azure', 'ridge-end', 'ridge-end-glaze', 'ridge-end-gold', 'ridge-end-azure', 'ridge-turf', 'ridge-slate', 'ridge-pale', 'ridge-wood', 'gable-plain', 'gable-pale', 'gable-paint-0', 'gable-paint-1', 'bank-turf', 'palisade', 'spirelet-shade', 'spirelet-0', 'spirelet-1', 'spirelet-2', 'eave-carved', 'gable-gilt', 'gable-carved', 'gable-head', 'gable-cross', 'smoke-shade', 'gable-post', 'smoke-hood', 'smoke-hole', 'knob-ring', 'knob', 'knob-pale', 'dormer-shade', 'dormer-0', 'dormer-1', 'dormer-2', 'dormer-face', 'dormer-face-fill', 'gablet', 'gablet-line', 'chimney-shade', 'chimney', 'stack', 'chimney-top', 'spire-shade', 'spire-base', 'spire-slate-0', 'spire-slate-1', 'spire-slate-2', 'spire-white-0', 'spire-white-1', 'spire-white-2', 'spire-edge', 'spire-tip',
    // A flat roof's own: rooms and stair heads on it, domes, towers, cloth, mats, jars and vines; kilns and dye vats in a yard; a door.
    'mat-0', 'mat-1', 'mat-2', 'jar', 'upper-shade', ...MATERIALS.slice(M.mudbrick, M.limewash + 1).map((m) => 'upper-' + m), 'upper-floor', 'upper-edge', 'door', 'tower-shade', 'turret', 'turret-top', 'merlon', 'dome-shade', 'dome-base', 'dome-0', 'dome-1', 'dome-2', 'dome-tile-0', 'dome-tile-1', 'dome-tile-2', 'kiln', 'kiln-mouth', 'vat-rim', 'vat-0', 'vat-1', 'vat-2', 'vat-3', 'vine', 'pergola', 'cloth-shade', 'hearth', 'ember', 'hide-frame', 'hide', 'hull-side', 'hull-in', 'hull-rib', 'bench', 'menhir', 'menhir-light', 'hay', 'hay-straw', 'shed-0', 'shed-1', 'shed-ridge', 'booth-0', 'booth-1', 'booth-2', 'booth-stripe', 'cloth-0', 'cloth-1', 'cloth-2', 'cloth-3', 'cloth-4', 'porch-0', 'porch-1', 'porch-2', 'porch-rib', 'altar', 'altar-fire', 'dolium', 'dolium-mouth', 'column-shade', 'sunshade-0', 'sunshade-1', 'sunshade-2', 'sunshade-3', 'cloth-fold', 'parasol-0', 'parasol-1', 'parasol-2', 'parasol-rib', 'pillar-red', 'pillar-dark', 'rack-pole', 'sign-shade', 'sign-0', 'sign-1', 'sign-2', 'sign-face', 'disc-rim', 'disc-0', 'disc-1', 'disc-2', 'pennant-0', 'pennant-1', 'lantern', 'lantern-light', 'burner', 'burner-top',
    'arcade', 'column', 'keep-top', 'crenel', 'curtain-walk', 'passage', 'spire-shadow', 'spire-0', 'spire-1', 'spire-2', 'plan-line', 'stall-table', 'goods-0', 'goods-1', 'goods-2', 'stall-0', 'stall-1', 'stall-2', 'stall-3', 'stall-4', 'stall-shade', 'stall-stripe', 'stall-ridge',
    'cart', 'cargo', 'crate', 'crate-top', 'barrel', 'barrel-top', 'sack', 'woodpile', 'log-end', 'wheel', 'crane-jib', 'crane-hook', 'log', 'stone', 'clamp', 'oar', 'boat', 'boat-dark', 'boat-red', 'boat-deck', 'thwart', 'cover', 'mat-cover', 'mat-rib', 'junk-sail-0', 'junk-sail-1', 'batten', 'skiff-0', 'skiff-1', 'skiff-2', 'skiff-deck', 'skiff-rim', 'prow', 'leaf-sail-0', 'leaf-sail-1', 'leaf-seam', 'square-sail-0', 'square-sail-1', 'sail-band', 'spar', 'sail', 'ram', 'mast',
    'glow-far', 'glow-near', 'lamp-rim', 'lamp', 'lamp-core', 'well-frame', 'well-basin', 'well', 'well-rim', 'well-spout', 'tree-0', 'tree-1', 'tree-2', 'tree-dark', 'tree-light', 'tree-3', 'palm-light', 'palm-heart', 'silver-dark', 'tree-5', 'silver-light', 'gold-dark', 'tree-6', 'gold-light', 'pine-dark', 'pine', 'pine-light', 'tree-4', 'bamboo-light', 'cypress-dark', 'tree-7', 'cypress-light', 'olive-dark', 'tree-8', 'olive-light', 'umbrella-dark', 'tree-9', 'umbrella-light', 'birch-dark', 'tree-10', 'birch-light', 'rowan-dark', 'tree-12', 'rowan-light', 'rowan-berry', 'spruce-dark', 'tree-11', 'spruce-light'];
  const STROKE = { plot: .22, edge: .28, ridge: .32, 'well-rim': .5, 'bed-row': .35, plank: .12, course: .1, 'course-thatch': .14, hatch: .12, hedge: .7, 'fence-shade': .5, 'fence-wall': .5, 'fence-mud': .55, 'fence-pale': .2, 'gallery-post': .16, parapet: .55, 'parapet-step': .14, 'dormer-face': .3, 'stall-stripe': .45, 'stall-ridge': .14,
    'garth-path': 1, 'precinct-wall': .9, tick: .14, tuft: .12, 'quay-joint': .08, 'quay-face': .3, 'shade-edge': .5, arcade: .3, 'curtain-walk': 1.1, 'plan-line': .14, 'log-end': .1, 'crane-jib': .4, thwart: .12, sail: .32,
    'flat-joint': .1, 'upper-edge': .16, door: .5, 'court-line': .14, pergola: .16, 'cloth-fold': .12, 'palm-plank': .1, 'mole-joint': .1, 'mole-edge': .55,
    'fence-coped': .8, 'fence-red': .8, 'fence-ochre': .8, 'fence-coping': .4, 'terrace-edge': .16, 'pond-rim': .5, 'tile-row': .13, eave: .16, 'eave-glaze': .34, 'eave-gold': .34, 'eave-azure': .34, 'fire-wall': .62, 'fire-coping': .2, 'ridge-shade': .62, verge: .24, 'ridge-cap': .4, 'ridge-straw': .8, 'ridge-glaze': .46, 'ridge-gold': .46, 'ridge-azure': .46, 'stage-plank': .1, 'pier-joint': .1, 'pier-edge': .5, 'parasol-rib': .07, 'mat-rib': .12, batten: .11, 'rack-pole': .12,
    'channel-bed': 1.3, channel: .85, 'channel-light': .3, 'slate-row': .1, 'slate-edge': .2, 'slate-hip': .2, 'rib-shade': .44, rib: .2, 'ridge-turf': .7, 'ridge-slate': .4, 'ridge-pale': .5, 'gablet-line': .12, 'spire-edge': .18,
    'rune-thin': .16, rune: .36, 'fence-white': .8, 'landing-plank': .1, 'jetty-joint': .1, 'jetty-edge': .5, 'pale-joint': .1, 'flight-line': .12, 'skiff-rim': .16, 'leaf-seam': .1,
    'vine-row': .5, 'tile-rib': .1, 'tile-valley': .3, 'tile-hip': .24, 'ridge-tile': .4, 'porch-rib': .1, stylobate: 1.1, 'dome-step': .12, cornice: .34, 'column-shade': .5,
    'threshing-straw': .12, 'threshing-edge': .5, 'mole-kerb': .55, 'seat-row': .1, 'seat-line': .26, 'seat-stair': .28, 'gilt-rib': .2, oar: .13, 'sail-band': .2, spar: .34,
    'log-dark': .48, 'log-pale': .48, 'log-seam': .1, wattle: .27, rail: .13, 'shingle-row': .1, 'shingle-dark': .34, 'shingle-pale': .34, 'board-seam': .09, 'turf-log': .24, 'ridge-wood': .32, 'gable-plain': .18, 'gable-pale': .24, 'gable-paint-0': .28, 'gable-paint-1': .28, 'gable-cross': .17, 'walk-seam': .08, 'hull-rib': .14, bench: .42,
    'floor-seam': .09, 'stage-kerb': .5, 'gable-gilt': .42, 'gable-carved': .44, 'eave-carved': .16, 'gable-head': .3, 'hay-straw': .14, 'shed-ridge': .2 };
  const INK = Object.fromEntries(INKS.map((n, i) => [n, i]));
  const ROOF = MATERIALS.map((m) => [0, 1, 2].map((t) => INK['roof-' + m + '-' + t]));
  const GROUND_INK = [INK['ground-court'], INK['ground-garden'], INK['ground-green'], INK['ground-yard'], INK['ground-earth'], INK['ground-scrub'], INK['ground-spoil'], INK['ground-quarry'], INK['ground-packed'], INK['court-brick'], INK['garden-lawn'], INK['garden-pond'], INK['ground-pale'], INK.apron, INK['ground-sand'], INK['ground-trodden'], INK['court-mud'], INK['court-soot'], INK['court-gravel']];
  const WORK_INK = [INK.log, INK.stone, INK.sawpit];
  const YARD_INK = [INK['yard-court'], INK['yard-garden'], INK['yard-garden'], INK['yard-beds'], INK['yard-earth'], INK['ground-packed'], INK['yard-pale'], INK['yard-sand'], INK['yard-trodden']];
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
   * `yards` draws what encloses a yard (walls, palings, hedges) and kitchen gardens as beds of soil with paths between them;
   * `roofDetail` draws stepped parapets, dormers, galleries, patches, shop awnings and the shadow of a taller house on a lower one.
   * The default is the accepted drawing the Lab shows. */
  const STYLE = { shadows: true, treeShadows: true, roofs: 'shaded', edges: 'lines', ridges: true, plots: 'lines', beds: true, courses: false, weather: false, hatch: false, stalls: true, coverage: 0, crowns: false, chimneys: false, hedges: false, awnings: false,
    props: false, ornaments: 'none', waterfront: 'none', boats: 'plain', ticks: false, shade: false, yards: false, roofDetail: false };
  /** A part's or tree's own small hash, for presentation choices that must not draw from any generation stream. */
  const hashOf = (i, salt) => (Math.imul((i + 1) ^ Math.imul(salt, 0x27d4eb2d), 0x9e3779b1) >>> 0) / 4294967296;
  L.FABRIC.INKS = INKS; L.FABRIC.STROKE = STROKE; L.FABRIC.DETAIL = DETAIL; L.FABRIC.STYLE = STYLE;
  /** Layers drawn in order beneath one another across all chunks: ground, shadows, roofs, trees. */
  L.FABRIC.LAYERS = 4;
  const range = (n) => { const a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = i; return a; };
  /** The surface of a public way by its class (1 lane, 2 street, 3 main), the prosperity of the City (0–3) and
   * whether it lies outside the City's walls: flagstone, cobbles, gravel or beaten earth. */
  L.streetSurface = function (cls, prosperity, extramural, theme) {
    if (theme) return L.FABRIC_THEMES[theme].surface(cls, prosperity, extramural);
    const p = Math.max(0, (prosperity | 0) - (extramural ? 2 : 0));
    if (cls >= 3) return p >= 3 ? 'flag' : p >= 1 ? 'cobble' : 'gravel';
    if (cls === 2) return p >= 2 ? 'cobble' : p === 1 ? 'gravel' : 'dirt';
    return p >= 3 ? 'cobble' : p === 2 ? 'gravel' : 'dirt';
  };
  /** Every item of a fabric as one chunk. Saga splits fabrics spatially (`L.fabricChunks`). */
  L.fabricAll = (F) => ({ grounds: range(F.grounds.kind.length), parcels: range(F.yard.length), parts: range(F.roof.length), trees: range(F.trees.length / 4), stalls: range(F.stallColour.length), carts: range(F.carts.length / 6), wells: range(F.wells.length / 3), docks: range(F.docks.length / 6), boats: range(F.boats.length / 6), cargo: range(F.cargo.length / 6), works: range((F.works || []).length / 6), clamps: range((F.clamps || []).length / 3), props: range((F.propKind || []).length), quays: range((F.quayEdges || []).length / 5), landmarks: range((F.landmarkKind || []).length), fences: range((F.fenceKind || []).length), casts: range(F.casts ? F.casts.offsets.length - 1 : 0) });
  /** Items grouped in square cells of `size` metres by where they stand, each with the box of everything it draws. */
  L.fabricChunks = function (F, size) {
    const cells = new Map(), get = (x, y) => { const k = Math.floor(x / size) + ',' + Math.floor(y / size); let c = cells.get(k); if (!c) { c = { grounds: [], parcels: [], parts: [], trees: [], stalls: [], carts: [], wells: [], docks: [], boats: [], cargo: [], works: [], clamps: [], props: [], quays: [], landmarks: [], fences: [], casts: [], box: [Infinity, Infinity, -Infinity, -Infinity] }; cells.set(k, c); } return c; };
    const grow = (c, x0, y0, x1, y1) => { const b = c.box; if (x0 < b[0]) b[0] = x0; if (y0 < b[1]) b[1] = y0; if (x1 > b[2]) b[2] = x1; if (y1 > b[3]) b[3] = y1; };
    const g = F.grounds;
    for (let i = 0; i < g.kind.length; i++) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let j = g.offsets[i]; j < g.offsets[i + 1]; j += 2) { const x = g.coords[j], y = g.coords[j + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } const c = get((x0 + x1) / 2, (y0 + y1) / 2); c.grounds.push(i); grow(c, x0, y0, x1, y1); }
    const rects = (arr, list, pad) => { for (let i = 0; i * 6 < arr.length; i++) { const o = i * 6, r = Math.hypot(arr[o + 4], arr[o + 5]) + pad, c = get(arr[o], arr[o + 1]); c[list].push(i); grow(c, arr[o] - r, arr[o + 1] - r, arr[o] + r, arr[o + 1] + r); } };
    rects(F.parcels, 'parcels', 0); rects(F.parts, 'parts', 6); rects(F.stalls, 'stalls', 0); rects(F.carts, 'carts', 0); rects(F.docks, 'docks', 2); rects(F.boats, 'boats', 2); rects(F.cargo, 'cargo', 0); if (F.works) rects(F.works, 'works', 0);
    // A crane's jib reaches over the water beyond its housing; a quay face is drawn along its stretch, a landmark's detail over its frame.
    if (F.props) rects(F.props, 'props', 7); if (F.landmarks) rects(F.landmarks, 'landmarks', 4);
    for (let i = 0; F.quayEdges && i * 5 < F.quayEdges.length; i++) { const Q = F.quayEdges, o = i * 5, c = get((Q[o] + Q[o + 2]) / 2, (Q[o + 1] + Q[o + 3]) / 2); c.quays.push(i); grow(c, Math.min(Q[o], Q[o + 2]) - 5, Math.min(Q[o + 1], Q[o + 3]) - 5, Math.max(Q[o], Q[o + 2]) + 5, Math.max(Q[o + 1], Q[o + 3]) + 5); }
    for (let i = 0; F.fences && i * 4 < F.fences.length; i++) { const A = F.fences, o = i * 4, c = get((A[o] + A[o + 2]) / 2, (A[o + 1] + A[o + 3]) / 2); c.fences.push(i); grow(c, Math.min(A[o], A[o + 2]) - 1, Math.min(A[o + 1], A[o + 3]) - 1, Math.max(A[o], A[o + 2]) + 1, Math.max(A[o + 1], A[o + 3]) + 1); }
    for (let i = 0; F.casts && i + 1 < F.casts.offsets.length; i++) { const A = F.casts.coords, a = F.casts.offsets[i], b = F.casts.offsets[i + 1]; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let j = a; j < b; j += 2) { x0 = Math.min(x0, A[j]); x1 = Math.max(x1, A[j]); y0 = Math.min(y0, A[j + 1]); y1 = Math.max(y1, A[j + 1]); } const c = get((x0 + x1) / 2, (y0 + y1) / 2); c.casts.push(i); grow(c, x0, y0, x1, y1); }
    for (let i = 0; i * 4 < F.trees.length; i++) { const x = F.trees[i * 4], y = F.trees[i * 4 + 1], r = F.trees[i * 4 + 2] * 1.6, c = get(x, y); c.trees.push(i); grow(c, x - r, y - r, x + r, y + r); }
    for (let i = 0; F.clamps && i * 3 < F.clamps.length; i++) { const x = F.clamps[i * 3], y = F.clamps[i * 3 + 1], r = F.clamps[i * 3 + 2] + .5, c = get(x, y); c.clamps.push(i); grow(c, x - r, y - r, x + r, y + r); }
    for (let i = 0; i * 3 < F.wells.length; i++) { const x = F.wells[i * 3], y = F.wells[i * 3 + 1], r = F.wells[i * 3 + 2] + 1, c = get(x, y); c.wells.push(i); grow(c, x - r, y - r, x + r, y + r); }
    const keys = [...cells.keys()].sort();
    return keys.map((key) => { const c = cells.get(key); return { grounds: Uint32Array.from(c.grounds), parcels: Uint32Array.from(c.parcels), parts: Uint32Array.from(c.parts), trees: Uint32Array.from(c.trees), stalls: Uint32Array.from(c.stalls), carts: Uint32Array.from(c.carts), wells: Uint32Array.from(c.wells), docks: Uint32Array.from(c.docks), boats: Uint32Array.from(c.boats), cargo: Uint32Array.from(c.cargo), works: Uint32Array.from(c.works), clamps: Uint32Array.from(c.clamps), props: Uint32Array.from(c.props), quays: Uint32Array.from(c.quays), landmarks: Uint32Array.from(c.landmarks), fences: Uint32Array.from(c.fences), casts: Uint32Array.from(c.casts), box: c.box }; });
  };
  /** Tile or thatch courses of one part: lines parallel to each eave, across the facet it bounds, `s` metres apart. */
  const courses = (Q, o, hu, hv, roof, cuts, s, emit) => {
    const line = (a, b, c, d) => { const p = quadPoint(Q, o, a, b), q = quadPoint(Q, o, c, d); emit(p[0], p[1], q[0], q[1]); };
    if (roof === R_.shed) { for (let t = -1 + s / hv; t < 1 - .3 * s / hv; t += s / hv) line(-1, t, 1, t); return; }
    const [r, h] = roofEnd(hu, hv, roof);
    for (let d = s; d < hv - s * .4; d += s) { const f = d / hv, e = h === 1 ? 1 - (1 - r) * f : h > 0 && f > 1 - h ? 1 - (1 - r) * (f - 1 + h) / h : 1;
      for (const side of [-1, 1]) { let from = -e; const t = side * (1 - f);
        for (const c of cuts) if (c[0] === side && f < c[3]) { const m = (c[1] + c[2]) / 2, g = f / c[3], a = c[1] + (m - c[1]) * g, b = c[2] + (m - c[2]) * g; if (a > from) line(from, t, a, t); from = Math.max(from, b); }
        if (from < e) line(from, t, e, t); }
      if (h > 0 && f < 1) { const u = 1 - (1 - r) * f; line(u, -h * (1 - f), u, h * (1 - f)); line(-u, -h * (1 - f), -u, h * (1 - f)); } }
    for (const c of cuts) { const m = (c[1] + c[2]) / 2, half = (c[2] - c[1]) / 2; for (let d = s; d < half * hu - s * .4; d += s) { const g = d / hu / half; line(c[1] + (m - c[1]) * g, c[0], c[1] + (m - c[1]) * g, c[0] * (1 - c[3] * g)); line(c[2] + (m - c[2]) * g, c[0], c[2] + (m - c[2]) * g, c[0] * (1 - c[3] * g)); } }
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
    // A theme draws its own roofs and fittings; the parts it shares with every City are drawn below.
    const theme = F.theme ? L.FABRIC_THEMES[F.theme] : null, own = theme && layer === 2 ? C.parts.filter((i) => F.roof[i] >= R_.flat) : null, parts = own && own.length ? C.parts.filter((i) => F.roof[i] < R_.flat) : C.parts;
    // A survey draws a footprint by its form: ordinary buildings, outbuildings and works, and landmarks.
    const planInk = (i) => { const form = F.buildings.form[F.owner[i]]; return form === 2 ? INK['plan-landmark'] : form === 0 ? INK.plan : INK['plan-minor']; };
    const Q = F.quads, NONE = [];
    const poly = (ink, i) => { const o = i * 8; sink.move(ink, Q[o], Q[o + 1]); for (let j = 2; j < 8; j += 2) sink.line(Q[o + j], Q[o + j + 1]); sink.close(); };
    const ringOf = (ink, ring) => { sink.move(ink, ring[0][0], ring[0][1]); for (let j = 1; j < ring.length; j++) sink.line(ring[j][0], ring[j][1]); sink.close(); };
    // The gables that run into a part's slopes: its building's wings behind it, and a cross-gable of its own to the street.
    const cutHeld = new Map(), cutsOf = (i) => { let held = cutHeld.get(i); if (!held) cutHeld.set(i, held = cutsAt(i)); return held; };
    const cutsAt = (i) => { const b = F.owner[i], first = F.buildings.first[b]; if (i !== first) return NONE; const roof = F.roof[i]; let out = NONE;
      if (roof !== R_.hip && roof !== R_.pyramid && roof !== R_.shed) for (let j = first + 1, end = first + F.buildings.count[b]; j < end; j++) { if (!F.joined[j]) continue; const p = i * 6, w = j * 6, l = P[p + 4], half = P[w + 5], at = (P[w] - P[p]) * P[p + 2] + (P[w + 1] - P[p + 1]) * P[p + 3], q = i * 8;
        const a = (Q[q + 6] - P[p]) * P[p + 2] + (Q[q + 7] - P[p + 1]) * P[p + 3], c = (Q[q + 4] - P[p]) * P[p + 2] + (Q[q + 5] - P[p + 1]) * P[p + 3], s = (v) => clamp((v - a) / (c - a || l) * 2 - 1, -1, 1); if (out === NONE) out = []; out.push([1, s(at - half), s(at + half), Math.min(.97, half / P[p + 5]), j]); }
      if (roof === R_.cross) { if (out === NONE) out = []; const l = P[i * 6 + 4], half = Math.min(P[i * 6 + 5] * (.6 + hashOf(i, 31) * .3), l * .42), m = (hashOf(i, 33) - .5) * 1.3 * (l - half) / l; out.push([-1, m - half / l, m + half / l, Math.min(.95, half / P[i * 6 + 5] * 1.05), -1]); }
      if (out.length > 1) out.sort((x, y) => x[1] - y[1]); return out; };
    // A part's outline, open where a wing's roof runs on into the slope before it.
    const edges = (ink, i) => { const o = i * 8, cuts = cutsOf(i); for (let e = 0; e < 4; e++) { if (e === 3 && F.joined[i]) continue; const a = e * 2, b = (e * 2 + 2) % 8, ax = Q[o + a], ay = Q[o + a + 1], bx = Q[o + b], by = Q[o + b + 1]; let from = 1;
        if (e === 2) for (const c of cuts.slice().reverse()) if (c[0] === 1) { if (c[2] < from) { const p = quadPoint(Q, o, from, 1), q = quadPoint(Q, o, c[2], 1); sink.seg(ink, p[0], p[1], q[0], q[1]); } from = Math.min(from, c[1]); }
        if (e !== 2 || from === 1 && !cuts.some((c) => c[0] === 1)) sink.seg(ink, ax, ay, bx, by); else if (from > -1) { const p = quadPoint(Q, o, from, 1), q = quadPoint(Q, o, -1, 1); sink.seg(ink, p[0], p[1], q[0], q[1]); } } };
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
    /** What tells one roof from the next close up: parapets, dormers, galleries, patches, and the marks of a trade. Every choice
     * is the part's own hash and every shape is set out over its true corners. */
    const roofDetail = () => {
      if (F.casts) for (const i of C.casts || []) { const a = F.casts.offsets[i], b = F.casts.offsets[i + 1], ring = []; for (let j = a; j < b; j += 2) ring.push([F.casts.coords[j], F.casts.coords[j + 1]]); ringOf(INK['roof-shade'], ring); }
      const close = k >= DETAIL.props, fine = k >= DETAIL.courses, tones = [INK['dormer-0'], INK['dormer-1'], INK['dormer-2']];
      for (const i of parts) {
        const b = F.owner[i], form = F.buildings.form[b], roof = F.roof[i], o = i * 6, q = i * 8; if (form === 2) continue;
        const ux = P[o + 2], uy = P[o + 3], hu = P[o + 4], hv = P[o + 5], at = (s, t) => quadPoint(Q, q, s, t), stroke = (ink, a, c) => sink.seg(ink, a[0], a[1], c[0], c[1]);
        if (roof === R_.stepped) for (const end of [-1, 1]) { const s = end * (1 - .28 / hu); stroke(INK.parapet, at(s, -1), at(s, 1)); if (fine) for (const t of [-.78, -.52, -.26, .26, .52, .78]) stroke(INK['parapet-step'], at(end * (1 - .56 / hu), t), at(end, t)); }
        if (!close || form === 1 && hu * hv < 6) continue;
        const fn = F.buildings.fn[b], first = F.buildings.first[b] === i, count = F.buildings.count[b], st = F.storeys[i], thatch = F.material[i] === M.thatch, civic = F.civicKind?.[b] || 0, cuts = cutsOf(i), [r] = roofEnd(hu, hv, roof);
        // Which way the street lies in this part's own frame: across its ridge (`side`) or at one end of it (`end`).
        const parcel = F.buildings.parcel[b]; let side = 0, end = 0;
        if (parcel >= 0) { const fx = F.parcels[parcel * 6 + 3], fy = -F.parcels[parcel * 6 + 2], along = fx * ux + fy * uy, across = -fx * uy + fy * ux; if (Math.abs(across) > Math.abs(along)) side = Math.sign(across); else end = Math.sign(along); }
        const front = (off, a) => { const p = side ? at(a, side) : at(end, a), f = parcel * 6; return [p[0] + F.parcels[f + 3] * off, p[1] - F.parcels[f + 2] * off]; }, breadth = side ? hu : hv;
        // A patched slope: newer or older covering in one place.
        if (hashOf(i, 61) < .3 && hu > 2.5) { const t = hashOf(i, 62) < .5 ? -1 : 1, s0 = -.8 + hashOf(i, 63) * 1.1, s1 = Math.min(.9, s0 + Math.min(.6, (1 + hashOf(i, 64) * 1.8) / hu)), t0 = .15 + hashOf(i, 65) * .3, t1 = Math.min(.9, t0 + .25 + hashOf(i, 66) * .3); if (roof !== R_.hip && roof !== R_.pyramid && !cuts.some((c) => c[0] === t && c[1] < s1 && c[2] > s0)) ringOf(INK[hashOf(i, 67) < .55 ? 'patch-light' : 'patch-dark'], [at(s0, t * t0), at(s1, t * t0), at(s1, t * t1), at(s0, t * t1)]); }
        // Dormers: small gabled windows in a slope, over the street first.
        const dormer = (s, t, w) => { const ds = w / hu, run = Math.min(.52, 1.9 / hv), a = at(s - ds, t * .8), e = at(s + ds, t * .8), m = at(s, t * .8), tip = at(s, t * (.8 - run)), l = at(s - ds, t * (.8 - run * .5)), g = at(s + ds, t * (.8 - run * .5));
          ringOf(INK['dormer-shade'], [a, l, tip, g, e].map(([x, y]) => [x - LIGHT[0] * .4, y - LIGHT[1] * .4])); ringOf(tones[L.roofTone(-ux, -uy)], [a, l, tip, m]); ringOf(tones[L.roofTone(ux, uy)], [m, tip, g, e]); stroke(INK['dormer-face'], a, e); };
        const inn = fn === FN.inn, housed = fn === FN.residential || fn === FN.shop || inn || civic === 3;
        if (housed && st >= 2 && hv > 2.2 && !thatch && roof !== R_.pyramid && form !== 1 && hashOf(i, 71) < (inn || civic === 3 ? 1 : .36)) for (const t of side ? (inn ? [-1, 1] : [side]) : hashOf(i, 72) < .5 ? [-1, 1] : [hashOf(i, 73) < .5 ? -1 : 1]) {
          const many = Math.max(1, Math.min(5, Math.round(hu * (inn ? .6 : .28 + hashOf(i, 74) * .3)))), room = r - 1.5 / hu; if (room > 0) for (let n = 0; n < many; n++) { const s = many === 1 ? (hashOf(i, 75) - .5) * room : -room + 2 * room * n / (many - 1); if (!cuts.some((c) => c[0] === t && c[1] - .9 / hu < s && c[2] + .9 / hu > s)) dormer(s, t, .72 + hashOf(i, 76) * .25); } }
        // A timber gallery along the yard: round an inn's court, and behind some taller houses.
        const court = count >= 4 && form === 0, bf = F.buildings.first[b];
        if (st >= 2 && hv > 2 && !thatch && (court || first && side && !cuts.some((c) => c[0] === 1) && hashOf(i, 81) < (inn ? 1 : .2))) { let t = -side;
          if (court) { let x = 0, y = 0; for (let j = bf; j < bf + 4; j++) { x += P[j * 6] / 4; y += P[j * 6 + 1] / 4; } t = -(x - P[o]) * uy + (y - P[o + 1]) * ux > 0 ? 1 : -1; }
          if (roof === R_.gable || roof === R_.cross || roof === R_.stepped || roof === R_.half) { const span = court ? Math.max(.3, 1 - 2 * hv / hu * (F.joined[i] ? .5 : 1)) : .92, d = Math.min(.5, 1.1 / hv); ringOf(INK.gallery, [at(-span, t * (1 - d)), at(span, t * (1 - d)), at(span, t), at(-span, t)]); stroke(INK['gallery-post'], at(-span, t * (1 - d)), at(span, t * (1 - d))); if (fine) for (let s = -span; s <= span + .01; s += 2.1 / hu) stroke(INK['gallery-post'], at(s, t * (1 - d)), at(s, t)); } }
        if (form === 1) continue;
        if (fn === FN.shop && first && parcel >= 0) { // A striped canvas over the counter on the street.
          const w = Math.min(.86, (2 + hashOf(i, 91) * 3) / breadth), hue = (hashOf(i, 92) * 5) | 0; ringOf(INK['stall-' + hue], [front(-.15, -w), front(-.15, w), front(1, w), front(1, -w)]); for (let a = -w; a < w; a += 1.1 / breadth) stroke(INK['stall-stripe'], front(-.1, a), front(.95, a)); stroke(INK['stall-ridge'], front(-.15, -w), front(-.15, w));
        } else if ((fn === FN.warehouse || civic === 4) && first && parcel >= 0) { // A hoist under its own hood at the street, and louvres along the ridge.
          const w = Math.min(.5, 1.15 / breadth); ringOf(INK['dormer-shade'], [front(-1.9, -w), front(-1.9, w), front(1.2, w), front(1.2, -w)]); ringOf(INK.gallery, [front(-2, -w), front(-2, w), front(.8, w), front(.8, -w)]); stroke(INK['gallery-post'], front(-2, 0), front(.8, 0)); for (const a of [-w, w]) stroke(INK['dormer-face'], front(-2, a), front(.8, a));
          for (let n = 0, many = Math.max(2, Math.round(hu / 2.6)); n < many; n++) { const s = r * (-.8 + 1.6 * n / (many - 1)), p = at(s, 0); quad(INK['chimney-shade'], [p[0] - LIGHT[0] * .4, p[1] - LIGHT[1] * .4, ux, uy, .62, .5], 0); quad(INK['dormer-face-fill'], [p[0], p[1], ux, uy, .6, .48], 0); stroke(INK['stall-stripe'], [p[0] - ux * .55, p[1] - uy * .55], [p[0] + ux * .55, p[1] + uy * .55]); }
        } else if (fn === FN.workshop && first) { // A broad smithy or kiln stack, its slope blackened.
          const s = (hashOf(i, 93) < .5 ? -1 : 1) * r * .5, t = hashOf(i, 94) < .5 ? -.3 : .3, p = at(s, t); ringOf(INK['patch-dark'], [at(s - 1.5 / hu, t - .35), at(s + 1.3 / hu, t - .3), at(s + 1.6 / hu, t + .4), at(s - 1.2 / hu, t + .45)]); quad(INK['chimney-shade'], [p[0] - LIGHT[0] * 1.2, p[1] - LIGHT[1] * 1.2, ux, uy, .85, .75], 0); quad(INK.chimney, [p[0], p[1], ux, uy, .85, .75], 0); quad(INK['chimney-top'], [p[0], p[1], ux, uy, .5, .4], 0);
        } else if (inn && first && parcel >= 0) { // Its sign on a bracket over the street.
          const a = (hashOf(i, 95) - .5) * 1.2; stroke(INK['gallery-post'], front(0, a), front(1.5, a)); const p = front(1.1, a); quad(INK['stall-3'], [p[0], p[1], ux, uy, .5, .32], 0);
        } else if (fn === FN.civic && civic < 3 && first) { // A leaded cupola on the ridge, and a court's columns to the street.
          const p = at(0, 0), w = Math.min(1.5, hv * .32); quad(INK['spire-shadow'], [p[0] - LIGHT[0] * w * .9, p[1] - LIGHT[1] * w * .9, ux, uy, w, w], 0); L.roofFacets(p[0], p[1], ux, uy, w, w, 2, facet([INK['spire-0'], INK['spire-1'], INK['spire-2']])); outline(INK.edge, [p[0], p[1], ux, uy, w, w], 0);
          if (civic === 2 && parcel >= 0) for (const a of [-.6, -.36, -.12, .12, .36, .6]) { const c = front(.35, a); sink.dot(INK.column, c[0], c[1], .32); }
        } else if (fn === FN.religious && roof === R_.pyramid) { // A chapel's leaded spire.
          const p = at(0, 0); L.roofFacets(p[0], p[1], ux, uy, hu * .72, hv * .72, 2, facet([INK['spire-0'], INK['spire-1'], INK['spire-2']])); outline(INK.edge, [p[0], p[1], ux, uy, hu * .72, hv * .72], 0);
        } else if (fn === FN.military) for (const s of [-.6, 0, .6]) for (const t of [-1, 1]) if (hv > 2.2 && roof !== R_.pyramid) dormer(s * r, t, .6);
      }
    };
    if (layer === 0) {
      const g = F.grounds;
      for (const i of C.grounds) { const o = g.offsets[i], e = g.offsets[i + 1]; sink.move(GROUND_INK[F.presentationGround?.[i] ?? g.kind[i]], g.coords[o], g.coords[o + 1]); for (let j = o + 2; j < e; j += 2) sink.line(g.coords[j], g.coords[j + 1]); sink.close(); }
      for (const i of C.works || []) if (F.workKind[i] === WORK.sawpit) quad(INK.sawpit, F.works, i * 6);
      if (theme) theme.draw(F, C, 0, k, sink, S, { INK, DETAIL, hashOf, quad, outline });
      // Yards are finer than a pixel at a distant reading; the block's own ground carries them.
      if (k >= DETAIL.facets) for (const i of C.parcels) quad(YARD_INK[F.presentationYard?.[i] ?? F.yard[i]] ?? INK['yard-court'], F.parcels, i * 6);
      // Kitchen-garden beds in rows down the plot; with `yards`, beds of soil at the back of it with paths between them.
      if (S.beds && k >= DETAIL.lines) for (const i of C.parcels) { if ((F.presentationYard?.[i] ?? F.yard[i]) !== YARD.beds) continue; const A = F.parcels, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux;
        if (S.yards) { const cross = hashOf(i, 41) < .45, u0 = -hu + .9, wide = 2 * hu - 1.8, v0 = hv * (-.05 + hashOf(i, 43) * .3), deep = hv - .9 - v0; if (wide < 1.6 || deep < 1.6) continue; const nu = Math.max(1, Math.round(wide / (2.6 + hashOf(i, 45) * 2.2))), nv = Math.max(1, Math.round(deep / (3.4 + hashOf(i, 47) * 2.4)));
          for (let a = 0; a < nu; a++) for (let b = 0; b < nv; b++) { const h = hashOf(i * 37 + a * 5 + b, 49); if (h < .22) continue; const bw = wide / nu - .7, bd = deep / nv - .7, x0 = u0 + a * wide / nu + .35, y0 = v0 + b * deep / nv + .35; if (bw < .7 || bd < .7) continue; const at = (u, v) => [cx + ux * u + vx * v, cy + uy * u + vy * v];
            ringOf(INK['bed-soil'], [at(x0, y0), at(x0 + bw, y0), at(x0 + bw, y0 + bd), at(x0, y0 + bd)]);
            if (k >= 1.6) for (let t = .35; t < (cross ? bd : bw) - .2; t += .8) { const p = cross ? at(x0 + .15, y0 + t) : at(x0 + t, y0 + .15), q = cross ? at(x0 + bw - .15, y0 + t) : at(x0 + t, y0 + bd - .15); sink.seg(INK['bed-row'], p[0], p[1], q[0], q[1]); } } continue; }
        for (let t = -hu + .9; t < hu - .4; t += 1.3) sink.seg(INK['bed-row'], cx + ux * t - vx * hv * .2, cy + uy * t - vy * hv * .2, cx + ux * t + vx * hv * .92, cy + uy * t + vy * hv * .92); }
      // Hedges round garden plots: the plot's whole edge, drawn just inside it.
      if (S.hedges && !S.yards && k >= DETAIL.lines) for (const i of C.parcels) { const y = F.presentationYard?.[i] ?? F.yard[i]; if (y !== YARD.garden && y !== YARD.beds) continue; const A = F.parcels, o = i * 6;
        const shrunk = [A[o], A[o + 1], A[o + 2], A[o + 3], Math.max(.3, A[o + 4] - .3), Math.max(.3, A[o + 5] - .3)]; outline(INK.hedge, shrunk, 0); }
      // Yard walls with their shadow, palings on posts, and hedges as uneven rows of leaf.
      if (S.yards && k >= .7) for (const i of C.fences || []) { if (F.fenceKind[i] === FENCE.pale && k < 1.5 || F.fenceKind[i] === FENCE.channel || F.fenceKind[i] >= FENCE.colonnade) continue; const A = F.fences, o = i * 4, ax = A[o], ay = A[o + 1], bx = A[o + 2], by = A[o + 3], kind = F.fenceKind[i], len = Math.hypot(bx - ax, by - ay), h = kind === FENCE.pale ? .3 : .5;
        if (k >= 1.5) sink.seg(INK['fence-shade'], ax - LIGHT[0] * h, ay - LIGHT[1] * h, bx - LIGHT[0] * h, by - LIGHT[1] * h);
        sink.seg(INK[kind === FENCE.wall ? 'fence-wall' : kind === FENCE.mud ? 'fence-mud' : kind >= FENCE.coped ? ['fence-coped', 'fence-red', 'fence-ochre', 'channel', 'fence-white'][kind - FENCE.coped] : kind === FENCE.pale ? 'fence-pale' : 'hedge'], ax, ay, bx, by); if (kind >= FENCE.coped && kind !== FENCE.white && k >= 1.1) sink.seg(INK['fence-coping'], ax, ay, bx, by);
        if (kind === FENCE.pale && k >= DETAIL.courses) for (let t = 0, n = Math.max(1, Math.round(len / 2.2)); t <= n; t++) sink.dot(INK['fence-post'], ax + (bx - ax) * t / n, ay + (by - ay) * t / n, .17);
        if (kind === FENCE.hedge && k >= 1.8) for (let t = 0, n = Math.max(1, Math.round(len / .95)); t <= n; t++) { const g = hashOf(i * 53 + t, 51), e = (g - .5) * .5; sink.dot(INK['hedge-leaf'], ax + (bx - ax) * t / n + e, ay + (by - ay) * t / n - e, .38 + g * .3); } }
      // Piers: plank decks over their pilings.
      if (theme?.decks) theme.decks(F, C, k, sink, S, { INK, DETAIL, quad, outline }); else for (const i of C.docks) quad(INK.deck, F.docks, i * 6);
      if (!theme?.decks && k >= DETAIL.facets) for (const i of C.docks) { const A = F.docks, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux;
        for (let t = -hu + 1.5; t < hu; t += 3.2) for (const sd of [-1, 1]) sink.dot(INK.piling, cx + ux * t + vx * sd * (hv + .15), cy + uy * t + vy * sd * (hv + .15), .4);
        if (k >= DETAIL.lines) for (let t = -hu + .55; t < hu; t += 1.1) sink.seg(INK.plank, cx + ux * t - vx * hv, cy + uy * t - vy * hv, cx + ux * t + vx * hv, cy + uy * t + vy * hv); }
      // A plot's sides and back; its front is the street line.
      if (k >= at(S.plots) && !(theme && S.yards)) for (const i of C.parcels) { const A = F.parcels, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux;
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
        if (S.waterfront === 'illustrated') { const [x, y] = at(len / 2, FACE - .38); quad(INK[theme?.quayside || 'quay-coping'], A6(x, y, ux, uy, len / 2, .38), 0);
          if (k >= DETAIL.courses) for (let t = .7; t < len; t += 1.4) { const p = at(t, FACE - .76), q = at(t, FACE); sink.seg(INK['quay-joint'], p[0], p[1], q[0], q[1]); } }
        const p = at(0, FACE), q = at(len, FACE); sink.seg(INK['quay-face'], p[0], p[1], q[0], q[1]);
        if (S.waterfront !== 'atlas' && k >= DETAIL.props) for (let t = 1.5 + hashOf(i, 5) * 4; t < len - 1; t += 7 + hashOf(i * 31 + Math.round(t), 9) * 5) { const [x, y] = at(t, FACE - 1.1); sink.dot(INK['mooring-post'], x, y, .26); if (S.waterfront === 'illustrated') sink.dot(INK['mooring-top'], x + LIGHT[0] * .07, y + LIGHT[1] * .07, .13); } }
    } else if (layer === 1) {
      if (k < DETAIL.facets && !cover) return;
      // With coverage, a distant wood's crowns and their shadows are its shading, pixel by pixel.
      if (S.treeShadows) for (const i of C.trees) { if (F.hiddenTrees?.[i]) continue; const T = F.trees, r = T[i * 4 + 2], x = T[i * 4] - LIGHT[0] * r * .55, y = T[i * 4 + 1] - LIGHT[1] * r * .55;
        // Under a quarter of a pixel a shadow's offset cannot show: the crown's own coverage is the wood's tone.
        if (cover && r * k < .6) { if (r * k >= .25) sink.splat(INK['tree-shadow'], x, y, r, r, Math.PI * r * r); } else if (theme && T[i * 4 + 3] >= 3 && S.crowns && k >= DETAIL.lines && r * k >= 3) theme.palm(sink, INK, x, y, r, i, true, T[i * 4 + 3]); else if (k >= DETAIL.facets) sink.dot(INK['tree-shadow'], x, y, r); }
      if (k < DETAIL.facets || !S.shadows) return;
      // A shadow falls away from the light by the building's height.
      for (const i of C.parts) { const o = i * 8, h = fall(F.storeys[i]); if (theme && F.roof[i] >= R_.flat) { theme.shadow(F, i, h, INK.shadow, sink); continue; } ringOf(INK.shadow, swept([[Q[o], Q[o + 1]], [Q[o + 2], Q[o + 3]], [Q[o + 4], Q[o + 5]], [Q[o + 6], Q[o + 7]]], -LIGHT[0] * h, -LIGHT[1] * h)); }
      if (S.awnings) for (const i of C.stalls) { const A = F.stalls, o = i * 6; quad(INK.shadow, [A[o] - LIGHT[0] * .7, A[o + 1] - LIGHT[1] * .7, A[o + 2], A[o + 3], A[o + 4], A[o + 5]], 0); }
      if (!theme?.decks) for (const i of C.docks) { const A = F.docks, o = i * 6, cx = A[o] - LIGHT[0] * 1.2, cy = A[o + 1] - LIGHT[1] * 1.2, ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], a = ux * hu, b = uy * hu, c = -uy * hv, d = ux * hv;
        sink.move(INK.shadow, cx - a - c, cy - b - d); sink.line(cx + a - c, cy + b - d); sink.line(cx + a + c, cy + b + d); sink.line(cx - a + c, cy - b + d); sink.close(); }
      // Goods and barrows cast a short shadow, a crane's housing a longer one.
      if (k >= DETAIL.props) for (const i of C.props || []) { const kind = F.propKind[i], crane = kind === PROP.crane; if (crane ? S.waterfront !== 'illustrated' : !S.props || kind > PROP.barrow) continue;
        const A = F.props, o = i * 6, h = crane ? 2.4 : .32, x = A[o] - LIGHT[0] * h, y = A[o + 1] - LIGHT[1] * h; if (kind === PROP.barrel) sink.dot(INK.shadow, x, y, A[o + 4]); else quad(INK.shadow, A6(x, y, A[o + 2], A[o + 3], A[o + 4], A[o + 5]), 0); }
    } else if (layer === 2) {
      const plan = S.roofs === 'plan', flat = S.roofs === 'flat';
      if (theme) theme.draw(F, C, 2, k, sink, S, { own: own || [], INK, ROOF, DETAIL, hashOf, planInk, poly, quad, outline, splat: cover ? splat : null, edgesFrom: at(S.edges) });
      // A distant reading draws each roof in its covering's middle tone: together they colour the built-up ground. With coverage,
      // each pixel takes the share of it that roofs cover, so sub-pixel roofs read as the mass they form, not as speckle.
      if (k < DETAIL.facets) { for (const i of parts) { const ink = plan ? planInk(i) : ROOF[F.material[i]][1]; if (cover) splat(ink, P, i * 6); else poly(ink, i); } return; }
      if (plan || flat) for (const i of parts) poly(plan ? planInk(i) : ROOF[F.material[i]][1], i);
      else for (const i of parts) { const o = i * 6; L.roofOver(Q, i * 8, P[o + 2], P[o + 3], P[o + 4], P[o + 5], F.roof[i], k >= DETAIL.lines ? cutsOf(i) : NONE, facet(ROOF[F.material[i]])); }
      // Weathering: a light, dark, warm or cool wash on some roofs, by the part's own index, so neighbouring roofs of one covering differ.
      if (S.weather && !plan) for (const i of parts) { const w = (Math.imul(i + 1, 0x9e3779b1) >>> 0) % 14; if (w < 8) poly(INK[['weather-light', 'weather-dark', 'weather-warm', 'weather-cool'][w & 3]], i); }
      if (S.courses && !plan && k >= DETAIL.courses) for (const i of parts) { const o = i * 6, thatch = F.material[i] === M.thatch, ink = thatch ? INK['course-thatch'] : INK.course;
        courses(Q, i * 8, P[o + 4], P[o + 5], F.roof[i], cutsOf(i), thatch ? 1.25 : .8, (ax, ay, bx, by) => sink.seg(ink, ax, ay, bx, by)); }
      // Landmark footprints hatched across their parts.
      if (S.hatch && k >= DETAIL.lines) for (const i of parts) { if (F.buildings.form[F.owner[i]] !== 2) continue; const o = i * 6, cx = P[o], cy = P[o + 1], ux = P[o + 2], uy = P[o + 3], hu = P[o + 4], hv = P[o + 5], vx = -uy, vy = ux;
        for (let t = -hu + 1.2; t < hu; t += 1.6) sink.seg(INK.hatch, cx + ux * t - vx * hv, cy + uy * t - vy * hv, cx + ux * t + vx * hv, cy + uy * t + vy * hv); }
      if (k >= at(S.edges)) for (const i of parts) edges(INK.edge, i);
      if (S.ridges && !plan && k >= DETAIL.lines) for (const i of parts) { const o = i * 6; L.roofOver(Q, i * 8, P[o + 2], P[o + 3], P[o + 4], P[o + 5], F.roof[i], cutsOf(i), () => {}, (a, b) => sink.seg(INK.ridge, a[0], a[1], b[0], b[1])); }
      if (S.roofDetail && !plan && !flat && k >= DETAIL.lines) roofDetail();
      // Chimneys: on about one roof in three, a stack on the ridge a third of the way along it.
      if (S.chimneys && !plan && k >= DETAIL.props) for (const i of parts) { const o = i * 6, hu = P[o + 4], hv = P[o + 5]; if (hu * hv < 9 || F.roof[i] === R_.shed || F.buildings.form[F.owner[i]] === 1 || F.material[i] === M.thatch && hashOf(i, 7) > .2 || hashOf(i, 7) > .5) continue;
        const [r] = roofEnd(hu, hv, F.roof[i]), many = hu > 7 && hashOf(i, 13) < .4 ? 2 : 1;
        for (let n = 0; n < many; n++) { const s = (n ? -1 : 1) * (hashOf(i, 11) < .5 ? -1 : 1) * r * (.45 + hashOf(i, 15 + n) * .4), [cx, cy] = quadPoint(Q, i * 8, s, (hashOf(i, 17) - .5) * .3), w = .42 + hashOf(i, 19) * .22;
          if (S.roofDetail) quad(INK['chimney-shade'], [cx - LIGHT[0] * .7, cy - LIGHT[1] * .7, P[o + 2], P[o + 3], w, .42], 0);
          quad(INK.chimney, [cx, cy, P[o + 2], P[o + 3], w, .42], 0); if (k >= DETAIL.courses) sink.dot(INK['chimney-top'], cx, cy, .18); } }
      // An atlas's shaded edges: the sides of each footprint that face away from the light, drawn just outside it.
      if (S.shade && k >= DETAIL.lines) for (const i of parts) { const o = i * 8;
        for (let e = 0; e < 8; e += 2) { const ax = Q[o + e], ay = Q[o + e + 1], bx = Q[o + (e + 2) % 8], by = Q[o + (e + 3) % 8], l = Math.hypot(bx - ax, by - ay) || 1, nx = (by - ay) / l, ny = (ax - bx) / l; if (nx * LIGHT[0] + ny * LIGHT[1] > -.2 || e === 6 && F.joined[i]) continue;
          sink.seg(INK['shade-edge'], ax + nx * .25, ay + ny * .25, bx + nx * .25, by + ny * .25); } }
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
      if (k >= DETAIL.lines) for (const i of parts) {
        const b = F.owner[i], fn = F.buildings.fn[b]; if (fn === FN.residential || fn === FN.outbuilding || F.roof[i] === R_.shed || S.roofDetail && !plan && !flat && F.buildings.form[b] !== 2) continue;
        const o=i*6, x=P[o], y=P[o+1], ux=P[o+2], uy=P[o+3], hu=P[o+4], hv=P[o+5];
        if (Math.min(hu,hv)*k < 2 || Math.min(hu,hv)<1) continue;
        const point=(a,b)=>quadPoint(Q,i*8,a,b);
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
      const awned = !theme?.stalls; if (S.stalls && !awned) theme.stalls(F, C, k, sink, S, { INK, DETAIL, hashOf, quad });
      if (S.stalls && awned && S.awnings && k >= DETAIL.lines) for (const i of C.stalls) { const A = F.stalls, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux, tx = cx + vx * (hv + .45), ty = cy + vy * (hv + .45);
        quad(INK['stall-table'], [tx, ty, ux, uy, hu * .8, .42], 0);
        if (k >= DETAIL.courses) for (let t = -hu * .7; t < hu * .7; t += .55) { const g = hashOf(i * 31 + Math.round(t * 4), 17); if (g < .7) sink.dot(INK['goods-' + ((g * 10) % 3 | 0)], tx + ux * t, ty + uy * t, .16 + g * .08); } }
      if (S.stalls && awned) for (const i of C.stalls) quad(INK['stall-' + F.stallColour[i]], F.stalls, i * 6);
      // Awnings close up: a pitched canvas whose side away from the light is in shade, a ridge along it, stripes on about one
      // stall in four, and a table of goods before its front (its left side).
      if (S.stalls && awned && S.awnings && k >= DETAIL.lines) for (const i of C.stalls) { const A = F.stalls, o = i * 6, cx = A[o], cy = A[o + 1], ux = A[o + 2], uy = A[o + 3], hu = A[o + 4], hv = A[o + 5], vx = -uy, vy = ux;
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
        if (theme?.boat && S.boats === 'varied' && k >= DETAIL.lines) { theme.boat(F, i, k, sink, { INK, DETAIL, hashOf, quad }); continue; }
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
        if (theme && T[i * 4 + 3] >= 3) { theme.palm(sink, INK, x, y, r, i, false, T[i * 4 + 3]); continue; }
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
