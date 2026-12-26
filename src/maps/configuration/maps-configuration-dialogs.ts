import { Setting, type App } from 'obsidian';
import { card, information, openConfiguration, type ConfigurationDialog, type ConfigurationSection } from './maps-configuration-modal';
import { landscapeStatistics, randomizeRecipe, recipeChanges, recipeEffects, seededRandom, type RecipeProtection, type RecipeSection } from './maps-configuration';
import { recipeSections, type RecipeControlOptions } from '../rendering/maps-v2-controls';
import { landformLimit, type PlacementLimits } from '../landscape/maps-v2-patches';
import { normalizeCityRecipe, normalizeRecipe, recipeSize, REGION_DETAILS, v2LayerKey, type CityRecipe, type GenerationV2, type V2Recipe } from '../landscape/maps-v2-recipe';
import { cityProfileChanged, cityProfileChanges, cityProfileEditor, cityProfileSections, cityProfileStatus, rerollCityProfile, type CityProfileRequest } from '../city/configuration/maps-city-profile-modal';
import { rerollVillage, villageChanges, villageDetailRow, villageEditor, villageFrame, villageSections, villageStatus, type VillageProfileRequest } from '../village/maps-village-profile-modal';
import { cityCapabilities, type CityCapabilityInput } from '../city/engine/maps-city-lab-profile';
import { acceptSettlement, type CityProfileDraft } from '../city/maps-city-profile';
import type { MapDocument, MapLayerKind } from '../maps-model';
import type { VillageRecord } from '../village/maps-village';
import type { StandaloneConfiguration, StandaloneConfigurationRequest } from '../locations/maps-lore';
import type { StandaloneTerrainReview } from '../landscape/maps-settlement-terrain';

/** A recipe draft held by a dialog's caller. */
export interface RecipeState { recipe(): V2Recipe; set(recipe: V2Recipe): void; }
/** A fresh seed for one randomization: the values it draws are what is stored, so nothing random survives acceptance. */
export const freshSeed = (): number => Math.floor(Math.random() * 2 ** 32);
/** The recipe's sections for the Map configuration dialog, each with its own draft-only randomization within valid ranges. */
export function recipeConfigurationSections(state: RecipeState, options: Omit<RecipeControlOptions, 'update' | 'listen' | 'busy'> & { busy?: boolean }, dialog: () => ConfigurationDialog | null): ConfigurationSection[] {
	const protection: RecipeProtection = { linked: !!options.linked, boundaryOnly: !!options.boundaryOnly, limits: options.limits ?? null };
	return recipeSections(state.recipe(), { ...options, busy: !!options.busy, update: (recipe, redraw) => { state.set(recipe); if (redraw) dialog()?.refresh(); }, listen: (el, type, run) => el.addEventListener(type, run) })
		.map(view => ({ id: view.id, label: view.label, icon: view.icon, render: el => view.render(el), randomize: () => state.set(randomizeRecipe(state.recipe(), [view.id], protection, seededRandom(freshSeed()))) }));
}
/** Randomize every recipe section the dialog shows at once. */
export function randomizeAllRecipe(state: RecipeState, sections: readonly RecipeSection[], protection: RecipeProtection): void { state.set(randomizeRecipe(state.recipe(), sections, protection, seededRandom(freshSeed()))); }
/** Why a recipe draft cannot be used as it stands, in the recipe's own words; empty when it can. */
export function recipeIssue(recipe: V2Recipe): string { try { normalizeRecipe(recipe); return ''; } catch (error) { return error instanceof Error ? error.message : 'This recipe is not valid.'; } }
export function statisticsList(el: HTMLElement, title: string, rows: readonly (readonly [string, string])[]): void {
	const box = el.createDiv('saga-maps-city-statistics'), group = box.createDiv('saga-maps-city-statistics-group'); group.createEl('h5', { text: title });
	const list = group.createEl('dl'); for (const [name, value] of rows) { list.createEl('dt', { text: name }); list.createEl('dd', { text: value }); }
}

/** The recipe of a map about to be generated from an image map or an import: the whole recipe with its derived statistics,
 * reviewed before use. The image or import stays untouched; returning a recipe writes nothing. */
