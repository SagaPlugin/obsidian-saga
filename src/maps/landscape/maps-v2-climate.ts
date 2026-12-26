import type { MapDocument, MapPoint } from '../maps-model';
import type { AnchorSource, InheritedGeography } from './maps-continuity';
import type { Climate, Domain, Elevation, Drainage, Rivers } from './maps-region-v2';
import type { Kept } from './maps-country-v2';
import type { V2Recipe } from './maps-v2-recipe';
import { centred, clamp, sampler, surface, hops, smoothstep } from './maps-v2-fields';
import { signedArea, type Checkpoint } from './maps-v2-mesh';
import { patchReader } from './maps-v2-patches';
import { meetBorder } from './maps-v2-domain';
import { continueClimate, continues } from './maps-v2-continuation';
import { ICE_LINE } from './maps-v2-taxonomy';

/** Local keys distinguish accepted old terrain from the expanded interpretation. */
export const BIOME_CLIMATE_REVISION = 'biome-climate-1';
export const BIOME_TERRAIN_REVISION = 'biome-cover-2';
/** The cover rules before cold forests and habitable snow. A map made by them keeps them, and is not stale for it. */
const EARLIER_COVER = 'biome-cover-1';
/** The cover rules a Terrain key was produced by, or null for one from before the expanded interpretation. */
export function coverRevision(key: string): string | null {
	try {
		const parts: unknown = JSON.parse(key), revision: unknown = Array.isArray(parts) && parts[3] === 'terrain' && Array.isArray(parts[5]) ? parts[5][3] : null;
		return revision === BIOME_TERRAIN_REVISION || revision === EARLIER_COVER ? revision : null;
	} catch { return null; }
}
export function expandedBiomes(key: string): boolean { return coverRevision(key) !== null; }
/** A Terrain key as its random stream reads it: the rules never reseed the noise, so a locked seed keeps its patches. */
export function coverStream(key: string): string {
	if (coverRevision(key) !== BIOME_TERRAIN_REVISION) return key;
	const parts = JSON.parse(key) as unknown[]; (parts[5] as unknown[])[3] = EARLIER_COVER; return JSON.stringify(parts);
}

/** Bounded, area-weighted climate envelopes in the source frame. Protected ownership
 * has priority within a coarse square, so a small child's signature survives the
 * next upward step rather than being averaged away into the surrounding parent.
 * Top-down readers disable that priority: releasing protection must not change an
 * unchanged accepted field. Stored climate, including stale climate, is read as is. */
export function climateAnchors(source: MapDocument, include: (p: MapPoint, i: number) => boolean = () => true, prioritizeProtected = true): AnchorSource[] {
	const d = source.layers.find(l => l.kind === 'boundary')?.simulation, c = source.layers.find(l => l.kind === 'climate')?.simulation;
	if (d?.kind !== 'domain' || c?.kind !== 'climate' || c.temperature.length !== d.mask.length || c.moisture.length !== d.mask.length) return [];
	const extent = source.generator.v2!.recipe.extent, aspect = extent.widthKm / extent.heightKm;
	const columns = aspect >= 1 ? 12 : Math.max(3, Math.round(12 * aspect)), rows = aspect >= 1 ? Math.max(3, Math.round(12 / aspect)) : 12;
	const sums = Array.from({ length: columns * rows }, () => ({ weight: 0, x: 0, y: 0, t: 0, m: 0, protected: false }));
	const topology = source.layers.find(l => l.kind === 'subdivisions')?.areas;
	const held = new Set((prioritizeProtected ? source.generator.v2?.protected ?? [] : []).map(block => block.objectId));
	const owned = topology?.siteCount === d.mask.length ? new Set(topology.administrative.flatMap((id, i) => held.has(id) ? [i] : [])) : new Set<number>();
	d.mesh.sites.forEach(([x, y], i) => {
		if (d.mask[i]! <= 0 || !include([x, y], i)) return;
		const k = Math.min(rows - 1, Math.floor(y * rows)) * columns + Math.min(columns - 1, Math.floor(x * columns)), sum = sums[k]!;
		const protectedCell = owned.has(topology?.owner[i] ?? -1);
		if (sum.protected && !protectedCell) return;
		if (protectedCell && !sum.protected) Object.assign(sum, { weight: 0, x: 0, y: 0, t: 0, m: 0, protected: true });
		const weight = Math.abs(signedArea(d.mesh.cells[i]!));
		sum.weight += weight; sum.x += x * weight; sum.y += y * weight; sum.t += c.temperature[i]! * weight; sum.m += c.moisture[i]! * weight;
	});
	return (['temperature', 'moisture'] as const).map(type => ({ id: type, type, layerKind: 'climate', geometry: { shape: 'field', samples: sums.flatMap(s => s.weight > 0 ? [{
		point: [clamp(s.x / s.weight), clamp(s.y / s.weight)] as MapPoint, value: clamp((type === 'temperature' ? s.t : s.m) / s.weight),
	}] : []) } })).filter(anchor => anchor.geometry.samples.length) as AnchorSource[];
}

