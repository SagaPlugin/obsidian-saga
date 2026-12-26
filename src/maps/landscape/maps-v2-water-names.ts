import type { MapDocument, MapObject, MapPoint } from '../maps-model';
import { hash } from '../maps-primitives';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { heldGround } from './maps-country-v2';
import { components, hops } from './maps-v2-fields';
import { enclosedSea } from './maps-v2-inland-water';
import { aspectOf, simulation } from './maps-region-v2';
import { largeLakes } from './maps-v2-areas';

/** The large enclosed waters of a map as named places: a natural feature in the middle of each, beside those the recipe asks for. A water has one such place, on the map it belongs to. A linked map has its
 * parent's waters, and what a child map that existed first shows whole on its own map is that map's to name. Pure: no Vault or UI access. */
const KIND = { sea: 'inland-sea', lake: 'large-lake' } as const;
/** Whether an object stands for such a water. */
export const namesWater = (object: Pick<MapObject, 'feature'>): boolean => object.feature === KIND.sea || object.feature === KIND.lake;
/** The least share of the land worth a name, as the inland water a recipe asks for has at least (`inlandCells`). */
const LEAST = .02;
const LOST = 'This water is no longer on the map. Place it again or remove it.', MOVED = 'This place no longer lies in its water. Move it, or place it again.';

function watersOf(doc: MapDocument): { feature: string; cells: number[]; /** This map gives it its place. Otherwise only a place it has already stays with it. */ mine: boolean }[] {
	const d = simulation(doc, 'boundary', 'domain'), w = simulation(doc, 'water', 'drainage'), v2 = doc.generator.v2!, near = d.mesh.neighbours, wet = new Set(enclosedSea(d)), seas = wet.size ? components(near, d.mask.map((_, i) => wet.has(i) ? 'sea' : '')) : [], lakes = largeLakes(doc).map(k => w.lakes[k]!); if (!seas.length && !lakes.length) return [];
	// What a child map that existed first shows whole on its own map: a sea that is enclosed there already, or a lake of its own.
	const kept = v2.protected?.length ? heldGround(v2.recipe, v2.protected, d) : undefined, shown = new Set((kept?.patches ?? []).flatMap(({ cells, ground, closes, shut }) => cells.filter((i, k) => shut?.has(i) ? !kept!.lake.has(i) : !closes && ground[k] !== -1)));
	// A scrap of sea that a drawn outline or the map's border cuts off is no inland sea, nor is a pool of a few cells, unless it is the sea of a child map that closes here.
	const beyond = new Set(d.outside ?? []), shore = new Set(d.shore), asked = new Set((kept?.patches ?? []).flatMap(({ cells, closes, shut }) => closes ? cells.filter(i => kept!.inland.has(i) && !shut?.has(i)) : [])), least = doc.scale === 'world' ? 1 : Math.max(6, d.mask.filter(v => v > 0).length * LEAST);
	const real = seas.filter(cells => cells.some(i => asked.has(i)) || cells.length >= least && !cells.some(i => near[i]!.some(j => beyond.has(j)))), linked = !!v2.inherited && !v2.inherited.first, own = (cells: readonly number[]) => !linked && !cells.some(i => shown.has(i) || shore.has(i) && !!v2.inherited);
	return [...real.map(cells => ({ feature: KIND.sea, cells, mine: own(cells) })), ...lakes.map(cells => ({ feature: KIND.lake, cells, mine: own(cells) }))].sort((a, b) => b.cells.length - a.cells.length || a.cells[0]! - b.cells[0]!);
}
/** Places them, after the map's other places, which they never move. One the author pinned stays where it is; one that is linked to a note or has a name goes with its water. */
export function nameWaters(doc: MapDocument, key: string, reset: boolean): void {
	const waters = watersOf(doc), had = doc.objects.filter(namesWater); if (reset || !waters.length && !had.length) return;
	const d = simulation(doc, 'boundary', 'domain'), aspect = aspectOf(doc.generator.v2!.recipe), locator = cellLocator(d.mesh, aspect), stamp = hash(key).toString(16), taken = new Set(doc.objects.map(object => object.id));
	const at = (object: MapObject) => object.geometry?.type === 'point' ? locator.at(object.geometry.point) : -1, free = (object: MapObject) => object.origin === 'generated' && object.placementState === 'generated', named = new Set<number>(), waiting: MapObject[] = [];
	const handed = new Set((doc.generator.v2!.inherited?.anchors ?? []).flatMap(anchor => anchor.ref.type === 'location' ? [anchor.objectId ?? `inherited-${anchor.ref.source.featureId}`] : []));
	for (const object of had) { if (handed.has(object.id)) continue; const cell = at(object), own = waters.findIndex(({ feature, cells }, k) => !named.has(k) && feature === object.feature && cells.includes(cell));
		if (own >= 0) { named.add(own); if (object.needsAttention) delete object.needsAttention; } else if (free(object)) waiting.push(object); else if (object.geometry) object.needsAttention = MOVED; }
	waters.forEach(({ feature, cells, mine }, k) => {
		if (named.has(k)) return; const index = waiting.findIndex(object => object.feature === feature); if (index < 0 && !mine) return; const point = middle(d.mesh, aspect, cells), moved = index < 0 ? undefined : waiting.splice(index, 1)[0];
		if (moved) { moved.geometry = { type: 'point', point }; delete moved.needsAttention; return; }
		let id = `generated-water-${stamp}-${k}`; for (let suffix = 1; taken.has(id); suffix++) id = `generated-water-${stamp}-${k}-${suffix}`; taken.add(id);
		doc.objects.push({ id, kind: 'natural-feature', origin: 'generated', geometry: { type: 'point', point }, placementState: 'generated', feature, ...(doc.scale === 'region' ? {} : { importance: 1 }) });
	});
	for (const object of waiting) { object.geometry = null; object.placementState = 'unplaced'; object.needsAttention = LOST; }
}
/** The place farthest from its shore, the nearest to its middle of those. */
function middle(mesh: Parameters<typeof cellLocator>[0], aspect: number, cells: readonly number[]): MapPoint {
	const wet = new Set(cells), away = hops(mesh.neighbours, mesh.sites.map((_, i) => !wet.has(i))), x = cells.reduce((sum, i) => sum + mesh.sites[i]![0], 0) / cells.length, y = cells.reduce((sum, i) => sum + mesh.sites[i]![1], 0) / cells.length, off = (i: number) => Math.hypot((mesh.sites[i]![0] - x) * aspect, mesh.sites[i]![1] - y);
	const best = cells.reduce((a, b) => away[b]! > away[a]! || away[b] === away[a] && off(b) < off(a) ? b : a); return [mesh.sites[best]![0], mesh.sites[best]![1]];
}
