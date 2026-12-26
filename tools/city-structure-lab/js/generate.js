/* eslint-disable */
// Saga City Structure Lab: presets, the generation pipeline and structural checks.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['generate'] = initialise;
  const GM = L.geom;

  // Scale changes how the settlement is organised, not only how large it is.
  L.PRESETS = {
    town: {
      W: 1900, H: 1300, cell: 10, riverHalfWidth: 26, hills: 2, hillScale: 0.8, marsh: true,
      entrMain: 3, entrFar: 1, connectors: 0, ringD: 300, secondBridge: 0, bridgeGap: [400, 600],
      b1: 950, b1far: 150, b2: 1000, b3: 850, ribbonFade: 450, planned: 0, plannedSize: [300, 220], walls: false, precinct: true,
      centreScale: 0.8, squareScale: 0.8, nbScale: 0.9, nbMin: 24, maxBlock: 26000, maxSteps: 40000,
    },
    city: {
      W: 2800, H: 1900, cell: 10, riverHalfWidth: 36, hills: 3, hillScale: 1, marsh: true,
      entrMain: 4, entrFar: 2, connectors: 2, ringD: 470, secondBridge: 0.65, bridgeGap: [400, 600],
      b1: 2000, b1far: 380, b2: 2600, b3: 4000, ribbonFade: 700, planned: 1, plannedSize: [340, 250], walls: true, precinct: true,
      centreScale: 1, squareScale: 1, nbScale: 1, nbMin: 28, maxBlock: 32000, maxSteps: 90000,
    },
    metropolis: {
      W: 4400, H: 3000, cell: 10, riverHalfWidth: 48, hills: 5, hillScale: 1.3, marsh: true,
      entrMain: 5, entrFar: 3, connectors: 4, ringD: 760, secondBridge: 1, bridgeGap: [800, 1150],
      b1: 3400, b1far: 900, b2: 8000, b3: 15000, ribbonFade: 1300, planned: 2, plannedSize: [520, 400], walls: true, precinct: true,
      centreScale: 1.2, squareScale: 1.25, nbScale: 1.25, nbMin: 34, maxBlock: 40000, maxSteps: 300000,
    },
  };

  // Adaptation (imported generation). A City that cannot be completed as its Profile asks is not refused at the first
  // conflict: it is generated again with the least that has to give, one level at a time, and says what gave way.
  //   1  terrain exclusions (wetland, ice, sea cliffs) lifted under the City and along its inherited roads, and
  //      inherited roads free to leave a lead or bend the ground refuses (skeleton.js, `lenient`)
  //   2  the City's form simplified: one town wall for Partial or Multiple, no separate citadel or defended court, one
  //      centre, a market foundation
  //   3  no walls, an automatic core, organic growth, and terrain exclusions lifted across the whole frame
  // Inherited roads are never among what gives way (owner decision, 2026-11-13): every level keeps each road and its
  // frame entrance, and only its path inside the map adapts. Each level includes those before it; a level that would change nothing is skipped. The accepted Profile, the
  // physical layers and the parent map are only read: the adapted copy lives in this generation. Water, the accepted
  // centre, strict import and every structural check keep their authority, so data that cannot be trusted and
  // layouts that are not sound are still refused, with the first failure's own message.
  L.ADAPT_MAX = 3;
  // What adaptation answers: a conflict the engine itself reported while building (a plain Error with its cause).
  // A defect (TypeError, RangeError) or anything else thrown is never adapted away: it surfaces as it is.
  const conflict = error => error instanceof Error && error.constructor === Error;
  L.adaptSaga = function (input, level) {
    const p = { ...input.profile }, changes = [], out = { ...input, profile: p };
    const set = (key, value, text) => { if (p[key] !== value) { p[key] = value; changes.push(text); } };
    const reach = Math.sqrt(input.target * 1e6 / Math.PI) * 1.8 + 250;
    let relax = null;
    if (level >= 1 && input.exclusions.length) { relax = { radius: reach, roads: true }; if (level === 1) changes.push('Wetland, ice and cliff limits were lifted under the City and along its roads.'); }
    if (level === 1 && input.roads.length) changes.push('Inherited roads kept their entrances at the map edge; inside the map their paths followed the ground available.');
    if (level >= 2) {
      const before = changes.length;
      if (p.walls === 'partial' || p.walls === 'multiple') set('walls', 'full', 'Walls were built as one Full wall.');
      if (p.fortifications === 'citadel') set('fortifications', 'strong', 'The separate citadel was left out (Fortifications Strong).');
      if (p.walls === 'none' && p.fortifications !== 'none') set('fortifications', 'none', 'The separately defended approach was left out.');
      if (p.centres !== 'one') set('centres', 'one', 'The City was founded on one centre.');
      if (p.pattern !== 'market') set('pattern', 'market', 'The City was founded on its market (Growth pattern Market).');
      if (level > 2) changes.length = before;
    }
    if (level >= 3) {
      const before = changes.length;
      if (p.walls !== 'none') set('walls', 'none', 'The City was built without walls.');
      if (p.fortifications !== 'none') set('fortifications', 'none', 'Fortifications were left out.');
      if (p.coreShape && p.coreShape !== 'automatic') set('coreShape', 'automatic', 'The core took the shape the ground allowed.');
      if (p.growth !== 'organic') set('growth', 'organic', 'Quarters grew organically, without surveys.');
      if (input.exclusions.length) { relax = { all: true }; if (level === 3) changes.push('Wetland, ice and cliff limits were lifted across the map.'); }
      if (level > 3) changes.length = before;
    }
    if (!changes.length) return null;
    // Every level is described whole: the earlier levels' changes still hold at a later one.
    const described = [];
    for (let k = 1; k < level; k++) { const earlier = L.adaptSaga(input, k); if (earlier) for (const text of earlier.adapt.added) if (!described.includes(text)) described.push(text); }
    const superseded = text => level >= 3 && /^Walls were built as one Full wall|^The separate citadel|^Wetland, ice and cliff limits were lifted under/u.test(text);
    out.adapt = { level, ...(relax ? { relax } : {}), added: changes, changes: [...described.filter(text => !superseded(text)), ...changes] };
    return out;
  };

  // Beside a river. With one river, streets are planned on raster cells whose centres are dry, and the straight step between
  // two of them a metre from the bank can cut a bend of the river. The final check refuses that and stays strict. Such a City
  // is generated again with the planning raster kept clear of the bank, as it is for several channels and large Cities
  // (`clear`, saga-import.js). Only a City refused at every level gets here, so every City that generates without it stays
  // exactly as it is.
  L.generateSteps = function* (settings) {
    const saga = settings.saga, made = yield* generateAdapted(settings);
    if (!saga?.R || saga.channels || L.sagaConfig(saga).large || !made.diagnostics.some(d => d.id === 'water' && !d.ok)) return made;
    try {
      yield 'keeping clear of the river';
      const clear = yield* generateAdapted({ ...settings, saga: { ...saga, clear: true } });
      if (clear.diagnostics.every(d => d.ok || d.advisory)) return clear;
    } catch (error) { if (!conflict(error)) throw error; }
    return made;
  };

  function* generateAdapted(settings) {
    if (!settings.saga) return yield* generateAsAsked(settings);
    // A City that is sound as asked but covers less than four fifths of its accepted area on ground with terrain
    // exclusions is a conflict too: level 1 is tried, and kept where it comes closer to the accepted size.
    let first = null, cramped = null;
    for (let level = Math.max(0, settings.adapt | 0); level <= L.ADAPT_MAX; level++) {
      if (cramped && level > 1) break;
      const saga = level ? L.adaptSaga(settings.saga, level) : settings.saga;
      if (!saga) continue;
      let model;
      try {
        if (level) yield 'adapting to the ground ' + level;
        model = yield* generateAsAsked({ ...settings, saga });
      } catch (error) { if (!conflict(error)) throw error; if (cramped) break; if (!first) first = { error }; continue; }
      const failing = model.diagnostics.filter(d => !d.ok);
      // A dominant street bearing is a matter of style, not of soundness: the City is kept and says so.
      if (failing.length && failing.every(d => d.id === 'grid')) { for (const d of failing) d.advisory = true; model.generation.notes.push('Streets came out more aligned than Street regularity asked for on this ground.'); failing.length = 0; }
      if (!failing.length && level === 0 && !settings.adapt && settings.saga.exclusions.length && model.footprint.targetShare < .8 && L.adaptSaga(settings.saga, 1)) { cramped = model; continue; }
      if (!failing.length && cramped && Math.abs(model.footprint.targetShare - 1) >= Math.abs(cramped.footprint.targetShare - 1)) break;
      if (!failing.length) {
        const advisory = model.diagnostics.some(d => d.advisory);
        if (level || advisory) model.generation.adaptation = { level, changes: [...(saga.adapt?.changes || []), ...(advisory ? ['Streets came out more aligned than Street regularity asked for.'] : [])] };
        if (level) model.meta.source.profile = structuredClone(settings.saga.profile);
        return model;
      }
      if (cramped) break;
      if (!first) first = { model };
    }
    if (cramped) return cramped;
    if (!first) throw new Error('City generation has no adaptation left to try.');
    if (first.error) throw first.error;
    return first.model;
  }

  function* generateAsAsked(settings) {
    yield "terrain";
    const cfg = settings.saga ? L.sagaConfig(settings.saga) : L.PRESETS[settings.scale];
    if (!cfg) throw new Error('Unknown scale: ' + settings.scale);
    const geography = settings.saga?.founding === 'crossroads' ? 'inland' : 'river';
    if (settings.geography !== geography) throw new Error('Supported geography is linked dry market or river crossing; synthetic presets remain river-only.');
    const seed = (settings.saga ? settings.saga.info.urbanSeed : settings.seed) | 0;
    const stream = (k) => L.rng(Math.imul(seed + 1, 2654435761) + k * 97);
    const terrain = settings.saga ? L.buildSagaTerrain(settings.saga, cfg) : null;
    if (terrain?.river && (cfg.pattern==='waterfront' || terrain.shore || terrain.relief || !L.sagaAnchor(terrain, true))) {
      // Geographic market siting remains independent of an inherited road
      // crossing. The skeleton can add justified local river access separately.
      terrain.marketFounding = true;
      cfg.b1 += cfg.b1far; cfg.b1far = 0;
    }
    const demand = [], initial = { b1: cfg.b1, b1far: cfg.b1far, b2: cfg.b2, b3: cfg.b3 };
    const squareScale = cfg.squareScale;
    let T, G, S, model, checks, best, multiplier = 1;
    // Imported demand is calibrated against served coverage, with the same urban
    // streams and terrain on each bounded pass. A structural failure is returned
    // immediately and never searched away. Only area budgets change.
    for (let pass = 0; pass < (settings.saga ? 14 : 1); pass++) {
      T = terrain || L.buildTerrain(cfg, stream(1), seed);
      G = new L.Graph(60);
      if(cfg.large || T.shore || T.relief || T.marketFounding&&T.river)G.precision=.01;
      cfg.squareScale = squareScale;
      if (settings.saga) for (const k of Object.keys(initial)) cfg[k] = Math.round(initial[k] * multiplier);
      // A calibration pass that cannot be built does not undo a sound earlier pass at another budget: that one is kept.
      let made = null;
      try {
      yield "skeleton " + (pass + 1);
      S = L.buildSkeleton(T, G, cfg, stream(2));
      yield "historical growth " + (pass + 1);
      L.grow(T, G, S, cfg, stream(3), seed);
      if(cfg.large){yield 'district corridors '+(pass+1);L.metropolitanLinks(T,G,S,cfg);}
      yield "neighbourhoods " + (pass + 1);
      L.neighbourhoods(T, G, S, cfg, stream(4));
      yield "local streets " + (pass + 1);
      L.localStreets(T, G, S, cfg, stream(5));
      yield "blocks and footprint " + (pass + 1);
      made = L.buildModel(T, G, S, cfg, settings);
      } catch (error) { if (!best || !conflict(error)) throw error; best.model.generation.notes.push('A later size calibration pass could not be built; the closest sound pass was kept.'); break; }
      model = made;
      yield "structural checks " + (pass + 1);
      checks = L.check(model, T, G, S);
      if (!settings.saga) break;
      demand.push({ multiplier, grownHa: model.footprint.grownHa, servedHa: model.footprint.areaHa, ...(model.footprint.demandHa !== undefined ? { demandHa: model.footprint.demandHa } : {}), ...(S.streetBudget?{streetBudget:S.streetBudget}:{} ) });
      // Count only ground that survives street and offshoot cleanup. Discarded
      // development cannot satisfy the reviewed City's size.
      const ratio = settings.saga.info.targetAreaHa / Math.max(.1, model.footprint.areaHa);
      if (checks.some(d => !d.ok)) { if (best) best.model.generation.notes.push('A later size calibration pass failed its structural checks; the closest sound pass was kept.'); break; }
      const error = Math.abs(1 / ratio - 1);
      if (!best || error < best.error) best = { model, checks, error };
      if (error <= .1) break;
      const below = demand.filter(d => d.servedHa < settings.saga.info.targetAreaHa).sort((a,b) => b.multiplier-a.multiplier)[0];
      const above = demand.filter(d => d.servedHa > settings.saga.info.targetAreaHa).sort((a,b) => a.multiplier-b.multiplier)[0];
      // Whole quarters can survive or disappear as streets are resolved: final
      // coverage need not increase monotonically with the growth budget. A
      // contradicted bracket must explore its widest unmeasured interval instead
      // of repeatedly bisecting one discontinuity. Seeds and strict checks stay fixed.
      const ordered = demand.slice().sort((a,b) => a.multiplier-b.multiplier);
      const reversed = ordered.some((d,k) => k && d.servedHa < ordered[k-1].servedHa - .1);
      const gaps = ordered.slice(1).map((d,k) => ({ low:ordered[k].multiplier, high:d.multiplier, error:Math.min(Math.abs(ordered[k].servedHa-settings.saga.info.targetAreaHa),Math.abs(d.servedHa-settings.saga.info.targetAreaHa)), farError:Math.max(Math.abs(ordered[k].servedHa-settings.saga.info.targetAreaHa),Math.abs(d.servedHa-settings.saga.info.targetAreaHa)) })).sort((a,b) => (b.high-b.low)-(a.high-a.low) || a.low-b.low);
      // After two broad probes, refine beside the closest measured result.
      // If that still hits a jump, prefer intervals with both ends near demand,
      // in 10% acceptance bands, before width. Only those final two probes extend
      // the budget; ordinary calibration and all structural failures stay unchanged.
      const tolerance = settings.saga.info.targetAreaHa * .1;
      if (pass >= 11) gaps.sort((a,b) => Math.floor(a.farError/tolerance)-Math.floor(b.farError/tolerance) || (b.high-b.low)-(a.high-a.low) || b.low-a.low);
      else if (pass >= 9) gaps.sort((a,b) => a.error-b.error || (b.high-b.low)-(a.high-a.low) || b.low-a.low);
      const next = pass >= 7 && below && above && reversed && gaps.length ? (gaps[0].low+gaps[0].high)/2
        : pass >= 3 && below && above && below.multiplier < above.multiplier ? (below.multiplier+above.multiplier)/2
        : Math.max(.5, Math.min(2.5, multiplier * Math.max(.7, Math.min(1.6, ratio))));
      if (Object.keys(initial).every(k => Math.round(initial[k] * next) === Math.round(initial[k] * multiplier))) break;
      multiplier = next;
    }
    if (best) { model = best.model; checks = best.checks; }
    if (settings.saga) {
      model.meta.seed = settings.saga.info.urbanSeed;
      model.meta.source = structuredClone(settings.saga.info);
      model.meta.source.profile = structuredClone(settings.saga.profile);
      model.meta.source.elevationUnits = 'Saga dimensionless height; slope normalized against Saga steep threshold 2.4';
      model.geography.inheritedRoads = structuredClone(settings.saga.roads);
      model.geography.acceptedCityCentre = settings.saga.M.slice();
      if (T.imported.place) model.generation.notes.push('The City’s place lies on the river. The City was laid out from the nearest usable bank, ' + Math.round(Math.hypot(T.imported.M[0] - T.imported.place[0], T.imported.M[1] - T.imported.place[1])) + ' m away; the place itself is unchanged.');
      model.footprint.targetHa = settings.saga.info.targetAreaHa;
      model.footprint.targetShare = model.footprint.areaHa / model.footprint.targetHa;
      model.generation.demandCalibration = demand;
      if (cfg.grainForCapacity) model.generation.notes.push('District grain coarsened to ' + cfg.districtGrain.toFixed(2) + ' so the City fits the block capacity of the map store.');
      if (T.relaxedCells && cfg.coreShape && !settings.saga.adapt) model.generation.notes.push('City core shape: terrain limits were lifted on ' + (T.relaxedCells * T.c * T.c / 1e4).toFixed(1) + ' ha near the core.');
      if (Math.abs(model.footprint.targetShare - 1) > .1) model.generation.notes.push('Developed demand differs from the accepted built-up target by more than 10%; terrain and street service constrain the result.');
    }
    model.diagnostics = checks;
    return model;
  };

  // Both browser and production drain this same pipeline. Production runs it in a
  // disposable worker, so even the synchronous graph/raster phases are cancellable.
  L.generate = function (settings) {
    const steps = L.generateSteps(settings);
    let result; do { result = steps.next(); } while (!result.done);
    return result.value;
  };

  // Rounded JSON so exports stay compact and comparable.
  L.toJSON = function (model) {
    return JSON.stringify(model, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 10) / 10 : v));
  };

  L.check = function (model, T, G, S) {
    const out = [];
    const add = (id, label, ok, detail) => out.push({ id, label, ok, detail });
    const { nodes, streets } = model;

    // 1. Connectivity of centres and regional approaches.
    const adj = nodes.map(() => []);
    for (const s of streets) { adj[s.a].push(s.b); adj[s.b].push(s.a); }
    const comp = new Int32Array(nodes.length).fill(-1);
    let comps = 0;
    for (let s = 0; s < nodes.length; s++) {
      if (comp[s] >= 0) continue;
      const stack = [s];
      comp[s] = comps;
      while (stack.length) { const q = stack.pop(); for (const o of adj[q]) if (comp[o] < 0) { comp[o] = comps; stack.push(o); } }
      comps++;
    }
    const nearest = (x, y) => { let b = -1, bd = Infinity; const land=model.components?T.landComponent[T.idx(x,y)]:undefined;for (const N of nodes) { if(land!==undefined&&T.landComponent[T.idx(N.x,N.y)]!==land)continue;const d = Math.hypot(N.x - x, N.y - y); if (d < bd) { bd = d; b = N.id; } } return { id: b, d: bd }; };
    const home = comp[nearest(S.M[0], S.M[1]).id];
    const lost = [];
    const roots=new Map();
    if(model.components)for(const c of model.components){const ctr=model.centres.find(p=>p.id===c.centre);if(!ctr){lost.push(c.centre);continue;}roots.set(c.land,comp[nearest(ctr.x,ctr.y).id]);}
    const expected=(x,y)=>model.components?roots.get(T.landComponent[T.idx(x,y)]):home;
    for (const e of model.entrances) { const q = nearest(e.x, e.y); if (q.d > 15 || comp[q.id] !== expected(e.x,e.y)) lost.push(e.name); }
    for (const ctr of model.centres) { const q = nearest(ctr.x, ctr.y); if (q.d > 90 || comp[q.id] !== expected(ctr.x,ctr.y)) lost.push(ctr.name); }
    const componentProof=!model.components || model.components.length>=2&&model.components.length<=3&&roots.size===model.components.length&&new Set(roots.values()).size===roots.size&&nodes.every(n=>comp[n.id]===expected(n.x,n.y))&&model.components.every(c=>model.blocks.some(b=>T.landComponent[T.idx(...GM.centroid(b.polygon))]===c.land));
    add('connect', 'Centres and approaches connected', comps === (model.components?.length||1) && !lost.length && componentProof, comps + ' street component' + (comps === 1 ? '' : 's') + (lost.length ? '; unreachable: ' + lost.join(', ') : ''));

    // 2. Planar network with joined intersections.
    let cross = 0, tiny = 0, sharp = 0;
    for (const e of G.edges) {
      if (e.dead) continue;
      const A = G.nodes[e.a], B = G.nodes[e.b];
      if (G.len(e) < 4) tiny++;
      for (const o of G.query(A.x, A.y, B.x, B.y)) {
        if (o.id <= e.id || o.a === e.a || o.a === e.b || o.b === e.a || o.b === e.b) continue;
        const P = G.nodes[o.a], Q = G.nodes[o.b];
        const h = GM.segInt(A.x, A.y, B.x, B.y, P.x, P.y, Q.x, Q.y);
        if (h && h.t > 0.001 && h.t < 0.999 && h.u > 0.001 && h.u < 0.999) cross++;
      }
    }
    for (const N of G.nodes) {
      if (N.e.length < 2) continue;
      const an = N.e.map((e) => { const O = G.nodes[e.a === N.id ? e.b : e.a]; return Math.atan2(O.y - N.y, O.x - N.x); }).sort((a, b) => a - b);
      for (let k = 0; k < an.length; k++) {
        let d = an[(k + 1) % an.length] - an[k];
        if (d <= 0) d += 2 * Math.PI;
        if (d < 0.35) sharp++;
      }
    }
    add('planar', 'Planar street network', cross === 0 && tiny === 0, cross + ' unjoined crossings, ' + tiny + ' degenerate edges, ' + sharp + ' junction angles under 20°');

    // 3. Water crossed only at bridges.
    let wet = 0;
    for (const s of streets) {
      const A = nodes[s.a], B = nodes[s.b];
      if (s.bridge) {
        if(T.dryStandingSegment&&!T.dryStandingSegment(A.x,A.y,B.x,B.y))wet++;
        if (T.channels && !S.bridges.some(b => GM.ptSeg(A.x, A.y, ...b.a, ...b.b).d < .01 && GM.ptSeg(B.x, B.y, ...b.a, ...b.b).d < .01)) wet++;
        continue;
      }
      if (T.drySegment && !T.drySegment(A.x, A.y, B.x, B.y)) { wet++; continue; }
      // A coarse planning cell reserves its entire circumscribed water disk.
      // Its dry part is still physically dry. The complete continuous channel
      // proof above is authoritative for imported channels at every frame size;
      // five raster samples must not turn a conservative planning margin into water.
      if(T.vectorWater || T.channels?.length && T.drySegment)continue;
      for (let k = 1; k < 6; k++) { const i = T.idx(A.x + ((B.x - A.x) * k) / 6, A.y + ((B.y - A.y) * k) / 6); if (i >= 0 && T.water[i]) { wet++; break; } }
    }
    if (T.drySegment) {
      for (const poly of model.publicSpaces.map(p => p.polygon)) if (poly.some((a, k) => !T.drySegment(...a, ...poly[(k + 1) % poly.length]))) wet++;
      // A wall side over water must be a recorded crossing that is sound where it stands (growth.js, walls across water):
      // one channel, dry ends, no standing water, and never a river too wide to span, which cuts the course instead.
    }
    if (T.drySegment || L.cityChannels(T)) {
      for(const w of L.defenceStructures(S))if(L.wallSegments(w).some(([a,b],k)=>{if(L.wallDry(T,...a,...b))return false;const x=L.wallCrossing(T,a,b);return !x||x.kind==='open'||!(w.crossings||[]).some(q=>q.segment===k&&q.kind===x.kind);})||(w.crossings||[]).some(q=>{const s=L.wallSegments(w)[q.segment];return !s||L.wallDry(T,...s[0],...s[1]);}))wet++;
    }
    for(const h of model.harbours||[])if(!T.validPier?.(h.piers[0],h.piers[1])||!streets.some(e=>e.quay&&(e.a===h.access||e.b===h.access)))wet++;
    for(const w of model.walls?Array.isArray(model.walls)?model.walls:[model.walls]:[])for(const g of w.gates)if(g.kind==='dock gate'&&(T.wetPoint(g.x,g.y)||!(model.harbours||[]).some(h=>GM.ptSeg(g.x,g.y,...h.piers[0],...h.piers[1]).d<.01)))wet++;
    add('water', 'Water crossed only at bridges', wet === 0, wet + (T.channels ? ' street edges or public/wall boundaries over water; ' : ' street edges over water; ') + model.geography.crossings.length + ' deliberate crossing(s)');

    // 4. Developed land clear of excluded terrain.
    let bad = 0;
    for (let i = 0; i < T.n; i++) if (T.fin[i] && !T.canDev(i)) bad++;
    add('terrain', 'Development clear of water and excluded ground', bad === 0, bad + ' developed cells on excluded terrain');

    // 5. Every neighbourhood reached by streets.
    const served = new Uint8Array(S.neighbourhoods.length), kept = new Int32Array(S.neighbourhoods.length);
    for (let i = 0; i < T.n; i++) if (T.fin[i] && T.nb[i] >= 0) kept[T.nb[i]]++;
    for (const N of nodes) { const i = T.idx(N.x, N.y); if (i >= 0 && T.nb[i] >= 0) served[T.nb[i]] = 1; }
    // An actual through-street serves a neighbourhood even when both of its
    // junctions lie outside it. Node-only checks falsely refused narrow quarters.
    for (const e of streets) {
      if (e.bridge) continue;
      const A = nodes[e.a], B = nodes[e.b], steps = Math.ceil(Math.hypot(B.x - A.x, B.y - A.y) / (T.c / 4));
      for (let k = 1; k < steps; k++) {
        const i = T.idx(A.x + (B.x - A.x) * k / steps, A.y + (B.y - A.y) * k / steps);
        if (i >= 0 && T.nb[i] >= 0) served[T.nb[i]] = 1;
      }
    }
    const unserved = S.neighbourhoods.filter((N, k) => !served[k] && kept[k]*T.c*T.c > 6000).length;
    add('nbhd', 'Neighbourhoods attached to the network', unserved === 0, unserved + ' of ' + S.neighbourhoods.length + ' neighbourhoods without a street');

    // 6. Blocks valid and accessible.
    const sl = model.blocks.filter((b) => b.sliver).length;
    const inval = model.blocks.filter((b) => b.polygon.length < 3 || !(b.areaM2 > 0)).length;
    add('blocks', 'Blocks valid and street-bounded', sl === 0 && inval === 0, model.blocks.length + ' blocks, ' + sl + ' unrepaired slivers, ' + inval + ' invalid; ' + model.generation.sliversRepaired + ' slivers repaired, ' + model.generation.sliversRejected + ' left as open ground');

    // 7. Public spaces unobstructed.
    let obs = 0;
    for (const s of streets) {
      if (s.plaza && !(T.shore||T.relief||S.riverAccess?.length)) continue;
      const A = nodes[s.a], B = nodes[s.b];
      const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
      for (const r of S.reserved) if (GM.pip(mx, my, r.poly) && GM.distPoly(mx, my, r.poly) > 4) obs++;
    }
    let wallHit = 0;
    for (const w of L.defenceStructures(S)) for (const r of S.reserved) for (const p of r.poly) if (L.wallDistance(...p,w) < 6) wallHit++;
    add('public', 'Public spaces unobstructed', obs === 0 && wallHit === 0, obs + ' streets inside reserved spaces, ' + wallHit + ' wall conflicts; ' + S.reserved.length + ' reserved spaces');

    // 8. Footprint derived from actual development.
    add('footprint', 'Footprint from actual development', model.footprint.areaHa > 0, model.footprint.areaHa + ' ha served of ' + model.footprint.grownHa + ' ha grown');

    // 9. No universal grid.
    const surveyedIntent=T.imported&&(T.imported.profile.growth!=='organic'||T.imported.profile.pattern==='planned');
    // Street regularity Regular asks for aligned streets: a dominant bearing is then requested, not a failure.
    // Organic growth still may not turn into surveyed blocks (the planned-share limit below stays).
    const orderedIntent=T.imported&&T.imported.profile.regularity==='regular';
    const bins = new Float64Array(18);
    let tot = 0;
    for (const s of streets) {
      if (s.kind !== 'local') continue;
      const A = nodes[s.a], B = nodes[s.b];
      const len = Math.hypot(B.x - A.x, B.y - A.y);
      tot += len;
      if(surveyedIntent&&(s.planned||s.plaza||s.lane))continue;
      let a = Math.atan2(B.y - A.y, B.x - A.x) % (Math.PI / 2);
      if (a < 0) a += Math.PI / 2;
      bins[Math.min(17, Math.floor(a / (Math.PI / 36)))] += len;
    }
    let top = 0;
    for (let k = 0; k < 18; k++) top = Math.max(top, bins[k] + bins[(k + 1) % 18]);
    const share = tot ? top / tot : 0;
    const plannedArea = model.blocks.filter((b) => b.character === 'planned').reduce((s, b) => s + b.areaM2, 0);
    const blockArea = model.blocks.reduce((s, b) => s + b.areaM2, 0) || 1;
    add('grid', surveyedIntent||orderedIntent?'No unrequested dominant grid':'No dominant grid', (share < 0.45 || orderedIntent) && (surveyedIntent || plannedArea / blockArea < 0.3), Math.round(share * 100) + '% of local street length in the commonest '+(surveyedIntent?'unrequested ':'')+'10° orientation pair'+(orderedIntent?' (Regular streets requested)':'')+'; planned blocks ' + Math.round((plannedArea / blockArea) * 100) + '% of block area');
    return out;
  };
})();
