import type { MapDocument, MapPoint } from '../maps-model';
import { signedArea, type PolygonArea } from '../landscape/maps-v2-mesh';
import { validAreas } from '../landscape/maps-v2-validation';
import { cityDryLandAreas, onCityLand, validCityPier } from './generation/maps-city-shores';
import { acceptSettlement, buildableKm2, CITY_DISTRICT_ROLES, CITY_INSTITUTIONS, CITY_LIMITS, cityEnvironment, effectivePopulation, lockParameter, suggestProfile, type CityDistrictRole, type CityInstitution, type CityProfile, type CityProfileDraft } from './maps-city-profile';

/** The municipal semantic area of a City map: the ground the City itself is, as its own map delineates it. It is held by the
 * City map's optional `municipal` layer and is no Region administrative subdivision: it claims no mesh cells, belongs to no
 * `MapAreas` topology and is no map object, so it can never be listed as an administrative or semantic area of its Region.
 * `boundary` is free geometry in the City map's own coordinates, in one or several parts, and is empty until the City map
 * delineates it: generating the `urban` layer does, around the built-up ground and the undeveloped land beside it. The City's point on its Region stays its identity and continuity anchor (`maps-continuity.ts`); this area
 * is the additional representation, found through that same binding and never through a title or a Lore path. */
export interface MunicipalArea { version: 1; /** Stable within its City map, whatever its boundary becomes. */ id: string; role: 'municipal'; boundary: PolygonArea[]; }
export const MUNICIPAL_AREA_ID = 'municipal-area';
/** A City map's municipal area, or null while it has none. */
export function municipalArea(doc: Pick<MapDocument, 'layers'>): MunicipalArea | null { return doc.layers.find(layer => layer.kind === 'municipal')?.municipal ?? null; }
/** Strict load boundary. Nothing is repaired or defaulted; `registerId` is the document's one ID registry, so the area's
 * identity cannot be an object's, a layer's or a feature's. */
export function validateMunicipal(doc: MapDocument, registerId: (id: unknown) => void): void {
	const fail = (message: string): never => { throw new Error(`Map needs repair: municipal area ${message}`); };
	for (const layer of doc.layers) {
		if (layer.kind !== 'municipal') continue;
		const area: unknown = layer.municipal;
		if (!area || typeof area !== 'object' || Array.isArray(area)) fail('is missing from its layer.');
		const value = area as Record<string, unknown>;
		if (Object.keys(value).some(key => !['version', 'id', 'role', 'boundary'].includes(key)) || value.version !== 1 || value.role !== 'municipal') fail('has an unsupported shape.');
		registerId(value.id);
		if (!Array.isArray(value.boundary) || value.boundary.length && !validAreas(value.boundary)) fail('has an invalid boundary.');
		if (layer.features.length || layer.simulation !== undefined || layer.areas !== undefined || layer.routes !== undefined || layer.partition !== undefined) fail('shares its layer with other geometry.');
	}
}
/** People per square kilometre of built-up ground a premodern settlement is sized for before it has a profile of its own. */
const CITY_DENSITY = 12000;
/** What a City frame is sized for. Before a City has a profile only `population` and `surroundings` are known and the
 * nominal density stands in; an accepted profile gives its density, the built-up ground it asks for and how much lies
 * around that ground. Nothing here says whether a settlement is a City or a Village. */
export interface CityFrameNeed { population?: number; density?: number; /** Built-up ground asked for; without it, population over density. */ builtUpKm2?: number; surroundings: boolean;
	/** The need is an accepted profile's: the frame is drawn close around the City it describes. */ profiled?: boolean;
	suburbs?: CityProfile['suburbs']; farmland?: CityProfile['farmland']; hamlets?: CityProfile['hamlets']; }
/** A frame for a City and, when it does not lie centred on the City's point, where that point lies in it (`anchorKm`, kilometres from the top-left corner). */
export interface CityFrameSuggestion { frameKm: [number, number]; anchorKm?: [number, number]; }
/** Frame heights across the built-up ground: the settlement with a geographical margin, and with the countryside around it. */
const FRAME_ALONE = 1.8, FRAME_SURROUNDED = 3.2;
/** The same for an accepted profile, whose built-up ground is known: the municipal ground with a margin, and with a belt of
 * countryside. The owner rejected a resized frame that showed most of a Region around a small City: the City is the subject. */
const PROFILE_ALONE = 1.35, PROFILE_SURROUNDED = 1.7;
/** The belt of near countryside around a profiled City (Stage 4.5, owner decision 9.1): about one built-up radius wide on each
 * side, at least `min` and at most `max` kilometres, so the frame holds the City's farmland and the City stays its subject.
 * `most` bounds the frame's height in built-up diameters, so the least belt never makes a small town a speck: built-up ground
 * stays about a quarter to a half of the frame's width. */
export const CITY_BELT = { radii: 1, min: .5, max: 3, most: 2.9 } as const;
/** The physical frame (width, height in kilometres, whole metres) a settlement asks for on open ground: its built-up ground
 * with room to grow irregularly and a margin around it, the municipal ground its suburbs take, and with `surroundings` the
 * farms, hamlets and countryside as well. Always 4:3; what the ground makes of it is `fitCityFrame`'s to say. A need
 * with a population and a surroundings choice only gives exactly the frame a new City map has always been given; an
 * accepted profile's need (`profiled`) gives a closer frame, in which the City is most of what is shown: without surroundings
 * the municipal ground with a margin, and with them that ground and the belt of `CITY_BELT` on every side, wider or narrower
 * for the farmland and hamlets the profile asks for. */
