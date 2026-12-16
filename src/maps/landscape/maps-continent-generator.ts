import { CONTINENT_LAYER_KINDS, validateContinentSettings, type MapDocument, type MapFeature } from '../maps-model';
import type { GenerationOptions } from './maps-generator';
import { planRegeneration, type RegenerationPlan } from '../generation/maps-regeneration';
import { LargeScaleWork, clamp } from './maps-large-scale';
import { cellPoint, random } from '../maps-primitives';
import { cellsPolygon } from '../maps-topology';
import { countryRoutes } from './maps-country-generator';

/** Continent v1: coherent coast, long mountain belts and explicit latitude/moisture climate. */
export async function generateContinent(input: MapDocument, requested: 'continent' | RegenerationPlan, options: GenerationOptions): Promise<MapDocument> {
	if (input.scale !== 'continent' || input.generator.id !== 'saga-continent') throw new Error('Continent generation requires the Continent scale and generator.');
	const plan = requested === 'continent' ? planRegeneration(input, { requested: CONTINENT_LAYER_KINDS }) : requested;
	validateContinentSettings(plan.settings); const settings = plan.settings, work = new LargeScaleWork(input, plan, options), cells = work.cells;
	await work.checkpoint(); let domain: number[] = [];
	if (work.includes('boundary')) {
		work.progress('boundary'); const rng = random(work.base + ':coast'), rx = .37 + rng() * .07, ry = .38 + rng() * .06, bend = (rng() - .5) * .1;
		for (let i = 0; i < cells * cells; i++) {
			const [x, y] = cellPoint(i, cells), dx = (x - .5 - bend * Math.sin(y * Math.PI * 2)) / rx, dy = (y - .5) / ry;
			if (dx ** 2 + dy ** 2 < 1) domain.push(i);
			if (i % 128 === 127) await work.checkpoint();
		}
		work.replace('boundary', [{ id: 'continent-boundary', kind: 'boundary', geometry: cellsPolygon(domain, cells) }]);
	} else if (work.includes('elevation') || work.includes('subdivisions')) domain = await work.domain();
	if (work.includes('elevation')) {
		work.progress('elevation'); const rng = random(`${work.base}:mountains:${settings.ruggedness}`), angle = rng() * Math.PI, shift = (rng() - .5) * .25;
		const features: MapFeature[] = [];
		for (const [n, i] of domain.entries()) {
			const [x, y] = cellPoint(i, cells), belt = (x - .5) * Math.cos(angle) + (y - .5) * Math.sin(angle) - shift + Math.sin(y * 13) * .03;
			const height = clamp(.18 + Math.exp(-(belt ** 2) * 110) * (.3 + settings.ruggedness * .55) + Math.sin(x * 19 + y * 7) ** 2 * settings.ruggedness * .12);
			features.push(work.feature(`elevation-${Math.floor(height * 5)}`, i, height)); if (n % 128 === 127) await work.checkpoint();
		}
		work.replace('elevation', features);
	}
	const heights = plan.regenerated.some(kind => ['water', 'rivers', 'climate', 'terrain'].includes(kind)) ? await work.heights() : new Map<number, number>();
	if (work.includes('water')) await work.water(heights, settings.waterLevel);
	if (work.includes('rivers')) await work.rivers(heights, 30);
	if (work.includes('climate')) await work.climate(heights, settings.moisture, y => Math.max(-90, Math.min(90, settings.latitudeCenter + (.5 - y) * settings.latitudeSpan)));
	if (work.includes('terrain')) await work.terrain(heights);
	work.reset();
	if (work.includes('subdivisions')) await work.subdivisions(domain, settings.countries);
	if (work.includes('settlements')) await work.settlements(settings.settlements);
	if (work.includes('routes')) { work.progress('routes'); work.replace('routes', await countryRoutes(work.output, settings.routes, () => work.checkpoint())); }
	return work.finish();
}
