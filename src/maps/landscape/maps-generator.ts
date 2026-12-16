import { REGION_LAYER_KINDS, validateMap, validateRegionSettings, type MapDocument, type MapFeature, type MapLayer, type MapObject, type MapPoint, type RegionLayerKind } from '../maps-model';
import { pointInPolygon } from '../locations/maps-placement';
import { REGION_DEPENDENCIES as DEPENDENCIES, planRegeneration, type RegenerationPlan } from '../generation/maps-regeneration';
import { hash, random, square } from '../maps-primitives';
import type { RouteDiagnostics } from '../routes/maps-route-generation';

export type RegionGenerationMode = 'region' | 'settlements';
export interface GenerationOptions { signal: AbortSignal; yieldWork?: () => Promise<void>; progress?: (layer: string) => void;
	/** Operation-local accepted-chain constraint for connected Locations rerolls. */
	locationPosition?: (objectId: string, point: MapPoint) => boolean;
	locationMovable?: (objectId: string) => boolean;
	/** Bottom-up selections awaiting paired acceptance, including adopted stable Lore IDs. Operation-local only. */
	locationInputs?: ReadonlySet<string>;
	/** Route generation only. `lore` reads a linked Location's semantic Kind and Population, which weigh its demand and never
	 * classify it; `report` receives the diagnostics of the network that was built. */
	routes?: { lore?: (lorePath: string) => { kind?: string; population?: number } | undefined; report?: (diagnostics: RouteDiagnostics) => void }; }
export { staleLayers } from '../generation/maps-regeneration';
function cancelled(signal: AbortSignal): void { if (signal.aborted) throw new Error('Generation cancelled. No output was committed.'); }

