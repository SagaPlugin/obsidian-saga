import type { MapDocument, MapPoint } from '../maps-model';

/** A Village map. It is a point-anchored child of a Region V2 map, generated on the same settlement-scale
 * physical ground a City map has (`scale: 'city'`, generator `city-v2`, the six physical layers), and is a Village because
 * its accepted request is a Village one: `generator.v2.village` (`VillageRecord`) and its `village` layer, which hold no
 * City Profile, streets or municipal area. Lore Kind (`Village`) is what makes the place a Village; nothing here infers it.
 *
 * The layer holds the stored structure of the one Village engine (`tools/village-structure-lab/js/`, run in Saga's worker
 * by `maps-village-lab.ts`), in metres of the frame from its top-left corner: clusters, holdings, the route graph's nodes
 * and sections, land-use units and landmarks, each with a stable ID. Plotless sites persist protected footprints and
 * door paths; ordinary holding buildings, roof detail, gardens, hedges, trees and field strips remain derived. */
export const VILLAGE_ENGINE = 'village-lab-9';
export const VILLAGE_RANDOM = 'village-random-1';
export const VILLAGE_FORMS = ['clustered', 'linear', 'green', 'dispersed', 'planned'] as const;
export const VILLAGE_LIVELIHOODS = ['agriculture', 'fishing', 'forestry', 'mining', 'trade', 'pastoral', 'religious', 'mixed'] as const;
export type VillageForm = typeof VILLAGE_FORMS[number];
export type VillageLivelihood = typeof VILLAGE_LIVELIHOODS[number];
export const VILLAGE_CHOICES = {
	form: VILLAGE_FORMS, livelihood: VILLAGE_LIVELIHOODS, supporting: ['none', ...VILLAGE_LIVELIHOODS.filter(v => v !== 'mixed')],
	compactness: ['open', 'balanced', 'compact'], dispersion: ['none', 'few', 'many'], age: ['young', 'established', 'old'],
	prosperity: ['modest', 'comfortable', 'wealthy'], countryside: ['near', 'productive'], palisade: ['none', 'timber'], core: ['natural', 'dense'],
} as const;
export type VillageParameter = keyof typeof VILLAGE_CHOICES;
export interface VillageProfile {
	form: VillageForm | null; livelihood: VillageLivelihood | null; supporting: Exclude<VillageLivelihood, 'mixed'> | null;
	compactness?: 'open' | 'balanced' | 'compact'; dispersion?: 'none' | 'few' | 'many'; age?: 'young' | 'established' | 'old';
	prosperity?: 'modest' | 'comfortable' | 'wealthy'; countryside?: 'near' | 'productive'; palisade?: 'none' | 'timber'; core?: 'natural' | 'dense';
}
/** Where the population a Village was generated for came from: valid explicit Lore Population, the Region point's
 * `generatedPopulation`, or the engine's disclosed default. A reading, not a second demographic authority. */
export type VillagePopulationSource = 'lore' | 'provisional' | 'region' | 'default';
/** The accepted request of a Village map. `profile` values left null are automatic. */
export interface VillageRecord {
	version: 1;
	profile: VillageProfile;
	population: { value: number; source: VillagePopulationSource };
	/** Editable map preference; explicit Lore Population overrides it without overwriting it. */
	provisionalPopulation?: number;
	/** Author locks and deterministic suggestion roll, separate from the village layout salt. */
	locked?: VillageParameter[]; roll?: number; detailSalt?: number;
	/** Independent map's accepted generation point, normalized to its own frame. Set only by explicit detach/release. */
	localPoint?: MapPoint;
}
export type VillageArea = { outer: MapPoint[]; holes: MapPoint[][] };
export const VILLAGE_HOLDING_KINDS = ['farmstead', 'cottage', 'manor', 'parsonage', 'smithy', 'inn', 'mill', 'church', 'fisher', 'workshop', 'storehouse', 'guesthouse', 'precinct', 'woodyard', 'fold', 'landing', 'mine', 'chapel'] as const;
export const VILLAGE_ROUTE_CLASSES = ['road', 'street', 'lane', 'drove', 'track'] as const;
export const VILLAGE_LAND_USES = ['open', 'arable', 'meadow', 'common', 'wood', 'green', 'pasture', 'coppice', 'market', 'heath'] as const;
export const VILLAGE_LANDMARKS = ['church', 'manor', 'mill', 'green', 'precinct', 'landing', 'mine', 'market', 'bridge', 'chapel'] as const;
export const VILLAGE_CLUSTER_KINDS = ['nucleus', 'hamlet', 'farmstead'] as const;
export interface VillageCluster { id: string; kind: typeof VILLAGE_CLUSTER_KINDS[number]; centre: MapPoint; holdings: string[]; sites: string[]; outline: VillageArea[]; }
/** A holding's `ring` is a simple polygon whose first `frontage` corners are its street edge, along the section it fronts. */
export interface VillageHolding { id: string; kind: typeof VILLAGE_HOLDING_KINDS[number]; cluster: string; households: number; front: string; frontage: number; ring: MapPoint[]; }
/** Occupied ground without private domestic parcels. The ring protects the group from roads/fields;
 * readers never draw it as a property boundary. Each structural footprint houses one household. */
