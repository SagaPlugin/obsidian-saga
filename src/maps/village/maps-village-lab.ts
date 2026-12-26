// Saga's runtime path to the one Village engine. The classic scripts stay directly
// usable from file:// in the standalone Village Lab; esbuild bundles these same
// initialisers and the worker receives their source, never a maintained copy.
// Shared foundation: City Lab's util/geom/graph and its strict physical-frame reader.
import '../../../tools/city-structure-lab/js/util.js';
import '../../../tools/city-structure-lab/js/geom.js';
import '../../../tools/city-structure-lab/js/graph.js';
import '../../../tools/city-structure-lab/js/saga-import.js';
import '../../../tools/village-structure-lab/js/contract.js';
import '../../../tools/village-structure-lab/js/physical.js';
import '../../../tools/village-structure-lab/js/capabilities.js';
import '../../../tools/village-structure-lab/js/compose.js';
import '../../../tools/village-structure-lab/js/access.js';
import '../../../tools/village-structure-lab/js/holdings.js';
import '../../../tools/village-structure-lab/js/parcels.js';
import '../../../tools/village-structure-lab/js/forms.js';
import '../../../tools/village-structure-lab/js/livelihoods.js';
import '../../../tools/village-structure-lab/js/land.js';
import '../../../tools/village-structure-lab/js/refine.js';
import '../../../tools/village-structure-lab/js/fabric.js';
import '../../../tools/village-structure-lab/js/engine.js';
import type { MapDocument, MapPoint } from '../maps-model';
import type { VillageLayer, VillageStructure, VillageParameter, VillageProfile } from './maps-village';

export type VillageCapabilityState = 'supported' | 'limited' | 'refused';
export interface VillageLoreReading { state: 'unset' | 'valid' | 'invalid'; value: string | number | null; }
export interface VillageLabProfile { form?: string; livelihood?: string; supporting?: string; compactness?: string; dispersion?: string; age?: string; prosperity?: string; countryside?: string; palisade?: string; core?: string; }
/** One accepted physical child frame (`document`) or a Lab synthetic preset, never both. With `request: 'document'` the
 * engine reads the seed, Profile and population from the saved Village map itself (`V.villageRequest`). */
export type VillageLabInput = ({ document?: MapDocument; synthetic?: { preset: string; seed: number }; detailSalt?: number }) & (
	{ request: 'document'; seed?: undefined; profile?: undefined; population?: undefined } |
	{ request?: undefined; seed: number | { mapSeed: string; salt?: number }; profile: VillageLabProfile; population: { lore?: VillageLoreReading; region?: number | null; provisional?: number } });
