/* eslint-disable */
// Saga Village Structure Lab: engine contract, vocabulary, seeds, substreams and
// authoritative population. Classic script; shares City Lab's util/geom/saga-import.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab;
  (V.initialisers = V.initialisers || {})['contract'] = initialise;
  if (!C || !C.rng || !C.hash || !C.geom || !C.readSagaPhysical) throw new Error('Village Lab: load the shared City Lab util, geom and saga-import scripts first.');

  V.ENGINE = 'village-lab-9';
  // Frozen random namespace, independent of the engine/pipeline revision. A later
  // pipeline change must not reroll an accepted Village unless this changes.
  V.RANDOM = 'village-random-1';

  V.FORMS = ['clustered', 'linear', 'green', 'dispersed', 'planned'];
  V.LIVELIHOODS = ['agriculture', 'fishing', 'forestry', 'mining', 'trade', 'pastoral', 'religious', 'mixed'];
  V.PROFILE_CHOICES = { form: V.FORMS, livelihood: V.LIVELIHOODS, supporting: ['none', ...V.LIVELIHOODS.filter(v=>v!=='mixed')],
    compactness: ['open', 'balanced', 'compact'], dispersion: ['none', 'few', 'many'], age: ['young', 'established', 'old'],
    prosperity: ['modest', 'comfortable', 'wealthy'], countryside: ['near', 'productive'], palisade: ['none', 'timber'], core: ['natural', 'dense'] };
  V.PROFILE_DEFAULTS = { compactness: 'balanced', age: 'established', prosperity: 'modest', countryside: 'productive', palisade: 'none', core: 'natural' };
  // One suggestion authority in the Lab and Saga. Context is a compact reading of
  // the inherited ground; a suggestion never promises that a usable landing exists.
  // Each field has its own draw, so editing/rerolling one cannot move another lock.
  V.suggestProfile = function(context, seed, roll=0, previous={}, locked=[], only=null) {
    V.need(Number.isSafeInteger(roll)&&roll>=0, 'Invalid Profile reroll.');
    const out={...previous}, pick=(key,values)=>{const R=C.rng(C.hash(V.nameKey(String(seed)),roll,V.nameKey(key)));return values[Math.floor(R()*values.length)];};
    const options=['agriculture','agriculture','mixed',...(context.water?['mixed']:[]),...(context.roads?['trade']:[]),...(context.forest?['forestry']:[]),...(context.rugged?['pastoral','mining']:[])].filter(v=>!locked.includes('supporting')&&only!=='livelihood'||v!==previous.supporting);
    const livelihood=locked.includes('livelihood')||only&&only!=='livelihood'?(previous.livelihood??'agriculture'):pick('livelihood',options);
    const candidates={livelihood:[livelihood],form:livelihood==='pastoral'?['dispersed','green']:livelihood==='trade'?['linear','clustered']:['clustered','clustered','green',...(context.population>1000?['dispersed']:[])],
      supporting:['none','none',...(context.forest?['forestry']:[]),...(context.roads?['trade']:[]),'pastoral'],
      compactness:context.population>2000?['balanced','compact']:['open','balanced','compact'],dispersion:context.population<250?['none']:context.population>2000?['few','many']:['none','few'],
      age:['young','established','old'],prosperity:context.roads?['modest','comfortable','wealthy']:['modest','comfortable'],countryside:['near','productive'],palisade:['none'],core:['natural']};
    if(previous.core==='dense'&&(only||locked.includes('core')))candidates.form=['clustered'];
    if(only==='core'&&(out.form==='clustered'||!out.form&&(!out.livelihood||out.livelihood==='agriculture')))candidates.core=['natural','dense'];
    for(const key of Object.keys(V.PROFILE_CHOICES))if(!locked.includes(key)&&(!only||only===key))out[key]=pick(key,key==='palisade'&&out.compactness!=='open'&&out.dispersion!=='many'?['none','none','timber']:candidates[key]);
    if(out.supporting===out.livelihood&&!locked.includes('supporting')&&(!only||only==='supporting'))out.supporting='none';
    return out;
  };
  // Population demand. 10,000 is the current supported Village demand, not a City
  // threshold: Lore Kind alone says Village or City.
  V.POPULATION = { hamlet: 250, typical: 2000, large: 5000, max: 10000, fallback: 300 };

  // The cooperative pipeline (plan section 3.2). `stream` names the phase's own
  // substream; `stage` is the first implementation stage that gives it work.
  V.PHASES = [
    { id: 'validate', stage: 1, stream: null, does: 'Context, Profile vocabulary and authoritative population.' },
    { id: 'frame', stage: 1, stream: null, does: 'Strict physical frame and the derived planning ground raster.' },
    { id: 'assess', stage: 1, stream: null, does: 'Capability: refusals and disclosures for population, ground, form and livelihood.' },
    { id: 'compose', stage: 2, stream: 'compose', does: 'Demand, and the core chosen among bounded candidate sites around the Village point.' },
    { id: 'environment', stage: 2, stream: 'environment', does: 'Large-scale use first: the ground ranked for cultivation around the core, meadow along water; furlong seeds.' },
    { id: 'access', stage: 2, stream: 'access', does: 'Inherited approaches kept exactly; local streets where too few arms meet; a green where three meet.' },
    { id: 'holdings', stage: 2, stream: 'holdings', does: 'Lots along frontage, back lanes, field tracks, outlying farmsteads, a mill; then fields, meadow, common, woods.' },
    { id: 'refine', stage: 2, stream: 'refine', does: 'Tracks trimmed to the land they serve; the planar graph read into sections; holdings bound to their frontage.' },
    { id: 'fabric', stage: 2, stream: 'fabric', does: 'Derived buildings, yards, gardens, hedges, trees and field strips (never stored).' },
    { id: 'publish', stage: 1, stream: null, does: 'Structural checks, shortfalls and the model.' },
  ];
  V.STREAMS = ['compose', 'environment', 'access', 'holdings', 'refine', 'fabric', 'fabric-detail', 'synthetic'];

  // Persistence boundary (plan section 2.3). Structural units are stored and
  // validated; derived kinds are reconstructed deterministically and never stored.
  V.STRUCTURE = ['clusters', 'holdings', 'sites', 'nodes', 'routes', 'landUse', 'landmarks'];
  V.DERIVED = ['buildings', 'roofs', 'fences', 'gardens', 'trees', 'groundTexture', 'equipment'];
  // Provisional Step 7 dependency roots and what a local change of one must recompute.
  V.UNITS = {
    site: ['access', 'occupied-ground', 'land-use', 'fabric', 'projection'],
    holding: ['access', 'occupied-ground', 'land-use', 'fabric', 'projection'],
    cluster: ['holding', 'site', 'access', 'land-use', 'fabric', 'projection'],
    'route-section': ['access', 'holding', 'site', 'fabric', 'projection'],
    'land-use-group': ['holding', 'fabric', 'projection'],
    landmark: ['access', 'occupied-ground', 'holding', 'fabric', 'projection'],
  };

  const fail = (s) => { throw new Error('Village Lab: ' + s); };
  const need = (ok, s) => { if (!ok) fail(s); };
  V.need = need;

  // Names become integers through City's one positional hash, so Village has no
  // second hash/RNG authority. Same seed + same name always gives the same stream;
  // draws from one stream never move another.
  V.nameKey = (s) => C.hash(0x56494c, ...Array.from(String(s), ch => ch.codePointAt(0)));
  V.villageSeed = (mapSeed, salt = 0, revision = V.RANDOM) => {
    need(typeof mapSeed === 'string' && mapSeed.length > 0 && Number.isSafeInteger(salt) && salt >= 0, 'Invalid map seed or Village salt.');
    return V.nameKey(JSON.stringify(['saga-village-lab-1', mapSeed, salt, revision]));
  };
  V.streamSeed = (seed, name) => { need(V.STREAMS.includes(name), 'Unknown substream ' + name + '.'); return C.hash(seed >>> 0, V.nameKey(name)); };
  V.stream = (seed, name) => C.rng(V.streamSeed(seed, name));
  // Positional draws: a local change reshapes only nearby detail.
  V.localRng = (seed, name, x, y) => C.localRng(V.streamSeed(seed, name), x, y, 0);

  // Authoritative population: valid Lore Population, else an explicit map-owned
  // provisional value, else the Region suggestion/default. `lore` is Saga's geography
  // reading ({state: 'unset'|'valid'|'invalid', value}). Never rewrites Lore, never
  // clamps; an unsupported value is refused with the reason.
  V.population = function (input = {}) {
    const out = { value: null, source: null, band: null, issues: [], disclosures: [] }, lore = input.lore, region = input.region, provisional = input.provisional;
    need(lore === undefined || lore && ['unset', 'valid', 'invalid'].includes(lore.state), 'Invalid Lore Population reading.');
    need(region === undefined || region === null || Number.isSafeInteger(region) && region >= 0, 'The Region point has a malformed generated population.');
    need(provisional === undefined || Number.isSafeInteger(provisional) && provisional > 0 && provisional <= V.POPULATION.max, 'Provisional population must be a whole number from 1 to 10,000.');
    if (lore?.state === 'valid') {
      need(Number.isSafeInteger(lore.value) && lore.value >= 0, 'A valid Lore Population reading must hold a nonnegative whole number.');
      Object.assign(out, { value: lore.value, source: 'lore' });
    } else {
      if (lore?.state === 'invalid') out.disclosures.push('Lore Population "' + String(lore.value) + '" is not a nonnegative whole number, so it was not used. Correct it in Geography to make it authoritative.');
      if (provisional !== undefined) Object.assign(out, { value: provisional, source: 'provisional' });
      else if (Number.isSafeInteger(region)) Object.assign(out, { value: region, source: 'region' });
      else {
        Object.assign(out, { value: V.POPULATION.fallback, source: 'default' });
        out.disclosures.push('No Lore or Region population: a default of ' + V.POPULATION.fallback + ' is suggested, not stored.');
      }
    }
    const p = out.value;
    if (p === 0) out.issues.push('Population 0 leaves no inhabited village to generate.');
    else if (p > V.POPULATION.max) out.issues.push('Population ' + p + ' exceeds the supported Village demand of ' + V.POPULATION.max + '. Kind stays Village; nothing is converted to a City. Lower the Population or choose City in Lore.');
    else out.band = p < V.POPULATION.hamlet ? 'hamlet' : p <= V.POPULATION.typical ? 'village' : p <= V.POPULATION.large ? 'large' : 'exceptional';
    return out;
  };

  // Strict Profile vocabulary. Omitted choices retain their documented defaults
  // or automatic resolution; unknown choices and resolved duplicates refuse.
  V.readProfile = function (profile = {}) {
    need(profile && typeof profile === 'object' && !Array.isArray(profile), 'Invalid Village Profile.');
    for (const key of Object.keys(profile)) need(Object.keys(V.PROFILE_CHOICES).includes(key), 'Unsupported Village Profile field ' + key + '.');
    need(profile.form === undefined || V.FORMS.includes(profile.form), 'Unsupported settlement form ' + profile.form + '.');
    need(profile.livelihood === undefined || V.LIVELIHOODS.includes(profile.livelihood), 'Unsupported primary livelihood ' + profile.livelihood + '.');
    need(profile.supporting === undefined || V.LIVELIHOODS.includes(profile.supporting) && profile.supporting !== 'mixed', 'Unsupported supporting activity ' + profile.supporting + '.');
    need(profile.supporting === undefined || profile.supporting !== (profile.livelihood??'agriculture'), 'The supporting activity repeats the primary livelihood.');
    const out={ form: profile.form ?? null, livelihood: profile.livelihood ?? null, supporting: profile.supporting ?? null };
    for(const key of ['compactness','dispersion','age','prosperity','countryside','palisade','core'])if(profile[key]!==undefined){need(V.PROFILE_CHOICES[key].includes(profile[key]),'Unsupported '+key+' '+profile[key]+'.');out[key]=profile[key];}
    return out;
  };

  // Millimetre structural coordinates retain shared junctions through storage;
  // decimetre rounding displaced intersections and created real parcel cracks.
  V.toJSON = (model) => JSON.stringify(model, (k, v) => typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v);
})();