export interface VillageSite {
	id: string; kind: 'frontage' | 'row' | 'court'; cluster: string; households: number;
	front: string; frontage: number; ring: MapPoint[];
	buildings: MapPoint[][]; access: MapPoint[][]; court: MapPoint[] | null;
}
export interface VillageNode { id: string; p: MapPoint; role: 'junction' | 'end' | 'entrance' | 'joint'; }
export interface VillageRoute { id: string; class: typeof VILLAGE_ROUTE_CLASSES[number]; road?: string; roadClass?: 'primary' | 'secondary' | 'trail'; local?: true; a: string; b: string; points: MapPoint[]; crossing?: 'inherited' | 'ford'; }
export interface VillageLandUse { id: string; use: typeof VILLAGE_LAND_USES[number]; field?: 'A' | 'B' | 'C'; fallow?: boolean; dir?: number; areas: VillageArea[]; }
/** A landmark is bound to exactly one unit: its holding, its land-use unit, or (a bridge) the route section that crosses. */
export interface VillageLandmark { id: string; kind: typeof VILLAGE_LANDMARKS[number]; holding?: string; landUse?: string; route?: string; point: MapPoint; }
export interface VillagePalisade { ring: MapPoint[]; members: string[]; gates: { route: string; point: MapPoint; width: number }[]; }
export interface VillageStructure { clusters: VillageCluster[]; holdings: VillageHolding[]; sites: VillageSite[]; nodes: VillageNode[]; routes: VillageRoute[]; landUse: VillageLandUse[]; landmarks: VillageLandmark[]; palisade?: VillagePalisade; }
/** A Village map's `village` layer payload. `seed` is the engine seed derived from the map seed and the layer's salt;
 * `frame` is the frame in metres; `demand` and `composition` say what was generated; disclosures and shortfalls are kept
 * so the map can state them without generating again. */
export interface VillageLayer {
	version: 2; engine: string; random: string; seed: number; frame: [number, number];
	demand: { population: number; source: VillagePopulationSource; band: 'hamlet' | 'village' | 'large' | 'exceptional' };
	/** `supporting` is the request's supporting activity; `secondary` the activity of a mixed village's second cluster. */
	composition: { form: VillageForm; livelihood: VillageLivelihood; supporting: Exclude<VillageLivelihood, 'mixed'> | null; secondary: Exclude<VillageLivelihood, 'mixed'> | null };
	capability: 'supported' | 'limited'; disclosures: string[]; shortfalls: string[];
	/** `revision` is the drawing the layer was generated with. Absent on a layer accepted by Saga 0.9.2 or earlier, which keeps
	 * the drawing it was accepted with until the Village is regenerated; nothing adds it to an existing layer. */
	fabric: { prosperity: 'modest' | 'comfortable' | 'wealthy'; salt: number; revision?: 2 };
	structure: VillageStructure;
}

/** Nominal Village subject and near countryside, in whole metres. Population,
 * nucleus compactness, dispersion, form and surroundings size it; creation then
 * fits it to inherited land/relief through villageCreationLink. No City density model. */
export function villageFrameKm(population: number, profile: Partial<VillageProfile> = {}): [number, number] {
	const people = Number.isSafeInteger(population) && population > 0 ? population : 300;
	const density = profile.compactness === 'open' ? 1.1 : profile.compactness === 'compact' ? .92 : 1;
	const spread = profile.dispersion === 'many' || profile.form === 'dispersed' ? 1.12 : 1;
	const height = Math.min(3.6, Math.max(.75, 1.2 * Math.cbrt(people / 400) * density * spread * (profile.countryside === 'near' ? .74 : 1)));
	const aspect = profile.form === 'linear' ? 1.8 : 4 / 3;
	return [Math.ceil(height * aspect * 1000) / 1000, Math.ceil(height * 1000) / 1000];
}
/** The population a new Village map is generated for, by Saga's precedence: valid explicit Lore Population, otherwise the
 * Region point's `generatedPopulation`, otherwise the engine's disclosed default of 300. Lore is read, never written.
 * A reading the Village generator cannot take (0, or above 10,000) is refused with its reason: nothing is clamped and
 * Kind is never changed. */
