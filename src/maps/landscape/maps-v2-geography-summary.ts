import { worldAtlas } from './maps-v2-recipe';
import type { MapDocument, MapObject } from '../maps-model';
import { areaCells, areaRole, areasCurrent } from './maps-v2-areas';
import { cellLocator } from '../rendering/maps-v2-area-tools';
import { featureLabels } from './maps-v2-mesh';
import { signedArea } from './maps-v2-mesh';
import { clamp } from './maps-v2-fields';
import { REGION_V2_TERRAIN, regionV2Label } from './maps-v2-taxonomy';
import { worldAreaKm2, worldLatitude } from './maps-world-projection';
import { staleLayers } from '../generation/maps-regeneration';
import type { V2Recipe } from './maps-v2-recipe';

export interface GeographySummary {
	areaKm2: number; temperature: number; moisture: number; elevation: number;
	biomes: { kind: string; share: number }[]; climate: string; relief: string;
	latitude?: [number, number]; stale: boolean;
}
/** One disposable reader for an accepted snapshot. Labels come from stored polygons,
 * never a new classification. Lazy spatial work is reused across selections; the
 * view replaces the reader on snapshot replacement and drops it on close/navigation. */
export function geographySummaryReader(document: MapDocument): { document: MapDocument; read(object?: MapObject): GeographySummary | null } {
	const d = document.layers.find(l => l.kind === 'boundary')?.simulation, c = document.layers.find(l => l.kind === 'climate')?.simulation;
	const e = document.layers.find(l => l.kind === 'elevation')?.simulation, terrain = document.layers.find(l => l.kind === 'terrain'), recipe = document.generator.v2?.recipe;
	let labels: string[] | undefined, weights: number[] | undefined;
	return { document, read(object) {
		if (!recipe || d?.kind !== 'domain' || c?.kind !== 'climate' || e?.kind !== 'elevation' || c.temperature.length !== d.mask.length || c.moisture.length !== d.mask.length || e.heights.length !== d.mask.length) return null;
		let cells: number[];
		if (!object) cells = d.mask.flatMap((v, i) => v > 0 ? [i] : []);
		else if (object.geometry?.type === 'point') cells = [cellLocator(d.mesh, recipe.extent.widthKm / recipe.extent.heightKm).at(object.geometry.point)];
		else if (object.geometry?.type === 'multipolygon' && areaRole(document, object.id) && areasCurrent(document)) cells = areaCells(document, object.id) ?? [];
		else return null;
		labels ??= featureLabels(d.mesh, terrain?.features ?? []);
		weights ??= d.mesh.cells.map(outer => worldAtlas(document) ? worldAreaKm2(recipe.extent, [{ outer, holes: [] }]) : Math.abs(signedArea(outer)) * recipe.extent.widthKm * recipe.extent.heightKm);
		let weight = 0, temperature = 0, moisture = 0, elevation = 0, mountain = 0, upland = 0, north = -90, south = 90;
		const cover = new Map<string, number>(), latitude = document.generator.v2?.inherited?.latitude;
		for (const i of cells) {
			if (d.mask[i]! <= 0) continue; const w = weights[i]!; weight += w;
			temperature += c.temperature[i]! * w; moisture += c.moisture[i]! * w; elevation += e.heights[i]! * w;
			const label = labels[i]!; if (label) cover.set(label, (cover.get(label) ?? 0) + w);
			if (['mountain', 'ice'].includes(REGION_V2_TERRAIN[label]?.family ?? '')) mountain += w; else if (e.heights[i]! >= .38) upland += w;
			const degrees = worldAtlas(document) ? worldLatitude(d.mesh.sites[i]![1]) : latitude ? latitude[0] + (latitude[1] - latitude[0]) * d.mesh.sites[i]![1] : undefined;
			if (degrees !== undefined) { north = Math.max(north, degrees); south = Math.min(south, degrees); }
		}
		if (!weight) return null; temperature /= weight; moisture /= weight; elevation /= weight;
		const warmth = temperature < .1 ? 'Polar' : temperature < .22 ? 'Arctic' : temperature < .36 ? 'Cold' : temperature < .66 ? 'Temperate' : 'Tropical';
		const supply = moisture < .19 ? 'arid' : moisture < .4 ? 'semi-arid' : moisture < .6 ? 'moderately moist' : moisture < .76 ? 'humid' : 'very humid';
		const biomes = [...cover].map(([kind, value]) => ({ kind, share: value / weight })).sort((a, b) => b.share - a.share || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
		return { areaKm2: weight, temperature, moisture, elevation, biomes, climate: `${warmth}, ${supply}`,
			relief: `${Math.round((1 - (mountain + upland) / weight) * 100)}% lowland, ${Math.round(upland / weight * 100)}% upland, ${Math.round(mountain / weight * 100)}% mountain/ice`,
			...(north >= south ? { latitude: [north, south] as [number, number] } : {}), stale: staleLayers(document).some(kind => ['boundary', 'elevation', 'climate', 'terrain', 'subdivisions'].includes(kind)) };
	} };
}
export function summaryBiomes(summary: GeographySummary): string {
	return summary.biomes.slice(0, 3).map(b => `${regionV2Label(b.kind)} ${Math.round(b.share * 100)}%`).join(', ') || 'Not generated';
}
/** Initial recipe defaults describe accepted geography. Coarse inherited fields remain
 * authoritative; this does not rewrite accepted simulation or an existing child's recipe. */
export function summaryPreferences(base: V2Recipe['preferences'], summary: GeographySummary, scale: V2Recipe['scale']): V2Recipe['preferences'] {
	const shares = (family: string) => summary.biomes.filter(b => REGION_V2_TERRAIN[b.kind]?.family === family).reduce((sum, b) => sum + b.share, 0);
	const biome = summary.temperature < .22 ? shares('forest') > .6 ? 'forest' : shares('forest') > .2 ? 'balanced' : 'tundra' : summary.moisture < .19 ? 'desert' : shares('forest') > .6 ? 'forest' : summary.biomes.filter(b => ['grassland', 'savanna', 'steppe'].includes(b.kind)).reduce((sum, b) => sum + b.share, 0) > .6 ? 'grassland' : 'balanced';
	const seaLevel = clamp(summary.temperature + summary.elevation * .38);
	const temperature = scale === 'continent' ? clamp(1 - (1 - seaLevel) * 78 / 70) : scale === 'world' ? base.temperature : seaLevel;
	return { ...base, temperature, moisture: clamp(summary.moisture), biome: scale === 'world' ? 'balanced' : biome };
}
