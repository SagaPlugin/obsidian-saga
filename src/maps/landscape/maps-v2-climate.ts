import type { MapDocument, MapPoint } from '../maps-model';
import type { AnchorSource, InheritedGeography } from './maps-continuity';
import type { Climate, Domain, Elevation, Drainage, Rivers } from './maps-region-v2';
import type { Kept } from './maps-country-v2';
import type { V2Recipe } from './maps-v2-recipe';
import { clamp, sampler, hops, smoothstep } from './maps-v2-fields';
import { signedArea, type Checkpoint } from './maps-v2-mesh';
import { patchReader } from './maps-v2-patches';

/** Local keys distinguish accepted old terrain from the expanded interpretation. */
export const BIOME_CLIMATE_REVISION = 'biome-climate-1';
export const BIOME_TERRAIN_REVISION = 'biome-cover-1';
export function expandedBiomes(key: string): boolean {
	try {
		const parts: unknown = JSON.parse(key);
		return Array.isArray(parts) && parts[3] === 'terrain' && Array.isArray(parts[5]) && parts[5][3] === BIOME_TERRAIN_REVISION;
	} catch { return false; }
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

/** Preferences modify continuous fields rather than assigning a share of cells to
 * each biome. Inherited broad climate wins over a contradictory local preference;
 * local temperature, transport and rain-shadow residuals still refine it. Protected
 * interiors use the accepted child's coarse fields and never rewrite that child. */
export async function refineClimate(d: Domain, e: Elevation, c: Climate, recipe: V2Recipe, checkpoint: Checkpoint, held?: InheritedGeography, kept?: Kept, water?: Drainage, rivers?: Rivers): Promise<Climate> {
	const p = recipe.preferences, land = d.mask.map(v => v > 0), aspect = recipe.extent.widthKm / recipe.extent.heightKm;
	const inheritedClimate = held?.anchors.some(a => a.ref.type === 'temperature' || a.ref.type === 'moisture');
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
	if (temperature || moisture) {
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