export function villagePopulation(generatedPopulation: number | undefined, lore: { state: string; value: unknown }): VillageRecord['population'] {
	const value = lore.state === 'valid' && typeof lore.value === 'number' ? lore.value : undefined, source: VillagePopulationSource = value !== undefined ? 'lore' : Number.isSafeInteger(generatedPopulation) ? 'region' : 'default';
	const people = value ?? (source === 'region' ? generatedPopulation! : 300);
	if (people < 1) throw new Error('This Village’s population is 0, which leaves no inhabited village to generate. Set a Lore Population in Geography; nothing was created.');
	if (people > 10000) throw new Error(`Population ${people.toLocaleString()} exceeds the supported Village demand of 10,000. Kind stays Village; lower the Population or choose City in Lore. Nothing was created.`);
	return { value: people, source };
}
/** Map-owned provisional demand, seeded once from its original suggestion. Lore always wins. */
export function villageEffectivePopulation(record: VillageRecord, lorePopulation?: number): VillageRecord['population'] {
	const provisional = record.provisionalPopulation ?? record.population.value;
	if(lorePopulation!==undefined&&(!Number.isSafeInteger(lorePopulation)||lorePopulation<1||lorePopulation>10000))throw new Error('Village population must be a whole number from 1 to 10,000. Review Population in the Lore note.');
	const population = { value:lorePopulation ?? provisional, source:lorePopulation === undefined ? 'provisional' as const : 'lore' as const };
	validateVillageRecord({ ...record, provisionalPopulation:provisional, population });
	return population;
}
/** Whether a map is a Village map: a City V2 document holding a Village request. */
export function isVillageMap(doc: Pick<MapDocument, 'generator'>): boolean { return doc.generator.id === 'city-v2' && !!doc.generator.v2?.village; }
export function villageLayer(doc: Pick<MapDocument, 'layers'>): VillageLayer | null { return doc.layers.find(layer => layer.kind === 'village')?.village ?? null; }
/** The engine's population input for a Village record: the reading it was accepted with. */
export function villagePopulationInput(record: VillageRecord): { lore?: { state: 'valid'; value: number }; region?: number; provisional?: number } {
	return record.population.source === 'lore' ? { lore: { state: 'valid', value: record.population.value } } : record.population.source === 'provisional' ? { provisional:record.population.value } : record.population.source === 'region' ? { region: record.population.value } : {};
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exact = (v: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) => required.every(key => key in v) && Object.keys(v).every(key => required.includes(key) || optional.includes(key));
/** Strict reading of a Village record. Nothing is defaulted or repaired. */
export function validateVillageRecord(value: unknown): asserts value is VillageRecord {
	const fail = (message: string): never => { throw new Error(`Map needs repair: Village request ${message}`); };
	if (!record(value) || !exact(value, ['version', 'profile', 'population'], ['locked', 'roll', 'detailSalt', 'localPoint', 'provisionalPopulation']) || value.version !== 1) fail('has an unsupported shape.');
	const v = value as Record<string, unknown>, profile = v.profile, population = v.population;
	if (v.provisionalPopulation !== undefined && (!Number.isSafeInteger(v.provisionalPopulation) || Number(v.provisionalPopulation) < 1 || Number(v.provisionalPopulation) > 10000)) fail('provisional population must be a whole number from 1 to 10,000.');
	if (v.localPoint !== undefined && (!Array.isArray(v.localPoint) || v.localPoint.length !== 2 || !v.localPoint.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1))) fail('has an invalid independent point.');
	if (!record(profile) || !exact(profile, ['form', 'livelihood', 'supporting'], ['compactness', 'dispersion', 'age', 'prosperity', 'countryside', 'palisade', 'core'])) fail('has an invalid profile.');
	const p = profile as Record<string, unknown>;
	if (p.form !== null && !(VILLAGE_FORMS as readonly unknown[]).includes(p.form) || p.livelihood !== null && !(VILLAGE_LIVELIHOODS as readonly unknown[]).includes(p.livelihood)
		|| p.supporting !== null && (!(VILLAGE_LIVELIHOODS as readonly unknown[]).includes(p.supporting) || p.supporting === 'mixed')) fail('has an invalid profile.');
	if (p.supporting !== null && p.supporting === (p.livelihood ?? 'agriculture')) fail('supporting activity repeats the primary livelihood. Automatic uses agriculture.');
	for (const key of ['compactness', 'dispersion', 'age', 'prosperity', 'countryside', 'palisade', 'core'] as const) if (key in p && !(VILLAGE_CHOICES[key] as readonly unknown[]).includes(p[key])) fail(`has an invalid ${key}.`);
	for (const key of ['roll', 'detailSalt']) if (key in v && (!Number.isSafeInteger(v[key]) || Number(v[key]) < 0 || Number(v[key]) > 0xffffffff)) fail(`has an invalid ${key}.`);
	if (v.locked !== undefined && (!Array.isArray(v.locked) || v.locked.length > Object.keys(VILLAGE_CHOICES).length || new Set(v.locked).size !== v.locked.length || !v.locked.every(key => typeof key === 'string' && Object.keys(VILLAGE_CHOICES).includes(key)))) fail('has invalid locks.');
	if (!record(population) || !exact(population, ['value', 'source']) || !Number.isSafeInteger(population.value) || Number(population.value) < 1 || Number(population.value) > 10000
		|| !['lore', 'provisional', 'region', 'default'].includes(String(population.source))) fail('has an invalid population.');
}

