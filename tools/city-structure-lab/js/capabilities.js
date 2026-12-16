/* eslint-disable */
// One capability authority for native controls, preflight and the standalone/worker engine.
(function initialise() {
  'use strict';
  const L = (globalThis.CityLab = globalThis.CityLab || {});
  (L.initialisers = L.initialisers || {})['capabilities'] = initialise;
  const maxCells = 1500000, maxArea = 120;
  // Ten metres on every previously supported frame. Coarser planning masks
  // never scale vector streets, squares or graph faces. Refuse beyond 20 m.
  L.cityRaster = (W, H) => {
    const cellsAt = c => Math.ceil(W / c) * Math.ceil(H / c);
    const cell = cellsAt(10) <= 500000 ? 10 : [10,15,20].find(c => cellsAt(c) <= maxCells) || 20;
    return { cell, cells: cellsAt(cell), maxCells };
  };
  // `standalone`: a City generated without a Region (Saga Step 7A), whose own recipe makes its land and water.
  L.cityCapabilities = function ({ profile, extent, geography, lakes, landform, standalone = false } = {}) {
    const optionIssue = (key, value) => {
      if (key === 'pattern' && !['market','waterfront','fortress','institutional','planned'].includes(value)) return 'Set Founding pattern to Market, Waterfront, Fortress, Institutional or Planned.';
      if (key === 'centres' && !['one','two','several'].includes(value)) return 'Set Centres to One, Two or Several.';
      if (key === 'walls' && !['none','partial','full','multiple','enclosing'].includes(value)) return 'Set Walls to None, Partial, Full, Multiple or Enclosing.';
      if (key === 'fortifications' && !['none','light','strong','citadel'].includes(value)) return 'Set Fortifications to None, Light, Strong or Citadel.';
      if (key === 'age' && !['young','established','old','ancient'].includes(value)) return 'Set Settlement age to Young, Established, Old or Ancient.';
      if (key === 'regularity' && !['irregular','mixed','regular'].includes(value)) return 'Set Street regularity to Irregular, Mixed or Regular.';
      if (key === 'growth' && !['organic','mixed','planned'].includes(value)) return 'Set Later growth to Organic, Mixed or Planned.';
      if (key === 'pressure' && !['declining','stable','growing','booming'].includes(value)) return 'Set Expansion pressure to Declining, Stable, Growing or Booming.';
      if (key === 'districtDensity' && !['open','moderate','dense'].includes(value)) return 'Set District density to Open, Moderate or Dense.';
      if (key === 'suburbs' && !['none','few','extensive'].includes(value)) return 'Set Suburbs to None, Few or Extensive.';
      if (key === 'coreShape' && !['automatic','circular','oval','square','rectangular','hexagonal','star'].includes(value)) return 'Set City core shape to Automatic, Circular, Oval, Square, Rectangular, Hexagonal or Star.';
      const proposed = { ...profile, [key]: value };
      if(['pattern','areaKm2'].includes(key)&&['fortress','institutional'].includes(proposed.pattern)&&proposed.areaKm2<.08)return 'Fortress and Institutional foundations need at least 8 ha for their public square and founding precinct.';
      if (key === 'pattern' && value === 'waterfront' && geography && geography.coast === false && geography.lake === false && geography.river === false) return standalone ? 'Waterfront founding needs a shore or river. Choose a coast, a river or a lake in the settlement terrain, or another pattern.' : 'Waterfront founding needs an actual inherited shore or river. Keep the choice and review the geography or pattern explicitly.';
      if (key === 'areaKm2' && value > maxArea) return 'The shared City engine supports up to 120 km² of accepted built-up demand. Keep the profile and review its area explicitly.';
      if (['centres', 'areaKm2'].includes(key) && proposed.areaKm2 !== undefined && proposed.areaKm2 < (proposed.centres === 'several' ? .18 : proposed.centres === 'two' ? .08 : 0)) return 'Additional historical centres need at least 8 ha for Two or 18 ha for Several.';
      if (['walls', 'areaKm2'].includes(key) && proposed.walls === 'multiple' && proposed.areaKm2 < .12) return 'Multiple defences need at least 12 ha of developed ground.';
      if (['fortifications', 'areaKm2'].includes(key) && proposed.fortifications === 'citadel' && proposed.areaKm2 < .12) return 'A citadel precinct needs at least 12 ha of developed ground.';
      if (['fortifications', 'walls', 'areaKm2'].includes(key) && proposed.walls === 'none' && ['light','strong'].includes(proposed.fortifications) && proposed.areaKm2 < .08) return 'A separate defended approach needs at least 8 ha. Choose Fortifications None or a town wall.';
      if (key === 'landform' && (standalone ? !['landlocked', 'coastal', 'island'].includes(value) : value !== 'landlocked')) return standalone ? 'A standalone City lies inland, on a coast or on an island.' : 'City land and water come from its linked Region. Independent landform controls are unavailable.';
      if (key === 'lakes' && (standalone ? value > 1 : value !== 0)) return standalone ? 'A standalone City’s ground holds at most one lake of its own.' : 'City generation supports no added lakes.';
      return null;
    };
    const issues = [];
    if (profile) for (const key of ['pattern', 'centres', 'walls', 'fortifications', 'age', 'regularity', 'growth', 'pressure', 'districtDensity', 'suburbs', 'coreShape', 'areaKm2']) { if(profile[key]===undefined)continue; const issue = optionIssue(key, profile[key]); if (issue) issues.push(issue); }
    let cells = 0, cell = 10;
    if (extent) {
      const { widthKm: w, heightKm: h } = extent;
      ({cells,cell} = L.cityRaster(w * 1000,h * 1000));
      if (![w, h].every(v => Number.isFinite(v) && v >= .5 && v <= 80) || Math.max(w / h, h / w) > 4) issues.push('City frames require sides of 0.5–80 km and an aspect ratio at most 4:1.');
      if (cells > maxCells) issues.push('Frame exceeds 1,500,000 cells at the maximum 20 m planning resolution (about 600 km²). Review the frame explicitly; accepted demand is never reduced automatically.');
    }
    if (geography?.linked === false && !standalone) issues.push('City generation requires accepted Region geography. Detached City generation is not implemented.');
    if (lakes !== undefined && lakes > 0) { const issue = optionIssue('lakes', lakes); if (issue) issues.push(issue); }
    if (landform !== undefined) { const issue = optionIssue('landform', landform); if (issue) issues.push(issue); }
    return { issues, cells, cell, maxCells, maxAreaKm2:maxArea, optionIssue };
  };
})();