export function cityFrameKm(need: CityFrameNeed): [number, number] {
	const people = need.population !== undefined && Number.isSafeInteger(need.population) && need.population > 0 ? need.population : 5000;
	const builtUp = need.builtUpKm2 !== undefined && need.builtUpKm2 > 0 ? need.builtUpKm2 : people / (need.density !== undefined && need.density > 0 ? need.density : CITY_DENSITY);
	// The municipal ground beyond the streets, then what lies around the City. The middle choice of each is the nominal frame.
	const scale = need.profiled ? .5 : 1, around = ((need.suburbs === 'none' ? -.15 : need.suburbs === 'extensive' ? .3 : 0)
		+ (need.surroundings ? (need.farmland === 'none' ? -.6 : need.farmland === 'extensive' ? .6 : 0) + (need.hamlets === 'many' ? .3 : 0) : 0)) * scale;
	const base = need.profiled ? need.surroundings ? PROFILE_SURROUNDED : PROFILE_ALONE : need.surroundings ? FRAME_SURROUNDED : FRAME_ALONE;
	const across = 2 * Math.sqrt(Math.max(.05, builtUp) / Math.PI);
	if (need.profiled && need.surroundings) {
		const wide = CITY_BELT.radii + (need.farmland === 'none' ? -.1 : need.farmland === 'extensive' ? .2 : 0) + (need.hamlets === 'many' ? .1 : 0), belt = Math.min(CITY_BELT.max, Math.max(CITY_BELT.min, across / 2 * wide));
		const municipal = across * (PROFILE_ALONE + (need.suburbs === 'none' ? -.075 : need.suburbs === 'extensive' ? .15 : 0)), high = Math.min(60, Math.max(.75, Math.min(municipal + 2 * belt, Math.max(across * CITY_BELT.most, municipal))));
		return [Math.ceil(high * 4 / 3 * 1000) / 1000, Math.ceil(high * 1000) / 1000];
	}
	const height = Math.min(60, Math.max(.75, across * (base + around)));
	return [Math.ceil(height * 4 / 3 * 1000) / 1000, Math.ceil(height * 1000) / 1000];
}
/** The frame suggested for a City of this population before it has a profile: `cityFrameKm` at the nominal density. */
export function suggestedCityKm(population: number | undefined, surroundings = true): [number, number] { return cityFrameKm({ ...(population === undefined ? {} : { population }), surroundings }); }
/** What a City map's frame is sized for now: its accepted profile's population (explicit Lore Population first), density
 * and built-up area with its surroundings choices, or null while the map has no accepted profile and Lore gives no
 * population, when there is nothing to size a frame from but the frame itself. The built-up ground asked for is the
 * author's own area where that is locked, and otherwise what the population needs at the profile's density: an accepted
 * area that a small frame capped does not hold the next frame down to that size. */
export function settlementFrameNeed(doc: Pick<MapDocument, 'generator'>, lorePopulation?: number): CityFrameNeed | null {
	const config = doc.generator.v2, recipe = config?.recipe, held = config?.settlement, surroundings = recipe?.scale === 'city' ? recipe.surroundings : true;
	if (!held) return lorePopulation !== undefined && Number.isSafeInteger(lorePopulation) && lorePopulation > 0 ? { population: lorePopulation, surroundings } : null;
	const v = held.profile, population = effectivePopulation(v, lorePopulation);
	const builtUpKm2 = held.locked.includes('areaKm2') ? v.areaKm2 : Math.min(CITY_LIMITS.areaKm2.max, Math.max(CITY_LIMITS.areaKm2.min, Math.max(1, population) / v.density));
	return { population, density: v.density, builtUpKm2, surroundings, profiled: true, suburbs: v.suburbs, farmland: v.farmland, hamlets: v.hamlets };
}
/** A resized City map's accepted settlement on its new frame. A built-up area the author fixed is theirs and the settlement
 * is kept exactly. One that follows population and density follows them in the new frame, where an earlier, smaller frame
 * may have capped it, and the statistics are derived again for it and the new ground: otherwise the City would be laid out
 * at its old size inside a frame made for its new one. Seed, roll, locks and every other parameter are kept. */
export function refitSettlement(doc: Pick<MapDocument, 'generator' | 'layers'>, lorePopulation?: number, /** A map that is being created: its first profile is accepted for the ground of the frame it ends in, whatever changed. */ always = false): void {
	const config = doc.generator.v2, held = config?.settlement; if (!config || !held || held.locked.includes('areaKm2') && !always) return;
	const environment = cityEnvironment(doc), draft = lockParameter({ seed: held.seed, roll: held.roll, profile: held.profile, locked: held.locked }, 'areaKm2', held.locked.includes('areaKm2'), environment, lorePopulation);
	if (always || draft.profile.areaKm2 !== held.profile.areaKm2) config.settlement = acceptSettlement(draft, environment, lorePopulation);
}
/** How far the middle of a City map's built-up ground lies from the middle of its frame: the larger of the two shares of the
 * frame's sides, 0 without streets. Geographical founding and growth determine the
 * actual occupied ground; this only measures the result. */
export function cityOffCentre(doc: Pick<MapDocument, 'layers'>): number {
	const urban = urbanGeometry(doc); if (!urban) return 0;
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const area of urban.builtUp) for (const [x, y] of area.outer) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
	const off = [(x0 + x1) / 2 - .5, (y0 + y1) / 2 - .5]; return off.every(Number.isFinite) ? Math.max(Math.abs(off[0]!), Math.abs(off[1]!)) : 0;
}
/** Whether a City map's frame holds its accepted profile. It does not when the built-up ground the profile asks for is
 * more than the frame has land to build on: the bound that caps a suggested built-up area (`buildableKm2`). A frame that is
 * larger than the profile needs, or shaped otherwise, fits: nothing is wrong with it, and it is resized only when the
 * author asks. Derived, never stored. */
export function cityFrameFit(doc: Pick<MapDocument, 'generator' | 'layers'>, lorePopulation?: number): { fits: boolean; /** Built-up ground asked for and what the frame can hold, km². */ builtUpKm2: number; buildableKm2: number } {
	const need = settlementFrameNeed(doc, lorePopulation), extent = doc.generator.v2?.recipe.extent;
	if (!need?.builtUpKm2 || !extent || !doc.generator.v2?.settlement) return { fits: true, builtUpKm2: 0, buildableKm2: 0 };
	const buildable = buildableKm2(cityEnvironment(doc));
	return { fits: need.builtUpKm2 <= buildable * 1.02, builtUpKm2: Math.round(need.builtUpKm2 * 1000) / 1000, buildableKm2: Math.round(buildable * 1000) / 1000 };
}
/** The Region's ground at one place near a City, as the frame fitting reads it: kilometres east (`x`) and south (`y`) of
 * the City's point, whether it is dry land (no sea, no lake), and the Region's relief there. */
