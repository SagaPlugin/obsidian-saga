/* eslint-disable */
// Saga City Structure Lab, Phase C: developed ground accumulated over growth
// episodes on an occupancy grid, the historic wall, and the neighbourhoods.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['growth'] = initialise;
  const GM = L.geom;

  // A single circuit keeps the frozen Lab representation. New configurations
  // carry actual independent structures; every consumer uses this same view.
  L.defenceStructures = S => S.defences || (S.wall ? [{ polygon:S.wall, closed:true, kind:'town', towers:S.wallTowers||0, ...(S.wallCrossings?{crossings:S.wallCrossings}:{}) }] : []);
  L.wallSegments = w => w.polygon.slice(0,w.polygon.length-(w.closed?0:1)).map((p,k)=>[p,w.polygon[(k+1)%w.polygon.length]]);
  L.wallDistance = (x,y,w) => Math.min(...L.wallSegments(w).map(([a,b])=>GM.ptSeg(x,y,...a,...b).d));

  // Walls across water (imported channels only; standing water is never crossed). A course may cross a stream or river
  // on one straight side between two dry points. The channel's width where it is crossed (twice its half-width, metres)
  // decides what is built: up to `stream` a culvert arch under the unbroken wall, up to `river` a water gate (the wall
  // carried over on arches between two towers), and beyond that nothing: the course ends at a tower on each bank and
  // the river stays open. `clear` is the least dry ground between a wall point and the water.
  L.WALL_WATER = { stream: 12, river: 45, clear: 2, bank: 4 };
  // An imported City's channels: its stream network, or the one river of a City that has no other watercourse (whose
  // terrain keeps no `T.channels`). `T.riverIdx` indexes the starts of their segments either way.
  L.cityChannels = T => T.imported ? T.channels || (T.river ? [T.river.pts] : null) : null;
  const channelStarts = T => T.riverDirections || (T.river ? T.river.pts : null);
  /** A straight side is dry: no channel within its own half-width of it. The terrain's continuous test where it has one. */
  L.wallDry = (T, ax, ay, bx, by) => { if (T.drySegment) return T.drySegment(ax, ay, bx, by); const channels = L.cityChannels(T); if (!channels) return true;
    for (const r of channels) for (let k = 0; k + 1 < r.length; k++) { const p = r[k], q = r[k + 1], hw = Math.max(p.hw, q.hw);
      if (Math.max(ax, bx) < Math.min(p.x, q.x) - hw || Math.min(ax, bx) > Math.max(p.x, q.x) + hw || Math.max(ay, by) < Math.min(p.y, q.y) - hw || Math.min(ay, by) > Math.max(p.y, q.y) + hw) continue;
      if (GM.segInt(ax, ay, bx, by, p.x, p.y, q.x, q.y) || Math.min(GM.ptSeg(ax, ay, p.x, p.y, q.x, q.y).d, GM.ptSeg(bx, by, p.x, p.y, q.x, q.y).d, GM.ptSeg(p.x, p.y, ax, ay, bx, by).d, GM.ptSeg(q.x, q.y, ax, ay, bx, by).d) <= hw) return false; }
    return true; };
  const channelSegments = (T, x0, y0, x1, y1) => { const out = [];
    for (const r of L.cityChannels(T) || []) for (let k = 0; k + 1 < r.length; k++) { const p = r[k], q = r[k + 1], hw = Math.max(p.hw, q.hw) + L.WALL_WATER.clear;
      if (Math.max(p.x, q.x) + hw < x0 || Math.min(p.x, q.x) - hw > x1 || Math.max(p.y, q.y) + hw < y0 || Math.min(p.y, q.y) - hw > y1) continue; out.push([p, q]); }
    return out; };
  const depthIn = (segments, x, y) => { let best = Infinity, half = 0; for (const [p, q] of segments) { const h = GM.ptSeg(x, y, p.x, p.y, q.x, q.y), w = Math.max(p.hw, q.hw); if (h.d - w < best) { best = h.d - w; half = w; } } return { d: best, half }; };
  /** Metres of dry ground between a point and the nearest channel; negative in the water. */
  L.channelDepth = (T, x, y) => (T.channels || L.cityChannels(T)) ? depthIn(channelSegments(T, x - 200, y - 200, x + 200, y + 200), x, y).d : Infinity;
  /** The one crossing a straight wall side makes of a channel, or null where the side is no sound crossing: an end in or
   * at the water, standing water, more than one stretch of water, a side that enters the water without crossing the
   * channel's line once, or one so oblique that it runs along the channel. */
  L.wallCrossing = function (T, a, b) {
    if (!L.cityChannels(T)) return null;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]); if (length < 1) return null;
    if (T.wetPoint && (T.wetPoint(...a) || T.wetPoint(...b)) || T.dryStandingSegment && !T.dryStandingSegment(...a, ...b)) return null;
    const segments = channelSegments(T, Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])); if (!segments.length) return null;
    if (depthIn(segments, ...a).d < L.WALL_WATER.clear || depthIn(segments, ...b).d < L.WALL_WATER.clear) return null;
    // The channel's line is crossed once: a crossing at a vertex of the line meets both its segments and counts once.
    const hits = []; for (const [p, q] of segments) { const h = GM.segInt(...a, ...b, p.x, p.y, q.x, q.y); if (h && !hits.some(t => Math.abs(t - h.t) * length < .01)) hits.push(h.t); }
    if (hits.length !== 1) return null;
    const steps = Math.ceil(length * 2); let runs = 0, wet = false, t0 = -1, t1 = -1, half = 0;
    for (let s = 0; s <= steps; s++) { const t = s / steps, at = depthIn(segments, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
      if (at.d <= 0) { if (!wet) { runs++; wet = true; if (t0 < 0) t0 = t; } t1 = t; half = Math.max(half, at.half); } else wet = false; }
    if (runs !== 1) return null;
    const width = 2 * half; if ((t1 - t0) * length > width * 2.5 + 10) return null;
    return { kind: width <= L.WALL_WATER.stream ? 'culvert' : width <= L.WALL_WATER.river ? 'water-gate' : 'open', width, t0, t1 };
  };
  // A cell beside or in a channel (never standing water or a shore), with that channel's nearest sample.
  const channelCell = (T, i) => { if (!(T.riverDist[i] < T.c * 1.5) || T.riverIdx[i] < 0) return null; const s = channelStarts(T)[T.riverIdx[i]]; return s && s.hw > 0 && !(T.wetPoint && T.wetPoint(T.cx(i), T.cy(i))) ? s : null; };
  // The channel cells a mask stands on both sides of: probes along the channel's normal from each cell near a channel
  // must reach the mask either way (`a`, `b`: the cells reached). Where development faces itself across the water the
  // course can cross there instead of turning along both banks; a bank with nothing opposite is left alone. The
  // channel between two faced stretches no more than 250 m apart along it is the same water inside the town, and is
  // taken with them (`a` -1), so the course crosses where the channel enters and leaves, not in the middle.
  function channelStrip(T, mask) {
    const out = [];
    const channels = L.cityChannels(T); if (!channels || !channelStarts(T)) return out;
    const { c, n } = T, faced = new Set();
    for (let i = 0; i < n; i++) {
      if (mask[i]) continue;
      const s = channelCell(T, i); if (!s) continue;
      const x = T.cx(i), y = T.cy(i), reach = Math.max(0, T.riverDist[i]) + 2 * s.hw + 3.5 * c, sides = [];
      for (const sign of [1, -1]) { let hit = -1; for (let d = c; d <= reach && hit < 0; d += c * .5) { const j = T.idx(x - s.ty * d * sign, y + s.tx * d * sign); if (j >= 0 && mask[j]) hit = j; } sides.push(hit); }
      if (sides[0] >= 0 && sides[1] >= 0) { out.push({ i, a: sides[0], b: sides[1] }); faced.add(T.riverIdx[i]); }
    }
    if (!out.length) return out;
    const within = new Uint8Array(channelStarts(T).length); let start = 0;
    for (const r of channels) { let last = -1, run = 0;
      for (let k = 0; k + 1 < r.length; k++) { if (k) run += Math.hypot(r[k].x - r[k - 1].x, r[k].y - r[k - 1].y);
        if (!faced.has(start + k)) continue;
        if (last >= 0 && run <= 250) for (let q = last; q <= k; q++) within[start + q] = 1;
        within[start + k] = 1; last = k; run = 0; }
      start += r.length - 1; }
    const taken = new Set(out.map(s => s.i));
    for (let i = 0; i < n; i++) if (!mask[i] && !taken.has(i) && T.riverIdx[i] >= 0 && within[T.riverIdx[i]] && channelCell(T, i)) out.push({ i, a: -1, b: -1 });
    return out;
  }
  // A course that may cross channels where its ground does (`span`), else the dry course as before. Where the mask
  // faces itself across no channel, or no sound crossing course exists, the result is exactly the dry one.
  function courseOf(T,S,mask,clearOf,tolerances) {
    if(L.cityChannels(T)){const spanned=defensiveContour(T,S,mask.slice(),clearOf,tolerances,true);if(spanned)return spanned;}
    return defensiveContour(T,S,mask,clearOf,tolerances);
  }

  // `clearOf`: courses already standing that this one may not cross (a precinct inside an enclosing wall).
  function defensiveContour(T,S,mask,clearOf=[],tolerances=[24,12,6,0],span=false) {
    // `span`: true, or the water cells the caller has already taken into the mask.
    let strip=null;
    if(span){strip=span===true?new Uint8Array(T.n):span.slice();let any=strip.some(v=>v);for(const s of channelStrip(T,mask)){mask[s.i]=1;strip[s.i]=1;any=true;}if(!any)return null;}
    // Imported: a public reservation the core's edge runs through or beside would be refused below. Settle it locally
    // first: one whose centre lies in the core is enclosed with 24 m clearance, another is kept 24 m outside. The
    // strict clearance and water checks below still decide; nothing is moved but the mask.
    if(T.imported)for(const r of S.reserved) {
      const ctr=GM.centroid(r.poly),inside=mask[T.idx(...ctr)]===1,xs=r.poly.map(p=>p[0]),ys=r.poly.map(p=>p[1]);
      for(let y=Math.max(0,Math.floor((Math.min(...ys)-32)/T.c));y<=Math.min(T.ny-1,Math.floor((Math.max(...ys)+32)/T.c));y++)for(let x=Math.max(0,Math.floor((Math.min(...xs)-32)/T.c));x<=Math.min(T.nx-1,Math.floor((Math.max(...xs)+32)/T.c));x++) {
        const i=y*T.nx+x,px=T.cx(i),py=T.cy(i),near=GM.pip(px,py,r.poly)||GM.distPoly(px,py,r.poly)<24;
        if(!near)continue;
        if(inside){if(T.canDev(i)&&T.bank[i]===T.bank[T.idx(...ctr)])mask[i]=1;}else mask[i]=0;
      }
    }
    for(let correction=0;correction<4;correction++) {
    const loops=GM.contourLoops(T.nx,T.ny,(x,y)=>mask[y*T.nx+x],.5,T.c).sort((a,b)=>Math.abs(GM.area(b))-Math.abs(GM.area(a)));
    const big=loops[0]; if(!big)return null;
    const simple = w => w.every((a,k)=>w.every((b,j)=>j<=k+1 || k===0&&j===w.length-1 || !GM.segInt(...a,...w[(k+1)%w.length],...b,...w[(j+1)%w.length])));
    for(const tolerance of tolerances) {
      let w=tolerance?GM.simplifyClosed(big,tolerance):big;
      // A crossing course keeps no point in or at the water: its side there runs straight from bank to bank.
      // Nor one on the water's own margin where it crosses: a point beside a cell of the strip would leave a spur along the bank.
      if(strip)w=w.filter(p=>L.channelDepth(T,...p)>=L.WALL_WATER.clear&&![[-.5,-.5],[.5,-.5],[-.5,.5],[.5,.5]].some(([dx,dy])=>{const i=T.idx(p[0]+dx*T.c,p[1]+dy*T.c);return i>=0&&strip[i]===1;}));
      if(w.length<5 || !simple(w))continue;
      if(w.some((a,k)=>(strip?!L.wallDry(T,...a,...w[(k+1)%w.length]):T.drySegment&&!T.drySegment(...a,...w[(k+1)%w.length]))&&!(strip&&L.wallCrossing(T,a,w[(k+1)%w.length]))))continue;
      if(S.reserved.some(r=>r.poly.some(p=>GM.distPoly(...p,w)<8) || r.poly.some(p=>GM.pip(...p,w))&&!r.poly.every(p=>GM.pip(...p,w))))continue;
      if(clearOf.some(o=>L.wallSegments(o).some(([a,b])=>o.polygon.some(p=>!GM.pip(...p,w))||w.some((q,k)=>GM.segInt(...a,...b,...q,...w[(k+1)%w.length])))))continue;
      if(strip&&!w.some((a,k)=>!L.wallDry(T,...a,...w[(k+1)%w.length])))return null;
      if(strip)w.spanned=true;
      return w;
    }
    // A width transition at a confluence can make a marching contour clip the
    // continuous bank even though its sample centres are dry. Remove only the
    // affected boundary cells, proving their full physical cell edges, then
    // derive that same developed boundary again. No terrain or street is moved.
    let changed=false;
    if(T.drySegment)for(let k=0;k<big.length;k++) {
      const a=big[k],b=big[(k+1)%big.length];if(T.drySegment(...a,...b))continue;
      for(const p of [a,b])for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++) {
        const x=Math.floor(p[0]/T.c)+dx,y=Math.floor(p[1]/T.c)+dy,i=y*T.nx+x;
        if(x<0||y<0||x>=T.nx||y>=T.ny||!mask[i]||strip&&strip[i])continue;
        const box=[[x*T.c,y*T.c],[(x+1)*T.c,y*T.c],[(x+1)*T.c,(y+1)*T.c],[x*T.c,(y+1)*T.c]];
        if(box.some((v,j)=>!T.drySegment(...v,...box[(j+1)%4]))){mask[i]=0;changed=true;}
      }
    }
    if(!changed)break;
    }
    return null;
  }

  function partialDefence(T,G,S,polygon,cfg,kind='town') {
    // Protect the exposed approach, leaving the sheltered rear open. River-bank
    // ends use real channel clearance; dry ends are fortified terminal works.
    const centre=GM.centroid(polygon);
    let approach=S.entrances[0];
    if(!approach || kind!=='town') {
      let distance=Infinity;
      for(const e of G.live())if(e.kind!=='local'&&!e.bridge) {
        const a=G.nodes[e.a],b=G.nodes[e.b],gap=GM.ptSeg(...centre,a.x,a.y,b.x,b.y).d;
        if(gap<distance){distance=gap;approach=Math.hypot(a.x-S.M[0],a.y-S.M[1])>Math.hypot(b.x-S.M[0],b.y-S.M[1])?a:b;}
      }
    }
    if(!approach)throw new Error('City defences: an exposed sector needs a real approach corridor.');
    const angle=Math.atan2(approach.y-centre[1],approach.x-centre[0]);
    let start=0,score=-Infinity;
    const count=Math.max(3,Math.round(polygon.length*(cfg.fortification==='strong'?.74:cfg.fortification==='light'?.6:.52)));
    for(let k=0;k<polygon.length;k++) {
      const mid=polygon[(k+Math.floor(count/2))%polygon.length];
      const facing=Math.cos(Math.atan2(mid[1]-centre[1],mid[0]-centre[0])-angle);
      const ends=[polygon[k],polygon[(k+count)%polygon.length]];
      if(ends.some(p=>S.reserved.some(r=>GM.distPoly(...p,r.poly)<22) || T.riverDist[T.idx(...p)]>20&&Array.from({length:8},(_,j)=>[p[0]+Math.cos(j*Math.PI/4)*14,p[1]+Math.sin(j*Math.PI/4)*14]).some(q=>!T.canDev(T.idx(...q)))))continue;
      const bank=ends.reduce((s,p)=>s+Math.max(0,65-T.riverDist[T.idx(...p)])/65,0);
      if(facing+bank*.7>score){score=facing+bank*.7;start=k;}
    }
    const run=Array.from({length:Math.min(count+1,polygon.length)},(_,k)=>polygon[(start+k)%polygon.length]);
    if(score===-Infinity)throw new Error('City defences: no clear natural or fortified terminations for the defensive run.');
    return {polygon:run,closed:false,kind,towers:0,phase:1,ends:[run[0],run[run.length-1]].map(p=>T.riverDist[T.idx(...p)]<=20?'bank':'bastion')};
  }

  // Two-pass chamfer distance from labelled source cells, carrying the nearest label.
  function chamfer(T, lab) {
    const { nx, ny, n, c } = T;
    const dist = new Float32Array(n), label = new Int16Array(lab);
    for (let i = 0; i < n; i++) dist[i] = lab[i] >= 0 ? 0 : 1e9;
    const D = c * 1.4142;
    const relax = (q, o, w) => { if (dist[o] + w < dist[q]) { dist[q] = dist[o] + w; label[q] = label[o]; } };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const q = j * nx + i;
      if (i > 0) relax(q, q - 1, c);
      if (j > 0) { relax(q, q - nx, c); if (i > 0) relax(q, q - nx - 1, D); if (i < nx - 1) relax(q, q - nx + 1, D); }
    }
    for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
      const q = j * nx + i;
      if (i < nx - 1) relax(q, q + 1, c);
      if (j < ny - 1) { relax(q, q + nx, c); if (i < nx - 1) relax(q, q + nx + 1, D); if (i > 0) relax(q, q + nx - 1, D); }
    }
    return { dist, label };
  }

  function blur(T, src, r) {
    const { nx, ny, n } = T;
    const tmp = new Float32Array(n), out = new Float32Array(n);
    for (let j = 0; j < ny; j++) {
      let s = 0;
      for (let i = -r; i < nx; i++) {
        if (i + r < nx) s += src[j * nx + i + r];
        if (i - r - 1 >= 0) s -= src[j * nx + i - r - 1];
        if (i >= 0) tmp[j * nx + i] = s / (2 * r + 1);
      }
    }
    for (let i = 0; i < nx; i++) {
      let s = 0;
      for (let j = -r; j < ny; j++) {
        if (j + r < ny) s += tmp[(j + r) * nx + i];
        if (j - r - 1 >= 0) s -= tmp[(j - r - 1) * nx + i];
        if (j >= 0) out[j * nx + i] = s / (2 * r + 1);
      }
    }
    return out;
  }

  function rasterEdges(T, G, pick, lab, value) {
    const c = T.c;
    for (const e of G.edges) {
      if (e.dead || !pick(e)) continue;
      const A = G.nodes[e.a], B = G.nodes[e.b];
      const len = Math.hypot(B.x - A.x, B.y - A.y), steps = Math.max(1, Math.ceil(len / (c * 0.5)));
      for (let s = 0; s <= steps; s++) {
        const i = T.idx(A.x + ((B.x - A.x) * s) / steps, A.y + ((B.y - A.y) * s) / steps);
        if (i >= 0) lab[i] = value(e);
      }
    }
  }

  L.grow = function (T, G, S, cfg, rnd, seed) {
    const { n, nx, ny, c } = T;
    T.dev = new Uint8Array(n);
    T.plannedId = new (cfg.large?Int32Array:Uint16Array)(n);
    const nz = L.noise(seed * 5 + 3);
    const base = new Float32Array(n);
    // Imported ground costs Saga's own slope friction (`L.slopeFriction`): ordinary and rolling ground stay cheap,
    // steep and sheer ground is built on last. The noise amplitude follows Regularity and Growth (`growthNoise`).
    if (T.imported) for (let i = 0; i < n; i++) base[i] = Math.max(0.35, 1 + L.slopeFriction(T.slopeN[i] * L.SAGA_SLOPE.steep) + 2 * cfg.growthNoise * (nz(T.cx(i) / 330, T.cy(i) / 330, 2) - 0.5));
    else for (let i = 0; i < n; i++) base[i] = Math.max(0.35, 1 + 3 * Math.min(T.slopeN[i], 1.2) + 1.4 * (nz(T.cx(i) / 330, T.cy(i) / 330, 2) - 0.5));
    if(T.relief)for(let i=0;i<n;i++)base[i]*=1+Math.min(5,Math.max(0,T.slopeN[i]-.25))+(T.relief.kind==='valley'?Math.max(0,T.elev[i]-T.relief.height)*12:0);
    const roads = (maxEp) => {
      const lab = new Int16Array(n).fill(-1);
      rasterEdges(T, G, (e) => !e.bridge && (e.episode || 0) <= maxEp, lab, (e) => (e.route >= 0 ? e.route : 99));
      return chamfer(T, lab);
    };

    // Cheapest-first spread from seed cells until the episode's area budget is spent.
    const flood = (ep, seeds, budget, cost, ok) => {
      const best = new Float64Array(n).fill(Infinity);
      const hp = new L.Heap();
      if (seeds) for (const s of seeds) { best[s] = 0; hp.push(0, s); }
      else for (let i = 0; i < n; i++) if (T.dev[i]) { best[i] = 0; hp.push(0, i); }
      let count = 0;
      while (hp.size && count < budget) {
        const u = hp.pop();
        const k = hp.key;
        if (k > best[u]) continue;
        if (!T.dev[u] && T.canDev(u)) { T.dev[u] = ep; count++; }
        const ux = u % nx, uy = (u / nx) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const x = ux + dx, y = uy + dy;
          if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
          const v = y * nx + x;
          const margin=cfg.large?Math.ceil(70/c):7;
          // Growth passes over a town bridge (skeleton.js) to the bank beyond it; the water under it is never developed.
          const over = T.townBridge && T.townBridge[v] === 1 && !T.canDev(v);
          if (T.dev[v] || !over && (!T.canDev(v) || !ok(v)) || x < margin || y < margin || x >= nx - margin || y >= ny - margin) continue;
          const nk = k + (dx && dy ? 1.4142 : 1) * c * cost(v);
          if (nk < best[v]) { best[v] = nk; hp.push(nk, v); }
        }
      }
      return count;
    };

    // Episode 1: the organic core round the market, and a small far-bank bridgehead.
    const r1 = roads(0);
    const patternCost = i => {
      if(!cfg.pattern || cfg.pattern==='market')return 1;
      if(cfg.pattern==='waterfront')return .65+Math.min(T.riverDist[i],700)/180;
      const dx=T.cx(i)-S.M[0],dy=T.cy(i)-S.M[1],radius=Math.sqrt(T.imported.target*1e6/Math.PI);
      if(cfg.pattern==='fortress')return 1+Math.hypot(dx,dy)/radius*.8+Math.max(0,T.elev[T.idx(...S.M)]-T.elev[i])*3;
      if(cfg.pattern==='institutional')return 1+Math.abs(dx*S.nrm[1]-dy*S.nrm[0])/radius*.7;
      return 1+Math.abs(dx*S.nrm[0]+dy*S.nrm[1])/radius*.15;
    };
    const cost1 = (i) => base[i] * (r1.dist[i] < 35 ? 0.7 : 1) * (T.riverDist[i] < 90 ? 0.85 : 1) * patternCost(i);
    const distributed=S.foundation.origins.some(o=>o.share!==undefined);
    if(distributed) {
      // One ownership spread, then the same historical floods within its real
      // connected territories. No centre can spend its budget over another core.
      T.origin=new Int16Array(n).fill(-1);
      const best=new Float64Array(n).fill(Infinity),hp=new L.Heap();
      S.foundation.origins.forEach((o,k)=>{if(o.episode>1)return;const i=T.idx(...o.point),cost=-Math.sqrt(cfg[o.budget]*(o.share??1))*c*.45;best[i]=cost;T.origin[i]=k;hp.push(cost,i);});
      while(hp.size){const q=hp.pop(),key=hp.key;if(key>best[q])continue;const x=q%nx,y=(q/nx)|0;
        for(const [dx,dy]of [[1,0],[-1,0],[0,1],[0,-1]]){const xx=x+dx,yy=y+dy;if(xx<0||yy<0||xx>=nx||yy>=ny)continue;const v=yy*nx+xx;if(!T.canDev(v)||T.bank[v]!==T.bank[q])continue;const cost=key+c*cost1(v);if(cost<best[v]){best[v]=cost;T.origin[v]=T.origin[q];hp.push(cost,v);}}
      }
    }
    // City core shape (imported; Profile: City core shape). The principal core's ground is the chosen outline about its
    // market, sized to hold the core's own demand on the buildable ground it covers: it is filled whole instead of spread
    // by cost, so the shape, not the cheapest ground, decides the footprint. Water, another bank and another centre's
    // territory still clip it. With Enclosing walls the outline is the whole City's: every episode grows inside it and
    // what it leaves is filled, so the City ends at the outline.
    const shaped = T.imported && cfg.coreShape ? (() => {
      const home = S.foundation.origins[0], enclose = cfg.wallChoice === 'enclosing';
      const cells = Math.max(1, enclose ? cfg.b1 + cfg.b1far + cfg.b2 + cfg.b3 : Math.round(cfg[home.budget] * (home.share ?? 1)));
      const nominal = Math.sqrt(cells * c * c / Math.PI), shape = L.coreShape(cfg.coreShape, nominal), reach = nominal * 3;
      const axis = S.nrm && Math.hypot(S.nrm[0], S.nrm[1]) > .5 ? S.nrm : [1, 0], centre = home.point, margin = cfg.large ? Math.ceil(70 / c) : 7;
      const rho = new Float32Array(n).fill(Infinity), held = [];
      for (let y = Math.max(margin, Math.floor((centre[1] - reach * 1.4) / c)); y <= Math.min(ny - 1 - margin, Math.floor((centre[1] + reach * 1.4) / c)); y++) for (let x = Math.max(margin, Math.floor((centre[0] - reach * 1.4) / c)); x <= Math.min(nx - 1 - margin, Math.floor((centre[0] + reach * 1.4) / c)); x++) {
        const i = y * nx + x; if (!T.canDev(i) || !enclose && (T.bank[i] !== home.component || distributed && T.origin[i] !== 0)) continue;
        const dx = T.cx(i) - centre[0], dy = T.cy(i) - centre[1], r = shape.radius(dx * axis[0] + dy * axis[1], dy * axis[0] - dx * axis[1]);
        if (r <= reach) { rho[i] = r; held.push(r); }
      }
      const sorted = Float32Array.from(held).sort(), R = sorted.length ? sorted[Math.min(cells, sorted.length) - 1] : 0;
      if (sorted.length < cells) S.notes.push('City core shape: the ground about the market holds only ' + (sorted.length * c * c / 1e4).toFixed(1) + ' of ' + (cells * c * c / 1e4).toFixed(1) + ' ha for the chosen outline.');
      return { kind: cfg.coreShape, shape, axis, centre, R, rho, enclose, inside: i => i >= 0 && rho[i] <= R,
        outline: offset => shape.polygon(centre, axis, R + offset),
        tangentAt: (x, y) => { const dx = x - centre[0], dy = y - centre[1], t = shape.tangent(dx * axis[0] + dy * axis[1], dy * axis[0] - dx * axis[1]); return t ? Math.atan2(axis[1] * t[0] + axis[0] * t[1], axis[0] * t[0] - axis[1] * t[1]) : null; } };
    })() : null;
    S.coreShape = shaped;
    const within = shaped && shaped.enclose ? shaped.inside : null;
    for (const [k,origin] of S.foundation.origins.entries()) if(!origin.episode||origin.episode===1) {
      if (shaped && !shaped.enclose && k === 0) flood(1, [T.idx(...origin.point)], Infinity, () => 1, shaped.inside);
      else flood(1, [T.idx(...origin.point)], Math.round(cfg[origin.budget]*(origin.share??1)), cost1, (i) => T.bank[i] === origin.component && (!distributed || T.origin[i]===k) && (!within || within(i)));
    }
    // The chosen outline itself as a defensive course, where the whole of it stands on the shape's own buildable ground,
    // clear of water, public ground and the courses in `clearOf`. An outline that water or another territory clips is no
    // course: the wall then follows the developed edge as it does for an automatic core.
    const idealCourse = (clearOf = []) => {
      if (!shaped || !(shaped.R > 0)) return null;
      const w = shaped.outline(c * .5);
      for (let k = 0; k < w.length; k++) {
        const a = w[k], b = w[(k + 1) % w.length], steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (c * .5)));
        if (T.drySegment && !T.drySegment(...a, ...b)) return null;
        for (let q = 0; q <= steps; q++) { const i = T.idx(a[0] + (b[0] - a[0]) * q / steps, a[1] + (b[1] - a[1]) * q / steps); if (i < 0 || !Number.isFinite(shaped.rho[i])) return null; }
      }
      if (S.reserved.some(r => r.poly.some(p => GM.distPoly(...p, w) < 8) || r.poly.some(p => GM.pip(...p, w)) && !r.poly.every(p => GM.pip(...p, w)))) return null;
      if (clearOf.some(o => L.wallSegments(o).some(([a, b]) => o.polygon.some(p => !GM.pip(...p, w)) || w.some((q, k) => GM.segInt(...a, ...b, ...q, ...w[(k + 1) % w.length]))))) return null;
      shaped.course = w;
      return w;
    };

    const advancedDefences=cfg.wallChoice==='partial'||cfg.wallChoice==='multiple'||cfg.fortification==='citadel'||cfg.wallChoice==='none'&&['light','strong'].includes(cfg.fortification)||(cfg.centreCount||1)>1;
    // Enclosing walls (imported) are raised round the whole development after its last episode (`encloseAll` below);
    // no historic core wall is built now, and no glacis of an earlier calibration pass survives into this one.
    const enclosing = cfg.wallChoice === 'enclosing';
    if (enclosing) T.glacis = undefined;
    const towerCount = w => { if (!cfg.towerSpacing) return 0; const length = L.wallSegments(w).reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0); return Math.min(600, Math.max(w.closed ? 4 : 2, Math.round(length / (cfg.towerSpacing * (w.kind === 'town' ? 1 : .8))))); };
    // The open glacis outside each course, on ground not yet developed, except along the principal ways (`roadDist`).
    const layGlacis = (courses, roadDist) => {
      const reach = Math.ceil(cfg.glacis / c);
      for (const w of courses) {
        const inside = new Map();
        for (const [a, b] of L.wallSegments(w)) {
          const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) / c) - reach), x1 = Math.min(nx - 1, Math.floor(Math.max(a[0], b[0]) / c) + reach);
          const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) / c) - reach), y1 = Math.min(ny - 1, Math.floor(Math.max(a[1], b[1]) / c) + reach);
          for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
            const i = y * nx + x; if (T.dev[i] || T.glacis[i] || roadDist[i] < 22) continue;
            const foot = GM.ptSeg(T.cx(i), T.cy(i), ...a, ...b); if (foot.d >= cfg.glacis) continue;
            let out;
            if (w.closed) { if (!inside.has(i)) inside.set(i, GM.pip(T.cx(i), T.cy(i), w.polygon)); out = !inside.get(i); }
            else out = (T.cx(i) - foot.x) * (foot.x - S.M[0]) + (T.cy(i) - foot.y) * (foot.y - S.M[1]) > 0;
            if (out) T.glacis[i] = 1;
          }
        }
      }
    };

    // The historic wall follows the edge of that first core on the main bank.
    const shapedWall = cfg.walls && !advancedDefences && !enclosing ? idealCourse() : null;
    if (shapedWall) S.wall = shapedWall;
    else if (cfg.walls && !advancedDefences && !enclosing) {
      const coreLoops = () => GM.contourLoops(nx, ny, (i, j) => (T.dev[j * nx + i] === 1 && T.bank[j * nx + i] === S.foundation.homeComponent ? 1 : 0), 0.5, c);
      let loops = coreLoops();
      let big = null;
      for (const lp of loops) if (!big || Math.abs(GM.area(lp)) > Math.abs(GM.area(big))) big = lp;
      // The founding public ground predates its wall. A cheap directional flood
      // must not cut the square off at a corner. Extend only that core locally,
      // on real buildable home ground, before deriving the wall contour.
      if (big) {
        const spaces = S.reserved.filter(r => r.poly.some(p => T.bank[T.idx(...p)] === S.foundation.homeComponent) && r.poly.some(p => !GM.pip(...p, big) || GM.distPoly(...p, big) < 16));
        if (spaces.length) {
          for (const r of spaces) {
            const xs = r.poly.map(p => p[0]), ys = r.poly.map(p => p[1]);
            for (let y = Math.max(0, Math.floor((Math.min(...ys) - 20) / c)); y <= Math.min(ny-1, Math.ceil((Math.max(...ys) + 20) / c)); y++) for (let x = Math.max(0, Math.floor((Math.min(...xs) - 20) / c)); x <= Math.min(nx-1, Math.ceil((Math.max(...xs) + 20) / c)); x++) {
              const i = y * nx + x;
              if (T.canDev(i) && T.bank[i] === S.foundation.homeComponent && (GM.pip(T.cx(i), T.cy(i), r.poly) || GM.distPoly(T.cx(i), T.cy(i), r.poly) < 20)) T.dev[i] = 1;
            }
          }
          loops = coreLoops(); big = null;
          for (const lp of loops) if (!big || Math.abs(GM.area(lp)) > Math.abs(GM.area(big))) big = lp;
        }
      }
      // Where the core stands on both sides of a stream, the wall crosses it instead of turning in along both banks.
      let spanning = null;
      if (big && L.cityChannels(T)) { const mask = new Uint8Array(n); for (let i = 0; i < n; i++) if (T.dev[i] === 1 && T.bank[i] === S.foundation.homeComponent) mask[i] = 1;
        spanning = defensiveContour(T, S, mask, [], shaped ? [9, 6, 0] : undefined, true);
        if (spanning && spanning.some((a, k) => L.wallCrossing(T, a, spanning[(k + 1) % spanning.length])?.kind === 'open')) spanning = null; }
      if (spanning) S.wall = spanning;
      else if (big) {
        let w = GM.simplifyClosed(big, shaped ? 9 : 24);
        const clear = wall => (!T.drySegment || wall.every((a, k) => T.drySegment(...a, ...wall[(k + 1) % wall.length]))) && S.reserved.every(r => r.poly.every(p => GM.distPoly(...p, wall) >= 6));
        if (!clear(w)) {
          for (const tolerance of [12, 6, 0]) {
            if (clear(w)) break;
            w = tolerance ? GM.simplifyClosed(big, tolerance) : big;
          }
        }
        if(!clear(w)) {
          const mask=new Uint8Array(n);
          for(let i=0;i<n;i++)if(T.dev[i]===1&&T.bank[i]===S.foundation.homeComponent)mask[i]=1;
          const corrected=defensiveContour(T,S,mask);
          if(!corrected)throw new Error('City defences: the core wall cannot clear its physical bank and public ground.');
          w=corrected;
        }
        if (w.length >= 5) S.wall = w;
      }
    }

    if(advancedDefences) {
      S.defences=[];
      for(const [k,o]of S.foundation.origins.entries()) {
        if(o.episode>1)continue;
        const town=cfg.walls && !enclosing && (k===0 || cfg.wallChoice==='multiple' && !!o.centre && !o.access);
        if(!town&&!o.precinct)continue;
        const mask=new Uint8Array(n);
        for(let i=0;i<n;i++)if(T.dev[i]===1&&T.bank[i]===o.component&&T.riverDist[i]>=c*1.5&&(!distributed||T.origin[i]===k)) {
          // Leave a real intervening corridor between separately defended
          // precincts. Simplification must never make adjacent territories cross.
          const x=i%nx,y=(i/nx)|0;
          let frontier=false;
          const separation=cfg.large?Math.ceil(20/c):2;
          if(distributed)for(let dy=-separation;dy<=separation&&!frontier;dy++)for(let dx=-separation;dx<=separation;dx++) {
            const xx=x+dx,yy=y+dy;if(xx>=0&&yy>=0&&xx<nx&&yy<ny){const v=yy*nx+xx;if(T.origin[v]>=0&&T.origin[v]!==k&&T.bank[v]===o.component){frontier=true;break;}}
          }
          if(!frontier)mask[i]=1;
        }
        for(const r of S.reserved)if(GM.pip(...o.point,r.poly)) {
          for(let i=0;i<n;i++)if(T.canDev(i)&&T.bank[i]===o.component&&(!distributed||T.origin[i]===k)&&(GM.pip(T.cx(i),T.cy(i),r.poly)||GM.distPoly(T.cx(i),T.cy(i),r.poly)<24)){mask[i]=1;T.dev[i]=1;}
        }
        const polygon=k===0&&town&&idealCourse()||courseOf(T,S,mask,[],shaped&&k===0?[9,6,0]:undefined);
        if(!polygon)throw new Error('City defences: developed core '+(k+1)+' cannot retain a clear defensive boundary.');
        const kind=o.precinct?(cfg.fortification==='citadel'?'citadel':'precinct'):'town';
        const partial=cfg.wallChoice==='partial'&&!o.precinct || (o.precinct || k>0&&cfg.wallChoice==='multiple')&&cfg.fortification==='light';
        // A partial run with no clear bank or bastion to end on (imported) is built as the closed course it was cut from.
        let wall;
        if(partial&&T.imported){try{wall=partialDefence(T,G,S,polygon,cfg,kind);}catch(error){if(error.constructor!==Error)throw error;S.notes.push('A partial wall found no clear terminations and was built closed.');}}
        else if(partial)wall=partialDefence(T,G,S,polygon,cfg,kind);
        if(!wall)wall={polygon,closed:true,kind,towers:0,phase:o.precinct?2:1};
        S.defences.push(wall);
      }
      // Non-overlap is a construction requirement as well as an inspection rule.
      for(let k=0;k<S.defences.length;k++)for(let j=0;j<k;j++)if(L.wallSegments(S.defences[k]).some(([a,b])=>L.wallSegments(S.defences[j]).some(([c,d])=>GM.segInt(...a,...b,...c,...d))))throw new Error('City defences: developed precinct boundaries intersect.');
    }

    // A roadless way that ends inside a closed town wall is led out through it (a real gate), past the glacis, where
    // the ground allows: a way into town that no gate reaches would leave every suburb without access.
    const leadOut = walls => { if (T.imported && S.roadlessWays && S.routeWay) for (const w of walls) {
      for (const way of S.roadlessWays) {
        if (!GM.pip(...way.goal, w.polygon)) continue;
        const from = T.idx(...way.goal), clear = (cfg.glacis || 0) + 60;
        let goal = null, outside = 0;
        for (let d = 10; d <= 1500; d += 10) {
          const p = [way.goal[0] + Math.cos(way.angle) * d, way.goal[1] + Math.sin(way.angle) * d], i = T.idx(...p);
          if (i < 0 || !T.canDev(i) || T.bank[i] !== T.bank[from] || Math.min(p[0], p[1], T.W - p[0], T.H - p[1]) < 80) break;
          if (!GM.pip(...p, w.polygon) && L.wallDistance(...p, w) >= clear) { outside++; goal = [T.cx(i), T.cy(i)]; if (outside > 2) break; }
        }
        if (goal && S.routeWay(way.goal, goal, { kind: 'primary', episode: 0, route: -1 }, { disc: 1, truncate: false, maxDetour: 1.6 })) way.goal = goal;
      }
    } };
    leadOut(L.defenceStructures(S).filter(w => w.closed && w.kind === 'town'));
    // Every side of a course that crosses a channel is recorded with what is built there (`crossings`: side index, kind,
    // width). The side is first cut to the water: a point is set on each bank, 4 m from the channel, so the crossing is
    // one short side from bank to bank and the wall either side of it is ordinary dry wall. A river too wide to span
    // cuts the course: it becomes open runs that each end at a `tower` on the bank, and the river is left open. All of
    // it is derived from the standing geometry, so a Partial run cut from a closed course keeps its own crossings.
    const waterCrossings = () => {
      if (!L.cityChannels(T)) return;
      const crossingsOf = w => L.wallSegments(w).flatMap(([a, b], k) => { if (L.wallDry(T, ...a, ...b)) return []; const x = L.wallCrossing(T, a, b); if (!x) throw new Error('City defences: a wall course would stand in water.'); return [{ segment: k, ...x }]; });
      const stored = xs => xs.map(x => ({ segment: x.segment, kind: x.kind, width: +x.width.toFixed(1) }));
      // The course with its bank points, and its crossings on the new sides.
      const banked = w => { const first = crossingsOf(w); if (!first.length) return { polygon: w.polygon, xs: first };
        const p = w.polygon, points = [];
        for (let k = 0; k < p.length; k++) { points.push(p[k]); const x = first.find(q => q.segment === k); if (!x) continue;
          const q = p[(k + 1) % p.length], length = Math.hypot(q[0] - p[k][0], q[1] - p[k][1]), at = t => [p[k][0] + (q[0] - p[k][0]) * t, p[k][1] + (q[1] - p[k][1]) * t];
          // Each bank point stands 4 m of dry ground from the channel, measured squarely, however obliquely the side crosses.
          let near = x.t0, far = x.t1; const step = 1 / length;
          while (near > 0 && L.channelDepth(T, ...at(near)) < L.WALL_WATER.bank) near -= step;
          while (far < 1 && L.channelDepth(T, ...at(far)) < L.WALL_WATER.bank) far += step;
          if (near * length > 8) points.push(at(near)); if ((1 - far) * length > 8) points.push(at(far)); }
        // A course whose bank points would not stand (another reach of the channel beside them) keeps its sides as they were.
        try { return { polygon: points, xs: crossingsOf({ ...w, polygon: points }) }; } catch (error) { if (error.constructor !== Error) throw error; return { polygon: p, xs: first }; } };
      if (S.wall) { const made = banked({ polygon: S.wall, closed: true }); S.wall = made.polygon; if (made.xs.length) S.wallCrossings = stored(made.xs); else delete S.wallCrossings; }
      if (S.defences) S.defences = S.defences.flatMap(w => {
        const made = banked(w), xs = made.xs, open = xs.filter(x => x.kind === 'open'), p = made.polygon, count = p.length;
        w.polygon = p;
        if (!open.length) { if (xs.length) w.crossings = stored(xs); else delete w.crossings; return [w]; }
        const runs = [], cut = (from, to, before, after) => {
          const points = [], segments = []; for (let v = from; ; v = (v + 1) % count) { points.push(p[v]); if (v === to) break; segments.push(v); }
          if (points.length < 2) return;
          const kept = xs.filter(x => x.kind !== 'open' && segments.includes(x.segment)).map(x => ({ segment: segments.indexOf(x.segment), kind: x.kind, width: +x.width.toFixed(1) }));
          const run = { ...w, polygon: points, closed: false, ends: [before ? 'tower' : w.ends?.[0] ?? 'bastion', after ? 'tower' : w.ends?.[1] ?? 'bastion'] };
          if (kept.length) run.crossings = kept; else delete run.crossings;
          run.towers = towerCount(run); runs.push(run);
        };
        if (w.closed) open.forEach((x, k) => { const next = open[(k + 1) % open.length]; cut((x.segment + 1) % count, next.segment, x, next); });
        else { let from = 0, before = null; for (const x of open) { cut(from, x.segment, before, x); from = x.segment + 1; before = x; } cut(from, count - 1, before, null); }
        S.notes.push('A ' + Math.round(Math.max(...open.map(x => x.width))) + ' m river is too wide for the wall to span: the course ends at a tower on each bank and the river is left open.');
        return runs;
      });
    };
    waterCrossings();
    const r2 = roads(1);
    if (T.imported) {
      // Fortifications on every defensive course (imported): towers at the chosen spacing, denser on precinct
      // walls, and an open glacis outside, cleared of later growth once the town has grown, except along its principal ways.
      if (S.wall) S.wallTowers = towerCount({ polygon: S.wall, closed: true, kind: 'town' });
      for (const w of S.defences || []) w.towers = towerCount(w);
      const courses = L.defenceStructures(S);
      if (cfg.glacis > 0 && courses.length) { T.glacis = new Uint8Array(n); layGlacis(courses, r2.dist); }
      // A growing town opens new quarters at its edge: fringe nuclei on principal streets about its accepted radius
      // from the market, on buildable ground the glacis leaves open. None is invented where no such street exists.
      S.nuclei = [];
      if (cfg.fringeNuclei) {
        const radius = Math.sqrt(T.imported.target * 1e6 / Math.PI), candidates = [];
        for (const e of G.live()) {
          if (e.kind === 'local' || e.bridge || e.plaza) continue;
          const A = G.nodes[e.a], B = G.nodes[e.b], length = G.len(e);
          for (let d = 10; d < length - 10; d += 20) {
            const x = A.x + (B.x - A.x) * d / length, y = A.y + (B.y - A.y) * d / length, i = T.idx(x, y), reach = Math.hypot(x - S.M[0], y - S.M[1]) / radius;
            if (reach < .75 || reach > 1.05 || !T.canDev(i) || T.glacis?.[i] || Math.min(x, y, T.W - x, T.H - y) < 120 || S.reserved.some(r => GM.distPoly(x, y, r.poly) < 60)) continue;
            candidates.push({ point: [x, y], component: T.bank[i], score: -Math.abs(reach - .9) - .3 * L.slopeFriction(T.slopeN[i] * L.SAGA_SLOPE.steep) + .3 * L.hash(T.imported.info.urbanSeed, Math.round(x / 40), Math.round(y / 40), 61) / 4294967296 });
          }
        }
        candidates.sort((a, b) => b.score - a.score || a.point[0] - b.point[0] || a.point[1] - b.point[1]);
        for (const q of candidates) {
          if (S.nuclei.length >= cfg.fringeNuclei) break;
          if (S.nuclei.some(o => Math.hypot(o.point[0] - q.point[0], o.point[1] - q.point[1]) < radius * .55)) continue;
          S.nuclei.push({ point: q.point, component: q.component, share: .12, distancePenalty: 40 });
        }
      }
    }

    // Episode 2: ribbons along the approach roads and the waterfront.
    const origins = S.foundation.origins, nuclei = S.nuclei || [];
    const pressure=T.imported?cfg.pressureSpread:cfg.pressure?{declining:1.9,stable:1.5,growing:1.2,booming:1}[cfg.pressure]:1;
    const fringe=T.imported?cfg.suburbFringe:cfg.suburbs?{none:1.9,few:1.35,extensive:1}[cfg.suburbs]:1;
    const cost2 = (i) => {
      const d = r2.dist[i], rt = S.routes[r2.label[i]], wt = rt ? rt.weight : 1;
      let f = d < 22 ? 0.16 / wt : d < 58 ? 0.4 / wt : 1.3 + (d - 58) / 45;
      if (T.riverDist[i] < 65) f = Math.min(f, 0.55);
      // A young settlement's single recent expansion spreads laterally from its
      // approaches; it has not yet accumulated a separate infill episode.
      if (cfg.recentExpansion) f = .65 + .35 * f;
      // Ribbons thin out with distance from the centre they serve.
      const x = T.cx(i), y = T.cy(i);
      const homeDistance = Math.hypot(x - origins[0].point[0], y - origins[0].point[1]);
      let dc = distributed ? Math.min(...origins.map(o=>Math.hypot(x-o.point[0],y-o.point[1])+o.distancePenalty)) : origins.length === 1 ? homeDistance : Math.min(homeDistance, Math.hypot(x - origins[1].point[0], y - origins[1].point[1]) + origins[1].distancePenalty);
      for (const o of nuclei) dc = Math.min(dc, Math.hypot(x - o.point[0], y - o.point[1]) + o.distancePenalty);
      const organization=patternCost(i);
      if(T.imported) {
        // Approach roads organize districts without discounting remote ribbons
        // by fortyfold. Accumulated demand consolidates the principal settlement;
        // terrain, inherited corridors and later nuclei still shape its edge.
        const radius=Math.sqrt(T.imported.target*1e6/Math.PI);
        const access=.8+.55*Math.min(d/(cfg.large?220:120),3);
        return base[i]*access*(1+.65*homeDistance/radius*pressure+.3*dc/radius*fringe)*organization;
      }
      return base[i] * (cfg.suburbs==='none'?.65+.35*f:cfg.suburbs==='few'?.25+.75*f:T.imported&&cfg.suburbs==='extensive'?.85*f:f) * (1 + dc / cfg.ribbonFade*pressure*fringe)*organization;
    };
    let seeded=0;
    const anywhere = within || (() => true);
    for(const o of [...origins, ...nuclei])if(o.episode===2||nuclei.includes(o))seeded+=flood(2,[T.idx(...o.point)],Math.round(cfg.b2*o.share),cost2,i=>T.bank[i]===o.component&&anywhere(i));
    flood(2, null, Math.max(0,cfg.b2-seeded), cost2, anywhere);

    // Episode 3: infill of the ground already hemmed in by earlier growth.
    const r3 = roads(2);
    const occ = new Float32Array(n);
    for (let i = 0; i < n; i++) occ[i] = T.dev[i] ? 1 : 0;
    const radius=cfg.large?Math.max(1,Math.round(Math.min(320,Math.max(130,Math.sqrt(cfg.large.targetKm2*1e6/Math.PI)*.06))/c)):13;
    const dens = blur(T, blur(T, occ, radius), radius);
    // Imported infill also decays with distance by Pressure: a declining town fills in close to its centre.
    const reachOf = T.imported ? Math.sqrt(T.imported.target * 1e6 / Math.PI) : 1;
    const cost3 = (i) => cfg.large ? base[i]*(.65+1.1*(1-dens[i])**2)*(r3.dist[i]<60?.9:1)*(1+Math.hypot(T.cx(i)-S.M[0],T.cy(i)-S.M[1])/Math.sqrt(cfg.large.targetKm2*1e6/Math.PI)) : base[i] * (0.25 + 3.2 * (1 - dens[i]) ** 2) * (r3.dist[i] < 40 ? 0.7 : 1) * (T.imported ? 1 + cfg.infillReach * Math.hypot(T.cx(i) - S.M[0], T.cy(i) - S.M[1]) / reachOf : 1);
    flood(3, null, cfg.b3, cost3, anywhere);
    if (within) flood(3, null, Infinity, () => 1, within);
    // The glacis is cleared after growth: suburbs grew against the wall and stay joined round it, but the band
    // before the wall (outside the corridors of the principal ways through its gates) stays open ground.
    if (T.glacis) for (let i = 0; i < n; i++) if (T.glacis[i]) T.dev[i] = 0;
    T.routeNear = r3.label;
    if (T.imported) T.roadDist = r3.dist;

    // Episode 4: one limited planned extension laid out beside an existing road.
    for (let pk = 0; pk < cfg.planned; pk++) {
      const lab = new Int16Array(n).fill(-1);
      for (let i = 0; i < n; i++) if (T.dev[i]) lab[i] = 0;
      const dd = chamfer(T, lab).dist;
      const Lu = cfg.plannedSize[0] * rnd.range(0.9, 1.15), Lv = cfg.plannedSize[1] * rnd.range(0.9, 1.15);
      const isDev = (q) => q >= 0 && T.dev[q] > 0;
      const free = (i) => i >= 0 && !T.dev[i] && T.canDev(i);
      let best = null;
      for (let i = 0; i < n; i += 3) {
        if (!free(i) || r3.dist[i] > c || dd[i] > 4 * c) continue;
        const x = T.cx(i), y = T.cy(i);
        const near = G.nearestOnEdges(x, y, 2.5 * c, (e) => !e.bridge);
        if (!near) continue;
        const A = G.nodes[near.e.a], B = G.nodes[near.e.b];
        const el = Math.hypot(B.x - A.x, B.y - A.y);
        const tx = (B.x - A.x) / el, ty = (B.y - A.y) / el;
        // The extension runs along the road, away from the town edge it starts at.
        for (const du of [1, -1]) for (const s of [1, -1]) {
          const ax = tx * du, ay = ty * du, ux = -ty * s, uy = tx * s;
          let ok = 0, tot = 0, hitRoad = 0, adj = 0, adjTot = 0;
          for (let u = 0; u <= Lu; u += 2 * c) for (let v = 2 * c; v <= Lv; v += 2 * c) {
            const q = T.idx(x + ax * u + ux * v, y + ay * u + uy * v);
            tot++;
            if (free(q) && T.bank[q] === T.bank[i]) ok++;
            if (q >= 0 && v > 3 * c && r3.dist[q] === 0) hitRoad++;
          }
          for (let v = 2 * c; v <= 130; v += 2 * c) { adjTot++; if (isDev(T.idx(x - ax * 3 * c + ux * v, y - ay * 3 * c + uy * v))) adj++; }
          const score = ok / tot + 0.6 * (adj / adjTot) - hitRoad * 0.03 - Math.hypot(x - S.M[0], y - S.M[1]) / 2500 + rnd() * 0.08 + (T.bank[i] === S.foundation.homeComponent ? 0.05 : 0);
          if (ok / tot >= 0.8 && adj / adjTot >= 0.34 && (!best || score > best.score)) best = { score, x, y, tx: ax, ty: ay, ux, uy, i };
        }
      }
      if (!best) { S.notes.push('No suitable site for a planned extension.'); break; }
      const id = pk + 1;
      const inRect = (q) => {
        const dx = T.cx(q) - best.x, dy = T.cy(q) - best.y;
        const u = dx * best.tx + dy * best.ty, v = dx * best.ux + dy * best.uy;
        return u >= -c && u <= Lu && v >= -c && v <= Lv;
      };
      const stack = [best.i];
      const cells = [];
      T.plannedId[best.i] = id;
      while (stack.length) {
        const q = stack.pop();
        cells.push(q);
        const x = q % nx, y = (q / nx) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue;
          const v = yy * nx + xx;
          if (T.plannedId[v] || !free(v) || !inRect(v)) continue;
          T.plannedId[v] = id;
          stack.push(v);
        }
      }
      for (const q of cells) T.dev[q] = 4;
      S.planned.push({ id, x: best.x, y: best.y, tx: best.tx, ty: best.ty, ux: best.ux, uy: best.uy, Lu, Lv, cells: cells.length });
    }

    // Enclosing walls (imported, Walls: Enclosing): one closed town wall round each bank's whole development, raised after
    // the last episode, so nothing of the City stands outside a wall. The developed ground is closed over gaps of up to
    // about 80 m, so a course runs round a re-entrant rather than into it (the ground it takes in stays open); a precinct
    // inside keeps 30 m between its wall and the town's. A bank holding a founding square or precinct (a far-bank
    // bridgehead) always has its own wall; any other bank with too little development for one (under 2 ha or a twentieth
    // of the City) gives that ground up, as does anything a simplified course leaves outside.
    if (enclosing) {
      const homeBank = S.foundation.homeComponent, precincts = (S.defences || []).slice(), towns = [], banks = new Map();
      let total = 0; for (let i = 0; i < n; i++) if (T.dev[i]) { banks.set(T.bank[i], (banks.get(T.bank[i]) || 0) + 1); total++; }
      const founded = new Set(S.reserved.map(q => T.bank[T.idx(...GM.centroid(q.poly))]));
      const r = Math.max(1, Math.round(40 / c)), box = (2 * r + 1) ** 2;
      const sums = src => { const W1 = nx + 1, P = new Int32Array(W1 * (ny + 1));
        for (let y = 0; y < ny; y++) { let row = 0; for (let x = 0; x < nx; x++) { row += src[y * nx + x]; P[(y + 1) * W1 + x + 1] = P[y * W1 + x + 1] + row; } }
        return (x, y) => { const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(nx - 1, x + r), y1 = Math.min(ny - 1, y + r); return P[(y1 + 1) * W1 + x1 + 1] - P[y0 * W1 + x1 + 1] - P[(y1 + 1) * W1 + x0] + P[y0 * W1 + x0]; }; };
      const whole = idealCourse(precincts);
      if (whole) towns.push({ polygon: whole, closed: true, kind: 'town', towers: 0, phase: 3, enclosing: true });
      else {
      // Banks whose development faces each other across a channel are walled as one: the course crosses the water.
      // Units are tried largest first; one that finds no crossing course is walled bank by bank as before.
      const ordered = [...banks].sort((a, b) => b[1] - a[1] || a[0] - b[0]), queue = [];
      { const lead = new Map(ordered.map(([bank]) => [bank, bank])), find = b => { while (lead.get(b) !== b) b = lead.get(b); return b; };
        if (L.cityChannels(T)) { const all = new Uint8Array(n); for (let i = 0; i < n; i++) if (T.dev[i]) all[i] = 1;
          for (const s of channelStrip(T, all)) { const a = find(T.bank[s.a]), b = find(T.bank[s.b]); if (a !== b && lead.has(a) && lead.has(b)) lead.set(b, a); } }
        const units = new Map(); for (const [bank] of ordered) { const key = find(bank); if (!units.has(key)) { units.set(key, new Set()); queue.push(units.get(key)); } units.get(key).add(bank); } }
      while (queue.length) {
        const unit = queue.shift(), member = b => unit.has(b), count = [...unit].reduce((sum, b) => sum + banks.get(b), 0);
        if (!member(homeBank) && ![...unit].some(b => founded.has(b)) && (count * c * c < 2e4 || count < total * .05)) continue;
        const own = new Uint8Array(n); for (let i = 0; i < n; i++) if (T.dev[i] && member(T.bank[i])) own[i] = 1;
        for (const w of precincts) {
          if (!member(T.bank[T.idx(...GM.centroid(w.polygon))])) continue;
          const xs = w.polygon.map(p => p[0]), ys = w.polygon.map(p => p[1]);
          for (let y = Math.max(0, Math.floor((Math.min(...ys) - 32) / c)); y <= Math.min(ny - 1, Math.floor((Math.max(...ys) + 32) / c)); y++) for (let x = Math.max(0, Math.floor((Math.min(...xs) - 32) / c)); x <= Math.min(nx - 1, Math.floor((Math.max(...xs) + 32) / c)); x++) {
            const i = y * nx + x; if (T.canDev(i) && member(T.bank[i]) && (GM.pip(T.cx(i), T.cy(i), w.polygon) || GM.distPoly(T.cx(i), T.cy(i), w.polygon) < 30)) own[i] = 1;
          }
        }
        const near = sums(own), grown = new Uint8Array(n);
        for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) if (near(x, y)) grown[y * nx + x] = 1;
        const full = sums(grown), mask = new Uint8Array(n);
        for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const i = y * nx + x; if (T.riverDist[i] >= c * 1.5 && (own[i] || full(x, y) === box && T.canDev(i) && member(T.bank[i]))) mask[i] = 1; }
        const inside = precincts.filter(w => member(T.bank[T.idx(...GM.centroid(w.polygon))]));
        // Where this ground faces itself across a channel, the same closing is taken over the water as well: the channel
        // between the facing stretches and the gaps of up to about 80 m beside it belong to the town, so the course
        // crosses where the water enters and leaves it. No sound crossing course: the dry course below, as before.
        let polygon = null;
        const water = L.cityChannels(T) ? channelStrip(T, own) : [];
        if (water.length) {
          const wet = new Uint8Array(n), both = own.slice(); for (const q of water) both[q.i] = wet[q.i] = 1;
          const near2 = sums(both), grown2 = new Uint8Array(n); for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) if (near2(x, y)) grown2[y * nx + x] = 1;
          const full2 = sums(grown2), over = new Uint8Array(n), strip = new Uint8Array(n);
          for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const i = y * nx + x, closed = full2(x, y) === box;
            if (T.riverDist[i] >= c * 1.5) { if (own[i] || closed && T.canDev(i) && member(T.bank[i])) over[i] = 1; }
            else if (wet[i] || closed && channelCell(T, i)) over[i] = strip[i] = 1; }
          polygon = defensiveContour(T, S, over, inside, shaped ? [9, 6, 0] : [24, 12, 6, 0], strip);
        }
        if (unit.size > 1 && !polygon) { queue.unshift(...ordered.filter(([b]) => member(b)).map(([b]) => new Set([b]))); continue; }
        if (!polygon) polygon = defensiveContour(T, S, mask, inside, shaped ? [9, 6, 0] : undefined);
        // The closed-over ground has no clear course (a reservation or water in a re-entrant): the wall then follows the
        // developed ground itself, unclosed, before anything is refused.
        let polygon2 = polygon;
        if (!polygon2 && T.imported) { const tight = new Uint8Array(n); for (let i = 0; i < n; i++) if (own[i] && T.riverDist[i] >= c * 1.5) tight[i] = 1;
          polygon2 = defensiveContour(T, S, tight, inside, [12, 6, 0]); }
        // Last, the course stands off the development by the closing distance, so a square or precinct at the very edge
        // of town lies well inside it.
        if (!polygon2 && T.imported) { const wide = new Uint8Array(n); for (let i = 0; i < n; i++) if (T.riverDist[i] >= c * 1.5 && (own[i] || grown[i] && T.canDev(i) && member(T.bank[i]))) wide[i] = 1;
          polygon2 = defensiveContour(T, S, wide, inside, [24, 12, 6, 0]); }
        if (!polygon2) { if (member(homeBank)) throw new Error('City defences: the developed City cannot be enclosed by a clear wall.'); continue; }
        const course = { polygon: polygon2, closed: true, kind: 'town', towers: 0, phase: 3, enclosing: true };
        if (precincts.some(p => L.wallSegments(p).some(([a, b]) => L.wallSegments(course).some(([q, s]) => GM.segInt(...a, ...b, ...q, ...s))))) throw new Error('City defences: the enclosing wall and a precinct wall cross.');
        towns.push(course);
      }
      }
      const walled = new Uint8Array(n);
      for (const { polygon: p } of towns) for (let y = 0; y < ny; y++) {
        const cy = (y + .5) * c, xs = [];
        for (let k = 0; k < p.length; k++) { const a = p[k], b = p[(k + 1) % p.length]; if ((a[1] > cy) !== (b[1] > cy)) xs.push(a[0] + (cy - a[1]) * (b[0] - a[0]) / (b[1] - a[1])); }
        xs.sort((u, v) => u - v);
        for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(xs[k] / c - .5)); x < nx && (x + .5) * c < xs[k + 1]; x++) walled[y * nx + x] = 1;
      }
      let given = 0; for (let i = 0; i < n; i++) if (T.dev[i] && !walled[i]) { T.dev[i] = 0; T.plannedId[i] = 0; given++; }
      if (given * c * c >= 5000) S.notes.push('Enclosing walls: ' + (given * c * c / 1e4).toFixed(1) + ' ha of development outside every wall was given up.');
      if (towns.length) {
        for (const w of towns) w.towers = towerCount(w);
        S.defences = [...towns, ...precincts];
        if (cfg.glacis > 0) { if (!T.glacis) T.glacis = new Uint8Array(n); layGlacis(towns, r3.dist); }
        leadOut(towns);
        waterCrossings();
      }
    }
  };

  // Secondary corridors are justified by real accumulated development and a
  // measured street-network detour. They join inherited/internal arterials across
  // grown quarters, never prescribe a radial/circular municipal envelope.
  L.metropolitanLinks = function(T,G,S,cfg) {
    const samples=[],spacing=400;
    for(const e of G.live()) {
      if(e.kind!=='primary'||e.bridge||e.plaza)continue;
      const a=G.nodes[e.a],b=G.nodes[e.b],length=G.len(e);
      for(let d=100;d<length-70&&samples.length<256;d+=spacing) {
        const p=[a.x+(b.x-a.x)*d/length,a.y+(b.y-a.y)*d/length],i=T.idx(...p);
        if(i>=0&&T.dev[i]&&!S.reserved.some(r=>GM.distPoly(...p,r.poly)<40))samples.push(p);
      }
    }
    const radius=Math.sqrt(cfg.large.targetKm2*1e6/Math.PI),pairs=[],seen=new Set();
    for(let i=0;i<samples.length;i++) {
      const a=samples[i],near=samples.map((b,j)=>({b,j,d:Math.hypot(a[0]-b[0],a[1]-b[1])})).filter(p=>p.j!==i&&p.d>350&&p.d<Math.min(1800,radius*.9)).sort((a,b)=>a.d-b.d||a.j-b.j).slice(0,6);
      for(const {b,j,d}of near) {
        const key=Math.min(i,j)+','+Math.max(i,j);if(seen.has(key))continue;seen.add(key);
        if(T.bank[T.idx(...a)]!==T.bank[T.idx(...b)]||T.drySegment&&!T.drySegment(...a,...b))continue;
        let covered=0,total=0;for(let s=0;s<=d;s+=20){total++;const q=T.idx(a[0]+(b[0]-a[0])*s/d,a[1]+(b[1]-a[1])*s/d);if(q>=0&&T.dev[q])covered++;}
        if(covered/total<.9)continue;
        if(S.reserved.some(r=>GM.pip((a[0]+b[0])/2,(a[1]+b[1])/2,r.poly)||r.poly.some((p,k)=>GM.segInt(...a,...b,...p,...r.poly[(k+1)%r.poly.length]))))continue;
        pairs.push({a,b,d,reach:Math.hypot((a[0]+b[0])/2-S.M[0],(a[1]+b[1])/2-S.M[1])});
      }
    }
    pairs.sort((a,b)=>b.reach-a.reach||a.d-b.d);
    const costs=new Float32Array(T.n);
    for(let i=0;i<T.n;i++)costs[i]=T.dev[i]&&T.canDev(i)?1+1.2*L.slopeFriction(T.slopeN[i]*L.SAGA_SLOPE.steep):Infinity;
    for(const r of S.reserved) {
      const x0=Math.max(0,Math.floor(Math.min(...r.poly.map(p=>p[0]))/T.c)),x1=Math.min(T.nx-1,Math.floor(Math.max(...r.poly.map(p=>p[0]))/T.c)),y0=Math.max(0,Math.floor(Math.min(...r.poly.map(p=>p[1]))/T.c)),y1=Math.min(T.ny-1,Math.floor(Math.max(...r.poly.map(p=>p[1]))/T.c));
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){const i=y*T.nx+x;if(GM.pip(T.cx(i),T.cy(i),r.poly))costs[i]=Infinity;}
    }
    const detour=(a,b)=>{
      const start=G.nearestOnEdges(...a,3,e=>e.kind!=='local'),end=G.nearestOnEdges(...b,3,e=>e.kind!=='local');if(!start||!end)return 0;
      const heap=new L.Heap(),dist=new Float64Array(G.nodes.length).fill(Infinity);
      for(const id of [start.e.a,start.e.b]){const n=G.nodes[id],d=Math.hypot(n.x-a[0],n.y-a[1]);dist[id]=d;heap.push(d,id);}
      let best=Infinity;
      while(heap.size){const id=heap.pop(),cost=heap.key;if(cost>dist[id])continue;if(cost>best)break;const n=G.nodes[id];if(id===end.e.a||id===end.e.b)best=Math.min(best,cost+Math.hypot(n.x-b[0],n.y-b[1]));for(const e of n.e){const to=e.a===id?e.b:e.a,next=cost+G.len(e);if(next<dist[to]){dist[to]=next;heap.push(next,to);}}}
      return best;
    };
    const limit=Math.min(24,Math.max(3,Math.round(Math.sqrt(T.dev.reduce((s,v)=>s+(v?T.c*T.c/10000:0),0)/400)*4)));
    let made=0,peripheral=0;
    for(const {a,b,d,reach}of pairs.slice(0,128)) {
      if(made>=limit)break;if(detour(a,b)<d*1.45)continue;
      if(S.addRoute(a,b,{kind:'secondary',episode:3,route:-1,connector:true},{disc:1,truncate:false,mult:costs})){made++;if(reach>radius*.55)peripheral++;}
    }
    S.notes.push('Developed district links: '+made+' secondary corridors, including '+peripheral+' peripheral detour connections.');
  };

  // Split the developed ground into neighbourhoods bounded by main streets and the wall.
  L.neighbourhoods = function (T, G, S, cfg, rnd) {
    const { n, nx, ny, c } = T;
    const nb = (T.nb = new (cfg.large?Int32Array:Int16Array)(n).fill(-1));
    const barrier = new Int16Array(n).fill(-1);
    rasterEdges(T, G, (e) => e.kind !== 'local' || e.plaza, barrier, () => 1);
    for (const wall of L.defenceStructures(S)) {
      for (const [a,b] of L.wallSegments(wall)) {
        const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (c * 0.5));
        for (let s = 0; s <= steps; s++) {
          const i = T.idx(a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps);
          if (i >= 0) barrier[i] = 1;
        }
      }
    }
    let count = 0;
    for (const P of S.planned) {
      for (let i = 0; i < n; i++) if (T.plannedId[i] === P.id) nb[i] = count;
      P.nb = count++;
    }
    const open = (i) => T.dev[i] && barrier[i] < 0 && nb[i] < 0;
    let cells = [];
    for (let i = 0; i < n; i++) if (open(i)) cells.push(i);
    if (T.imported) {
      // Seed order is a hash of each cell's fixed position: adding or removing ground (another calibration pass, a
      // Profile change) moves neighbourhood seeds only where that ground is, instead of reshuffling them all.
      const seedOf = T.imported.info.urbanSeed, keys = new Float64Array(cells.length);
      for (let k = 0; k < cells.length; k++) keys[k] = L.hash(seedOf, cells[k], 4099) * 2097152 + cells[k];
      keys.sort();
      cells = Array.from(keys, v => v % 2097152);
    } else for (let k = cells.length - 1; k > 0; k--) {
      const j = Math.floor(rnd() * (k + 1));
      const t = cells[k]; cells[k] = cells[j]; cells[j] = t;
    }
    const rad = [0, 125, 190, 185, 200].map((v, ep) => v * cfg.nbScale * (ep === 1 || ep === 3 ? (cfg.historyGrain || 1) : 1) * Math.pow(cfg.districtGrain||1,ep===1?.55:1));
    const seeds = [], buckets=new Map(), bucket=200, maxRadius=Math.max(...rad);
    for (const i of cells) {
      const x = T.cx(i), y = T.cy(i), r = rad[T.dev[i]];
      let near=seeds;
      if(cfg.large){near=[];const reach=(r+maxRadius)/2;for(let yy=Math.floor((y-reach)/bucket);yy<=Math.floor((y+reach)/bucket);yy++)for(let xx=Math.floor((x-reach)/bucket);xx<=Math.floor((x+reach)/bucket);xx++)near.push(...(buckets.get(xx+','+yy)||[]));}
      if (near.every((s) => Math.hypot(s.x - x, s.y - y) >= (r + s.r) / 2)) {const s={x,y,r,i};seeds.push(s);if(cfg.large){const key=Math.floor(x/bucket)+','+Math.floor(y/bucket);if(!buckets.has(key))buckets.set(key,[]);buckets.get(key).push(s);}}
    }
    const spread = (queue) => {
      for (let h = 0; h < queue.length; h++) {
        const q = queue[h];
        const x = q % nx, y = (q / nx) | 0;
        if (x > 0 && open(q - 1)) { nb[q - 1] = nb[q]; queue.push(q - 1); }
        if (x < nx - 1 && open(q + 1)) { nb[q + 1] = nb[q]; queue.push(q + 1); }
        if (y > 0 && open(q - nx)) { nb[q - nx] = nb[q]; queue.push(q - nx); }
        if (y < ny - 1 && open(q + nx)) { nb[q + nx] = nb[q]; queue.push(q + nx); }
      }
    };
    const queue = [];
    for (const s of seeds) { nb[s.i] = count++; queue.push(s.i); }
    spread(queue);
    for (let i = 0; i < n; i++) if (open(i)) { nb[i] = count++; spread([i]); }

    // Dissolve fragments, then hand barrier and leftover cells to a neighbour.
    const size = new Int32Array(count);
    for (let i = 0; i < n; i++) if (nb[i] >= 0) size[nb[i]]++;
    for (let i = 0; i < n; i++) if (nb[i] >= 0 && size[nb[i]] < cfg.nbMin && !T.plannedId[i]) nb[i] = -1;
    for (let pass = 0; pass < 60; pass++) {
      let changed = false;
      for (let i = 0; i < n; i++) {
        if (!T.dev[i] || nb[i] >= 0) continue;
        const x = i % nx, y = (i / nx) | 0;
        let got = -1;
        for (let dy = -1; dy <= 1 && got < 0; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue;
          const v = nb[yy * nx + xx];
          if (v >= 0 && T.bank[yy * nx + xx] === T.bank[i]) { got = v; break; }
        }
        if (got >= 0) { nb[i] = -2 - got; changed = true; }
      }
      for (let i = 0; i < n; i++) if (nb[i] < -1) nb[i] = -2 - nb[i];
      if (!changed) break;
    }

    // Describe each neighbourhood and derive its growth character.
    const st = [];
    for (let k = 0; k < count; k++) st.push({ cells: 0, ep: [0, 0, 0, 0, 0], rd: 0, sl: 0, x: 0, y: 0, far: 0, routes: new Map() });
    for (let i = 0; i < n; i++) {
      const k = nb[i];
      if (k < 0) continue;
      const s = st[k];
      s.cells++; s.ep[T.dev[i]]++; s.rd += Math.min(T.riverDist[i], 400); s.sl += T.slopeN[i];
      s.x += T.cx(i); s.y += T.cy(i);
      if (T.bank[i] === S.farBank) s.far++;
      const r = T.routeNear[i];
      s.routes.set(r, (s.routes.get(r) || 0) + 1);
    }
    const map = new (cfg.large?Int32Array:Int16Array)(count).fill(-1);
    const list = [], districts = [], dkey = new Map();
    for (let k = 0; k < count; k++) {
      const s = st[k];
      if (!s.cells) continue;
      const cx = s.x / s.cells, cy = s.y / s.cells;
      const far = s.far > s.cells / 2;
      let ep = 1;
      for (let e = 2; e <= 4; e++) if (s.ep[e] > s.ep[ep]) ep = e;
      const planned = S.planned.find((P) => P.nb === k);
      let ch, name;
      const wind = L.compass(cx - S.M[0], cy - S.M[1]);
      // Imported relief is read in Saga's slope classes. Only hillsides well beyond `sheer` take the Hillside name;
      // their streets keep their own history's grammar, adapted to the slope by `relief` (streets.js).
      const relief = T.imported ? L.reliefStrength(s.sl / s.cells * L.SAGA_SLOPE.steep) : 0;
      if (planned) { ch = 'planned'; name = 'New Town'; }
      else if (ep === 1) { ch = 'organic'; name = far ? 'Bridge End' : S.wall && GM.pip(cx, cy, S.wall) ? 'Old Town' : 'Old Town fringe'; }
      else if (s.rd / s.cells < 75) { ch = 'waterfront'; name = far ? 'Far Quay' : 'Riverside'; }
      else if (T.imported ? relief >= .6 : s.sl / s.cells > 0.45) { ch = 'terrain'; name = wind + ' Hillside'; }
      else if (ep === 2) {
        ch = 'roadside';
        let br = -1, bc = 0;
        for (const [r, v] of s.routes) if (v > bc) { bc = v; br = r; }
        name = S.routes[br] ? S.routes[br].name.replace(' road', ' Road') + ' suburb' : wind + ' suburb';
      } else { ch = 'infill'; name = (far ? 'Far ' : '') + wind + ' Quarter'; }
      const reach=Math.hypot(cx-S.M[0],cy-S.M[1])/Math.sqrt(T.imported?.target*1e6/Math.PI||1);
      if(cfg.suburbs==='none'&&ch==='roadside'||cfg.suburbs==='few'&&ch==='roadside'&&reach<.9){ch='infill';name=wind+' Quarter';}
      let role;
      if (cfg.large || (cfg.centreCount||1)>1) {
        const origin=S.foundation.origins.filter(o=>o.centre).sort((a,b)=>Math.hypot(cx-a.point[0],cy-a.point[1])-Math.hypot(cx-b.point[0],cy-b.point[1]))[0];
        const centre=S.centres.find(c=>c.id===origin.centre);
        name=centre.name+' — '+name;
        if(cfg.large)role=centre.role||'market';
      }
      let d = dkey.get(name);
      if (d === undefined) {
        d = districts.length;
        dkey.set(name, d);
        districts.push({ id: d, name, character: ch, episode: ep, neighbourhoods: [],...(cfg.large?{role}:{} ) });
      }
      map[k] = list.length;
      districts[d].neighbourhoods.push(list.length);
      const intramural = T.imported && L.defenceStructures(S).some(w => w.closed && w.kind === 'town' && GM.pip(cx, cy, w.polygon));
      list.push({ id: list.length, character: ch, episode: ep, district: d, cells: s.cells, x: cx, y: cy, planned: planned || null,...(cfg.large?{role}:{} ),...(cfg.profileStructure?{fringe:Math.max(0,Math.min(1,reach-.5))}:{} ),
        ...(T.imported ? { relief, grammar: ch === 'terrain' ? (ep === 2 ? 'roadside' : 'infill') : ch, intramural } : {}) });
    }
    for (let i = 0; i < n; i++) if (nb[i] >= 0) nb[i] = map[nb[i]];
    for (const P of S.planned) P.nb = map[P.nb];
    S.neighbourhoods = list;
    S.districts = districts;
    if(T.imported && (cfg.growth!=='organic'||cfg.pattern==='planned')) {
      // Mixed histories are local planning campaigns interleaved with later
      // organic quarters. Rank a seeded spatial field over real neighbourhoods;
      // neither a compass half-plane nor the map frame chooses their history.
      const campaigns=L.noise(T.imported.info.urbanSeed+52937),patch=Math.max(250,Math.min(350,Math.sqrt(T.imported.target*1e6)/5));
      // New fringe quarters of a growing town are its most likely surveyed campaigns.
      const fresh=N=>(S.nuclei||[]).some(o=>Math.hypot(N.x-o.point[0],N.y-o.point[1])<250)?1:0;
      const candidates=list.filter(N=>N.episode!==1&&N.cells*c*c>=4000).map(N=>({N,score:campaigns((N.x-S.M[0])/patch,(N.y-S.M[1])/patch,2)+fresh(N)})).sort((a,b)=>b.score-a.score||a.N.id-b.N.id);
      const mixed=new Set(),half=candidates.reduce((s,p)=>s+p.N.cells,0)/2;
      let selected=0;
      for(const {N}of candidates){if(selected>=half)break;mixed.add(N.id);selected+=N.cells;}
      const groups=new Map();
      for(const N of list) {
        const core=N.episode===1;
        const surveyed=cfg.pattern==='planned'&&core || cfg.growth==='planned'&&(!core||cfg.age==='young') || cfg.growth==='mixed'&&mixed.has(N.id);
        if(!surveyed || N.cells*c*c<4000)continue;
        const key=N.district+':'+N.episode;
        if(!groups.has(key))groups.set(key,[]);groups.get(key).push(N);
      }
      const surveyOf=new Map();
      const history=S.centres.filter(p=>p.identity!=='access'&&!p.phase),axes=new Map();
      const historyOf=N=>history.reduce((a,b)=>!a||Math.hypot(b.x-N.x,b.y-N.y)<Math.hypot(a.x-N.x,a.y-N.y)?b:a,null);
      for(const centre of history) {
        const publicGround=S.reserved.find(r=>r.id===centre.id),edge=publicGround?.poly.map((a,k)=>{const b=publicGround.poly[(k+1)%publicGround.poly.length];return {dx:b[0]-a[0],dy:b[1]-a[1],length:Math.hypot(b[0]-a[0],b[1]-a[1])};}).sort((a,b)=>b.length-a.length)[0];
        let angle=edge?Math.atan2(edge.dy,edge.dx):Math.atan2(S.nrm[1],S.nrm[0]);
        const principal=Math.atan2(S.nrm[1],S.nrm[0]);angle+=Math.round((principal-angle)/(Math.PI/2))*Math.PI/2;
        if(Math.abs(angle-principal)<Math.PI/9)angle=principal;
        axes.set(centre.id,[Math.cos(angle),Math.sin(angle)]);
      }
      for(const members of groups.values()) {
        const cells=members.reduce((s,N)=>s+N.cells,0),x=members.reduce((s,N)=>s+N.x*N.cells,0)/cells,y=members.reduce((s,N)=>s+N.y*N.cells,0)/cells;
        const near=G.nearestOnEdges(x,y,1500,e=>e.kind!=='local'&&!e.bridge&&!e.plaza);
        if(!near)continue;
        const centre=historyOf({x,y});
        let [tx,ty]=axes.get(centre?.id)||S.nrm;
        let alignment='history';
        const i=T.idx(x,y),r=(T.riverDirections||T.river?.pts)?.[T.riverIdx[i]];
        if(members[0].character==='waterfront'&&r){tx=r.tx;ty=r.ty;alignment='waterfront';}
        // A surveyed quarter on a real hillside follows its contours (an elevated/valley founding, or imported
        // ground whose relief strength is at least one half); ordinary ground keeps its historical bearing.
        const groupRelief=members.reduce((s,N)=>s+(N.relief||0)*N.cells,0)/cells;
        if(T.relief&&members[0].character==='terrain'||T.imported&&groupRelief>=.5) {
          alignment='relief';
          if(T.relief?.axis){[tx,ty]=T.relief.axis;}
          else {const h=(xx,yy)=>{const j=T.idx(xx,yy);return j>=0?T.elev[j]:T.elev[i];},gx=h(x+30,y)-h(x-30,y),gy=h(x,y+30)-h(x,y-30),norm=Math.hypot(gx,gy);if(norm>.00001){tx=-gy/norm;ty=gx/norm;}}
        }
        const fringe=members.reduce((s,N)=>s+(N.fringe||0)*N.cells,0)/cells;
        const roleGrain=members.reduce((s,N)=>s+N.cells*(N.role==='merchant'?.9:N.role==='residential'||N.role==='suburb'?1.08:1),0)/cells;
        // Adjacent surveyed episodes share their historical centre's bearing.
        // Only actual waterfronts/relief justify a different local alignment.
        // Imported proportions come from the survey's own place, so one quarter's choice survives a neighbour's change.
        const pr=T.imported?L.localRng(T.imported.info.urbanSeed,x/50,y/50,71):rnd;
        const aspect=pr.range(.78,1.42),scale=pr.range(.88,1.16);
        const intramural=members.some(N=>N.intramural);
        const P={id:S.planned.length+1,x:near.x,y:near.y,cx:x,cy:y,layout:'grid',alignment,tx,ty,ux:-ty,uy:tx,Lu:0,Lv:0,cells,cellIndices:[],nb:members[0].id,survey:true,episode:members[0].episode,fringe,roleGrain,...(intramural?{intramural}:{}),history:centre?.id,centreU:(x-near.x)*tx+(y-near.y)*ty,centreV:-(x-near.x)*ty+(y-near.y)*tx,grid:{u:scale*aspect,v:scale/aspect,merge:pr()<.55?pr.int(3,5):0,avenues:pr.int(4,6)}};
        S.planned.push(P);
        for(const N of members){surveyOf.set(N.id,P);N.character='planned';N.planned=P;}
      }
      for(let i=0;i<n;i++) {
        const P=surveyOf.get(nb[i]);if(!P||!T.dev[i])continue;
        T.plannedId[i]=P.id;
        P.cellIndices.push(i);
        const dx=T.cx(i)-P.x,dy=T.cy(i)-P.y;
        P.Lu=Math.max(P.Lu,Math.abs(dx*P.tx+dy*P.ty)+c);P.Lv=Math.max(P.Lv,Math.abs(dx*P.ux+dy*P.uy)+c);
      }
      // One design vocabulary per City, with a bounded number of compositions.
      // Retained landmarks take precedence; an avenue court can also justify a
      // local plan without inventing another historical centre or institution.
      const design=L.rng(T.imported.info.urbanSeed+73471);
      const layout=['radial','radial','octagonal','hexagonal','star','triangular'][design.int(0,5)],shape=L.surveyShape(layout);
      const roll=design(),target=T.imported.target;
      const limit=target<.25?0:target<1?(roll<.3?0:1):target<8?(roll<.18?0:roll<.78?1:2):(roll<.22?0:roll<.52?1:2);
      const focuses=S.reserved.filter(r=>r.type==='institution'||S.centres.some(p=>p.id===r.id&&p.identity!=='access'));
      const courts=[],walls=L.defenceStructures(S);
      const baseAt=(x,y)=>{
        const i=T.idx(x,y),N=list[nb[i]];if(!N||!T.dev[i]||!T.canDev(i))return null;
        const held=surveyOf.get(N.id);if(held)return held;
        if(cfg.growth==='organic')return null;
        const centre=historyOf(N),[tx,ty]=axes.get(centre?.id)||S.nrm;
        return {survey:true,tx,ty,ux:-ty,uy:tx,alignment:'history',history:centre?.id,episode:Math.max(2,N.episode),fringe:N.fringe||0,roleGrain:1,nb:N.id};
      };
      // Planned and Mixed Cities may rebuild part of an old core for a composition (owner decision, 2026-10-17): an old or
      // ancient City can be a planned one. At most half of the old core goes (`coreShare`); public ground, precincts and
      // walls keep their clearances below, and an Organic City's core is never rebuilt.
      const oldCore=i=>T.dev[i]===1&&!T.plannedId[i];
      let coreCells=0;for(let i=0;i<n;i++)if(oldCore(i)&&nb[i]>=0)coreCells++;
      const coreShare=.5;
      const eligible=i=>i>=0&&nb[i]>=0&&T.dev[i]&&T.canDev(i)&&(T.plannedId[i]||cfg.growth!=='organic');
      if(limit)for(const e of G.edges) {
        if(courts.length>=244)break;
        if(e.dead||e.kind==='local'||e.bridge||e.plaza)continue;
        const A=G.nodes[e.a],B=G.nodes[e.b],length=Math.hypot(B.x-A.x,B.y-A.y);
        for(let d=length/2;d<length;d+=160) {
          if(courts.length>=244)break;
          const x=A.x+(B.x-A.x)*d/length,y=A.y+(B.y-A.y)*d/length,i=T.idx(x,y),P=baseAt(x,y);
          if(!P||!eligible(i)||S.reserved.some(r=>GM.distPoly(x,y,r.poly)<100))continue;
          const poly=[[1,1],[1,-1],[-1,-1],[-1,1]].map(([u,v])=>[x+P.tx*u*34+P.ux*v*25,y+P.ty*u*34+P.uy*v*25]);
          if(poly.some((a,k)=>{
            const b=poly[(k+1)%poly.length],steps=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/4);
            if(T.drySegment&&!T.drySegment(...a,...b))return true;
            for(let s=0;s<=steps;s++) {
              const px=a[0]+(b[0]-a[0])*s/steps,py=a[1]+(b[1]-a[1])*s/steps,j=T.idx(px,py);
              if(!eligible(j)||walls.some(w=>L.wallDistance(px,py,w)<18))return true;
            }
            return false;
          }))continue;
          courts.push({id:'avenue-court-'+courts.length,type:'square',name:'Avenue court',poly,court:true});
        }
      }
      // Some real Cities have no main street outside the old core yet. A roomy
      // later neighbourhood can still receive a public court, provided a short
      // developed-ground connection to the existing graph is proven first.
      const clearAccess=(x,y,px,py)=>{
        if(T.drySegment&&!T.drySegment(x,y,px,py))return false;
        if(walls.some(w=>L.wallSegments(w).some(([a,b])=>GM.segInt(x,y,px,py,...a,...b))))return false;
        const steps=Math.max(1,Math.ceil(Math.hypot(px-x,py-y)/Math.min(4,c/2)));
        for(let k=0;k<steps;k++){const xx=x+(px-x)*k/steps,yy=y+(py-y)*k/steps,i=T.idx(xx,yy);if(i<0||!T.dev[i]||!T.canDev(i)||S.reserved.some(r=>GM.pip(xx,yy,r.poly)))return false;}
        return true;
      };
      let tested=0,added=0;
      if(limit)for(const N of [...list].filter(N=>N.episode!==1&&N.cells*c*c>=4000).sort((a,b)=>b.cells-a.cells||a.id-b.id)) {
        if(tested++>=48||added>=12)break;
        const x=N.x,y=N.y,P=baseAt(x,y);if(!P||!eligible(T.idx(x,y))||S.reserved.some(r=>GM.distPoly(x,y,r.poly)<100))continue;
        const near=G.nearestOnEdges(x,y,400,e=>{
          if(e.kind==='local'||e.bridge||e.plaza)return false;
          const a=G.nodes[e.a],b=G.nodes[e.b],p=GM.ptSeg(x,y,a.x,a.y,b.x,b.y);return clearAccess(x,y,p.x,p.y);
        });
        if(!near||near.d<40)continue;
        const poly=[[1,1],[1,-1],[-1,-1],[-1,1]].map(([u,v])=>[x+P.tx*u*34+P.ux*v*25,y+P.ty*u*34+P.uy*v*25]);
        if(poly.some((a,k)=>{const b=poly[(k+1)%poly.length];if(T.drySegment&&!T.drySegment(...a,...b))return true;const steps=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/4);for(let s=0;s<=steps;s++){const px=a[0]+(b[0]-a[0])*s/steps,py=a[1]+(b[1]-a[1])*s/steps;if(!eligible(T.idx(px,py))||walls.some(w=>L.wallDistance(px,py,w)<18))return true;}return false;}))continue;
        courts.push({id:'neighbourhood-court-'+added,type:'square',name:'Neighbourhood court',poly,court:true,access:[near.x,near.y]});added++;
      }
      // Rank the bounded candidates once. Extra road segmentation cannot bias
      // every plan toward the first neighbourhood or a particular compass side.
      for(const court of courts)court.rank=T.imported?L.hash(T.imported.info.urbanSeed,...GM.centroid(court.poly).map(v=>Math.round(v)),83)/4294967296:rnd();
      courts.sort((a,b)=>a.rank-b.rank);focuses.push(...courts);
      const used=[];
      for(const focus of focuses) {
        if(used.length>=limit)break;
        const [cx,cy]=GM.centroid(focus.poly),i=T.idx(cx,cy),P=baseAt(cx,cy);
        if(!P)continue;
        const size=Math.max(...focus.poly.map(p=>Math.hypot(p[0]-cx,p[1]-cy))),minimum=Math.max(layout==='star'?100:72,(size+24)/shape.minFactor),pitch=Math.max(64,Math.min(96,82*(cfg.demandLane||1)*(cfg.districtGrain||1)))/shape.minFactor,bands=target<8?1:2;
        let inner=minimum,outer=inner+pitch*bands,fits=false;
        // A ring can frame an intact older core. Increase its inner radius to
        // clear that core; never replace historical streets to make room.
        const tries=focus.court?1:7;
        for(let attempt=0;attempt<tries&&!fits;attempt++) {
          inner=minimum+attempt*pitch;outer=inner+pitch*bands;
          if(used.some(p=>Math.hypot(p[0]-cx,p[1]-cy)<outer+p[2]+100))continue;
          fits=true;let samples=0,inCore=0;
          const radialSteps=Math.ceil((outer-inner)/Math.max(4,c/2));
          const angles=[...new Set([...Array.from({length:64},(_,k)=>k*Math.PI/32),...Array.from({length:shape.sectors},(_,k)=>k*Math.PI*2/shape.sectors)])];
          for(let step=0;step<=radialSteps&&fits;step++)for(const angle of angles) {
            const r=(inner+(outer-inner)*step/radialSteps)*shape.factor(angle),x=cx+(P.tx*Math.cos(angle)+P.ux*Math.sin(angle))*r,y=cy+(P.ty*Math.cos(angle)+P.uy*Math.sin(angle))*r,j=T.idx(x,y);
            if(!eligible(j)||S.reserved.some(r=>r!==focus&&GM.distPoly(x,y,r.poly)<18)||walls.some(w=>L.wallDistance(x,y,w)<18)){fits=false;break;}
            samples++;if(oldCore(j))inCore++;
          }
          // The share of the band on old core, as cells of the band's area, against the core it may rebuild.
          if(fits&&inCore&&inCore/samples*Math.PI*(outer*outer-inner*inner)/(c*c)>coreShare*coreCells)fits=false;
        }
        // A court's access street that ends inside the band would dangle into a sector and leave it open ground;
        // beyond the band it runs through like a spoke (imported).
        if(fits&&T.imported&&focus.court&&focus.access&&Math.hypot(focus.access[0]-cx,focus.access[1]-cy)<outer+c)fits=false;
        if(!fits)continue;
        if(focus.court){
          // Earlier accepted courts may change the available connection.
          if(focus.access&&!clearAccess(cx,cy,...focus.access))continue;
          if(focus.access)G.insertSegment(cx,cy,...focus.access,{kind:'secondary',planned:true,episode:P.episode});
          S.carve(focus.poly,{kind:'local',plaza:true,episode:P.episode});S.reserved.push(focus);
        }
        const ring={...P,id:S.planned.length+1,x:cx,y:cy,cx,cy,Lu:outer,Lv:outer,centreU:0,centreV:0,nb:list.length,layout,cellIndices:[],focus:{id:focus.id,name:focus.name,kind:focus.court?'court':focus.kind||'civic',radius:size},innerRadius:inner,outerRadius:outer,ringPitch:pitch,sectors:shape.sectors,bands};
        // A justified local composition is its own neighbourhood, carved only
        // from existing eligible growth. Organic quarters outside it and the
        // retained interior of a historical ring keep their real street grammar.
        const lost=new Map();let sx=0,sy=0;
        for(let yy=Math.max(0,Math.floor((cy-outer-c)/c));yy<Math.min(ny,Math.ceil((cy+outer+c)/c));yy++)for(let xx=Math.max(0,Math.floor((cx-outer-c)/c));xx<Math.min(nx,Math.ceil((cx+outer+c)/c));xx++) {
          const j=yy*nx+xx;if(!eligible(j))continue;
          const x=T.cx(j),y=T.cy(j),dx=x-cx,dy=y-cy,angle=Math.atan2(dx*P.ux+dy*P.uy,dx*P.tx+dy*P.ty),r=Math.hypot(dx,dy)/shape.factor(angle);
          if(r>outer+c*.71||inner>minimum+.01&&r<inner-c*.71)continue;
          const id=nb[j],loss=lost.get(id)||{cells:0,x:0,y:0};loss.cells++;loss.x+=x;loss.y+=y;lost.set(id,loss);
          nb[j]=ring.nb;T.plannedId[j]=ring.id;ring.cellIndices.push(j);sx+=x;sy+=y;
        }
        for(const [id,loss]of lost){const N=list[id],remaining=N.cells-loss.cells;if(remaining){N.x=(N.x*N.cells-loss.x)/remaining;N.y=(N.y*N.cells-loss.y)/remaining;}N.cells=remaining;}
        for(const Q of S.planned){Q.cellIndices=Q.cellIndices.filter(j=>T.plannedId[j]===Q.id);Q.cells=Q.cellIndices.length;}
        const neighbourhood={...list[P.nb],id:ring.nb,character:'planned',episode:P.episode,cells:ring.cellIndices.length,x:sx/ring.cellIndices.length,y:sy/ring.cellIndices.length,planned:ring};
        list.push(neighbourhood);districts[neighbourhood.district].neighbourhoods.push(neighbourhood.id);
        ring.cells=ring.cellIndices.length;S.planned.push(ring);
        used.push([cx,cy,outer]);
      }
      S.planned=S.planned.filter(P=>P.cells);
    }
  };

  // Circumradius at each bearing, shared by site proof, domain and streets.
  // Stars have broad alternating arms, never narrow decorative points.
  L.surveyShape = layout => {
    const sectors=layout==='hexagonal'?6:layout==='triangular'?3:layout==='star'?12:8,step=Math.PI*2/sectors;
    const radius=k=>layout==='star'&&((k%sectors+sectors)%sectors)%2?.82:1;
    const factor=angle=>{
      if(layout==='radial')return 1;
      const a=(angle%(Math.PI*2)+Math.PI*2)%(Math.PI*2),k=Math.floor(a/step),t=a-k*step,r=radius(k),s=radius(k+1);
      return r*s*Math.sin(step)/(s*Math.sin(step-t)+r*Math.sin(t));
    };
    return {sectors,factor,minFactor:layout==='radial'?1:(layout==='star'?.82:1)*Math.cos(step/2)};
  };

  // City core shape (Profile): the outline of a shaped core in its own frame, `u` along the City's principal axis.
  // `radius(u, v)` is the size of the outline through a point (its circumradius; an oval and a rectangle are a circle and
  // a square stretched 1.3 along the axis), `tangent(u, v)` the bearing its streets keep there (a star's streets are
  // radial and concentric: its points belong to the wall), and `polygon` the outline of a given size in map metres. A
  // star has six to ten bastion points by size, with the axis leaving through a curtain, not a point.
  L.coreShape = function (kind, nominal) {
    const tau = Math.PI * 2, stretch = kind === 'oval' || kind === 'rectangular' ? 1.3 : 1;
    const sides = kind === 'square' || kind === 'rectangular' ? 4 : kind === 'hexagonal' ? 6 : 0, points = kind === 'star' ? (nominal < 170 ? 6 : nominal < 340 ? 8 : 10) : 0;
    const unit = sides ? Array.from({ length: sides }, (_, k) => [1, (k + .5) * tau / sides]) : points ? Array.from({ length: points * 2 }, (_, k) => [k % 2 ? 1 : .7, k * tau / (points * 2)]) : null;
    const count = unit ? unit.length : 0, step = count ? tau / count : 0, first = unit ? unit[0][1] : 0;
    const sector = angle => { const a = ((angle - first) % tau + tau) % tau, k = Math.min(count - 1, Math.floor(a / step)); return [k, a - k * step]; };
    const factor = angle => { if (!unit) return 1; const [k, t] = sector(angle), r = unit[k][0], s = unit[(k + 1) % count][0]; return r * s * Math.sin(step) / (s * Math.sin(step - t) + r * Math.sin(t)); };
    return { kind, stretch, points,
      radius: (u, v) => { const x = u / stretch, y = v * stretch; return Math.hypot(x, y) / factor(Math.atan2(y, x)); },
      tangent: (u, v) => { const x = u / stretch, y = v * stretch; if (Math.hypot(x, y) < 1e-6) return null;
        if (!sides) return [-y * stretch, x / stretch];
        const [k] = sector(Math.atan2(y, x)), A = unit[k], B = unit[(k + 1) % count];
        return [(B[0] * Math.cos(B[1]) - A[0] * Math.cos(A[1])) * stretch, (B[0] * Math.sin(B[1]) - A[0] * Math.sin(A[1])) / stretch]; },
      polygon: (centre, axis, R) => { const round = Math.max(24, Math.min(96, Math.round(tau * R / 36)));
        const ring = unit ? unit.map(([r, a]) => [r * Math.cos(a), r * Math.sin(a)]) : Array.from({ length: round }, (_, k) => [Math.cos(k * tau / round), Math.sin(k * tau / round)]);
        return ring.map(([x, y]) => { const u = x * R * stretch, v = y * R / stretch; return [centre[0] + axis[0] * u - axis[1] * v, centre[1] + axis[1] * u + axis[0] * v]; }); } };
  };

  L.chamfer = chamfer;
})();