/** The engine's model (`village-lab-9`): capability, composition state, stored structure, shortfalls and checks. */
export interface VillageLabModel {
	format: string;
	meta: { engine: string; random: string; seed: number; units: 'm'; frame: { width: number; height: number; cell: number }; source: Record<string, unknown> };
	demand: { population: { value: number | null; source: 'lore' | 'provisional' | 'region' | 'default'; band: string | null } };
	profile: { form: string | null; livelihood: string | null; supporting: string | null };
	capability: { state: VillageCapabilityState; issues: string[]; disclosures: string[] };
	composition: { state: 'generated' | 'refused'; form: string; livelihood: string; supporting: string | null; secondary: string | null; automatic: boolean; landing?: string };
	ground: Record<string, unknown>;
	structure: VillageStructure;
	shortfalls: string[];
	summary: Record<string, unknown> | null;
	generation: { phases: { id: string; status: string }[]; substreams: Record<string, number> };
	diagnostics: { id: string; label: string; ok: boolean; detail: string }[];
}
export interface VillageLabRun { model: VillageLabModel; layer: VillageLayer | null; timings: Record<string, number>; }
/** Derived fabric of a stored structure (`V.deriveFabric`): never stored, reconstructed by every reader. */
export interface VillageFabric {
	/** `holding` is null for a building of a place (a market's cross and stalls). */
	buildings: { holding: string | null; site?: string; role: string; ring: MapPoint[]; ridge: MapPoint[] | null; roof: 'thatch' | 'tile' | 'stone' | 'shingle' }[];
	crofts: MapPoint[][]; yards: MapPoint[][]; gardens: MapPoint[][]; beds: MapPoint[][]; hedges: MapPoint[][]; walls: MapPoint[][]; trees: [number, number, number][]; strips: MapPoint[][];
	/** Work detail: net racks (lines), timber stacks, boats drawn up, spoil heaps and ponds (polygons). */
	racks: MapPoint[][]; stacks: MapPoint[][]; boats: MapPoint[][]; spoil: MapPoint[][]; ponds: MapPoint[][];
	/** A holding's rear land where it is an orchard or rough ground (paddocks are drawn with the crofts). */
	orchards: MapPoint[][]; rough: MapPoint[][];
	roofShade: MapPoint[][]; roofLines: MapPoint[][]; chimneys: MapPoint[][]; gates: MapPoint[][];
	buildingShadow: MapPoint[][]; roofLight: MapPoint[][]; roofCourses: MapPoint[][];
	fieldFurrows: MapPoint[][]; fieldEdges: MapPoint[][]; treeCrowns: MapPoint[][][]; treeLight: MapPoint[][]; treeShadow: MapPoint[][];
	hedgeLeaf: MapPoint[][]; palisade: MapPoint[][]; palisadePosts: MapPoint[][]; palisadeGates: MapPoint[][];
	/** What a layer of the current drawing `revision` adds; absent on layers accepted before it. */
	fences?: MapPoint[][]; paving?: MapPoint[][]; parterres?: MapPoint[][]; gardenWalks?: MapPoint[][]; flowers?: MapPoint[][]; wells?: MapPoint[][];
	pits?: MapPoint[][]; trams?: MapPoint[][]; heathWash?: MapPoint[][][]; coupes?: MapPoint[][][];
	/** The palisade as one structure: ditch, bank with its slope and strokes, walk, stakes, and the gatehouses over its openings. */
	palisadeDitch?: MapPoint[][]; palisadeDeep?: MapPoint[][]; palisadeBank?: MapPoint[][]; palisadeSlope?: MapPoint[][]; palisadeHatch?: MapPoint[][]; palisadeShade?: MapPoint[][]; palisadeWalk?: MapPoint[][];
	palisadePlank?: MapPoint[][]; palisadeStakes?: MapPoint[][][]; palisadeTips?: MapPoint[][]; palisadeRail?: MapPoint[][]; gateShadow?: MapPoint[][]; gateRoof?: MapPoint[][]; gateRoofDark?: MapPoint[][]; gateLines?: MapPoint[][]; gatePosts?: MapPoint[][];
	/** Illustrated-only presentation, independent of occupancy and the existing fabric streams. */
	hedgeCrowns: MapPoint[][][]; hedgeLight: MapPoint[][]; hedgeGrain: MapPoint[][]; hedgeBoughs: MapPoint[][]; hedgeShadow: MapPoint[][];
	landWash: MapPoint[][][]; landGrass: MapPoint[][]; landBloom: MapPoint[][]; landScrub: MapPoint[][]; cropMarks: MapPoint[][];
	yardGreen: MapPoint[][]; yardWear: MapPoint[][]; yardGrass: MapPoint[][]; yardShrub: MapPoint[][]; yardStone: MapPoint[][]; yardPath: MapPoint[][];
	gardenSoil: MapPoint[][]; gardenLeaf: MapPoint[][]; workDetail: MapPoint[][]; workLight: MapPoint[][];
	verge: MapPoint[][]; vergeGrass: MapPoint[][]; commonPath: MapPoint[][]; pondGrowth: MapPoint[][]; pondReed: MapPoint[][];
	/** Optional yard objects, independent of the counted/generated building list. */
	props: { holding: string; kind: string; ring: MapPoint[] }[];
	propShadow: MapPoint[][]; propTimber: MapPoint[][]; propLight: MapPoint[][]; propDarkFill: MapPoint[][]; propMetal: MapPoint[][];
	propSack: MapPoint[][]; propStraw: MapPoint[][]; propClay: MapPoint[][]; propStone: MapPoint[][]; propRoof: MapPoint[][]; propRoofShade: MapPoint[][];
	propDark: MapPoint[][]; propFine: MapPoint[][]; propLightLine: MapPoint[][];
}
export interface VillageShoreFabric { pondGrowth: MapPoint[][]; pondReed: MapPoint[][]; rockMark: MapPoint[][]; }