export interface CityGroundSample { x: number; y: number; land: boolean; height: number; landComponent?: number; }
/** Relief, in the Region's height units, at which ground is half as suitable as ground level with the City. */
const FRAME_RELIEF = .08;
/** The share of the ground read that must be suitable for a frame to stay as it is, and how little change is no change. */
const FRAME_OPEN = .9, FRAME_STRETCH = .12, FRAME_SHIFT = .06;
/** How far a frame may stretch from 4:3, the aspects it may take, and how near an edge the City's point may come. */
const FRAME_MAX_STRETCH = 2.25, FRAME_MAX_ASPECT = 3, FRAME_EDGE = .4;
/** A frame of the same ground area fitted to the ground around the City. Where sea, lakes or relief leave the City less
 * usable ground on one side, the frame is **elongated** along the ground that remains (a shore, a valley floor) and
 * **shifted** toward it, so the City's point lies off-centre and `anchorKm` records where. The point always stays inside
 * the central fifth of the frame: a broad terrain centroid must not push the actual settlement against a map edge.
 * This is the provisional Region-ground fit; whole linked generation then follows
 * actual geographical founding (`maps-city-frame.ts`). A coastal City keeps its water and room for its historical growth. Open ground returns `baseKm`
 * unchanged and no anchor: exactly the centred 4:3 frame. Frames are axis-aligned, so ground that runs diagonally is not
 * followed. Pure and deterministic; `ground` is a bounded reading (`cityGround`). */
export function fitCityFrame(baseKm: readonly [number, number], ground: readonly CityGroundSample[], limits: { minKm: number; maxKm: number } = { minKm: .5, maxKm: 80 }): CityFrameSuggestion {
	const base: CityFrameSuggestion = { frameKm: [baseKm[0], baseKm[1]] };
	if (ground.length < 9) return base;
    const holdings=new Map<number,number>();
    for(const s of ground)if(s.land&&s.landComponent!==undefined&&s.landComponent>=0&&Math.abs(s.x)<=baseKm[0]/2&&Math.abs(s.y)<=baseKm[1]/2)holdings.set(s.landComponent,(holdings.get(s.landComponent)??0)+1);
    // Keep genuine nearby separated holdings in view. A centroid shift toward
    // the larger island must not discard the second body that this frame holds.
    if([...holdings.values()].filter(n=>n>=4).length>=2)return base;
    const nearby=new Map<number,{x:number;y:number;n:number}>();
    for(const s of ground)if(s.land&&s.landComponent!==undefined&&s.landComponent>=0){const h=nearby.get(s.landComponent)??{x:0,y:0,n:0};h.x+=s.x;h.y+=s.y;h.n++;nearby.set(s.landComponent,h);}
    const bodies=[...nearby.values()].filter(h=>h.n>=4).sort((a,b)=>b.n-a.n).slice(0,3).map(h=>({x:h.x/h.n,y:h.y/h.n}));
    if(bodies.length>=2) {
        const dx=Math.max(...bodies.map(p=>p.x))-Math.min(...bodies.map(p=>p.x)),dy=Math.max(...bodies.map(p=>p.y))-Math.min(...bodies.map(p=>p.y)),area=baseKm[0]*baseKm[1],low=Math.max(1/3,area/limits.maxKm**2,limits.minKm**2/area),high=Math.min(3,limits.maxKm**2/area,area/limits.minKm**2),aspect=Math.max(low,Math.min(high,dx/Math.max(.01,dy)));
        const frameKm:[number,number]=[Math.ceil(Math.sqrt(area*aspect)*1000)/1000,Math.ceil(Math.sqrt(area/aspect)*1000)/1000];
        const cx=bodies.reduce((s,p)=>s+p.x,0)/bodies.length,cy=bodies.reduce((s,p)=>s+p.y,0)/bodies.length;
        const anchorKm=frameKm.map((v,k)=>Math.round((v/2-Math.max(-v*.1,Math.min(v*.1,k?cy:cx)))*1000)/1000) as [number,number];
        return {frameKm,anchorKm};
    }
	const centre = ground.reduce((best, s) => s.x * s.x + s.y * s.y < best.x * best.x + best.y * best.y ? s : best);
	const weights = ground.map(s => s.land ? 1 / (1 + ((s.height - centre.height) / FRAME_RELIEF) ** 2) : 0), total = weights.reduce((sum, w) => sum + w, 0), n = ground.length;
	if (!(total > 0) || total / n >= FRAME_OPEN) return base;
	const mean = (of: (s: CityGroundSample) => number, weighted: boolean) => ground.reduce((sum, s, i) => sum + of(s) * (weighted ? weights[i]! : 1), 0) / (weighted ? total : n);
	const mx = mean(s => s.x, true), my = mean(s => s.y, true), ax = mean(s => s.x, false), ay = mean(s => s.y, false);
	// How the usable ground is spread, against how all the ground read is: a reading cut short by the Region's edge says nothing by itself.
	const spread = (vx: number, vy: number, wx: number, wy: number) => vx > 0 && vy > 0 && wx > 0 && wy > 0 ? Math.sqrt(vx / wx / (vy / wy)) : 1;
	let stretch = spread(mean(s => (s.x - mx) ** 2, true), mean(s => (s.y - my) ** 2, true), mean(s => (s.x - ax) ** 2, false), mean(s => (s.y - ay) ** 2, false));
	stretch = !Number.isFinite(stretch) || Math.abs(Math.log(stretch)) < FRAME_STRETCH ? 1 : Math.min(FRAME_MAX_STRETCH, Math.max(1 / FRAME_MAX_STRETCH, stretch));
	const metres = (v: number) => Math.ceil(Math.min(limits.maxKm, Math.max(limits.minKm, .75, v)) * 1000 - 1e-6) / 1000;
	const aspect = Math.min(FRAME_MAX_ASPECT, Math.max(1 / FRAME_MAX_ASPECT, baseKm[0] / baseKm[1] * stretch)), area = baseKm[0] * baseKm[1];
	const frameKm: [number, number] = stretch === 1 ? [baseKm[0], baseKm[1]] : [metres(Math.sqrt(area * aspect)), metres(Math.sqrt(area / aspect))];
	// Toward where the usable ground lies, in whole metres, and never so far that the City's point nears an edge.
	const shift = (k: 0 | 1, toward: number) => { const most = (.5 - FRAME_EDGE) * frameKm[k], by = Math.min(most, Math.max(-most, toward)); return Math.abs(by) < FRAME_SHIFT * frameKm[k] ? 0 : Math.round(by * 1000) / 1000; };
	const sx = shift(0, mx - ax), sy = shift(1, my - ay);
	return { frameKm, ...(sx || sy ? { anchorKm: [Math.round((frameKm[0] / 2 - sx) * 1000) / 1000, Math.round((frameKm[1] / 2 - sy) * 1000) / 1000] as [number, number] } : {}) };
}
/** The height of the 4:3 frame that covers the same ground as this one: a frame's own height while it is 4:3, as every frame was before one could be elongated. */
export function frameHeightKm(extent: { widthKm: number; heightKm: number }): number {
	return Math.abs(extent.widthKm - Math.ceil(extent.heightKm * 4 / 3 * 1000) / 1000) < 2e-3 ? extent.heightKm : Math.sqrt(extent.widthKm * extent.heightKm * 3 / 4);
}
/** The population a frame of this height was sized for, to two figures: the reverse of `suggestedCityKm`. Only a provisional
 * starting figure for a City map accepted before it had a profile; it is never an authority and never written anywhere. */
