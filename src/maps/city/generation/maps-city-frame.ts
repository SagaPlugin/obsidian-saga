import type { MapDocument } from '../../maps-model';
import type { GenerationOptions } from '../../landscape/maps-generator';
import type { RegenerationPlan } from '../../generation/maps-regeneration';
import type { Checkpoint } from '../../landscape/maps-v2-mesh';
import { cityFrameKm, refitSettlement, settlementFrameNeed, type CityFrameSuggestion } from '../maps-city';
import { cityCapabilities, cityCapabilityInput } from '../engine/maps-city-lab-profile';
import { urbanNeed } from '../maps-city-profile';
import { villageFrameKm, type VillageProfile } from '../../village/maps-village';
import { normalizeCityRecipe, type CityRecipe, type V2Recipe } from '../../landscape/maps-v2-recipe';
import { runCityLab } from '../engine/maps-city-lab';
import { generateCityV2 } from './maps-city-v2';
import { pointFrame, toParent } from '../../landscape/maps-continuity';

/** The frame a standalone settlement asks for now, as a recipe to generate its whole map from, or null while `recipe` already has that frame, the settlement cannot be
 * generated on it, or the map is not standalone. Such a map makes its own ground, so its frame is the author's to choose: it is offered and never follows by itself. */
export function standaloneFrameRecipe(doc: MapDocument, recipe: V2Recipe, lorePopulation?: number): CityRecipe | null {
	const config = doc.generator.v2; if (!config || config.inherited || recipe.scale !== 'city' || !recipe.local) return null;
	const need = config.settlement ? settlementFrameNeed(doc, lorePopulation) : null, size = config.village ? villageFrameKm(config.village.population.value, config.village.profile) : need ? cityFrameKm(need) : null;
	if (!size || size[0] === recipe.extent.widthKm && size[1] === recipe.extent.heightKm) return null;
	const next = normalizeCityRecipe({ ...recipe, extent: { widthKm: size[0], heightKm: size[1] }, ...(config.village ? { surroundings: config.village.profile.countryside !== 'near' } : {}) });
	return config.settlement && cityCapabilities(cityCapabilityInput({ generator: { ...doc.generator, v2: { ...config, recipe: next } }, layers: [] })).issues.length ? null : next;
}
/** Whether the author chose the frame a standalone map has: it is another one than its streets or Village layout, as last generated, asked for. Derived from the
 * inputs their key holds; false where they say nothing. */
export function standaloneFrameOwn(doc: MapDocument): boolean {
	const recipe = doc.generator.v2?.recipe, village = !!doc.generator.v2?.village; if (recipe?.scale !== 'city') return false;
	let inputs: unknown; try { const key: unknown = JSON.parse(doc.layers.find(layer => layer.kind === (village ? 'village' : 'urban'))?.generatedWith?.key ?? 'null'); inputs = Array.isArray(key) && Array.isArray(key[5]) ? key[5][1] : null; } catch { return false; }
	let size: [number, number] | null = null;
	if (village) { const [profile, people] = Array.isArray(inputs) ? inputs as [Partial<VillageProfile> | undefined, { value?: number } | undefined] : []; if (profile && typeof people?.value === 'number') size = villageFrameKm(people.value, profile); }
	else { const need = urbanNeed(inputs); if (need) size = cityFrameKm({ ...need, surroundings: recipe.surroundings, profiled: true }); }
	return !!size && [recipe.extent.widthKm, recipe.extent.heightKm].some((km, k) => Math.abs(size[k]! / km - 1) > .02);
}
/** A standalone settlement generated as a whole on another frame. A City's built-up area may have been capped by the frame it had, so its profile is accepted
 * again: for the new frame before it is founded, and on the ground it is founded on before its streets, as when it was created. */
export function generateResizedSettlement(input: MapDocument, plan: RegenerationPlan, options: GenerationOptions, lorePopulation?: number): Promise<MapDocument> {
	if (!plan.v2?.settlement) return generateCityV2(input, plan, options);
	const fitted = { ...input, generator: { ...input.generator, v2: structuredClone(plan.v2) }, layers: [] }; refitSettlement(fitted, lorePopulation, true);
	return generateCityV2({ ...input, generator: fitted.generator }, { ...plan, v2: fitted.generator.v2 }, options, undefined, physical => refitSettlement(physical, lorePopulation, true));
}

/** Measure actual geographical founding before urban generation. The frame follows
 * that site and nearby usable ground; the Region point retains its identity. No
 * camera crop or transport of generated urban geometry is involved. */
export async function cityFoundingFrame(doc: MapDocument, checkpoint: Checkpoint, signal: AbortSignal): Promise<CityFrameSuggestion | null> {
	const held = doc.generator.v2?.inherited;
	if (!held || doc.scale !== 'city') return null;
	const measured = await runCityLab(doc, checkpoint, () => {}, signal, true);
	await checkpoint();
	if (!measured) return null;
	const centre = held.anchors.find(a => a.ref.type === 'city-centre')?.geometry;
	if (centre?.shape !== 'point') throw new Error('City framing needs its accepted Region point.');
	const frameKm = held.transform.childKm, anchorKm = frameKm.map((v, k) =>
		Math.round((v / 2 + centre.point[k]! * v - measured.focus[k]! / 1000) * 1000) / 1000) as [number, number];
	if (anchorKm.some((v, k) => !Number.isFinite(v) || v < 0 || v > frameKm[k]!)) throw new Error('The founding frame cannot retain the City’s Region point. No map was changed.');
	// Ignore raster-sized movement; it would remesh ground without improving focus.
	const proposed = pointFrame(toParent(held.transform, centre.point), held.transform.parentKm, frameKm, anchorKm);
	if (proposed.originKm.every((v, k) => Math.abs(v - held.transform.originKm[k]!) < Math.max(.02, frameKm[k]! * .015))) return null;
	return { frameKm: [frameKm[0], frameKm[1]], anchorKm };
}

/** Reframe at most once, before streets exist. Both physical passes use the same
 * seed/salts; only the final one is published through the caller's guarded link. */
export function generateFramedCity(input: MapDocument, plan: RegenerationPlan, options: GenerationOptions,
	apply: (frame: CityFrameSuggestion) => MapDocument): Promise<MapDocument> {
	if (!plan.regenerated.includes('boundary') || !plan.regenerated.includes('urban')) throw new Error('Founding frame fitting requires whole City regeneration.');
	if (!plan.v2?.settlement?.statistics.districts.length) return generateCityV2(input, plan, options);
	// This disposable measurement uses the same initial-link physical namespace
	// every time. A monotonically increasing saved continuity counter must not
	// reroll founding measurements and walk a locked City's frame on each replay.
	// Final physical generation always restores the actual guarded link revision.
	const held = plan.v2.inherited, probe = held ? { ...plan, v2: { ...plan.v2, inherited: { ...held, continuityRevision: 1 } } } : plan;
	return generateCityV2(input, probe, options, async (physical, checkpoint) => {
		options.progress?.('City founding and frame');
		const frame = await cityFoundingFrame(physical, checkpoint, options.signal);
		// An existing link's provisional placements may fall outside its probe
		// frame. Always replan its final frame strictly from the accepted source,
		// even when geography asks for no further focus shift.
		return frame ? apply(frame) : held && held.continuityRevision !== 1 ? apply({ frameKm: [...held.transform.childKm], ...(held.transform.anchorKm ? { anchorKm: [...held.transform.anchorKm] } : {}) }) : null;
	});
}