export function reviewImageMapGeneration(app: App, initial: V2Recipe, title = 'Generate map instead'): Promise<V2Recipe | null> {
	return new Promise(resolve => {
		let draft = structuredClone(initial), result: V2Recipe | null = null, dialog: ConfigurationDialog | null = null;
		const state: RecipeState = { recipe: () => draft, set: recipe => { draft = recipe; } }, kind = initial.scale.charAt(0).toUpperCase() + initial.scale.slice(1);
		const sections = () => [...recipeConfigurationSections(state, {}, () => dialog), { id: 'statistics', label: 'Statistics', icon: 'bar-chart-2', lazy: true, render: (el: HTMLElement) => statisticsList(el, 'This recipe', landscapeStatistics(draft)) }];
		dialog = openConfiguration(app, { title, kind, sections,
			randomizeAll: () => randomizeAllRecipe(state, ['general', 'geography', 'terrain', 'counts'], { linked: false, boundaryOnly: false }),
			review: () => ({ changes: recipeChanges(initial, draft), effects: [`${title} generates every layer of this ${initial.scale} map from this recipe, after the usual review of what is replaced and kept.`], issues: [recipeIssue(draft)].filter(Boolean) }),
			actions: () => [{ label: 'Use recipe', cta: true, ...(recipeIssue(draft) ? { disabled: recipeIssue(draft) } : {}), run: () => { result = normalizeRecipe(draft); dialog?.close(); } }],
			onClose: () => resolve(result) });
	});
}

/** One review of a standalone City or Village (Step 7A): its profile or parameters and its own ground together, with the frame
 * they give and anything that refuses it. Nothing is created or saved until Generate; Cancel abandons the whole creation. */
