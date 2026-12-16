import type { MapDocument } from '../../maps-model';
import type { GenerationOptions } from '../../landscape/maps-generator';
import type { RegenerationPlan } from '../../generation/maps-regeneration';
import type { Checkpoint } from '../../landscape/maps-v2-mesh';
import type { CityFrameSuggestion } from '../maps-city';
import { runCityLab } from '../engine/maps-city-lab';
import { generateCityV2 } from './maps-city-v2';
import { pointFrame, toParent } from '../../landscape/maps-continuity';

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
