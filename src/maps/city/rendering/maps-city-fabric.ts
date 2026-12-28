import type { MapDocument } from '../../maps-model';
import type { PhysicalPath } from '../../rendering/maps-render-model';
import { urbanBlocks, urbanGeometry } from '../maps-city';
import { cityFunctions, streetSides, STREET_WIDTH, wallSides } from '../generation/maps-city-buildings';
import { CITY_CHOICES, cityEnvironment, themeOf, type CityInstitution, type CityProfile, type CityTheme } from '../maps-city-profile';
import { groundOf } from '../generation/maps-city-urban';
import type { FabricStyle } from './maps-city-cartography';
import { CityTextures, type CityTexture } from './maps-city-textures';
import { drawnRivers } from '../../rendering/maps-v2-presentation';
import { cityDocks } from './maps-city-docks';
import { quayRuns, waterIndex, type WaterIndex } from './maps-city-water-art';
import { riverLandings, type Deck, type LandingBarrier } from './maps-city-landings';
import { type Spot } from './maps-city-art-geometry';
import '../engine/maps-city-lab';

/** Buildings and detailed urban morphology (Stage 4.5): parcels, buildings, yards, gardens, trees, stalls and carts derived by
 * the shared Lab engine (`tools/city-structure-lab/js/fabric.js`) from the stored street-bounded blocks, reservations,
 * neighbourhood history, district roles, Profile and accepted statistics. Never stored: derived per document revision through
 * the City presentation cache, so the stored `lab-1` layer, its projection and its validation are unchanged. */
export interface CityFabric {
	version: 1; /** What the City is built as, where that is not European. Its own roofs, courts and fittings are among the parts and props below. */ theme?: CityTheme;
	presentationYard?: Uint8Array; presentationGround?: Uint8Array; hiddenTrees?: Uint8Array; civicKind?: Uint8Array;
	/** Building parts, six numbers each: centre x/y and unit axis in metres, half length along the axis and half width across. */
	parts: Float32Array;
	/** Each part's true corners, eight numbers: its rectangle's, moved where a side wall runs askew to meet a neighbour. `joined` marks a
	 * wing whose roof runs into its building's first part. */
	quads: Float32Array; joined: Uint8Array; roof: Uint8Array; material: Uint8Array; storeys: Uint8Array; owner: Uint32Array;
	buildings: { fn: Uint8Array; form: Uint8Array; first: Uint32Array; count: Uint8Array; hood: Int32Array; parcel: Int32Array };
	parcels: Float32Array; yard: Uint8Array; grounds: { kind: Uint8Array; offsets: Uint32Array; coords: Float32Array };
	trees: Float32Array; stalls: Float32Array; stallColour: Uint8Array; carts: Float32Array; wells: Float32Array;
	/** Pier decks and moored boats: rectangles, and hulls by centre, axis, half length and half beam. */
	docks: Float32Array; boats: Float32Array; /** Crates, barrels and bales on quays. */ cargo: Float32Array;
	/** Terminal-site works: log stacks, cut stone and saw pits (rectangles, kind by `workKind`), and charcoal clamps (centre, radius). */
	works: Float32Array; workKind: Uint8Array; clamps: Float32Array;
	/** Close-up detail: props as rectangles with their kind (goods, steps, gates, rocks, tufts, cranes); quay stretches with the side
	 * their water lies on (ax, ay, bx, by, ±1); each landmark composition's frame (centre, axis, half extents) with its kind and building. */
	props: Float32Array; propKind: Uint8Array; quayEdges: Float32Array; landmarks: Float32Array; landmarkKind: Uint8Array; landmarkOf: Uint32Array;
	/** Yard enclosures as segments (ax, ay, bx, by) with their kind (wall, paling, hedge), and the shadows taller houses cast on the
	 * roofs of lower ones beside them, as rings. */
	fences: Float32Array; fenceKind: Uint8Array; casts: { offsets: Uint32Array; coords: Float32Array };
	summary: FabricSummary;
}
export interface FabricSummary { buildings: number; target: number; byFunction: Record<string, number>; wanted: Record<string, number>; outbuildings: number; landmarks: number; /** Terminal-site compositions. */ works: number; parcels: number; trees: number; stalls: number; carts: number; boats: number; extramural: number }
/** How many ordinary buildings the map draws for a profile's estimates: a theme's courtyard house is the home of several households, so it
 * draws fewer homes than the residential buildings Statistics asks for. Population and estimates are the same in every theme. */
export function drawnBuildings(profile: Pick<CityProfile, 'theme'> | undefined, residential: number, others = 0): number {
	const theme = themeOf(profile); return others + (theme === 'european' ? residential : Math.round(residential * engine().FABRIC_THEMES[theme].homes));
}
/** Read the accepted geometry and already prepared fabric; never derive buildings to show a warning. */
export function cityOutputWarnings(doc: MapDocument, fabric?: Readonly<FabricSummary> | null): string[] {
	const urban = urbanGeometry(doc); if (!urban) return [];
	const { servedHa, targetHa } = urban.development, warnings: string[] = [];
	// What generation had to change to complete this City on its ground (the engine's adaptation ladder).
	if (urban.development.adaptations?.length) warnings.push(`This City was adapted to its ground. ${urban.development.adaptations.join(' ')} The accepted profile was kept; Configure shows it.`);
	if (Math.abs(servedHa / targetHa - 1) > .1) warnings.push(`The generated City covers ${servedHa} ha against a ${targetHa} ha built-up target. Terrain and street access constrain the result.`);
	const statistics = doc.generator.v2?.settlement?.statistics;
	const others = statistics ? Object.entries(statistics.buildings).reduce((sum, [kind, count]) => sum + (kind === 'market' || kind === 'residential' ? 0 : count), 0) : 0;
	const target = statistics ? drawnBuildings(doc.generator.v2?.settlement?.profile, statistics.buildings.residential, others) : 0;
	if (fabric && target > 0 && fabric.buildings < target * .8) warnings.push(`The map draws ${fabric.buildings} buildings against ${target} requested by the profile. Available building plots cannot hold the full request. Dwellings in Statistics are housing units, which can share a building.`);
	return warnings;
}
export interface FabricChunk { grounds: Uint32Array; parcels: Uint32Array; parts: Uint32Array; trees: Uint32Array; stalls: Uint32Array; carts: Uint32Array; wells: Uint32Array; docks: Uint32Array; boats: Uint32Array; cargo: Uint32Array; works: Uint32Array; clamps: Uint32Array; props: Uint32Array; quays: Uint32Array; landmarks: Uint32Array; fences: Uint32Array; casts: Uint32Array; box: [number, number, number, number] }
/** One drawn row: a layer of one spatial chunk, in metres; `scale` takes metres to the map's normalised frame. A row draws
 * only at tile resolutions from `range[0]` up to `range[1]` pixels per metre, and with a `fade` it is drawn fainter, from
 * nothing at `fade[0]` to full at `fade[1]` pixels per metre. */