/** Bounds of a stored Village structure: far beyond the largest supported village, so a corrupt file cannot make a reader
 * walk unbounded data. */
const MOST = { units: 6000, points: 600000, notes: 24, note: 600, lot: 64 } as const;
/** A simple polygon: distinct corners, an area, and no two edges meeting except neighbours at their shared corner. */
function simpleRing(r: readonly MapPoint[]): boolean {
	const n = r.length; let area = 0;
	for (let k = 0; k < n; k++) { const a = r[k]!, b = r[(k + 1) % n]!; area += a[0] * b[1] - b[0] * a[1]; if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-3) return false; }
	if (n < 3 || Math.abs(area) < 2) return false;
	const cross = (a: MapPoint, b: MapPoint, c: MapPoint, d: MapPoint) => {
		const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], den = rx * sy - ry * sx; if (Math.abs(den) < 1e-9) return false;
		const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den, u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den; return t >= 0 && t <= 1 && u >= 0 && u <= 1;
	};
	for (let k = 0; k < n; k++) for (let m = k + 2; m < n; m++) if (!(k === 0 && m === n - 1) && cross(r[k]!, r[(k + 1) % n]!, r[m]!, r[(m + 1) % n]!)) return false;
	return true;
}
const distanceToEdge = (p: MapPoint, a: MapPoint, b: MapPoint): number => {
	const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
	return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};
