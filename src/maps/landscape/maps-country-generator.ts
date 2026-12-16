import { COUNTRY_LAYER_KINDS, validateMap, validateCountrySettings, type MapDocument, type MapFeature, type MapLayer, type MapLayerKind, type MapObject, type MapPoint } from '../maps-model';
import type { GenerationOptions } from './maps-generator';
import { COUNTRY_DEPENDENCIES, planRegeneration, type RegenerationPlan } from '../generation/maps-regeneration';
import { cellPoint, neighbours, random, square } from '../maps-primitives';
import { cellsPolygon } from '../maps-topology';
import { partitionWithPins } from './maps-subdivisions';
import { pointInPolygon } from '../locations/maps-placement';

/** Country has its own orchestration/algorithm; no Vault, Lore, hierarchy or renderer access. */
export async function generateCountry(input: MapDocument, requested: 'country' | RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	validateMap(input);
	if (input.scale !== 'country' || input.generator.id !== 'saga-country') throw new Error('Country generation requires the Country scale and generator.');
	const plan = requested === 'country' ? planRegeneration(input, { requested: COUNTRY_LAYER_KINDS }) : requested;
	if (plan.blocked.length) throw new Error(plan.blocked.join(' ')); validateCountrySettings(plan.settings);
	const settings = plan.settings, cells = settings.cells, output = structuredClone(input);
	output.generator.seed = plan.seed; output.generator.settings = { ...settings };
	const cancelled = () => { if (options.signal.aborted) throw new Error('Generation cancelled. No output was committed.'); };
	const checkpoint = async () => { cancelled(); await (options.yieldWork ? options.yieldWork() : new Promise<void>(resolve => {
		const finish = () => { window.clearTimeout(timer); options.signal.removeEventListener('abort', finish); resolve(); };
		const timer = window.setTimeout(finish, 0); options.signal.addEventListener('abort', finish, { once: true });
	})); cancelled(); };
	await checkpoint();
	// Country seed streams use their own consumed controls. Route/point-density edits must not reshape the country border.
	const base = `saga-country:1:${plan.seed}`;
	const includes = (kind: MapLayerKind) => plan.regenerated.includes(kind);
	const get = (kind: string) => { const layer = output.layers.find(item => item.kind === kind); if (!layer) throw new Error(`Country ${kind} input is missing. Regenerate its required layers.`); return layer; };
	const replace = (kind: typeof COUNTRY_LAYER_KINDS[number], features: MapFeature[], partition?: MapLayer['partition']) => {
		const previous = input.layers.find(layer => layer.kind === kind), layer: MapLayer = { id: previous?.id ?? `layer-${kind}`, kind, revision: (previous?.revision ?? 0) + 1,
			generatedWith: { seed: plan.seed, settings: { ...settings } }, features, dependsOn: COUNTRY_DEPENDENCIES[kind].map(dependency => { const record = get(dependency); return { layerId: record.id, revision: record.revision }; }), ...(partition ? { partition } : {}) };
		const index = output.layers.findIndex(item => item.kind === kind); if (index < 0) output.layers.push(layer); else output.layers[index] = layer;
	};
	const feature = (kind: string, index: number, value?: number): MapFeature => ({ id: `country-${kind}-${index}`, kind,
		geometry: { type: 'polygon', points: square(index % cells / cells, Math.floor(index / cells) / cells, 1 / cells) }, ...(value === undefined ? {} : { value }) });
	const indices = (layer: MapLayer): number[] => layer.features.flatMap(item => { const point = item.geometry.type === 'polygon' ? item.geometry.points[0] : undefined;
		return point ? [Math.round(point[1] * cells) * cells + Math.round(point[0] * cells)] : []; });
	let domain: number[] = [];
	if (includes('boundary')) {
		options.progress?.('boundary'); const rng = random(base + ':boundary'), rx = .36 + rng() * .07, ry = .36 + rng() * .07, skew = (rng() - .5) * .05;
		for (let i = 0; i < cells * cells; i++) { const [x, y] = cellPoint(i, cells), dy = (y - .5) / ry;
			if (((x - .5 - skew * Math.sin(y * Math.PI * 2)) / rx) ** 2 + dy ** 2 < 1) domain.push(i);
			if (i % 128 === 127) await checkpoint(); }
		replace('boundary', [{ id: 'country-boundary', kind: 'boundary', geometry: cellsPolygon(domain, cells) }]);
	} else if (plan.regenerated.some(kind => ['elevation', 'subdivisions'].includes(kind))) {
		const polygon = get('boundary').features[0]?.geometry; if (polygon?.type !== 'polygon') throw new Error('Country boundary needs repair.');
		for (let i = 0; i < cells * cells; i++) { if (pointInPolygon(cellPoint(i, cells), polygon.points) !== 'outside') domain.push(i); if (i % 128 === 127) await checkpoint(); }
	}
	if (includes('elevation')) {
		options.progress?.('elevation'); const rng = random(`${base}:elevation:${settings.ruggedness}`), hills = Array.from({ length: 14 }, () => ({ x: rng(), y: rng(), strength: .25 + rng() * .6 }));
		const features: MapFeature[] = [];
		for (const [n, i] of domain.entries()) { const [x, y] = cellPoint(i, cells); let height = .14;
			for (const hill of hills) height += Math.exp(-((x - hill.x) ** 2 + (y - hill.y) ** 2) * (18 + settings.ruggedness * 35)) * hill.strength * .35;
			height = Math.max(0, Math.min(1, height + rng() * settings.ruggedness * .1)); features.push(feature(`elevation-${Math.floor(height * 5)}`, i, height));
			if (n % 128 === 127) await checkpoint(); }
		replace('elevation', features);
	}
	const heights = new Map<number, number>();
	if (plan.regenerated.some(kind => ['water', 'rivers', 'terrain'].includes(kind))) {
		const elevation = get('elevation');
		for (const [n, item] of elevation.features.entries()) { if (item.value === undefined || item.geometry.type !== 'polygon') throw new Error('Country elevation samples need repair.');
			const p = item.geometry.points[0]!; heights.set(Math.round(p[1] * cells) * cells + Math.round(p[0] * cells), item.value); if (n % 128 === 127) await checkpoint(); }
	}
	if (includes('water')) {
		options.progress?.('water'); const features: MapFeature[] = [];
		for (const [n, [i, h]] of [...heights].entries()) { if (h < settings.waterLevel) features.push(feature('water', i)); if (n % 128 === 127) await checkpoint(); }
		replace('water', features);
	}
	const wet = plan.regenerated.some(kind => ['rivers', 'terrain'].includes(kind)) ? new Set(indices(get('water'))) : new Set<number>();
	if (includes('rivers')) {
		options.progress?.('rivers'); const rng = random(base + ':rivers'), peaks = [...heights.keys()].filter(i => !wet.has(i)).sort((a, b) => heights.get(b)! - heights.get(a)! || a - b), features: MapFeature[] = [];
		for (let river = 0; river < 18 && peaks.length; river++) {
			let index = peaks[Math.floor(rng() * Math.max(1, peaks.length / 3))]!; const points: MapPoint[] = [], seen = new Set<number>();
			while (!seen.has(index)) { seen.add(index); points.push(cellPoint(index, cells)); if (wet.has(index)) break;
				const next = neighbours(index, cells).filter(i => heights.has(i)).sort((a, b) => heights.get(a)! - heights.get(b)! || a - b)[0];
				if (next === undefined || heights.get(next)! >= heights.get(index)!) break; index = next; }
			if (points.length >= 2) features.push({ id: `country-river-${river}`, kind: 'river', geometry: { type: 'polyline', points } }); await checkpoint();
		}
		replace('rivers', features);
	}
	if (includes('terrain')) {
		options.progress?.('terrain'); const riverCells = new Set<number>();
		for (const river of get('rivers').features) if (river.geometry.type === 'polyline') for (const [x, y] of river.geometry.points) riverCells.add(Math.floor(y * cells) * cells + Math.floor(x * cells));
		const features: MapFeature[] = [];
		for (const [n, [i, h]] of [...heights].entries()) { if (!wet.has(i)) {
			const moist = riverCells.has(i) || neighbours(i, cells).some(j => wet.has(j) || riverCells.has(j));
			features.push(feature(h > .72 ? 'mountain' : moist || h > .48 ? 'forest' : h < .33 ? 'scrub' : 'plain', i)); }
			if (n % 128 === 127) await checkpoint(); }
		replace('terrain', features);
	}
	if (plan.placements === 'reset') {
		for (const object of output.objects) { object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; }
		// A reset clears topology ownership too; no hidden accepted area survives an Unplaced reset.
	}
	if (includes('subdivisions')) {
		options.progress?.('subdivisions'); await checkpoint();
		if (plan.placements === 'reset') replace('subdivisions', []);
		else {
			const partition = partitionWithPins(input, domain, cells, settings.regions, base + ':subdivisions'), ids = new Set(partition.areas.map(area => area.objectId));
			const previous = new Map(output.objects.map(object => [object.id, object]));
			const areas: MapObject[] = [];
			for (const area of partition.areas) { const existing = previous.get(area.objectId);
				const object: MapObject = { ...(existing ?? { id: area.objectId, kind: 'region', origin: 'generated', placementState: 'generated' }), geometry: cellsPolygon(area.cells, cells) };
				if (object.needsAttention === 'Pinned Region boundary depends on stale geography; review subdivisions before editing.') delete object.needsAttention;
				areas.push(object); await checkpoint(); }
			output.objects = [...output.objects.filter(object => !ids.has(object.id) && (object.kind !== 'region' || object.placementState === 'unplaced' || object.lorePath || output.childMaps.some(binding => binding.objectId === object.id)))
				.map(object => object.kind === 'region' && object.placementState === 'generated' ? { ...object, geometry: null, placementState: 'unplaced' as const } : object), ...areas];
			replace('subdivisions', [], partition);
		}
	}
	if (includes('settlements')) {
		options.progress?.('settlements'); const rng = random(base + ':settlements'), terrain = get('terrain');
		const ranked = terrain.features.filter(item => item.kind !== 'mountain').map(item => ({ item, score: (item.kind === 'plain' ? 2 : item.kind === 'forest' ? 1 : 0) + rng() })).sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
		const preserved = output.objects.filter(object => object.kind === 'region' || object.placementState !== 'generated' || object.origin === 'authored');
		const candidates = ranked.map(({ item }) => { const p = item.geometry.type === 'polygon' ? item.geometry.points[0]! : [0, 0]; return [p[0]! + .5 / cells, p[1]! + .5 / cells] as MapPoint; })
			.filter(point => !preserved.some(object => object.geometry?.type === 'point' && Math.hypot(object.geometry.point[0] - point[0], object.geometry.point[1] - point[1]) < 1.1 / cells));
		const linked = output.objects.filter(object => object.kind !== 'region' && object.placementState === 'generated' && object.origin === 'generated' && (object.lorePath || output.childMaps.some(binding => binding.objectId === object.id)));
		const generated: MapObject[] = []; let position = 0;
		for (const object of linked) { const point = candidates[position++]; generated.push({ ...object, geometry: point ? { type: 'point', point } : null,
			placementState: point ? 'generated' : 'unplaced', ...(point ? {} : { needsAttention: 'No suitable dry placement available.' }) }); }
		for (let i = 0; plan.placements !== 'reset' && generated.length < settings.settlements && position < candidates.length; i++) {
			const id = `country-settlement-${i}`; if (preserved.some(object => object.id === id) || generated.some(object => object.id === id)) continue;
			generated.push({ id, kind: i % 6 === 0 ? 'site' : 'settlement', origin: 'generated', placementState: 'generated', geometry: { type: 'point', point: candidates[position++]! } });
			if (i % 32 === 31) await checkpoint(); }
		output.objects = [...preserved, ...generated]; replace('settlements', []); await checkpoint();
	}
	if (includes('routes')) { options.progress?.('routes'); replace('routes', await countryRoutes(output, settings.routes, checkpoint)); }
	const terrain = output.layers.find(layer => layer.kind === 'terrain');
	if (terrain) {
		const dry = new Set(indices(terrain));
		for (const object of output.objects) if (object.geometry?.type === 'point' && object.placementState === 'pinned') {
			const [x, y] = object.geometry.point, cell = Math.min(cells - 1, Math.floor(y * cells)) * cells + Math.min(cells - 1, Math.floor(x * cells));
			if (!dry.has(cell)) object.needsAttention = 'Pinned point is outside generated dry terrain; review its placement.';
			else if (object.needsAttention === 'Pinned point is outside generated dry terrain; review its placement.') delete object.needsAttention;
		}
	}
	const subdivisions = output.layers.find(layer => layer.kind === 'subdivisions');
	if (subdivisions?.dependsOn.some(reference => output.layers.find(layer => layer.id === reference.layerId)?.revision !== reference.revision))
		for (const object of output.objects) if (object.kind === 'region' && object.geometry && object.placementState === 'pinned') object.needsAttention = 'Pinned Region boundary depends on stale geography; review subdivisions before editing.';
	output.childMaps = output.childMaps.filter(binding => output.objects.some(object => object.id === binding.objectId));
	if (!input.layers.length) for (const view of output.views) view.visibleLayers = output.layers.filter(layer => view.name === 'Political'
		? ['boundary', 'water', 'rivers', 'subdivisions', 'settlements', 'routes'].includes(layer.kind)
		: layer.kind !== 'routes').map(layer => layer.id);
	await checkpoint(); validateMap(output); cancelled(); return output;
}

