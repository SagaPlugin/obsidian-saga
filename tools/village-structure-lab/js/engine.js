/* eslint-disable */
// The one Village engine: a phased generator shared by the standalone Lab, its CLI probes and
// Saga's worker. Validation, the physical frame and capability come first; a supported
// request then runs compose → environment → access → holdings → refine → fabric, each on its
// own substream, and publishes stored structure with honest shortfalls and checks.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab, GM = C.geom;
  (V.initialisers = V.initialisers || {})['engine'] = initialise;
  const need = (ok, s) => { if (!ok) throw new Error('Village Lab: ' + s); };

  // input: { frame (village-physical-1), seed (u32) or {mapSeed, salt}, profile, population: {lore, region} }.
  // Yields phase names only; they consume no randomness and never change the model.
  // `keep`, when given, receives the transient ground raster and plan (never serialized).
  V.generateSteps = function* (input, keep) {
    need(input && typeof input === 'object', 'Missing generation input.');
    yield 'validate';
    const seed = typeof input.seed === 'number' ? (need(Number.isSafeInteger(input.seed) && input.seed >= 0 && input.seed <= 0xffffffff, 'Invalid Village seed.'), input.seed)
      : V.villageSeed(input.seed?.mapSeed, input.seed?.salt ?? 0);
    const profile = V.readProfile(input.profile), population = V.population(input.population);
    let frame = V.validateFrame(input.frame);
    yield 'frame';
    const ground = yield* V.groundSteps(frame, V.cellFor(frame.W, frame.H));
    // A standalone Village surveys its own roads to the frame; every later phase and check reads them as its approaches.
    if (population.value && !population.issues.length) { const own = V.ownApproaches(frame, ground, seed, population.value); if (own.length) frame = V.validateFrame({ ...frame, roads: own }); }
    const summary = V.groundSummary(ground, frame);
    yield 'assess';
    // The landing is assessed on the planning site wherever fishing may be asked of the ground (primary, supporting, or
    // a mixed village's second cluster): capability refuses a locked fishing village with no usable shore.
    const composition = V.composition(profile, summary), site = V.site(frame, ground);
    const shoreWanted = [composition.livelihood, composition.supporting].includes('fishing') || composition.livelihood === 'mixed';
    const shore = shoreWanted && (summary.water.lakes || summary.water.coastal || summary.water.inheritedChannels) ? V.shoreField(site) : null, landing = shore ? V.assessLanding(site, shore) : null;
    composition.secondary = composition.livelihood === 'mixed' ? V.secondaryOf(summary, landing) : null;
    const capability = V.capabilities({ profile, population, ground: summary, composition, landing }), refused = capability.state === 'refused';
    const state = refused ? 'refused' : 'generated';
    let outcome = null;
    const fabricOptions={prosperity:composition.prosperity,salt:input.detailSalt??0,revision:V.FABRIC_REVISION};
    need(Number.isSafeInteger(fabricOptions.salt)&&fabricOptions.salt>=0&&fabricOptions.salt<=0xffffffff,'Invalid visual detail salt.');
    if (state === 'generated') outcome = yield* V.composeSteps({ frame, ground, seed, population, composition, site, shore, landing, summary, fabricOptions }, keep);
    yield 'publish';
    const planned = V.PHASES.filter(p => p.stage === 2).map(p => p.id);
    const model = {
      format: V.ENGINE,
      meta: { engine: V.ENGINE, random: V.RANDOM, seed, units: 'm', frame: { width: frame.W, height: frame.H, cell: ground.c }, source: structuredClone(frame.source) },
      demand: { population: { value: population.value, source: population.source, band: population.band } },
      profile, fabric: fabricOptions, capability, ground: summary,
      composition: { state, livelihood: composition.livelihood, form: composition.form, supporting: composition.supporting, secondary: composition.secondary, automatic: composition.automatic,
        ...(landing ? { landing: landing.kind } : {}) },
      structure: outcome ? outcome.structure : Object.fromEntries(V.STRUCTURE.map(k => [k, []])),
      shortfalls: outcome ? outcome.shortfalls : [],
      summary: outcome ? outcome.summary : null,
      generation: {
        phases: V.PHASES.map(p => ({ id: p.id, status: !planned.includes(p.id) ? (refused && p.id === 'publish' ? 'refused' : 'done') : state === 'generated' ? 'done' : 'skipped' })),
        substreams: Object.fromEntries(V.STREAMS.filter(s => s !== 'synthetic').map(s => [s, V.streamSeed(seed, s)])),
      },
    };
    model.diagnostics = V.check(model, frame, ground, outcome);
    if (keep) { keep.ground = ground; keep.frame = frame; if (outcome) { keep.plan = outcome.plan; keep.land = outcome.land; keep.fabric = outcome.fabric; } }
    return model;
  };
  // The stored `village` layer payload of a generated model (Saga's `VillageLayer`), rounded as
  // replay compares it; null when nothing was generated.
  V.villageLayer = function (model) {
    if (model.composition?.state !== 'generated') return null;
    return JSON.parse(V.toJSON({ version: 2, engine: model.meta.engine, random: model.meta.random, seed: model.meta.seed, frame: [model.meta.frame.width, model.meta.frame.height],
      demand: { population: model.demand.population.value, source: model.demand.population.source, band: model.demand.population.band },
      composition: { form: model.composition.form, livelihood: model.composition.livelihood, supporting: model.composition.supporting, secondary: model.composition.secondary }, capability: model.capability.state,
      fabric: model.fabric, disclosures: model.capability.disclosures.slice(), shortfalls: model.shortfalls.slice(), structure: model.structure }));
  };
  V.generate = function (input, keep) {
    const steps = V.generateSteps(input, keep); let item;
    do item = steps.next(); while (!item.done);
    return item.value;
  };

  // One composition, whatever the form and livelihood: the strategies of forms.js and livelihoods.js act inside these
  // phases (plan section 3.2), so every village shares the router, lot maker, land allocation, checks and storage.
  V.composeSteps = function* ({ frame, ground, seed, population, composition, site, shore, landing, summary: physical, fabricOptions }, keep) {
    yield 'compose';
    const demand = V.demand(population, frame, composition), shortfalls = [], { livelihood: primary, secondary, supporting, form } = composition;
    let works = [...V.worksOf(primary === 'mixed' ? 'agriculture' : primary, true), ...(secondary ? V.worksOf(secondary, false) : []), ...(supporting ? V.worksOf(supporting, false) : [])];
    if (!landing) works = works.filter(w => w !== 'landing');
    const core = V.chooseCore(site, { landing: primary === 'fishing' ? landing : null, forest: primary === 'forestry' });
    need(core, 'No core site lies inside the frame.');
    // Satellites: a mixed village's second cluster at its work place first, then the hamlets the form asks for.
    const Rc = V.stream(seed, 'compose'), prefer = [];
    if (secondary === 'fishing' && landing) prefer.push({ x: landing.x - landing.w[0] * 70, y: landing.y - landing.w[1] * 70, works: 'landing' });
    if (secondary === 'forestry') { const t = V.timberTargets(site, core, 1)[0]; if (t) prefer.push({ x: core.x + (t.at[0] - core.x) * .65, y: core.y + (t.at[1] - core.y) * .65, works: 'woods' }); }
    if (secondary === 'mining') { const m = V.mineSites(site, core)[0]; if (m) prefer.push({ x: core.x + (m.x - core.x) * .7, y: core.y + (m.y - core.y) * .7, works: 'mine' }); }
    const reach = V.reachable(site, core), usable = prefer.filter(p => { const i = site.at(p.x, p.y); return i >= 0 && site.open(i) && !site.G.wet[i] && reach[i]; });
    // Keep hamlets beyond the growing inhabited core. A fixed 750 m ceiling
    // placed exceptional villages' satellites inside their own nucleus, using
    // up its frontage while leaving the outer frame largely undeveloped.
    const satelliteDistance=Math.max(280,Math.min(Math.min(frame.W,frame.H)*.4,demand.coreRadius*1.6));
    const satellites = [...usable, ...V.chooseSatellites(site, core, V.satelliteCount(composition, demand) + (secondary === 'pastoral' ? 1 : 0), Rc, usable, satelliteDistance, reach)];
    yield 'environment';
    const zones = V.zoneLand(site, core, seed, satellites.map(s => [s.x, s.y]), composition);
    yield 'access';
    const plan = V.formPlan(composition, demand), dispersed = form === 'dispersed';
    const outlying = demand.hamlet ? 0 : dispersed ? Math.min(14, Math.round(demand.farmsteads * .3)) : Math.min(4, Math.round(demand.farmsteads * .12));
    const P = V.plan(site, seed, demand, core);
    Object.assign(P, { composition, streets: plan.streets, style: plan.style, works, satellites, shore, landing, notes: [], need: { farmsteads: demand.farmsteads - outlying } });
    // A fishing village strung along its waterfront also has a street up from the shore: a third arm inland.
    if (primary === 'fishing' && form === 'linear' && landing) P.streets = { ...P.streets, wanted: 3, axis: (Q) => { if (!V.planWaterfront(Q, { axis: true, households: demand.households })) Q.notes.push('No waterfront street could follow the shore; the village is laid along its arms.'); } };
    V.planStreets(P);
    if (form === 'linear' && !P.waterfront) V.weighAxis(P);
    if (form === 'green' && !P.places?.some(p=>p.kind==='green') && !V.planPlace(P, 'green', Math.max(.6, Math.min(3, .4 + demand.households * .012)))) P.notes.push(V.planGreen(P, 'green', 1.6)
      ? 'No open ground beside the main way held a central green; the green lies in the wedge between the arms at the hub.' : 'No open ground at the hub held a central green; the holdings stand along the streets.');
    if (plan.wedge) V.planGreen(P);
    V.planCoreLanes(P);
    if (plan.branches) V.planBranches(P);
    V.planSatellites(P);
    const fisherHamlet = P.hamlets.find(h => h.works === 'landing');
    P.fisherCluster = fisherHamlet?.id; P.fishers = fisherHamlet ? 12 : primary === 'fishing' ? demand.households : 5;
    V.planWorksAccess(P);
    yield 'holdings';
    // Work places first (the landing takes its shore before a mill can), then the mill.
    V.placeWorks(P); let housed = P.holdings.reduce((s, h) => s + h.households, 0);
    if (demand.population >= 150 && V.planMill(P)) housed += V.HOUSEHOLDS.mill;
    // The hamlets' share of the households: most of a dispersed settlement's, a mixed village's second cluster, or a
    // tenth each for a large village's satellites.
    const satelliteShare=composition.dispersion==='many'?.6:composition.dispersion==='few'?.28:dispersed?.45:Math.min(.5,P.hamlets.length*.12);
    const shareOf = (h) => h.works ? .22 : satelliteShare / Math.max(1,P.hamlets.length), quota = P.hamlets.map(h => Math.max(3, Math.round(demand.households * shareOf(h))));
    const farmShare = demand.farmsteads / demand.households, inHamlets = quota.reduce((s, q) => s + q, 0);
    P.need.farmsteads = Math.max(0, P.need.farmsteads - Math.round(inHamlets * farmShare));
    const specials = demand.specials.slice(), target = demand.households - outlying - inHamlets;
    housed += V.fillFrontage(P, target - housed, demand.coreRadius * 1.15, specials);
    if (housed < target) housed += V.fillFrontage(P, target - housed, demand.coreRadius * 1.6, specials);
    if (housed < target) housed += V.fillFrontage(P, target - housed, demand.reach, specials);
    let short = 0;
    P.hamlets.forEach((h, k) => { const opts = { cluster: h.id, centre: h.centre, farmsteads: Math.round(quota[k] * farmShare) };
      let got = V.fillFrontage(P, quota[k], 160, [], opts); if (got < quota[k]) got += V.fillFrontage(P, quota[k] - got, 260, [], opts); housed += got; short += quota[k] - got; });
    if (short) housed += V.fillFrontage(P, short, demand.reach, specials);
    yield 'holdings';
    // The streets laid out before the houses are an estimate of what the village needs. Where the ground broke up their
    // frontage, more lanes follow into free ground until the households are placed or no useful ground is left.
    const unplaced = demand.households - outlying - housed;
    if (unplaced > Math.max(1, demand.households * .04)) housed += V.growStreets(P, unplaced, specials);
    yield 'holdings';
    const fieldReach = Math.max(200, Math.min(.5 * Math.max(frame.W, frame.H), Math.sqrt(Math.min(demand.arableHa, V.landPlan(composition).arable * ground.n * ground.c * ground.c / 1e4) * 1e4 / Math.PI) + demand.coreRadius * .4));
    const lanes = V.planBackLanes(P, fieldReach);
    // Only a village that still needs ground builds along its back lanes.
    P.reserveOpen = true;
    const wanted = demand.households - outlying;
    if (housed < wanted) housed += V.fillFrontage(P, wanted - housed, demand.reach, specials);
    for (const lane of lanes) if (lane.front.rows[lane.side].length || P.style.regular) lane.route.class = 'lane';
    yield 'holdings';
    // Droves first, out past the fields to the grazing, then the field tracks into the gaps they leave; the fold where a drove leaves the village.
    const droves = works.includes('drove') ? V.planTracks(P, fieldReach * 1.3, [], { cls: 'drove', most: works.filter(w => w === 'drove').length }) : [];
    if (works.includes('fold') && droves.length && !V.placeFold(P, droves)) P.notes.push('No ground beside a drove held the village fold.');
    if (works.includes('drove') && !droves.length) P.notes.push('No drove could reach the grazing beyond the fields.');
    const tracks = V.planTracks(P, fieldReach, lanes), out = outlying ? V.planOutlying(P, [...tracks, ...droves], demand.coreRadius * 1.35, outlying) : 0;
    housed += out;
    if (out < outlying) { P.need.farmsteads += outlying - out; housed += V.fillFrontage(P, outlying - out, demand.reach, specials); }
    yield 'holdings';
    const moved = V.reservePalisade(P);
    if (moved) housed += V.growStreets(P, moved, specials) - moved;
    const land = yield* V.allocateLand(P, zones);
    yield 'refine';
    V.trimTracks(P, land);
    const units = yield* V.traceLand(P, land);
    yield 'refine';
    const { structure } = V.structureOf(P, units);
    yield 'fabric';
    const fabric = V.deriveFabric(structure, seed, fabricOptions);
    // Shortfalls are reported, never hidden and never made up by moving anything.
    const ha = (use) => Math.round(structure.landUse.filter(u => u.use === use).reduce((s, u) => s + u.areas.reduce((t, a) => t + V.areaOf(a), 0), 0) / 1e3) / 10;
    const occupants = [...structure.holdings, ...structure.sites], placed = occupants.reduce((s, h) => s + h.households, 0), offset = Math.round(Math.hypot(core.x - frame.point[0], core.y - frame.point[1]));
    if (placed < demand.households) shortfalls.push(`The ground accommodates ${placed} of the ${demand.households} households of a population of ${demand.population}; the rest have no usable accommodation near the core.`);
    if (ha('arable') < demand.arableHa * .98) shortfalls.push(`Open fields in the frame: ${ha('arable')} ha of about ${Math.round(demand.arableHa)} ha the village would plough; the rest lies beyond the frame, on unusable ground or in the pasture, heath and woods it keeps.`);
    for (const kind of demand.specials) if (!structure.holdings.some(h => h.kind === kind)) shortfalls.push(`No lot suited the ${kind}; it was left out rather than placed on poor ground.`);
    if (out < outlying) shortfalls.push(`${outlying - out} of ${outlying} outlying farmsteads found no usable ground along the field tracks and joined the nucleus.`);
    if (offset > 1) shortfalls.push(`The nucleus lies ${offset} m from the Village point, the best of ${core.candidates.length} candidate sites around it; the point is not moved.`);
    if (P.satellites.length > P.hamlets.length) shortfalls.push(`${P.satellites.length - P.hamlets.length} of ${P.satellites.length} hamlets could not be reached by a lane; their households joined the nucleus.`);
    for (const w of new Set(works)) if ({ landing: 'landing', mine: 'mine', woodyard: 'woodyard', fold: 'fold' }[w] && !structure.holdings.some(h => h.kind === w) && !P.notes.some(n => n.includes(w))) shortfalls.push(`No ground held the ${w}; it was left out rather than placed on poor ground.`);
    shortfalls.push(...P.notes);
    const kinds = {}; for (const h of structure.holdings) kinds[h.kind] = (kinds[h.kind] || 0) + 1;
    const routes = {}; for (const s of structure.routes) routes[s.class] = Math.round((routes[s.class] || 0) + V.line(s.points).length);
    const arrangements = { holding: structure.holdings.reduce((s,h)=>s+h.households,0) }, sites = {};
    for (const s of structure.sites) { sites[s.kind] = (sites[s.kind] || 0) + 1; arrangements[s.kind] = (arrangements[s.kind] || 0) + s.households; }
    const summary = { households: { demand: demand.households, housed: placed }, holdings: kinds, sites, arrangements, routesM: routes, clusters: structure.clusters.reduce((m, c) => (m[c.kind] = (m[c.kind] || 0) + 1, m), {}),
      landHa: Object.fromEntries(V.USES.filter(u => u !== 'green' && u !== 'market').map(u => [u, ha(u)])),
      core: { point: [Math.round(core.x), Math.round(core.y)], offsetM: offset, candidates: core.candidates.length }, buildings: fabric.buildings.length };
    return { structure, shortfalls, summary, fabric, land, plan: P };
  };

  // Structural checks. Each is {id, label, ok, detail}; determinism is added by the Lab and
  // probes from a second run. Visual judgement is never claimed here.
  V.check = function (model, frame, ground, outcome) {
    const out = [], add = (id, label, ok, detail) => out.push({ id, label, ok: !!ok, detail });
    const g = model.ground, S = model.structure;
    add('frame', 'Physical frame', ground.n === ground.nx * ground.ny && Number.isFinite(g.meanSlope), `${frame.W} × ${frame.H} m at ${ground.c} m; ${frame.sites.length} mesh sites, ${frame.channels.length} channels, ${frame.roads.length} roads`);
    const physical = JSON.stringify(S).match(/"(triangles|heights|channels|standing)"/);
    add('authority', 'Single geometry authority', !physical && !('geography' in model), 'Structure holds only village units; inherited geometry stays in its source frame.');
    const at = ground.idx(...frame.point);
    add('point', 'Village point', at >= 0 && (ground.buildable[at] === 1) === g.point.buildable, g.point.buildable ? 'On buildable ground' : `Unbuildable; nearest buildable ${Number.isFinite(g.point.nearestBuildableM) ? Math.round(g.point.nearestBuildableM) + ' m' : 'none'}`);
    const p = model.demand.population;
    add('demand', 'Authoritative population', ['lore', 'provisional', 'region', 'default'].includes(p.source) && Number.isSafeInteger(p.value), `${p.value} from ${p.source}${p.band ? ' (' + p.band + ')' : ''}`);
    const seeds = Object.values(model.generation.substreams);
    add('streams', 'Independent substreams', new Set(seeds).size === seeds.length, seeds.length + ' named phase streams');
    add('capability', 'Capability', true, model.capability.state + (model.capability.issues.length ? ': ' + model.capability.issues.join(' ') : ''));
    add('composition', 'Composition', model.composition.state !== 'generated' || S.holdings.length + S.sites.length > 0, model.composition.state === 'generated' ? `${S.holdings.length} holdings and ${S.sites.length} plotless sites in ${S.clusters.length} clusters, ${S.routes.length} route sections, ${S.landUse.length} land-use units` : model.composition.pending ?? 'Refused: nothing generated');
    if (model.composition.state !== 'generated') return out;
    out.push(...V.structuralChecks(S, frame, ground));
    const housed = [...S.holdings,...S.sites].reduce((n,h)=>n+h.households,0), demand = outcome.plan.demand.households;
    add('capacity', 'Truthful accommodation capacity', housed <= demand && housed === model.summary.households.housed,
      `${housed}/${demand} households; ${S.holdings.length} holdings, ${S.sites.length} plotless/shared sites`);
    return out;
  };

  // Pairs of sections whose corridors run alongside each other (centre-lines closer than their
  // half-widths and a metre and a half) for more than 12 m, outside 10 m of their end nodes.
  V.doubledWays = function (S) {
    const out = [], nodes = new Map(S.nodes.map(n => [n.id, n.p])), size = 40, bucket = new Map();
    const samples = S.routes.map(r => { const L = V.line(r.points), list = []; for (let s = 0; s <= L.length; s += 2) { const p = L.at(s); list.push([p.x, p.y]); } return list; });
    S.routes.forEach((r, k) => samples[k].forEach(([x, y]) => { const key = Math.floor(x / size) + ',' + Math.floor(y / size); if (!bucket.has(key)) bucket.set(key, new Set()); bucket.get(key).add(k); }));
    S.routes.forEach((r, k) => {
      const ends = [nodes.get(r.a), nodes.get(r.b)], runs = new Map(), most = new Map();
      for (const [x, y] of samples[k]) {
        const nearEnd = ends.some(e => Math.hypot(e[0] - x, e[1] - y) < 10), near = new Set();
        if (!nearEnd) for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const j of bucket.get((Math.floor(x / size) + dx) + ',' + (Math.floor(y / size) + dy)) ?? []) {
          if (j === k || near.has(j)) continue; const o = S.routes[j];
          if (V.line(o.points).nearest(x, y).d < V.halfWidth(r) + V.halfWidth(o) + 1.5) near.add(j); }
        for (const j of [...runs.keys()]) if (!near.has(j)) runs.set(j, 0);
        for (const j of near) { const n = (runs.get(j) || 0) + 2; runs.set(j, n); most.set(j, Math.max(most.get(j) || 0, n)); }
      }
      for (const [j, m] of most) if (m > 12 && k < j) out.push({ a: r.id, b: S.routes[j].id, metres: m });
    });
    return out;
  };
  V.structuralChecks = function (S, frame, ground) {
    const out = [], add = (id, label, ok, detail) => out.push({ id, label, ok: !!ok, detail }), occupants = [...S.holdings, ...S.sites];
    // Stable, unique identities with their unit prefixes.
    const prefix = { clusters: 'vc-', holdings: 'vh-', sites: 'va-', nodes: 'vn-', routes: 'vr-', landUse: 'vl-', landmarks: 'vk-' }, ids = [];
    let prefixed = true; for (const [k, pre] of Object.entries(prefix)) for (const u of S[k]) { ids.push(u.id); if (!String(u.id).startsWith(pre)) prefixed = false; }
    add('ids', 'Stable identities', prefixed && new Set(ids).size === ids.length, ids.length + ' unit IDs, unique and prefixed by unit');
    // A real planar, connected route graph whose sections end on its nodes.
    const nodes = new Map(S.nodes.map(n => [n.id, n])), near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < .25;
    const ended = S.routes.every(s => nodes.has(s.a) && nodes.has(s.b) && s.points.length >= 2 && near(s.points[0], nodes.get(s.a).p) && near(s.points[s.points.length - 1], nodes.get(s.b).p));
    const segs = S.routes.flatMap(s => s.points.slice(1).map((q, k) => ({ s: s.id, k, a: s.points[k], b: q }))), bucket = new Map(), size = 60;
    for (const [n, e] of segs.entries()) for (let y = Math.floor(Math.min(e.a[1], e.b[1]) / size); y <= Math.floor(Math.max(e.a[1], e.b[1]) / size); y++) for (let x = Math.floor(Math.min(e.a[0], e.b[0]) / size); x <= Math.floor(Math.max(e.a[0], e.b[0]) / size); x++) { const key = x + ',' + y; if (!bucket.has(key)) bucket.set(key, []); bucket.get(key).push(n); }
    let crossings = 0; const seen = new Set();
    for (const list of bucket.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const key = list[i] < list[j] ? list[i] * 1e6 + list[j] : list[j] * 1e6 + list[i]; if (seen.has(key)) continue; seen.add(key);
      const e = segs[list[i]], f = segs[list[j]]; if (e.s === f.s && Math.abs(e.k - f.k) <= 1) continue;
      const h = GM.segInt(e.a[0], e.a[1], e.b[0], e.b[1], f.a[0], f.a[1], f.b[0], f.b[1]);
      if (h && h.t > 1e-6 && h.t < 1 - 1e-6 && h.u > 1e-6 && h.u < 1 - 1e-6) crossings++;
    }
    const parent = new Map([...nodes.keys()].map(k => [k, k])), find = (k) => { while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); } return k; };
    for (const s of S.routes) parent.set(find(s.a), find(s.b));
    const parts = new Set([...nodes.keys()].map(find)).size;
    add('graph', 'Planar connected network', ended && !crossings && parts <= 1, `${S.nodes.length} nodes, ${S.routes.length} sections; ${crossings} improper crossings; ${parts} connected part${parts === 1 ? '' : 's'}`);
    // The parent owns frame connections and actual crossing spans. Dry interior
    // roads belong to the Village network and need not copy a Region centre-line.
    const sources=new Map(frame.roads.map(r=>[r.id,V.line(r.points)])),roadProblems=[],roadLines=new Map();
    for(const r of S.routes.filter(r=>r.class==='road')){if(!sources.has(r.road))roadProblems.push(r.id);if(!roadLines.has(r.road))roadLines.set(r.road,[]);roadLines.get(r.road).push(V.line(r.points));
      for(let k=0;k+1<r.points.length;k++){const a=r.points[k],b=r.points[k+1];if(V.waterClear(frame,a,b,false,0))continue;
        if(r.local)roadProblems.push(r.id);
        const length=Math.hypot(b[0]-a[0],b[1]-a[1]);for(let s=0;s<=length;s+=1){const t=s/(length||1),p=[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
          if(!V.waterClear(frame,p,p,false,0)&&(!sources.has(r.road)||sources.get(r.road).nearest(...p).d>1.6)){roadProblems.push(r.id);break;}}
      }
    }
    for(const r of frame.roads)for(const e of r.entrances)if(!(roadLines.get(r.id)??[]).some(L=>L.nearest(...e.point).d<.25)||!S.nodes.some(n=>n.role==='entrance'&&Math.hypot(n.p[0]-e.point[0],n.p[1]-e.point[1])<.25))roadProblems.push(r.id);
    for(const part of V.inheritedAccess(frame,ground)){const L=V.line(part.points),lines=roadLines.get(part.road)??[];for(let s=0;s<=L.length;s+=3){const p=L.at(s);if(!lines.some(l=>l.nearest(p.x,p.y).d<1.6)){roadProblems.push(part.road);break;}}}
    add('inherited-roads','Inherited approach and crossing contacts',!roadProblems.length,`${roadProblems.length} missing frame contacts, changed protected spans or invented parent-water crossings`);
    // Access: every holding fronts a section; every dead end serves something.
    const fronted = new Set(occupants.map(h => h.front)), degree = new Map(); for (const s of S.routes) for (const k of [s.a, s.b]) degree.set(k, (degree.get(k) || 0) + 1);
    const unserved = S.routes.filter(s => [s.a, s.b].some(k => degree.get(k) === 1 && nodes.get(k).role === 'end') && s.class !== 'track' && s.class !== 'drove' && s.class !== 'road' && !fronted.has(s.id));
    const unbound = occupants.filter(h => !h.front);
    add('access', 'Purposeful access', !unbound.length && !unserved.length, `${occupants.length - unbound.length}/${occupants.length} occupied sites front a section; ${unserved.length} lanes end serving nothing`);
    // Occupancy: occupied sites are disjoint, on dry buildable ground, and no field lies beneath one.
    let overlaps = 0, wet = 0, under = 0;
    const box = (r) => [Math.min(...r.map(p => p[0])), Math.min(...r.map(p => p[1])), Math.max(...r.map(p => p[0])), Math.max(...r.map(p => p[1]))], boxes = occupants.map(h => box(h.ring));
    for (let i = 0; i < occupants.length; i++) for (let j = i + 1; j < occupants.length; j++) {
      const a = boxes[i], b = boxes[j]; if (a[0] >= b[2] || b[0] >= a[2] || a[1] >= b[3] || b[1] >= a[3]) continue;
      if (V.ringsOverlap(occupants[i].ring, occupants[j].ring, .3)) overlaps++;
    }
    // On dry ground by the raster, and exactly: no holding's edge enters a watercourse's banks or standing water.
    // A landing runs down to the water's edge, so only the exact test applies to it.
    for (const h of occupants) if (h.kind !== 'landing') V.cellsInPolygon(ground, [h.ring], i => { if (!ground.buildable[i] || ground.wet[i]) wet++; });
    for (const h of occupants) if (h.ring.some((p, k) => !V.waterClear(frame, p, h.ring[(k + 1) % h.ring.length], true, 0))) wet++;
    const arable = S.landUse.filter(u => u.use === 'arable');
    // Field outlines are traced from the raster and simplified to 2.5 m, so a holding is beneath a field only when its
    // interior point lies deeper inside one than that.
    for (const h of occupants) { const c = V.ringPoint(h.ring); if (arable.some(u => u.areas.some(a => GM.pip(c[0], c[1], a.outer) && GM.distPoly(c[0], c[1], a.outer) > 3 && !a.holes.some(x => GM.pip(c[0], c[1], x) || GM.distPoly(c[0], c[1], x) <= 3)))) under++; }
    // No way runs through a holding: every point of every section, every 2 m, lies outside each lot (beyond 0.5 m of its edge).
    let crossed = 0;
    for (const s of S.routes) { let hit = false;
      for (let k = 0; k + 1 < s.points.length && !hit; k++) { const [a, b] = [s.points[k], s.points[k + 1]], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (let t = 0; t <= len && !hit; t += 2) { const x = a[0] + (b[0] - a[0]) * t / (len || 1), y = a[1] + (b[1] - a[1]) * t / (len || 1);
          hit = occupants.some((h, i) => x > boxes[i][0] && x < boxes[i][2] && y > boxes[i][1] && y < boxes[i][3] && GM.pip(x, y, h.ring) && GM.distPoly(x, y, h.ring) > .5); } }
      if (hit) crossed++; }
    add('occupancy', 'Disjoint occupied ground', !overlaps && !wet && !under && !crossed, `${overlaps} overlapping occupied sites; ${wet} occupied cells on water or wetland; ${under} occupied sites beneath fields; ${crossed} ways through occupied sites`);
    // Water: only an inherited road crosses Region water; local streams are forded.
    const illicit = S.routes.filter(s => s.crossing === 'inherited' && s.class !== 'road'), fords = S.routes.filter(s => s.crossing === 'ford').length, bridges = S.routes.filter(s => s.crossing === 'inherited').length;
    add('water', 'Truthful water and crossings', !illicit.length, `${illicit.length} invented crossings of Region water; ${bridges} inherited road crossings; ${fords} fords of local streams`);
    // No doubled ways: two sections may meet and cross, but never run side by side, their corridors
    // touching, for more than a short stretch away from the junctions they share.
    const doubled = V.doubledWays(S);
    add('doubled', 'No doubled ways', !doubled.length, doubled.length ? doubled.slice(0, 3).map(d => `${d.a} beside ${d.b} for ${d.metres} m`).join('; ') : 'No two ways run side by side');
    // Usable: a simple polygon whose first corners are its street edge, of a size its kind can use.
    const shaped = S.holdings.filter(h => !V.simpleRing(h.ring) || !Number.isSafeInteger(h.frontage) || h.frontage < 2 || h.frontage >= h.ring.length).length;
    const sized = S.holdings.every(h => { const a = Math.abs(GM.area(h.ring)), [lo, hi] = V.LOT_AREA[h.kind] ?? [150, 8000]; return a >= lo && a <= hi; });
    add('holdings', 'Usable holdings', !shaped && sized && S.landmarks.every(l => !l.holding || S.holdings.some(h => h.id === l.holding)), `${S.holdings.length} holdings of a size their kind can use (an ordinary lot 150 m² to 0.8 ha), ${shaped} not a simple polygon with a street edge, ${S.landmarks.length} landmarks bound to their ground`);
    const siteProblems = V.siteProblems(S, frame);
    add('sites', 'Usable plotless accommodation', !siteProblems.length, siteProblems.length ? siteProblems.slice(0,3).join('; ') : `${S.sites.length} sites with protected buildings and dry, unobstructed doors to the network`);
    return out;
  };
  // Structural paths and buildings are checked on generated AND rounded stored geometry
  // by probes. No plotless exemption from access, occupancy or land-use safeguards.
  V.siteProblems = function(S, frame) {
    const problems = [], occupants = [...S.holdings,...S.sites], routes = new Map(S.routes.map(r=>[r.id,r]));
    for(const s of S.sites){
      const bad = why=>problems.push(`${s.id}: ${why}`), r=routes.get(s.front);
      if(!r || !V.simpleRing(s.ring) || s.buildings.length!==s.households || s.access.length!==s.buildings.length){bad('invalid reservation/capacity');continue;}
      for(let j=0;j<s.buildings.length;j++){
        const b=s.buildings[j], path=s.access[j];
        if(!V.simpleRing(b)||Math.abs(GM.area(b))<24||Math.abs(GM.area(b))>200||!V.insideSite(s.ring,[...b,b[0]])||!V.insideSite(s.ring,path))bad('unusable building or door outside its reservation');
        if(s.buildings.some((other,k)=>k!==j&&V.ringsOverlap(b,other,.05)))bad('overlapping dwellings');
        if(GM.distPoly(...path[path.length-1],b)>.2 || V.line(V.frontLine(s)).nearest(...path[0]).d>.2)bad('door path does not join its building and frontage');
        const q=V.line(r.points).nearest(...path[0]), approach=[[q.x,q.y],...path];
        for(let k=0;k+1<approach.length;k++){
          const a=approach[k],b=approach[k+1];
          if(!V.waterClear(frame,a,b,true,.1))bad('wet approach');
          const blocked=occupants.find(o=>o!==s&&!V.segmentClear(a,b,o.ring,0));
          if(blocked)bad(`approach crosses ${blocked.id} from ${a.map(x=>x.toFixed(3))} to ${b.map(x=>x.toFixed(3))}`);
          if(s.buildings.some((o,m)=>m!==j&&!V.segmentClear(a,b,o,0)))bad('approach crosses another dwelling');
        }
      }
      if(s.court&&!V.insideSite(s.ring,[...s.court,s.court[0]]))bad('court outside its reservation');
    }
    return problems;
  };
})();