export function configureStandaloneSettlement(app: App, request: StandaloneConfigurationRequest, options: { importImage?: (anchor?: HTMLElement, stillOpen?: () => boolean) => Promise<boolean>; useAtlas?: () => void } = {}): Promise<StandaloneConfiguration | null> {
	return new Promise(resolve => {
		let recipe = structuredClone(request.recipe), result: StandaloneConfiguration | null = null, dialog: ConfigurationDialog | null = null, importing = false;
		const refresh = (focus?: string) => dialog?.refresh(focus);
		const cityRequest: CityProfileRequest | null = request.city ? { title: request.title, creation: true, draft: request.city.draft, accepted: null, environment: request.city.environment,
			review: { state: 'none', population: request.city.settlement.statistics.population, explicit: request.city.lorePopulation !== undefined, reasons: [] },
			// Its water is chosen in Geography, where a Waterfront pattern is checked against it.
			capabilities: draft => cityCapabilities({ profile: draft.profile, standalone: true }), ...(request.city.lorePopulation === undefined ? {} : { lorePopulation: request.city.lorePopulation }) } : null;
		const city = cityRequest ? cityProfileEditor(cityRequest, refresh) : null, village = request.village ? villageEditor(request.village, refresh) : null;
		const suggested = { city: city?.draft(), village: village?.draft() };
		const choice = () => ({ ...(city ? { draft: city.draft() } : {}), ...(village ? { record: village.draft() } : {}) });
		const state: RecipeState = { recipe: () => recipe, set: next => { recipe = next as CityRecipe; } };
		const assessed = () => { const issue = recipeIssue(recipe); return issue ? { frameKm: [0, 0] as const, issue } : request.assess(recipe, choice()); };
		const blocked = () => importing || !!assessed().issue;
		const general: ConfigurationSection = { id: 'general', label: 'General', icon: 'settings', render: el => {
			const body = card(el, { title: 'Frame', icon: 'frame', description: `The ${request.kind}’s own ground, sized for its ${request.kind === 'City' ? 'profile' : 'parameters'}.`, help: 'This map is generated on its own ground and links to no Region. Placing it on a Region or Country map later opens this map from there; it never matches or changes their terrain.' });
			const { frameKm, issue } = assessed(), size = new Setting(body).setName('Frame');
			information(size, 'Frame', 'The frame follows population and the settlement’s parameters. Generation founds the settlement on its own dry ground: beside its river where it has one.');
			size.controlEl.createSpan({ text: issue ? 'Unavailable' : `${frameKm.map(km => km.toLocaleString()).join(' × ')} km` });
			if (request.kind === 'City') { const frame = new Setting(body).setName('Surroundings'); information(frame, 'Surroundings', 'Include the countryside around the City, or frame the built-up ground alone.');
				frame.addDropdown(dropdown => { dropdown.addOption('included', 'With its countryside').addOption('left out', 'City alone').setValue(recipe.surroundings ? 'included' : 'left out')
					.onChange(value => { recipe = normalizeCityRecipe({ ...recipe, surroundings: value === 'included' }); refresh('data-terrain-focus=surroundings'); }); dropdown.selectEl.setAttribute('data-terrain-focus', 'surroundings'); dropdown.selectEl.setAttribute('aria-label', 'Surroundings'); }); }
			const detail = new Setting(body).setName('Detail'); information(detail, 'Detail', 'How fine the hidden mesh is. Finer detail takes longer to generate and draw.');
			detail.addDropdown(dropdown => { for (const value of REGION_DETAILS) dropdown.addOption(value, value.charAt(0).toUpperCase() + value.slice(1)); dropdown.setValue(recipe.detail).onChange(value => { recipe = normalizeCityRecipe({ ...recipe, detail: value as CityRecipe['detail'] }); refresh('data-terrain-focus=detail'); }); dropdown.selectEl.setAttribute('data-terrain-focus', 'detail'); dropdown.selectEl.setAttribute('aria-label', 'Detail'); });
		} };
		const recipeViews = () => recipeConfigurationSections(state, {}, () => dialog).filter(section => section.id === 'geography' || section.id === 'terrain');
		const sections = (): ConfigurationSection[] => {
			const profile = city && cityRequest ? cityProfileSections(cityRequest, city) : village && request.village ? villageSections(request.village, village) : [];
			const statistics = profile.find(section => section.id === 'statistics'), own = profile.filter(section => section.id !== 'statistics');
			return [general, ...recipeViews(), ...own, { id: 'generation', label: 'Generation', icon: 'sparkles', render: el => {
				const body = card(el, { title: 'Generation', icon: 'sparkles', description: 'A new seed is drawn when the map is generated.' });
				if (village) villageDetailRow(body, village);
				else body.createEl('p', { cls: 'saga-maps-muted', text: 'The City is founded where its ground is dry, and its profile is accepted again on that ground.' });
			} }, ...(statistics ? [statistics] : [])];
		};
		dialog = openConfiguration(app, { title: request.title, kind: `Standalone ${request.kind}`, modalClass: ['saga-maps-city-profile-modal'],
			...(village ? { footerClass: 'saga-maps-village-parameters-footer' } : {}),
			sections, status: () => [{ text: `Review ${request.title}’s ${request.kind === 'City' ? 'profile' : 'parameters'} and its own ground. Nothing is created until Generate.` }, ...(request.village?.populationWarning ? [{ review: true, text: request.village.populationWarning }] : [])],
			randomizeAll: () => { randomizeAllRecipe(state, ['geography', 'terrain'], { linked: false, boundaryOnly: false }); if (city && cityRequest) rerollCityProfile(cityRequest, city); if (village && request.village) rerollVillage(request.village, village); },
			review: () => { const { frameKm, issue } = assessed(); return {
				changes: [...recipeChanges(request.recipe, recipe).filter(line => !/^(Width|Height):/u.test(line)), ...(city && suggested.city ? cityProfileChanges(suggested.city, city.draft()) : []), ...(village && suggested.village ? villageChanges(suggested.village, village.draft()) : [])],
				effects: [`Generates a standalone ${request.kind} map of ${request.title}${issue ? '' : `, ${frameKm.map(km => km.toLocaleString()).join(' × ')} km,`} on its own ground, founded where that ground is dry. It links to no Region: placing it on a Region or Country later gives navigation only.`],
				issues: issue ? [issue] : [] }; },
			leading: (footer, open) => {
				if (!options.importImage) return;
				footer.controlEl.addClass('saga-maps-import-image-footer');
				if (options.useAtlas) footer.addButton(button => { button.setButtonText('Use atlas').onClick(() => { if (importing || open.closed) return; options.useAtlas!(); open.close(); }); });
				footer.addButton(button => { button.setButtonText('Import image').setDisabled(importing).onClick(() => {
					if (importing || open.closed) return; importing = true; open.refresh();
					void options.importImage!(button.buttonEl, () => !open.closed && importing).then(imported => { if (imported && !open.closed) open.close(); }).finally(() => { importing = false; if (!open.closed) open.refresh(); }); });
					button.buttonEl.addClass('saga-maps-import-image-action'); });
			},
			actions: () => [{ label: 'Generate', cta: true, ...(blocked() ? { disabled: assessed().issue || 'An image import is in progress.' } : {}), run: () => { if (blocked()) return; result = { recipe, ...choice() }; dialog?.close(); } }],
			onClose: () => { importing = false; resolve(result); } });
	});
}
/** The ground of a standalone settlement on its own, after a separately reviewed profile. */
export async function reviewStandaloneTerrain(app: App, request: StandaloneTerrainReview): Promise<CityRecipe | null> {
	const chosen = await configureStandaloneSettlement(app, { title: request.title, kind: request.kind, recipe: request.surroundings === undefined ? request.recipe : normalizeCityRecipe({ ...request.recipe, surroundings: request.surroundings }), assess: recipe => request.assess(recipe) });
	return chosen?.recipe ?? null;
}