export interface FabricRow { data: CityFabric; chunk: FabricChunk; layer: number; scale: [number, number]; range: [number, number]; fade?: [number, number] }
type Ring = [number, number][];
interface FabricInput {
	civic?: { halls: number; courts: number; schools: number; granaries: number };
	theme?: CityTheme; /** The seat of a ruler, for a theme to show: civic importance Great. */ seat?: true; seed: number; profile: { density: number; prosperity: number; wealth: number; age: number; pressure: number; climate: string; /** Street regularity Regular: evener plots and street fronts in unsurveyed quarters. Absent otherwise, so other Cities keep their fabric. */ regular?: true };
	hoods: { character: string; episode: number; role: string | null; target: number; functions: number[] | null; prosperity?: number }[];
	blocks: { ring: Ring; front: number[]; setback: number[]; quay: boolean[]; hood: number }[];
	spaces: { kind: string; ring: Ring }[]; institutions: { kind: CityInstitution; ring: Ring }[];
	streets: [number, number, number, number, number][]; centres: [number, number][]; gates: [number, number][];
	/** Closed wall circuits; piers as land end then water end; quays with each side's signed reach of open water. */
	walls: Ring[]; piers: [number, number, number, number, number, number?][]; /** Timber landings along the water's edge, joining docks below a wall. */ landings?: Ring[]; /** River landing stages with their boats, already laid out, as rectangles and hulls. */ stages?: { decks: Deck[]; boats: Deck[]; /** Trodden ways down to them. */ paths: Ring[] }; quays: { pts: Ring; reach: number[] }[];
	/** Spur lanes kept for a purpose, with each segment's way class and any terminal site facing along its lane; the built-up
	 * footprint's rings (read even-odd) and every way with its class, which roadside plots and works stand on and clear. */
	roadside: { purpose: string; pts: Ring; cls: number[]; hood: number; site?: { kind: string; x: number; y: number; dir: [number, number] } }[]; footprint: Ring[]; ways: [number, number, number, number, number][];
}
interface FabricSink { move(ink: number, x: number, y: number): void; line(x: number, y: number): void; close(): void; dot(ink: number, x: number, y: number, r: number): void; seg(ink: number, ax: number, ay: number, bx: number, by: number): void;
	/** An item's area in square metres, spread evenly over its box of half extents `ex`, `ey` about `x`, `y`. */
	splat?(ink: number, x: number, y: number, ex: number, ey: number, area: number): void }
/** Hamlets and farmsteads as the engine builds them, in metres: the ways that meet at a site as directions, and whether ground is free. */
export interface HomesteadInput { theme?: CityTheme; seed: number; prosperity: number; climate: string; sites: { kind: 'hamlet' | 'farm'; x: number; y: number; dirs: [number, number][] }[]; clear(x: number, y: number): boolean }
/** A dwelling: its centre, axis, half length and half width in metres, and its site's index. */
export type Homestead = [number, number, number, number, number, number, number];
interface FabricEngine {
	initialisers: Record<string, () => void>;
	fabricSteps(input: FabricInput, progress?: (completed: number, total: number) => void): Generator<void, CityFabric>; fabricChunks(F: CityFabric, size: number): FabricChunk[];
	homesteads(input: HomesteadInput): Partial<CityFabric> & { trees: Float32Array; homes: Homestead[] };
	drawFabric(F: CityFabric, C: FabricChunk, layer: number, k: number, sink: FabricSink, style?: FabricStyle): void;
	FABRIC: { INKS: string[]; STROKE: Record<string, number>; LAYERS: number; FUNCTIONS: string[]; MATERIALS: string[]; ROOFS: string[] };
	FABRIC_THEMES: Record<Exclude<CityTheme, 'european'>, { /** The share of a City's residential buildings it draws. */ homes: number }>;
	streetSurface(cls: number, prosperity: number, extramural: boolean, theme?: CityTheme): StreetSurface;
	sagaDockDemand(input: { warehouses: number; profile: { pattern?: string; industries?: readonly string[] } }): number; localRng(seed: number, x: number, y: number, salt: number): () => number;
}
// The classic engine shares the plugin window (see maps-city-lab.ts).
const engine = (): FabricEngine => (window as unknown as { CityLab: FabricEngine }).CityLab;
/** `slab`, `pale`, `paved` and `logs` are themes': long grey stones laid down a street, pale paving, large sun-bleached slabs, and logs side by side. */
export type StreetSurface = 'flag' | 'cobble' | 'gravel' | 'dirt' | 'slab' | 'pale' | 'paved' | 'logs';
/** The surface of a public way: its class (1 lane, 2 street, 3 main), the City's prosperity (0–3), whether it lies beyond the walls and the City's theme. */
export function streetSurface(cls: number, prosperity: number, extramural: boolean, theme: CityTheme = 'european'): StreetSurface { return engine().streetSurface(cls, prosperity, extramural, theme === 'european' ? undefined : theme); }
/** Square chunks, metres: small enough that a close tile draws little it does not show, few enough to keep the row count
 * bounded. A distant reading, where each roof is a single tone, uses coarse chunks: a few large fills rather than many small. */
