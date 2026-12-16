import type { MapDocument, MapPartition } from '../maps-model';
import { cellsPolygon } from '../maps-topology';
import { random } from '../maps-primitives';
import { areaKind } from '../maps-model';

/** Recursive spatial cuts produce a complete partition, with canonical IDs independent of seed. */
export function subdivideCells(domain: readonly number[], cells: number, count: number, seed: string): number[][] {
	const groups = [[...domain]], rng = random(seed);
	while (groups.length < count) {
		const largest = groups.reduce((best, group, i) => group.length > groups[best]!.length ? i : best, 0), group = groups[largest]!;
		const xs = group.map(index => index % cells), ys = group.map(index => Math.floor(index / cells));
		const wide = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
		let split: [number[], number[]] | undefined;
		for (const horizontal of [wide, !wide]) {
			const coordinate = (index: number) => horizontal ? index % cells : Math.floor(index / cells);
			const values = [...new Set(group.map(coordinate))].sort((a, b) => a - b);
			if (values.length < 2) continue;
			const pivot = values[Math.max(1, Math.min(values.length - 1, Math.floor(values.length * (.4 + rng() * .2))))]!;
			const a = group.filter(index => coordinate(index) < pivot), b = group.filter(index => coordinate(index) >= pivot);
			try { cellsPolygon(a, cells); cellsPolygon(b, cells); split = [a, b]; break; } catch { /* Try the other spatial axis before refusing. */ }
		}
		if (!split) throw new Error('Subdivision constraints need review: a valid connected partition cannot satisfy this count.');
		groups.splice(largest, 1, ...split);
	}
	return groups;
}
export function unplaceArea(doc: MapDocument, objectId: string): void {
	const layer = doc.layers.find(item => item.kind === 'subdivisions'), partition = layer?.partition;
	const area = partition?.areas.find(item => item.objectId === objectId), object = doc.objects.find(item => item.id === objectId);
	if (!area || !object) throw new Error('This Location has no subdivision area.');
	let suffix = 1; while (doc.objects.some(item => item.id === `${objectId}-available-${suffix}`)) suffix++;
	const replacement = `${objectId}-available-${suffix}`;
	doc.objects.push({ id: replacement, kind: partition!.childKind, origin: 'generated', placementState: 'generated', geometry: structuredClone(object.geometry) });
	area.objectId = replacement; object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; layer!.revision++;
}
/** Deliberately assign a free generated area to an existing Unplaced object without discarding stable bindings. */
export function assignArea(doc: MapDocument, areaObjectId: string, targetId: string): void {
	const layer = doc.layers.find(item => item.kind === 'subdivisions'), area = layer?.partition?.areas.find(item => item.objectId === areaObjectId);
	const source = doc.objects.find(item => item.id === areaObjectId), target = doc.objects.find(item => item.id === targetId);
	if (!area || !source || source.lorePath || !target || target.geometry || target.kind !== areaKind(doc.scale)) throw new Error('Choose an available area and an Unplaced Location of its child kind.');
	target.geometry = source.geometry; target.placementState = 'generated'; target.origin = 'generated'; delete target.needsAttention;
	area.objectId = targetId; doc.objects = doc.objects.filter(item => item !== source); layer!.revision++;
}
export function partitionWithPins(input: MapDocument, domain: number[], cells: number, count: number, seed: string, components?: number[][]): MapPartition {
	const kind = areaKind(input.scale); if (!kind) throw new Error('This scale has no subdivisions.');
	const previous = input.layers.find(layer => layer.kind === 'subdivisions')?.partition;
	const pins = input.objects.filter(object => object.kind === kind && object.geometry && (object.placementState === 'pinned' || object.origin === 'authored'));
	if (pins.length) {
		if (!previous || previous.cells !== cells || previous.areas.length !== count || JSON.stringify(previous.domain) !== JSON.stringify(domain)
			|| pins.some(object => !previous.areas.some(area => area.objectId === object.id))) throw new Error(`Pinned ${kind === 'region' ? 'Region' : kind === 'country' ? 'Country' : 'Continent'} constraints need review: the new boundary/grid/count cannot preserve this partition. Cancel, restore the base inputs, or explicitly reset placements.`);
		// A constrained v1 regeneration reuses the accepted complete partition. It never guesses around fixed borders.
		return structuredClone(previous);
	}
	const groups = components ?? subdivideCells(domain, cells, count, seed), available = previous?.areas.map(area => area.objectId) ?? [];
	if (groups.length !== count) throw new Error('Subdivision constraints need review: landmass count does not match area count.');
	return { cells, childKind: kind, domain, areas: groups.map((indices, i) => {
		let id = available[i] ?? `${input.scale}-${kind}-${i}`, suffix = 1;
		while (input.objects.some(object => object.id === id && object.placementState === 'unplaced')) id = `${input.scale}-${kind}-${i}-replacement-${suffix++}`;
		return { objectId: id, cells: indices };
	}) };
}