/** The temperature towards which a child's own heights may cool ground its parent shows free of ice (ground already colder is not cooled further), and how far a summit rises above its parent's height before it carries ice of its own. */
const COOLED = .06, SUMMIT_ICE = .12;
/** Most samples of one climate field a child is handed. A frame of more parent cells than this is read in area-weighted squares. */
const CLIMATE_SAMPLES = 2000;
/** The climate a child is handed under link contract 2: the parent's own cells in its frame, each where it lies on the child (`put`), so that what
 * a parent shows from cell to cell is what the child starts from. Accepted owned ground only, as stored, also when it is stale. */
export function climateCells(source: MapDocument, include: (p: MapPoint, i: number) => boolean, put: (p: MapPoint) => MapPoint): AnchorSource[] {
	const d = source.layers.find(l => l.kind === 'boundary')?.simulation, c = source.layers.find(l => l.kind === 'climate')?.simulation;
	if (d?.kind !== 'domain' || c?.kind !== 'climate' || c.temperature.length !== d.mask.length || c.moisture.length !== d.mask.length) return [];
	const cells = d.mesh.sites.flatMap((p, i) => d.mask[i]! > 0 && include(p, i) ? [i] : []); if (!cells.length) return [];
	const groups = new Map<string, number[]>();
	if (cells.length <= CLIMATE_SAMPLES) for (const i of cells) groups.set(String(i), [i]);
	else {
		const { widthKm, heightKm } = source.generator.v2!.recipe.extent, spans = [0, 1].map(k => { let low = 1, high = 0; for (const i of cells) { const v = d.mesh.sites[i]![k]!; low = Math.min(low, v); high = Math.max(high, v); } return [low, high] as const; });
		const width = (spans[0]![1] - spans[0]![0]) * widthKm, height = (spans[1]![1] - spans[1]![0]) * heightKm, size = Math.max(Math.sqrt(width * height / CLIMATE_SAMPLES), Math.max(width, height) / CLIMATE_SAMPLES) * 1.05;
		for (const i of cells) { const [x, y] = d.mesh.sites[i]!, key = `${Math.floor((x - spans[0]![0]) * widthKm / size)},${Math.floor((y - spans[1]![0]) * heightKm / size)}`, group = groups.get(key); if (group) group.push(i); else groups.set(key, [i]); }
	}
	const weights = d.mesh.cells.map(cell => Math.abs(signedArea(cell))), mean = (group: readonly number[], of: (i: number) => number) => group.length === 1 ? of(group[0]!) : group.reduce((sum, i) => sum + of(i) * weights[i]!, 0) / group.reduce((sum, i) => sum + weights[i]!, 0);
	const points = [...groups.values()].map(group => ({ group, point: put([mean(group, i => d.mesh.sites[i]![0]), mean(group, i => d.mesh.sites[i]![1])]) }));
	return (['temperature', 'moisture'] as const).map((type): AnchorSource => ({ id: type, type, layerKind: 'climate', geometry: { shape: 'field', samples: points.map(({ group, point }) => ({ point: [point[0], point[1]], value: clamp(Math.round(mean(group, i => c[type][i]!) * 1e4) / 1e4) })) } }));
}

/** Preferences modify continuous fields rather than assigning a share of cells to
 * each biome. Inherited broad climate wins over a contradictory local preference;
 * local temperature, transport and rain-shadow residuals still refine it. Protected
 * interiors use the accepted child's coarse fields and never rewrite that child. */
