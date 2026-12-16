import { isImageMap, type MapRecord } from '../image/maps-image-model';
import { influenceFromGrids, INFLUENCE_SCALES, type InfluenceGrids } from './maps-influence';
import type { MapDocument } from '../maps-model';
import { IMPORTED_REFUSAL } from '../landscape/maps-v2-recipe';

/** A map's physical relationships, as the validated summary catalog holds them. A relationship can be recorded only on the other map, so the predicate reads every map's facts; these never need the maps themselves read again. */
export interface PhysicalLinks { mapId: string; /** It holds an inherited or protected block, or a linked or projected binding, of its own. */ linked: boolean; /** The maps those name. */ others: string[]; }
export function physicalLinks(map: MapRecord): PhysicalLinks {
	const v2 = isImageMap(map) ? undefined : map.generator.v2, bindings = map.childMaps.filter(binding => binding.continuity?.mode === 'linked' || binding.projection);
	return { mapId: map.mapId, linked: !!v2?.inherited || !!v2?.protected?.length || bindings.length > 0, others: [...(v2?.inherited ? [v2.inherited.parentMapId] : []), ...(v2?.protected ?? []).map(block => block.childMapId), ...bindings.flatMap(binding => binding.childMapId ? [binding.childMapId] : [])] };
}
/** The one eligibility predicate, for the canvas, Apply and generation alike. Unreadable siblings refuse rather than assume independence. Null means eligible.
 * A fixed outline is eligible: guidance works inside it, unlike a source conversion, which would lose it. */
export function influenceRefusal(selected: MapRecord, links: readonly PhysicalLinks[], issues: readonly unknown[] = []): string | null {
	if (issues.length) return 'Maps inventory needs repair before this map can use an influence drawing.';
	if (isImageMap(selected)) return 'An image map has no generated geography for a drawing to guide.';
	const v2 = selected.generator.v2;
	if (!v2) return 'Upgrade this map to the current generator before drawing on it.';
	if (v2.imported) return IMPORTED_REFUSAL;
	if (!INFLUENCE_SCALES.includes(selected.scale)) return 'Influence drawing is not available on this scale of map yet.';
	return physicalLinks(selected).linked || links.some(item => item.mapId === selected.mapId ? item.linked : item.others.includes(selected.mapId)) ? 'This map shares physical geography with a parent or child map. Detach every link before drawing.' : null;
}
/** The map with these grids as its active drawing, or with none when they are all neutral. Nothing else changes: its layers derive stale through their keys. */
export function withInfluence(doc: MapDocument, grids: InfluenceGrids): MapDocument {
	const { influence: _replaced, ...own } = doc.generator.v2!, drawing = influenceFromGrids(grids);
	return { ...doc, generator: { ...doc.generator, v2: drawing ? { ...own, influence: drawing } : own } };
}
