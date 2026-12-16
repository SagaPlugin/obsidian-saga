import type { MapDocument, MapGeometry, MapPoint, MapPartition } from './maps-model';
import { neighbours } from './maps-primitives';
import { areaKind } from './maps-model';

/** Integer lattice edges cancel in pairs. One loop is required: disconnected areas/holes are explicit conflicts. */
export function cellsPolygon(indices: readonly number[], cells: number): Extract<MapGeometry, { type: 'polyline' | 'polygon' }> {
	if (!indices.length || new Set(indices).size !== indices.length || indices.some(i => !Number.isSafeInteger(i) || i < 0 || i >= cells * cells)) throw new Error('Topology needs review: invalid or duplicate cell ownership.');
	const edges = new Map<number, number>(), directed = new Map<string, [number, number]>();
	const vertex = (x: number, y: number) => y * (cells + 1) + x;
	for (const index of indices) {
		const x = index % cells, y = Math.floor(index / cells), corners = [vertex(x, y), vertex(x + 1, y), vertex(x + 1, y + 1), vertex(x, y + 1)];
		for (let i = 0; i < 4; i++) { const a = corners[i]!, b = corners[(i + 1) % 4]!, reverse = `${b}:${a}`;
			if (directed.has(reverse)) directed.delete(reverse); else directed.set(`${a}:${b}`, [a, b]); }
	}
	for (const [a, b] of directed.values()) { if (edges.has(a)) throw new Error('Topology needs review: self-intersection at a shared vertex.'); edges.set(a, b); }
	const first = Math.min(...edges.keys()), points: MapPoint[] = []; let current = first;
	do { const next = edges.get(current); if (next === undefined) throw new Error('Topology needs review: open boundary.');
		points.push([current % (cells + 1) / cells, Math.floor(current / (cells + 1)) / cells]); edges.delete(current); current = next;
	} while (current !== first && points.length <= directed.size);
	if (edges.size || points.length < 4) throw new Error('Topology needs review: disconnected areas, holes or self-intersections.');
	// Canonical collinear simplification avoids needless SVG vertices without drifting shared borders.
	return { type: 'polygon', points: points.filter((b, i) => { const a = points[(i + points.length - 1) % points.length]!, c = points[(i + 1) % points.length]!;
		return Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 1e-12; }) };
}
export function validatePartition(partition: MapPartition, doc: MapDocument): void {
	const fail = (message: string): never => { throw new Error(`Map needs repair: topology ${message}`); };
	if (!partition || partition.childKind !== areaKind(doc.scale) || !Number.isSafeInteger(partition.cells) || partition.cells < 8 || partition.cells > 64
		|| !Array.isArray(partition.domain) || !partition.domain.length || !Array.isArray(partition.areas) || !partition.areas.length
		|| partition.domain.some(index => !Number.isSafeInteger(index) || index < 0 || index >= partition.cells * partition.cells)) fail('has unsupported shape or child kind.');
	const domain = new Set(partition.domain), claimed = new Set<number>(), ids = new Set<string>();
	if (domain.size !== partition.domain.length) fail('has duplicate domain cells.');
	const boundaries = (doc.scale === 'world' ? connectedCells(partition.domain, partition.cells) : [partition.domain]).map(indices => cellsPolygon(indices, partition.cells));
	const containing = doc.layers.find(layer => layer.kind === 'boundary'), layer = doc.layers.find(item => item.kind === 'subdivisions');
	if (!layer?.dependsOn.some(reference => reference.layerId === containing?.id)) fail('has no containing-boundary revision reference.');
	// Selected-only base regeneration keeps the accepted old partition explicitly stale until reviewed.
	if (layer?.dependsOn.some(reference => reference.layerId === containing?.id && reference.revision === containing.revision)
		&& JSON.stringify(containing?.features.map(feature => feature.geometry)) !== JSON.stringify(boundaries)) fail('does not match the containing boundary.');
	for (const area of partition.areas) {
		if (!area || typeof area.objectId !== 'string' || ids.has(area.objectId) || !Array.isArray(area.cells)) fail('has duplicate/invalid area ownership.'); ids.add(area.objectId);
		const object = doc.objects.find(item => item.id === area.objectId);
		if (!object || object.kind !== partition.childKind || object.placementState === 'unplaced') fail('owner is missing or unplaced.');
		for (const index of area.cells) { if (!domain.has(index) || claimed.has(index)) fail('has overlapping, duplicate or outside ownership.'); claimed.add(index); }
		const geometry = cellsPolygon(area.cells, partition.cells);
		if (JSON.stringify(object!.geometry) !== JSON.stringify(geometry)) fail('polygon differs from cell ownership (including self-intersections).');
	}
	if (claimed.size !== domain.size) fail('has unowned gaps.');
}
/** One operation updates both neighbours and pins their geometry; callers use the existing guarded save. */
export function transferBoundaryCell(doc: MapDocument, cell: number, toObjectId: string): void {
	const subdivision = doc.layers.find(layer => layer.kind === 'subdivisions'), partition = subdivision?.partition;
	if (!partition) throw new Error('Generate current subdivisions before editing their boundary.');
	if (subdivision.dependsOn.some(reference => doc.layers.find(layer => layer.id === reference.layerId)?.revision !== reference.revision)
		|| (subdivision.generatedWith && (subdivision.generatedWith.seed !== doc.generator.seed || JSON.stringify(subdivision.generatedWith.settings) !== JSON.stringify(doc.generator.settings)))) throw new Error('Subdivisions are stale. Regenerate or review their inputs before boundary authoring.');
	const from = partition.areas.find(area => area.cells.includes(cell)), to = partition.areas.find(area => area.objectId === toObjectId);
	if (!from || !to || from === to || !neighbours(cell, partition.cells).some(index => to.cells.includes(index))) throw new Error('Choose one boundary cell adjacent to the receiving area.');
	const sourceCells = from.cells.filter(index => index !== cell), targetCells = [...to.cells, cell].sort((a, b) => a - b);
	const sourceGeometry = cellsPolygon(sourceCells, partition.cells), targetGeometry = cellsPolygon(targetCells, partition.cells);
	from.cells = sourceCells; to.cells = targetCells;
	for (const [area, geometry] of [[from, sourceGeometry], [to, targetGeometry]] as const) { const object = doc.objects.find(item => item.id === area.objectId)!;
		object.geometry = geometry; object.placementState = 'pinned'; delete object.needsAttention; }
	const layer = doc.layers.find(item => item.kind === 'subdivisions')!; layer.revision++;
	validatePartition(partition, doc);
}
/** No wrapping: connected components provide the separate, validated World landmasses. */
export function connectedCells(indices: readonly number[], cells: number): number[][] {
	const remaining = new Set(indices), groups: number[][] = [];
	for (const start of indices) {
		if (!remaining.delete(start)) continue;
		const group = [start];
		for (let i = 0; i < group.length; i++) for (const next of neighbours(group[i]!, cells)) if (remaining.delete(next)) group.push(next);
		groups.push(group.sort((a, b) => a - b));
	}
	return groups;
}