export function framePopulation(heightKm: number, surroundings = true): number {
	const across = heightKm / (surroundings ? 3.2 : 1.8), people = Math.max(100, Math.PI * (across / 2) ** 2 * CITY_DENSITY), unit = Math.pow(10, Math.floor(Math.log10(people)) - 1);
	return Math.round(people / unit) * unit;
}
/** What the profile dialog starts from: the accepted profile as it is, or for a City map that has none yet the first
 * suggestion for its ground. That suggestion is seeded by the map's stable identity and is stored only when accepted. */
export function profileDraft(doc: Pick<MapDocument, 'mapId' | 'generator' | 'layers'>, lorePopulation?: number): CityProfileDraft {
	const held = doc.generator.v2?.settlement, recipe = doc.generator.v2?.recipe;
	if (held) return { seed: held.seed, roll: held.roll, profile: structuredClone(held.profile), locked: [...held.locked] };
	return suggestProfile(doc.mapId, cityEnvironment(doc), framePopulation(recipe ? frameHeightKm(recipe.extent) : 3, recipe?.scale === 'city' ? recipe.surroundings : true), lorePopulation);
}
/** Approved Lab topology, in the accepted City's normalized physical frame.
 * Blocks are the Lab's bounded graph faces. Neighbourhood areas are independent
 * coverage contours, and public reservations have their own polygons rather than
 * fabricated block references. Generated quarters bind many-to-one to accepted
 * statistical districts; geometry never changes population or profile seeds.
 * `builtUp` is actual served development, including roads and public ground.
 * Walls/gates retain their actual positions, independently of street vertices.
 * `layout` refuses superseded disposable City files; there is one current format. */
export const URBAN_SPACES = ['market', 'square', 'civic', 'clearance'] as const;
export type UrbanSpace = typeof URBAN_SPACES[number];
interface UrbanFeatures {
	points: number[]; districts: { id: string; role: CityDistrictRole; statistical: string; name: string }[]; centres: { id: string; role: CityDistrictRole; node: number; access: number; identity?: 'principal' | 'secondary' | 'access'; name?: string; /** Later district nucleus, distinct from the reviewed historical foundations. */ phase?: 2 }[];
	streets: { id: string; class: 'road' | 'main'; nodes: number[]; road?: string }[]; ways: { street: number[]; lane: number[] };
	entrances: { id: string; node: number; street: string; road: string }[]; bridges: { id: string; nodes: number[] }[];
	walls: { id: string; nodes: number[]; closed: boolean }[]; gates: { id: string; node: number; wall: string; kind?: 'water' }[];
	institutions: { id: string; kind: CityInstitution; nodes: number[] }[]; builtUp: PolygonArea[];
}
export interface UrbanNeighbourhood { id: string; areas: PolygonArea[]; district: number; character: string; episode: number; blocks: number; }
/** The stored land use of a City's frame: `use[k]` is furlong `k`'s use, an index of `COUNTRYSIDE_USES`, and `system[k]` the
 * field system of a furlong of arable, an index of `FIELD_SYSTEMS`, or `NO_FIELD_SYSTEM` for every other furlong. */
export interface UrbanCountryside { cols: number; rows: number; use: number[]; system: number[]; }
export const NO_FIELD_SYSTEM = 255;
/** A place of rural settlement: where it stands on the rural network. */
export interface RuralSite { id: string; node: number; }
/** Defensive organization: the `town` itself, a separate `citadel`, or a defended
 * institutional/approach `precinct`. Every real crossing has a gate; open runs
 * have explicit natural or fortified terminations. */
export const URBAN_WALLS = ['town', 'citadel', 'precinct'] as const;
export type UrbanWallKind = typeof URBAN_WALLS[number];
/** A wall of graph-derived geometry. `towers` is how many stand along it, evenly spaced from its first point (`wallTowers`). */
/** `glacis` is the width in metres of the open defensive ground kept outside the wall, where its fortification has one. */
/** `crossings` are the sides of the course that stand over a stream or river: `at` is the side from `nodes[at]` to the next node,
 * a `culvert` an arch under the unbroken wall and a `water-gate` the wall carried over the river between two towers. A river too
 * wide to span has no crossing: the course is an open run that ends at a `tower` on the bank. */
