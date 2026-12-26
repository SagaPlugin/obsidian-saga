import type { MapDocument } from '../maps-model';
import { isUndrawnRiver, type InheritedAnchor, type InheritedGeography } from './maps-continuity';
import { isRiverAnchor, takesWaters } from './maps-v2-courses';
import type { V2Simulation } from './maps-region-v2';

/** How wide a river is drawn, in map heights. Computed when a map is drawn and never stored on it, so a change here changes every accepted map at once: each kind of link keeps its own rule. */
export const RIVER_WIDTHS = [.0011, .0017, .0025, .0035, .0047, .0062] as const;
/** Width class of a reach from its share of all runoff. */
export function riverWidth(share: number): number { const s = Math.sqrt(Math.max(0, share)); return [.1, .17, .26, .37, .5].filter(limit => s >= limit).length; }
/** What a river that a map does not draw is as wide as there: by its flow, and thinner than anything the map draws. On a child it is then one of the lesser rivers, as its absence above says. */
export const undrawnWidth = (share: number): number => Math.min(RIVER_WIDTHS[0], .009 * Math.sqrt(Math.max(0, share)));
type Drawn = Pick<MapDocument, 'layers' | 'generator'>;
function stage<K extends V2Simulation['kind']>(doc: Drawn, layer: string, kind: K): Extract<V2Simulation, { kind: K }> | null { const data = doc.layers.find(item => item.kind === layer)?.simulation; return data?.kind === kind ? data as Extract<V2Simulation, { kind: K }> : null; }
/** The drawn width of a reach on cell `i`, in map heights. A map's own rivers take their class from their share of the
 * map's runoff. On a linked child, a reach that is a river on the parent's scale is drawn at least as wide as the parent
 * draws the same flow, in kilometres: its runoff is converted through the two extents to the parent's units, classed
 * against the parent's total, and the parent's width is scaled by how much larger the child shows the ground. Without
 * that a parent's great river becomes a thin stream on a child of a small area. Width is capped at 4% of the map.
 * That is link contract 1 and a settlement's ground. An area's child under contract 2 has a rule of its own (`handedWidth`). */
export function riverWidthAt(doc: Drawn): ((cell: number) => number) | null {
	const d = stage(doc, 'boundary', 'domain'), w = stage(doc, 'water', 'drainage'); if (!d || !w || w.accumulation.length !== d.mask.length) return null;
	const total = w.accumulation.reduce((sum, a, i) => sum + (d.mask[i]! > 0 && (w.receiver[i]! < 0 || d.mask[w.receiver[i]!]! <= 0) ? a : 0), 0) || 1;
	const held = doc.generator.v2?.inherited, t = held?.transform, parentRunoff = held?.anchors.map(anchor => isRiverAnchor(anchor.ref.type) ? anchor.attributes?.runoff : undefined).find((v): v is number => typeof v === 'number' && v > 0);
	const own = (i: number) => RIVER_WIDTHS[riverWidth(w.accumulation[i]! / total)]!;
	// A map that existed before its parent is drawn as it was before it had one.
	if (held?.first) return own;
	if (takesWaters(held)) return handedWidth(doc, held, own, w.accumulation);
	if (!t || !parentRunoff) return own;
	const toParent = t.childKm[0] * t.childKm[1] / (t.parentKm[0] * t.parentKm[1]), enlarged = t.parentKm[1] / t.childKm[1];
	return i => { const onParent = riverWidth(w.accumulation[i]! * toParent / parentRunoff); return onParent ? Math.max(own(i), Math.min(.04, RIVER_WIDTHS[onParent]! * enlarged)) : own(i); };
}
/** On a Country or a Region a river is as wide as its parent draws it up to so many kilometres. Beyond, it hardly widens: the stroke of a Continent is a symbol tens of kilometres wide, and no river on Earth is. What is left is still
 * somewhat wider than nature, so that it can be seen, and nearly the same on a Country and its Regions. */