/** Deterministic Region v1. No Vault/Lore/UI access; bounded cooperative work rather than a bundled worker. */
export async function generateRegion(input: MapDocument, mode: RegionGenerationMode | RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	validateMap(input); validateRegionSettings(input.generator.settings); cancelled(options.signal);
	if (input.scale !== 'region' || input.generator.id !== 'saga-region') throw new Error('Region generation requires the Region scale and generator.');
	const plan = typeof mode === 'string' ? planRegeneration(input, { requested: mode === 'region' ? REGION_LAYER_KINDS : ['settlements'] }) : mode;
	if (plan.blocked.length) throw new Error(plan.blocked.join(' '));
	const output = structuredClone(input); output.generator.seed = plan.seed; output.generator.settings = { ...plan.settings };
	const settings = output.generator.settings, cells = settings.cells;
	const includes = (kind: RegionLayerKind) => plan.regenerated.includes(kind);
	const yieldWork = options.yieldWork ?? (() => new Promise<void>(resolve => {
		const cancel = () => { window.clearTimeout(timer); resolve(); };
		const timer = window.setTimeout(() => { options.signal.removeEventListener('abort', cancel); resolve(); }, 0);
		options.signal.addEventListener('abort', cancel, { once: true });
	}));
	const checkpoint = async () => { cancelled(options.signal); await yieldWork(); cancelled(options.signal); };
	const base = `${output.generator.id}:${output.generator.version}:${output.generator.seed}:${JSON.stringify(settings)}`;
	const height = new Float64Array(cells * cells);
	if (includes('elevation') || plan.regenerated.some(kind => ['water', 'rivers', 'terrain'].includes(kind))) {
		const elevation = input.layers.find(item => item.kind === 'elevation');
		const samples = new Map(elevation?.features.map(feature => [feature.id, feature]));
		if (!includes('elevation') && elevation?.features.length === height.length && elevation.features.every(feature => feature.value !== undefined)) {
			for (let i = 0; i < height.length; i++) {
				const feature = samples.get(`feature-elevation-${i}`);
				if (feature?.value === undefined) throw new Error('Elevation grid needs review. Regenerate elevation and affected layers first.');
				height[i] = feature.value; if (i % 128 === 127) await checkpoint();
			}
		} else {
			const rng = random(base + ':elevation');
			const hills = Array.from({ length: 12 }, () => ({ x: rng(), y: rng(), weight: rng() * .7 + .3 }));
			for (let i = 0; i < height.length; i++) {
				const x = (i % cells + .5) / cells, y = (Math.floor(i / cells) + .5) / cells;
				let value = 0; for (const hill of hills) value += Math.exp(-((x - hill.x) ** 2 + (y - hill.y) ** 2) * 30) * hill.weight;
				height[i] = Math.max(0, Math.min(1, value * .65 + rng() * .09 - Math.hypot(x - .5, y - .5) * .2));
				if (i % 128 === 127) await checkpoint();
			}
			// Stage 1 persisted bands only. Recover samples only if the accepted grid exactly matches v1 reproduction.
			if (!includes('elevation')) {
				const expected = Array.from(height, (h, i) => ({ id: `feature-elevation-${i}`, kind: `elevation-${Math.floor(h * 5)}`, geometry: { type: 'polygon', points: square(i % cells / cells, Math.floor(i / cells) / cells, 1 / cells) } }));
				if (elevation?.features.length !== expected.length || !elevation.features.every((feature, i) => feature.id === expected[i]!.id && feature.kind === expected[i]!.kind
					&& JSON.stringify(feature.geometry) === JSON.stringify(expected[i]!.geometry))) throw new Error('Legacy elevation cannot be reproduced safely. Regenerate elevation and affected layers first.');
			}
		}
	}
	const layer = (kind: RegionLayerKind, features: MapFeature[]): MapLayer => {
		const previous = input.layers.find(item => item.kind === kind);
		return { id: previous?.id ?? `layer-${kind}`, kind, revision: (previous?.revision ?? 0) + 1,
			generatedWith: { seed: plan.seed, settings: { ...settings } }, dependsOn: DEPENDENCIES[kind].map(dependency => { const record = output.layers.find(item => item.kind === dependency)!; return { layerId: record.id, revision: record.revision }; }), features };
	};
	const replace = (record: MapLayer) => { const index = output.layers.findIndex(item => item.kind === record.kind); if (index < 0) output.layers.push(record); else output.layers[index] = record; };
	if (includes('boundary')) { options.progress?.('boundary'); await checkpoint(); replace(layer('boundary', [{ id: 'feature-boundary', kind: 'boundary', geometry: { type: 'polygon', points: square(0, 0, 1) } }])); }
	{
		for (const kind of ['elevation', 'water', 'rivers', 'terrain'] as const) {
			if (!includes(kind)) continue;
			options.progress?.(kind); const features: MapFeature[] = [];
			if (kind !== 'rivers') for (let i = 0; i < height.length; i++) {
				const h = height[i]!, water = h < settings.waterLevel;
				if (kind === 'elevation' || (kind === 'water' && water) || (kind === 'terrain' && !water)) features.push({ id: `feature-${kind}-${i}`,
					kind: kind === 'elevation' ? `elevation-${Math.floor(h * 5)}` : kind === 'terrain' ? h > .7 ? 'mountain' : h > .5 ? 'forest' : 'plain' : 'water',
					geometry: { type: 'polygon', points: square(i % cells / cells, Math.floor(i / cells) / cells, 1 / cells) }, ...(kind === 'elevation' ? { value: h } : {}) });
				if (i % 128 === 127) await checkpoint();
			}
			else {
				const riverRandom = random(base + ':rivers');
				for (let river = 0; river < 12; river++) {
					let index = Math.floor(riverRandom() * height.length); const points: MapPoint[] = [], visited = new Set<number>();
					for (let step = 0; step < cells * 2 && !visited.has(index); step++) {
						visited.add(index); const x = index % cells, y = Math.floor(index / cells); points.push([(x + .5) / cells, (y + .5) / cells]);
						if (height[index]! < settings.waterLevel) break;
						const neighbours = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].filter(([nx, ny]) => nx! >= 0 && ny! >= 0 && nx! < cells && ny! < cells).map(([nx, ny]) => ny! * cells + nx!);
						const next = neighbours.sort((a, b) => height[a]! - height[b]! || a - b)[0]; if (next === undefined || height[next]! >= height[index]!) break; index = next;
					}
					if (points.length >= 2) features.push({ id: `feature-river-${river}`, kind: 'river', geometry: { type: 'polyline', points } }); await checkpoint();
				}
			}
			replace(layer(kind, features)); await checkpoint();
		}
	}
	if (plan.placements === 'reset') for (const object of output.objects) { object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; }
	if (!includes('settlements')) { await reviewPins(output, checkpoint); cancelled(options.signal); validateMap(output); return output; }
	options.progress?.('settlements'); await checkpoint();
	const water = output.layers.find(item => item.kind === 'water')!, waterCells = new Set<number>();
	const waterPolygons = water.features.flatMap(feature => feature.geometry.type === 'polygon' ? [feature.geometry.points] : []);
	let work = 0;
	for (const polygon of waterPolygons) {
		const xs = polygon.map(point => point[0]), ys = polygon.map(point => point[1]);
		const minX = Math.max(0, Math.floor(Math.min(...xs) * cells)), maxX = Math.min(cells - 1, Math.floor(Math.max(...xs) * cells));
		const minY = Math.max(0, Math.floor(Math.min(...ys) * cells)), maxY = Math.min(cells - 1, Math.floor(Math.max(...ys) * cells));
		for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
			if (pointInPolygon([(x + .5) / cells, (y + .5) / cells], polygon) !== 'outside') waterCells.add(y * cells + x);
			if (++work % 128 === 0) await checkpoint();
		}
	}
	const candidates: MapPoint[] = [];
	for (let i = 0; i < cells * cells; i++) if (!waterCells.has(i)) candidates.push([(i % cells + .5) / cells, (Math.floor(i / cells) + .5) / cells]);
	const settlementRandom = random(base + ':settlements:' + JSON.stringify(output.layers.filter(item => DEPENDENCIES.settlements.includes(item.kind as RegionLayerKind)).map(item => item.features)));
	for (let i = candidates.length - 1; i > 0; i--) { const j = Math.floor(settlementRandom() * (i + 1)); [candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!]; if (i % 128 === 0) await checkpoint(); }
	const preserved = output.objects.filter(object => object.placementState === 'pinned' || object.origin === 'authored' || object.placementState === 'unplaced').map(object => structuredClone(object));

	const generated: MapObject[] = [];
	let position = 0;
	for (const object of output.objects.filter(item => (item.lorePath || input.childMaps.some(binding => binding.objectId === item.id)) && item.placementState === 'generated' && item.origin === 'generated')) {
		const point = candidates[position++]; generated.push(point ? { ...structuredClone(object), geometry: { type: 'point', point }, placementState: 'generated' }
			: { ...structuredClone(object), geometry: null, placementState: 'unplaced', needsAttention: 'No dry placement available.' });
	}
	for (let i = 0; plan.placements !== 'reset' && i < settings.settlements && position < candidates.length; i++) {
		const id = `generated-${hash(base).toString(16)}-${i}`; if (preserved.some(object => object.id === id) || generated.some(object => object.id === id)) continue;
		generated.push({ id, kind: i % 5 === 0 ? 'site' : 'settlement', origin: 'generated', geometry: { type: 'point', point: candidates[position++]! }, placementState: 'generated' });
		if (i % 32 === 31) await checkpoint();
	}
	output.objects = [...preserved, ...generated];
	replace(layer('settlements', []));
	await reviewPins(output, checkpoint);
	output.childMaps = output.childMaps.filter(binding => output.objects.some(object => object.id === binding.objectId));
	if (!input.layers.length) for (const view of output.views) view.visibleLayers = output.layers.map(item => item.id);
	cancelled(options.signal); validateMap(output); return output;
}

async function reviewPins(doc: MapDocument, checkpoint: () => Promise<void>): Promise<void> {
	const polygons = doc.layers.find(layer => layer.kind === 'water')?.features.flatMap(feature => feature.geometry.type === 'polygon' ? [feature.geometry.points] : []) ?? [];
	for (const object of doc.objects) if ((object.placementState === 'pinned' || object.origin === 'authored') && object.geometry?.type === 'point') {
		const point = object.geometry.point;
		if (polygons.some(polygon => pointInPolygon(point, polygon) !== 'outside')) object.needsAttention = 'Pinned point is in generated water; review its placement.';
		else if (object.needsAttention === 'Pinned point is in generated water; review its placement.') delete object.needsAttention;
		await checkpoint();
	}
}
