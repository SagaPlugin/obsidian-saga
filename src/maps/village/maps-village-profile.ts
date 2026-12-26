import type { MapDocument } from '../maps-model';
import { fitCityFrame } from '../city/maps-city';
import { cityGround, planCityLink, planCityResize } from '../landscape/maps-v2-inheritance';
import { sameMapData } from '../maps-model';
import { staleLayers } from '../generation/maps-regeneration';
import { cityEnvironment } from '../city/maps-city-profile';
import { villageSuggestions, type VillageSuggestionContext } from './maps-village-lab';
import { isVillageMap, villageLayer, villageFrameKm, validateVillageRecord, type VillageRecord, type VillageParameter } from './maps-village';

/** A bounded, read-only Region fit, using the existing physical sampler and point
 * transform. Village controls size the subject; no City population/density model. */
export function villageCreationLink(parent: MapDocument, objectId: string, record: VillageRecord) {
	const base = villageFrameKm(record.population.value, record.profile), ground = cityGround(parent, objectId, base);
	const fitted = ground ? fitCityFrame(base, ground, { minKm: .5, maxKm: 8 }) : { frameKm: base };
	return planCityLink(parent, objectId, { ...fitted, surroundings: record.profile.countryside !== 'near' });
}
/** Explicit review only. A current accepted composition can focus the physical fit
 * by at most 20% per axis; changed requests use the ordinary Region-ground fit.
 * This measures occupied bounds, allocates nothing and never moves the Region point. */
export function villageReviewedFrame(parent: MapDocument, child: MapDocument, record = child.generator.v2?.village) {
	const held = child.generator.v2?.inherited;
	if (!isVillageMap(child) || !record || !held || held.parentMapId !== parent.mapId) throw new Error('Resize frame needs a Village linked to its Region. An independent Village is resized by its own recipe: Width and Height under Configure → General.');
	const link = villageCreationLink(parent, held.parentObjectId, record);
	if (!link) throw new Error('The Village no longer has an eligible Region point. Repair its placement first.');
	const size = link.transform.childKm, layer = villageLayer(child);
	let anchor = link.transform.anchorKm;
	if (layer && !staleLayers(child).includes('village') && sameMapData(record.population, child.generator.v2!.village!.population) && sameMapData(record.profile, child.generator.v2!.village!.profile)) {
		const points = [...layer.structure.holdings, ...layer.structure.sites].flatMap(unit => unit.ring);
		if (points.length) {
			const oldAnchor = held.transform.anchorKm ?? held.transform.childKm.map(v => v / 2);
			const bounds = points.reduce((b, p) => { for (const k of [0, 1]) { b[k]![0] = Math.min(b[k]![0]!, p[k]!); b[k]![1] = Math.max(b[k]![1]!, p[k]!); } return b; }, [[Infinity, -Infinity], [Infinity, -Infinity]]);
			anchor = [0, 1].map(k => {
				const centre = (bounds[k]![0]! + bounds[k]![1]!) / 2000;
				const fitted = anchor?.[k] ?? size[k]! / 2;
				const desired = size[k]! / 2 - centre + oldAnchor[k]!;
				return Math.round(Math.max(0, Math.min(size[k]!, Math.max(fitted - size[k]! * .2, Math.min(fitted + size[k]! * .2, desired)))) * 1000) / 1000;
			}) as [number, number];
		}
	}
	return { frameKm: size, ...(anchor ? { anchorKm: anchor } : {}) };
}
/** The established resize transport/transaction plan, with an explicitly reviewed Village request. */
export function planVillageResize(parent: MapDocument, child: MapDocument, record: VillageRecord, frame = villageReviewedFrame(parent, child, record)) {
	validateVillageRecord(record);
	const config = child.generator.v2!;
	// The existing transport makes the private deep copy. Review changes only request
	// inputs here; do not clone all geometry a second time before handing it over.
	const proposed: MapDocument = { ...child, generator: { ...child.generator, v2: { ...config, village:structuredClone(record),
		recipe:config.recipe.scale === 'city' ? { ...config.recipe, surroundings:record.profile.countryside !== 'near' } : config.recipe } } };
	return planCityResize(parent, proposed, frame);
}
export function villageProfileContext(doc: Pick<MapDocument, 'generator' | 'layers'>, population: number): VillageSuggestionContext {
	const env = cityEnvironment(doc), forest = doc.generator.v2?.recipe.preferences.forest ?? 0;
	// A Village without a parent surveys its own roads to the frame (`V.ownApproaches`); an island has nowhere for them to go.
	const own = !doc.generator.v2?.inherited && doc.generator.v2?.recipe.constraints.landform !== 'island';
	return { population, roads: env.roads > 0 || own, forest: forest > .55, rugged: env.relief === 'hilly' || env.relief === 'mountain', water: env.coast || env.lake || env.river !== 'none' };
}
/** Locks/roll are author provenance, excluded from generation keys. A suggestion
 * never modifies a lock or the authoritative population reading. */
export function suggestVillageRecord(record: VillageRecord, seed: string, context: VillageSuggestionContext, only?: VillageParameter): VillageRecord {
	const roll = (record.roll ?? 0) + 1;
	const next = { ...structuredClone(record), roll, profile: villageSuggestions(context, seed, roll, record.profile, record.locked ?? [], only) };
	validateVillageRecord(next); return next;
}
export function editVillageParameter(record: VillageRecord, key: VillageParameter, value: string): VillageRecord {
	const next = structuredClone(record);
	if (key === 'dispersion' && value === '') delete next.profile.dispersion;
	else Object.assign(next.profile, { [key]: key === 'supporting' && value === 'none' || (key === 'form' || key === 'livelihood') && value === '' ? null : value });
	next.locked = [...new Set([...(next.locked ?? []), key])];
	validateVillageRecord(next); return next;
}
/** Apply accepted detail immediately to the existing structure. Restate only the
 * detail slot of its own historical key, retaining any unrelated stale inputs. */
export function applyVillageDetail(doc: MapDocument, detailSalt: number): void {
	const layer = doc.layers.find(l => l.kind === 'village');
	if (!layer?.village || layer.village.fabric.salt === detailSalt) return;
	const key: unknown = JSON.parse(layer.generatedWith?.key ?? 'null');
	if (!Array.isArray(key) || key[3] !== 'village' || !Array.isArray(key[5]) || !Array.isArray(key[5][1])) throw new Error('The Village detail needs valid generation provenance. Regenerate the Village first.');
	key[5][1][2] = detailSalt; layer.generatedWith!.key = JSON.stringify(key);
	layer.village.fabric.salt = detailSalt; layer.revision++;
}