export const FABRIC_CHUNK_M = 256, FABRIC_FAR_CHUNK_M = 640;
/** Pixels per metre below which roofs are single tones (the engine's `DETAIL.facets`): a distant reading of the City. */
export const FABRIC_FAR_PX = .18;
const FAR = FABRIC_FAR_PX;

/** Half the width of a rural way, a lane, a street and a main street, metres. */
const HALF = [2, STREET_WIDTH.lane / 2, STREET_WIDTH.street / 2, STREET_WIDTH.main / 2] as const;
/** The neutral fabric input of a City map, or null where it has no graph-derived urban layer. */
export function* cityFabricInput(doc: MapDocument): Generator<void, FabricInput | null> {
	const u = urbanGeometry(doc), extent = doc.generator.v2?.recipe.extent, settlement = doc.generator.v2?.settlement;
	if (!u || u.version !== 3 || !extent) return null;
	const Wm = extent.widthKm * 1000, Hm = extent.heightKm * 1000, P = u.points, at = (n: number): [number, number] => [P[n * 2]! * Wm, P[n * 2 + 1]! * Hm];
	const sides = streetSides(u), walls = wallSides(u), K = P.length / 2 + 1, key = (a: number, b: number) => a < b ? a * K + b : b * K + a, quays = new Set<number>();
	for (const q of u.quays) for (let i = 0; i + 1 < q.nodes.length; i++) quays.add(key(q.nodes[i]!, q.nodes[i + 1]!));
	const { rings } = urbanBlocks(u), owner: number[] = [], groundKm2 = u.neighbourhoods.map(() => 0), blocks: FabricInput['blocks'] = [];
	u.neighbourhoods.forEach((hood, h) => { for (let k = 0; k < hood.blocks; k++) owner.push(h); });
	for (let b = 0; b < rings.length; b++) {
		if (b % 64 === 0) yield;
		const ring = rings[b]!, n = ring.length, half = walls(ring, sides.of(ring)), front: number[] = [], quay: boolean[] = [];
		for (let i = 0; i < n; i++) { const a = ring[i]!, c = ring[(i + 1) % n]!; front.push(sides.class(a, c)); quay.push(quays.has(key(a, c))); }
		const metres = ring.map(at); let twice = 0; for (let i = 0; i < n; i++) { const p = metres[i]!, q = metres[(i + 1) % n]!; twice += p[0] * q[1] - q[0] * p[1]; }
		groundKm2[owner[b]!]! += Math.abs(twice) / 2e6;
		blocks.push({ ring: metres, front, setback: half.map(v => Math.abs(v) * 1000), quay, hood: owner[b]! });
	}
	// Accepted statistics name each neighbourhood's buildings by function; stale geometry draws without them.
	const functions = settlement ? cityFunctions(u, settlement.statistics, groundKm2) : null, level = <K extends keyof typeof CITY_CHOICES>(name: K, value: string | undefined, otherwise: number) => { const i = (CITY_CHOICES[name] as readonly string[]).indexOf(value ?? ''); return i < 0 ? otherwise : i; };
	const profile = settlement?.profile, env = cityEnvironment(doc);
	// A neighbourhood's prosperity is its accepted statistical district's.
	const standing = (hood: number): number | undefined => { const bound = settlement?.statistics.districts.find(s => s.id === u.districts[u.neighbourhoods[hood]!.district]?.statistical); return bound ? level('prosperity', bound.prosperity, 1) : undefined; };
	const hoods = u.neighbourhoods.map((hood, h) => { const counts = functions ? functions.counts.map(list => list[h]!) : null, prosperity = standing(h); return { character: hood.character, episode: hood.episode, role: u.districts[hood.district]?.role ?? null, target: counts ? drawnBuildings(profile, counts[0]!, counts.reduce((s, v) => s + v, 0) - counts[3]! - counts[0]!) : 0, functions: counts, ...(prosperity === undefined ? {} : { prosperity }) }; });
	// Quays: how far open water reaches on either side of each stretch, from the stored physical water.
	// Rivers count as open water within the channel that is drawn, so nothing moors on a bank or on a quay's paving.
	let wet: ((x: number, y: number) => boolean) | null = null, water: WaterIndex | null = null, rivers: { points: Spot[]; half: number }[] = [];
	try { const g = groundOf(doc), channels = drawnRivers(doc).flatMap(r => r.points.slice(1).map((p, i) => [r.points[i]![0] * extent.widthKm, r.points[i]![1] * extent.heightKm, p[0] * extent.widthKm, p[1] * extent.heightKm, (r.half - .0007) * extent.heightKm] as const));
		wet = (x, y) => { const kx = x / 1000, ky = y / 1000; if (g.wet(kx, ky)) return true; for (const [ax, ay, bx, by, half] of channels) { const ex = bx - ax, ey = by - ay, t = Math.max(0, Math.min(1, ((kx - ax) * ex + (ky - ay) * ey) / (ex * ex + ey * ey || 1))); if (Math.hypot(kx - ax - t * ex, ky - ay - t * ey) < half) return true; } return false; };
		rivers = drawnRivers(doc).map(r => ({ points: r.points.map(([x, y]): Spot => [x * Wm, y * Hm]), half: (r.half - .0007) * Hm })); water = waterIndex({ rivers, wet: ([x, y]) => g.wet(x / 1000, y / 1000), stretch: Wm / Hm }); }
	catch { wet = null; }
	const moorings: FabricInput['quays'] = [];
	for (const q of u.quays) { const pts = q.nodes.map(at), reach: number[] = [];
		for (let i = 0; i + 1 < pts.length; i++) { const [ax, ay] = pts[i]!, [bx, by] = pts[i + 1]!, l = Math.hypot(bx - ax, by - ay), mx = (ax + bx) / 2, my = (ay + by) / 2, nx = l ? -(by - ay) / l : 0, ny = l ? (bx - ax) / l : 0; let best = 0;
			if (wet && l > 0) for (const side of [1, -1]) { let r = 0; for (const off of [6, 10, 14, 18]) { if (!wet(mx + nx * side * off, my + ny * side * off)) break; r = off; } if (r > Math.abs(best)) best = r * side; }
			reach.push(best); }
		moorings.push({ pts, reach }); }
	const piers: FabricInput['piers'] = [], waterside = cityDocks(doc, u, extent.widthKm, extent.heightKm);
	for (const { a: [ax, ay], b: [bx, by], start, wet: shore } of waterside.docks) { const len = Math.hypot(bx - ax, by - ay); let from = shore ?? len * .5;
		// Where the pier first stands over stored water: boats moor only beyond it.
		if (wet && shore === undefined) for (let t = 0; t <= len; t += 2) if (wet(ax + (bx - ax) * t / len, ay + (by - ay) * t / len)) { from = t; break; }
		piers.push(start ? [ax, ay, bx, by, from, start] : [ax, ay, bx, by, from]); }
	const pairs = (list: readonly number[], cls: number): FabricInput['streets'] => { const out: FabricInput['streets'] = []; for (let i = 0; i + 1 < list.length; i += 2) out.push([...at(list[i]!), ...at(list[i + 1]!), cls]); return out; };
	const streets = [...u.streets.flatMap(s => { const out: FabricInput['streets'] = []; for (let i = 0; i + 1 < s.nodes.length; i++) out.push([...at(s.nodes[i]!), ...at(s.nodes[i + 1]!), 3]); return out; }), ...pairs(u.ways.street, 2)];
	// Roadside lanes: frontage chains and terminal sites, owned by their stored neighbourhood.
	const roadside: FabricInput['roadside'] = (u.roadside ?? []).map(r => { const pts = r.nodes.map(at), a = pts[pts.length - 2]!, b = pts[pts.length - 1]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
		return { purpose: r.purpose, pts, cls: r.nodes.slice(1).map((n, i) => sides.class(r.nodes[i]!, n) || 1), hood: u.neighbourhoods.findIndex(h => h.id === r.neighbourhood), ...(r.site ? { site: { kind: r.site.kind, ...(([x, y]) => ({ x, y }))(at(r.site.node)), dir: [(b[0] - a[0]) / l, (b[1] - a[1]) / l] as [number, number] } } : {}) }; });
	const footprint: Ring[] = roadside.length ? u.builtUp.flatMap(a => [a.outer, ...a.holes]).map(r => r.map(p => [p[0] * Wm, p[1] * Hm] as [number, number])) : [];
	// Every wall course counts as a way of its own class (4, `WALL_CLEAR` each side): no plot or frontage stands on a wall
	// that runs through a block rather than along its side (a plain Full wall between its inner and outer lanes).
	const courses = u.walls.flatMap(w => { const out: FabricInput['streets'] = []; for (let i = 0; i + (w.closed ? 0 : 1) < w.nodes.length; i++) out.push([...at(w.nodes[i]!), ...at(w.nodes[(i + 1) % w.nodes.length]!), 4]); return out; });
	const ways = [...streets, ...pairs(u.ways.lane, 1), ...courses];
	// Landing stages on the rivers: as many as the City's trade asks for, less the docks it already keeps by a sea or lake.
	const stages = { decks: [] as Deck[], boats: [] as Deck[], paths: [] as Ring[] }, river = water;
	if (river && settlement) {
		const demand = engine().sagaDockDemand({ warehouses: settlement.statistics.requirements.commercial.warehouses, profile: settlement.profile }), docks = waterside.docks.length, lines = moorings.flatMap(q => q.pts.slice(1).map((p, i): [Spot, Spot] => [q.pts[i]!, p]));
		const along = new Set(lines.map(([a, b]) => `${a.join()}:${b.join()}`));
		const own = (a: Spot, b: Spot) => along.has(`${a.join()}:${b.join()}`) || along.has(`${b.join()}:${a.join()}`), publicWays = function* () { for (const [ax, ay, bx, by, cls] of ways) { const a: Spot = [ax, ay], b: Spot = [bx, by]; if (cls < 4 && !own(a, b)) yield { a, b, half: HALF[cls]! }; } };
		// Read one by one, so that a large City need not hold them all: every way but the quays themselves, walls, built and public ground, and docks.
		const barriers = function* (): Generator<LandingBarrier> {
			for (const list of [ways, pairs(u.ways.rural, 0)]) for (const [ax, ay, bx, by, cls] of list) { const a: Spot = [ax, ay], b: Spot = [bx, by]; if (cls === 4 || !own(a, b) || river.meets(a, b).length) yield { a, b, kind: cls === 4 ? 'wall' : 'way', half: HALF[cls] ?? 0 }; }
			for (const rings of [blocks.map(b => b.ring), u.spaces.map(s => s.nodes.map(at)), u.institutions.map(s => s.nodes.map(at))]) for (const ring of rings) for (let i = 0; i < ring.length; i++) yield { a: ring[i]!, b: ring[(i + 1) % ring.length]!, kind: 'edge' };
			for (const { a, b } of waterside.docks) yield { a, b, kind: 'dock' }; };
		for (const landing of yield* riverLandings({ rivers, stretch: Wm / Hm, water: river, quays: lines, streets: publicWays(), edges: function* () { return (yield* quayRuns(u, river, extent.widthKm, extent.heightKm)).map(run => run.edge); }, barriers: barriers(), centres: u.centres.filter(c => c.identity !== 'access').map(c => at(c.node)), wanted: Math.max(1, Math.ceil(demand / 3), demand - docks), random: (x, y, salt) => engine().localRng(u.development.seed, x, y, salt) })) { stages.decks.push(...landing.decks); stages.boats.push(...landing.boats); if (landing.path) stages.paths.push(landing.path); }
	}
	const theme = themeOf(profile);
	return {
		...(theme === 'european' ? {} : { theme, ...(profile?.civic === 'great' ? { seat: true as const } : {}) }), seed: u.development.seed,
		...(functions && settlement ? { civic: settlement.statistics.requirements.civic } : {}),
		profile: { density: level('districtDensity', profile?.districtDensity, 1), prosperity: level('prosperity', profile?.prosperity, 1), wealth: level('wealth', profile?.wealth, 1), age: level('age', profile?.age, 1), pressure: level('pressure', profile?.pressure, 1), climate: env.temperature, ...(profile?.regularity === 'regular' ? { regular: true as const } : {}) },
		hoods, blocks, streets,
		spaces: u.spaces.map(s => ({ kind: s.kind, ring: s.nodes.map(at) })), institutions: u.institutions.map(s => ({ kind: s.kind, ring: s.nodes.map(at) })),
		centres: u.centres.filter(c => c.identity !== 'access').map(c => at(c.node)), gates: u.gates.map(g => at(g.node)),
		walls: u.walls.filter(w => w.closed).map(w => w.nodes.map(at)), piers, ...(waterside.landings.length ? { landings: waterside.landings } : {}), ...(stages.decks.length ? { stages } : {}), quays: moorings, roadside, footprint, ways,
	};
}
/** The fabric of a City map, derived cooperatively; null where there is none to derive. */
export function* cityFabricSteps(doc: MapDocument): Generator<void, CityFabric | null> {
	const input = yield* cityFabricInput(doc); if (!input) return null;
	return yield* engine().fabricSteps(input);
}
/** Presentation rows of a City's fabric, layer by layer across spatial chunks, so a later layer always lies above an earlier one. */
export function* cityFabricPathSteps(doc: MapDocument): Generator<void, PhysicalPath[]> {
	const F = yield* cityFabricSteps(doc), extent = doc.generator.v2?.recipe.extent; if (!F || !extent) return [];
	const near = engine().fabricChunks(F, FABRIC_CHUNK_M); yield;
	const far = engine().fabricChunks(F, FABRIC_FAR_CHUNK_M); yield;
	return urbanRows(F, near, far, extent);
}
/** Close rows from fine chunks and distant rows from coarse ones, every layer of either kind above the one before. */
function urbanRows(F: CityFabric, near: readonly FabricChunk[], far: readonly FabricChunk[], extent: { widthKm: number; heightKm: number }): PhysicalPath[] {
	return [...fabricRows(F, far, extent, 'urban', [0, 2, 3], [0, FAR]), ...fabricRows(F, near, extent, 'urban', [0, 1, 2, 3], [FAR, Infinity])];
}
/** Rows for a fabric's chunks: every chunk of one layer before the next layer. */
export function fabricRows(F: CityFabric, chunks: readonly FabricChunk[], extent: { widthKm: number; heightKm: number }, layer: string, layers: readonly number[] = [0, 1, 2, 3], range: [number, number] = [0, Infinity], fade?: [number, number]): PhysicalPath[] {
	const scale: [number, number] = [1 / (extent.widthKm * 1000), 1 / (extent.heightKm * 1000)], out: PhysicalPath[] = [];
	for (const at of layers) for (const chunk of chunks) out.push({ layer, kind: 'fabric', path: '', fabric: { data: F, chunk, layer: at, scale, range, ...(fade ? { fade } : {}) } });
	return out;
}
/** The same rows prepared off the UI thread: a disposable local worker runs the shared engine on the neutral input, which
 * is built cooperatively here. Cancellation (`checkpoint` throwing or `signal`) terminates the worker; nothing is published
 * from an incomplete run. Without Web Workers the identical derivation drains cooperatively. */