export const URBAN_WALL_ENDS = ['bank', 'bastion', 'tower'] as const;
export type UrbanWallEnd = typeof URBAN_WALL_ENDS[number];
export const URBAN_WALL_CROSSINGS = ['culvert', 'water-gate'] as const;
export interface UrbanWallCrossing { at: number; kind: typeof URBAN_WALL_CROSSINGS[number]; }
export const MAX_URBAN_WALL_CROSSINGS = 32;
export interface UrbanWall { id: string; nodes: number[]; closed: boolean; kind: UrbanWallKind; towers: number; phase?: number; ends?: [UrbanWallEnd, UrbanWallEnd]; glacis?: number; crossings?: UrbanWallCrossing[]; }
export interface UrbanGeometryV3 extends UrbanFeatures {
	version: 3; layout: 'lab-1'; neighbourhoods: UrbanNeighbourhood[]; blocks: number[]; sides: number[]; spaces: { id: string; kind: UrbanSpace; nodes: number[] }[];
	ways: { street: number[]; lane: number[]; rural: number[] }; countryside: UrbanCountryside; hamlets: RuralSite[]; farmsteads: RuralSite[]; fords: { id: string; nodes: [number, number] }[];
	walls: UrbanWall[];
	/** Calibration accepts final `servedHa`. Optional `demandHa` records the earlier block/street-band measure before cleanup. */
	/** `adaptations`: what generation changed to complete this City on its ground (the engine's adaptation ladder), as sentences for the author;
	 * absent where the City was generated as its Profile asks. A record of this layout, never an input to another. */
	development: { seed: number; seedRevision: string; targetHa: number; servedHa: number; grownHa: number; demandHa?: number; adaptations?: string[] };
	/** Built waterfront (Batch F): each a stretch of the built-up ground's edge that lies along the sea, a lake or a navigable river. */
	quays: { id: string; nodes: number[] }[];
	/** Terminal docks: quay access and explicit standing-water identity; dry/wet pairs are not streets or bridges. */
	harbours: { id: string; access: number; water: string; piers: number[] }[];
    /** Limited independent networks on distinct physical boundary polygons. */
    components?: { land: number; centre: string }[];
	/** Spur lanes kept for a purpose (`docs/maps.md`, Roadside development): ribbon or approach frontage, a bare track, or access to a
	 * terminal site at the lane's end. A path along stored ways, owned by a neighbourhood; absent where there is none. */
	roadside?: UrbanRoadside[];
}
export const URBAN_ROADSIDE_SITES = ['mine', 'quarry', 'logging', 'timber', 'mill', 'farmstead'] as const;
export type UrbanRoadsideSite = typeof URBAN_ROADSIDE_SITES[number];
export interface UrbanRoadside { id: string; purpose: 'ribbon' | 'approach' | 'terminal' | 'track'; neighbourhood: string; nodes: number[]; site?: { kind: UrbanRoadsideSite; node: number } }
/** Where the towers of a wall stand, in the map's own coordinates: `towers` of them, evenly spaced along it from its first
 * point (a closed wall's last stretch returns there). Derived from the stored wall alone, so every reader agrees. */
export function wallTowers(urban: Pick<UrbanGeometryV3, 'points'>, wall: Pick<UrbanWall, 'nodes' | 'closed' | 'towers' | 'crossings'>, aspect: number): MapPoint[] { return wallTowerFrames(urban, wall, aspect).map(f => f.at); }
/** The same towers with the direction of the wall course each stands on, as a unit vector in proportion to the ground (x scaled
 * by `aspect`), for presentation that turns a tower with its wall. */
export function wallTowerFrames(urban: Pick<UrbanGeometryV3, 'points'>, wall: Pick<UrbanWall, 'nodes' | 'closed' | 'towers' | 'crossings'>, aspect: number): { at: MapPoint; dir: MapPoint }[] {
	const line = (wall.closed ? [...wall.nodes, wall.nodes[0]!] : wall.nodes).map(n => urbanPoint(urban, n)), out: { at: MapPoint; dir: MapPoint }[] = []; if (wall.towers < 1 || line.length < 2) return out;
	const far = (a: MapPoint, b: MapPoint) => Math.hypot((b[0] - a[0]) * aspect, b[1] - a[1]); let total = 0; for (let i = 1; i < line.length; i++) total += far(line[i - 1]!, line[i]!);
	// The spacing is unchanged by a crossing; a tower whose place falls on a side over water is simply not built.
	const step = total / (wall.closed ? wall.towers : Math.max(1, wall.towers - 1)), wet = new Set(wall.crossings?.map(crossing => crossing.at)); let next = 0, run = 0, placed = 0; if (!(step > 0)) return out;
	for (let i = 1; i < line.length && placed < wall.towers; i++) { const a = line[i - 1]!, b = line[i]!, span = far(a, b), dir: MapPoint = span > 0 ? [(b[0] - a[0]) * aspect / span, (b[1] - a[1]) / span] : [1, 0];
		for (; next <= run + span + 1e-12 && placed < wall.towers; next += step, placed++) { const t = span > 0 ? Math.max(0, Math.min(1, (next - run) / span)) : 0; if (!wet.has(i - 1) || t <= 0 || t >= 1) out.push({ at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], dir }); }
		run += span; }
	return out;
}
export type UrbanGeometry = UrbanGeometryV3;
/** Bounded vector storage for the shared engine's 120 km² demand envelope.
 * Streets/quays have separate collection bounds; other public structures retain
 * their original limits. All geometry/reference checks still run on load. */
const MAX_URBAN_POINTS = 240000, MAX_URBAN_PARTS = 512, MAX_URBAN_STORED = 60000, MAX_URBAN_SIDES = 192, MAX_FURLONGS = 1024, MAX_URBAN_TOWERS = 600, MAX_URBAN_PIERS = 12;
/** A City map's urban geometry, or null while none is generated. */
export function urbanGeometry(doc: Pick<MapDocument, 'layers'>): UrbanGeometry | null { return doc.layers.find(layer => layer.kind === 'urban')?.urban ?? null; }
export function urbanPoint(urban: Pick<UrbanGeometry, 'points'>, node: number): MapPoint { return [urban.points[node * 2]!, urban.points[node * 2 + 1]!]; }
/** The stored polygon blocks as rings of point indexes, with the district each belongs to. */
export function urbanBlocks(urban: UrbanGeometry): { rings: number[][]; district: number[] } {
	const rings: number[][] = [], district: number[] = []; let at = 0, b = 0;
	for (const hood of urban.neighbourhoods) for (let k = 0; k < hood.blocks; k++, b++) { rings.push(urban.blocks.slice(at, at + urban.sides[b]!)); at += urban.sides[b]!; district.push(hood.district); }
	return { rings, district };
}
/** The identity of a stored block of graph-derived geometry: its neighbourhood and its place in it. Derived, so the same block of
 * the same neighbourhood is named alike whether it is stored or derived from the neighbourhood's seed. */
export function urbanBlockId(urban: UrbanGeometryV3, block: number): string {
	let first = 0; for (const hood of urban.neighbourhoods) { if (block < first + hood.blocks) return `${hood.id}-block-${block - first + 1}`; first += hood.blocks; }
	throw new Error('Map needs repair: urban geometry has no such block.');
}
/** Strict load boundary of the `urban` layer. Shape, references and geometry only: whether it still agrees with the accepted
 * settlement is the layer key's to say (`staleLayers`) and `districtBinding`'s to show. */
