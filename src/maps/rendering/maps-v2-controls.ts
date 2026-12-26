import { inlandWaterUsed, LANDFORMS, type Landform, ROUTE_DENSITIES, routeDensity, DEFAULT_LOCATION_COUNTS, MAX_WORLD_RANGES, MAX_DIRECT_REGIONS, maxDivisions, divisionCount, MAX_LOCATIONS, RECIPE_LIMITS, recipeSize, REGION_DETAILS, WORLD_LAND, type V2Recipe as RegionRecipe } from '../landscape/maps-v2-recipe';
import { cityCapabilities, type CityCapabilityInput } from '../city/engine/maps-city-lab-profile';
import { landformLimit, type PlacementLimits } from '../landscape/maps-v2-patches';
import { applyStandaloneTerrain, standaloneTerrainRows } from '../landscape/maps-settlement-terrain';
import { card, informationIcon } from '../configuration/maps-configuration-modal';
import { coastDirectionUsed, preferenceReading, preferenceUnit, ridgeDirectionUsed, type PreferenceKey } from '../configuration/maps-configuration';

/** How the recipe controls report and listen. `update` receives a fresh copy of the draft after every edit; `redraw` is set
 * when the edit changes which controls exist (a count policy, a standalone ground choice), which only drawing again can show. */
export interface RecipeControlOptions {
	busy: boolean; update(recipe: RegionRecipe, redraw: boolean): void;
	listen(el: HTMLElement, type: 'input' | 'change', run: () => void): void;
	/** A linked child's extent is its parent area's ground. */ linked?: boolean;
	capabilityInput?: CityCapabilityInput; village?: boolean; /** An authored image-area boundary fixes the territory and its size. */ boundaryOnly?: boolean;
	/** The size of the map's own land, shown where a parent area or an authored boundary fixes it. */ land?: { widthKm: number; heightKm: number };
	/** What the child maps this map is generated around leave free. */ limits?: PlacementLimits | null;
}
export interface RecipeSectionView { id: 'general' | 'geography' | 'terrain' | 'counts'; label: string; icon: string; render(el: HTMLElement): void; }

