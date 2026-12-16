/* eslint-disable */
// Saga City Structure Lab: seeded randomness, value noise and a binary heap.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['util'] = initialise;

  // Deterministic generator (mulberry32) with a few helpers.
  L.rng = function (seed) {
    let a = seed >>> 0;
    const f = function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    f.range = (lo, hi) => lo + (hi - lo) * f();
    f.int = (lo, hi) => lo + Math.floor(f() * (hi - lo + 1));
    return f;
  };

  // A 32-bit hash of a seed and integers. Imported generation draws local
  // randomness from position (`L.localRng`), so a larger or smaller calibration
  // pass, or a nearby Profile change, reshapes the City locally rather than
  // reshuffling every later draw. Synthetic presets keep their sequential streams.
  L.hash = function (seed, ...values) {
    let h = Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b);
    for (const v of values) { h = Math.imul(h ^ (v | 0), 0xcc9e2d51); h = (h << 15) | (h >>> 17); h = Math.imul(h, 0x1b873593) ^ 0xe6546b64; }
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
    return h >>> 0;
  };
  L.localRng = (seed, x, y, k) => L.rng(L.hash(seed, Math.round(x), Math.round(y), k));

  // Seeded value noise, 0..1, with a small octave sum.
  L.noise = function (seed) {
    const h = (x, y) => {
      let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
      n = Math.imul(n ^ (n >>> 13), 1274126177);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };
    const one = (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y);
      const fx = x - xi, fy = y - yi;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
    return (x, y, oct) => {
      let s = 0, amp = 1, tot = 0;
      for (let o = 0; o < (oct || 1); o++) {
        s += amp * one(x, y); tot += amp; amp *= 0.5; x = x * 2 + 17.3; y = y * 2 + 9.1;
      }
      return s / tot;
    };
  };

  L.Heap = class {
    constructor() { this.k = []; this.v = []; this.key = 0; }
    get size() { return this.k.length; }
    push(key, val) {
      const k = this.k, v = this.v;
      let i = k.length;
      k.push(key); v.push(val);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (k[p] <= key) break;
        k[i] = k[p]; v[i] = v[p]; i = p;
      }
      k[i] = key; v[i] = val;
    }
    pop() {
      const k = this.k, v = this.v;
      const top = v[0];
      this.key = k[0];
      const lk = k.pop(), lv = v.pop();
      const n = k.length;
      if (n) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= n) break;
          if (c + 1 < n && k[c + 1] < k[c]) c++;
          if (k[c] >= lk) break;
          k[i] = k[c]; v[i] = v[c]; i = c;
        }
        k[i] = lk; v[i] = lv;
      }
      return top;
    }
  };
})();
