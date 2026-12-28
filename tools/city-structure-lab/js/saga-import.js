/* eslint-disable */
// Read-only adapter for accepted City V2 physical data. No Saga urban geometry is read.
// Classic script, including on file://; deliberately independent of the plugin runtime.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {}), GM = L.geom;
  (L.initialisers = L.initialisers || {})['saga-import'] = initialise;
  const fail = (s) => { throw new Error('Saga City import: ' + s); };
  const need = (ok, s) => { if (!ok) fail(s); };
  const finite = (v) => typeof v === 'number' && Number.isFinite(v);
  const point = (p) => Array.isArray(p) && p.length === 2 && p.every(v => finite(v) && v >= 0 && v <= 1);
  const integer = (v) => Number.isSafeInteger(v) && v >= 0;

  // Saga's lossless stored simulation arrays (maps-v2-pack.ts). Indexes are shifted by one.
  function numbers(value, kind, name) {
    if (Array.isArray(value)) {
      need(value.every(finite), name + ' contains invalid numbers.');
      return value.slice();
    }
    need(typeof value === 'string' && value.startsWith(kind + ':'), name + ' is missing or has an unsupported encoding.');
    const b64 = value.slice(4);
    need(b64.length % 4 === 0 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(b64), name + ' has invalid base64.');
    const raw = atob(b64), bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
    const width = kind === 'f64' ? 8 : kind === 'u16' ? 2 : 4;
    need(bytes.length % width === 0, name + ' is truncated.');
    const view = new DataView(bytes.buffer);
    const out = Array.from({ length: bytes.length / width }, (_, i) => kind === 'f64' ? view.getFloat64(i * 8, true) : (width === 2 ? view.getUint16(i * 2, true) : view.getUint32(i * 4, true)) - 1);
    need(out.every(finite), name + ' contains non-finite numbers.');
    return out;
  }
  const indexes = (v, name) => numbers(v, typeof v === 'string' && v.startsWith('u32:') ? 'u32' : 'u16', name);
  function tuples(v, size, name) {
    if (Array.isArray(v)) return v.map(p => { need(Array.isArray(p) && p.length === size && p.every(finite), 'Invalid ' + name); return p.slice(); });
    const a = size === 2 ? numbers(v, 'f64', name) : indexes(v, name);
    need(a.length % size === 0, name + ' is truncated.');
    return Array.from({ length: a.length / size }, (_, i) => a.slice(i * size, (i + 1) * size));
  }
  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  const FOREST_KINDS = ['woodland', 'broadleaf-forest', 'conifer-forest', 'taiga', 'tropical-forest', 'tropical-seasonal-forest', 'temperate-rainforest', 'tropical-rainforest'];
  const ROCK_KINDS = ['alpine', 'mountain', 'highland', 'hills', 'badlands'];
  function polygons(feature, W, H) {
    const g = feature.geometry;
    need(g && (g.type === 'multipolygon' || g.type === 'polygon'), 'Invalid physical polygon: ' + feature.id);
    const pp = g.type === 'polygon' ? [{ outer: g.points, holes: [] }] : g.polygons;
    need(Array.isArray(pp), 'Missing physical polygons.');
    return pp.map(p => {
      need(p && Array.isArray(p.outer) && p.outer.length >= 3 && p.outer.every(point) && Array.isArray(p.holes) && p.holes.every(h => Array.isArray(h) && h.length >= 3 && h.every(point)), 'Invalid physical polygon rings.');
      return { outer: p.outer.map(([x, y]) => [x * W, y * H]), holes: p.holes.map(h => h.map(([x, y]) => [x * W, y * H])) };
    });
  }
  const inPoly = (x, y, p) => GM.pip(x, y, p.outer) && !p.holes.some(h => GM.pip(x, y, h));
  function standingTopology(areas) {
    const segments=[],buckets=new Map(),size=100;
    for(const p of areas) {
      const rings=[p.outer,...p.holes];
      for(const h of p.holes)need(GM.pip(...h[0],p.outer),'A standing-water hole lies outside its physical boundary.');
      for(const ring of rings) {
        need(Math.abs(GM.area(ring))>1e-4&&new Set(ring.map(p=>p.join(','))).size===ring.length,'Invalid physical shoreline ring.');
        for(let k=0;k<ring.length;k++)segments.push({a:ring[k],b:ring[(k+1)%ring.length],ring,k});
      }
    }
    const checked=new Set();
    segments.forEach((s,k)=>{for(let y=Math.floor(Math.min(s.a[1],s.b[1])/size);y<=Math.floor(Math.max(s.a[1],s.b[1])/size);y++)for(let x=Math.floor(Math.min(s.a[0],s.b[0])/size);x<=Math.floor(Math.max(s.a[0],s.b[0])/size);x++){
      const key=x+','+y;if(!buckets.has(key))buckets.set(key,[]);const list=buckets.get(key);
      for(const j of list){const id=j*segments.length+k;if(checked.has(id))continue;checked.add(id);const t=segments[j];if(s.ring===t.ring&&(Math.abs(s.k-t.k)===1||Math.abs(s.k-t.k)===s.ring.length-1))continue;need(!GM.segInt(...s.a,...s.b,...t.a,...t.b)&&![...[[s.a,t],[s.b,t],[t.a,s],[t.b,s]]].some(([p,e])=>GM.ptSeg(...p,...e.a,...e.b).d<1e-7),'Physical shoreline boundaries cross or touch.');}list.push(k);
    }});
    for(let i=0;i<areas.length;i++)for(let j=0;j<i;j++)need(!inPoly(...areas[i].outer[0],areas[j])&&!inPoly(...areas[j].outer[0],areas[i]),'Physical shoreline components overlap.');
  }

  // Frozen random-stream namespace of the approved imported reference. Pipeline
  // revisions may change without rerolling an accepted geography's urban draw.
  L.SAGA_RANDOM_REVISION = 'urban-street-first-2';
  // Saga's own slope classes (maps-v2-taxonomy.ts TERRAIN_SLOPE). Imported `slopeN` is that slope over `steep`, so
  // `T.slopeN[i] * L.SAGA_SLOPE.steep` is the Saga slope every other City consumer (countryside, land use) reads.
  L.SAGA_SLOPE = { gentle: .55, hilly: 1.1, steep: 2.4, sheer: 4.5 };
  // The extra cost of building on a Saga slope: Saga's land-use friction (maps-city-urban.ts), continuous between its
  // classes. Ground below `hilly` is ordinary; up to `steep` it is still ploughed level; beyond `sheer` it is hillside.
  L.slopeFriction = (s) => {
    const k = [[0, 0], [.55, 0], [1.1, .45], [2.4, 1.4], [4.5, 3.2], [6.75, 7]];
    if (!(s > 0)) return 0;
    for (let j = 1; j < k.length; j++) if (s <= k[j][0]) return k[j - 1][1] + (k[j][1] - k[j - 1][1]) * (s - k[j - 1][0]) / (k[j][0] - k[j - 1][0]);
    return 7;
  };
  // How strongly ground of mean Saga slope `s` constrains a neighbourhood's streets, 0 to 1: nothing on ordinary
  // ground, rising past `hilly`, full on hillsides well beyond `sheer`. The chosen grammar adapts; it is not replaced.
  L.reliefStrength = (s) => { const t = Math.max(0, Math.min(1, (s - 1.1) / (6.75 - 1.1))); return t * t * (3 - 2 * t); };
  // The institutions an accepted City's statistics ask its geometry to place, with the bounds of Saga's
  // `institutionDemand` (maps-city-profile.ts): what a map keeps as individual structures. Docks follow the harbours.
  L.institutionDemand = (requirements) => {
    const r = requirements || {}, n = (v) => { need(v === undefined || Number.isSafeInteger(v) && v >= 0, 'Invalid accepted institution requirements.'); return v || 0; };
    return { market: Math.min(4, n(r.commercial?.markets)), hall: Math.min(3, n(r.civic?.halls)), temple: Math.min(6, n(r.religious?.temples)), monastery: Math.min(2, n(r.religious?.monasteries)),
      stronghold: Math.min(2, n(r.military?.strongholds)), barracks: Math.min(3, n(r.military?.barracks)) };
  };
  // Shared physical-frame reader. Settlement generators (City, Village) read one accepted
  // point-anchored child frame through these: identity, frame/transform, the six physical
  // layers with their provenance, drainage, standing water, the anchored point, inherited
  // roads and terrain exclusions/cover. Strict; never repairs, guesses or reads urban data.
  L.readSagaFrame = function (doc, localVillage = false) {
    need(doc?.version === 1 && doc.scale === 'city' && doc.generator?.id === 'city-v2' && doc.generator.version === 1, 'Select a saved Saga City V2 JSON map.');
    need(typeof doc.mapId === 'string' && typeof doc.locationPath === 'string' && integer(doc.revision), 'Missing map identity or revision.');
    need(doc.bounds?.min?.length === 2 && doc.bounds.min.every(v => v === 0) && doc.bounds.max?.length === 2 && doc.bounds.max.every(v => v === 1), 'Unsupported physical coordinate bounds.');
    const v = doc.generator.v2, recipe = v?.recipe, held = v?.inherited, settlement = v?.settlement;
    // An unlinked frame is read through its own saved point only: an independent Village's (when asked for) or a standalone
    // City's (Saga Step 7A, `recipe.local`). A detached City has none and stays refused; nothing is guessed.
    const localPoint = held ? null : v?.village ? (localVillage ? v.village.localPoint : null) : recipe?.local ? v.localPoint : null;
    need(recipe?.scale === 'city' && recipe.version === 1 && (localPoint && point(localPoint) || held?.transform && typeof held.parentMapId === 'string' && typeof held.parentObjectId === 'string' && Array.isArray(held.anchors)), 'A linked City with accepted inherited inputs, or a standalone settlement with its own founding point, is required.');
    const W = recipe.extent?.widthKm * 1000, H = recipe.extent?.heightKm * 1000;
    need(finite(W) && finite(H) && W >= 500 && H >= 500 && W <= 80000 && H <= 80000 && Math.max(W / H, H / W) <= 4, 'Invalid City frame dimensions.');
    if (localPoint) return { v, recipe, held: null, settlement, W, H, tr: null, localPoint };
    const tr = held.transform;
    need(Array.isArray(tr.childKm) && tr.childKm[0] === recipe.extent.widthKm && tr.childKm[1] === recipe.extent.heightKm && Array.isArray(tr.parentKm) && tr.parentKm.every(x => finite(x) && x > 0) && Array.isArray(tr.originKm) && tr.originKm.every(finite) && integer(held.continuityRevision), 'Inherited physical transform does not match the accepted City frame.');
    return { v, recipe, held, settlement, W, H, tr };
  };
  L.readSagaPhysical = function (doc, { v, held, W, H, tr, localPoint }) {
    // Independent Village reads consume its own accepted physical layers. No fake
    // inheritance, guessed centre or retained Region road authority after detach.
    const anchors = held ? held.anchors : [];
    need(held || (v?.village || v?.recipe?.local) && point(localPoint), 'Missing accepted physical context.');
    need(Array.isArray(doc.layers) && doc.layers.every(l => l && typeof l === 'object' && typeof l.kind === 'string'), 'Missing or invalid physical layers.');
    const layers = {};
    for (const kind of ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain']) {
      const found = doc.layers.filter(l => l.kind === kind);
      need(found.length === 1, 'Missing or duplicate accepted ' + kind + ' layer.');
      const l = found[0]; layers[kind] = l;
      need(integer(l.revision) && l.revision > 0 && Array.isArray(l.features) && Array.isArray(l.dependsOn), 'Invalid ' + kind + ' layer.');
      let key; try { key = JSON.parse(l.generatedWith?.key); } catch { fail('Missing generation provenance for ' + kind + '.'); }
      need(key[0] === 'city-v2' && key[2] === doc.generator.seed && key[3] === kind && key[4] === (v.salts?.[kind] ?? 0), 'Stale seed/salt on ' + kind + '; regenerate City physical layers in Saga first.');
      for (const dep of l.dependsOn) need(doc.layers.some(other => other.id === dep.layerId && other.revision === dep.revision), 'Stale ' + kind + ' dependency; regenerate physical layers in Saga first.');
    }
    const domain = layers.boundary.simulation, elevation = layers.elevation.simulation, drainage = layers.water.simulation, rivers = layers.rivers.simulation;
    need(domain?.kind === 'domain' && elevation?.kind === 'elevation' && drainage?.kind === 'drainage' && rivers?.kind === 'rivers', 'Missing accepted physical simulation.');
    const sites = tuples(domain.mesh?.sites, 2, 'mesh sites'), triangles = tuples(domain.mesh?.triangles, 3, 'mesh triangles'), n = sites.length;
    need(n >= 3 && n <= 30000 && sites.every(point), 'Invalid or unsupported physical mesh.');
    need(triangles.length > 0 && triangles.length < 70000 && triangles.every(t => new Set(t).size === 3 && t.every(i => integer(i) && i < n)), 'Invalid mesh triangles.');
    const mask = numbers(domain.mask, 'f64', 'land mask'), heights = numbers(elevation.heights, 'f64', 'elevation'), accumulation = numbers(drainage.accumulation, 'f64', 'runoff'), receiver = indexes(drainage.receiver, 'drainage receivers');
    need([mask, heights, accumulation, receiver].every(a => a.length === n) && mask.every(x => x >= -2 && x <= 2) && heights.every(x => x >= 0 && x <= 1) && accumulation.every(x => x >= 0) && receiver.every(i => Number.isInteger(i) && i >= -1 && i < n), 'Physical sample lengths or values are invalid.');
    need(mask.some(x => x > 0) && !(domain.outside?.length) && Array.isArray(drainage.lakes), 'City physical ground or standing water is invalid.');
    const coastal = mask.some(x => x <= 0)||anchors.some(a=>a.ref?.type==='coast'), lakeCells = new Set(drainage.lakes.flat());
    need(drainage.lakes.every(p => Array.isArray(p) && p.length && p.every(i => integer(i) && i < n && mask[i] > 0)) && lakeCells.size === drainage.lakes.flat().length, 'Invalid or overlapping physical lakes.');
    const land = layers.boundary.features.flatMap(f => polygons(f, W, H));
    const lakes = layers.water.features.filter(f => ['lake','salt-lake'].includes(f.kind)).flatMap(f => polygons(f, W, H).map(p => ({ ...p, id: f.id })));
    need(!lakeCells.size || lakes.length, 'Physical lake geometry is missing.');
    const standing = coastal || lakeCells.size ? { land, lakes } : null;
    if(standing){standingTopology(land);standingTopology(lakes);}
    if (standing) for (let i = 0; i < n; i++) {
      const [x,y] = sites[i].map((v,k)=>v*(k?H:W));
      need(land.some(p=>inPoly(x,y,p)) === (mask[i]>0), 'Physical land polygon contradicts its drainage sites.');
      need(lakes.some(p=>inPoly(x,y,p)) === lakeCells.has(i), 'Physical lake polygon contradicts its drainage sites.');
    }
    need(rivers.siteCount === n && Array.isArray(rivers.paths) && rivers.paths.length <= 128 && layers.rivers.features.length === rivers.paths.length, 'Accepted rivers need matching physical paths/features, including an honestly empty dry network.');
    need(['mouths','flow',...(held?['lineage']:[])].every(key=>Array.isArray(rivers[key])&&rivers[key].length===rivers.paths.length) && (held || rivers.lineage===undefined || Array.isArray(rivers.lineage)&&rivers.lineage.length===rivers.paths.length&&rivers.lineage.every(x=>x===null)), 'Accepted watercourse metadata does not match its paths.');
    const submerged = a => a.geometry?.shape==='line' && a.geometry.points.every(p=>lakes.some(l=>inPoly(p[0]*W,p[1]*H,l))) && a.geometry.points.slice(1).every((b,k)=>{const p=a.geometry.points[k],aa=[p[0]*W,p[1]*H],bb=[b[0]*W,b[1]*H];return !lakes.some(l=>[l.outer,...l.holes].some(r=>r.some((c,j)=>{const hit=GM.segInt(...aa,...bb,...c,...r[(j+1)%r.length]);return hit&&hit.t>1e-8&&hit.t<1-1e-8;})));});
    need(anchors.filter(a=>a.ref?.type==='river').every(a=>rivers.lineage.includes(a.ref.id)||submerged(a)), 'Accepted drainage omits an inherited watercourse; regenerate physical layers.');
    need(!anchors.some(a=>a.ref?.type==='lake' && a.geometry?.shape==='field' && a.geometry.samples.some(s=>s.value>0)) || lakeCells.size, 'Accepted City omitted inherited standing water.');
    need(anchors.filter(a=>a.ref?.type==='lake-body').every(a=>drainage.lineage?.includes(a.ref.id)), 'Accepted City omitted an inherited lake identity.');
    const principal = layers.rivers.features.findIndex(f => ['river-major', 'river'].includes(f.kind));
    const inland = principal < 0;
    if (inland) need(!anchors.some(a => a.ref?.type === 'river' && ['river-major', 'river'].includes(a.attributes?.class)&&!submerged(a)), 'Accepted physical drainage omits an inherited principal river; regenerate physical layers.');
    // Absence is never permission to discard a missing inherited channel.
    if (!rivers.paths.length) {
      need(!anchors.some(a => a.ref?.type === 'river'&&!submerged(a)), 'Dry founding cannot omit inherited water; regenerate physical layers or choose another City location.');
      need([rivers.mouths, ...(held?[rivers.lineage]:[])].every(a => Array.isArray(a) && a.length === 0), 'An empty river network has stale hydrology metadata.');
    }
    if (!inland) {
    need(principal === 0, 'The inherited principal river must lead the accepted physical network.');
    const feature = layers.rivers.features[0], path = rivers.paths[0];
    need(['river-major', 'river'].includes(feature.kind) && feature.geometry?.type === 'polyline' && Array.isArray(feature.geometry.points) && feature.geometry.points.length >= 2 && feature.geometry.points.every(point) && Array.isArray(path) && path.length >= 2 && path.every(i => integer(i) && i < n), 'Missing or invalid accepted river course.');
    need(!held || rivers.lineage?.[0] && anchors.some(a => a.ref?.id === rivers.lineage[0] && a.ref.type === 'river'), 'The river must continue an accepted Region river.');
    // Paths are directed drainage branches, trunk first. A tributary shares only
    // its final site with the established network: this excludes unrelated
    // outlets, diverging channels, cycles and islands without guessing geometry.
    }
    const owned = new Set(), meshEdges = new Set(), adjacent = Array.from({length:n},()=>new Set());
    for (const t of triangles) for (let k = 0; k < 3; k++) { const a = t[k], b = t[(k + 1) % 3]; meshEdges.add(Math.min(a,b)*n+Math.max(a,b)); adjacent[a].add(b); adjacent[b].add(a); }
    rivers.paths.forEach((p, j) => {
      const f = layers.rivers.features[j], points = f.geometry?.points;
      need(['river-major', 'river', 'stream'].includes(f.kind) && f.geometry?.type === 'polyline' && Array.isArray(points) && points.length >= 2 && points.every(point) && Array.isArray(p) && p.length >= 2 && p.every(i => integer(i) && i < n) && new Set(p).size === p.length, 'Invalid physical river branch ' + j + '.');
      need(p.slice(0, -1).every((i, k) => receiver[i] === p[k + 1] && meshEdges.has(Math.min(i, p[k + 1]) * n + Math.max(i, p[k + 1]))), 'River branch ' + j + ' does not follow adjacent accepted drainage receivers; regenerate physical layers.');
      const mouth = rivers.mouths?.[j], last = p[p.length - 1], lineage = rivers.lineage?.[j];
      const inlet = Math.hypot(points[0][0] - sites[p[0]][0], points[0][1] - sites[p[0]][1]) > 1e-8 ? 1 : 0;
      if(inlet){
        const anchor=anchors.find(a=>a.ref?.type==='river'&&a.ref.id===lineage),start=anchor?.geometry?.shape==='line'?anchor.geometry.points[0]:null;
        const distance=i=>((points[0][0]-sites[i][0])*W/H)**2+(points[0][1]-sites[i][1])**2;
        const fromLake=standing && [...lakeCells].some(i=>receiver[i]===p[0]&&GM.ptSeg(points[0][0]*W,points[0][1]*H,sites[i][0]*W,sites[i][1]*H,sites[p[0]][0]*W,sites[p[0]][1]*H).d<1e-5)&&lakes.some(l=>[l.outer,...l.holes].some(r=>GM.distPoly(points[0][0]*W,points[0][1]*H,r)<1e-5));
        need(fromLake || (held ? start&&Math.hypot(start[0]-points[0][0],start[1]-points[0][1])<1e-8 : Math.min(...points[0],1-points[0][0],1-points[0][1])<1e-8)&&sites.every((_,i)=>mask[i]<=0||distance(p[0])<=distance(i)+1e-12),'River branch '+j+' has an unverified inherited inlet.');
      }
      const standingMouth = standing && (mouth === 'sea' && mask[last] <= 0 || mouth === 'basin' && lakeCells.has(last));
      need(points.length >= p.length + inlet && points.length <= p.length + inlet + 1 && p.every((i, k) => standingMouth && k === p.length-1 || Math.hypot(points[k + inlet][0] - sites[i][0], points[k + inlet][1] - sites[i][1]) < 1e-8), 'River branch ' + j + ' geometry does not match its physical sites.');
      if (standingMouth) {
        const end = points[points.length-1].map((v,k)=>v*(k?H:W)), a = sites[p[p.length-2]].map((v,k)=>v*(k?H:W)), b = sites[last].map((v,k)=>v*(k?H:W));
        const rings = (mouth === 'sea' ? land : lakes).flatMap(p=>[p.outer,...p.holes]);
        need(GM.ptSeg(...end,...a,...b).d<1e-5 && rings.some(r=>GM.distPoly(...end,r)<1e-5), 'River outlet does not meet its real standing-water shoreline.');
      }
      // Packed maps omit derived cell/boundary arrays. Verify the actual frame
      // outlet lies in the terminal site's dual cell using its physical bisectors.
      const end = points[points.length-1], distance = i => ((end[0]-sites[i][0])*W/H)**2+(end[1]-sites[i][1])**2;
      const frameOutlet = Math.min(end[0],1-end[0],end[1],1-end[1]) < 1e-8 && [...adjacent[last]].every(i=>distance(last)<=distance(i)+1e-8);
      need(finite(rivers.flow?.[j]) && rivers.flow[j] > 0 && p.every((i, k) => !k || accumulation[i] + 1e-12 >= accumulation[p[k - 1]]), 'Invalid flow on river branch ' + j + '.');
      need(!lineage || anchors.some(a => a.ref?.type === 'river' && a.ref.id === lineage && a.attributes?.class === f.kind), 'River branch has missing or contradictory inherited identity.');
      if (held && f.kind !== 'stream') need(lineage, 'A City cannot invent a principal river.');
      need(p.slice(0, -1).every(i => !owned.has(i) && !lakeCells.has(i)) && (mouth === 'confluence' ? owned.has(last) : standingMouth || mouth === 'frame' && !owned.has(last) && receiver[last] < 0 && frameOutlet), 'River branch ' + j + ' has invalid outlet or confluence; channels must follow accepted drainage to the frame or established network.');
      if (!inland && j === 0) need(mouth === 'frame' || standingMouth, 'The inherited principal river must have a valid physical outlet.');
      for (const i of p) owned.add(i);
    });
    const centres = anchors.filter(a => a.ref?.type === 'city-centre');
    need(!held || centres.length === 1 && centres[0].geometry?.shape === 'point' && point(centres[0].geometry.point), 'Missing or ambiguous accepted city-centre.');
    const M = (held ? centres[0].geometry.point : localPoint).map((x, i) => x * (i ? H : W));
    const roads = anchors.filter(a => a.ref?.type === 'road').map(a => {
      need(typeof a.ref.id === 'string' && a.geometry?.shape === 'line' && Array.isArray(a.geometry.points) && a.geometry.points.length >= 2 && a.geometry.points.every(point) && ['primary', 'secondary', 'trail'].includes(a.attributes?.class) && (a.crossings === undefined || Array.isArray(a.crossings)), 'An inherited road lacks accepted geometry or class.');
      const points = a.geometry.points.map(([x, y]) => [x * W, y * H]);
      need(points.slice(1).every((p, k) => Math.hypot(p[0] - points[k][0], p[1] - points[k][1]) > .001), 'Degenerate inherited road: ' + a.ref.id);
      const entrances = (a.crossings || []).map(c => {
        need(point(c.point) && Math.min(c.point[0], 1 - c.point[0], c.point[1], 1 - c.point[1]) < 1e-5, 'Invalid road entrance.');
        const k = [0, points.length - 1].find(i => Math.hypot(points[i][0] - c.point[0] * W, points[i][1] - c.point[1] * H) < .05);
        need(k !== undefined, 'Road entrance does not coincide with an accepted road endpoint.');
        const p = points[k], q = points[k ? k - 1 : 1], length = Math.hypot(q[0]-p[0],q[1]-p[1]), entering = k === 0, sign = entering ? 1 : -1;
        const direction = [(q[0]-p[0])/length*sign,(q[1]-p[1])/length*sign];
        need(c.entering === undefined || c.entering === entering, 'Contradictory road entrance orientation.');
        need(c.direction === undefined || Array.isArray(c.direction) && c.direction.length === 2 && c.direction.every(finite) && Math.abs(Math.hypot(...c.direction)-1)<1e-5 && c.direction[0]*direction[0]+c.direction[1]*direction[1]>.999, 'Invalid or contradictory physical road direction.');
        return { point: p.slice(), direction: c.direction?.slice() || direction, entering };
      });
      // Region graph edges may end at an interior junction and carry no optional
      // crossing metadata. Geometry is authoritative; only actual frame endpoints
      // become external entrances. Preserve validated supplied directions verbatim.
      for (const k of [0, points.length - 1]) {
        const p = points[k], q = points[k ? k - 1 : 1];
        if (Math.min(p[0], W - p[0], p[1], H - p[1]) > .01 || Math.min(q[0],W-q[0],q[1],H-q[1]) <= .01 || entrances.some(e => Math.hypot(e.point[0] - p[0], e.point[1] - p[1]) < .05)) continue;
        const length = Math.hypot(q[0] - p[0], q[1] - p[1]), entering = k === 0;
        const sign = entering ? 1 : -1;
        entrances.push({ point: p.slice(), direction: [(q[0] - p[0]) / length * sign, (q[1] - p[1]) / length * sign], entering });
      }
      return { id: a.ref.id, class: a.attributes.class, points, entrances };
    });
    // Same physical river-width interpretation as Saga's riverWidthAt presentation helper.
    // Width is not stored as a polygon: it follows accepted runoff and the accepted link transform.
    const total = accumulation.reduce((s, a, i) => s + (receiver[i] < 0 || mask[receiver[i]] <= 0 ? a : 0), 0) || 1;
    const parentRunoff = anchors.find(a => a.ref?.type === 'river' && a.attributes?.runoff > 0)?.attributes.runoff;
    const widths = [.0011, .0017, .0025, .0035, .0047, .0062];
    const widthClass = (s) => [.1, .17, .26, .37, .5].filter(x => Math.sqrt(Math.max(0, s)) >= x).length;
    const widthAt = (i) => {
      const own = widths[widthClass(accumulation[i] / total)];
      const parent = tr ? widthClass(accumulation[i] * tr.childKm[0] * tr.childKm[1] / (tr.parentKm[0] * tr.parentKm[1]) / parentRunoff) : 0;
      return (parent ? Math.max(own, Math.min(.04, widths[parent] * tr.parentKm[1] / tr.childKm[1])) : own) * H;
    };
    const channels = rivers.paths.map((path, j) => {
      const points=layers.rivers.features[j].geometry.points,inlet=Math.hypot(points[0][0]-sites[path[0]][0],points[0][1]-sites[path[0]][1])>1e-8?1:0;
      const R = points.map(([x, y], k) => ({ x: x * W, y: y * H, hw: widthAt(path[Math.max(0,Math.min(k-inlet, path.length - 1))]) / 2 }));
      for (let k = 0; k < R.length; k++) {
        const a = R[Math.max(0, k - 1)], b = R[Math.min(R.length - 1, k + 1)], d = Math.hypot(b.x - a.x, b.y - a.y);
        need(d > 0, 'Degenerate river course.'); R[k].tx = (b.x - a.x) / d; R[k].ty = (b.y - a.y) / d;
      }
      return R;
    });
    const R = inland ? null : channels[0];
    // The validated directed drainage already proves its real frame outlet.
    // Its upstream source can legitimately lie inside this particular frame.
    // Never stretch that source to a border or drop an inherited watercourse.
    const exclusions = [], covers = [];
    for (const f of layers.terrain.features) {
      // Saga's accepted physical Ground.open contract: wetland, ice and sea
      // cliffs exclude development; other slopes restrict through costs, not a
      // second invented prohibition (maps-city-urban.ts, groundOf only).
      const type = ['delta', 'salt-marsh', 'marsh', 'swamp', 'bog'].includes(f.kind) ? 'marsh' : ['glacier', 'ice-field', 'sea-cliff'].includes(f.kind) ? 'steep' : null;
      const pp = polygons(f, W, H); if (type) for (const p of pp) exclusions.push({ type, ...p });
      // Accepted ground cover that a lane's terminal purpose may need: woods for timber, rock or high ground for
      // mines and quarries. Families follow Saga's terrain taxonomy (maps-v2-taxonomy.ts); nothing is invented.
      const cover = FOREST_KINDS.includes(f.kind) ? 'forest' : ROCK_KINDS.includes(f.kind) ? 'rock' : null;
      if (cover) for (const p of pp) covers.push({ type: cover, ...p });
    }
    return { layers, sites, triangles, heights, mask, accumulation, receiver, coastal, lakeCells, land, lakes, standing, rivers, principal, inland, M, roads, channels, R, exclusions, covers };
  };
  L.importSagaCity = function (doc, filename = '', options = {}) {
    const { v, recipe, held, settlement, W, H, tr, localPoint } = L.readSagaFrame(doc);
    need(settlement?.version === 1 && settlement.ruleset === 1 && typeof settlement.seed === 'string' && settlement.profile && finite(settlement.profile.areaKm2) && settlement.profile.areaKm2 > 0 && finite(settlement.statistics?.builtUpKm2) && settlement.statistics.builtUpKm2 > 0, 'An accepted City Profile with a built-up area is required.');
    const profile = structuredClone(settlement.profile), target = settlement.statistics.builtUpKm2;
    need(finite(settlement.statistics.population) && settlement.statistics.population > 0 && finite(settlement.statistics.density) && settlement.statistics.density >= 0, 'Missing accepted population or density statistics.');
    need(Array.isArray(settlement.statistics.districts) && settlement.statistics.districts.length > 0 && settlement.statistics.districts.length <= 12 && settlement.statistics.districts.every(d=>d && ['market','harbour','citadel','temple','civic','merchant','garrison','craft','residential','poor','suburb'].includes(d.role)), 'Invalid accepted statistical district roles.');
    const capability = L.cityCapabilities({ profile, extent: recipe.extent });
    need(!capability.issues.length, capability.issues.join(' '));
    for(const key of ['pattern','centres','walls','fortifications','age','regularity','growth','pressure','districtDensity','suburbs']){const issue=capability.optionIssue(key,profile[key]);need(!issue,issue);}
    need({market:['market'],waterfront:['harbour'],fortress:['citadel'],institutional:['temple','civic'],planned:['market']}[profile.pattern].includes(settlement.statistics.districts[0].role),'Accepted statistical core does not match the reviewed founding pattern. Review the profile statistics explicitly.');
    need(Math.abs(target - profile.areaKm2) < 0.0011 && target * 1e6 <= W * H, 'Profile and accepted statistics have inconsistent built-up areas.');
    need(finite(profile.population) && profile.population > 0 && finite(profile.density) && profile.density > 0 && ['organic', 'mixed', 'planned'].includes(profile.growth) && ['none', 'partial', 'full', 'multiple', 'enclosing'].includes(profile.walls), 'Unsupported City Profile structural parameters.');
    need(['young', 'established', 'old', 'ancient'].includes(profile.age), 'Set Settlement age to Young, Established, Old or Ancient.');
    need(['irregular', 'mixed', 'regular'].includes(profile.regularity), 'Set Street regularity to Irregular, Mixed or Regular.');
    need(['none','light','strong','citadel'].includes(profile.fortifications), 'Set Fortifications to None, Light, Strong or Citadel.');
    need(typeof doc.generator.seed === 'string' && doc.generator.seed.length > 0 && integer(v.salts?.urban ?? 0), 'Invalid map seed or urban salt.');
    const { layers, sites, triangles, heights, mask, accumulation, receiver, coastal, lakeCells, land, lakes, standing, rivers, principal, inland, M, roads, channels, R, exclusions, covers } = L.readSagaPhysical(doc, { v, held, W, H, tr, localPoint });
    const industries = settlement.statistics.industries ?? [];
    need(Array.isArray(industries) && industries.every(i => i && typeof i.id === 'string' && finite(i.workers) && i.workers >= 0), 'Invalid accepted industry statistics.');
    const farmlandKm2 = settlement.statistics.food?.farmlandKm2 ?? 0;
    need(finite(farmlandKm2) && farmlandKm2 >= 0, 'Invalid accepted farmland statistics.');
    const institutions = L.institutionDemand(settlement.statistics.requirements), warehouses = settlement.statistics.requirements?.commercial?.warehouses ?? Math.round(settlement.statistics.population / 3000);
    need(integer(warehouses), 'Invalid accepted warehouse requirement.');
    // Only urban *provenance* is consulted, never payload/features/municipal geometry.
    const urban = doc.layers.find(l => l.kind === 'urban');
    let urbanRevision = 'city-v2:1/no-applied-urban';
    if (urban) {
      let key; try { key = JSON.parse(urban.generatedWith?.key); } catch { fail('Cannot read the accepted urban revision.'); }
      need(typeof key?.[5]?.[0] === 'string' && key[3] === 'urban', 'Missing accepted urban revision.'); urbanRevision = key[5][0] === 'urban-lab-1' ? L.SAGA_RANDOM_REVISION : key[5][0];
    }
    if (options.urbanRevision !== undefined) urbanRevision = options.urbanRevision;
    const salt = v.salts.urban ?? 0;
    const urbanSeed = hash(JSON.stringify(['saga-city-lab-import-1', doc.generator.seed, salt, urbanRevision]));
    const patternIssue=L.cityCapabilities({profile,geography:{coast:coastal, lake:lakes.length>0, river:channels.length>0},standalone:!!recipe.local}).issues;
    need(!patternIssue.length,patternIssue.join(' '));
    return {
      info: { mode: 'saga', filename, mapId: doc.mapId, locationPath: doc.locationPath, revision: doc.revision, widthM: W, heightM: H, mapSeed: doc.generator.seed, urbanSalt: salt, urbanRevision, urbanSeed, profileSeed: settlement.seed, targetAreaHa: target * 100, transform: structuredClone(tr), physicalRevisions: Object.fromEntries(Object.entries(layers).map(([k, l]) => [k, l.revision])), recognized: ['accepted elevation mesh', standing ? 'physical coast/lake contours and drainage' : inland ? channels.length ? 'inland minor drainage; no principal river' : 'dry inland ground; no mapped water' : 'physical river course and runoff width', 'terrain exclusions', 'city-centre', roads.length + ' inherited roads', roads.reduce((s, r) => s + r.entrances.length, 0) + ' frame entrances'] },
      W, H, sites, triangles, heights, profile, target, R, M, roads, exclusions, covers, industries: industries.map(i => ({ id: i.id, workers: i.workers })), farmlandKm2, institutions, warehouses, roles:settlement.statistics.districts.map(d=>d.role),density:settlement.statistics.density,population:settlement.statistics.population, ...(channels.length > 1 || inland && channels.length ? { channels } : {}),
      ...(inland ? { founding: 'crossroads' } : {}), ...(standing ? { standing, drySites:mask.map((v,i)=>v>0&&!lakeCells.has(i)) } : {}),
      ...(held ? {} : { standalone: true }),
      riverMouth:!!R&&rivers.mouths[0]==='sea'&&Math.hypot(R.at(-1).x-M[0],R.at(-1).y-M[1])<Math.max(1000,Math.sqrt(target*1e6)),
      // A standalone City has no Region: its own accepted relief, already restated for its frame, is what it was founded on.
      relief: held ? (()=>{const g=held.anchors.find(a=>a.ref?.type==='elevation')?.geometry,l=held.anchors.find(a=>a.ref?.type==='land')?.geometry;const h=g?.shape==='field'?g.samples.filter((_,i)=>l?.shape!=='field'||l.samples[i]?.value>0).map(s=>s.value):[];return h.length && Math.max(...h)-Math.min(...h)>.12 ? {range:Math.max(...h)-Math.min(...h)} : null;})() : (()=>{let lo=Infinity,hi=-Infinity;heights.forEach((h,i)=>{if(mask[i]>0){lo=Math.min(lo,h);hi=Math.max(hi,h);}});return hi-lo>.12?{range:hi-lo}:null;})(),
    };
  };

  L.sagaConfig = function (input) {
    // Enclosing walls hold no suburbs: their growth reads Suburbs as None.
    const p = input.profile, suburbs = p.walls === 'enclosing' ? 'none' : p.suburbs, raster=L.cityRaster(input.W,input.H), cell=raster.cell, cellArea=cell*cell, targetCells = input.target * 1e6 / cellArea;
    const large=input.target>2 || Math.ceil(input.W/10)*Math.ceil(input.H/10)>500000;
    // Demand follows hectares, not a settlement-size preset. Established is the
    // accepted historical allocation; the other ages redistribute that same demand.
    const scale = Math.max(input.target < .2 ? .34 : .65, Math.min(1.4, Math.sqrt(input.target / .9)));
    const history = {
      young: { core: .14, ribbon: .86, infill: 0, grain: 1.12, lane: 1 },
      established: { core: .27, ribbon: .29, infill: .44, grain: 1, lane: 1 },
      old: { core: .38, ribbon: .18, infill: .44, grain: .9, lane: .9 },
      ancient: { core: .49, ribbon: .08, infill: .43, grain: .78, lane: .8 },
    }[p.age];
    // Street order of unsurveyed quarters: how strongly streets keep their quarter's axis, from Irregular (none, with
    // extra curvature and junction variety) to Regular. Growth surveys quarters on its own, so the two stay independent.
    const regularity = { irregular: 0, mixed: .45, regular: .85 }[p.regularity], irregularity = 1 - regularity / .85;
    // Surveyed quarters use the actual grown domain below, not an optional
    // rectangular addition. They spend the same demand as organic quarters.
    const budget = Math.max(1, targetCells / .92);
    // A strongly fortified walled town packs more of its demand inside its defences.
    const reinforced = ['strong', 'citadel'].includes(p.fortifications) && p.walls !== 'none' ? .04 : 0;
    const military = p.character === 'military' ? 1.25 : 1;
    const config = { ...L.PRESETS.city, W: input.W, H: input.H, cell, secondBridge: 0,
      b1: Math.round(budget * ((input.founding === 'crossroads' ? history.core : history.core - .04)+reinforced)), b1far: input.founding === 'crossroads' ? 0 : Math.round(budget * .04), b2: Math.round(budget * Math.max(.02, history.ribbon-reinforced)), b3: Math.round(budget * history.infill),
      planned: 0, walls: p.walls !== 'none',
      ringD: 470 * scale, ribbonFade: 700 * scale, centreScale: scale, squareScale: scale, nbScale: scale,
      maxSteps: Math.min(300000, Math.max(40000, Math.round(targetCells * 12))),
      historyGrain: history.grain, historyLane: history.lane, regularity, irregularity,
      recentExpansion: p.age === 'young',
      demandLane: input.target < .2 ? Math.max(.55, Math.sqrt(input.target / .3)) : 1,
      centreCount: p.centres === 'several' ? 3 : p.centres === 'two' ? 2 : 1,
      wallChoice: p.walls, fortification: p.fortifications, pattern: p.pattern,
      growth: p.growth, age: p.age, pressure: p.pressure, suburbs: suburbs, character: p.character,
      districtGrain: {open:1.42,moderate:1,dense:.72}[p.districtDensity],
      surveySpread: {irregular:.16,mixed:.08,regular:.025}[p.regularity],
      // The amplitude of the 330 m growth-cost noise: ragged accretion for irregular organic growth, compact for
      // regular planned growth. Terrain and the Profile, not this noise, should shape the footprint.
      growthNoise: .3 * (.3 + .7 * irregularity) * { organic: 1, mixed: .8, planned: .65 }[p.growth],
      // Pressure: how far later expansion reaches (distance decay of ribbons and infill) and how many new fringe
      // quarters a growing town opens. Suburbs: how strongly growth is held back from the periphery and the share
      // of detached roadside clusters that stays.
      pressureSpread: { declining: 3.2, stable: 1.6, growing: 1, booming: .55 }[p.pressure],
      infillReach: { declining: 1.4, stable: .6, growing: .2, booming: 0 }[p.pressure],
      fringeNuclei: large ? 0 : { declining: 0, stable: 0, growing: 1, booming: 2 }[p.pressure],
      suburbFringe: { none: 2.4, few: 1.4, extensive: .8 }[suburbs],
      offshootKeep: { none: 0, few: .1, extensive: .3 }[suburbs],
      // Fortifications on any town wall: tower spacing (metres; none without fortification), the open glacis kept
      // outside it, and the intramural lane grain. Stronger defences are denser.
      towerSpacing: { none: 0, light: 150, strong: 70, citadel: 60 }[p.fortifications] / military,
      glacis: { none: 0, light: 16, strong: 40, citadel: 44 }[p.fortifications] * military,
      intramural: { none: 1, light: .96, strong: .88, citadel: .88 }[p.fortifications],
      profileStructure: true,
      foundingClearance: p.walls!=='none'&&(p.centres!=='one'||p.walls!=='full'||p.fortifications==='citadel')?24:0,
    };
    if(large) {
      // Historic fabric stays fine; accumulated demand is later expansion and
      // infill, not a gigantic medieval core or wider lanes/blocks.
      const core=Math.min(history.core, (1.1+.28*Math.log2(Math.max(1,input.target/2)))*Math.sqrt(history.core/.27)/input.target);
      const later=history.core-core;
      const bridgeShare=input.founding==='crossroads'?0:Math.min(.015,.12/input.target),reinforcement=Math.min(reinforced,.32/input.target);
      config.b1=Math.round(budget*(core-bridgeShare+reinforcement));
      config.b1far=Math.round(budget*bridgeShare);
      config.b2=Math.round(budget*(history.ribbon+later*.25-reinforcement));
      config.b3=Math.round(budget*(history.infill+later*.75));
      config.nbScale=1; config.nbMin=Math.max(4,Math.round(2800/cellArea));
      config.centreScale=1; config.squareScale=1;
      config.ribbonFade=Math.sqrt(input.target*1e6)*.55;
      config.ringD=Math.sqrt(input.target*1e6/Math.PI)*.4;
      config.maxSteps=Math.ceil(input.target*100*50);
      // Storage capacity (maps-city.ts keeps at most 60,000 blocks and neighbourhoods): organic grain at District grain 1
      // gives about six blocks a hectare, so the grain is never finer than the store can hold. Moderate density fits up to
      // about 80 km² of demand; beyond it, or for Dense, the grain coarsens and the generation says so.
      const capacityGrain = Math.sqrt(6 * input.target * 100 / 50000);
      if (config.districtGrain < capacityGrain) { config.districtGrain = capacityGrain; config.grainForCapacity = true; }
      config.large={targetKm2:input.target,rasterCells:raster.cells,districtCentres:input.target>=8?Math.min(7,Math.ceil(Math.sqrt(input.target/2))):0,roles:input.roles,density:input.density,population:input.population};
    }
    // Pressure and Suburbs reallocate only later demand; historical allocation still follows Age and the area
    // calibration. A declining town consolidates its expansion into infill; a town without suburbs keeps its ribbon
    // demand within its built edge, and extensive suburbs draw some infill demand out along the ways. A young
    // settlement's one recent expansion is its ribbon growth: it has no infill episode to consolidate into, and its
    // core stays young, so Pressure and Suburbs shape it through the growth costs alone (growth.js).
    if (!config.recentExpansion) {
      const expansion = { declining: .3, stable: .6, growing: .85, booming: 1 }[p.pressure] * { none: .55, few: .85, extensive: 1 }[suburbs];
      const consolidated = Math.round(config.b2 * (1 - expansion));
      config.b2 -= consolidated; config.b3 += consolidated;
      if (suburbs === 'extensive') { const drawn = Math.round(config.b3 * .12); config.b3 -= drawn; config.b2 += drawn; }
    }
    // Walls: Enclosing. A wall is raised round each bank's whole development once the City has grown (growth.js), so
    // growth stays compact: no fringe quarter, kept offshoot or suburb (Suburbs is read as None) grows apart from it.
    if (p.walls === 'enclosing') Object.assign(config, { enclosing: true, fringeNuclei: 0 });
    // City core shape: a chosen outline for the principal core, or for the whole City inside Enclosing walls
    // (growth.js). Terrain exclusions (wetland, ice, sea cliffs) give way beneath it: `relaxTerrain` lifts them for
    // this generation's planning raster only, within the outline's reach of the accepted centre. Water never gives way.
    if (p.coreShape && p.coreShape !== 'automatic') {
      config.coreShape = p.coreShape;
      const shapedKm2 = p.walls === 'enclosing' ? input.target : input.target * (config.b1 / budget);
      config.relaxTerrain = { radius: Math.sqrt(shapedKm2 * 1e6 / Math.PI) * 1.6 + 150 };
    }
    // Arterials (skeleton.js): with three or more inherited roads ending at the City's point, two run through and the
    // rest join the City's own principal streets at its edge instead of all meeting in the market.
    config.arterials = true;
    // Adaptation (generate.js): a generation that could not be completed as asked is tried again with terrain
    // exclusions lifted under the City and along its inherited roads, and at the last level everywhere in the frame.
    // A road that exists is passable ground (owner direction): terrain exclusions never apply within 40 m of an
    // inherited road, at any level, so a Region road crossing wetland cannot make its City impossible or adapted.
    if (input.roads?.length && input.exclusions?.length) config.relaxTerrain = { ...config.relaxTerrain, roads: true, corridor: 10 };
    // That strip is the road's own (the cells it runs over and their neighbours), too narrow to hold a town: a City that
    // needs the wetland itself comes out cramped and is adapted (generate.js), where the corridor widens to 40 m.
    if (input.adapt?.relax) config.relaxTerrain = { ...input.adapt.relax };
    return config;
  };

  // Shared relief sampling: least-squares slopes of the accepted heights in Saga's
  // semantic units and barycentric resampling onto a planning raster `T` (W, H, c, nx,
  // ny, n, cx, cy, elev, slopeN). `fringe` extends only the outer mesh-hull edge by
  // interpolation; without it the frozen river replay uses the nearest sample.
  L.sampleSagaRelief = function (T, input, fringe) {
    const { W, H, c, nx, ny, n } = T;
    const pts = input.sites.map(([x, y]) => [x * W, y * H]), neighbours = pts.map(() => new Set());
    for (const t of input.triangles) for (let k = 0; k < 3; k++) { neighbours[t[k]].add(t[(k + 1) % 3]); neighbours[t[k]].add(t[(k + 2) % 3]); }
    // Least-squares gradient of accepted heights, in Saga's City semantic slope units.
    const slopes = pts.map((p, i) => {
      let xx = 0, xy = 0, yy = 0, xv = 0, yv = 0;
      for (const j of neighbours[i]) { if(input.drySites&&!input.drySites[j])continue; const dx = (pts[j][0] - p[0]) / H, dy = (pts[j][1] - p[1]) / H, dv = input.heights[j] - input.heights[i]; xx += dx * dx; xy += dx * dy; yy += dy * dy; xv += dx * dv; yv += dy * dv; }
      const det = xx * yy - xy * xy;
      return Math.abs(det) > 1e-18 ? Math.hypot((xv * yy - yv * xy) / det, (yv * xx - xv * xy) / det) * 180000 / H / 2.4 : 0;
    });
    // Barycentric resampling preserves the accepted physical positions and continuous relief.
    const filled = new Uint8Array(n);
    for (const ids of input.triangles) {
      const [a, b, d] = ids.map(i => pts[i]), den = (b[1] - d[1]) * (a[0] - d[0]) + (d[0] - b[0]) * (a[1] - d[1]);
      need(Math.abs(den) > 1e-12, 'Degenerate physical triangle.');
      const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], d[0]) / c)), x1 = Math.min(nx - 1, Math.floor(Math.max(a[0], b[0], d[0]) / c));
      const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], d[1]) / c)), y1 = Math.min(ny - 1, Math.floor(Math.max(a[1], b[1], d[1]) / c));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = y * nx + x, px = T.cx(i), py = T.cy(i);
        const u = ((b[1] - d[1]) * (px - d[0]) + (d[0] - b[0]) * (py - d[1])) / den, v = ((d[1] - a[1]) * (px - d[0]) + (a[0] - d[0]) * (py - d[1])) / den, w = 1 - u - v;
        if (Math.min(u, v, w) < -1e-8) continue;
        T.elev[i] = u * input.heights[ids[0]] + v * input.heights[ids[1]] + w * input.heights[ids[2]];
        T.slopeN[i] = u * slopes[ids[0]] + v * slopes[ids[1]] + w * slopes[ids[2]]; filled[i] = 1;
      }
    }
    // Dry draft meshes can have a wider hull fringe than the river reference.
    // Extend only the outer mesh-hull edges, interpolating their accepted values;
    // an interior mesh gap is never filled. Keep the river replay path exact.
    let hull = [];
    if (fringe && filled.some(v => !v)) {
      const edges = new Map();
      for (const ids of input.triangles) for (let k = 0; k < 3; k++) {
        const a = ids[k], b = ids[(k + 1) % 3], key = Math.min(a, b) * pts.length + Math.max(a, b);
        if (edges.has(key)) edges.delete(key); else edges.set(key, [a, b, ids[(k + 2) % 3]]);
      }
      const adjacent = new Map();
      for (const [a, b] of edges.values()) for (const [u, v] of [[a, b], [b, a]]) {
        if (!adjacent.has(u)) adjacent.set(u, []);
        adjacent.get(u).push(v);
      }
      need([...adjacent.values()].every(a => a.length === 2), 'Invalid physical mesh hull.');
      const seen = new Set();
      for (const start of adjacent.keys()) {
        if (seen.has(start)) continue;
        const ring = []; let previous = -1, at = start;
        do { seen.add(at); ring.push(at); const next = adjacent.get(at).find(v => v !== previous); previous = at; at = next; } while (at !== start && !seen.has(at));
        need(at === start, 'Open physical mesh hull.');
        if (!hull.length || Math.abs(GM.area(ring.map(i => pts[i]))) > Math.abs(GM.area(hull.map(i => pts[i])))) hull = ring;
      }
    }
    const hullPoints = hull.map(i => pts[i]);
    // Only a narrow mesh-hull fringe can be outside the triangulation; use its nearest sample.
    for (let i = 0; i < n; i++) if (!filled[i]) {
      if (fringe) {
        let closest = null;
        const x = T.cx(i), y = T.cy(i);
        need(!GM.pip(x, y, hullPoints), 'Accepted physical mesh has an interior gap; regenerate physical layers.');
        for (let k = 0; k < hull.length; k++) {
          const a = hull[k], b = hull[(k + 1) % hull.length], A = pts[a], B = pts[b];
          const hit = GM.ptSeg(x, y, ...A, ...B);
          if (!closest || hit.d < closest.d) closest = { ...hit, a, b };
        }
        need(closest && closest.d <= Math.max(50, 2 * Math.sqrt(W * H / pts.length)), 'Accepted physical mesh does not cover the frame; regenerate physical layers at finer detail.');
        const { a, b, t } = closest;
        T.elev[i] = input.heights[a] + (input.heights[b] - input.heights[a]) * t;
        T.slopeN[i] = slopes[a] + (slopes[b] - slopes[a]) * t;
        continue;
      }
      let best = -1, dist = Infinity;
      for (let k = 0; k < pts.length; k++) { const d = Math.hypot(pts[k][0] - T.cx(i), pts[k][1] - T.cy(i)); if (d < dist) { dist = d; best = k; } }
      need(dist <= 50, 'Accepted physical mesh does not cover the frame.'); T.elev[i] = input.heights[best]; T.slopeN[i] = slopes[best];
    }
  };
  // Cities beside rivers. A linked City's place, and the point where a Region road enters its frame, can lie on the Region's
  // river: the Region draws both on ground far coarser than this. Neither ever moves. In this generation's own copy of the
  // input the City is laid out from the nearest bank point that has room for a market square (`M`; `place` keeps the
  // Region's point), on a bank with ground for the City where there is one. Roads that end at the place end at that point,
  // a road that enters on the river keeps its entrance and comes ashore over a short bridge (`landings`), and its other
  // points in the river go to the bank beside them. Null where nothing lies on a river, or no bank has room.
  L.sagaRiverside = function (T, input, cfg) {
    const channels = input.channels || [input.R], M = input.M;
    // Water of a channel: a place or entrance on the sea or a lake is not answered here.
    const river = p => { const i = T.idx(...p); return i >= 0 && T.water[i] === 1 && channels.some(R => R.slice(1).some((b, k) => GM.ptSeg(...p, R[k].x, R[k].y, b.x, b.y).d <= Math.max(R[k].hw, b.hw) + T.c * 1.5)); };
    const edge = p => Math.min(p[0], p[1], T.W - p[0], T.H - p[1]);
    const afloat = !input.standing && !T.relief && river(M), entering = !cfg.large && input.roads.some(r => r.entrances.some(e => river(e.point)));
    if (!afloat && !entering) return null;
    // The nearest buildable cell with `radius` clear around it, on a bank `fits` accepts.
    const nearest = (p, radius, margin, fits) => {
      let best = -1, near = Infinity;
      for (let i = 0; i < T.n; i++) {
        const x = T.cx(i), y = T.cy(i), d = Math.hypot(x - p[0], y - p[1]);
        if (d >= near || !T.canDev(i) || !T.bank[i] || edge([x, y]) < margin || !fits(T.bank[i])) continue;
        let clear = true;
        for (let v = -radius; v <= radius && clear; v += 5) for (let u = -radius; u <= radius; u += 5) {
          if (Math.hypot(u, v) > radius) continue;
          const j = T.idx(x + u, y + v); if (!T.canDev(j) || T.bank[j] !== T.bank[i]) { clear = false; break; }
        }
        if (clear) { best = i; near = d; }
      }
      return best < 0 ? null : { point: [T.cx(best), T.cy(best)], distance: near, bank: T.bank[best] };
    };
    let home = afloat ? null : { point: M, bank: T.bank[T.idx(...M)] };
    if (afloat) {
      // Room for the square the City asks for, else for the smallest one it can be founded on.
      const ground = Math.min(input.target * 1e6 * .5, 2e6);
      for (const fits of [b => T.bankArea[b] >= ground, () => true]) for (const scale of [cfg.squareScale, .39]) home = home || nearest(M, Math.ceil(60 * scale + (cfg.foundingClearance || 0)) + T.c, 0, fits);
      if (!home) return null;
    }
    // The City's own bank unless the other one is much nearer: a road then needs no second bridge.
    const ashore = (p, margin) => { const any = nearest(p, T.c, margin, () => true), own = nearest(p, T.c, margin, b => b === home.bank); return own && own.distance <= any.distance * 3 + 80 ? own.point : any?.point; };
    const roads = input.roads.map(road => {
      const landings = [], points = [];
      const add = p => { const last = points[points.length - 1]; if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > .5) points.push(p); };
      road.points.forEach((p, k) => {
        if (Math.hypot(p[0] - M[0], p[1] - M[1]) < .05) { add(home.point.slice()); return; }
        if (!river(p)) { add(p); return; }
        const entrance = road.entrances.some(e => Math.hypot(e.point[0] - p[0], e.point[1] - p[1]) < .05), bank = ashore(p, entrance ? 30 : 0);
        if (!bank || T.dryStandingSegment && !T.dryStandingSegment(...p, ...bank)) { add(p); return; }
        if (!entrance) { add(bank); return; }
        landings.push({ a: p, b: bank });
        for (const q of k ? [bank, p] : [p, bank]) add(q);
      });
      return points.length < 2 ? road : { ...road, points, ...(landings.length ? { landings } : {}) };
    });
    return { ...input, ...(afloat ? { M: home.point, place: M } : {}), roads, riverside: true };
  };
  // Every calibration pass builds the same ground, so what was found for an input is kept with it.
  const riverside = new WeakMap();
  L.buildSagaTerrain = function (input, cfg) {
    input = riverside.get(input) || input;
    const { W, H } = input, c = cfg.cell, nx = Math.ceil(W / c), ny = Math.ceil(H / c), n = nx * ny;
    const T = { W, H, c, nx, ny, n, imported: input, river: input.R ? { pts: input.R.map(p => ({ ...p })) } : null, hills: [] };
    for (const key of ['water', 'marsh', 'steep']) T[key] = new Uint8Array(n);
    for (const key of ['slopeN', 'elev', 'hv', 'riverDist']) T[key] = new Float32Array(n);
    T.riverDist.fill(1e9); T.riverIdx = cfg.large ? new Int32Array(n) : new Int16Array(n); T.bank = cfg.large ? new Int32Array(n) : new Int16Array(n);
    if (!input.R) { T.riverDist.fill(Infinity); T.riverIdx.fill(-1); }
    T.idx = (x, y) => x < 0 || y < 0 || x > W || y > H ? -1 : Math.min(ny - 1, Math.floor(y / c)) * nx + Math.min(nx - 1, Math.floor(x / c));
    T.cx = i => Math.min(W, ((i % nx) + .5) * c); T.cy = i => Math.min(H, (Math.floor(i / nx) + .5) * c);
    T.canDev = i => i >= 0 && i < n && !T.water[i] && !T.marsh[i] && !T.steep[i];
    // Accepted cover at a point ('forest', 'rock' or ''), read from its stored polygons; queried only at lane ends.
    const covers = (input.covers || []).map(p => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of p.outer) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return { ...p, box: [x0, y0, x1, y1] }; });
    T.coverAt = (x, y) => { for (const type of ['rock', 'forest']) for (const p of covers) if (p.type === type && x >= p.box[0] && x <= p.box[2] && y >= p.box[1] && y <= p.box[3] && inPoly(x, y, p)) return type; return ''; };
    // A standalone City's ground replays no accepted linked reference, so its hull fringe is extended as a dry frame's is.
    L.sampleSagaRelief(T, input, !input.R || cfg.large || input.standing || input.relief || input.standalone);
    T.hv.set(T.elev);
    const R = T.river?.pts, channels = input.channels || (R ? [R] : []);
    if (input.channels || cfg.large && channels.length) {
      T.riverDirections = channels.flatMap(r => r.slice(0, -1));
      T.channels = channels;
      if(cfg.large)T.vectorWater=true;
      // Continuous channel test for vector geometry. The raster is deliberately
      // conservative, but must not be the sole proof for a thin tributary.
      const segments = channels.flatMap(r => r.slice(1).map((b, k) => ({ a: r[k], b, hw: Math.max(r[k].hw, b.hw) })));
      const index=new Map(),bucket=200;
      const query=(ax,ay,bx,by)=>{const found=new Set();for(let y=Math.floor(Math.min(ay,by)/bucket);y<=Math.floor(Math.max(ay,by)/bucket);y++)for(let x=Math.floor(Math.min(ax,bx)/bucket);x<=Math.floor(Math.max(ax,bx)/bucket);x++)for(const k of index.get(x+','+y)||[])found.add(k);return [...found].sort((a,b)=>a-b).map(k=>segments[k]);};
      if(cfg.large)segments.forEach(({a,b,hw},k)=>{for(let y=Math.floor((Math.min(a.y,b.y)-hw)/bucket);y<=Math.floor((Math.max(a.y,b.y)+hw)/bucket);y++)for(let x=Math.floor((Math.min(a.x,b.x)-hw)/bucket);x<=Math.floor((Math.max(a.x,b.x)+hw)/bucket);x++){const key=x+','+y;if(!index.has(key))index.set(key,[]);index.get(key).push(k);}});
      T.drySegment = (ax,ay,bx,by) => (cfg.large?query(ax,ay,bx,by):segments).every(s=>channelClear(ax,ay,bx,by,s));
    }
    if(cfg.large) {
      // Only distances within 440 m influence this pipeline. Visit each physical
      // segment's bounded influence box instead of frame × channel samples.
      T.riverDist.fill(channels.length?999:Infinity);T.riverIdx.fill(-1);
      let segment=0;
      for(const r of channels)for(let k=0;k+1<r.length;k++,segment++) {
        const a=r[k],b=r[k+1],reach=440+Math.max(a.hw,b.hw);
        for(let y=Math.max(0,Math.floor((Math.min(a.y,b.y)-reach)/c));y<=Math.min(ny-1,Math.floor((Math.max(a.y,b.y)+reach)/c));y++)for(let x=Math.max(0,Math.floor((Math.min(a.x,b.x)-reach)/c));x<=Math.min(nx-1,Math.floor((Math.max(a.x,b.x)+reach)/c));x++) {
          const i=y*nx+x,hit=GM.ptSeg(T.cx(i),T.cy(i),a.x,a.y,b.x,b.y),d=hit.d-(a.hw+(b.hw-a.hw)*hit.t);
          if(d<T.riverDist[i]){T.riverDist[i]=d;T.riverIdx[i]=segment;}
        }
      }
      for(let i=0;i<n;i++)T.water[i]=T.riverDist[i]<=c/Math.sqrt(2)?1:0;
    } else for (let i = 0; i < n; i++) {
      const x = T.cx(i), y = T.cy(i); let best = Infinity;
      let segment = 0;
      for (const channel of channels) for (let k = 0; k + 1 < channel.length; k++, segment++) {
        const a = channel[k], b = channel[k + 1], hit = GM.ptSeg(x, y, a.x, a.y, b.x, b.y);
        const d = hit.d - (a.hw + (b.hw - a.hw) * hit.t);
        if (d < best) { best = d; T.riverIdx[i] = input.channels ? segment : k; }
      }
      // Narrow streams can run between raster centres. Reserve cells whose
      // circumscribed disk touches water; retain exact physical channel widths.
      T.riverDist[i] = best; T.water[i] = best <= (input.channels || input.clear ? c / Math.sqrt(2) : 0) ? 1 : 0;
    }
    // Relaxed terrain (`cfg.relaxTerrain`): exclusions are not applied within `radius` of the accepted centre, within
    // 40 m of an inherited road (`roads`) or anywhere (`all`). The accepted terrain layer and the parent map are only
    // read; the relaxation lives in this raster and is counted in `T.relaxedCells`.
    const relax = cfg.relaxTerrain, beside = relax?.roads && input.roads.length ? new Uint8Array(n) : null;
    if (beside) { const r = Math.ceil((relax.corridor || 40) / c); for (const road of input.roads) for (let k = 0; k + 1 < road.points.length; k++) {
      const a = road.points[k], b = road.points[k + 1], steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / c));
      for (let s = 0; s <= steps; s++) { const px = Math.floor((a[0] + (b[0] - a[0]) * s / steps) / c), py = Math.floor((a[1] + (b[1] - a[1]) * s / steps) / c);
        for (let y = Math.max(0, py - r); y <= Math.min(ny - 1, py + r); y++) for (let x = Math.max(0, px - r); x <= Math.min(nx - 1, px + r); x++) beside[y * nx + x] = 1; } } }
    const relaxed = relax ? i => relax.all || beside?.[i] === 1 || relax.radius > 0 && Math.hypot(T.cx(i) - input.M[0], T.cy(i) - input.M[1]) <= relax.radius : null;
    T.relaxedCells = 0;
    for (const p of input.exclusions) {
      const xs = p.outer.map(q => q[0]), ys = p.outer.map(q => q[1]);
      for (let y = Math.max(0, Math.floor(Math.min(...ys) / c)); y <= Math.min(ny - 1, Math.floor(Math.max(...ys) / c)); y++) for (let x = Math.max(0, Math.floor(Math.min(...xs) / c)); x <= Math.min(nx - 1, Math.floor(Math.max(...xs) / c)); x++) {
        const i = y * nx + x; if (!inPoly(T.cx(i), T.cy(i), p)) continue;
        if (relaxed && relaxed(i)) T.relaxedCells++; else T[p.type][i] = 1;
      }
    }
    if (input.standing || input.relief) L.sagaGeography(T, input, cfg);
    let label = 0;
    // Bank identity uses the actual channel, not the conservative planning
    // clearance. Inflating a tight meander can otherwise invent raster islands.
    const bankWater = i => input.standing ? !T.canDev(i) : !R ? !T.canDev(i) : T.channels ? T.riverDist[i] <= 0 : T.water[i];
    T.bankArea=[];
    for (let s = 0; s < n; s++) if (!bankWater(s) && !T.bank[s]) {
      const queue = [s]; T.bank[s] = ++label;
      for (let h = 0; h < queue.length; h++) { const q = queue[h], x = q % nx, y = Math.floor(q / nx); for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy, j = yy * nx + xx; if (xx >= 0 && xx < nx && yy >= 0 && yy < ny && !bankWater(j) && !T.bank[j]) { T.bank[j] = label; queue.push(j); } } }
      if(T.bankArea)T.bankArea[label]=queue.length*c*c;
    }
    // Connected-land labels guide actual routing/founding, not frame admission.
    // A partial river can leave one connected bank; narrow meanders may create
    // small unserved components on a planning raster. Neither invalidates all
    // the usable ground. Origins/bridges and final access checks remain strict.
    // A standalone City on its river is founded again on its own ground instead (maps-city-v2.ts).
    if (input.R && !input.standalone && !input.riverside) {
      const next = L.sagaRiverside(T, input, cfg);
      if (next) { riverside.set(input, next); return L.buildSagaTerrain(next, cfg); }
    }
    if (input.R && !input.standing && !T.relief) need(!T.water[T.idx(...input.M)], 'The accepted city-centre is on water.' + (input.standalone ? '' : ' Neither bank of the river has room for its market square.'));
    return T;
  };

  // Physical polygon authority: scanline membership and indexed continuous
  // clearance. Standing water is never represented as a channel or a bridge.
  L.sagaGeography = function (T, input, cfg) {
    const GM=L.geom, {c,n,nx,ny}=T;
    const indexed = areas => {
      const rows=new Map(), segments=[];
      for(const p of areas)for(const ring of [p.outer,...p.holes])for(let k=0;k<ring.length;k++) {
        const a=ring[k],b=ring[(k+1)%ring.length],i=segments.length;segments.push({a,b,water:p.id||'sea'});
        for(let y=Math.floor(Math.min(a[1],b[1])/c);y<=Math.floor(Math.max(a[1],b[1])/c);y++){if(!rows.has(y))rows.set(y,[]);rows.get(y).push(i);}
      }
      const cuts=y=>(rows.get(Math.floor(y/c))||[]).flatMap(k=>{const {a,b}=segments[k];return (a[1]>y)!==(b[1]>y)?[a[0]+(b[0]-a[0])*(y-a[1])/(b[1]-a[1])]:[];}).sort((a,b)=>a-b);
      const at=(x,y)=>cuts(y).filter(v=>v>x).length%2===1;
      const raster=new Uint8Array(n);
      // The final adaptive cell may extend past a non-multiple frame edge.
      // Read its covered ground inside the frame, never the padded cell centre.
      for(let y=0;y<ny;y++){const xx=cuts(Math.min(T.H-1e-6,T.cy(y*nx)));for(let k=0;k+1<xx.length;k+=2)for(let x=Math.max(0,Math.ceil(xx[k]/c-.5));x<nx&&Math.min(T.W-1e-6,T.cx(y*nx+x))<xx[k+1];x++)raster[y*nx+x]=1;}
      return {at,raster,segments};
    };
    if(input.standing) {
      const land=indexed(input.standing.land),lake=indexed(input.standing.lakes),channelsDry=T.drySegment;
      const wet=(x,y)=>!land.at(x,y)||lake.at(x,y);
      T.wetPoint=wet;T.landAreas=input.standing.land;
      const normalised=p=>({outer:p.outer.map(([x,y])=>[x/T.W,y/T.H]),holes:p.holes.map(h=>h.map(([x,y])=>[x/T.W,y/T.H]))});
      const holdings=GM.clipAreas(input.standing.land.map(normalised),false,input.standing.lakes.map(normalised)).map(p=>({outer:p.outer.map(([x,y])=>[x*T.W,y*T.H]),holes:p.holes.map(h=>h.map(([x,y])=>[x*T.W,y*T.H]))}));
      standingTopology(holdings);
      const shore=[...land.segments,...lake.segments].filter(({a,b})=>!(a[0]===b[0]&&(a[0]===0||a[0]===T.W)||a[1]===b[1]&&(a[1]===0||a[1]===T.H)));
      const buckets=new Map(),size=100;
      shore.forEach((s,k)=>{for(let y=Math.floor(Math.min(s.a[1],s.b[1])/size);y<=Math.floor(Math.max(s.a[1],s.b[1])/size);y++)for(let x=Math.floor(Math.min(s.a[0],s.b[0])/size);x<=Math.floor(Math.max(s.a[0],s.b[0])/size);x++){const key=x+','+y;if(!buckets.has(key))buckets.set(key,[]);buckets.get(key).push(k);}});
      const query=(ax,ay,bx,by)=>{const found=new Set();for(let y=Math.floor(Math.min(ay,by)/size);y<=Math.floor(Math.max(ay,by)/size);y++)for(let x=Math.floor(Math.min(ax,bx)/size);x<=Math.floor(Math.max(ax,bx)/size);x++)for(const k of buckets.get(x+','+y)||[])found.add(k);return [...found].map(k=>shore[k]);};
      T.dryStandingSegment=(ax,ay,bx,by)=>!wet(ax,ay)&&!wet(bx,by)&&!query(ax,ay,bx,by).some(({a,b})=>GM.segInt(ax,ay,bx,by,...a,...b));
      T.drySegment=(ax,ay,bx,by)=>!wet(ax,ay)&&!wet(bx,by)&&(!channelsDry||channelsDry(ax,ay,bx,by))&&!query(ax,ay,bx,by).some(({a,b})=>GM.segInt(ax,ay,bx,by,...a,...b));
      T.validPier=(a,b)=>!wet(...a)&&wet(...b)&&(!channelsDry||channelsDry(...a,...b))&&query(...a,...b).filter(s=>GM.segInt(...a,...b,...s.a,...s.b)).length===1;
      T.shoreDist=new Float32Array(n).fill(999);T.shoreIdx=new Int32Array(n).fill(-1);
      T.shore=shore.map(({a,b,water})=>{const l=Math.hypot(b[0]-a[0],b[1]-a[1]),tx=(b[0]-a[0])/l,ty=(b[1]-a[1])/l,mx=(a[0]+b[0])/2,my=(a[1]+b[1])/2,side=wet(mx-ty*2,my+tx*2)?-1:1;return {a,b,water,tx,ty,normal:[-ty*side,tx*side]};});
      T.riverDirections=T.riverDirections || (T.river?.pts.slice(0,-1)||[]);
      const offset=T.riverDirections.length;T.riverDirections.push(...T.shore.map(s=>({x:s.a[0],y:s.a[1],tx:s.tx,ty:s.ty,hw:0})));
      T.shore.forEach((s,k)=>{const {a,b}=s,reach=440;
        for(let y=Math.max(0,Math.floor((Math.min(a[1],b[1])-reach)/c));y<=Math.min(ny-1,Math.floor((Math.max(a[1],b[1])+reach)/c));y++)for(let x=Math.max(0,Math.floor((Math.min(a[0],b[0])-reach)/c));x<=Math.min(nx-1,Math.floor((Math.max(a[0],b[0])+reach)/c));x++){
          const i=y*nx+x,d=GM.ptSeg(T.cx(i),T.cy(i),...a,...b).d;if(d<T.shoreDist[i]){T.shoreDist[i]=d;T.shoreIdx[i]=k;}if(d<T.riverDist[i]){T.riverDist[i]=d;T.riverIdx[i]=offset+k;}
        }
      });
      // Physical land-component identity remains separate from river-bank labels.
      T.landComponent=new Int16Array(n).fill(-1);
      holdings.forEach((p,k)=>{const raster=indexed([p]).raster;for(let i=0;i<n;i++)if(raster[i]&&!lake.raster[i])T.landComponent[i]=k;});
      for(let i=0;i<n;i++)if(!land.raster[i]||lake.raster[i]||T.shoreDist[i]<=c/Math.sqrt(2))T.water[i]=1;
      T.quayContours=GM.contourLoops(nx,ny,(x,y)=>{const i=y*nx+x;return land.raster[i]&&!lake.raster[i]?T.shoreDist[i]:-100;},38,c).map(r=>{const line=GM.simplifyClosed(r,5);return line.flatMap((a,k)=>{const b=line[(k+1)%line.length],steps=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/25));return Array.from({length:steps},(_,j)=>[a[0]+(b[0]-a[0])*j/steps,a[1]+(b[1]-a[1])*j/steps]);});});
      T.vectorWater=true;
    }
    if(input.relief) {
      const i=T.idx(...input.M),h=T.elev[i],radius=Math.min(1500,Math.sqrt(input.target*1e6/Math.PI)*2.5,.9*Math.min(...input.M,T.W-input.M[0],T.H-input.M[1])),samples=[];
      for(let k=0;k<16;k++){const j=T.idx(input.M[0]+Math.cos(k*Math.PI/8)*radius,input.M[1]+Math.sin(k*Math.PI/8)*radius);samples.push(j>=0?T.elev[j]-h:NaN);}
      const valid=samples.filter(Number.isFinite),prominence=-valid.reduce((s,v)=>s+v,0)/Math.max(1,valid.length);
      // Substantial parent relief alone is insufficient. High founding needs
      // actual altitude and prominence; a valley needs a low escape corridor
      // between two higher flanks. Ordinary river slopes keep their old path.
      if(valid.length>=12&&h>=.5&&prominence>.02)T.relief={kind:'elevated',height:h,range:input.relief.range};
      else if(valid.length>=12&&prominence<-.02) {
        const corridors=samples.map((v,k)=>({k,v,left:samples[(k+13)%16],right:samples[(k+3)%16]})).filter(p=>p.v<.02&&p.left>.025&&p.right>.025&&Math.min(p.left,p.right)-p.v>.02).sort((a,b)=>a.v-b.v||a.k-b.k);
        if(corridors.length)T.relief={kind:'valley',height:h,range:input.relief.range,axis:[Math.cos(corridors[0].k*Math.PI/8),Math.sin(corridors[0].k*Math.PI/8)]};
      }
    }
  };

  // Dry market founding stays near the real City point. Stable nearest-site
    // order resolves ties; orientation follows inherited hierarchy, including
    // Trail-only access. No new Region entrances or roads are invented.
  L.sagaMarketAnchor = function (T, cfg) {
    if(T.shore || T.relief || cfg.pattern === 'waterfront')return L.sagaGeographicalAnchor(T,cfg);
    const input = T.imported, candidates = [];
    for (let dy = -120; dy <= 120; dy += 10) for (let dx = -120; dx <= 120; dx += 10) {
      const distance = Math.hypot(dx, dy);
      if (distance <= 120) candidates.push({ M: [input.M[0] + dx, input.M[1] + dy], distance });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    for (let scale = cfg.squareScale; scale >= .34; scale -= .05) for (const candidate of candidates) {
      const { M } = candidate, component = T.bank[T.idx(...M)], radius = Math.ceil(60 * scale + (cfg.foundingClearance||0));
      if (!component) continue;
      let valid = true;
      for (let dy = -radius; dy <= radius && valid; dy += 5) for (let dx = -radius; dx <= radius; dx += 5) {
        if (Math.hypot(dx, dy) > radius) continue;
        const i = T.idx(M[0] + dx, M[1] + dy);
        if (!T.canDev(i) || T.bank[i] !== component) { valid = false; break; }
      }
      if (!valid) continue;
      let closest = null;
      const preferred = input.roads.some(r => r.class !== 'trail') ? input.roads.filter(r => r.class !== 'trail') : input.roads;
      for (const road of preferred) for (let k = 1; k < road.points.length; k++) {
        const a = road.points[k - 1], b = road.points[k], hit = GM.ptSeg(...M, ...a, ...b), length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length > 0 && (!closest || hit.d < closest.distance)) closest = { distance: hit.d, axis: [(b[0] - a[0]) / length, (b[1] - a[1]) / length] };
      }
      return { M, nrm: closest?.axis || [1, 0], squareScale: scale, component };
    }
    fail('No buildable market-square site within 120 m of the accepted City location.');
  };

  L.sagaHarbourShelter = function(T,p,s) {
    const hit=GM.ptSeg(...p,...s.a,...s.b),q=[hit.x-s.normal[0]*20,hit.y-s.normal[1]*20],sides=[0,0];
    if(!T.wetPoint(...q))return 0;
    // Read shelter from water, not from the dry founding candidate. Otherwise
    // an ordinary straight coast appears sheltered by the candidate's own land.
    for(const a of [-1.2,-.7,.7,1.2])for(const d of [150,300,500]) {
      const angle=Math.atan2(-s.normal[1],-s.normal[0])+a,x=q[0]+Math.cos(angle)*d,y=q[1]+Math.sin(angle)*d;
      if(T.idx(x,y)>=0&&!T.wetPoint(x,y))sides[a<0?0:1]++;
    }
    return Math.min(...sides)*2;
  };

  L.sagaGeographicalAnchor = function(T,cfg,landId,origin=T.imported.M) {
    const input=T.imported,radius=Math.min(2000,Math.max(160,Math.sqrt(input.target*1e6/Math.PI)*.8)),step=Math.max(20,radius/28),candidates=[];
    for(let dy=-radius;dy<=radius;dy+=step)for(let dx=-radius;dx<=radius;dx+=step) {
      const p=[origin[0]+dx,origin[1]+dy],i=T.idx(...p);if(!T.canDev(i)||landId!==undefined&&T.landComponent[i]!==landId)continue;
      const distance=Math.hypot(dx,dy),s=T.shore?.[T.shoreIdx[i]],shore=T.shoreDist?.[i]??Infinity;
      const shelter=s?L.sagaHarbourShelter(T,p,s):0;
      const waterfront=cfg.pattern==='waterfront' ? Math.abs(T.riverDist[i]-85)*1.2-shelter*12 : T.shore ? Math.abs(shore-85)*.65-shelter*9 : 0;
      const terrain=T.relief ? (T.relief.kind==='elevated'?-1:1)*(T.elev[i]-T.relief.height)*(cfg.pattern==='fortress'?6000:3500)+T.slopeN[i]*12 : 0;
      const need=Math.min(input.target*1e6*.5,2e6),capacity=T.bankArea?.[T.bank[i]]??need,shortfall=Math.max(0,1-capacity/need)*2000;
      candidates.push({M:p,i,distance,score:distance*.35+waterfront+terrain+shortfall,shelter});
    }
    candidates.sort((a,b)=>a.score-b.score||a.i-b.i);
    for(let scale=cfg.squareScale;scale>=.34;scale-=.05)for(const at of candidates) {
      const {M,i}=at,component=T.bank[i],clearance=Math.ceil(60*scale+(cfg.foundingClearance||0));let valid=true;
      for(let y=-clearance;y<=clearance&&valid;y+=5)for(let x=-clearance;x<=clearance;x+=5)if(Math.hypot(x,y)<=clearance){const j=T.idx(M[0]+x,M[1]+y);if(!T.canDev(j)||T.bank[j]!==component){valid=false;break;}}
      if(!valid)continue;
      const s=T.shore?.[T.shoreIdx[i]];
      const channel=cfg.pattern==='waterfront'&&(T.riverDirections||T.river?.pts)?.[T.riverIdx[i]];
      let axis=s?[s.tx,s.ty]:channel?[channel.tx,channel.ty]:[1,0];
      if(T.relief) {
        // Local contour tangent directs hill access and valley-axis streets.
        const step=Math.max(30,T.c*2),h=(x,y)=>{const j=T.idx(x,y);return j>=0?T.elev[j]:T.elev[i];},gx=h(M[0]+step,M[1])-h(M[0]-step,M[1]),gy=h(M[0],M[1]+step)-h(M[0],M[1]-step),l=Math.hypot(gx,gy);
        if(T.relief.axis)axis=T.relief.axis;else if(l>.00001)axis=[-gy/l,gx/l];
      }
      const waters=s?[...new Set(T.shore.filter(t=>GM.ptSeg(...M,...t.a,...t.b).d<Math.max(180,Math.min(700,radius))).map(t=>t.water==='sea'?'coastal':'lakeside'))]:[];
      const influences=[...waters,...(s&&at.shelter>=2?['harbour']:[]),...(input.riverMouth?['river-mouth']:[]),...(T.relief?[T.relief.kind]:[])];
      return {M,nrm:axis,squareScale:scale,component,influences:influences.length?influences:['inland']};
    }
    fail('No buildable geographical founding site near the accepted City location.');
  };

  // One shared graph; up to two nearby separate land holdings may develop their
  // own access nuclei. Tiny rocks and raster bank fragments never qualify.
  L.sagaIslandAnchors = function(T,cfg,home) {
    if(!T.landComponent)return [];
    const main=T.landComponent[T.idx(...home)],groups=new Map(),reach=Math.hypot(T.W,T.H);
    for(let i=0;i<T.n;i++)if(T.canDev(i)&&T.landComponent[i]>=0&&T.landComponent[i]!==main){const k=T.landComponent[i];if(!groups.has(k))groups.set(k,{land:k,cells:0,distance:Infinity});const g=groups.get(k);g.cells++;const distance=Math.hypot(T.cx(i)-home[0],T.cy(i)-home[1]);if(distance<g.distance){g.distance=distance;g.point=[T.cx(i),T.cy(i)];}}
    return [...groups.values()].filter(g=>g.cells*T.c*T.c>=Math.max(18000,Math.min(300000,T.imported.target*1e6*.08))&&g.distance<reach).sort((a,b)=>a.distance-b.distance||a.land-b.land).slice(0,2).map(g=>({...L.sagaGeographicalAnchor(T,cfg,g.land,g.point),land:g.land}));
  };

  // Docks, metres. `least` and `most` bound what stands over the water and the whole stored dock (which starts at a quay street
  // and may span 200 m); `pitch` and `clear` are the least distances between two of a group at the quay and over the water,
  // `open` the water a dock keeps to any shore, `link` the furthest neighbour in a group and `gap` the open quay between
  // groups; `second` is the number from which a City may lay out a second harbour.
  const DOCK = { least: 14, most: 190, pitch: 27, clear: 26, open: 24, link: 95, gap: 120, max: 30, second: 6 };
  // How many docks a City keeps: about the square root of the warehouses its accepted population and trade ask for (shipping
  // already adds to those), more for a waterfront foundation and for fishing. The shore decides how many of them find room.
  L.sagaDockDemand = (input) => Math.max(1, Math.min(DOCK.max, Math.round(1.25 * Math.sqrt(input.warehouses) * (input.profile.pattern === 'waterfront' ? 1.15 : 1) * (input.profile.industries?.includes('fishing') ? 1.15 : 1))));
  // The dock a dry point near standing water allows, or null: square to the shore as it runs some sixty metres to either side,
  // over one shoreline and no channel, and drawing away from the shore as it goes, so it never skirts it. `longest` is the most
  // it may stand over the water; `from` is where it reaches the water and `length` how far it can go, from the point.
  L.sagaDockSite = function (T, p, longest) {
    const i = T.idx(...p), home = i >= 0 ? T.shore[T.shoreIdx[i]] : null;
    if (!home || T.wetPoint(...p)) return null;
    const foot = GM.ptSeg(...p, ...home.a, ...home.b); if (foot.d > 62) return null;
    const near = T.shore.map((s) => ({ s, d: GM.ptSeg(foot.x, foot.y, ...s.a, ...s.b).d })).filter((q) => q.d < longest + 60);
    let nx = 0, ny = 0;
    for (const { s, d } of near) if (s.water === home.water && d < 60) { const w = Math.min(60, Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1])) * (1 - d / 70); nx += s.normal[0] * w; ny += s.normal[1] * w; }
    const l = Math.hypot(nx, ny), eased = l > 1e-6 ? [-nx / l, -ny / l] : null, own = [-home.normal[0], -home.normal[1]];
    for (const u of eased && eased[0] * own[0] + eased[1] * own[1] > .5 ? [eased, own] : [own]) {
      const at = (t) => [p[0] + u[0] * t, p[1] + u[1] * t];
      let from = 0; while (from <= 70 && !T.wetPoint(...at(from))) from++;
      if (from > 70) continue;
      let length = 0;
      for (let t = from + 2; t <= Math.min(DOCK.most, from + longest); t += 2) {
        const q = at(t), tip = at(t + 8), held = (v) => v[0] >= 6 && v[1] >= 6 && v[0] <= T.W - 6 && v[1] <= T.H - 6;
        // Open water lies ahead of its end too, as far as the map shows any.
        if (!held(tip) || !T.wetPoint(...q) || [8, 16, DOCK.open].some((s) => held(at(t + s)) && !T.wetPoint(...at(t + s)))) break;
        const wide = Math.min((t - from) * .6, DOCK.open);
        if (near.some(({ s }) => GM.ptSeg(...q, ...s.a, ...s.b).d < wide)) break;
        length = t;
      }
      if (length - from >= DOCK.least && T.validPier(p, at(length))) return { u, from, length, at };
    }
    return null;
  };
  // Places a City's docks on its finished quays: no street, node or random draw of the City changes for them. The largest group
  // stands by the dockside market and the others follow along the quays in twos to fours. Every length and group size comes
  // from the position. Where a wall runs between quay and water one dock of each group passes it by a gate; the others stand
  // below the wall (Saga draws them from the shore, joined by a landing). A shore with too little room holds fewer docks.
  L.sagaDocks = function (T, S, nodes, streets, walls) {
    if (!T.shore || !S.harbours?.length) return [];
    const seed = T.imported.info.urbanSeed, demand = L.sagaDockDemand(T.imported), longest = 44 + 6.5 * Math.sqrt(T.imported.warehouses), draw = (p, k) => L.localRng(seed, p[0], p[1], k)();
    const ids = new Set(streets.filter((e) => e.quay).flatMap((e) => [e.a, e.b])), sides = walls.flatMap((w) => L.wallSegments({ ...w, closed: w.closed ?? true }).map(([a, b]) => ({ w, a, b })));
    const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const between = (A, B) => GM.segInt(...A[0], ...A[1], ...B[0], ...B[1]) ? 0 : Math.min(GM.ptSeg(...A[0], ...B[0], ...B[1]).d, GM.ptSeg(...A[1], ...B[0], ...B[1]).d, GM.ptSeg(...B[0], ...A[0], ...A[1]).d, GM.ptSeg(...B[1], ...A[0], ...A[1]).d);
    const sites = [];
    for (const n of nodes) {
      if (!ids.has(n.id)) continue;
      const p = [n.x, n.y], site = L.sagaDockSite(T, p, longest); if (!site) continue;
      const end = site.at(site.length);
      const crossed = streets.some((e) => { if (e.a === n.id || e.b === n.id) return false; const a = nodes[e.a], b = nodes[e.b];
        return !(Math.max(a.x, b.x) < Math.min(p[0], end[0]) || Math.min(a.x, b.x) > Math.max(p[0], end[0]) || Math.max(a.y, b.y) < Math.min(p[1], end[1]) || Math.min(a.y, b.y) > Math.max(p[1], end[1])) && !!GM.segInt(...p, ...end, a.x, a.y, b.x, b.y); });
      if (crossed) continue;
      // A wall is crossed once, squarely, on the way to the water; beyond it the dock stands clear of the whole course.
      const hits = []; for (const s of sides) { const hit = GM.segInt(...p, ...end, ...s.a, ...s.b); if (hit) hits.push({ ...s, x: hit.x, y: hit.y, t: hit.t * site.length, corner: Math.min(apart([hit.x, hit.y], s.a), apart([hit.x, hit.y], s.b)), square: Math.abs((s.b[0] - s.a[0]) * site.u[1] - (s.b[1] - s.a[1]) * site.u[0]) / apart(s.a, s.b) }); }
      if (hits.length > 1 && hits.some((h) => Math.hypot(h.x - hits[0].x, h.y - hits[0].y) > .5) || hits.some((h) => T.wetPoint(h.x, h.y) || h.square < .5)) continue;
      const hit = hits[0], over = site.at(Math.max(site.from, hit ? hit.t : 0) + 9);
      if (sides.some((s) => between([over, end], [s.a, s.b]) < 7)) continue;
      sites.push({ id: n.id, p, land: T.landComponent[T.idx(...p)], site, hit: hit ? { ...hit, room: hit.w.gates.some((g) => Math.hypot(g.x - hit.x, g.y - hit.y) < 24) ? 0 : Math.round(Math.min(11, hit.corner)) } : null });
    }
    const placed = [], out = [], line = (s, length) => [s.site.at(s.site.from), s.site.at(length)];
    const homes = [...new Set(S.harbours.map((h) => h.land))];
    for (const [k, land] of homes.entries()) {
      const own = sites.filter((s) => s.land === land), markets = S.harbours.filter((h) => h.land === land), aside = Math.max(1, Math.round(demand * .12));
      let left = k ? aside : Math.max(1, demand - aside * (homes.length - 1));
      const most = left <= 3 ? left : Math.min(9, Math.ceil(left * .45)), used = new Set();
      for (let g = 0; left > 0; g++) {
        const free = own.filter((s) => !used.has(s)), market = markets[g]?.at, reach = (s, to) => apart(s.p, to);
        // A group begins at its market or, for the later ones, at the nearest place beyond an open stretch of quay.
        const start = market ? free.slice().sort((a, b) => reach(a, market) - reach(b, market) || a.id - b.id)
          : free.map((s) => ({ s, d: Math.min(Infinity, ...placed.map((q) => apart(s.p, q.s.p))) })).filter((q) => q.d >= DOCK.gap).sort((a, b) => a.d - b.d || a.s.id - b.s.id).map((q) => q.s);
        const first = start.find((s) => !placed.some((q) => between(line(s, s.site.length), line(q.s, q.length)) < DOCK.clear));
        if (!first) { if (market) continue; break; }
        const size = g ? Math.min(left, 2 + Math.floor(draw(first.p, 71) * 3)) : Math.min(left, most), group = [], tried = new Set();
        for (let next = first; next && group.length < size;) {
          tried.add(next); used.add(next);
          // The first dock of a group is its longest; no two that stand side by side are of a length.
          const over = next.site.length - next.site.from, beside = group.slice().sort((a, b) => apart(a.s.p, next.p) - apart(b.s.p, next.p))[0];
          let share = group.length ? .18 + .66 * draw(next.p, 72) : .85 + .15 * draw(next.p, 72);
          if (beside && Math.abs(share - beside.share) < .18) share = share > .5 ? share - .3 : share + .3;
          for (const part of [share, share * .55]) {
            const length = Math.round(next.site.from + Math.max(DOCK.least, Math.min(over, longest * part))), own = line(next, length);
            if (![...placed, ...group].some((q) => apart(q.s.p, next.p) < DOCK.pitch || between(own, line(q.s, q.length)) < DOCK.clear) && T.validPier(next.p, next.site.at(length))) { group.push({ s: next, length, share }); break; }
          }
          next = free.filter((s) => !tried.has(s) && !placed.some((q) => apart(q.s.p, s.p) < DOCK.gap * .6)).map((s) => ({ s, d: Math.min(Infinity, ...group.map((q) => apart(q.s.p, s.p))) })).filter((q) => q.d <= DOCK.link).sort((a, b) => a.d - b.d || a.s.id - b.s.id)[0]?.s;
        }
        // One gate for the docks below each wall, on a straight stretch and near the middle of the group where the wall allows it.
        const gates = new Set([...new Set(group.flatMap((q) => q.s.hit ? [q.s.hit.w] : []))].map((w) => group.filter((q) => q.s.hit?.w === w).sort((a, b) => b.s.hit.room - a.s.hit.room || group.reduce((n, q) => n + apart(q.s.p, a.s.p) - apart(q.s.p, b.s.p), 0) || a.s.id - b.s.id)[0]));
        for (const q of group) { placed.push(q); out.push({ access: q.s.id, piers: [q.s.p, q.s.site.at(q.length)], gate: gates.has(q) ? { wall: q.s.hit.w, x: q.s.hit.x, y: q.s.hit.y } : null }); }
        left -= group.length;
      }
    }
    return out.map((d) => ({ ...d, water: T.imported.standing.lakes.find((l) => inPoly(...d.piers[1], l))?.id || 'sea' }));
  };

  // Insert principal shore streets and inland access before historical growth.
  // Their real public ground and development share organize the waterfront.
  L.sagaWaterfront = function(T,G,S,cfg,addRoute,validSquare) {
    if(!T.shore)return;
    const radius=Math.min(4500,Math.max(200,Math.sqrt(T.imported.target*1e6/Math.PI)*.9));
    const homes=[{M:S.M},...(S.islands||[])];S.harbours=[];
    for(const home of homes) {
      const M=home.M,bank=T.bank[T.idx(...M)],runs=[];let run=[];
      const flush=()=>{if(run.length>=2&&run.slice(1).reduce((s,p,k)=>s+Math.hypot(p.p[0]-run[k].p[0],p.p[1]-run[k].p[1]),0)>=30)runs.push(run);run=[];};
      for(const contour of T.quayContours) {flush();for(const p of contour) {
        const i=T.idx(...p),s=T.shore[T.shoreIdx[i]];if(!s){flush();continue;}
        if(!T.canDev(i)||T.bank[i]!==bank||Math.hypot(p[0]-M[0],p[1]-M[1])>radius){flush();continue;}
        if(run.length&&Math.hypot(p[0]-run.at(-1).p[0],p[1]-run.at(-1).p[1])<24)continue;
        if(run.length&&(Math.hypot(p[0]-run.at(-1).p[0],p[1]-run.at(-1).p[1])>90||!T.drySegment(...run.at(-1).p,...p)))flush();
        run.push({p,s});
      }}
      flush();runs.sort((a,b)=>b.length-a.length);
      const chosen=runs[0];if(!chosen)continue;
      const attrs={kind:'secondary',quay:true,episode:0,route:-1};
      for(let k=1;k<chosen.length;k++)G.insertSegment(...chosen[k-1].p,...chosen[k].p,attrs,.01);
      for(const k of [...new Set([0,Math.floor(chosen.length/2),chosen.length-1])])addRoute(chosen[k].p,M,{kind:'primary',episode:0,route:-1},{disc:1,truncate:false});
      const q=chosen[Math.floor(chosen.length/2)],centre=[q.p[0]+q.s.normal[0]*48,q.p[1]+q.s.normal[1]*48];
      const poly=[[-25,-20],[25,-20],[25,20],[-25,20]].map(([x,y])=>[centre[0]+q.s.tx*x+q.s.normal[0]*y,centre[1]+q.s.ty*x+q.s.normal[1]*y]);
      if(validSquare(poly)&&S.reserved.every(r=>r.poly.every(p=>!GM.pip(...p,poly)&&GM.distPoly(...p,poly)>16)&&poly.every(p=>!GM.pip(...p,r.poly)&&GM.distPoly(...p,r.poly)>16))&&addRoute(centre,M,{kind:'primary',episode:0,route:-1},{disc:1,truncate:false})) {
        const id='water-market-'+S.harbours.length;S.carve(poly,{kind:'local',plaza:true,episode:0});S.reserved.push({id,type:'square',name:'Dockside market',poly});
        S.centres.push({id,type:'secondary',identity:'access',role:'harbour',name:'Dockside market',x:centre[0],y:centre[1],purpose:'Waterfront exchange and inland access',justification:'Usable inherited shoreline connected to the principal street network.'});
        const o=S.foundation.origins[0],share=.12/(homes.length);o.share=(o.share??1)-share;S.foundation.origins.push({point:centre,component:bank,budget:'b1',share,distancePenalty:0,centre:id,access:true});
      }
      S.harbours.push({land:T.landComponent[T.idx(...M)],at:centre});
      // Docks themselves are placed on the finished quays (`sagaDocks`). Where the City asks for clearly more of them than
      // this shore has room for, the widest other stretch gets a quay and approaches of its own before the City grows.
      const room=run=>{let held=0,last=null;for(const {p} of run)if((!last||Math.hypot(p[0]-last[0],p[1]-last[1])>=DOCK.pitch)&&L.sagaDockSite(T,p,DOCK.least)){held++;last=p;}return held;};
      if(home!==homes[0]||L.sagaDockDemand(T.imported)<DOCK.second||room(chosen)*.75>=L.sagaDockDemand(T.imported)-1)continue;
      const other=runs.slice(1).map(run=>({run,held:room(run),mid:run[Math.floor(run.length/2)].p})).filter(r=>r.held>=3&&chosen.every(q=>Math.hypot(q.p[0]-r.mid[0],q.p[1]-r.mid[1])>250)).sort((a,b)=>b.held-a.held||Math.hypot(a.mid[0]-M[0],a.mid[1]-M[1])-Math.hypot(b.mid[0]-M[0],b.mid[1]-M[1]))[0];
      if(!other)continue;
      for(let k=1;k<other.run.length;k++)G.insertSegment(...other.run[k-1].p,...other.run[k].p,attrs,.01);
      for(const k of [...new Set([0,Math.floor(other.run.length/2),other.run.length-1])])addRoute(other.run[k].p,M,{kind:'primary',episode:0,route:-1},{disc:1,truncate:false});
      S.harbours.push({land:T.landComponent[T.idx(...M)],at:other.mid});
      S.notes?.push('Second harbour: the first quay has no room for every dock.');
    }
    for(const r of S.reserved)S.carve(r.poly,{kind:'local',plaza:true,episode:0});
  };

  // Local bridges respond to a genuine river barrier near the settlement. They
  // do not create Region roads or span standing water/separate land holdings.
  L.sagaLocalRiverAccess = function(T,M) {
    if(!T.imported.R)return [];
    const radius=Math.sqrt(T.imported.target*1e6/Math.PI),home=T.bank[T.idx(...M)],candidates=[];
    const channels=T.imported.channels||[T.imported.R],dry=p=>T.canDev(T.idx(...p));
    if(!T.drySegment) {
      T.channels=channels;T.vectorWater=true;
      const segments=channels.flatMap(r=>r.slice(1).map((b,k)=>({a:r[k],b,hw:Math.max(r[k].hw,b.hw)})));
      T.drySegment=(ax,ay,bx,by)=>segments.every(s=>channelClear(ax,ay,bx,by,s));
    }
    for(const [channel,R]of channels.entries())for(let k=0;k+1<R.length;k++) {
      const a=R[k],b=R[k+1],hit=GM.ptSeg(...M,a.x,a.y,b.x,b.y),length=Math.hypot(b.x-a.x,b.y-a.y);
      if(!length||hit.d>radius*.95)continue;
      const axis=[-(b.y-a.y)/length,(b.x-a.x)/length],at=d=>[hit.x+axis[0]*d,hit.y+axis[1]*d];
      const end=sign=>{for(let d=20;d<=650;d+=5){if(Array.from({length:13},(_,j)=>at(sign*(d+j*2))).every(dry))return at(sign*(d+24));}return null;};
      let B1=end(1),B2=end(-1);if(!B1||!B2)continue;
      if(T.bank[T.idx(...B2)]===home){[B1,B2]=[B2,B1];axis[0]*=-1;axis[1]*=-1;}
      const bank=T.bank[T.idx(...B2)];
      if(T.bank[T.idx(...B1)]!==home||!bank||bank===home||Math.hypot(B2[0]-B1[0],B2[1]-B1[1])>Math.min(1200,Math.max(360,radius*.45)))continue;
      if(T.landComponent&&T.landComponent[T.idx(...B1)]!==T.landComponent[T.idx(...B2)])continue;
      if((T.bankArea?.[bank]||0)<Math.max(18000,Math.min(300000,T.imported.target*1e6*.06)))continue;
      const span=Math.hypot(B2[0]-B1[0],B2[1]-B1[1]);
      if(T.dryStandingSegment&&!T.dryStandingSegment(...B1,...B2))continue;
      const crossed=new Set();for(const [j,line]of channels.entries())for(let q=0;q+1<line.length;q++)if(GM.segInt(...B1,...B2,line[q].x,line[q].y,line[q+1].x,line[q+1].y))crossed.add(j);
      if(crossed.size!==1||!crossed.has(channel))continue;
      const F=[B2[0]-axis[0]*85,B2[1]-axis[1]*85];
      if(!T.drySegment(...B2,...F))continue;
      let clear=true;for(let y=-50;y<=50&&clear;y+=5)for(let x=-50;x<=50;x+=5)if(Math.hypot(x,y)<=50){const i=T.idx(F[0]+x,F[1]+y);if(!T.canDev(i)||T.bank[i]!==bank){clear=false;break;}}
      if(clear)candidates.push({a:B1,b:B2,F,axis,bank,score:hit.d+span*2,name:'Local river bridge'});
    }
    candidates.sort((a,b)=>a.score-b.score||a.a[1]-b.a[1]||a.a[0]-b.a[0]);
    const selected=[];for(const p of candidates)if(!selected.some(q=>q.bank===p.bank||GM.ptSeg(...p.a,...q.a,...q.b).d<300)){selected.push(p);if(selected.length===2)break;}
    return selected;
  };

  function channelClear(ax,ay,bx,by,{a,b,hw}) {
    if(Math.max(ax,bx)<Math.min(a.x,b.x)-hw||Math.min(ax,bx)>Math.max(a.x,b.x)+hw||Math.max(ay,by)<Math.min(a.y,b.y)-hw||Math.min(ay,by)>Math.max(a.y,b.y)+hw)return true;
    return !GM.segInt(ax,ay,bx,by,a.x,a.y,b.x,b.y)&&Math.min(GM.ptSeg(ax,ay,a.x,a.y,b.x,b.y).d,GM.ptSeg(bx,by,a.x,a.y,b.x,b.y).d,GM.ptSeg(a.x,a.y,ax,ay,bx,by).d,GM.ptSeg(b.x,b.y,ax,ay,bx,by).d)>hw;
  }

  L.sagaAnchor = function (T, optional = false) {
    const input = T.imported, R = T.river.pts, candidates = [];
    const dry = p => T.canDev(T.idx(...p));
    const site = (origin, radius, bank) => {
      let best = null, distance = Infinity;
      for (let dy = -120; dy <= 120; dy += 10) for (let dx = -120; dx <= 120; dx += 10) {
        const dist = Math.hypot(dx, dy); if (dist > 120 || dist >= distance) continue;
        const p = [origin[0] + dx, origin[1] + dy]; let ok = true;
        for (let y = -radius; y <= radius && ok; y += 5) for (let x = -radius; x <= radius; x += 5) {
          if (Math.hypot(x, y) > radius) continue;
          const i = T.idx(p[0] + x, p[1] + y);
          if (!T.canDev(i) || T.bank[i] !== bank) { ok = false; break; }
        }
        if (ok) { best = p; distance = dist; }
      }
      return best;
    };
    const mainBank = T.bank[T.idx(...input.M)];
    const config=L.sagaConfig(input);
    let squareScale = config.squareScale, market = null;
    for (; squareScale >= .34; squareScale -= .05) { market = site(input.M, Math.ceil(60 * squareScale+(config.foundingClearance||0)), mainBank); if (market) break; }
    need(market, 'No buildable market-square site within 120 m of the accepted City location.');
    for (const road of input.roads) for (let j = 0; j + 1 < road.points.length; j++) for (let k = 0; k + 1 < R.length; k++) {
      const [a, b] = [road.points[j], road.points[j + 1]], [r, s] = [R[k], R[k + 1]];
      const hit = GM.segInt(...a, ...b, r.x, r.y, s.x, s.y); if (!hit) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]), axis = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      const end = sign => {
        let seenWater = false;
        for (let d = 0; d < 400; d += 2) {
          const p = [hit.x + axis[0] * d * sign, hit.y + axis[1] * d * sign], i = T.idx(...p);
          if (i < 0) break;
          if (T.water[i]) seenWater = true;
          if (seenWater && !T.water[i] && d > 10) {
            const p = [hit.x + axis[0] * (d + 24) * sign, hit.y + axis[1] * (d + 24) * sign];
            if (input.channels && !Array.from({ length: 13 }, (_, k) => [hit.x + axis[0] * (d + k * 2) * sign, hit.y + axis[1] * (d + k * 2) * sign]).every(dry)) continue;
            return p;
          }
        }
        return null;
      };
      let B1 = end(1), B2 = end(-1); if (!B1 || !B2 || !dry(B1) || !dry(B2)) continue;
      const home = T.bank[T.idx(...input.M)]; if (T.bank[T.idx(...B1)] !== home) { [B1, B2] = [B2, B1]; axis[0] *= -1; axis[1] *= -1; }
      if (T.bank[T.idx(...B1)] !== home || T.bank[T.idx(...B2)] === home) continue;
      let F = null;
      for (const d of [85, 70, 55, 40]) { const p = [B2[0] - axis[0] * d, B2[1] - axis[1] * d]; if (dry(p) && T.bank[T.idx(...p)] !== home) { F = p; break; } }
      let farSquareScale = 1;
      if (F) {
        const origin = F, bank = T.bank[T.idx(...F)]; F = null;
        for (; farSquareScale >= .49; farSquareScale -= .1) { F = site(origin, Math.ceil(33 * farSquareScale), bank); if (F) break; }
      }
      if (F) candidates.push({ X: [hit.x, hit.y], k, B1, B2, M: market.slice(), F, squareScale, farSquareScale, nrm: axis, tan: [-axis[1], axis[0]], distance: Math.hypot(hit.x - input.M[0], hit.y - input.M[1]) });
    }
    if (!candidates.length && optional) return null;
    need(candidates.length > 0, 'No valid crossing of an inherited road and the accepted physical river with buildable bridgeheads.');
    candidates.sort((a, b) => a.distance - b.distance);
    const anchor = candidates[0];
    if (anchor.distance >= Math.sqrt(input.target * 1e6) * 1.8 && optional) return null;
    need(anchor.distance < Math.sqrt(input.target * 1e6) * 1.8, 'Inherited crossing is too remote from the accepted settlement for this iteration.');
    return anchor;
  };

  // Opportunities, not a bridge on every branch. The skeleton selects these
  // only where an accepted Region road would otherwise need a substantial
  // diversion. Local growth never creates a crossing of its own.
  L.sagaTributaryCrossings = function (T, includePrincipal = false, acrossBends = false) {
    const input = T.imported, out = [];
    const channels = includePrincipal || T.marketFounding || !input.R ? input.channels || (input.R ? [input.R] : []) : input.channels?.slice(1) || [];
    if(acrossBends) {
      // Search actual inherited polyline distance, not each leg in isolation:
      // a legitimate crossing can contain a bend or be clipped by the frame.
      const spans=[];
      for(const road of input.roads) {
        const prefix=[0];for(let j=1;j<road.points.length;j++)prefix.push(prefix[j-1]+Math.hypot(road.points[j][0]-road.points[j-1][0],road.points[j][1]-road.points[j-1][1]));
        const length=prefix[prefix.length-1],at=s=>{let k=0;while(k+1<prefix.length-1&&prefix[k+1]<s)k++;const a=road.points[k],b=road.points[k+1],t=(s-prefix[k])/(prefix[k+1]-prefix[k]);return [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];};
        const hits=[];
        for(let leg=0;leg+1<road.points.length;leg++)for(const R of channels)for(let k=0;k+1<R.length;k++) {
          const a=road.points[leg],b=road.points[leg+1],p=R[k],q=R[k+1];
          if(Math.max(a[0],b[0])<Math.min(p.x,q.x)||Math.min(a[0],b[0])>Math.max(p.x,q.x)||Math.max(a[1],b[1])<Math.min(p.y,q.y)||Math.min(a[1],b[1])>Math.max(p.y,q.y))continue;
          const hit=GM.segInt(...a,...b,p.x,p.y,q.x,q.y);if(hit)hits.push(prefix[leg]+hit.t*(prefix[leg+1]-prefix[leg]));
        }
        const intervals=[];
        for(const hit of hits.sort((a,b)=>a-b)) {
          const end=sign=>{for(let d=12;d<=600;d+=2){const s=Math.max(0,Math.min(length,hit+sign*d));if(s===0||s===length){const p=at(s);return Math.min(p[0],p[1],T.W-p[0],T.H-p[1])<.01?s:null;}let dry=true;for(let r=0;r<=24;r+=2)if(!T.canDev(T.idx(...at(s-sign*r)))){dry=false;break;}if(dry)return s;}return null;};
          const a=end(-1),b=end(1);if(a===null||b===null)continue;
          const last=intervals[intervals.length-1];if(last&&a<=last[1]+6)last[1]=Math.max(last[1],b);else intervals.push([a,b]);
        }
        for(const [lo,hi]of intervals)for(let leg=0;leg+1<prefix.length;leg++) {
          const a=Math.max(lo,prefix[leg]),b=Math.min(hi,prefix[leg+1]);if(b-a<1e-7)continue;
          spans.push({road:road.id,leg,t0:(a-prefix[leg])/(prefix[leg+1]-prefix[leg]),t1:(b-prefix[leg])/(prefix[leg+1]-prefix[leg]),a:at(a),b:at(b),name:'Inherited river crossing'});
        }
      }
      return spans;
    }
    for (const road of input.roads) for (let leg = 0; leg + 1 < road.points.length; leg++) {
      const a = road.points[leg], b = road.points[leg + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const axis = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    for (const R of channels) for (let k = 0; k + 1 < R.length; k++) {
        const hit = GM.segInt(...a, ...b, R[k].x, R[k].y, R[k + 1].x, R[k + 1].y);
        if (!hit) continue;
        const end = sign => {
          for (let d = 12; d < 400; d += 2) {
            const t = hit.t + sign * d / len;
            if (t <= 0 || t >= 1) return null;
            let dry = true;
            for (let r = 0; r <= 24; r += 2) if (!T.canDev(T.idx(hit.x + axis[0] * (d - r) * sign, hit.y + axis[1] * (d - r) * sign))) { dry = false; break; }
            if (dry) return t;
          }
          return null;
        };
        const t0 = end(-1), t1 = end(1);
        if (t0 === null || t1 === null) continue; // route on dry ground instead
        out.push({ road: road.id, leg, t0, t1 });
      }
    }
    out.sort((a, b) => (a.road < b.road ? -1 : a.road > b.road ? 1 : 0) || a.leg - b.leg || a.t0 - b.t0);
    const spans = [];
    for (const cross of out) {
      const last = spans[spans.length - 1];
      const road = input.roads.find(r => r.id === cross.road), a = road.points[cross.leg], b = road.points[cross.leg + 1];
      // Two water spans cannot have a sub-junction dry stub between them. Keep
      // the whole inherited crossing continuous across that intervening spit.
      const clearance = 6 / Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (last && last.road === cross.road && last.leg === cross.leg && cross.t0 <= last.t1 + clearance) last.t1 = Math.max(last.t1, cross.t1);
      else spans.push({ ...cross });
    }
    return spans.map(cross => {
      const road = input.roads.find(r => r.id === cross.road), a = road.points[cross.leg], b = road.points[cross.leg + 1];
      const at = t => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      return { ...cross, a: at(cross.t0), b: at(cross.t1), name: 'Inherited tributary crossing' };
    });
  };
})();