export interface CityFabricProgress { completed: number; total: number; }
export async function prepareCityFabric(doc: MapDocument, checkpoint: () => Promise<void>, signal?: AbortSignal, progress?: (batches: CityFabricProgress) => void): Promise<PhysicalPath[]> {
	const steps = cityFabricInput(doc); let item: IteratorResult<void, FabricInput | null>;
	do { await checkpoint(); if (signal?.aborted) throw new Error('City fabric preparation cancelled'); item = steps.next(); } while (!item.done);
	const input = item.value, extent = doc.generator.v2?.recipe.extent; if (!input || !extent) return [];
	if (typeof Worker === 'undefined') {
		let reported = -Infinity;
		const run = engine().fabricSteps(input, (completed, total) => { if (completed === total || performance.now() - reported >= 150) { if (!signal?.aborted) progress?.({ completed, total }); reported = performance.now(); } }); let next: IteratorResult<void, CityFabric>;
		do { await checkpoint(); if (signal?.aborted) throw new Error('City fabric preparation cancelled'); next = run.next(); } while (!next.done);
		return urbanRows(next.value, engine().fabricChunks(next.value, FABRIC_CHUNK_M), engine().fabricChunks(next.value, FABRIC_FAR_CHUNK_M), extent);
	}
	const { fabric, chunks, far } = await runFabricWorker(input, checkpoint, signal, progress);
	return urbanRows(fabric, chunks, far, extent);
}
function runFabricWorker(input: FabricInput, checkpoint: () => Promise<void>, signal?: AbortSignal, progress?: (batches: CityFabricProgress) => void): Promise<{ fabric: CityFabric; chunks: FabricChunk[]; far: FabricChunk[] }> {
	const source = Object.values(engine().initialisers).map(fn => `(${fn.toString()})();`).join('\n') + `
	self.onmessage = ({data}) => {
	  try {
	    let reported = -Infinity;
	    const report = (completed, total) => { if (completed === total || performance.now() - reported >= 150) { self.postMessage({ progress: { completed, total } }); reported = performance.now(); } };
	    const L = globalThis.CityLab, steps = L.fabricSteps(data.input, report); let item;
	    do { item = steps.next(); } while (!item.done);
	    const F = item.value, chunks = L.fabricChunks(F, data.size), far = L.fabricChunks(F, data.far), transfer = [];
	    const add = (a) => { if (a && a.buffer && !transfer.includes(a.buffer)) transfer.push(a.buffer); };
	    for (const value of Object.values(F)) { add(value); if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) Object.values(value).forEach(add); }
	    for (const c of [...chunks, ...far]) for (const value of Object.values(c)) add(value);
	    self.postMessage({ fabric: F, chunks, far }, transfer);
	  } catch (error) { self.postMessage({ error: String(error.message || error) }); }
	};`;
	const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
	let worker: Worker;
	try { worker = new Worker(url); } finally { URL.revokeObjectURL(url); }
	return new Promise((resolve, reject) => {
		let finished = false, timer: number | undefined;
		const finish = (error?: Error, result?: { fabric: CityFabric; chunks: FabricChunk[]; far: FabricChunk[] }) => {
			if (finished) return; finished = true; if (timer !== undefined) window.clearTimeout(timer); signal?.removeEventListener('abort', abort); worker.terminate();
			if (error) reject(error); else resolve(result!);
		};
		const abort = () => finish(new Error('City fabric preparation cancelled'));
		const poll = async () => { try { await checkpoint(); if (!finished) timer = window.setTimeout(() => { void poll(); }, 16); } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); } };
		signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) { abort(); return; }
		worker.onerror = event => finish(new Error(`City fabric worker failed: ${event.message}`));
		worker.onmessage = (event: MessageEvent<{ error?: string; progress?: CityFabricProgress; fabric?: CityFabric; chunks?: FabricChunk[]; far?: FabricChunk[] }>) => { if (finished) return; if (event.data.progress) { progress?.(event.data.progress); return; } if (event.data.error) finish(new Error(event.data.error)); else finish(undefined, { fabric: event.data.fabric!, chunks: event.data.chunks!, far: event.data.far! }); };
		try { worker.postMessage({ input, size: FABRIC_CHUNK_M, far: FABRIC_FAR_CHUNK_M }); void poll(); } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
	});
}
/** A fabric of trees alone, for woodland and groves drawn by the same renderer. */
export function treeFabric(trees: Float32Array): CityFabric {
	const none = new Float32Array(0), bytes = new Uint8Array(0);
	return { version: 1, parts: none, quads: none, joined: bytes, roof: bytes, material: bytes, storeys: bytes, owner: new Uint32Array(0), buildings: { fn: bytes, form: bytes, first: new Uint32Array(0), count: bytes, hood: new Int32Array(0), parcel: new Int32Array(0) },
		parcels: none, yard: bytes, grounds: { kind: bytes, offsets: new Uint32Array(1), coords: none }, trees, stalls: none, stallColour: bytes, carts: none, wells: none, docks: none, boats: none, cargo: none, works: none, workKind: bytes, clamps: none, props: none, propKind: bytes, quayEdges: none, landmarks: none, landmarkKind: bytes, landmarkOf: new Uint32Array(0), fences: none, fenceKind: bytes, casts: { offsets: new Uint32Array(1), coords: none },
		summary: { buildings: 0, target: 0, byFunction: {}, wanted: {}, outbuildings: 0, landmarks: 0, works: 0, parcels: 0, trees: trees.length / 4, stalls: 0, carts: 0, boats: 0, extramural: 0 } };
}
/** The houses, barns, yards and gardens of a City's hamlets and farmsteads, for the same renderer as the town's. */
export function homesteadFabric(input: HomesteadInput): { fabric: CityFabric; homes: Homestead[] } {
	const { homes, ...built } = engine().homesteads(input); return { fabric: { ...treeFabric(built.trees), ...built }, homes };
}
/** Spatial chunks of a fabric, as the renderer reads them. */
export function fabricChunks(F: CityFabric, size = FABRIC_CHUNK_M): FabricChunk[] { return engine().fabricChunks(F, size); }
/** One building of a fabric with its parts, for consumers that read rather than draw it. */
export interface CityBuildingRecord { function: string; form: 'building' | 'outbuilding' | 'landmark' | 'works'; parts: { centre: [number, number]; axis: [number, number]; halfLength: number; halfWidth: number; roof: string; material: string; storeys: number }[] }
export function fabricBuilding(F: CityFabric, i: number): CityBuildingRecord {
	const E = engine().FABRIC, b = F.buildings, parts: CityBuildingRecord['parts'] = [];
	for (let p = b.first[i]!; p < b.first[i]! + b.count[i]!; p++) { const o = p * 6, A = F.parts; parts.push({ centre: [A[o]!, A[o + 1]!], axis: [A[o + 2]!, A[o + 3]!], halfLength: A[o + 4]!, halfWidth: A[o + 5]!, roof: E.ROOFS[F.roof[p]!]!, material: E.MATERIALS[F.material[p]!]!, storeys: F.storeys[p]! }); }
	return { function: b.fn[i]! === 9 ? 'outbuilding' : E.FUNCTIONS[b.fn[i]!]!, form: (['building', 'outbuilding', 'landmark', 'works'] as const)[b.form[i]!]!, parts };
}

