import '../../../../tools/city-structure-lab/js/capabilities.js';
import type { CityProfile, CityEnvironment } from '../maps-city-profile';
import type { MapDocument } from '../../maps-model';

export interface CityCapabilityInput {
	profile?: Pick<CityProfile, 'pattern' | 'centres' | 'walls'> & Partial<Omit<CityProfile, 'pattern' | 'centres' | 'walls'>>;
	extent?: { widthKm: number; heightKm: number };
	geography?: { linked?: boolean; coast?: boolean; lake?: boolean; river?: boolean };
	lakes?: number;
	landform?: string;
	/** A City generated without a Region (Step 7A): its own recipe makes its land and water. */
	standalone?: boolean;
}
export interface CityCapabilities { issues: string[]; cells: number; cell: number; maxCells: number; maxAreaKm2: number; optionIssue(key: string, value: string | number): string | null; }
// Same plugin-window registry as the shared worker initialisers, independent of a leaf's popout window.
const engine = (window as typeof window & { CityLab: { cityCapabilities(input: CityCapabilityInput): CityCapabilities } }).CityLab;
export const cityCapabilities = (input: CityCapabilityInput): CityCapabilities => engine.cityCapabilities(input);

/** Known geography only; generated terrain is checked again before the urban worker. A standalone City whose ground is not
 * generated yet is known by what its own recipe asks for. */
export function cityCapabilityInput(doc: Pick<MapDocument, 'generator' | 'layers'>): CityCapabilityInput {
	const v = doc.generator.v2, held = v?.inherited, local = !held && v?.recipe.scale === 'city' ? v.recipe.local : undefined;
	const field = (type: string) => { const g = held?.anchors.find(a => a.ref.type === type)?.geometry; return g?.shape === 'field' ? g.samples.map(s => s.value) : []; };
	const boundary = doc.layers.find(l => l.kind === 'boundary')?.simulation;
	if (local && v && boundary?.kind !== 'domain') return { ...(v.settlement ? { profile: v.settlement.profile } : {}), extent: v.recipe.extent, lakes: v.recipe.constraints.lakes.max, landform: v.recipe.constraints.landform, standalone: true,
		geography: { linked: false, coast: v.recipe.constraints.landform !== 'landlocked', lake: v.recipe.constraints.lakes.max > 0, river: local.river || v.recipe.constraints.rivers.max > 0 } };
	return { ...(v?.settlement ? { profile: v.settlement.profile } : {}), ...(v ? { extent: v.recipe.extent, lakes: v.recipe.constraints.lakes.max } : {}), ...(local ? { landform: v!.recipe.constraints.landform, standalone: true } : {}),
		geography: { linked: !!held, coast: field('land').some(x => x <= 0) || boundary?.kind === 'domain' && boundary.mask.some(x => x <= 0),
			lake: field('lake').some(x => x > 0) || !!held?.anchors.some(a=>a.ref.type==='lake-body'&&a.geometry.shape==='area') || !!doc.layers.find(l => l.kind === 'water')?.features.some(f=>['lake','salt-lake'].includes(f.kind)),
			river: !!held?.anchors.some(a=>a.ref.type==='river') || !!doc.layers.find(l=>l.kind==='rivers')?.features.length } };
}
export const cityEnvironmentCapabilities = (environment: CityEnvironment, profile: CityProfile): CityCapabilities => cityCapabilities({ profile, geography: { coast: environment.coast, lake: environment.lake, river: environment.river !== 'none' } });

/** The current shared Lab's production profile boundary, used before creation and by generation. */
export function cityLabProfileIssue(profile: CityProfile): string | null {
	return cityCapabilities({ profile }).issues.join(' ') || null;
}
