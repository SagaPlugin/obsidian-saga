// The classic scripts remain directly usable from file:// in the standalone Lab.
// esbuild bundles these same initialisers; the worker receives their source, never
// a separately maintained copy of the generation algorithms.
import '../../../../tools/city-structure-lab/js/util.js';
import '../../../../tools/city-structure-lab/js/geom.js';
import '../../../../tools/city-structure-lab/js/graph.js';
import '../../../../tools/city-structure-lab/js/terrain.js';
import '../../../../tools/city-structure-lab/js/capabilities.js';
import '../../../../tools/city-structure-lab/js/saga-import.js';
import '../../../../tools/city-structure-lab/js/skeleton.js';
import '../../../../tools/city-structure-lab/js/growth.js';
import '../../../../tools/city-structure-lab/js/streets.js';
import '../../../../tools/city-structure-lab/js/blocks.js';
import '../../../../tools/city-structure-lab/js/generate.js';
import '../../../../tools/city-structure-lab/js/fabric.js';
import '../../../../tools/city-structure-lab/js/fabric-desert.js';
import '../../../../tools/city-structure-lab/js/fabric-chinese.js';
import '../../../../tools/city-structure-lab/js/fabric-fantasy.js';
import '../../../../tools/city-structure-lab/js/fabric-classical.js';
import '../../../../tools/city-structure-lab/js/fabric-norse.js';
import type { MapDocument } from '../../maps-model';
import type { Checkpoint } from '../../landscape/maps-v2-mesh';
import type { CityDistrictRole, CityInstitution } from '../maps-city-profile';
import type { UrbanRoadsideSite } from '../maps-city';

export type LabPoint = [number, number];
export interface LabWall { polygon: LabPoint[]; gates: { x: number; y: number; kind?: string }[]; closed?: boolean; kind?: 'town' | 'citadel' | 'precinct'; towers?: number; /** Metres of open glacis kept outside it (imported fortification). */ glacis?: number; phase?: number; ends?: ['bank' | 'bastion' | 'tower', 'bank' | 'bastion' | 'tower']; /** Sides of the course over a channel: the side index, what is built there and the channel's width in metres. */ crossings?: { segment: number; kind: 'culvert' | 'water-gate'; width: number }[]; }
export interface LabModel {
    components?: { land: number; centre: string }[];
    harbours?: { access: number; water: string; piers: LabPoint[] }[];
    meta: { seed: number; world: { width: number; height: number; cell: number }; foundingInfluences?: ('inland'|'coastal'|'lakeside'|'harbour'|'river-mouth'|'elevated'|'valley'|'river-crossing')[] };
    nodes: { id: number; x: number; y: number; land?: number }[];
    streets: { id: number; a: number; b: number; kind: 'primary' | 'secondary' | 'local'; bridge?: boolean; quay?: boolean; lane?: boolean; route?: number; inherited?: string; inheritedRoads?: string[]; sourceClass?: 'primary' | 'secondary' | 'trail' }[];
    centres: { id: string; x: number; y: number; name?: string; identity?: 'principal' | 'secondary' | 'access'; role?: CityDistrictRole; phase?: 2; land?:number }[];
    entrances: { id: number; x: number; y: number; source: string; connected: boolean; land?:number }[];
    neighbourhoods: { id: number; district: number; character: string; episode: number; outline: LabPoint[][]; x: number; y: number }[];
    districts: { id: number; name: string; character: string; episode: number; neighbourhoods: number[]; role?: string }[];
    blocks: { id: number; polygon: LabPoint[]; neighbourhood: number; areaM2: number }[];
    /** `market` marks a market square the accepted statistics asked for beyond the founding one. */
    publicSpaces: { id: string; type: string; name: string; polygon: LabPoint[]; kind?: CityInstitution; market?: boolean }[];
    footprint: { loops: LabPoint[][]; areaHa: number; targetHa: number; grownHa: number; demandHa?: number };
    walls: LabWall | LabWall[] | null;
    /** Spur lanes kept for a purpose (imported generation): frontage chains and terminal access with its site. */
    roadside?: { purpose: 'ribbon' | 'approach' | 'terminal' | 'track'; neighbourhood: number; nodes: number[]; site?: { kind: UrbanRoadsideSite; x: number; y: number } }[];
    /** `advisory`: a style check the engine kept the City in spite of (a dominant street bearing); never a refusal. */
    diagnostics: { id: string; ok: boolean; detail: string; advisory?: boolean }[];
    /** `adaptation`: what the engine changed to complete this City on its ground (generate.js, `L.adaptSaga`); absent where it was generated as asked. */
    generation?: { notes?: string[]; adaptation?: { level: number; changes: string[] } };
}
interface LabEngine { initialisers: Record<string, () => void>; SAGA_RANDOM_REVISION: string; ADAPT_MAX: number; }
// Classic initialisers and this module share the plugin window. Each generation
// copies them into its own worker, independent of the active leaf's window.
const engine = (window as typeof window & { CityLab: LabEngine }).CityLab;
export const LAB_RANDOM_REVISION = engine.SAGA_RANDOM_REVISION;
/** The last adaptation level the engine can generate at (generate.js). */
export const LAB_ADAPT_MAX = engine.ADAPT_MAX;
export interface LabRun { model: LabModel; timings: Record<string, number>; }
export interface LabFrameFocus { founder: LabPoint; focus: LabPoint; }