export function validateUrban(doc: MapDocument, registerId: (id: unknown) => void): void {
	const fail = (message: string): never => { throw new Error(`Map needs repair: urban geometry ${message}`); };
	const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
	const shaped = (v: unknown, keys: readonly string[], optional: readonly string[] = []): v is Record<string, unknown> => record(v) && keys.every(key => v[key] !== undefined) && Object.keys(v).every(key => keys.includes(key) || optional.includes(key));
	const shared = ['version', 'points', 'blocks', 'districts', 'centres', 'streets', 'ways', 'entrances', 'bridges', 'walls', 'gates', 'institutions', 'builtUp'];
	for (const layer of doc.layers) {
		if (layer.kind !== 'urban') continue;
		const u: unknown = layer.urban;
		if (record(u) && u.layout !== 'lab-1') fail('uses superseded City generation. Delete this disposable City map and generate it again.');
		if (!record(u) || u.version !== 3 || !shaped(u, [...shared, 'layout', 'neighbourhoods', 'sides', 'spaces', 'countryside', 'hamlets', 'farmsteads', 'fords', 'quays', 'harbours', 'development'], ['components', 'roadside'])) fail('has an unsupported shape.');
		const value = u as Record<string, unknown>;
		if (layer.features.length || layer.simulation !== undefined || layer.areas !== undefined || layer.routes !== undefined || layer.partition !== undefined || layer.municipal !== undefined) fail('shares its layer with other geometry.');
		const points = value.points, blocks = value.blocks;
		if (!Array.isArray(points) || points.length < 6 || points.length % 2 || points.length > MAX_URBAN_POINTS * 2 || !points.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)) fail('has invalid points.');
		const count = (points as number[]).length / 2, node = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < count, at = (i: number): MapPoint => [(points as number[])[i * 2]!, (points as number[])[i * 2 + 1]!];
		const path = (v: unknown, least: number): v is number[] => Array.isArray(v) && v.length >= least && v.length <= MAX_URBAN_POINTS && v.every(node) && v.every((n, i) => i === 0 || n !== v[i - 1]);
		const pairs = (v: unknown): v is number[] => Array.isArray(v) && v.length % 2 === 0 && v.length <= MAX_URBAN_POINTS * 4 && v.every(node) && v.every((n, i) => i % 2 === 0 || n !== v[i - 1]);
		const list = (v: unknown, most = MAX_URBAN_PARTS): v is unknown[] => Array.isArray(v) && v.length <= most;
		const districts = value.districts;
		if (!list(districts) || !districts.length || districts.length > 256 || !districts.every(item => shaped(item, ['id', 'role', 'statistical', 'name']) && typeof item.statistical === 'string' && /^district-[1-9]\d*$/u.test(item.statistical) && typeof item.name === 'string' && item.name.length <= 120 && typeof item.id === 'string' && /^district-[1-9]\d*$/u.test(item.id) && (CITY_DISTRICT_ROLES as readonly unknown[]).includes(item.role))) fail('has invalid districts.');
		for (const item of districts as { id: string }[]) registerId(item.id);
		const district = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < (districts as unknown[]).length;
		const named = (items: unknown, check: (item: Record<string, unknown>) => boolean, name: string, most = MAX_URBAN_PARTS): Set<string> => {
			if (!list(items, most) || !items.every(item => record(item) && check(item))) fail(`has invalid ${name}.`);
			for (const item of items as { id: unknown }[]) registerId(item.id);
			return new Set((items as { id: string }[]).map(item => item.id));
		};
		let stored = 0, hoodIds = new Set<string>();
		{
			// Graph-derived ground: every neighbourhood a ring with its district and what its blocks are drawn from, every stored
			// block a ring of any number of sides that belongs to exactly one neighbourhood.
			const hoods = value.neighbourhoods, sides = value.sides;
			hoodIds = named(hoods, item => shaped(item, ['id', 'areas', 'district', 'character', 'episode', 'blocks']) && typeof item.id === 'string' && /^urban-neighbourhood-[1-9]\d*$/u.test(item.id)
                && validAreas(item.areas) && district(item.district) && ['organic','planned','roadside','waterfront','terrain','infill'].includes(item.character as string)
                && Number.isInteger(item.episode) && (item.episode as number) >= 1 && (item.episode as number) <= 4
                && Number.isInteger(item.blocks) && (item.blocks as number) >= 0, 'neighbourhoods', MAX_URBAN_STORED);
			const held = hoods as { district: number; blocks: number }[];
			if (!held.length || new Set(held.map(item => item.district)).size !== (districts as unknown[]).length) fail('has a district without ground.');
			if (!Array.isArray(sides) || !sides.every(v => Number.isInteger(v) && v >= 3 && v <= MAX_URBAN_SIDES) || sides.length !== held.reduce((sum, item) => sum + item.blocks, 0) || sides.length + held.length > MAX_URBAN_STORED) fail('has invalid blocks.');
			if (!Array.isArray(blocks) || blocks.length !== (sides as number[]).reduce((sum, v) => sum + v, 0) || !blocks.every(node)) fail('has invalid blocks.');
			stored = (sides as number[]).length;
			for (let b = 0, first = 0; b < stored; first += (sides as number[])[b++]!) { const ring = (blocks as number[]).slice(first, first + (sides as number[])[b]!); if (new Set(ring).size !== ring.length || Math.abs(signedArea(ring.map(at))) < 1e-13) fail('has a block that is no polygon.'); }
		}
		const anchor = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]+$/u.test(v);
		if (!named(value.centres, item => shaped(item, ['id', 'role', 'node', 'access'], ['identity', 'name', 'phase']) && node(item.access) && (CITY_DISTRICT_ROLES as readonly unknown[]).includes(item.role) && node(item.node) && (item.phase===undefined||item.phase===2&&item.identity==='secondary')
            && (item.identity === undefined ? item.name === undefined : ['principal','secondary','access'].includes(item.identity as string) && typeof item.name === 'string' && item.name.length > 0 && item.name.length <= 120), 'centres').size) fail('has no centre.');
        const centres=value.centres as UrbanGeometryV3['centres'];
        if(value.components!==undefined) {
            const land=cityDryLandAreas(doc), parts=value.components;
            if(!Array.isArray(parts)||parts.length<2||parts.length>3||!parts.every(p=>shaped(p,['land','centre'])&&Number.isInteger(p.land)&&(p.land as number)>=0&&(p.land as number)<land.length&&centres.some(c=>c.id===p.centre&&onCityLand(at(c.node),[land[p.land as number]!]))))fail('has invalid separated land components.');
            const typedParts=parts as NonNullable<UrbanGeometryV3['components']>;
            if(new Set(typedParts.map(p=>p.land)).size!==typedParts.length||new Set(typedParts.map(p=>p.centre)).size!==typedParts.length)fail('has duplicate separated land components.');
        }
        if(centres.some(c=>c.identity) && (centres[0]?.identity!=='principal' || centres.filter(c=>c.identity==='principal').length!==1 || centres.some(c=>!c.identity)))fail('has ambiguous historical centres.');
		const streets = named(value.streets, item => shaped(item, ['id', 'class', 'nodes'], ['road']) && (item.class === 'road' || item.class === 'main') && path(item.nodes, 2) && (item.road === undefined || anchor(item.road)), 'streets', 16384);
		if (!shaped(value.ways, ['street', 'lane', 'rural']) || !pairs(value.ways.street) || !pairs(value.ways.lane) || !pairs(value.ways.rural)) fail('has invalid ways.');
		named(value.entrances, item => shaped(item, ['id', 'node', 'street', 'road']) && node(item.node) && streets.has(item.street as string) && anchor(item.road), 'entrances');
		named(value.bridges, item => shaped(item, ['id', 'nodes']) && path(item.nodes, 2), 'bridges');
		if (value.roadside !== undefined) {
			// Roadside lanes run along stored ways; only a terminal has a site, and every terminal has one.
			const K = count + 1, ways = new Set<number>(), pair = (a: number, b: number) => a < b ? a * K + b : b * K + a, held = value.ways as { street: unknown; lane: unknown };
			for (const s of value.streets as { nodes: number[] }[]) for (let i = 1; i < s.nodes.length; i++) ways.add(pair(s.nodes[i - 1]!, s.nodes[i]!));
			for (const list of [held.street, held.lane]) if (pairs(list)) for (let i = 0; i + 1 < list.length; i += 2) ways.add(pair(list[i]!, list[i + 1]!));
			const lanes = value.roadside;
			if (!Array.isArray(lanes) || !lanes.length) fail('has invalid roadside lanes.');
			named(lanes, item => shaped(item, ['id', 'purpose', 'neighbourhood', 'nodes'], ['site']) && typeof item.id === 'string' && /^urban-roadside-[1-9]\d*$/u.test(item.id)
				&& ['ribbon', 'approach', 'terminal', 'track'].includes(item.purpose as string) && hoodIds.has(item.neighbourhood as string) && path(item.nodes, 2) && item.nodes.every((n, i, list) => i === 0 || ways.has(pair(list[i - 1]!, n)))
				&& (item.site === undefined ? item.purpose !== 'terminal' : item.purpose === 'terminal' && shaped(item.site, ['kind', 'node']) && (URBAN_ROADSIDE_SITES as readonly unknown[]).includes(item.site.kind) && node(item.site.node)), 'roadside lanes', MAX_URBAN_STORED);
		}
		// A wall of graph-derived geometry says what it encloses and how many towers it has; a closed one is a ring that names no point twice.
		const walls = named(value.walls, item => shaped(item, ['id', 'nodes', 'closed', 'kind', 'towers'], ['phase','ends','glacis','crossings']) && typeof item.closed === 'boolean'
			&& (item.glacis===undefined || typeof item.glacis==='number' && Number.isFinite(item.glacis) && item.glacis>0 && item.glacis<=100) && path(item.nodes, item.closed ? 3 : 2)
			&& (item.phase===undefined || Number.isInteger(item.phase) && (item.phase as number)>=1 && (item.phase as number)<=4)
			&& (item.ends===undefined ? item.closed===true : item.closed===false && Array.isArray(item.ends) && item.ends.length===2 && item.ends.every(v=>(URBAN_WALL_ENDS as readonly unknown[]).includes(v)))
			// A crossing names one side of the course once, and what is built over the water there.
			&& (item.crossings===undefined || Array.isArray(item.crossings) && item.crossings.length>=1 && item.crossings.length<=MAX_URBAN_WALL_CROSSINGS && Array.isArray(item.nodes)
				&& item.crossings.every(c=>shaped(c,['at','kind']) && Number.isInteger(c.at) && (c.at as number)>=0 && (c.at as number)<(item.nodes as unknown[]).length-(item.closed?0:1) && (URBAN_WALL_CROSSINGS as readonly unknown[]).includes(c.kind))
				&& new Set((item.crossings as {at:unknown}[]).map(c=>c.at)).size===item.crossings.length)
			&& ((URBAN_WALLS as readonly unknown[]).includes(item.kind) && Number.isInteger(item.towers) && (item.towers as number) >= 0 && (item.towers as number) <= MAX_URBAN_TOWERS && new Set(item.nodes).size === item.nodes.length), 'walls');
		named(value.gates, item => shaped(item, ['id', 'node', 'wall'],['kind']) && (item.kind===undefined||item.kind==='water') && node(item.node) && walls.has(item.wall as string), 'gates');
		named(value.institutions, item => shaped(item, ['id', 'kind', 'nodes']) && (CITY_INSTITUTIONS as readonly unknown[]).includes(item.kind) && path(item.nodes, 3) && new Set(item.nodes).size === item.nodes.length && Math.abs(signedArea(item.nodes.map(at))) >= 1e-13, 'institutions');
		named(value.spaces, item => shaped(item, ['id', 'kind', 'nodes']) && (URBAN_SPACES as readonly unknown[]).includes(item.kind) && path(item.nodes, 3) && new Set(item.nodes).size === item.nodes.length && Math.abs(signedArea(item.nodes.map(at))) >= 1e-13, 'open spaces');
		{
			// The countryside: a use for every furlong and a field system for exactly the arable ones; rural settlement on the roads
			// it is reached by; a ford on a rural way.
			const land = value.countryside, lanes = (value.ways as { rural: number[] }).rural, K = count + 1, laid = new Set<number>(), reached = new Set<number>(lanes), pair = (a: number, b: number) => a < b ? a * K + b : b * K + a;
			for (let i = 0; i + 1 < lanes.length; i += 2) { const id = pair(lanes[i]!, lanes[i + 1]!); if (laid.has(id)) fail('has a rural way twice.'); laid.add(id); }
			for (const street of value.streets as { class: string; nodes: number[] }[]) if (street.class === 'road') for (const n of street.nodes) reached.add(n);
			const whole = (v: unknown, most: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= most;
			if (!shaped(land, ['cols', 'rows', 'use', 'system']) || !whole(land.cols, 256) || !whole(land.rows, 256) || !land.cols || !land.rows || land.cols * land.rows > MAX_FURLONGS) fail('has an invalid countryside.');
			const zones = land as { cols: number; rows: number; use: unknown; system: unknown }, use = zones.use, system = zones.system;
			if (!Array.isArray(use) || !Array.isArray(system) || use.length !== zones.cols * zones.rows || system.length !== use.length || !use.every((v, k) => whole(v, 7) && (v === 3 ? whole(system[k], 3) : system[k] === NO_FIELD_SYSTEM))) fail('has an invalid countryside.');
			const site = (name: RegExp) => (item: Record<string, unknown>) => shaped(item, ['id', 'node']) && typeof item.id === 'string' && name.test(item.id) && node(item.node) && reached.has(item.node);
			named(value.hamlets, site(/^urban-hamlet-[1-9]\d*$/u), 'hamlets'); named(value.farmsteads, site(/^urban-farmstead-[1-9]\d*$/u), 'farmsteads');
			named(value.fords, item => shaped(item, ['id', 'nodes']) && typeof item.id === 'string' && /^urban-ford-[1-9]\d*$/u.test(item.id) && Array.isArray(item.nodes) && item.nodes.length === 2 && item.nodes.every(node) && laid.has(pair(item.nodes[0] as number, item.nodes[1] as number)), 'fords');
			// The waterfront: quays as paths, and a harbour on the block of a dock with its piers as pairs of points.
			named(value.quays, item => shaped(item, ['id', 'nodes']) && typeof item.id === 'string' && /^urban-quay-[1-9]\d*$/u.test(item.id) && path(item.nodes, 2), 'quays', 8192);
			named(value.harbours, item => {
                if(!shaped(item, ['id', 'access', 'water', 'piers']) || typeof item.id !== 'string' || !/^urban-harbour-[1-9]\d*$/u.test(item.id) || !node(item.access) || typeof item.water!=='string' || item.water.length>120 || !pairs(item.piers))return false;
                const piers=item.piers;
                return piers.length>=2 && piers.length<=MAX_URBAN_PIERS*2 && piers.every((n,i)=>i%2===1||n===item.access&&validCityPier(doc,at(n),at(piers[i+1]!),item.water as string));
            }, 'harbours');
		}
		const development = value.development;
        if (!shaped(development, ['seed','seedRevision','targetHa','servedHa','grownHa'], ['demandHa','adaptations']) || development.adaptations !== undefined && !(Array.isArray(development.adaptations) && development.adaptations.length > 0 && development.adaptations.length <= 12 && development.adaptations.every(text => typeof text === 'string' && text.length > 0 && text.length <= 300)) || development.demandHa !== undefined && !(typeof development.demandHa === 'number' && Number.isFinite(development.demandHa) && development.demandHa > 0) || !Number.isInteger(development.seed) || (development.seed as number) < 0 || (development.seed as number) > 0xffffffff || typeof development.seedRevision !== 'string' || development.seedRevision.length > 100 || !['targetHa','servedHa','grownHa'].every(k => typeof development[k] === 'number' && Number.isFinite(development[k]) && development[k] > 0)) fail('has invalid development measurements.');
        if (!validAreas(value.builtUp)) fail('has an invalid built-up footprint.');
	}
}
/** One accepted district as it stands on the ground: the statistics' estimate beside the ground generated for it. `blocks` are
 * its complete stored structural blocks. */