const dwellingArea = (r: readonly MapPoint[]) => Math.abs(r.reduce((sum, p, k) => { const q = r[(k + 1) % r.length]!; return sum + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
function insidePoint(p: MapPoint, r: readonly MapPoint[], margin = .15): boolean {
	let inside = false;
	for (let k = 0; k < r.length; k++) {
		const a = r[k]!, b = r[(k + 1) % r.length]!;
		if (distanceToEdge(p, a, b) <= margin) return true;
		if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) inside = !inside;
	}
	return inside;
}
/** Split at every boundary crossing, so a short excursion through a concavity cannot hide between samples. */
function insideLine(line: readonly MapPoint[], ring: readonly MapPoint[]): boolean {
	if (!line.every(p => insidePoint(p, ring))) return false;
	for (let k = 0; k + 1 < line.length; k++) {
		const a = line[k]!, b = line[k + 1]!, dx = b[0] - a[0], dy = b[1] - a[1], cuts = [0, 1];
		for (let j = 0; j < ring.length; j++) {
			const c = ring[j]!, d = ring[(j + 1) % ring.length]!, ex = d[0] - c[0], ey = d[1] - c[1], den = dx * ey - dy * ex;
			if (Math.abs(den) < 1e-9) continue;
			const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / den, u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / den;
			if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
		}
		cuts.sort((x, y) => x - y);
		for (let j = 0; j + 1 < cuts.length; j++) { const t = (cuts[j]! + cuts[j + 1]!) / 2; if (!insidePoint([a[0] + dx * t, a[1] + dy * t], ring)) return false; }
	}
	return true;
}
/** Exact segment/boundary intersections plus strict interior points, including coincident footprints. */
function entersBuilding(line: readonly MapPoint[], r: readonly MapPoint[]): boolean {
	const deep = (p: MapPoint) => insidePoint(p, r, -1) && r.every((a, k) => distanceToEdge(p, a, r[(k + 1) % r.length]!) > .1);
	if (line.some(deep)) return true;
	for (let k = 0; k + 1 < line.length; k++) {
		const a = line[k]!, b = line[k + 1]!, dx = b[0] - a[0], dy = b[1] - a[1], cuts = [0, 1];
		for (let j = 0; j < r.length; j++) {
			const c = r[j]!, d = r[(j + 1) % r.length]!, ex = d[0] - c[0], ey = d[1] - c[1], den = dx * ey - dy * ex;
			if (Math.abs(den) < 1e-9) continue;
			const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / den, u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / den;
			if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
		}
		cuts.sort((x, y) => x - y);
		for (let j = 0; j + 1 < cuts.length; j++) { const t = (cuts[j]! + cuts[j + 1]!) / 2; if (deep([a[0] + dx * t, a[1] + dy * t])) return true; }
	}
	return false;
}
/** Strict load boundary of a Village map's `village` layer: exact shapes, finite coordinates inside the frame, unique IDs
 * registered with the document's one ID registry, and every reference resolved (holding → cluster and route section,
 * section → nodes, landmark → holding or land use), plus protected plotless footprints/doors and reciprocal membership.
 * Nothing is repaired. Full network and physical checks (external approach, land, water and ways) run at generation. */
export function validateVillage(doc: MapDocument, registerId: (id: unknown) => void): void {
	const fail = (message: string): never => { throw new Error(`Map needs repair: Village ${message}`); };
	const config = doc.generator.v2, layers = doc.layers.filter(layer => layer.kind === 'village');
	for (const layer of doc.layers) if (layer.village !== undefined && layer.kind !== 'village') fail('geometry belongs to its own layer.');
	if (config?.village !== undefined) {
		if (doc.scale !== 'city' || config.settlement !== undefined || doc.layers.some(layer => layer.kind === 'urban' || layer.kind === 'municipal')) fail('request belongs to a settlement map without a City Profile, streets or municipal area.');
		validateVillageRecord(config.village);
		if (!!config.inherited === !!config.village.localPoint) fail('needs exactly one linked frame or independent point.');
	}
	if (!layers.length) return;
	if (layers.length > 1 || !config?.village) fail('layer needs its Village request.');
	const layer = layers[0]!, v = layer.village as unknown;
	if (!record(v) || !exact(v, ['version', 'engine', 'random', 'seed', 'frame', 'demand', 'composition', 'capability', 'fabric', 'disclosures', 'shortfalls', 'structure']) || v.version !== 2 || v.engine !== VILLAGE_ENGINE || v.random !== VILLAGE_RANDOM
		|| !Number.isSafeInteger(v.seed) || Number(v.seed) < 0 || Number(v.seed) > 0xffffffff) fail('layer has an unsupported shape.');
	if (layer.features.length || layer.simulation !== undefined || layer.areas !== undefined || layer.routes !== undefined || layer.partition !== undefined || layer.urban !== undefined || layer.municipal !== undefined) fail('layer shares its geometry with another kind.');
	const value = v as Record<string, unknown>, frame = value.frame, extent = config!.recipe.extent;
	const fabric = value.fabric;
	if (!record(fabric) || !exact(fabric, ['prosperity', 'salt'], ['revision']) || fabric.revision !== undefined && fabric.revision !== 2 || !(VILLAGE_CHOICES.prosperity as readonly unknown[]).includes(fabric.prosperity)
		|| !Number.isSafeInteger(fabric.salt) || Number(fabric.salt) < 0 || Number(fabric.salt) > 0xffffffff) fail('layer has invalid fabric inputs.');
	if (!Array.isArray(frame) || frame.length !== 2 || Math.abs(Number(frame[0]) - extent.widthKm * 1000) > .5 || Math.abs(Number(frame[1]) - extent.heightKm * 1000) > .5) fail('layer frame does not match the map.');
	const [W, H] = frame as [number, number];
	const demand = value.demand, composition = value.composition;
	// A newly reviewed reading makes the accepted layer stale, just as a Profile edit does.
	// Validate its original demand against its own provenance, never reinterpret old accommodation.
	let accepted: unknown;
	try { const key = JSON.parse(layer.generatedWith?.key ?? '') as unknown[]; const inputs = key[5]; accepted = key[0] === 'city-v2' && key[3] === 'village' && Array.isArray(inputs) && inputs[0] === VILLAGE_ENGINE && Array.isArray(inputs[1]) ? inputs[1][1] : undefined; } catch { /* Refuse below. */ }
	const people = record(demand) ? Number(demand.population) : 0;
	const band = people < 250 ? 'hamlet' : people <= 2000 ? 'village' : people <= 5000 ? 'large' : 'exceptional';
	if (!record(demand) || !exact(demand, ['population', 'source', 'band']) || !Number.isSafeInteger(demand.population) || people < 1 || people > 10000
		|| !record(accepted) || demand.population !== accepted.value || demand.source !== accepted.source || !['lore', 'provisional', 'region', 'default'].includes(String(demand.source)) || demand.band !== band) fail('layer has an invalid demand.');
	const activity = (v: unknown) => v === null || v !== 'mixed' && (VILLAGE_LIVELIHOODS as readonly unknown[]).includes(v);
	if (!record(composition) || !exact(composition, ['form', 'livelihood', 'supporting', 'secondary']) || !(VILLAGE_FORMS as readonly unknown[]).includes(composition.form) || !(VILLAGE_LIVELIHOODS as readonly unknown[]).includes(composition.livelihood)
		|| !activity(composition.supporting) || !activity(composition.secondary) || composition.supporting !== null && composition.supporting === composition.livelihood || (composition.secondary !== null) !== (composition.livelihood === 'mixed')) fail('layer has an invalid composition.');
	if (!['supported', 'limited'].includes(String(value.capability))) fail('layer has an invalid capability.');
	for (const key of ['disclosures', 'shortfalls'] as const) { const list = value[key]; if (!Array.isArray(list) || list.length > MOST.notes || !list.every(s => typeof s === 'string' && s.length > 0 && s.length <= MOST.note)) fail(`layer has invalid ${key}.`); }
	const s = value.structure;
	if (!record(s) || !exact(s, ['clusters', 'holdings', 'sites', 'nodes', 'routes', 'landUse', 'landmarks'], ['palisade']) || !['clusters', 'holdings', 'sites', 'nodes', 'routes', 'landUse', 'landmarks'].every(key => Array.isArray(s[key]))) fail('structure has an unsupported shape.');
	const S = s as VillageStructure;
	let points = 0;
	const point = (p: unknown): p is MapPoint => Array.isArray(p) && p.length === 2 && typeof p[0] === 'number' && typeof p[1] === 'number' && Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[0] >= -.5 && p[1] >= -.5 && p[0] <= W + .5 && p[1] <= H + .5 && ++points <= MOST.points;
	const ring = (r: unknown, least = 3): r is MapPoint[] => Array.isArray(r) && r.length >= least && r.every(point);
	const areas = (list: unknown): boolean => Array.isArray(list) && list.every(a => record(a) && exact(a, ['outer', 'holes']) && ring(a.outer) && Array.isArray(a.holes) && a.holes.every(h => ring(h)));
	const units = S.clusters.length + S.holdings.length + S.sites.length + S.nodes.length + S.routes.length + S.landUse.length + S.landmarks.length;
	if (units > MOST.units) fail('structure is larger than any supported village.');
	const ids = (list: readonly { id: unknown }[], prefix: string) => { const out = new Set<string>(); for (const unit of list) { if (!record(unit) || typeof unit.id !== 'string' || !unit.id.startsWith(prefix)) fail('structure has an invalid identity.'); registerId(unit.id); out.add(unit.id as string); } return out; };
	const clusters = ids(S.clusters, 'vc-'), holdings = ids(S.holdings, 'vh-'), sites = ids(S.sites, 'va-'), nodes = ids(S.nodes, 'vn-'), routes = ids(S.routes, 'vr-'), landUse = ids(S.landUse, 'vl-'); ids(S.landmarks, 'vk-');
	for (const c of S.clusters) if (!exact(c as unknown as Record<string, unknown>, ['id', 'kind', 'centre', 'holdings', 'sites', 'outline']) || !(VILLAGE_CLUSTER_KINDS as readonly string[]).includes(c.kind) || !point(c.centre) || !Array.isArray(c.holdings) || !c.holdings.every(h => holdings.has(h)) || !Array.isArray(c.sites) || !c.sites.every(h => sites.has(h)) || !areas(c.outline)) fail('structure has an invalid cluster.');
	for (const h of S.holdings) if (!exact(h as unknown as Record<string, unknown>, ['id', 'kind', 'cluster', 'households', 'front', 'frontage', 'ring']) || !(VILLAGE_HOLDING_KINDS as readonly string[]).includes(h.kind) || !clusters.has(h.cluster)
		|| !Number.isSafeInteger(h.households) || h.households < 0 || h.households > 4 || !routes.has(h.front) || !ring(h.ring, 3) || h.ring.length > MOST.lot
		|| !Number.isSafeInteger(h.frontage) || h.frontage < 2 || h.frontage >= h.ring.length || !simpleRing(h.ring)) fail('structure has an invalid holding.');
	for (const h of S.sites) {
		if (!exact(h as unknown as Record<string, unknown>, ['id', 'kind', 'cluster', 'households', 'front', 'frontage', 'ring', 'buildings', 'access', 'court'])
			|| !['frontage', 'row', 'court'].includes(h.kind) || !clusters.has(h.cluster) || !routes.has(h.front)
			|| !Number.isSafeInteger(h.households) || h.households < 1 || h.households > 8 || h.kind === 'frontage' && h.households !== 1 || h.kind === 'row' && h.households < 2 || h.kind === 'court' && h.households < 2
			|| !ring(h.ring) || h.ring.length > MOST.lot || !simpleRing(h.ring) || !Number.isSafeInteger(h.frontage) || h.frontage < 2 || h.frontage >= h.ring.length
			|| !Array.isArray(h.buildings) || h.buildings.length !== h.households || !h.buildings.every(b => ring(b, 4) && b.length === 4 && simpleRing(b) && dwellingArea(b) >= 24 && dwellingArea(b) <= 200 && insideLine([...b, b[0]!], h.ring))
			|| !Array.isArray(h.access) || h.access.length !== h.buildings.length || !h.access.every(p => ring(p, 2) && p.length <= 6 && insideLine(p, h.ring))
			|| (h.kind === 'court' ? !ring(h.court) || h.court.length > 16 || !simpleRing(h.court) || !insideLine([...h.court, h.court[0]!], h.ring) : h.court !== null)) fail('structure has an invalid accommodation site.');
		for (let j = 0; j < h.buildings.length; j++) {
			const p = h.access[j]!, b = h.buildings[j]!, end = p[p.length - 1]!, start = p[0]!, front = h.ring.slice(0, h.frontage);
			if (!b.some((a, k) => distanceToEdge(end, a, b[(k + 1) % b.length]!) <= .2)
				|| !front.some((a, k) => k + 1 < front.length && distanceToEdge(start, a, front[k + 1]!) <= .2)) fail('structure has an invalid accommodation door.');
			for (let k = 0; k < h.buildings.length; k++) if (k !== j) {
				const other = h.buildings[k]!, centre: MapPoint = [b.reduce((n, p) => n + p[0], 0) / 4, b.reduce((n, p) => n + p[1], 0) / 4];
				if (entersBuilding([...b, b[0]!], other) || entersBuilding([...other, other[0]!], b) || insidePoint(centre, other, -1)) fail('structure has overlapping accommodation buildings.');
				if (entersBuilding(p, other)) fail('structure has obstructed accommodation access.');
			}
		}
	}
	// Membership is reciprocal and unique; capacity counts occupied arrangements rather than parcels.
	for (const c of S.clusters) for (const key of ['holdings', 'sites'] as const) {
		if (new Set(c[key]).size !== c[key].length || c[key].some(id => S[key].find(h => h.id === id)?.cluster !== c.id)) fail('structure has inconsistent cluster membership.');
	}
	for (const h of [...S.holdings, ...S.sites]) if (!S.clusters.find(c => c.id === h.cluster)?.[h.id.startsWith('va-') ? 'sites' : 'holdings'].includes(h.id)) fail('structure has inconsistent cluster membership.');
	if ([...S.holdings, ...S.sites].reduce((n, h) => n + h.households, 0) > Math.max(2, Math.round(Number((demand as Record<string, unknown>).population) / 4.6))) fail('structure exceeds its household demand.');
	for (const n of S.nodes) if (!exact(n as unknown as Record<string, unknown>, ['id', 'p', 'role']) || !point(n.p) || !['junction', 'end', 'entrance', 'joint'].includes(n.role)) fail('structure has an invalid route node.');
	for (const r of S.routes) if (!exact(r as unknown as Record<string, unknown>, ['id', 'class', 'a', 'b', 'points'], ['road', 'roadClass', 'crossing', 'local']) || !(VILLAGE_ROUTE_CLASSES as readonly string[]).includes(r.class) || !nodes.has(r.a) || !nodes.has(r.b) || !ring(r.points, 2)
		|| (r.class === 'road') !== (typeof r.road === 'string' && ['primary', 'secondary', 'trail'].includes(String(r.roadClass))) || r.crossing !== undefined && !['inherited', 'ford'].includes(r.crossing) || r.crossing === 'inherited' && (r.class !== 'road' || r.local) || r.local !== undefined && (r.local !== true || r.class !== 'road')) fail('structure has an invalid route section.');
	if (S.palisade !== undefined) {
		const wall = S.palisade;
		if (!record(wall) || !exact(wall, ['ring', 'members', 'gates']) || !ring(wall.ring) || wall.ring.length > 128 || !simpleRing(wall.ring)
			|| !Array.isArray(wall.gates) || wall.gates.length > 256) fail('structure has an invalid palisade.');
		if (!Array.isArray(wall.members) || !wall.members.length || wall.members.length > MOST.units || new Set(wall.members).size !== wall.members.length || !wall.members.every(id => holdings.has(id) || sites.has(id))) fail('structure has invalid palisade members.');
		const coreMembers = new Set(wall.members), occupants = [...S.holdings, ...S.sites];
		const defended = occupants.filter(h => coreMembers.has(h.id)).reduce((n, h) => n + h.households, 0);
		// Most of the village, or for a village spread over several places at least a third of those living at its core.
		const nucleus = new Set(S.clusters.filter(c => c.kind === 'nucleus').map(c => c.id)), core = occupants.filter(h => nucleus.has(h.cluster)), people = (list: readonly { households: number }[]) => list.reduce((n, h) => n + h.households, 0);
		if (!defended || defended < people(occupants) * .55 && people(core.filter(h => coreMembers.has(h.id))) < people(core) * .33) fail('palisade members do not represent the inhabited core.');
		for (const gate of wall.gates) {
			if (!record(gate) || !exact(gate, ['route', 'point', 'width']) || !routes.has(gate.route) || !point(gate.point)
				|| !Number.isFinite(gate.width) || gate.width < 3 || gate.width > 30) fail('structure has an invalid palisade gate.');
			const route = S.routes.find(r => r.id === gate.route)!;
			if (!wall.ring.some((p, k) => distanceToEdge(gate.point, p, wall.ring[(k + 1) % wall.ring.length]!) < .02)
				|| !route.points.some((p, k) => k + 1 < route.points.length && distanceToEdge(gate.point, p, route.points[k + 1]!) < .02)) fail('structure has a detached palisade gate.');
			const width = route.class === 'road' ? { primary: 7, secondary: 5.5, trail: 4 }[route.roadClass!] : { street: 5, lane: 3.5, drove: 6, track: 2.5 }[route.class];
			const wideEnough = route.points.some((a, j) => {
				const b = route.points[j + 1]; if (!b || distanceToEdge(gate.point, a, b) > .02) return false;
				return wall.ring.some((p, k) => {
					const q = wall.ring[(k + 1) % wall.ring.length]!; if (distanceToEdge(gate.point, p, q) > .02) return false;
					const sine = Math.abs((b[0] - a[0]) * (q[1] - p[1]) - (b[1] - a[1]) * (q[0] - p[0])) / (Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(q[0] - p[0], q[1] - p[1]) || 1);
					return gate.width + .02 >= (width + 3) / Math.max(.05, sine);
				});
			});
			if (!wideEnough) fail('structure has a palisade gate too narrow for its route.');
		}
		for (const route of S.routes) for (let j = 0; j + 1 < route.points.length; j++) for (let k = 0; k < wall.ring.length; k++) {
			const a = route.points[j]!, b = route.points[j + 1]!, p = wall.ring[k]!, q = wall.ring[(k + 1) % wall.ring.length]!;
			const dx = b[0] - a[0], dy = b[1] - a[1], ex = q[0] - p[0], ey = q[1] - p[1], den = dx * ey - dy * ex;
			if (Math.abs(den) < 1e-9) continue;
			const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / den, u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / den;
			if (t < 0 || t > 1 || u < 0 || u > 1) continue;
			if (!wall.gates.some(g => g.route === route.id && Math.hypot(g.point[0] - a[0] - dx * t, g.point[1] - a[1] - dy * t) < .02)) fail('structure has an ungated palisade crossing.');
		}
		for (const h of [...S.holdings, ...S.sites]) {
			if (coreMembers.has(h.id) && (!insideLine([...h.ring, h.ring[0]!], wall.ring) || h.ring.some(p => wall.ring.some((a, k) => distanceToEdge(p, a, wall.ring[(k + 1) % wall.ring.length]!) < 15)))) fail('palisade does not clear its core.');
			for (let k = 0; k < wall.ring.length; k++) if (entersBuilding([wall.ring[k]!, wall.ring[(k + 1) % wall.ring.length]!], h.ring)) fail('palisade crosses occupied ground.');
		}
	}
	for (const u of S.landUse) { const arable = u.use === 'arable';
		if (!exact(u as unknown as Record<string, unknown>, ['id', 'use', 'areas'], arable ? ['field', 'fallow', 'dir'] : []) || !(VILLAGE_LAND_USES as readonly string[]).includes(u.use) || !areas(u.areas)
			|| arable && (!['A', 'B', 'C'].includes(String(u.field)) || typeof u.fallow !== 'boolean' || typeof u.dir !== 'number' || !Number.isFinite(u.dir) || u.dir < 0 || u.dir > Math.PI)) fail('structure has an invalid land-use unit.'); }
	for (const m of S.landmarks) if (!exact(m as unknown as Record<string, unknown>, ['id', 'kind', 'point'], ['holding', 'landUse', 'route']) || !(VILLAGE_LANDMARKS as readonly string[]).includes(m.kind) || !point(m.point)
		|| [m.holding, m.landUse, m.route].filter(v => v !== undefined).length !== 1 || m.holding !== undefined && !holdings.has(m.holding) || m.landUse !== undefined && !landUse.has(m.landUse)
		|| m.route !== undefined && (m.kind !== 'bridge' || !routes.has(m.route))) fail('structure has an invalid landmark.');
}