/** A resolved ink: fill or stroke colour from the stylesheet, stroke widths on the ground in metres. `rgb` is the fill's
 * colour as numbers and `alpha` its own alpha times the ink's opacity, for a distant reading drawn as coverage. */
export interface FabricInk { fill: string; stroke: string; opacity: number; width: number; rgb?: [number, number, number]; alpha?: number;
	/** A surface texture laid over the fill close up (`maps-city-textures.ts`), at this strength. */ texture?: CityTexture; textureAlpha?: number }
/** The numbers of a computed `rgb()`/`rgba()` colour, or null for anything else (`none`, a gradient). */
export function inkRgb(colour: string): { rgb: [number, number, number]; alpha: number } | null {
	const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+)(%?))?\s*\)$/u.exec(colour.trim()); if (!m) return null;
	const a = m[4] === undefined ? 1 : m[5] ? Number(m[4]) / 100 : Number(m[4]);
	return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: a };
}
/** A distant reading drawn as coverage (`FabricStyle.coverage`): every item a row draws below a pixel's size adds its share of
 * each tile pixel it covers, by colour, and the row is composited once over the tile. Roofs that together cover a block read as
 * the mass they form instead of as antialiased speckle, and a wood as its canopy; nothing is blurred and no geometry is made.
 * Its scratch canvas stays in main memory like the tiles (`CityTiles`). Owned by one renderer: its buffers are sized to the largest tile it has drawn and released with it. */