export interface DistrictGround { id: string; role: CityDistrictRole; population: number; households: number; prosperity: CityProfile['prosperity']; blocks: number; neighbourhoods: number; areaKm2: number; /** People per square kilometre of the district's own ground. */ density: number; }
/** How the accepted statistics' districts are bound to the generated ones: by each generated quarter's `statistical` ID, many to one.
 * `current` when every accepted district is drawn with its role and nothing else is; `review` when the accepted profile
 * has other districts than the map draws (its `urban` layer is then stale); `none` without both. Derived, never stored:
 * the statistics stay the authority for people, the urban layer for ground. */
export function districtBinding(doc: Pick<MapDocument, 'generator' | 'layers'>): { state: 'none' | 'current' | 'review'; districts: DistrictGround[]; builtUpKm2: number } {
	const urban = urbanGeometry(doc), accepted = doc.generator.v2?.settlement?.statistics.districts, extent = doc.generator.v2?.recipe.extent;
	if (!urban || !accepted || !extent) return { state: 'none', districts: [], builtUpKm2: 0 };
	const km2 = extent.widthKm * extent.heightKm, blocks = urban.districts.map(() => 0), hoods = urban.districts.map(() => 0), ground = urban.districts.map(() => 0);
	for (const hood of urban.neighbourhoods) { blocks[hood.district]! += hood.blocks; hoods[hood.district]!++; ground[hood.district]! += hood.areas.reduce((sum,a) => sum + (Math.abs(signedArea(a.outer)) - a.holes.reduce((v,h) => v + Math.abs(signedArea(h)),0)) * km2,0); }
	const districts = accepted.map((district): DistrictGround => {
        const indices = urban.districts.flatMap((item,k) => item.statistical === district.id && item.role === district.role ? [k] : []), total = (values: number[]) => indices.reduce((sum,k) => sum + values[k]!,0);
        const areaKm2 = Math.round(total(ground) * 1e4) / 1e4;
        return {...district, blocks:total(blocks), neighbourhoods:total(hoods), areaKm2, density:areaKm2 > 0 ? Math.round(district.population / areaKm2) : 0};
    });
    const agrees = districts.every(d => d.neighbourhoods > 0) && urban.districts.every(d => accepted.some(a => a.id === d.statistical && a.role === d.role));
	return { state: agrees ? 'current' : 'review', districts, builtUpKm2: Math.round(urban.builtUp.reduce((sum,a) => sum + Math.abs(signedArea(a.outer)) - a.holes.reduce((v,h) => v + Math.abs(signedArea(h)),0),0) * km2 * 1e4) / 1e4 };
}