/** What the Map configuration dialog of an existing map is opened with. The view supplies it; the dialog edits drafts only. */
export interface MapConfigurationContext {
	title: string; kind: string; /** The section to show first, such as Statistics from a details shortcut. */ section?: string;
	document: MapDocument; /** The draft to start from: a pending recipe the author applied earlier, or the accepted one. */ recipe: V2Recipe;
	linked: boolean; boundaryOnly: boolean; village: boolean; capabilityInput?: CityCapabilityInput;
	/** What the land of a map measures whose size its parent or boundary fixes. */ land?: { widthKm: number; heightKm: number };
	layers: readonly MapLayerKind[]; layerLabel(kind: string): string;
	city?: CityProfileRequest; villageRequest?: VillageProfileRequest;
	/** Review lines only the view can state for a proposal: influence drawing, frame requests. */ notes(proposed: ConfigurationProposal): string[];
	/** Why regenerating this proposal is refused (a City's capability), if it is. */ regenerationIssue?(proposed: ConfigurationProposal): string;
	/** What the child maps under this map leave its parameters. Read while the dialog is already open. */ placements?: Promise<ChildPlacements | null>;
}
/** `limits` make a parameter that would contradict a child map unavailable where it is chosen. `refused` says why a recipe can hold a child map this map
 * already holds nowhere, for what no single control can rule out or what the map had before. `start` is what a map without geography or a pending recipe
 * begins with: the climate and cover of the child maps it will be made around (`preferencesAround`), and their titles. */
export interface ChildPlacements { limits: PlacementLimits | null; refused(recipe: V2Recipe): readonly string[]; start?: { preferences: V2Recipe['preferences']; from: readonly string[] }; }
export interface ConfigurationProposal { recipe: V2Recipe; city?: CityProfileDraft; village?: VillageRecord; }
/** What the author accepted: the drafts that differ from the map, and the regeneration to run after saving them, if any. */
export interface MapConfigurationOutcome { recipe: V2Recipe | null; city: CityProfileDraft | null; village: VillageRecord | null; regenerate: 'region' | MapLayerKind | null; }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const listed = (labels: readonly string[]) => labels.length < 2 ? labels.join('') : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
/** The Map configuration dialog of an existing procedural map: its recipe, City profile or Village parameters, generation facts
 * and derived statistics in one place. Apply accepts settings: a profile or parameters are saved by the caller as before, and a
 * changed recipe becomes the map's pending recipe, applied by regeneration. Apply and regenerate also runs that regeneration. */