interface Registry { initialisers: Record<string, () => void>; }
export interface VillageSuggestionContext { population: number; roads: boolean; forest: boolean; rugged: boolean; water: boolean; }
interface VillageEngine extends Registry {
	specialtyBuilding(building: VillageFabric['buildings'][number]): { solid: MapPoint[][]; lines: MapPoint[][] };
	deriveFabric(structure: VillageStructure, seed: number, options?: VillageLayer['fabric']): VillageFabric;
	deriveFabricSteps(structure: VillageStructure, seed: number, options?: VillageLayer['fabric'] & { land?: boolean }): Generator<void, VillageFabric>;
	buildingCountsSteps(structure: VillageStructure, seed: number, options?: VillageLayer['fabric']): Generator<void, Record<string, number>>;
	suggestProfile(context: VillageSuggestionContext, seed: string, roll: number, previous: VillageProfile, locked: VillageParameter[], only?: VillageParameter): Omit<VillageProfile, 'supporting'> & { supporting: VillageProfile['supporting'] | 'none' };
	fromSaga(doc: MapDocument): unknown;
	crossingMarks(frame: unknown, structure: VillageStructure): VillageCrossingMark[];
	shoreFabricSteps(frame: unknown, seed: number): Generator<void, VillageShoreFabric>;
}
const shared = (window as typeof window & { CityLab: Registry }).CityLab;
const village = (window as typeof window & { VillageLab: VillageEngine }).VillageLab;
/** The City initialisers Village needs, in load order. City's own worker and registry are unchanged. */
export const VILLAGE_SHARED_INITIALISERS = ['util', 'geom', 'graph', 'saga-import'] as const;
/** The engine's derived fabric of a stored Village structure, on the UI thread: bounded by the structure (a few hundred
 * buildings and strips for a typical village) and cached by the caller per accepted layer. */
export function villageFabric(structure: VillageStructure, seed: number, options?: VillageLayer['fabric']): VillageFabric { return village.deriveFabric(structure, seed, options); }
/** `land: false` leaves out the loose trees, washes and tufts of the land, for a reader that draws its ground cartography instead. */
export function villageFabricSteps(structure: VillageStructure, seed: number, options?: VillageLayer['fabric'], land = true): Generator<void, VillageFabric> { return village.deriveFabricSteps(structure, seed, land ? options : { ...options!, land }); }
export function villageBuildingCountsSteps(layer: VillageLayer): Generator<void, Record<string, number>> { return village.buildingCountsSteps(layer.structure, layer.seed, layer.fabric); }
export function villageSuggestions(context: VillageSuggestionContext, seed: string, roll: number, previous: VillageProfile, locked: VillageParameter[], only?: VillageParameter): VillageProfile {
	const result = village.suggestProfile(context, seed, roll, previous, locked, only);
	return { ...result, supporting: result.supporting === 'none' ? null : result.supporting };
}
export interface VillageCrossingMark { kind: 'inherited' | 'ford'; deck: MapPoint[]; left: MapPoint[]; right: MapPoint[]; width: number; }
export function villageCrossingMarks(doc: MapDocument, structure: VillageStructure): VillageCrossingMark[] {
	return structure.routes.some(r => r.crossing) ? village.crossingMarks(village.fromSaga(doc), structure) : [];
}
/** Read the neutral physical frame once for both margins and exact crossing marks. */
export function* villagePhysicalDrawing(doc: MapDocument, structure: VillageStructure, seed: number): Generator<void, VillageShoreFabric & { crossings: VillageCrossingMark[] }> {
	if (!doc.generator?.v2) return { pondGrowth: [], pondReed: [], rockMark: [], crossings: [] };
	// Explicit detach retains accepted physical layers and crossing geometry. The
	// same strict reader handles linked and independent Village frames.
	const frame = village.fromSaga(doc);
	yield;
	const shore = yield* village.shoreFabricSteps(frame, seed);
	return { ...shore, crossings: village.crossingMarks(frame, structure) };
}

