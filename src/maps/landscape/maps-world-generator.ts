import { WORLD_LAYER_KINDS, validateWorldSettings, type MapDocument, type MapFeature } from '../maps-model';
import type { GenerationOptions } from './maps-generator';
import { planRegeneration, type RegenerationPlan } from '../generation/maps-regeneration';
import { LargeScaleWork, clamp } from './maps-large-scale';
import { cellPoint, random } from '../maps-primitives';
import { cellsPolygon, connectedCells } from '../maps-topology';

/** Rectangular equirectangular-like atlas: Y is latitude, X never wraps. Child coordinates remain independent. */
export async function generateWorld(input: MapDocument, requested: 'world' | RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	if (input.scale !== 'world' || input.generator.id !== 'saga-world') throw new Error('World generation requires the World scale and generator.');
	const plan = requested === 'world' ? planRegeneration(input, { requested: WORLD_LAYER_KINDS }) : requested;
	validateWorldSettings(plan.settings); const settings = plan.settings, work = new LargeScaleWork(input, plan, options), cells = work.cells;
	await work.checkpoint(); let domain: number[] = [];
	if (work.includes('boundary')) {
		work.progress('boundary');
		// Partition atlas slots before shaping land. One ocean-cell gutter prevents seam ambiguity and touching landmasses.
		const columns = Math.ceil(Math.sqrt(settings.continents * 2)), rows = Math.ceil(settings.continents / columns), rng = random(`${work.base}:land:${settings.landCoverage}:${settings.continents}`);
		for (let continent = 0; continent < settings.continents; continent++) {
			const column = continent % columns, row = Math.floor(continent / columns);
			const minX = Math.floor(column * cells / columns) + 1, maxX = Math.floor((column + 1) * cells / columns) - 1;
			const minY = Math.floor(row * cells / rows) + 1, maxY = Math.floor((row + 1) * cells / rows) - 1;
			if (maxX <= minX || maxY <= minY) throw new Error('World land constraints need review: increase grid cells or reduce Continent count to keep ocean gutters and valid land areas.');
			const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, factor = Math.sqrt(settings.landCoverage);
			const rx = Math.max(.65, (maxX - minX) * factor / 2), ry = Math.max(.65, (maxY - minY) * factor / 2), bend = (rng() - .5) * rx * .16;
			const land: number[] = [];
			for (let y = minY; y < maxY; y++) for (let x = minX; x < maxX; x++) {
				const dx = (x + .5 - cx - bend * Math.sin((y + .5 - cy) / ry * Math.PI)) / rx, dy = (y + .5 - cy) / ry;
				if (dx ** 2 + dy ** 2 < 1) land.push(y * cells + x);
			}
			if (!land.length) throw new Error('World land constraints need review: no representable land remains in an atlas slot. Increase grid cells or land extent.');
			cellsPolygon(land, cells); domain.push(...land); await work.checkpoint();
		}
		domain.sort((a, b) => a - b);
		const components = connectedCells(domain, cells);
		if (components.length !== settings.continents) throw new Error('World land constraints need review: separated landmass count changed.');
		work.replace('boundary', components.map((indices, i) => ({ id: `world-land-${i}`, kind: 'boundary', geometry: cellsPolygon(indices, cells) })));
	} else if (work.includes('elevation') || work.includes('subdivisions')) domain = await work.domain();
	if (work.includes('elevation')) {
		work.progress('elevation'); const land = new Set(domain), rng = random(`${work.base}:relief:${settings.ruggedness}`);
		const belts = Array.from({ length: settings.continents }, () => ({ x: rng(), y: rng(), angle: rng() * Math.PI })), features: MapFeature[] = [];
		for (let i = 0; i < cells * cells; i++) {
			const [x, y] = cellPoint(i, cells); let height = 0;
			if (land.has(i)) {
				height = .22;
				for (const belt of belts) {
					const across = (x - belt.x) * Math.cos(belt.angle) + (y - belt.y) * Math.sin(belt.angle);
					const along = (x - belt.x) * Math.sin(belt.angle) - (y - belt.y) * Math.cos(belt.angle);
					height += Math.exp(-(across ** 2) * 160 - along ** 2 * 15) * settings.ruggedness * .55;
				}
				height = clamp(height + Math.sin(x * 23 + y * 17) ** 2 * settings.ruggedness * .12);
			}
			// Ocean floor is explicitly zero outside the land samples; do not persist thousands of redundant cells.
			if (land.has(i)) features.push(work.feature(`elevation-${Math.floor(height * 5)}`, i, height)); if (i % 128 === 127) await work.checkpoint();
		}
		work.replace('elevation', features);
	}
	const heights = plan.regenerated.some(kind => ['water', 'rivers', 'climate', 'terrain'].includes(kind)) ? await work.heights() : new Map<number, number>();
	if (work.includes('water')) await work.water(heights, settings.waterLevel);
	if (work.includes('rivers')) await work.rivers(heights, settings.continents * 4);
	if (work.includes('climate')) await work.climate(heights, settings.moisture, y => 90 - y * 180);
	if (work.includes('terrain')) await work.terrain(heights);
	work.reset(); if (work.includes('subdivisions')) await work.subdivisions(domain, settings.continents);
	return work.finish();
}
