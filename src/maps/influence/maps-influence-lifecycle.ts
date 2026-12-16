import { dormantConfig } from './maps-influence';
import type { MapDocument } from '../maps-model';
import { v2LayerKey, type GenerationV2 } from '../landscape/maps-v2-recipe';

/** Restating a map's layer keys, and the one restatement a drawing needs. `maps-continuity.ts` calls this while binding, and many modules
 * read their imports at load, so this stays a leaf of the recipe: importing routes or storage here changes load order and breaks generation. */

/** When a link restates a current physical key without regenerating any geometry, renew only
 * route references that consumed that exact current revision/key. Earlier stale inputs stay stale. */
export function restateRouteInputs(doc: MapDocument, before: MapDocument): void {
	const graph = doc.layers.find(layer => layer.kind === 'routes')?.routes;
	if (!graph) return;
	for (const inputs of [...graph.edges.map(e => e.inputs), ...graph.connections.flatMap(c => c.attempt ? [c.attempt.inputs] : [])])
		for (const ref of inputs.layers) {
			const old = before.layers.find(l => l.id === ref.layerId), next = doc.layers.find(l => l.id === ref.layerId);
			if (old && next && old.revision === ref.revision && next.revision === ref.revision && old.generatedWith?.key === ref.key) {
				if (next.generatedWith?.key !== undefined) ref.key = next.generatedWith.key;
				else delete ref.key;
			}
		}
}
/** A layer that was current for the generation inputs it had stays current for the inputs it has now: the layers themselves
 * were not generated again, only what they are held against changed. A stale layer stays stale. */
export function restateLayerKeys(doc: MapDocument, before: GenerationV2, after: GenerationV2): void {
	const previous = { ...doc, layers: doc.layers.map(l => ({ ...l, generatedWith: l.generatedWith ? { ...l.generatedWith } : undefined })) };
	for (const layer of doc.layers) if (layer.generatedWith?.key === v2LayerKey(doc.generator.seed, before, layer.kind as 'boundary')) layer.generatedWith.key = v2LayerKey(doc.generator.seed, after, layer.kind as 'boundary');
	doc.generator.v2 = after;
	restateRouteInputs(doc, previous);
}
/** Binding puts a drawing to sleep in the same transaction. Accepted geography keeps every effect it had, and detaching does not wake it. */
export function dormantInfluence(doc: MapDocument): void {
	const before = doc.generator.v2; if (before?.influence?.state === 'active') restateLayerKeys(doc, before, dormantConfig(before));
}