export function villageWorkerSource(): string {
	const missing = VILLAGE_SHARED_INITIALISERS.filter(key => !shared.initialisers[key]);
	if (missing.length) throw new Error(`Village engine is missing shared City Lab initialisers: ${missing.join(', ')}.`);
	return [...VILLAGE_SHARED_INITIALISERS.map(key => shared.initialisers[key]!), ...Object.values(village.initialisers)].map(fn => `(${fn.toString()})();`).join('\n') + `
    self.onmessage = ({data}) => {
      const timings = {}, started = performance.now(); let phase = 'import', since = started;
      try {
        const V = globalThis.VillageLab, input = data.input;
        const frame = input.document ? V.fromSaga(input.document, input.document.mapId) : V.synthetic(input.synthetic.preset, input.synthetic.seed);
        const request = input.request === 'document' ? V.villageRequest(input.document) : input;
        timings.import = performance.now() - started; since = performance.now();
        const steps = V.generateSteps({ frame, seed: request.seed, profile: request.profile, population: request.population, detailSalt:request.detailSalt });
        let item;
        do {
          item = steps.next();
          timings[phase] = (timings[phase] || 0) + performance.now() - since; since = performance.now();
          if (!item.done && item.value !== phase) { phase = item.value; self.postMessage({ phase }); }
        } while (!item.done);
        timings.total = performance.now() - started;
        self.postMessage({ result: { model: item.value, layer: V.villageLayer(item.value), timings } });
      } catch (error) { self.postMessage({ error: String(error.message || error) }); }
    };`;
}

/** Local worker only, as City's: termination cancels even a long synchronous phase, and
 * no fallback runs the engine on Obsidian's UI thread. Nothing is written anywhere. */
export async function runVillageLab(input: VillageLabInput, progress: (phase: string) => void, signal?: AbortSignal): Promise<VillageLabRun> {
	if (!!input.document === !!input.synthetic) throw new Error('Village generation needs exactly one physical source.');
	if (input.request === 'document' && !input.document) throw new Error('A Village request is read from a saved map document.');
	if (typeof Worker === 'undefined') throw new Error('Village generation requires a local Web Worker. No map was changed.');
	const url = URL.createObjectURL(new Blob([villageWorkerSource()], { type: 'text/javascript' }));
	let worker: Worker;
	try { worker = new Worker(url); } finally { URL.revokeObjectURL(url); }
	try {
		return await new Promise<VillageLabRun>((resolve, reject) => {
			let finished = false;
			const finish = (error?: Error, result?: VillageLabRun) => {
				if (finished) return;
				finished = true; signal?.removeEventListener('abort', abort);
				if (error) reject(error); else if (result) resolve(result);
			};
			const abort = () => finish(new Error('Generation cancelled. No output was committed.'));
			signal?.addEventListener('abort', abort, { once: true });
			if (signal?.aborted) { abort(); return; }
			worker.onerror = event => finish(new Error(`Village engine worker failed: ${event.message}`));
			worker.onmessage = (event: MessageEvent<{ phase?: string; error?: string; result?: VillageLabRun }>) => {
				if (finished) return;
				if (event.data.error) finish(new Error(event.data.error));
				else if (event.data.result) finish(undefined, event.data.result);
				else if (event.data.phase) {
					try { progress(event.data.phase); } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
				}
			};
			try { worker.postMessage({ input }); } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
		});
	} finally { worker.terminate(); }
}

/** Refuse a Village proposal before guarded storage, without a substitute layout. */
export class VillageRefusal extends Error {}
/** The `village` layer for a Village map's freshly generated physical ground, read from its own saved request. A refused
 * request, a composition this stage does not generate, or a failed structural check refuses the whole proposal: nothing
 * is kept from an earlier layer and nothing is written. */
export async function generateVillageLayer(doc: MapDocument, progress: (phase: string) => void, signal?: AbortSignal): Promise<VillageLayer> {
	const run = await runVillageLab({ document: doc, request: 'document' }, progress, signal), model = run.model;
	if (model.capability.state === 'refused') throw new VillageRefusal(`Village generation refused: ${model.capability.issues.join(' ')} No map was changed.`);
	if (model.composition.state !== 'generated' || !run.layer) throw new VillageRefusal('Nothing was generated for this Village request. No map was changed.');
	const failed = model.diagnostics.filter(check => !check.ok);
	if (failed.length) throw new VillageRefusal(`Village structure refused: ${failed.map(check => `${check.label}: ${check.detail}`).join('; ')}. No map was changed.`);
	return run.layer;
}

export function villageSpecialtyBuilding(building: VillageFabric['buildings'][number]): { solid: MapPoint[][]; lines: MapPoint[][] } { return village.specialtyBuilding(building); }