export async function refineClimate(d: Domain, e: Elevation, c: Climate, recipe: V2Recipe, checkpoint: Checkpoint, held?: InheritedGeography, kept?: Kept, water?: Drainage, rivers?: Rivers): Promise<Climate> {
	const p = recipe.preferences, land = d.mask.map(v => v > 0), aspect = recipe.extent.widthKm / recipe.extent.heightKm;
	// A map that existed before its parent makes its own climate, and only leads it towards what the parent shows beyond its border.
	const first = held?.first, inheritedClimate = !first && held?.anchors.some(a => a.ref.type === 'temperature' || a.ref.type === 'moisture');
	for (let i = 0; !inheritedClimate && i < d.mask.length; i++) {
		if (p.biome === 'forest') c.moisture[i] = clamp(.44 + c.moisture[i]! * .46 + (p.moisture - .5) * .08);
		else if (p.biome === 'desert') c.moisture[i] = clamp(.02 + c.moisture[i]! * .2 + (p.moisture - .5) * .06);
		else if (p.biome === 'grassland') c.moisture[i] = clamp(.3 + c.moisture[i]! * .26 + (p.moisture - .5) * .08);
		else if (p.biome === 'tundra') c.temperature[i] = clamp(.07 + c.temperature[i]! * .15 + (p.temperature - .5) * .04);
	}
	const field = (type: string) => { const g = held?.anchors.find(a => a.ref.type === type)?.geometry; return g?.shape === 'field' && g.samples.length ? sampler(g.samples, aspect) : null; };
	const temperature = field('temperature'), moisture = field('moisture'), height = field('elevation');
	const salt = new Set(water?.terminal ?? []), fresh = new Set([...(rivers?.paths.flat() ?? []), ...(water?.lakes.flatMap((lake, k) => salt.has(k) ? [] : lake) ?? [])]);
	const recharge = moisture && fresh.size ? hops(d.mesh.neighbours, land.map((_, i) => fresh.has(i))).map(v => Math.exp(-v * Math.sqrt(aspect / d.mask.length) / .03)) : null;
	if (first && (temperature || moisture)) {
		if (temperature) c.temperature = meetBorder(d, aspect, c.temperature, p => temperature.blend(p)).map(v => clamp(v)); if (moisture) c.moisture = meetBorder(d, aspect, c.moisture, p => moisture.blend(p)).map(v => clamp(v));
		await checkpoint();
	} else if (held?.outline && (temperature || moisture)) {
		// Link contract 2: the parent's climate cell for cell, and this map's own variation around it, which moves no mean.
		const samples = (type: string) => { const g = held.anchors.find(a => a.ref.type === type)?.geometry; return g?.shape === 'field' ? g.samples : []; }, count = land.filter(Boolean).length || 1, sites = d.mesh.sites;
		const varied = (values: readonly number[], gain: number, limit: number) => { const mean = values.reduce((sum, v, i) => sum + (land[i] ? v : 0), 0) / count; return values.map((v, i) => land[i] ? clamp((v - mean) * gain, -limit, limit) : 0); };
		if (temperature) {
			const base = surface(samples('temperature'), aspect), ground = height ? surface(samples('elevation'), aspect) : null, own = varied(c.temperature, .2, .045).map((v, i) => land[i] && ground ? v + clamp(ground(sites[i]!) - e.heights[i]!, -.2, .2) * .38 : v), change = centred(sites, land, own, samples('temperature'), aspect);
			for (let i = 0; i < land.length; i++) { if (i % 256 === 255) await checkpoint(); if (!land[i]) continue;
				// Where the parent shows no ice its ranges stay rock here too: only a summit well above the parent's own height freezes.
				const given = clamp(base(sites[i]!)), summit = ground ? e.heights[i]! - ground(sites[i]!) > SUMMIT_ICE : false; c.temperature[i] = Math.max(clamp(given + change[i]!), given >= ICE_LINE && !summit ? Math.min(given, COOLED + (given - COOLED) * .25) : 0); }
		}
		if (moisture) {
			const base = surface(samples('moisture'), aspect), inherited = sites.map((p, i) => land[i] ? clamp(base(p)) : 0); await checkpoint();
			const own = varied(c.moisture, .55, .16).map((v, i) => land[i] ? v + (recharge?.[i] ?? 0) * .3 * (1 - inherited[i]!) * (1 - smoothstep(.15, .5, inherited[i]!)) : 0), change = centred(sites, land, own, samples('moisture'), aspect);
			for (let i = 0; i < land.length; i++) { if (land[i]) c.moisture[i] = clamp(inherited[i]! + change[i]!); if (i % 256 === 255) await checkpoint(); }
		}
	} else if (temperature || moisture) {
		let count = 0, meanT = 0, meanM = 0;
		land.forEach((v, i) => { if (v) { count++; meanT += c.temperature[i]!; meanM += c.moisture[i]!; } }); meanT /= count || 1; meanM /= count || 1;
		for (let i = 0; i < d.mask.length; i++) {
			if (land[i]) {
				const point = d.mesh.sites[i]!;
				if (temperature) c.temperature[i] = clamp(temperature.blend(point) + (height ? clamp(height.blend(point) - e.heights[i]!, -.2, .2) * .38 : 0) + clamp((c.temperature[i]! - meanT) * .2, -.045, .045));
				if (moisture) { const inherited = moisture.blend(point); c.moisture[i] = clamp(inherited + clamp((c.moisture[i]! - meanM) * .55, -.16, .16) + (recharge?.[i] ?? 0) * .3 * (1 - inherited) * (1 - smoothstep(.15, .5, inherited))); }
			}
			if (i % 256 === 255) await checkpoint();
		}
	}
	// Around child maps that existed first the ground goes on from what they show, and only then do their own cells take it.
	if (kept?.patches.some(continues)) await continueClimate(d, kept, aspect, recipe.scale === 'world', c, checkpoint);
	for (const patch of kept?.patches ?? []) {
		const read = patchReader(patch.layout);
		for (let k = 0; k < patch.cells.length; k++) {
			if (patch.ground[k] !== 1) continue;
			const i = patch.cells[k]!, point = d.mesh.sites[i]!, t = read.sample('temperature', point), m = read.sample('moisture', point);
			if (t !== undefined) c.temperature[i] = clamp(t); if (m !== undefined) c.moisture[i] = clamp(m);
			if (k % 256 === 255) await checkpoint();
		}
		await checkpoint();
	}
	await checkpoint(); return c;
}
