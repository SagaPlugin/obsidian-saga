/* eslint-disable */
// Saga City Structure Lab: plain 2D geometry helpers. Polygons are arrays of [x, y].
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['geom'] = initialise;
  const G = (L.geom = {});

  // Intersection of segments AB and CD, or null. t runs along AB, u along CD.
  G.segInt = function (ax, ay, bx, by, cx, cy, dx, dy) {
    const rx = bx - ax, ry = by - ay, sx = dx - cx, sy = dy - cy;
    const den = rx * sy - ry * sx;
    if (Math.abs(den) < 1e-9) return null;
    const qx = cx - ax, qy = cy - ay;
    const t = (qx * sy - qy * sx) / den, u = (qx * ry - qy * rx) / den;
    if (t < 0 || t > 1 || u < 0 || u > 1) return null;
    return { t, u, x: ax + rx * t, y: ay + ry * t };
  };

  // Closest point on segment AB to P.
  G.ptSeg = function (px, py, ax, ay, bx, by) {
    const vx = bx - ax, vy = by - ay;
    const l2 = vx * vx + vy * vy;
    let t = l2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const x = ax + vx * t, y = ay + vy * t;
    return { d: Math.hypot(px - x, py - y), t, x, y };
  };

  G.area = function (p) {
    let s = 0;
    for (let i = 0, n = p.length; i < n; i++) {
      const a = p[i], b = p[(i + 1) % n];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return s / 2;
  };

  G.perimeter = function (p) {
    let s = 0;
    for (let i = 0, n = p.length; i < n; i++) {
      const a = p[i], b = p[(i + 1) % n];
      s += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return s;
  };

  G.centroid = function (p) {
    let x = 0, y = 0, s = 0;
    for (let i = 0, n = p.length; i < n; i++) {
      const a = p[i], b = p[(i + 1) % n];
      const w = a[0] * b[1] - b[0] * a[1];
      x += (a[0] + b[0]) * w; y += (a[1] + b[1]) * w; s += w;
    }
    if (Math.abs(s) < 1e-9) return [p[0][0], p[0][1]];
    return [x / (3 * s), y / (3 * s)];
  };

  G.pip = function (x, y, p) {
    let inside = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const xi = p[i][0], yi = p[i][1], xj = p[j][0], yj = p[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };

  G.distPoly = function (x, y, p) {
    let d = Infinity;
    for (let i = 0, n = p.length; i < n; i++) {
      const a = p[i], b = p[(i + 1) % n];
      const r = G.ptSeg(x, y, a[0], a[1], b[0], b[1]).d;
      if (r < d) d = r;
    }
    return d;
  };

  // Douglas-Peucker on an open polyline.
  G.simplify = function (pts, tol) {
    if (pts.length < 3) return pts.slice();
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [i, j] = stack.pop();
      let worst = -1, wd = tol;
      for (let k = i + 1; k < j; k++) {
        const d = G.ptSeg(pts[k][0], pts[k][1], pts[i][0], pts[i][1], pts[j][0], pts[j][1]).d;
        if (d > wd) { wd = d; worst = k; }
      }
      if (worst > 0) { keep[worst] = 1; stack.push([i, worst], [worst, j]); }
    }
    return pts.filter((_, k) => keep[k]);
  };

  G.simplifyClosed = function (loop, tol) {
    if (loop.length < 5) return loop.slice();
    let far = 0, fd = -1;
    for (let k = 1; k < loop.length; k++) {
      const d = Math.hypot(loop[k][0] - loop[0][0], loop[k][1] - loop[0][1]);
      if (d > fd) { fd = d; far = k; }
    }
    const a = G.simplify(loop.slice(0, far + 1), tol);
    const b = G.simplify(loop.slice(far).concat([loop[0]]), tol);
    return a.slice(0, -1).concat(b.slice(0, -1));
  };

  G.chaikin = function (pts, iters, closed) {
    let p = pts;
    for (let it = 0; it < iters; it++) {
      const out = [];
      const n = p.length;
      if (!closed) out.push(p[0]);
      for (let i = 0; i < (closed ? n : n - 1); i++) {
        const a = p[i], b = p[(i + 1) % n];
        out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
        out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
      }
      if (!closed) out.push(p[n - 1]);
      p = out;
    }
    return p;
  };

  // Marching squares over a lattice of nx * ny samples placed at cell centres.
  // Values outside the lattice count as below the level, so every loop closes.
  // win = [i0, j0, i1, j1] optionally limits the scanned lattice range.
  G.contourLoops = function (nx, ny, val, level, cell, win) {
    const i0 = win ? Math.max(-1, win[0] - 1) : -1, j0 = win ? Math.max(-1, win[1] - 1) : -1;
    const i1 = win ? Math.min(nx - 1, win[2]) : nx - 1, j1 = win ? Math.min(ny - 1, win[3]) : ny - 1;
    const W2 = nx + 2;
    const v = (i, j) => (i < 0 || j < 0 || i >= nx || j >= ny ? level - 1 : val(i, j));
    const pts = new Map(), adj = new Map();
    const link = (a, b) => {
      let s = adj.get(a); if (!s) { s = []; adj.set(a, s); } s.push(b);
      s = adj.get(b); if (!s) { s = []; adj.set(b, s); } s.push(a);
    };
    const f = (p, q) => (level - p) / (q - p);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const a = v(i, j), b = v(i + 1, j), c = v(i + 1, j + 1), d = v(i, j + 1);
        const idx = (a >= level ? 1 : 0) | (b >= level ? 2 : 0) | (c >= level ? 4 : 0) | (d >= level ? 8 : 0);
        if (idx === 0 || idx === 15) continue;
        const base = (j + 1) * W2 + (i + 1);
        const x0 = (i + 0.5) * cell, y0 = (j + 0.5) * cell;
        const T = () => { const k = base * 2; if (!pts.has(k)) pts.set(k, [x0 + f(a, b) * cell, y0]); return k; };
        const Lf = () => { const k = base * 2 + 1; if (!pts.has(k)) pts.set(k, [x0, y0 + f(a, d) * cell]); return k; };
        const R = () => { const k = (base + 1) * 2 + 1; if (!pts.has(k)) pts.set(k, [x0 + cell, y0 + f(b, c) * cell]); return k; };
        const B = () => { const k = (base + W2) * 2; if (!pts.has(k)) pts.set(k, [x0 + f(d, c) * cell, y0 + cell]); return k; };
        switch (idx) {
          case 1: case 14: link(Lf(), T()); break;
          case 2: case 13: link(T(), R()); break;
          case 3: case 12: link(Lf(), R()); break;
          case 4: case 11: link(R(), B()); break;
          case 6: case 9: link(T(), B()); break;
          case 7: case 8: link(Lf(), B()); break;
          case 5: link(Lf(), T()); link(R(), B()); break;
          case 10: link(T(), R()); link(Lf(), B()); break;
        }
      }
    }
    const seen = new Set(), loops = [];
    for (const start of adj.keys()) {
      if (seen.has(start)) continue;
      const loop = [];
      let cur = start;
      while (cur !== undefined) {
        seen.add(cur);
        loop.push(pts.get(cur));
        cur = adj.get(cur).find((k) => !seen.has(k));
      }
      if (loop.length >= 3) loops.push(loop);
    }
    return loops;
  };
  // One physical contour clipper for Region extraction, City geography and
  // independent-land proof. Subtraction handles lake islands/frame corridors.
  L.geom.clipAreas = function(source, complement=false, subtract=[]) {
    const G=L.geom,edges=[],border=[[0,0],[1,0],[1,1],[0,1]],snap=p=>p.map(v=>Math.round(Math.max(0,Math.min(1,v))*1e9)/1e9);
    const frame=p=>p.some(v=>v===0||v===1),key=p=>p.join(','),perimeter=p=>p[1]===0?p[0]:p[0]===1?1+p[1]:p[1]===1?3-p[0]:4-p[1];
    const contains=(p,aa)=>aa.some(a=>G.pip(...p,a.outer)&&!a.holes.some(h=>G.pip(...p,h))),occupied=p=>contains(p,source)&&!contains(p,subtract);
    for(const [negative,areas]of [[false,source],[true,subtract]])for(const area of areas)for(const [i,ring]of [area.outer,...area.holes].entries()) {
      const positive=(i===0)!==negative,oriented=(G.area(ring)>0)===positive?ring:[...ring].reverse();
      for(let k=0;k<oriented.length;k++) {
        const a=oriented[k],b=oriented[(k+1)%oriented.length],dx=b[0]-a[0],dy=b[1]-a[1];let lo=0,hi=1,valid=true;
        for(const [p,q]of [[-dx,a[0]],[dx,1-a[0]],[-dy,a[1]],[dy,1-a[1]]]){if(Math.abs(p)<1e-15){if(q<0)valid=false;continue;}const t=q/p;if(p<0)lo=Math.max(lo,t);else hi=Math.min(hi,t);}
        if(!valid||hi-lo<1e-12)continue;
        const p=snap([a[0]+dx*lo,a[1]+dy*lo]),q=snap([a[0]+dx*hi,a[1]+dy*hi]);if(key(p)===key(q))continue;
        if(frame(p))border.push(p);if(frame(q))border.push(q);
        if(p[0]===q[0]&&(p[0]===0||p[0]===1)||p[1]===q[1]&&(p[1]===0||p[1]===1))continue;
        edges.push(complement?[q,p]:[p,q]);
      }
    }
    const ordered=[...new Map(border.map(p=>[key(p),p])).values()].sort((a,b)=>perimeter(a)-perimeter(b));
    for(let k=0;k<ordered.length;k++) {
      const a=ordered[k],b=ordered[(k+1)%ordered.length],mid=[(a[0]+b[0])/2,(a[1]+b[1])/2];
      if(mid[0]===0)mid[0]=1e-8;if(mid[0]===1)mid[0]=1-1e-8;if(mid[1]===0)mid[1]=1e-8;if(mid[1]===1)mid[1]=1-1e-8;
      if(occupied(mid)!==complement)edges.push([a,b]);
    }
    const outgoing=new Map();for(const e of edges){const k=key(e[0]);if(!outgoing.has(k))outgoing.set(k,[]);outgoing.get(k).push(e);}
    const loops=[];
    while(outgoing.size) {
      const start=outgoing.values().next().value[0][0],ring=[];let at=start;
      do{const list=outgoing.get(key(at));if(!list?.length||ring.length>edges.length)throw new Error('Inherited City shoreline does not close. No geography was guessed.');if(list.length!==1)throw new Error('Inherited City shoreline has ambiguous touching components.');const e=list.pop();outgoing.delete(key(at));ring.push(at);at=e[1];}while(key(at)!==key(start));
      if(ring.length>=3&&Math.abs(G.area(ring))>1e-12)loops.push(ring);
    }
    const outer=loops.filter(r=>G.area(r)>0),holes=loops.filter(r=>G.area(r)<0);
    return outer.map(r=>({outer:r,holes:holes.filter(h=>G.pip(...h[0],r)&&!outer.some(o=>o!==r&&Math.abs(G.area(o))<Math.abs(G.area(r))&&G.pip(...h[0],o)))}));
  };
})();