/** The recipe's sections of the Map configuration dialog. All sections edit one draft; drafts never mutate accepted documents. */
export function recipeSections(recipe: RegionRecipe, options: RecipeControlOptions): RecipeSectionView[] {
	const { busy, linked = false, capabilityInput, village = false, boundaryOnly = false } = options, listen = (el: HTMLElement, type: 'input' | 'change', run: () => void) => options.listen(el, type, run), held = options.limits, least = linked || boundaryOnly ? undefined : held?.minimum;
	const draft = structuredClone(recipe), limits = RECIPE_LIMITS[recipe.scale], country = recipe.scale === 'country', continent = recipe.scale === 'continent', world = recipe.scale === 'world', city = recipe.scale === 'city'; draft.locations = { ...DEFAULT_LOCATION_COUNTS, ...draft.locations };
	// A Region's, a Country's or a Continent's Width and Height are its own; the frame around it is derived when its boundary is generated.
	// A linked child's extent is the ground its parent area covers and is never given a size of its own.
	const sized = (r: RegionRecipe) => r.scale === 'world' || r.scale === 'city' || (linked || boundaryOnly) && !r.size ? r.extent : r.size ??= { ...r.extent };
	const fixedExtent = linked || boundaryOnly, asked = fixedExtent && options.land ? options.land : sized(draft);
	const capability = city ? cityCapabilities(capabilityInput ?? {}) : null;
	// A standalone settlement (Step 7A) owns its ground: its compact terrain choices stand in for the shared landform and water rows.
	const standalone = draft.scale === 'city' && !linked && !!draft.local;
	let status: HTMLElement | null = null;
	const refreshCapability = () => { if (status) status.setText(cityCapabilities({ ...capabilityInput, extent: draft.extent, lakes: draft.constraints.lakes.max, ...(!linked ? { landform: draft.constraints.landform } : {}), ...(standalone ? { standalone: true } : {}) }).issues.join(' ')); };
	/** Rules out a landform again when the size changes: a larger map has room for more. */
	let refreshLandforms = () => {};
	const changed = (redraw = false) => { refreshCapability(); refreshLandforms(); options.update(structuredClone(draft), redraw); };
	const row = (parent: HTMLElement, label: string, help?: string) => {
		const line = parent.createDiv('saga-maps-config-row'), name = line.createDiv('saga-maps-config-label'); name.createSpan({ text: label.replace(/ \(required\)$/u, '') });
		if (help) informationIcon(name, label.replace(/ \(required\)$/u, ''), help, line);
		return line.createDiv('saga-maps-config-control');
	};
	const numberInput = (parent: HTMLElement, label: string, value: number, min: number, max: number, step: number, set: (next: RegionRecipe, value: number) => void, fixed = false) => {
		const input = parent.createEl('input', { type: 'number', value: String(value), attr: { min: String(min), max: String(max), step: String(step), 'aria-label': label, 'data-maps-focus': `v2:${label}` } }); input.disabled = busy || fixed;
		if (fixed) input.title = boundaryOnly ? 'Fixed by the authored area boundary' : 'Fixed by the parent area this map is linked to';
		listen(input, 'input', () => { set(draft, input.value === '' ? NaN : Number(input.value)); changed(); });
		return input;
	};
	const numeric = (parent: HTMLElement, label: string, value: number, min: number, max: number, step: number, set: (next: RegionRecipe, value: number) => void, fixed = false, help?: string) => numberInput(row(parent, label, help), label, value, min, max, step, set, fixed);
	const countSlider: typeof numeric = (parent, label, value, min, max, step, set, fixed = false, help) => {
		const control = row(parent, label, help); control.addClass('saga-maps-count-slider');
		const input = control.createEl('input', { type: 'range', value: String(value), attr: { min: String(min), max: String(max), step: String(step), 'aria-label': label, 'data-maps-focus': `v2:${label}` } });
		input.disabled = busy || fixed;
		const output = control.createEl('output', { text: String(value) });
		listen(input, 'input', () => { const v = Number(input.value); output.setText(String(v)); set(draft, v); changed(); });
		return input;
	};
	/** A count whose range is too wide for a slider to reach every value: the slider beside a box that takes the exact number. */
	const exactCount: typeof numeric = (parent, label, value, min, max, step, set, fixed = false, help) => {
		const slider = countSlider(parent, label, value, min, max, step, set, fixed, help), control = slider.parentElement!;
		control.querySelector('output')?.remove();
		const exact = control.createEl('input', { type: 'number', cls: 'saga-maps-count-exact', value: String(value), attr: { min: String(min), max: String(max), step: String(step), 'aria-label': `${label}, exact number`, 'data-maps-focus': `v2:${label}:exact` } });
		exact.disabled = slider.disabled;
		listen(slider, 'input', () => { exact.value = slider.value; });
		// An empty or partial entry is the draft's until it is applied, as in every other number field; validation refuses what is out of range.
		listen(exact, 'input', () => { const v = exact.value === '' ? NaN : Number(exact.value); if (Number.isFinite(v)) slider.value = String(v); set(draft, v); changed(); });
		return slider;
	};
	const landformIssue = (form: string) => capability?.optionIssue('landform', form) || (boundaryOnly && (form === 'peninsula' || form === 'archipelago') ? 'A drawn outline is this map’s territory already.' : null) || landformLimit(held, form as Landform, draft);
	const optionName = (value: string, issue: string | null) => value.charAt(0).toUpperCase() + value.slice(1).replace(/-/gu, ' ') + (issue ? ' (unavailable)' : '');
	const choice = (parent: HTMLElement, label: string, value: string, choices: readonly string[], set: (next: RegionRecipe, value: string) => void, help?: string, redraw = false, host?: HTMLElement) => {
		const select = (host ?? row(parent, label, help)).createEl('select', { cls: 'dropdown', attr: { 'aria-label': label, 'data-maps-focus': `v2:${label}` } });
		for (const v of choices) {
			const issue = label === 'Landform (required)' ? landformIssue(v) : label.startsWith('Lakes ') ? capability?.optionIssue('lakes', Number(v)) ?? null : null;
			const option = select.createEl('option', { value: v, text: optionName(v, issue) }); if (issue) { option.disabled = true; option.title = issue; } }
		select.value = value; select.disabled = busy;
		listen(select, 'change', () => { set(draft, select.value); changed(redraw); });
		return select;
	};
	/** A minimum and maximum on one row. */
	const countRange = (parent: HTMLElement, label: string, key: 'mountainRanges' | 'rivers' | 'lakes', max: number, help?: string) => {
		const control = row(parent, label, help); control.addClass('saga-maps-config-range');
		if (city && key === 'lakes') for (const bound of ['min', 'max'] as const) { choice(parent, `${label} ${bound}`, String(draft.constraints[key][bound]), [...new Set(['0', String(draft.constraints[key][bound])])], (r, v) => { r.constraints[key][bound] = Number(v); }, undefined, false, control); if (bound === 'min') control.createSpan({ cls: 'saga-maps-config-dash', text: '–' }); }
		else {
			control.addClass('saga-maps-dual-range');
			const track = control.createDiv('saga-maps-dual-track'), inputs: Partial<Record<'min' | 'max', HTMLInputElement>> = {};
			const output = control.createEl('output');
			const update = () => {
				const range = draft.constraints[key]; output.setText(`${range.min} – ${range.max}`);
				track.style.setProperty('--range-start', `${range.min / max * 100}%`); track.style.setProperty('--range-end', `${range.max / max * 100}%`);
				inputs.min?.setAttribute('aria-valuemax', String(range.max)); inputs.max?.setAttribute('aria-valuemin', String(range.min));
			};
			for (const bound of ['min', 'max'] as const) {
				const input = track.createEl('input', { type: 'range', value: String(draft.constraints[key][bound]), attr: { min: '0', max: String(max), step: '1', 'aria-label': `${label} ${bound}`, 'data-maps-focus': `v2:${label} ${bound}` } });
				inputs[bound] = input; input.disabled = busy;
				listen(input, 'input', () => { const range = draft.constraints[key], v = Number(input.value); range[bound] = bound === 'min' ? Math.min(v, range.max) : Math.max(v, range.min); input.value = String(range[bound]); update(); changed(); });
				if (key === 'mountainRanges') listen(input, 'change', () => changed(true));
			}
			update();
		}
	};
	/** A slider for quick choice, what its value means in words, and the value itself in a unit a reader knows: a percentage of the
	 * preference's range, degrees for a direction, or a Continent's middle latitude for its temperature. All three follow either
	 * control; the recipe stores the value as it always did. */
	const slider = (parent: HTMLElement, label: string, key: Exclude<PreferenceKey, 'biome'>, help?: string) => {
		const unit = preferenceUnit(key, recipe.scale), max = key === 'ridgeDirection' ? 180 : key === 'coastDirection' ? 355 : 1, step = unit.kind === 'degrees' ? 5 : key === 'mountainCoverage' ? .01 : .05;
		const value = draft.preferences[key], shown = (v: number) => String(unit.show(v));
		const control = row(parent, label, help); control.addClass('saga-maps-config-slider');
		const range = control.createEl('input', { type: 'range', value: String(value), attr: { min: '0', max: String(max), step: String(step), 'aria-label': `${label} slider`, 'data-maps-focus': `v2:${label}:slider` } }); range.disabled = busy;
		const reading = control.createSpan({ cls: 'saga-maps-config-reading', text: preferenceReading(key, value, recipe.scale), attr: { 'aria-live': 'polite' } });
		const exact = control.createEl('input', { type: 'number', value: shown(value), attr: { min: String(unit.min), max: String(unit.max), step: String(unit.step), 'aria-label': `${label} (${unit.name})`, 'data-maps-focus': `v2:${label}` } }); exact.disabled = busy;
		control.createSpan({ cls: 'saga-maps-config-unit', text: unit.suffix });
		const set = (v: number) => { draft.preferences[key] = v; reading.setText(Number.isFinite(v) ? preferenceReading(key, v, recipe.scale) : ''); changed(); };
		listen(range, 'input', () => { exact.value = shown(Number(range.value)); set(Number(range.value)); });
		listen(exact, 'input', () => { const v = exact.value === '' ? NaN : unit.read(Number(exact.value)); if (Number.isFinite(v)) range.value = String(v); set(v); });
	};
	const general = (el: HTMLElement) => {
		const body = card(el, { title: 'Map size & environment', icon: 'settings', description: city ? 'The frame, its detail and the ground it holds.' : `Set the ${recipe.scale}’s size, detail, landform and dominant biome.`, help: scaleNote() });
		if (city) { status = body.createDiv({ cls: 'saga-maps-config-issue', attr: { role: 'status' } }); refreshCapability(); }
		// A World is a globe on a 2:1 atlas: its one size is its circumference, and the meridian from pole to pole is half of it.
		if (world) numeric(body, 'Circumference (km)', asked.widthKm, Math.max(limits.minKm * 2, least?.widthKm ?? 0), limits.maxKm, 500, (r, v) => { r.extent = { widthKm: v, heightKm: v / 2 }; }, false, `The World’s length round its equator. The atlas is twice as wide as it is high, from pole to pole.${least ? ` ${least.width}` : ''}`);
		else {
			numeric(body, 'Width (km)', asked.widthKm, Math.max(limits.minKm, least?.widthKm ?? 0), city ? Math.min(limits.maxKm, asked.heightKm * 4, Math.floor(capability!.maxCells / Math.ceil(asked.heightKm * 100)) / 100) : limits.maxKm, city ? .1 : 10, (r, v) => { sized(r).widthKm = v; }, fixedExtent, least?.width);
			numeric(body, 'Height (km)', asked.heightKm, Math.max(limits.minKm, least?.heightKm ?? 0), city ? Math.min(limits.maxKm, asked.widthKm * 4, Math.floor(capability!.maxCells / Math.ceil(asked.widthKm * 100)) / 100) : limits.maxKm, city ? .1 : 10, (r, v) => { sized(r).heightKm = v; }, fixedExtent, least?.height);
		}
		choice(body, 'Detail', recipe.detail, REGION_DETAILS, (r, v) => { r.detail = v as RegionRecipe['detail']; }, 'How fine the hidden mesh is: Draft about 1,500 cells up to Ultra about 20,000. Finer detail takes longer to generate and draw.');
		// A Continent is always bounded by its coast, and a World's land by its ocean, so neither has a landform to choose.
		// A linked City's coast is its Region's; a detached one chooses how its own ground lies.
		// The landform decides whether Coast direction applies, so a change redraws the sections.
		if ((boundaryOnly || !continent) && !world && !(city && linked) && !standalone) { const select = choice(body, 'Landform (required)', recipe.constraints.landform, city || continent ? ['landlocked', 'coastal', 'island', 'unconstrained'] : LANDFORMS, (r, v) => { r.constraints.landform = v as RegionRecipe['constraints']['landform']; },
			[country && !boundaryOnly ? 'How the Country’s border lies: landlocked cuts continuous terrain, coastal lets part of the border be coast, island makes the coast the border.' : 'Whether the map’s ground reaches a sea: inland, along a coast, as an island, or as the seed decides.', ...(city || continent || boundaryOnly ? [] : ['A peninsula has the sea on three sides, and an archipelago is several islands without a mainland.']), ...LANDFORMS.flatMap(form => landformLimit(held, form, draft) ?? [])].join(' '), true);
			refreshLandforms = () => { for (const option of Array.from(select.children) as HTMLOptionElement[]) { const issue = landformIssue(option.value); option.disabled = !!issue; option.title = issue ?? ''; option.setText(optionName(option.value, issue)); } }; }
		// The biome sets the region's character, so it sits beside the landform instead of among the fine-tuning sliders.
		if (!standalone) choice(body, 'Biome', recipe.preferences.biome, ['balanced', 'grassland', 'forest', 'desert', 'tundra'], (r, v) => { r.preferences.biome = v as RegionRecipe['preferences']['biome']; }, 'The dominant cover. The climate preferences shape the result within it.');
		if (draft.scale === 'world') numeric(body, 'Land share', draft.land, WORLD_LAND.min, WORLD_LAND.max, .01, (r, v) => { if (r.scale === 'world') r.land = v; }, false, 'How much of the globe’s true area is land.');
		// A linked City's frame was sized with or without its countryside and is fixed by the link; a detached one may say which its frame holds.
		if (draft.scale === 'city' && !linked && !village) choice(body, 'Surroundings', draft.surroundings ? 'included' : 'left out', ['included', 'left out'], (r, v) => { if (r.scale === 'city') r.surroundings = v === 'included'; }, 'Whether the frame holds the countryside around the built-up ground.');
	};
	const geography = (el: HTMLElement) => {
		if (standalone) {
			const body = card(el, { title: 'Ground', icon: 'mountain', description: 'The settlement’s own landform, relief, cover and water.', help: 'This settlement owns its ground and links to no Region. Regenerating its ground founds it again where that ground is dry: beside its river where it has one.' });
			// Choices are coupled (a coast takes the sea's side, not a bearing), so the section is drawn again after each one.
			for (const terrain of standaloneTerrainRows(draft)) {
				const select = row(body, terrain.label, terrain.help).createEl('select', { cls: 'dropdown', attr: { 'aria-label': terrain.label, 'data-maps-focus': `v2:terrain:${terrain.key}` } });
				for (const option of terrain.options) select.createEl('option', { value: option.value, text: option.label });
				select.value = terrain.value; select.disabled = busy;
				listen(select, 'change', () => { Object.assign(draft, applyStandaloneTerrain(draft, terrain.key, select.value)); changed(true); });
			}
			return;
		}
		const body = card(el, { title: 'Feature ranges', icon: 'mountain', description: city ? 'Water this map adds to the ground it was given.' : 'The allowed number of major natural features.',
			help: city ? 'Rivers adds minor drainage streams; it never creates a principal river. Added lakes are unavailable on a linked City.' : linked ? 'This map is linked to an area of its parent map: its coast, relief, ranges, rivers and lakes come from the parent, and these ranges apply only to what this map adds.' : 'Generation keeps within these counts. An influence drawing can claim some of them.' });
		if (!city) countRange(body, 'Mountain ranges', 'mountainRanges', world ? MAX_WORLD_RANGES : 6);
		countRange(body, 'Rivers', 'rivers', 24); countRange(body, 'Lakes', 'lakes', 12);
		if (inlandWaterUsed(draft, linked)) choice(body, 'Inland water', draft.constraints.inlandWater === 'sea' ? 'inland sea' : draft.constraints.inlandWater === 'lake' ? 'large lake' : 'none', ['none', 'inland sea', 'large lake'], (r, v) => { if (v === 'none') delete r.constraints.inlandWater; else r.constraints.inlandWater = v === 'inland sea' ? 'sea' : 'lake'; },
			`One large water inside the ${recipe.scale}, apart from the lakes counted above. Rivers end in an inland sea. A large lake has a river that leaves it.`);
		// How a World's or a Continent's land is divided is its geography, not a count of places on it.
		if (world || continent) {
			const parts = card(el, { title: 'Divisions', icon: 'layout-grid', description: world ? 'The Continents the World’s land is divided among.' : 'The Countries and direct Regions the Continent’s land is divided among.',
				help: `${world ? 'A World’s land is divided completely among Continents, which need not be single landmasses; the ocean belongs to none. Generate continents applies the count on its own.' : 'A Continent’s land is divided completely among Countries and direct Regions. Generate countries applies these counts on their own.'} Very large areas are divided further when needed to fit their child maps.` });
			divisions(parts);
		}
	};
	/** The division count, with a Continent's Size-aware/Fixed policy and its direct Regions. */
	const divisions = (body: HTMLElement) => {
		if (country || continent) choice(body, 'Division counts', draft.divisions === undefined ? 'size-aware' : 'fixed', ['size-aware', 'fixed'], (r, v) => {
			if (v === 'size-aware') delete r.divisions;
			else { const size = recipeSize(r) ?? r.extent; r.divisions = divisionCount(r, size.widthKm * size.heightKm) - (r.scale === 'continent' ? r.regions : 0); }
		}, country ? 'Size-aware: about one Region per 42,500 km² of owned land, as many as the land holds at this Detail. Fixed sets a count.' : 'Size-aware: about one Country per 240,000 km² of land, including direct Regions. Fixed sets a count.', true);
		if ((!country && !continent) || draft.divisions !== undefined) (world ? countSlider : exactCount)(body, world ? 'Continents' : continent ? 'Countries' : country ? 'Regions' : 'Divisions', draft.divisions ?? 0, limits.minDivisions, maxDivisions(draft.scale), 1, (r, v) => { r.divisions = v; }, false, country || draft.scale === 'region' ? 'Each division takes at least two cells of the hidden mesh, so finer Detail holds more. Generation refuses a count the land cannot hold instead of making fewer.' : undefined);
		// A Continent also holds Regions directly, with no Country between: land that belongs to no Country.
		if (draft.scale === 'continent') countSlider(body, 'Direct regions', draft.regions, 0, MAX_DIRECT_REGIONS, 1, (r, v) => { if (r.scale === 'continent') r.regions = v; }, false, 'Regions that belong to the Continent itself and to no Country: a wilderness, a no-man’s-land.');
	};
	const terrain = (el: HTMLElement) => {
		const relief = card(el, { title: 'Relief', icon: 'mountain-snow', description: 'Overall terrain shape and mountain distribution.' });
		slider(relief, 'Ruggedness', 'ruggedness', 'How sharply the ground rises and falls, from smooth plains to very rugged country.');
		slider(relief, 'Mountain coverage', 'mountainCoverage', 'How much of the land rises into mountains.');
		// Only shown where the map lays ranges of its own: a World's and a Continent's relief is structural, and a linked map's ranges are its parent's.
		if (ridgeDirectionUsed(draft, linked)) slider(relief, 'Ridge direction', 'ridgeDirection', 'Which way mountain ranges run across the map. Ranges along a coast follow the coast instead.');
		const water = card(el, { title: 'Water', icon: 'waves', description: 'The amount and prominence of water features.' });
		slider(water, 'Wetness', 'wetness', 'How much rain falls: wetter ground holds more lakes and feeds more rivers; drier ground leaves basins that end inland.');
		slider(water, 'River prominence', 'riverProminence', 'How readily streams become rivers: more prominent rivers start smaller and run longer.');
		// Only shown where the map places its own coast along one side: a coastal (or undecided) Region or Country.
		if (coastDirectionUsed(draft, linked)) slider(water, 'Coast direction', 'coastDirection', draft.constraints.landform === 'peninsula' ? 'Which way the peninsula points; its other land lies opposite.' : 'Which side of the map the sea lies on; the land lies opposite.');
		const cover = card(el, { title: 'Climate & cover', icon: 'trees', description: 'The overall climate and natural cover.', help: world ? 'Temperature warms or cools the whole globe.' : continent ? 'Temperature sets the latitude of the Continent’s middle; its height in kilometres decides how many climate belts it spans.' : undefined });
		slider(cover, 'Temperature', 'temperature', continent ? 'Where the Continent lies between the equator and the poles: warmer places its middle nearer the equator.' : 'How warm the climate is, within the dominant biome.');
		slider(cover, 'Moisture', 'moisture', 'How humid the climate is, within the dominant biome.');
		slider(cover, 'Forest density', 'forest', 'How much of the ground the climate allows to be wooded is forest.');
	};
	const counts = (el: HTMLElement) => {
		const body = card(el, { title: world || continent ? 'Locations' : `${country ? 'Country' : 'Region'} systems`, icon: 'layers', description: world || continent ? 'How many named places are generated.' : 'How locations, divisions and routes are determined.',
			help: world || continent ? `Applied by whole-${recipe.scale} generation after review, and by Generate locations on its own.` : `Applied by whole-${recipe.scale} generation after review; the location counts are also applied by Generate locations, the route density by Generate routes, and the ${country ? 'Region count by Generate regions' : 'division count by Generate divisions'}.` });
		// Location counts/policy to apply on suitable ground; Generate locations applies these controls on their own.
		if (draft.scale === 'region' || country) choice(body, 'Settlement counts', draft.settlementCounts ? 'size-aware' : 'fixed', ['size-aware', 'fixed'], (r, v) => { if (v === 'size-aware') r.settlementCounts = 'size-aware'; else delete r.settlementCounts; },
			country ? 'Size-aware: cities represent about 50–75% of each Region’s local city potential, with a few major villages and about three natural features and 1.5 sites per city. Fixed sets the counts.' : 'Size-aware: small Regions can have no city; larger Regions support more. Villages grow from about 15 with one city to 40 with ten; natural features and sites each target four per city. Fixed sets the counts.', true);
		if (!draft.settlementCounts) for (const [key, label] of [['cities', 'Cities'], ['villages', 'Villages'], ['naturalFeatures', 'Natural features'], ['sites', 'Sites']] as const)
			countSlider(body, label, draft.locations[key], country && key === 'cities' ? 1 : 0, MAX_LOCATIONS, 1, (r, v) => { r.locations[key] = v; }, false, key === 'cities' && continent ? 'Every Country receives at least one city; larger Countries can receive more. The city count is an overall minimum.' : undefined);
		// A Region's divisions and a Country's Regions are counted here; on a Country its land is always divided among them.
		if (!world && !continent) divisions(body);
		// Automatic routes are a separate layer. None retains protected geometry and explicit pair policy.
		if (draft.scale === 'region' || country) choice(body, 'Routes', routeDensity(draft), ROUTE_DENSITIES, (r, v) => { if (r.scale === 'region' || r.scale === 'country') r.routes = v as (typeof ROUTE_DENSITIES)[number]; }, 'How much of an automatic route network is generated. None keeps protected and authored routes.');
	};
	function scaleNote(): string | undefined {
		if (boundaryOnly) return 'This map keeps the exact authored boundary and calibrated size from its image-map area. Terrain and climate are generated here; no parent geography is inherited. Landform chooses local landlocked, coastal or island geography within that territory.';
		if (linked && !city) return 'This map is linked to an area of its parent map. Its extent, footprint, coast, relief, ranges, rivers and lakes come from the parent.';
		if (draft.scale === 'region') return 'Width and Height are the Region’s own, coast to coast or border to border; the map frame around it is larger and follows from them. With an influence drawing the paint comes first, so one of the two can come out smaller.';
		if (country) return 'Width and Height are the Country’s own, coast to coast or border to border; the map frame around it is larger and follows from them. A larger Country keeps only larger rivers, terrain masses and places. About half the natural features become named areas.';
		if (continent) return 'Width and Height are the Continent’s own land, coast to coast; the map frame of ocean around it is larger and follows from them. Its land is divided completely among Countries and direct Regions. Only the great rivers, broad terrain masses and major places are kept.';
		if (world) return 'Distances are true north to south everywhere and east to west at the equator: towards the poles the atlas stretches the land, so use Measure for distances. Its land is divided completely among Continents; the ocean belongs to none. Only the greatest rivers, ranges and named features are kept, and no towns.';
		if (standalone) return 'Width and Height size this settlement’s own frame.';
		if (city && village) return 'A Village map uses its accepted frame and six physical layers. An independent Village uses Width and Height here and regenerates local ground; it has no inherited Region roads or context.';
		if (city) return `A City map shows the ground around one settlement at the same physical scale. Capacity: 500,000 cells at 10 m (about 50 km²), aspect at most 4:1. Its frame was sized from the City’s population when the map was created, ${draft.scale === 'city' && !draft.surroundings ? 'for the City alone' : 'with the countryside around it'}; later population changes never resize it.`;
		return undefined;
	}
	const sections: RecipeSectionView[] = [{ id: 'general', label: 'General', icon: 'settings', render: general }, { id: 'geography', label: 'Geography', icon: 'mountain', render: geography }, { id: 'terrain', label: 'Terrain & climate', icon: 'wind', render: terrain }];
	// A City map places no Locations of its own and has no divisions or routes.
	if (!city) sections.push({ id: 'counts', label: 'Counts & routes', icon: 'layers', render: counts });
	return sections;
}
/** Every recipe section drawn into one element, in order: the compact form outside the dialog. */
export function regionRecipeControls(parent: HTMLElement, recipe: RegionRecipe, busy: boolean, update: (recipe: RegionRecipe) => void,
	listen: (el: HTMLElement, type: 'input' | 'change', run: () => void) => void, linked = false, capabilityInput?: CityCapabilityInput, village = false, boundaryOnly = false): void {
	for (const section of recipeSections(recipe, { busy, update: next => update(next), listen, linked, ...(capabilityInput ? { capabilityInput } : {}), village, boundaryOnly })) section.render(parent);
}
