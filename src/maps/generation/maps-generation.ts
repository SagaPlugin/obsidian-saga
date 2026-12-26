import type { MapDocument } from '../maps-model';
import type { RegenerationPlan } from './maps-regeneration';
import { generateRegion, type GenerationOptions } from '../landscape/maps-generator';
import { generateCountry } from '../landscape/maps-country-generator';
import { generateContinent } from '../landscape/maps-continent-generator';
import { generateWorld } from '../landscape/maps-world-generator';
import { generateRegionV2, influenceShortfallNotes, randomizeConnectedLocations, regionConstraintIssues } from '../landscape/maps-region-v2';
import { newEdgeField } from '../landscape/maps-v2-edge-field';
import { generateRouteLayer } from '../routes/maps-route-generation';
import { purgeRoutes } from '../routes/maps-route-updates';
import { countryConstraintIssues, generateCountryV2 } from '../landscape/maps-country-v2';
import { continentConstraintIssues, generateContinentV2 } from '../landscape/maps-continent-v2';
import { generateWorldV2, worldConstraintIssues } from '../landscape/maps-world-v2';
import { generateCityV2 } from '../city/generation/maps-city-v2';
import { DEFAULT_CONTINENT_RECIPE, DEFAULT_COUNTRY_RECIPE, DEFAULT_REGION_RECIPE, DEFAULT_WORLD_RECIPE, generationV2, IMPORTED_REFUSAL, recipeSize, type V2Recipe } from '../landscape/maps-v2-recipe';
import { regionSize } from '../landscape/maps-v2-domain';

/** Dispatch only: each scale owns its orchestration rather than sharing a universal algorithm. */
export async function generateMap(input: MapDocument, plan: RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	const out = await generated(input, plan, options), v2 = out.generator.v2;
	// The edge field belongs to one boundary: regenerated to the same ground (a locked seed), the map keeps it, wherever its places are now. A new
	// boundary gets its own with its next link, or now when it still has child maps that hold a refined border: read again later, from other places, it could tell them another one.
	if (v2?.edgeField && plan.regenerated.includes('boundary') && !sameGround(input, out)) { delete v2.edgeField; if (out.childMaps.some(binding => binding.continuity?.mode === 'linked' && binding.continuity.outlineHash)) v2.edgeField = newEdgeField(out); }
	return out;
}
function sameGround(before: MapDocument, after: MapDocument): boolean {
	const [a, b] = [before, after].map(doc => doc.layers.find(layer => layer.kind === 'boundary')?.simulation);
	return a?.kind === 'domain' && b?.kind === 'domain' && a.mask.length === b.mask.length && a.mask.every((v, i) => v === b.mask[i] && a.mesh.sites[i]![0] === b.mesh.sites[i]![0] && a.mesh.sites[i]![1] === b.mesh.sites[i]![1])
		&& JSON.stringify(before.generator.v2?.recipe.extent) === JSON.stringify(after.generator.v2?.recipe.extent);
}
async function generated(input: MapDocument, plan: RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	if (input.generator.v2?.imported) throw new Error(IMPORTED_REFUSAL);
	const locations = async (out: MapDocument): Promise<MapDocument> => {
		if (plan.crossScaleLocations !== 'randomize' || !plan.regenerated.includes('settlements') || plan.placements === 'reset') return out;
		if (!options.locationPosition) throw new Error('Randomizing connected Locations requires accepted-chain placement constraints.');
		return randomizeConnectedLocations(out, options.locationPosition, options.locationMovable, options);
	};
	// Reset is the explicit fresh-start choice. Clear the old graph before physical generation,
	// Location following or route assembly can retain its protected fragments and empty intents.
	if (plan.placements === 'reset') input = purgeRoutes(input);
	// Region/Country route networks are generated from the ground and Locations the physical generator has just accepted.
	if (input.generator.id === 'region-v2') {
		const out = await locations(await generateRegionV2(input, plan, options));
		return plan.placements === 'reset' ? out : generateRouteLayer(input, out, plan, options);
	}
	if (input.generator.id === 'country-v2') {
		const out = await locations(await generateCountryV2(input, plan, options));
		return plan.placements === 'reset' ? out : generateRouteLayer(input, out, plan, options);
	}
	if (input.generator.id === 'continent-v2') {
		const out = await locations(await generateContinentV2(input, plan, options));
		return plan.regenerated.includes('routes') && plan.placements !== 'reset' ? generateRouteLayer(input, out, plan, options) : out;
	}
	if (input.generator.id === 'world-v2') return locations(await generateWorldV2(input, plan, options));
	// A City map places no Locations and holds no route graph of its own.
	if (input.generator.id === 'city-v2') return generateCityV2(input, plan, options);
	if (input.scale === 'region') return generateRegion(input, plan, options);
	if (input.scale === 'country') return generateCountry(input, plan, options);
	if (input.scale === 'continent') return generateContinent(input, plan, options);
	if (input.scale === 'world') return generateWorld(input, plan, options);
	throw new Error('This scale generator is available in a later Maps wave.');
}

const shortfalls = new WeakMap<MapDocument, string[]>();
/** What an accepted landscape map lacks of its recipe because its drawing outweighed it (`paintOutweighs`), in the words Messages use.
 * Read from the accepted layers once per document; a map generated without one never falls short, because generation refuses instead. */