/** Terrain-cost routes use only accepted terrain cells and accepted settlement point objects. */
export async function countryRoutes(doc: MapDocument, density: number, checkpoint: () => Promise<void>): Promise<MapFeature[]> {
	if (!density) return [];
	const cells = doc.generator.settings.cells, costs = new Float64Array(cells * cells); costs.fill(Infinity);
	for (const feature of doc.layers.find(layer => layer.kind === 'terrain')!.features) if (feature.geometry.type === 'polygon') {
		const p = feature.geometry.points[0]!, index = Math.round(p[1] * cells) * cells + Math.round(p[0] * cells);
		costs[index] = feature.kind === 'mountain' ? 8 : feature.kind === 'forest' ? 3 : feature.kind === 'scrub' ? 2 : 1;
	}
	const indexAt = (point: MapPoint) => Math.min(cells - 1, Math.floor(point[1] * cells)) * cells + Math.min(cells - 1, Math.floor(point[0] * cells));
	const hubs = doc.objects.filter(object => object.kind !== 'region' && object.geometry?.type === 'point' && Number.isFinite(costs[indexAt(object.geometry.point)]));
	const points = hubs.map(object => (object.geometry as { type: 'point'; point: MapPoint }).point), edges: [number, number][] = [], joined = new Set([0]);
	// Euclidean spanning graph, then least-cost paths. Density > 1 adds deterministic nearest-neighbour links.
	while (joined.size < hubs.length) { let best: [number, number] | null = null, distance = Infinity;
		for (const a of joined) for (let b = 0; b < hubs.length; b++) if (!joined.has(b)) {
			const d = Math.hypot(points[a]![0] - points[b]![0], points[a]![1] - points[b]![1]); if (d < distance) { distance = d; best = [a, b]; }
		}
		if (!best) break; edges.push(best); joined.add(best[1]); await checkpoint();
	}
	if (density < 1) edges.length = Math.floor(edges.length * density);
	if (density > 1) for (let a = 0; a < hubs.length; a++) {
		const closest = points.map((p, b) => ({ b, d: a === b ? Infinity : Math.hypot(p[0] - points[a]![0], p[1] - points[a]![1]) })).sort((x, y) => x.d - y.d || x.b - y.b)[0];
		if (closest && Number.isFinite(closest.d) && !edges.some(([x, y]) => x === a && y === closest.b || y === a && x === closest.b)) edges.push([a, closest.b]);
	}
	const features: MapFeature[] = [];
	for (const [a, b] of edges) {
		const source = indexAt(points[a]!), target = indexAt(points[b]!);
		const path = await terrainPath(source, target, costs, cells, checkpoint);
		if (path.length > 1 || path.length === 1 && JSON.stringify(points[a]) !== JSON.stringify(points[b])) {
			const from = hubs[a]!.id, to = hubs[b]!.id;
			features.push({ id: `country-route-${from.length}-${from}-${to.length}-${to}`, kind: 'route', geometry: { type: 'polyline', points: [points[a]!, ...path.slice(1, -1).map(i => cellPoint(i, cells)), points[b]!] } });
		}
		await checkpoint();
	}
	return features;
}
async function terrainPath(source: number, target: number, costs: Float64Array, cells: number, checkpoint: () => Promise<void>): Promise<number[]> {
	const distances = new Float64Array(costs.length); distances.fill(Infinity); distances[source] = 0;
	const previous = new Int32Array(costs.length); previous.fill(-1);
	const heap: { index: number; distance: number }[] = [{ index: source, distance: 0 }];
	const before = (a: typeof heap[number], b: typeof heap[number]) => a.distance < b.distance || a.distance === b.distance && a.index < b.index;
	const push = (item: typeof heap[number]) => { let i = heap.length; heap.push(item); while (i > 0) { const parent = Math.floor((i - 1) / 2); if (!before(item, heap[parent]!)) break; heap[i] = heap[parent]!; i = parent; } heap[i] = item; };
	const pop = () => { const first = heap[0]!, last = heap.pop()!; if (heap.length) { let i = 0; while (i * 2 + 1 < heap.length) {
		let child = i * 2 + 1; if (child + 1 < heap.length && before(heap[child + 1]!, heap[child]!)) child++; if (!before(heap[child]!, last)) break; heap[i] = heap[child]!; i = child;
	} heap[i] = last; } return first; };
	let work = 0;
	while (heap.length) { const current = pop(); if (current.distance !== distances[current.index]) continue; if (current.index === target) break;
		for (const next of neighbours(current.index, cells)) { const distance = current.distance + costs[next]!; if (distance < distances[next]!) { distances[next] = distance; previous[next] = current.index; push({ index: next, distance }); } }
		if (++work % 128 === 0) await checkpoint(); }
	if (!Number.isFinite(distances[target])) return [];
	const path = [target]; while (path[0] !== source) { const index = previous[path[0]!]!; if (index < 0) return []; path.unshift(index); } return path;
}