export class FabricRaster {
	private acc = new Float32Array(0); private image: ImageData | null = null; private scratch: HTMLCanvasElement | null = null; private sctx: CanvasRenderingContext2D | null = null;
	private w = 0; private h = 0; private kx = 0; private ky = 0; private ox = 0; private oy = 0; private x0 = 0; private y0 = 0; private x1 = -1; private y1 = -1;
	/** Starts a row on `ctx`, whose transform maps the normalised frame to tile pixels; false where this context cannot take one. */
	begin(ctx: CanvasRenderingContext2D, t: DOMMatrix, scale: readonly [number, number]): boolean {
		const canvas = ctx.canvas as HTMLCanvasElement | undefined; if (!canvas?.ownerDocument || typeof ctx.drawImage !== 'function' || t.b || t.c) return false;
		const w = canvas.width, h = canvas.height;
		if (!this.scratch || w > this.scratch.width || h > this.scratch.height) {
			const next = canvas.ownerDocument.createElement('canvas'); next.width = Math.max(w, this.scratch?.width ?? 0); next.height = Math.max(h, this.scratch?.height ?? 0);
			const c = next.getContext('2d', { willReadFrequently: true }); if (!c) return false; this.release(); this.scratch = next; this.sctx = c;
			this.image = c.createImageData(next.width, next.height); this.acc = new Float32Array(next.width * next.height * 4);
		}
		this.w = w; this.h = h; this.kx = t.a * scale[0]; this.ky = t.d * scale[1]; this.ox = t.e; this.oy = t.f; this.x0 = this.y0 = Infinity; this.x1 = this.y1 = -1;
		return true;
	}
	add(ink: FabricInk, x: number, y: number, ex: number, ey: number, area: number): void {
		if (!ink.rgb) return;
		const X = this.kx * x + this.ox, Y = this.ky * y + this.oy, hx = Math.max(.5, Math.abs(ex * this.kx)), hy = Math.max(.5, Math.abs(ey * this.ky)), share = Math.min(1, area * Math.abs(this.kx * this.ky) / (4 * hx * hy)) * (ink.alpha ?? 1);
		const ax = X - hx, bx = X + hx, ay = Y - hy, by = Y + hy, i0 = Math.max(0, Math.floor(ax)), i1 = Math.min(this.w - 1, Math.ceil(bx) - 1), j0 = Math.max(0, Math.floor(ay)), j1 = Math.min(this.h - 1, Math.ceil(by) - 1);
		if (i0 > i1 || j0 > j1) return;
		const [r, g, b] = ink.rgb, W = this.scratch!.width, A = this.acc;
		for (let j = j0; j <= j1; j++) { const oy = Math.min(by, j + 1) - Math.max(ay, j); if (oy <= 0) continue;
			for (let i = i0; i <= i1; i++) { const ox = Math.min(bx, i + 1) - Math.max(ax, i); if (ox <= 0) continue; const c = ox * oy * share, p = (j * W + i) * 4; A[p] = A[p]! + c * r; A[p + 1] = A[p + 1]! + c * g; A[p + 2] = A[p + 2]! + c * b; A[p + 3] = A[p + 3]! + c; } }
		if (i0 < this.x0) this.x0 = i0; if (i1 > this.x1) this.x1 = i1; if (j0 < this.y0) this.y0 = j0; if (j1 > this.y1) this.y1 = j1;
	}
	/** Composites the row's coverage over `ctx`, each pixel's share multiplied by `gain`, and clears it. */
	flush(ctx: CanvasRenderingContext2D, gain: number): void {
		if (this.x1 < this.x0 || !this.image || !this.sctx || !this.scratch) return;
		const W = this.scratch.width, A = this.acc, D = this.image.data, x0 = this.x0, y0 = this.y0, dw = this.x1 - x0 + 1, dh = this.y1 - y0 + 1;
		for (let j = y0; j <= this.y1; j++) for (let i = x0; i <= this.x1; i++) { const p = (j * W + i) * 4, a = A[p + 3]!;
			if (a > 0) { D[p] = A[p]! / a; D[p + 1] = A[p + 1]! / a; D[p + 2] = A[p + 2]! / a; D[p + 3] = Math.min(255, a * gain * 255); A[p] = A[p + 1] = A[p + 2] = A[p + 3] = 0; } else D[p + 3] = 0; }
		this.sctx.putImageData(this.image, 0, 0, x0, y0, dw, dh);
		ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.drawImage(this.scratch, x0, y0, dw, dh, x0, y0, dw, dh); ctx.restore();
		this.x0 = this.y0 = Infinity; this.x1 = this.y1 = -1;
	}
	release(): void { if (this.scratch) { this.scratch.width = 0; this.scratch.height = 0; } this.scratch = null; this.sctx = null; this.image = null; this.acc = new Float32Array(0); }
}
/** The stylesheet classes of every fabric ink, in the engine's paint order. */
export function fabricInkClasses(): { name: string; className: string; width: number }[] {
	const E = engine().FABRIC; return E.INKS.map(name => ({ name, className: `saga-map-fabric-${name}`, width: E.STROKE[name] ?? 0 }));
}
/** The normalised box a row may draw into, including shadows and crowns. */
export function fabricRowBox(row: FabricRow): [number, number, number, number] { const [x0, y0, x1, y1] = row.chunk.box, [sx, sy] = row.scale; return [x0 * sx, y0 * sy, x1 * sx, y1 * sy]; }
/** Draws a row on a tile whose context maps the normalised frame to its pixels, in a cartographic style; false where the row
 * is not for this resolution. With a `raster`, a style that reads distant fabric as coverage draws it so. */