export function influenceShortfalls(doc: MapDocument): string[] {
	const v2 = doc.generator.v2; if (!v2?.influence || v2.inherited || !doc.layers.some(layer => layer.kind === 'boundary')) return [];
	let notes = shortfalls.get(doc);
	if (!notes) { const issues = doc.generator.id === 'region-v2' ? regionConstraintIssues(doc) : doc.generator.id === 'country-v2' ? countryConstraintIssues(doc) : doc.generator.id === 'continent-v2' ? continentConstraintIssues(doc) : doc.generator.id === 'world-v2' ? worldConstraintIssues(doc) : []; notes = influenceShortfallNotes(issues); shortfalls.set(doc, notes); }
	return notes;
}

/** Explicit in-memory proposal only. The existing storage gate commits a completed, validated upgrade. */
export function regionV2Proposal(input: MapDocument, recipe?: V2Recipe): MapDocument {
	if (input.scale !== 'region' || input.generator.id !== 'saga-region') throw new Error('Only Region V1 supports this explicit V2 upgrade.');
	const out = structuredClone(input); out.generator = { ...out.generator, id: 'region-v2', v2: generationV2(recipe) };
	out.layers = []; for (const view of out.views) view.visibleLayers = []; return out;
}
/** The same for a Country V1 map. Its Region areas were square-cell polygons of the geography being replaced: their objects
 * keep their Lore and child-map bindings and become Unplaced, to be given one of the new Regions deliberately. Points stay. */
export function countryV2Proposal(input: MapDocument, recipe?: V2Recipe): MapDocument {
	if (input.scale !== 'country' || input.generator.id !== 'saga-country') throw new Error('Only Country V1 supports this explicit V2 upgrade.');
	const out = structuredClone(input); out.generator = { ...out.generator, id: 'country-v2', v2: generationV2(recipe ?? DEFAULT_COUNTRY_RECIPE) };
	out.layers = []; for (const view of out.views) view.visibleLayers = [];
	for (const object of out.objects) if (object.geometry && object.geometry.type !== 'point') { object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; }
	return out;
}
/** The same for a Continent V1 map: its Country areas were cells of the replaced grid and its routes lines across it. Their
 * objects keep their Lore and child-map bindings and become Unplaced; points stay. */
export function continentV2Proposal(input: MapDocument, recipe?: V2Recipe): MapDocument {
	if (input.scale !== 'continent' || input.generator.id !== 'saga-continent') throw new Error('Only Continent V1 supports this explicit V2 upgrade.');
	const out = structuredClone(input); out.generator = { ...out.generator, id: 'continent-v2', v2: generationV2(recipe ?? DEFAULT_CONTINENT_RECIPE) };
	out.layers = []; for (const view of out.views) view.visibleLayers = [];
	for (const object of out.objects) if (object.geometry && object.geometry.type !== 'point') { object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; }
	return out;
}
/** The same for a World V1 map: its Continent areas were cells of the replaced grid. Their objects keep their Lore and
 * child-map bindings and become Unplaced; points stay. */
export function worldV2Proposal(input: MapDocument, recipe?: V2Recipe): MapDocument {
	if (input.scale !== 'world' || input.generator.id !== 'saga-world') throw new Error('Only World V1 supports this explicit V2 upgrade.');
	const out = structuredClone(input); out.generator = { ...out.generator, id: 'world-v2', v2: generationV2(recipe ?? DEFAULT_WORLD_RECIPE) };
	out.layers = []; for (const view of out.views) view.visibleLayers = [];
	for (const object of out.objects) if (object.geometry && object.geometry.type !== 'point') { object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; }
	return out;
}
/** The explicit way out of an import, following the upgrades above: the map keeps its identity, Lore and child bindings, its pinned points stay and its
 * areas become Unplaced, and everything physical, with any route graph, is left for generation from this default recipe at the same physical size, except a World: a generated one is a globe, whose size its own recipe states. */
export function proceduralProposal(input: MapDocument, seed: string): MapDocument {
	const held = input.generator.v2, defaults = input.scale === 'continent' ? DEFAULT_CONTINENT_RECIPE : input.scale === 'country' ? DEFAULT_COUNTRY_RECIPE : input.scale === 'region' ? DEFAULT_REGION_RECIPE : input.scale === 'world' ? DEFAULT_WORLD_RECIPE : null;
	if (!held?.imported || !defaults) throw new Error('Only an imported map can be converted to procedural.');
	const out = structuredClone(input), size = recipeSize(held.recipe) ?? (input.scale === 'region' ? regionSize({ generator: { ...input.generator, v2: { ...held, imported: undefined } }, layers: input.layers }) : undefined);
	out.generator = { ...out.generator, seed, v2: generationV2(input.scale === 'world' ? defaults : { ...defaults, extent: held.recipe.extent, size }) };
	out.layers = []; for (const view of out.views) view.visibleLayers = [];
	for (const object of out.objects) if (object.geometry && object.geometry.type !== 'point') { object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; }
	return out;
}
/** The explicit V2 upgrade of whichever V1 scale has a V2 generator. */
export function v2Proposal(input: MapDocument, recipe?: V2Recipe): MapDocument { return input.scale === 'world' ? worldV2Proposal(input, recipe) : input.scale === 'continent' ? continentV2Proposal(input, recipe) : input.scale === 'country' ? countryV2Proposal(input, recipe) : regionV2Proposal(input, recipe); }