export function configureMap(app: App, context: MapConfigurationContext): Promise<MapConfigurationOutcome | null> {
	return new Promise(resolve => {
		const doc = context.document, config = doc.generator.v2!, accepted = config.recipe, seed = doc.generator.seed;
		let recipe = structuredClone(context.recipe), result: MapConfigurationOutcome | null = null, dialog: ConfigurationDialog | null = null;
		const refresh = (focus?: string) => dialog?.refresh(focus), state: RecipeState = { recipe: () => recipe, set: next => { recipe = next; } };
		const city = context.city ? cityProfileEditor(context.city, refresh) : null, village = context.villageRequest ? villageEditor(context.villageRequest, refresh) : null;
		let placed: ChildPlacements | null = null, filled = false;
		/** Takes over what the child maps show, once and only where the author changed nothing yet. Every redraw begins here, so no control on screen still holds the earlier value. */
		const fill = () => {
			const start = placed?.start; if (!start || filled) return; filled = true;
			const now = recipe.preferences, opened = context.recipe.preferences, untouched = Object.entries(start.preferences).filter(([key]) => now[key as keyof typeof now] === opened[key as keyof typeof now]);
			recipe = { ...recipe, preferences: { ...now, ...Object.fromEntries(untouched) } };
		};
		// A map without geography keeps a recipe the author has seen, also when it equals the one it was created with: otherwise generation would fit it to the child maps again.
		const settled = () => !doc.layers.length && (filled || context.recipe !== accepted);
		const protection = (): RecipeProtection => ({ linked: context.linked, boundaryOnly: context.boundaryOnly, limits: placed?.limits ?? null });
		const recipeChanged = () => !recipeIssue(recipe) && !same(normalizeRecipe(recipe), accepted);
		// A City whose accepted statistics need review, or that has none, can be accepted as it is: accepting derives them again.
		const cityChanged = () => !!city && !!context.city && (cityProfileChanged(context.city, city.draft()) || context.city.review.state !== 'current');
		// A Village's baseline is the request the dialog opened with: the accepted parameters as Lore reads them now.
		const villageStart = village?.draft(), villageChanged = () => !!village && !same(village.draft(), villageStart);
		const proposal = (): ConfigurationProposal => ({ recipe, ...(city ? { city: city.draft() } : {}), ...(village ? { village: village.draft() } : {}) });
		const proposedConfig = (): GenerationV2 => ({ ...config, recipe: recipeIssue(recipe) ? accepted : normalizeRecipe(recipe),
			...(city && context.city ? { settlement: acceptSettlement(city.draft(), context.city.environment, context.city.lorePopulation) } : {}), ...(village ? { village: village.draft() } : {}) });
		const keyChanged = (kind: MapLayerKind) => { try { return v2LayerKey(seed, config, kind) !== v2LayerKey(seed, proposedConfig(), kind); } catch { return false; } };
		const present = (kind: MapLayerKind) => doc.layers.some(layer => layer.kind === kind);
		const mode = (): MapConfigurationOutcome['regenerate'] => {
			if (!doc.layers.length) return 'region';
			const recipeKinds = recipeChanged() ? context.layers.filter(kind => kind !== 'urban' && kind !== 'village' && keyChanged(kind)) : [];
			const settlement = cityChanged() && keyChanged('urban') ? 'urban' as const : villageChanged() && keyChanged('village') ? 'village' as const : null;
			if (!recipeKinds.length) return settlement;
			if (settlement) return 'region';
			for (const only of ['routes', 'settlements', 'subdivisions'] as const) if (recipeKinds.every(kind => kind === only)) return only;
			return 'region';
		};
		/** A value the child maps rule out, typed in or chosen before they were read. What the map had before is not refused here. */
		const limited = (): string => {
			const limits = placed?.limits; if (!limits || recipeIssue(recipe)) return '';
			const next = normalizeRecipe(recipe), form = next.constraints.landform, own = recipeSize(next) ?? next.extent, was = recipeSize(accepted) ?? accepted.extent;
			return form !== accepted.constraints.landform && landformLimit(limits, form, next) || own.widthKm !== was.widthKm && own.widthKm < limits.minimum.widthKm && limits.minimum.width || own.heightKm !== was.heightKm && own.heightKm < limits.minimum.heightKm && limits.minimum.height || '';
		};
		const contradicted = () => placed && !recipeIssue(recipe) && !limited() ? placed.refused(normalizeRecipe(recipe)) : [];
		const issues = () => [recipeIssue(recipe), limited(), ...(city && context.city ? (context.city.capabilities?.(city.draft()) ?? { issues: [] as string[] }).issues : []), ...(village && context.villageRequest ? [villageFrame(context.villageRequest, village.draft())?.issue ?? ''] : [])].filter(Boolean);
		const effects = (): string[] => {
			const lines: string[] = [];
			const start = filled ? placed?.start : undefined, next = recipe.preferences, before = accepted.preferences;
			const taken = start ? ([['biome', 'Biome'], ['temperature', 'Temperature'], ['moisture', 'Moisture']] as const).filter(([key]) => next[key] === start.preferences[key] && next[key] !== before[key]).map(([, label]) => label) : [];
			if (start && taken.length) lines.push(`${listed(taken)} ${taken.length === 1 ? 'starts' : 'start'} from what ${start.from.length > 3 ? `the ${start.from.length} maps under this one show` : `${listed(start.from)} ${start.from.length === 1 ? 'shows' : 'show'}`}. You can change ${taken.length === 1 ? 'it' : 'them'}.`);
			if (recipeChanged()) {
				const e = recipeEffects(doc, normalizeRecipe(recipe), context.layers), label = (kinds: readonly MapLayerKind[]) => listed(kinds.map(kind => context.layerLabel(kind)));
				if (!doc.layers.length) lines.push('Nothing has been generated yet: generating creates every layer from this recipe.');
				else {
					if (e.changed.length) lines.push(`Regeneration makes these layers again from the new recipe: ${label(e.changed)}.`);
					if (e.dependents.length) lines.push(`These read them and become stale with them: ${label(e.dependents)}.`);
					if (!e.changed.length && !e.dependents.length) lines.push(`No generated layer reads the changed values yet; they apply when ${label(e.missing) || 'those layers'} ${e.missing.length === 1 ? 'is' : 'are'} generated.`);
				}
				if (e.frame) lines.push(`${recipe.scale === 'world' ? 'The circumference' : recipeSize(recipe) ? 'The size' : 'The frame'} changes from ${e.frame.from.map(n => n.toLocaleString()).join(' × ')} km to ${e.frame.to.map(n => n.toLocaleString()).join(' × ')} km${recipeSize(recipe) ? '; the map frame around it follows when its boundary is generated' : ''}.`);
				lines.push('A recipe is applied by regeneration. Apply keeps it as this map’s pending recipe, and the map stays as it is until you regenerate; Apply and regenerate opens the regeneration review now.');
			}
			if (cityChanged()) {
				lines.push('Accepting saves the City profile and its statistics with this map. Its ground, its Region and Lore are not changed.');
				if (keyChanged('urban')) lines.push(present('urban') ? 'Streets and districts become stale until that layer is generated again for the accepted profile.' : 'Streets and districts are generated for the accepted profile when that layer is generated.');
			}
			if (villageChanged()) {
				lines.push('Accepting saves the Village parameters with this map. Lore is not changed.');
				if (keyChanged('village')) lines.push(present('village') ? 'The Village layer becomes stale until it is regenerated; a required frame change regenerates the physical layers with it.' : 'The Village is laid out for these parameters when its layer is generated.');
				else if ((village!.draft().detailSalt ?? 0) !== (config.village?.detailSalt ?? 0)) lines.push('The new visual detail is drawn at once, on the same roads, parcels and building footprints.');
				const frame = context.villageRequest ? villageFrame(context.villageRequest, village!.draft()) : null, now = config.inherited?.transform.childKm;
				if (frame?.km && now && (frame.km[0] !== now[0] || frame.km[1] !== now[1])) lines.push(`Its requested frame becomes ${frame.km.join(' × ')} km (now ${now.join(' × ')} km); regenerating applies it, with all physical layers.`);
			}
			return [...lines, ...context.notes(proposal())];
		};
		const changes = () => [...(recipeIssue(recipe) ? [] : recipeChanges(accepted, normalizeRecipe(recipe))), ...(cityChanged() ? cityProfileChanges(context.city!.accepted, city!.draft()) : []), ...(cityChanged() && context.city!.accepted && !cityProfileChanged(context.city!, city!.draft()) ? ['City statistics: derived again for the current population and ground'] : []), ...(villageChanged() && villageStart ? villageChanges(villageStart, village!.draft()) : [])];
		const sections = (): ConfigurationSection[] => {
			fill();
			const own = recipeConfigurationSections(state, { linked: context.linked, boundaryOnly: context.boundaryOnly, village: context.village, limits: placed?.limits ?? null, ...(context.land ? { land: context.land } : {}), ...(context.capabilityInput ? { capabilityInput: context.capabilityInput } : {}) }, () => dialog);
			const profile = city && context.city ? cityProfileSections(context.city, city) : village && context.villageRequest ? villageSections(context.villageRequest, village) : [];
			const statistics = profile.find(section => section.id === 'statistics') ?? { id: 'statistics', label: 'Statistics', icon: 'bar-chart-2', lazy: true, render: (el: HTMLElement) => {
				statisticsList(el, recipeChanged() ? 'This draft recipe' : 'This recipe', landscapeStatistics(recipeIssue(recipe) ? accepted : normalizeRecipe(recipe)));
				const placed = doc.objects.filter(object => object.placementState !== 'unplaced').length;
				statisticsList(el, 'On the map', [['Generated layers', `${doc.layers.filter(layer => context.layers.includes(layer.kind as MapLayerKind)).length} of ${context.layers.length}`], ['Placed locations', placed.toLocaleString()], ['Child maps', doc.childMaps.filter(binding => binding.childMapId).length.toLocaleString()]]);
			} };
			const generation: ConfigurationSection = { id: 'generation', label: 'Generation', icon: 'sparkles', render: el => {
				const body = card(el, { title: 'Seed and inputs', icon: 'sparkles', description: 'What generation starts from besides these settings.' });
				const seedRow = new Setting(body).setName('Seed'); information(seedRow, 'Seed', 'The seed this map was generated from. Select and copy it to reproduce the map. The lock is changed under Seed in the toolbar.');
				seedRow.controlEl.createEl('input', { type: 'text', value: seed, attr: { readonly: '', 'aria-label': 'Seed', 'data-config-focus': 'seed' } });
				new Setting(body).setName('Seed lock').controlEl.createSpan({ text: config.lockSeed ? 'Locked: regenerating the whole map keeps this seed' : 'Unlocked: regenerating the whole map draws a new seed' });
				new Setting(body).setName('Influence drawing').controlEl.createSpan({ text: config.influence ? config.influence.state === 'active' ? 'In use: guides the next generation' : 'Kept, not in use while the map is linked' : 'None' });
				if (village) villageDetailRow(body, village);
			} };
			return [...own, ...profile.filter(section => section.id !== 'statistics'), generation, statistics];
		};
		const offered = () => { const issue = issues(), regenerate = mode(), refusal = regenerate ? [context.regenerationIssue?.(proposal()) ?? '', ...contradicted()].filter(Boolean).join(' ') : '', changed = recipeChanged() || cityChanged() || villageChanged();
			return { issue, regenerate, refusal, changed }; };
		dialog = openConfiguration(app, { title: context.title, kind: context.kind, ...(context.section ? { initial: context.section } : {}), modalClass: ['saga-maps-city-profile-modal'],
			...(village ? { footerClass: 'saga-maps-village-parameters-footer' } : {}), sections,
			status: () => [...(same(context.recipe, accepted) ? [] : [{ text: 'This map has recipe changes waiting for regeneration; they are shown here.' }]),
				...(city && context.city ? cityProfileStatus(context.city, city.draft()) : []), ...(context.villageRequest ? villageStatus(context.villageRequest) : [])],
			randomizeAll: () => {
				randomizeAllRecipe(state, sections().map(section => section.id).filter((id): id is RecipeSection => (['general', 'geography', 'terrain', 'counts'] as string[]).includes(id)), protection());
				if (city && context.city) rerollCityProfile(context.city, city);
				if (village && context.villageRequest) rerollVillage(context.villageRequest, village);
			},
			review: () => { const { issue, refusal } = offered(); return { changes: changes(), effects: effects(), issues: [...issue, ...(refusal && !issue.includes(refusal) ? [refusal] : [])] }; },
			actions: () => {
				const { issue, regenerate, refusal, changed } = offered(), pending = !same(context.recipe, accepted), blocked = issue.join(' ');
				const finish = (regenerating: boolean) => {
					result = { recipe: recipeChanged() || pending || settled() ? normalizeRecipe(recipe) : null, city: cityChanged() ? city!.draft() : null, village: villageChanged() ? village!.draft() : null, regenerate: regenerating ? regenerate : null };
					dialog?.close(); };
				return [{ label: 'Apply', ...(regenerate ? {} : { cta: true }), ...(blocked || !changed && !pending && !filled ? { disabled: blocked || 'Nothing has changed.' } : {}), run: () => finish(false) },
					...(regenerate ? [{ label: doc.layers.length ? 'Apply and regenerate' : 'Apply and generate', cta: true, ...(blocked || refusal ? { disabled: blocked || refusal } : {}), run: () => finish(true) }] : [])];
			},
			onClose: () => resolve(result) });
		// Drawn as soon as they are known; a value being typed is never interrupted, the next redraw shows them then.
		void context.placements?.then(found => { placed = found; if (found && dialog && !dialog.closed && (dialog.page === 'review' || !dialog.typing)) dialog.refresh(); }, () => { /* The placement step still refuses what cannot be held. */ });
	});
}
