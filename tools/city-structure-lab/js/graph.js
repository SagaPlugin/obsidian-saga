/* eslint-disable */
// Saga City Structure Lab: planar street graph with shared junctions.
// Every street is a set of straight edges between nodes; inserting a segment
// splits whatever it meets, so intersections are always real graph nodes.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['graph'] = initialise;
  const GM = L.geom;
  const SKIP = { id: 1, a: 1, b: 1, dead: 1, mark: 1 };

  L.Graph = class {
    constructor(bucket) {
      this.nodes = [];
      this.edges = [];
      this.b = bucket || 60;
      this.hash = new Map();
      this.stamp = 0;
    }

    addNode(x, y) {
      const n = { id: this.nodes.length, x, y, e: [] };
      this.nodes.push(n);
      return n;
    }

    _keys(x0, y0, x1, y1, fn) {
      const b = this.b;
      const i0 = Math.floor(Math.min(x0, x1) / b), i1 = Math.floor(Math.max(x0, x1) / b);
      const j0 = Math.floor(Math.min(y0, y1) / b), j1 = Math.floor(Math.max(y0, y1) / b);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn((i + 512) + (j + 512) * 8192);
    }

    edgeBetween(a, b) {
      for (const e of this.nodes[a].e) if (e.a === b || e.b === b) return e;
      return null;
    }

    attrsOf(e) {
      const o = {};
      for (const k in e) if (!SKIP[k]) o[k] = e[k];
      return o;
    }

    addEdge(a, b, attrs) {
      if (a === b) return null;
      const held = this.edgeBetween(a,b);
      if (held) {
        if(this.precision&&({local:0,secondary:1,primary:2}[attrs.kind]??0)>({local:0,secondary:1,primary:2}[held.kind]??0))held.kind=attrs.kind;
        // Shared physical corridors keep every inherited identity on one edge.
        // Hierarchy ordered insertion retains the strongest existing class.
        if (attrs.inherited) {
          if (held.inherited && held.inherited !== attrs.inherited) held.inheritedRoads = [...new Set([...(held.inheritedRoads || [held.inherited]),attrs.inherited])];
          else if (!held.inherited) { held.inherited=attrs.inherited;held.sourceClass=attrs.sourceClass; }
          if (!(held.route>=0)) held.route=attrs.route;
        }
        return null;
      }
      const A = this.nodes[a], B = this.nodes[b];
      if(this.precision)for(const [p,q]of [[A,B],[B,A]])for(const e of p.e.slice()) {
        const other=this.nodes[e.a===p.id?e.b:e.a];
        if((other.x-p.x)*(q.x-p.x)+(other.y-p.y)*(q.y-p.y)<=0)continue;
        // Two inherited routes approaching one junction can differ by mere
        // millimetres. Share that physical stretch, preserving every identity,
        // rather than constructing nearly coincident edges that fail planarity.
        const onNew=GM.ptSeg(other.x,other.y,p.x,p.y,q.x,q.y),onOld=GM.ptSeg(q.x,q.y,p.x,p.y,other.x,other.y);
        if(onNew.d<this.precision&&onNew.t>0&&onNew.t<1) {
          this.addEdge(p.id,other.id,attrs);const made=this.insertSegment(other.x,other.y,q.x,q.y,attrs);return made[0]||null;
        }
        if(onOld.d<this.precision&&onOld.t>0&&onOld.t<1) {
          const previous=this.attrsOf(e);this.removeEdge(e);this.addEdge(p.id,q.id,previous);this.addEdge(q.id,other.id,previous);return this.addEdge(p.id,q.id,attrs);
        }
      }
      const e = Object.assign({ kind: 'local' }, attrs);
      e.id = this.edges.length; e.a = a; e.b = b; e.dead = false; e.mark = 0;
      this.edges.push(e);
      A.e.push(e); B.e.push(e);
      this._keys(A.x, A.y, B.x, B.y, (k) => {
        let s = this.hash.get(k);
        if (!s) { s = []; this.hash.set(k, s); }
        s.push(e);
      });
      return e;
    }

    removeEdge(e) {
      if (e.dead) return;
      e.dead = true;
      if (this.journal) this.journal.push(e);
      for (const id of [e.a, e.b]) {
        const list = this.nodes[id].e;
        const k = list.indexOf(e);
        if (k >= 0) list.splice(k, 1);
      }
    }

    // A tentative change: `fn` runs with removals journalled; `keep(result)` decides. A refused change removes every
    // edge it added and revives every edge it removed, so the graph's geometry is exactly as before.
    attempt(fn, keep) {
      const before = this.edges.length, outer = this.journal, journal = this.journal = [];
      let result;
      try { result = fn(); } finally { this.journal = outer; }
      if (result && keep(result)) { if (outer) outer.push(...journal); return result; }
      for (let id = this.edges.length - 1; id >= before; id--) { const e = this.edges[id]; if (!e.dead) { e.dead = true; for (const n of [e.a, e.b]) { const list = this.nodes[n].e, k = list.indexOf(e); if (k >= 0) list.splice(k, 1); } } }
      for (let k = journal.length - 1; k >= 0; k--) { const e = journal[k]; if (e.id >= before || !e.dead) continue; e.dead = false; this.nodes[e.a].e.push(e); this.nodes[e.b].e.push(e); }
      return null;
    }

    // Live edges on no cycle (graph bridges): removing one disconnects the network, so it bounds no face.
    acyclicEdges() {
      const tin = new Int32Array(this.nodes.length).fill(-1), low = new Int32Array(this.nodes.length), out = new Set();
      let timer = 0;
      for (const root of this.nodes) {
        if (tin[root.id] >= 0 || !root.e.length) continue;
        const stack = [[root.id, null, 0]]; tin[root.id] = low[root.id] = timer++;
        while (stack.length) {
          const top = stack[stack.length - 1], v = top[0], list = this.nodes[v].e;
          if (top[2] < list.length) {
            const e = list[top[2]++]; if (e === top[1]) continue;
            const to = e.a === v ? e.b : e.a;
            if (tin[to] < 0) { tin[to] = low[to] = timer++; stack.push([to, e, 0]); } else if (low[v] > tin[to]) low[v] = tin[to];
          } else {
            stack.pop();
            if (stack.length) { const p = stack[stack.length - 1][0]; if (low[p] > low[v]) low[p] = low[v]; if (low[v] > tin[p]) out.add(top[1]); }
          }
        }
      }
      return out;
    }


    live() { return this.edges.filter((e) => !e.dead); }

    len(e) {
      const A = this.nodes[e.a], B = this.nodes[e.b];
      return Math.hypot(B.x - A.x, B.y - A.y);
    }

    query(x0, y0, x1, y1) {
      const out = [];
      const st = ++this.stamp;
      this._keys(x0, y0, x1, y1, (k) => {
        const s = this.hash.get(k);
        if (!s) return;
        for (const e of s) {
          if (e.dead || e.mark === st) continue;
          e.mark = st;
          out.push(e);
        }
      });
      return out;
    }

    nearestOnEdges(x, y, r, filter) {
      let best = null;
      for (const e of this.query(x - r, y - r, x + r, y + r)) {
        if (filter && !filter(e)) continue;
        const A = this.nodes[e.a], B = this.nodes[e.b];
        const p = GM.ptSeg(x, y, A.x, A.y, B.x, B.y);
        if (p.d <= r && (!best || p.d < best.d)) best = { e, t: p.t, x: p.x, y: p.y, d: p.d };
      }
      return best;
    }

    findNode(x, y, r) {
      let best = null, bd = r;
      for (const e of this.query(x - r, y - r, x + r, y + r)) {
        for (const id of [e.a, e.b]) {
          const N = this.nodes[id];
          const d = Math.hypot(N.x - x, N.y - y);
          if (d <= bd) { bd = d; best = N; }
        }
      }
      return best;
    }

    splitEdge(e, x, y) {
      if(this.precision) {
        for(const id of [e.a,e.b]){const p=this.nodes[id];if(Math.hypot(p.x-x,p.y-y)<=this.precision)return p;}
      }
      const n = this.addNode(x, y);
      const at = this.attrsOf(e);
      this.removeEdge(e);
      this.addEdge(e.a, n.id, at);
      this.addEdge(n.id, e.b, at);
      return n;
    }

    // Merge the two ends of a very short edge into one junction.
    contract(e, accept, protect, arrange = false, alternate = false, relocate) {
      const score = (N) => N.e.reduce((s, x) => s + (x.kind === 'primary' ? 100 : x.kind === 'secondary' || x.plaza ? 10 : 1), 0);
      let K = this.nodes[e.a], R = this.nodes[e.b];
      const keepK = protect && protect(K), keepR = protect && protect(R);
      if (keepK && keepR) return false;
      if (keepR || (!keepK && score(R) > score(K))) { const t = K; K = R; R = t; }
      if (accept && R.e.some(x => x !== e && !accept(K, this.nodes[x.a === R.id ? x.b : x.a], x))) {
        if(!alternate || protect?.(K) || K.e.some(x=>x!==e&&!accept(R,this.nodes[x.a===K.id?x.b:x.a],x)))return false;
        const swap=K;K=R;R=swap;
      }
      if(relocate)relocate(R,K);
      if(arrange) {
        // Moving a junction can make a formerly bent corridor collinear with
        // another subdivided stretch. Reinsert through the same planar arranger
        // instead of adding an overlapping shortcut over its existing junction.
        const moving=R.e.filter(x=>x!==e).map(x=>({o:x.a===R.id?x.b:x.a,attrs:this.attrsOf(x)}));
        this.removeEdge(e);
        for(const x of R.e.slice())this.removeEdge(x);
        for(const {o,attrs}of moving){const O=this.nodes[o];this.insertSegment(K.x,K.y,O.x,O.y,attrs,.0001);}
        return;
      }
      this.removeEdge(e);
      for (const x of R.e.slice()) {
        const o = x.a === R.id ? x.b : x.a;
        const at = this.attrsOf(x);
        this.removeEdge(x);
        this.addEdge(K.id, o, at);
      }
    }

    // Node at a point: an existing node, a new node splitting a nearby edge, or a fresh node.
    resolvePoint(x, y, eps) {
      const n = this.findNode(x, y, eps);
      if (n) return n;
      const near = this.nearestOnEdges(x, y, eps);
      if (near) return this.splitEdge(near.e, near.x, near.y);
      return this.addNode(x, y);
    }

    // Insert a straight street, joining every edge and node it meets.
    insertSegment(ax, ay, bx, by, attrs, eps) {
      // Large graphs retain centimetre junction precision. Metre-scale near-line
      // snapping can bend an already water-checked path into water or another
      // street. The accepted legacy graph keeps its original three-metre rule.
      eps = this.precision ? (attrs.bridge ? 1e-7 : this.precision) : eps || 3;
      const A = this.resolvePoint(ax, ay, eps), B = this.resolvePoint(bx, by, eps);
      if (A === B) return [];
      const items = [{ t: 0, n: A }, { t: 1, n: B }];
      const used = new Set([A.id, B.id]);
      const splits = [];
      for (const e of this.query(Math.min(A.x, B.x) - eps, Math.min(A.y, B.y) - eps, Math.max(A.x, B.x) + eps, Math.max(A.y, B.y) + eps)) {
        const P = this.nodes[e.a], Q = this.nodes[e.b];
        let via = false;
        for (const N of [P, Q]) {
          const r = GM.ptSeg(N.x, N.y, A.x, A.y, B.x, B.y);
          if (r.d < eps) {
            via = true;
            if (!used.has(N.id)) { used.add(N.id); items.push({ t: r.t, n: N }); }
          }
        }
        if (via) continue;
        const h = GM.segInt(A.x, A.y, B.x, B.y, P.x, P.y, Q.x, Q.y);
        if (h) splits.push({ e, x: h.x, y: h.y, t: h.t });
      }
      for (const s of splits) {
        if (s.e.dead) continue;
        items.push({ t: s.t, n: this.splitEdge(s.e, s.x, s.y) });
      }
      items.sort((p, q) => p.t - q.t || p.n.id - q.n.id);
      const made = [];
      for (let k = 0; k + 1 < items.length; k++) {
        const e = this.addEdge(items[k].n.id, items[k + 1].n.id, attrs);
        if (e) made.push(e);
      }
      return made;
    }

    // First edge met when travelling from A to B, ignoring edges at the given nodes.
    firstHit(ax, ay, bx, by, skipA, skipB) {
      let best = null;
      for (const e of this.query(ax, ay, bx, by)) {
        if (e.a === skipA || e.b === skipA || e.a === skipB || e.b === skipB) continue;
        const P = this.nodes[e.a], Q = this.nodes[e.b];
        const h = GM.segInt(ax, ay, bx, by, P.x, P.y, Q.x, Q.y);
        if (h && (!best || h.t < best.t)) best = { e, t: h.t, u: h.u, x: h.x, y: h.y };
      }
      return best;
    }

    // Faces of the planar graph, each a closed walk of half-edges with a signed area.
    faces() {
      const sorted = new Map();
      for (const N of this.nodes) {
        if (!N.e.length) continue;
        const list = N.e.map((ed) => {
          const O = this.nodes[ed.a === N.id ? ed.b : ed.a];
          return { ed, a: Math.atan2(O.y - N.y, O.x - N.x) };
        });
        list.sort((p, q) => p.a - q.a || p.ed.id - q.ed.id);
        sorted.set(N.id, list);
      }
      const seen = new Uint8Array(this.edges.length * 2);
      const faces = [];
      for (const e0 of this.edges) {
        if (e0.dead) continue;
        for (let dir = 0; dir < 2; dir++) {
          if (seen[e0.id * 2 + dir]) continue;
          const half = [];
          let e = e0, from = dir ? e0.b : e0.a, area = 0, guard = 0;
          for (;;) {
            const key = e.id * 2 + (from === e.a ? 0 : 1);
            if (seen[key] || guard++ > 200000) break;
            seen[key] = 1;
            const to = from === e.a ? e.b : e.a;
            const F = this.nodes[from], T = this.nodes[to];
            area += F.x * T.y - T.x * F.y;
            half.push({ e, from, to });
            const list = sorted.get(to);
            let k = 0;
            while (list[k].ed !== e) k++;
            e = list[(k - 1 + list.length) % list.length].ed;
            from = to;
          }
          faces.push({ half, area: area / 2 });
        }
      }
      return faces;
    }
  };
})();