/** Local worker only. Termination cancels even a long synchronous algorithm phase;
 * checkpoints also preserve the caller's cooperative cancellation contract. No
 * fallback executes the expensive engine on Obsidian's UI thread. */
export function runCityLab(doc: MapDocument, checkpoint: Checkpoint, progress: (phase: string) => void, signal: AbortSignal | undefined, frameOnly: true): Promise<LabFrameFocus | null>;
export function runCityLab(doc: MapDocument, checkpoint: Checkpoint, progress: (phase: string) => void, signal?: AbortSignal, frameOnly?: false, adapt?: number): Promise<LabRun>;
/** `adapt`: the adaptation level generation starts from (0: as the Profile asks). The engine still climbs from there on its own. */
export async function runCityLab(doc: MapDocument, checkpoint: Checkpoint, progress: (phase: string) => void, signal?: AbortSignal, frameOnly = false, adapt = 0): Promise<LabRun | LabFrameFocus | null> {
    await checkpoint();
    if (typeof Worker === 'undefined') throw new Error('City generation requires a local Web Worker. No map was changed.');
    const source = Object.values(engine.initialisers).map(fn => `(${fn.toString()})();`).join('\n') + `
    self.onmessage = ({data}) => {
      const timings = {}, started = performance.now(); let phase = 'import', since = started;
      try {
        const L = globalThis.CityLab;
        const saga = L.importSagaCity(data.document, '', {urbanRevision:L.SAGA_RANDOM_REVISION});
        if (data.frameOnly) {
          const cfg = L.sagaConfig(saga), T = L.buildSagaTerrain(saga, cfg);
          if (!(T.shore || T.relief || cfg.pattern === 'waterfront')) { self.postMessage({result:null}); return; }
          const at = L.sagaMarketAnchor(T, cfg);
          // A frame already holding independently developable islands must keep
          // those holdings. Focusing only the principal site could crop one out.
          if(T.shore && L.sagaIslandAnchors(T,cfg,at.M).length) { self.postMessage({result:null}); return; }
          const bins = new Uint32Array(Math.ceil(Math.hypot(T.W,T.H)/T.c)+1);
          // Fit the physical frame to the founding site and the nearest usable
          // ground its demand needs. This is a framing measurement, not another
          // growth/layout algorithm. Whole raster rings keep this O(cells).
          const ring = i => Math.floor(Math.hypot(T.cx(i)-at.M[0],T.cy(i)-at.M[1])/T.c);
          for (let i=0;i<T.n;i++) if(T.canDev(i)) bins[ring(i)]++;
          const needed = Math.ceil(saga.target*1e6/(T.c*T.c)); let count=0, radius=0;
          while(radius<bins.length-1 && count+bins[radius]<needed) count+=bins[radius++];
          let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
          for(let i=0;i<T.n;i++) if(T.canDev(i)&&ring(i)<=radius) {
            const x=T.cx(i),y=T.cy(i);x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
          }
          self.postMessage({result:{founder:at.M,focus:[(x0+x1)/2,(y0+y1)/2]}}); return;
        }
        const steps = L.generateSteps({seed:saga.info.urbanSeed, scale:'city', geography:saga.founding === 'crossroads' ? 'inland' : 'river', saga, adapt:data.adapt|0});
        let item;
        do {
          item = steps.next();
          timings[phase] = (timings[phase] || 0) + performance.now() - since;
          since = performance.now();
          if (!item.done) { phase = item.value; self.postMessage({phase}); }
        } while (!item.done);
        timings.total = performance.now() - started;
        // Physical geography already belongs to the accepted document. Lab-only
        // contours/open-ground diagnostics are not transported back to the UI.
        const model=item.value;
        timings.passes=model.generation.demandCalibration?.length||1;
        if(model.generation.streetBudget){timings.streetSteps=model.generation.streetBudget.used;timings.streetLimit=model.generation.streetBudget.limit;timings.streetPending=model.generation.streetBudget.pending;}
        if(model.generation.streetBudget?.surveyCandidates){timings.surveyCandidates=model.generation.streetBudget.surveyCandidates;timings.surveySegments=model.generation.streetBudget.surveySegments;timings.surveyLimit=model.generation.streetBudget.surveyLimit;}
        const {geography,openGround,...represented}=model;
        represented.meta={seed:model.meta.seed,world:model.meta.world,...(model.meta.foundingInfluences?{foundingInfluences:model.meta.foundingInfluences}:{})};
        self.postMessage({result:{model:represented,timings}});
      } catch (error) { self.postMessage({error:String(error.message || error)}); }
    };`;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    let worker: Worker;
    try { worker = new Worker(url); } finally { URL.revokeObjectURL(url); }
    try {
        return await new Promise<LabRun | LabFrameFocus | null>((resolve, reject) => {
            let finished = false, timer: number | undefined;
            const finish = (error?: Error, result?: LabRun | LabFrameFocus | null) => {
                if (finished) return;
                finished = true; if (timer !== undefined) window.clearTimeout(timer); signal?.removeEventListener('abort', abort);
                if (error) reject(error); else if (result !== undefined) resolve(result);
            };
            const abort = () => finish(new Error('Generation cancelled. No output was committed.'));
            const poll = async () => {
                try { await checkpoint(); if (!finished) timer = window.setTimeout(() => { void poll(); }, 16); }
                catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
            };
            signal?.addEventListener('abort', abort, { once: true });
            if (signal?.aborted) { abort(); return; }
            worker.onerror = event => finish(new Error(`City engine worker failed: ${event.message}`));
            worker.onmessage = (event: MessageEvent<{ phase?: string; error?: string; result?: LabRun | LabFrameFocus | null }>) => {
                if (finished) return;
                if (event.data.error) finish(new Error(event.data.error));
                else if ('result' in event.data) finish(undefined, event.data.result);
                else if (event.data.phase) {
                    try { progress(event.data.phase); } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
                }
            };
            // Founding reads physical inputs and urban provenance only. Do not
            // clone a previous metropolis's urban/municipal payload into this
            // short-lived preflight worker; the accepted document stays intact.
            const document = frameOnly ? { ...doc, layers: doc.layers.map(layer => layer.kind === 'urban' ? { ...layer, urban: undefined }
                : layer.kind === 'municipal' ? { ...layer, municipal: undefined } : layer) } : doc;
            try { worker.postMessage({document,frameOnly,adapt}); void poll(); } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
        });
    } finally { worker.terminate(); }
}
