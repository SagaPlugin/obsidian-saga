import { areaKind, validateMap, type MapDocument, type MapFeature, type MapLayer, type MapLayerKind, type MapPoint, type MapObject } from '../maps-model';
import { MAP_SCALE_CONTRACTS } from '../maps-contracts';
import type { GenerationOptions } from './maps-generator';
import type { RegenerationPlan } from '../generation/maps-regeneration';
import { cellPoint, neighbours, random, square } from '../maps-primitives';
import { cellsPolygon, connectedCells } from '../maps-topology';
import { partitionWithPins } from './maps-subdivisions';
import { pointInPolygon } from '../locations/maps-placement';

/** Shared pure layer/field operations. Each scale chooses its own land, relief and orchestration. */
export class LargeScaleWork {
	readonly output: MapDocument;
	readonly cells: number;
	readonly base: string;
	constructor(readonly input: MapDocument, readonly plan: RegenerationPlan, readonly options: GenerationOptions) {
		validateMap(input);
		if (plan.blocked.length) throw new Error(plan.blocked.join(' '));
		this.output = structuredClone(input); this.cells = plan.settings.cells;
		this.output.generator.seed = plan.seed; this.output.generator.settings = { ...plan.settings };
		this.base = `saga-${input.scale}:1:${plan.seed}`;
	}
	cancelled(): void { if (this.options.signal.aborted) throw new Error('Generation cancelled. No output was committed.'); }
	async checkpoint(): Promise<void> {
		this.cancelled();
		await (this.options.yieldWork ? this.options.yieldWork() : new Promise<void>(resolve => {
			const finish = () => { window.clearTimeout(timer); this.options.signal.removeEventListener('abort', finish); resolve(); };
			const timer = window.setTimeout(finish, 0); this.options.signal.addEventListener('abort', finish, { once: true });
		}));
		this.cancelled();
	}
	includes(kind: MapLayerKind): boolean { return this.plan.regenerated.includes(kind); }
	progress(kind: MapLayerKind): void { this.options.progress?.(kind); }
	get(kind: MapLayerKind): MapLayer {
		const layer = this.output.layers.find(item => item.kind === kind);
		if (!layer) throw new Error(`${this.input.scale} ${kind} input is missing. Regenerate its required layers.`);
		return layer;
	}
	replace(kind: MapLayerKind, features: MapFeature[], partition?: MapLayer['partition']): void {
		const previous = this.input.layers.find(layer => layer.kind === kind);
		const layer: MapLayer = { id: previous?.id ?? `layer-${kind}`, kind, revision: (previous?.revision ?? 0) + 1,
			generatedWith: { seed: this.plan.seed, settings: { ...this.plan.settings } }, features,
			dependsOn: (MAP_SCALE_CONTRACTS[this.input.scale].dependencies[kind] ?? []).map(dependency => { const input = this.get(dependency); return { layerId: input.id, revision: input.revision }; }),
			...(partition ? { partition } : {}) };
		const index = this.output.layers.findIndex(item => item.kind === kind);
		if (index < 0) this.output.layers.push(layer); else this.output.layers[index] = layer;
	}
	feature(kind: string, index: number, value?: number): MapFeature {
		return { id: `${this.input.scale}-${kind}-${index}`, kind,
			geometry: { type: 'polygon', points: square(index % this.cells / this.cells, Math.floor(index / this.cells) / this.cells, 1 / this.cells) }, ...(value === undefined ? {} : { value }) };
	}
	index(feature: MapFeature): number {
		if (feature.geometry.type !== 'polygon') throw new Error('Field sample geometry needs repair.');
		const point = feature.geometry.points[0]!;
		return Math.round(point[1] * this.cells) * this.cells + Math.round(point[0] * this.cells);
	}
	async domain(): Promise<number[]> {
		const polygons = this.get('boundary').features.map(feature => feature.geometry);
		if (polygons.some(geometry => geometry.type !== 'polygon')) throw new Error('Land extent needs repair.');
		const domain: number[] = [];
		for (let i = 0; i < this.cells * this.cells; i++) {
			if (polygons.some(polygon => polygon.type === 'polygon' && pointInPolygon(cellPoint(i, this.cells), polygon.points) !== 'outside')) domain.push(i);
			if (i % 128 === 127) await this.checkpoint();
		}
		return domain;
	}
	async heights(): Promise<Map<number, number>> {
		const values = new Map<number, number>();
		for (const [n, feature] of this.get('elevation').features.entries()) {
			if (feature.value === undefined) throw new Error('Elevation samples need repair; regenerate elevation explicitly.');
			values.set(this.index(feature), feature.value); if (n % 128 === 127) await this.checkpoint();
		}
		if (this.input.scale === 'world') for (let i = 0; i < this.cells * this.cells; i++) {
			if (!values.has(i)) values.set(i, 0); if (i % 128 === 127) await this.checkpoint();
		}
		return values;
	}
	async water(heights: ReadonlyMap<number, number>, level: number): Promise<void> {
		this.progress('water'); const features: MapFeature[] = [];
		for (const [n, [i, height]] of [...heights].entries()) {
			if (height < level || height === 0) features.push(this.feature('water', i));
			if (n % 128 === 127) await this.checkpoint();
		}
		this.replace('water', features);
	}
	async rivers(heights: ReadonlyMap<number, number>, count: number): Promise<void> {
		this.progress('rivers'); const wet = new Set(this.get('water').features.map(feature => this.index(feature)));
		const peaks = [...heights.keys()].filter(i => !wet.has(i)).sort((a, b) => heights.get(b)! - heights.get(a)! || a - b);
		const rng = random(this.base + ':rivers'), features: MapFeature[] = [], covered = new Set<number>();
		for (let river = 0; river < count && peaks.length; river++) {
			let index = peaks[Math.floor(rng() * Math.max(1, peaks.length / 3))]!;
			const points: MapPoint[] = [], seen = new Set<number>();
			while (!seen.has(index)) {
				seen.add(index); points.push(cellPoint(index, this.cells)); if (wet.has(index) || covered.has(index)) break;
				const next = neighbours(index, this.cells).filter(i => heights.has(i)).sort((a, b) => heights.get(a)! - heights.get(b)! || a - b)[0];
				if (next === undefined || heights.get(next)! >= heights.get(index)!) break; index = next;
				if (seen.size % 128 === 0) await this.checkpoint();
			}
			if (points.length >= 3) { features.push({ id: `${this.input.scale}-river-${river}`, kind: 'river', geometry: { type: 'polyline', points } }); for (const i of seen) covered.add(i); }
			await this.checkpoint();
		}
		this.replace('rivers', features);
	}
	/** West-to-east moisture transport, water/river recharge and mountain rain shadow; no meteorological simulation. */
	async climate(heights: ReadonlyMap<number, number>, moisture: number, latitudeAt: (y: number) => number): Promise<void> {
		this.progress('climate'); const wet = new Set(this.get('water').features.map(feature => this.index(feature))), riverCells = new Set<number>();
		for (const feature of this.get('rivers').features) if (feature.geometry.type === 'polyline') for (const [x, y] of feature.geometry.points) riverCells.add(Math.floor(y * this.cells) * this.cells + Math.floor(x * this.cells));
		const rng = random(`${this.base}:climate:${moisture}`), features: MapFeature[] = [];
		for (let y = 0; y < this.cells; y++) {
			let transported = .45 + moisture * .4;
			for (let x = 0; x < this.cells; x++) {
				const i = y * this.cells + x, height = heights.get(i), latitude = Math.abs(latitudeAt((y + .5) / this.cells)) / 90;
				if (height === undefined || wet.has(i)) { transported = .65 + moisture * .3; continue; }
				if (riverCells.has(i) || neighbours(i, this.cells).some(j => wet.has(j) || riverCells.has(j))) transported = Math.max(transported, .7);
				const temperature = clamp(1 - latitude * .95 - height * .38), bands = .12 * Math.cos(latitude * Math.PI * 6);
				const rain = clamp(transported + bands + (rng() - .5) * .12 + (moisture - .5) * .6);
				features.push({ ...this.feature(temperature < .22 ? 'cold' : temperature > .7 ? 'warm' : 'temperate', i), climate: { temperature, moisture: rain } });
				transported = clamp(transported - .015 - height * .07);
			}
			await this.checkpoint();
		}
		this.replace('climate', features);
	}
	async terrain(heights: ReadonlyMap<number, number>): Promise<void> {
		this.progress('terrain'); const wet = new Set(this.get('water').features.map(feature => this.index(feature))), features: MapFeature[] = [];
		for (const [n, feature] of this.get('climate').features.entries()) {
			const i = this.index(feature), height = heights.get(i), climate = feature.climate;
			if (height === undefined || !climate) throw new Error('Climate/elevation samples need repair. Regenerate required inputs.');
			if (!wet.has(i)) {
				const { temperature: t, moisture: m } = climate;
				const kind = height > .78 ? 'mountain' : t < .16 ? 'ice' : t < .3 ? 'tundra' : m < .25 ? 'desert' : m < .43 ? 'grassland' : t > .7 && m > .65 ? 'rainforest' : 'forest';
				features.push(this.feature(kind, i));
			}
			if (n % 128 === 127) await this.checkpoint();
		}
		this.replace('terrain', features);
	}
	async subdivisions(domain: number[], count: number): Promise<void> {
		this.progress('subdivisions'); await this.checkpoint();
		if (this.plan.placements === 'reset') { this.replace('subdivisions', []); return; }
		const kind = areaKind(this.input.scale)!;
		const partition = partitionWithPins(this.input, domain, this.cells, count, this.base + ':subdivisions', this.input.scale === 'world' ? connectedCells(domain, this.cells) : undefined);
		const ids = new Set(partition.areas.map(area => area.objectId)), previous = new Map(this.output.objects.map(object => [object.id, object]));
		const areas = partition.areas.map(area => {
			const existing = previous.get(area.objectId);
			const object: MapObject = { ...(existing ?? { id: area.objectId, kind, origin: 'generated', placementState: 'generated' }), geometry: cellsPolygon(area.cells, this.cells) };
			if (object.needsAttention === 'Pinned area depends on stale geography; review subdivisions before editing.') delete object.needsAttention;
			return object;
		});
		this.output.objects = [...this.output.objects.filter(object => !ids.has(object.id) && (object.kind !== kind || object.placementState === 'unplaced' || object.lorePath || this.output.childMaps.some(binding => binding.objectId === object.id)))
			.map(object => object.kind === kind && object.placementState === 'generated' ? { ...object, geometry: null, placementState: 'unplaced' as const } : object), ...areas];
		this.replace('subdivisions', [], partition); await this.checkpoint();
	}
	reset(): void { if (this.plan.placements === 'reset') for (const object of this.output.objects) { object.geometry = null; object.placementState = 'unplaced'; delete object.needsAttention; } }
	async settlements(count: number): Promise<void> {
		this.progress('settlements'); const kind = areaKind(this.input.scale), rng = random(this.base + ':settlements');
		const ranked = this.get('terrain').features.filter(feature => !['mountain', 'ice', 'tundra', 'desert'].includes(feature.kind))
			.map(feature => ({ feature, score: (feature.kind === 'grassland' ? 2 : 1) + rng() })).sort((a, b) => b.score - a.score || a.feature.id.localeCompare(b.feature.id));
		const preserved = this.output.objects.filter(object => object.kind === kind || object.placementState !== 'generated' || object.origin === 'authored');
		const candidates: MapPoint[] = [];
		for (const [n, { feature }] of ranked.entries()) {
			const point = cellPoint(this.index(feature), this.cells);
			if (![...preserved.flatMap(object => object.geometry?.type === 'point' ? [object.geometry.point] : []), ...candidates].some(other => Math.hypot(other[0] - point[0], other[1] - point[1]) < 2 / this.cells)) candidates.push(point);
			if (candidates.length >= Math.max(count, this.output.objects.length)) break;
			if (n % 128 === 127) await this.checkpoint();
		}
		const linked = this.output.objects.filter(object => object.kind !== kind && object.placementState === 'generated' && object.origin === 'generated' && (object.lorePath || this.output.childMaps.some(binding => binding.objectId === object.id)));
		let position = 0;
		const generated = linked.map(object => { const point = candidates[position++]; return { ...object, geometry: point ? { type: 'point' as const, point } : null,
			placementState: point ? 'generated' as const : 'unplaced' as const, ...(point ? {} : { needsAttention: 'No suitable major settlement placement available.' }) }; });
		for (let i = 0; this.plan.placements !== 'reset' && generated.length < count && position < candidates.length; i++) {
			const id = `${this.input.scale}-settlement-${i}`; if (preserved.some(object => object.id === id) || generated.some(object => object.id === id)) continue;
			generated.push({ id, kind: i % 8 === 0 ? 'site' : 'settlement', origin: 'generated', placementState: 'generated', geometry: { type: 'point', point: candidates[position++]! } });
		}
		this.output.objects = [...preserved, ...generated]; this.replace('settlements', []); await this.checkpoint();
	}
	async finish(): Promise<MapDocument> {
		const terrain = this.output.layers.find(layer => layer.kind === 'terrain');
		if (terrain) {
			const dry = new Set(terrain.features.map(feature => this.index(feature)));
			for (const object of this.output.objects) if (object.geometry?.type === 'point' && object.placementState === 'pinned') {
				const [x, y] = object.geometry.point, i = Math.min(this.cells - 1, Math.floor(y * this.cells)) * this.cells + Math.min(this.cells - 1, Math.floor(x * this.cells));
				if (!dry.has(i)) object.needsAttention = 'Pinned point is outside generated dry terrain; review its placement.';
				else if (object.needsAttention === 'Pinned point is outside generated dry terrain; review its placement.') delete object.needsAttention;
			}
		}
		const subdivisions = this.output.layers.find(layer => layer.kind === 'subdivisions');
		if (subdivisions?.dependsOn.some(ref => this.output.layers.find(layer => layer.id === ref.layerId)?.revision !== ref.revision))
			for (const object of this.output.objects) if (object.kind === areaKind(this.input.scale) && object.geometry && object.placementState === 'pinned') object.needsAttention = 'Pinned area depends on stale geography; review subdivisions before editing.';
		this.output.childMaps = this.output.childMaps.filter(binding => this.output.objects.some(object => object.id === binding.objectId));
		if (!this.input.layers.length) for (const view of this.output.views) view.visibleLayers = this.output.layers.filter(layer => view.name === 'Political'
			? ['boundary', 'water', 'rivers', 'subdivisions', 'settlements', 'routes'].includes(layer.kind) : !['climate', 'routes'].includes(layer.kind)).map(layer => layer.id);
		await this.checkpoint(); validateMap(this.output); this.cancelled(); return this.output;
	}
}
export function clamp(value: number): number { return Math.max(0, Math.min(1, value)); }