const REAL_KM = 3, WIDENS = 1.3;
const believable = (km: number): number => km > REAL_KM ? REAL_KM + WIDENS * Math.log(km / REAL_KM) : km;
/** For a Continent of a World. The height of a usual child, as a share of its parent's: widths are eased as on a map of that size, so that neighbours of any size get one width in kilometres. */
const USUAL_CHILD = .3;
/** Up to this share of that map a river is as wide in kilometres as on the parent. Beyond it grows more slowly, or a great river would drown a small map; and no map gives a river more than `WIDEST`. */
const AS_DRAWN = .006, SLOWER = .8, WIDEST = .03;
/** Widths are drawn in steps of this ratio, so that a river is a few strokes and not one for every cell. */
const WIDTH_STEP = 1.12;
/** What a handed river says of its width: as its parent draws it, where it begins and where it ends or leaves, in map heights of the parent, and the flow at those places. An anchor
 * without them is measured by its flow, as a map of its own would draw it. */
function drawnOn(anchor: InheritedAnchor): { flow: [number, number]; width: [number, number] } {
	const value = (key: string) => { const v = anchor.attributes?.[key]; return typeof v === 'number' ? v : undefined; }, runoff = value('runoff') ?? 1, usual = (flow: number) => isUndrawnRiver(anchor.ref.type) ? undrawnWidth(flow / runoff) : RIVER_WIDTHS[riverWidth(flow / runoff)]!, from = value('flow') ?? 0, leaving = anchor.crossings?.find(item => !item.entering)?.attributes?.flow, to = value('flowEnd') ?? (typeof leaving === 'number' ? leaving : from);
	return { flow: [from, to], width: [value('width') ?? usual(from), value('widthEnd') ?? usual(to)] };
}
/** Rivers of a linked child under contract 2. A handed river takes its width from the one its parent draws, in kilometres, eased only where it would take too much of the map: it is the same river, and
 * at a glance it has to look it. At a crossing both neighbours have the same two numbers, so it is one width on both sides. The map's own rivers keep their classes. */
function handedWidth(doc: Drawn, held: InheritedGeography, own: (cell: number) => number, accumulation: readonly number[]): (cell: number) => number {
	const rivers = stage(doc, 'rivers', 'rivers'), t = held.transform, area = t.childKm[0] * t.childKm[1] / (t.parentKm[0] * t.parentKm[1]), larger = USUAL_CHILD * t.parentKm[1] / t.childKm[1], broad = doc.generator.v2!.recipe.scale === 'continent', stepped = (v: number) => WIDTH_STEP ** Math.round(Math.log(v) / Math.log(WIDTH_STEP)), widths = new Map<number, number>();
	const anchors = new Map(held.anchors.filter(anchor => isRiverAnchor(anchor.ref.type)).map(anchor => [anchor.ref.id, anchor] as const));
	const eased = (width: number) => { if (!broad) return Math.max(RIVER_WIDTHS[0], Math.min(WIDEST, stepped(believable(width * t.parentKm[1])) / t.childKm[1])); const share = width / USUAL_CHILD, usual = share > AS_DRAWN ? AS_DRAWN * (share / AS_DRAWN) ** SLOWER : share; return Math.max(RIVER_WIDTHS[0], Math.min(WIDEST, stepped(usual * larger))); };
	rivers?.paths.forEach((path, i) => { const anchor = anchors.get(rivers.lineage?.[i] ?? ''); if (!anchor) return; const { flow: [from, to], width: [first, last] } = drawnOn(anchor), low = Math.sqrt(from), high = Math.sqrt(to);
		// Between its two ends it widens with its flow. What this map's own rain adds beyond that is not shown, or the river next door would begin thinner than it ends here.
		path.forEach((cell, k) => { if (widths.has(cell)) return; const at = k === 0 ? 0 : high > low ? Math.max(0, Math.min(1, (Math.sqrt(accumulation[cell]! * area) - low) / (high - low))) : 1; widths.set(cell, eased(first + (last - first) * at)); }); });
	return i => widths.get(i) ?? own(i);
}