export function paintFabricRow(ctx: CanvasRenderingContext2D, row: FabricRow, inks: readonly FabricInk[], style?: FabricStyle, raster?: FabricRaster | null, textures?: CityTextures | null): boolean {
	const t = ctx.getTransform(), k = Math.abs(t.a) * row.scale[0]; if (!(k >= row.range[0] && k < row.range[1])) return false;
	const f = row.fade ? Math.max(0, Math.min(1, (k - row.fade[0]) / (row.fade[1] - row.fade[0]))) : 1, faded = f * f * (3 - 2 * f); if (faded <= 0) return false;
	const paths: (Path2D | null)[] = inks.map(() => null); let current: Path2D | null = null, lined = false;
	const path = (ink: number) => paths[ink] ?? (paths[ink] = new Path2D());
	const covering = !!style && style.coverage > 0 && !!raster && raster.begin(ctx, t, row.scale);
	const sink: FabricSink = {
		// Filling closes a shape by itself. Closing it here as well costs more the longer the path already is, and a row's paths hold thousands of shapes.
		move: (ink, x, y) => { current = path(ink); lined = inks[ink]!.width > 0; current.moveTo(x, y); }, line: (x, y) => { current!.lineTo(x, y); }, close: () => { if (lined) current!.closePath(); },
		dot: (ink, x, y, r) => { const p = path(ink); if (r * k < 1.2) p.rect(x - r, y - r, 2 * r, 2 * r); else { p.moveTo(x + r, y); p.arc(x, y, r, 0, Math.PI * 2); } },
		seg: (ink, ax, ay, bx, by) => { const p = path(ink); p.moveTo(ax, ay); p.lineTo(bx, by); },
	};
	if (covering) sink.splat = (ink, x, y, ex, ey, area) => raster.add(inks[ink]!, x, y, ex, ey, area);
	engine().drawFabric(row.data, row.chunk, row.layer, k, sink, style);
	if (covering) raster.flush(ctx, style.coverage * faded);
	ctx.save(); ctx.transform(row.scale[0], 0, 0, row.scale[1], 0, 0);
	paths.forEach((p, i) => { if (!p) return; const ink = inks[i]!; ctx.globalAlpha = ink.opacity * faded;
		if (ink.width > 0) { if (ink.stroke === 'none') return; ctx.strokeStyle = ink.stroke; ctx.lineWidth = Math.max(ink.width, .6 / k); ctx.lineCap = 'round'; ctx.stroke(p); }
		else if (ink.fill !== 'none') { ctx.fillStyle = ink.fill; ctx.fill(p);
			// Close up, a textured ink is shaded by its texture over the same shapes (the row's units are metres).
			const strength = ink.texture && textures ? CityTextures.fade(k) * (ink.textureAlpha ?? 1) : 0, pattern = strength > 0 ? textures!.pattern(ctx, ink.texture!, 1, 1) : null;
			if (pattern) { ctx.globalAlpha = ink.opacity * faded * strength; ctx.fillStyle = pattern; ctx.fill(p); } } });
	ctx.restore();
	return true;
}
/** The same row as SVG path data per ink, in metres beneath `transform`; `k` is the tile's pixels per metre. */
export function fabricRowSvg(row: FabricRow, k: number, style?: FabricStyle): { transform: string; paths: { ink: number; d: string }[] } {
	const parts: string[][] = [], digits = (v: number) => Number(v.toFixed(2)); let current: string[] = [];
	if (!(k >= row.range[0] && k < row.range[1])) return { transform: '', paths: [] };
	const at = (ink: number) => parts[ink] ?? (parts[ink] = []);
	engine().drawFabric(row.data, row.chunk, row.layer, k, {
		move: (ink, x, y) => { current = at(ink); current.push(`M${digits(x)},${digits(y)}`); }, line: (x, y) => { current.push(`L${digits(x)},${digits(y)}`); }, close: () => { current.push('Z'); },
		dot: (ink, x, y, r) => { at(ink).push(r * k < 1.2 ? `M${digits(x - r)},${digits(y - r)}h${digits(2 * r)}v${digits(2 * r)}h${digits(-2 * r)}Z` : `M${digits(x - r)},${digits(y)}a${digits(r)},${digits(r)} 0 1 0 ${digits(2 * r)},0a${digits(r)},${digits(r)} 0 1 0 ${digits(-2 * r)},0Z`); },
		seg: (ink, ax, ay, bx, by) => { at(ink).push(`M${digits(ax)},${digits(ay)}L${digits(bx)},${digits(by)}`); },
	}, style);
	const paths: { ink: number; d: string }[] = []; parts.forEach((list, ink) => { if (list?.length) paths.push({ ink, d: list.join('') }); });
	return { transform: `scale(${row.scale[0]} ${row.scale[1]})`, paths };
}
/** Bytes a fabric holds in its typed arrays, for scene budgets. */
export function fabricBytes(F: CityFabric): number {
	let total = (F.presentationYard?.byteLength ?? 0) + (F.presentationGround?.byteLength ?? 0) + (F.hiddenTrees?.byteLength ?? 0) + (F.civicKind?.byteLength ?? 0); for (const a of [F.parts, F.quads, F.joined, F.fences, F.fenceKind, F.casts.offsets, F.casts.coords, F.roof, F.material, F.storeys, F.owner, F.parcels, F.yard, F.grounds.kind, F.grounds.offsets, F.grounds.coords, F.trees, F.stalls, F.stallColour, F.carts, F.wells, F.docks, F.boats, F.cargo, F.works, F.workKind, F.clamps, F.props, F.propKind, F.quayEdges, F.landmarks, F.landmarkKind, F.landmarkOf, ...Object.values(F.buildings)]) total += a.byteLength;
	return total;
}
