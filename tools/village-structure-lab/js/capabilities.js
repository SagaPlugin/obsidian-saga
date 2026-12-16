/* eslint-disable */
// Shared Village capability assessment for the standalone Lab, its CLI probes and the
// Saga worker. Refusals (`issues`) stop generation with their reason; disclosures say
// what a supported request will honestly lack. Neither silently changes a choice.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {});
  (V.initialisers = V.initialisers || {})['capabilities'] = initialise;

  // Ground no closer than this to the Village point cannot be the point's village.
  V.REACH_M = 250;

  // `composition` (resolved forms and the mixed village's second activity) and `landing` (V.assessLanding) say what the
  // ground offers a fishing village; an automatic form is disclosed.
  V.capabilities = function ({ profile, population, ground, composition, landing }) {
    const issues = [...population.issues], disclosures = [...population.disclosures];
    const g = ground, water = g.water.lakes > 0 || g.water.coastal || g.water.inheritedChannels > 0;
    if(profile.core==='dense'&&composition?.form!=='clustered')issues.push('Dense village core requires the Clustered settlement form; the selected form has not been changed.');
    if (g.buildableHa <= 0) issues.push('The frame has no buildable ground: water, wetland, ice or sea cliff cover all of it.');
    else if (!g.point.buildable && g.point.nearestBuildableM > V.REACH_M) issues.push('No buildable ground lies within ' + V.REACH_M + ' m of the Village point; the point is not moved.');
    else if (!g.point.buildable) disclosures.push('The Village point is on unbuildable ground; the nearest buildable ground is ' + Math.round(g.point.nearestBuildableM) + ' m away.');
    // Fishing water is genuine parent water: a lake, the sea or a Region watercourse;
    // a local stream of the child frame is not (plan section 3.1). Livelihood needs only
    // what it genuinely depends on. Region silence about minerals or woods is not a
    // refusal: those are local opportunities.
    const livelihood = {};
    for (const id of V.LIVELIHOODS) livelihood[id] = id === 'fishing' && !water
      ? { ok: false, reason: 'Fishing needs a lake, the sea or an inherited Region watercourse in the frame; ' + (g.water.channels ? 'only local streams are mapped.' : 'none is mapped.') }
      : id === 'trade' && !g.approaches.roads ? { ok: true, note: 'No inherited road reaches the frame; trade would be a local exchange node, not a through route.' }
      : id === 'forestry' && !g.forestHa ? { ok: true, note: 'No mapped woodland; productive woods would be local, uncommitted landscape.' }
      : id === 'mining' && !g.rockHa ? { ok: true, note: 'The Region maps no rock here; an extraction site would be a local inference.' } : { ok: true };
    for (const [key, id] of [['livelihood', profile.livelihood], ['supporting', profile.supporting]]) {
      if (!id) continue;
      if (!livelihood[id].ok) issues.push((key === 'livelihood' ? 'Primary livelihood: ' : 'Supporting activity: ') + livelihood[id].reason);
      else if (livelihood[id].note) disclosures.push(livelihood[id].note);
    }
    // A landing: fishing locked as primary or supporting needs a usable shore of that water, not only the water.
    const fishing = [profile.livelihood, profile.supporting].includes('fishing');
    if (fishing && livelihood.fishing.ok && !landing) issues.push((profile.livelihood === 'fishing' ? 'Primary livelihood' : 'Supporting activity') + ': fishing needs a landing, but no gentle, dry shore of the lake, sea or Region river lies within 450 m of the Village point (only cliffs, steep banks or wetland).');
    if (landing && (fishing || composition?.secondary === 'fishing')) disclosures.push(V.LANDING_NOTE[landing.kind]);
    if (composition?.secondary) disclosures.push(`Mixed: an agricultural nucleus with a second cluster living by ${composition.secondary}, the activity this ground offers first.`);
    for (const note of composition?.notes ?? []) disclosures.push(note);
    if (profile.form === 'linear' && !g.approaches.roads && !g.water.channels && !landing) disclosures.push('No inherited road or watercourse: a linear form follows a local lane.');
    return { state: issues.length ? 'refused' : disclosures.length ? 'limited' : 'supported', issues, disclosures, livelihood };
  };
})();
