/* eslint-disable */
// Saga City Structure Lab, Phase A (geography): river, hills, marsh and the
// raster fields every later phase reads.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['terrain'] = initialise;
  const GM = L.geom;

  L.buildTerrain = function (cfg, rnd, seed) {
    const W = cfg.W, H = cfg.H, c = cfg.cell;
    const nx = Math.round(W / c), ny = Math.round(H / c), n = nx * ny;
    const T = {
      W, H, c, nx, ny, n,
      water: new Uint8Array(n), marsh: new Uint8Array(n), steep: new Uint8Array(n),
      slopeN: new Float32Array(n), elev: new Float32Array(n), hv: new Float32Array(n),
      riverDist: new Float32Array(n).fill(999), riverIdx: new Int16Array(n),
      bank: new Int16Array(n),
    };
    T.idx = (x, y) => {
      const i = Math.floor(x / c), j = Math.floor(y / c);
      return i < 0 || j < 0 || i >= nx || j >= ny ? -1 : j * nx + i;
    };
    T.cx = (i) => ((i % nx) + 0.5) * c;
    T.cy = (i) => (Math.floor(i / nx) + 0.5) * c;
    T.canDev = (i) => !T.water[i] && !T.marsh[i] && !T.steep[i];

    // River: a gently meandering line through the map, rotated by a seed angle.
    const phi = rnd.range(-0.42, 0.42);
    const A1 = H * rnd.range(0.07, 0.13), l1 = W * rnd.range(0.75, 1.1), p1 = rnd.range(0, 6.283);
    const A2 = H * rnd.range(0.02, 0.04), l2 = W * rnd.range(0.28, 0.4), p2 = rnd.range(0, 6.283);
    const hw0 = cfg.riverHalfWidth * rnd.range(0.85, 1.15), l3 = W * rnd.range(0.4, 0.7), p3 = rnd.range(0, 6.283);
    const yoff = H * rnd.range(-0.04, 0.04);
    const wave = (s) => A1 * Math.sin((6.283 * s) / l1 + p1) + A2 * Math.sin((6.283 * s) / l2 + p2);
    const v0 = wave(W / 2);
    const cs = Math.cos(phi), sn = Math.sin(phi);
    const R = [];
    for (let s = -0.45 * W; s <= 1.45 * W; s += 20) {
      const u = s - W / 2;
      const v = wave(s) - v0;
      R.push({
        x: W / 2 + u * cs - v * sn,
        y: H / 2 + yoff + u * sn + v * cs,
        hw: hw0 * (1 + 0.2 * Math.sin((6.283 * s) / l3 + p3)),
        tx: 0, ty: 0,
      });
    }
    for (let k = 0; k < R.length; k++) {
      const a = R[Math.max(k - 1, 0)], b = R[Math.min(k + 1, R.length - 1)];
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      R[k].tx = (b.x - a.x) / d; R[k].ty = (b.y - a.y) / d;
    }
    T.river = { pts: R };

    const best = new Float32Array(n).fill(1e9);
    const MARGIN = 440;
    for (let k = 0; k + 1 < R.length; k++) {
      const a = R[k], b = R[k + 1];
      const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - MARGIN) / c)), i1 = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x) + MARGIN) / c));
      const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - MARGIN) / c)), j1 = Math.min(ny - 1, Math.floor((Math.max(a.y, b.y) + MARGIN) / c));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const q = j * nx + i;
          const d = GM.ptSeg((i + 0.5) * c, (j + 0.5) * c, a.x, a.y, b.x, b.y);
          if (d.d < best[q]) {
            best[q] = d.d;
            T.riverIdx[q] = k;
            T.riverDist[q] = d.d - (a.hw + (b.hw - a.hw) * d.t);
          }
        }
      }
    }
    for (let i = 0; i < n; i++) T.water[i] = T.riverDist[i] < 0 ? 1 : 0;

    // Banks: connected land on either side of the water.
    let label = 0;
    for (let s = 0; s < n; s++) {
      if (T.water[s] || T.bank[s]) continue;
      label++;
      const stack = [s];
      T.bank[s] = label;
      while (stack.length) {
        const q = stack.pop();
        const x = q % nx, y = (q / nx) | 0;
        if (x > 0 && !T.water[q - 1] && !T.bank[q - 1]) { T.bank[q - 1] = label; stack.push(q - 1); }
        if (x < nx - 1 && !T.water[q + 1] && !T.bank[q + 1]) { T.bank[q + 1] = label; stack.push(q + 1); }
        if (y > 0 && !T.water[q - nx] && !T.bank[q - nx]) { T.bank[q - nx] = label; stack.push(q - nx); }
        if (y < ny - 1 && !T.water[q + nx] && !T.bank[q + nx]) { T.bank[q + nx] = label; stack.push(q + nx); }
      }
    }

    // Hills: a few rounded rises kept away from the river and the map centre.
    const hills = [];
    for (let tries = 0; tries < 80 && hills.length < cfg.hills; tries++) {
      const x = rnd.range(0.04 * W, 0.96 * W), y = rnd.range(0.04 * H, 0.96 * H);
      const sg = rnd.range(130, 200) * cfg.hillScale;
      const h = sg * rnd.range(0.15, 0.19);
      const i = T.idx(x, y);
      if (T.riverDist[i] < sg * 1.9 + 60) continue;
      if (Math.hypot(x - W / 2, y - H / 2) < 0.2 * W + sg) continue;
      if (hills.some((o) => Math.hypot(o.x - x, o.y - y) < o.sg + sg + 150)) continue;
      hills.push({ x, y, sg, h });
    }
    T.hills = hills;
    const nz = L.noise(seed * 3 + 5), nz2 = L.noise(seed * 3 + 6), mz = L.noise(seed * 3 + 9);
    const top = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const x = T.cx(i), y = T.cy(i);
      const wx = x + (nz(x / 300, y / 300, 2) - 0.5) * 140, wy = y + (nz2(x / 300, y / 300, 2) - 0.5) * 140;
      let hv = 0;
      for (const o of hills) {
        const e = Math.exp(-((wx - o.x) ** 2 + (wy - o.y) ** 2) / (2 * o.sg * o.sg));
        hv += o.h * e;
        if (e > 0.62) top[i] = 1;
      }
      T.hv[i] = hv;
      T.elev[i] = hv + Math.min(T.riverDist[i], 400) * 0.006 + nz(x / 180, y / 180, 2) * 1.5;
    }
    const THR = 0.075;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const q = j * nx + i;
        const gx = (T.elev[j * nx + Math.min(i + 1, nx - 1)] - T.elev[j * nx + Math.max(i - 1, 0)]) / (2 * c);
        const gy = (T.elev[Math.min(j + 1, ny - 1) * nx + i] - T.elev[Math.max(j - 1, 0) * nx + i]) / (2 * c);
        T.slopeN[q] = Math.hypot(gx, gy) / THR;
        T.steep[q] = !T.water[q] && (T.slopeN[q] > 1 || top[q]) ? 1 : 0;
      }
    }

    // Marsh: low wet ground in patches beside the river.
    if (cfg.marsh) {
      for (let i = 0; i < n; i++) {
        if (T.water[i] || T.steep[i] || T.riverDist[i] > 150) continue;
        if (mz(T.cx(i) / 380, T.cy(i) / 380, 2) > 0.6) T.marsh[i] = 1;
      }
    }
    return T;
  };
})();
