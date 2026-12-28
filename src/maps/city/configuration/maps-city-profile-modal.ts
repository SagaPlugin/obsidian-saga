import { Modal, Notice, Setting, type App } from 'obsidian';
import { card, information, openConfiguration, type ConfigurationDialog, type ConfigurationSection } from '../../configuration/maps-configuration-modal';
import { AUTHORED_CITY_PARAMETERS, CITY_CHOICES, CITY_INDUSTRIES, CITY_LIMITS, CITY_PROFILE_GROUPS, CITY_SIZES, cityStatistics, citySize, coreShapeOf, editProfile, effectivePopulation, lockParameter, rerollProfile, sizePopulation, themeOf,
	type CityChoiceParameter, type CityEnvironment, type CityIndustry, type CityParameter, type CityProfile, type CityProfileDraft, type CitySettlement, type CitySize, type CityTheme, type SettlementReview } from '../maps-city-profile';
import type { districtBinding } from '../maps-city';
import { hinterlandDemand } from '../generation/maps-city-agriculture';
import type { CountrysideSummary } from '../generation/maps-city-countryside';
import { drawnBuildings, type FabricSummary } from '../rendering/maps-city-fabric';
import { cityEnvironmentCapabilities, type CityCapabilities } from '../engine/maps-city-lab-profile';

/** What the City profile dialog is opened with: the draft to edit, what is accepted now, and the ground and population it is for. */
export interface CityProfileRequest { title: string; draft: CityProfileDraft; accepted: CitySettlement | null; review: SettlementReview; environment: CityEnvironment; /** Review before first generation; returning a draft creates or saves nothing. */ creation?: boolean; /** Explicit Lore Population, where the City's note has a valid one. */ lorePopulation?: number;
	importImage?: (anchor?: HTMLElement, stillOpen?: () => boolean) => Promise<boolean>; useAtlas?: () => void; generationRefusal?: string;
	/** Reassess the actual proposed frame/geography without mutating this draft. */ capabilities?: (draft: CityProfileDraft) => CityCapabilities;
	/** The accepted districts as the map draws them now (`districtBinding`). Shown, never edited: ground follows the profile only by generation. */ ground?: ReturnType<typeof districtBinding>;
	/** The land use the map derives around the City now (`countrysideSummary`), where it has streets. Shown beside what the draft needs. */ countryside?: CountrysideSummary | null;
	/** Already drawn buildings, when the accepted presentation is ready. */ fabric?: Readonly<FabricSummary> | null;
	/** What the last generation changed to complete the City on its ground (`UrbanGeometryV3.development.adaptations`). Shown, never edited. */ adaptations?: readonly string[]; }
const LABELS: Record<CityParameter, string> = { population: 'Population', density: 'Density (people per km²)', areaKm2: 'Built-up area (km²)', character: 'Character', prosperity: 'Prosperity', industries: 'Major industries', trade: 'Trade importance',
	food: 'Food supply', age: 'Settlement age', growth: 'Later growth', pressure: 'Expansion pressure', wealth: 'Wealth distribution', civic: 'Civic importance', religious: 'Religious importance', military: 'Military importance',
	fortifications: 'Fortifications', walls: 'Walls', pattern: 'Founding pattern', coreShape: 'City core shape', centres: 'Centres', regularity: 'Street regularity', districtDensity: 'District density', suburbs: 'Suburbs', farmland: 'Farms and fields', ruralRoads: 'Rural roads', hamlets: 'Satellite hamlets', fieldSystem: 'Field system', theme: 'Theme' };
/** What each theme looks like, for the toolbar's Theme menu and the creation dialog alike. */
export const CITY_THEME_DESCRIPTIONS: Record<CityTheme, string> = {
	european: 'Pitched roofs of tile, slate and thatch over closed rows of houses.',
	desert: 'Flat-roofed houses of mud brick and plaster round inner courts, with packed earth and palms.',
	chinese: 'Walled compounds of tiled halls round courts, rows of shophouses, gardens with ponds, and beaten earth or stone slabs in the streets; coloured roofs mark its temples and palaces in a grey town, yellow over the seat of a ruler (Civic importance Great).',
	fantasy: 'Slate roofs in blue, sea green and grey with swept-out corners, round houses here and there, low turf roofs for the poor and beyond the walls, silver and golden trees, pale stone streets, and blue lamps with a channel of light along the main ones; its great buildings are of white stone, among them citadels in tiers, star-shaped temples and monasteries round a garden, and a poor City has no lights.',
	classical: 'A town of Greek and Roman antiquity, with low sun-bleached tile roofs round open courts, gardens with columns, tall tenements in crowded quarters, small temples and bathhouses, cypresses and olive trees, and streets of large stone slabs, with columns along the main ones of a wealthy City; its great buildings are strictly regular and mostly of white stone, among them temples on steps, a long government hall behind a forecourt, theatres, and a gilded dome for a ruler (Civic importance Great).',
	norse: 'A town of wood, with long, narrow roofs of dark, silver-grey and brown shingle whose ends face the street, yards with storehouses, cookhouses and byres, turf roofs for the poor and beyond the walls, birches and rowans, and main streets of logs; its great buildings are of wood too, among them temples with black roofs stacked in steps, sacred groves with standing stones, long government halls with curved sides on a green mound, with gilded gables for a ruler (Civic importance Great), and round forts of earth and logs.',
};
const CITY_THEME_NOTE = 'A theme changes only how the City is drawn: streets, blocks, walls, population and land stay as they are, and nothing has to be regenerated. Saga never chooses or rerolls it. The map toolbar\'s Style is something else: it decides how the map is drawn, and works with every theme.';
/** What each parameter does, shown on demand from the row's information button so the dialog itself stays compact. */
const DESCRIPTIONS: Record<CityParameter, string> = {
	population: 'How many people live in the City. The size preset draws a population within its band; the number can be set directly. It sets the statistics and, with density, the built-up area.',
	density: 'People per square kilometre of built-up ground. With population it gives the built-up area the streets and districts are generated for.',
	areaKm2: 'The built-up ground the City is generated to fill. It follows population and density, within the land of this map that can be built on, until you set a value; unlocking it brings the suggestion back.',
	character: 'What the City mainly is. It weighs other suggestions and the statistics, and gives the layout gentle hints: a trading City has larger market squares and one more way when the Region has no roads, a military one closer towers and a wider glacis, a religious one larger temple precincts, an administrative one a more ordered core and a larger hall, an industrial one more works out of town.',
	prosperity: 'How well-off the City is. It sets district prosperity in the statistics, and with it the buildings: yards, gardens and lawns, roof coverings, trees and street surfaces. Poorer districts have bare yards, lean-tos, fewer trees and more thatch.',
	industries: 'Up to three major industries. They set the workforce of the statistics, and mining, quarrying and timber can add works (a mine head, quarry or logging camp) at the end of lanes out of town.',
	trade: 'How far the City trades. More trade means more merchant districts, markets and warehouses in the statistics; markets the statistics ask for are placed on real streets.',
	food: 'How much of its food the City grows. It sets the grain need and how much farmland the countryside must supply, shown in the hinterland below.',
	age: 'How old the City is. It decides how much of the City is historic core: about a seventh for Young (most of it recent growth along its approaches), a quarter for Established, more than a third for Old and half for Ancient, with finer core streets and fewer roadside ribbons the older it is. A shaped core (City core shape) and a Full wall are sized by this core.',
	growth: 'How the quarters after the founding were laid out. Organic: irregular local streets throughout. Mixed: about half of the later quarters are surveyed as grids. Planned: every later quarter is surveyed. The historic core keeps its own streets unless the City is Young or Founding pattern is Planned; Street regularity Regular orders it without surveying it. Mixed and Planned can also frame a market or precinct with up to two compositions (rings, octagons, hexagons, stars or triangles), rebuilding at most half of an old core. A surveyed quarter that cannot be joined safely to the streets is left out.',
	pressure: 'Whether the City is shrinking or expanding. Declining stays compact and fills in near its centre; Booming spreads further along its roads and, in towns, opens new fringe quarters. It also sets vacancy in the statistics.',
	wealth: 'How unevenly wealth is spread. Stratified and extreme Cities have poor districts in the statistics and grander merchant houses with courtyards.',
	civic: 'The weight of government. It sets the halls, courts and schools the statistics ask for; halls are placed as precincts on accessible developed ground.',
	religious: 'The weight of religion. It sets the shrines, temples and monasteries the statistics ask for; temples and monasteries are placed as precincts.',
	military: 'The weight of the garrison. It sets the soldiers, barracks and strongholds the statistics ask for; barracks and strongholds are placed as precincts, inside the town wall where there is one. Walls and fortifications are separate choices.',
	fortifications: 'How strongly the walls chosen under Walls are built; it never adds or removes a town wall. None: plain walls with gates, no towers or glacis. Light: towers about every 150 m and a narrow open glacis. Strong: towers about every 70 m, a wider glacis and a denser town inside. Citadel: as Strong, with a separately walled citadel court. With Walls None, Light or Strong defend one approach court instead, and Citadel still builds its citadel.',
	walls: 'Where the City is walled; Fortifications decides how strongly. None: no town wall. Partial: only the exposed side of the historic core, ending at a river bank or a bastion. Full: a closed wall round the historic core; later growth and suburbs lie outside it. Multiple: each historic core, or the core and a defended precinct, has its own wall. Enclosing: one wall round the whole City as it finally stands; nothing is built outside it, so Suburbs has no effect and City core shape shapes the whole City.',
	pattern: 'How the City was founded, which organizes its historic core. Market: approaches gather at the market square. Waterfront: the core grows along real water (needs a shore or river). Fortress: a founding stronghold is reserved. Institutional: a civic or religious precinct with an ordered approach. Planned: the founding ground itself is surveyed as a grid. Later quarters follow Later growth.',
	coreShape: 'The outline of the City\'s core. Automatic lets the core grow as its ground and roads shape it. Circular, Oval, Square, Rectangular, Hexagonal and Star give the principal historic core exactly that footprint about its market: its ground is filled to the outline, a Full wall follows the outline (a Star is a bastioned trace), and its streets run with the outline and squarely to it (rings and radials in a circle or star, a grid in a square). The shape takes precedence over the cheapest ground and over wetland, ice and cliff limits beneath it; water, a river bank and another centre still cut it short. With Walls Enclosing it is the outline of the whole City, with nothing outside. It is never suggested or rerolled.',
	centres: 'How many historic market centres the City grew from. Two or Several add route markets with their own squares and growth; a bridgehead across a river is not a centre. City core shape and a Full wall belong to the principal centre; Walls Multiple walls each centre.',
	regularity: 'How ordered the streets are, everywhere they are not surveyed. Irregular: streets bend and branch freely. Mixed: straighter, more evenly spaced streets that keep each later quarter\'s bearing. Regular: later quarters keep the bearing of their principal street, and streets everywhere, the historic core included, meet at right angles far more often. Surveyed quarters (Later growth, Founding pattern Planned) are grids whatever this says. Regular also evens the plots and street fronts of unsurveyed quarters; buildings keep their own types and sizes.',
	districtDensity: 'How finely the City is divided. Dense has small blocks and close streets; Open has large blocks with more gardens.',
	suburbs: 'How much the City spreads beyond its core along the roads. None keeps growth compact; Extensive draws development out along the ways and keeps some detached roadside clusters. No effect with Walls Enclosing, which holds the whole City.',
	farmland: 'How much of the map round the City is farmed, and how many of its people work the land in the statistics. Fields and farmsteads are countryside only; they do not change the City itself.',
	ruralRoads: 'How many roads cross the countryside: none, roads to each hamlet and the larger fields, or also lanes to farmsteads. Countryside only.',
	hamlets: 'How settlement is spread in the countryside: farmsteads only, a few larger hamlets, or many smaller ones. Countryside only.',
	fieldSystem: 'How fields are laid out: automatic by ground and climate, or open strips, enclosed closes, irrigated plots or hillside terraces everywhere the ground allows. Countryside only; changing it makes nothing stale.',
	theme: `What the City is built like. ${CITY_CHOICES.theme.map(theme => `${theme.charAt(0).toUpperCase()}${theme.slice(1)}: ${CITY_THEME_DESCRIPTIONS[theme]}`).join(' ')} ${CITY_THEME_NOTE}`,
};
/** Choices whose bare name does not say what sets them apart: the option names what each one does. */
const CHOICE_LABELS: { [K in CityChoiceParameter]?: Partial<Record<string, string>> } = {
	walls: { partial: 'Partial (exposed side of the core)', full: 'Full (round the historic core)', multiple: 'Multiple (each core walled)', enclosing: 'Enclosing (round the whole City)' },
	fortifications: { none: 'None (plain walls)', light: 'Light (towers)', strong: 'Strong (towers and glacis)', citadel: 'Citadel (separate stronghold)' },
	growth: { organic: 'Organic (no surveys)', mixed: 'Mixed (half surveyed)', planned: 'Planned (surveyed grids)' },
	pattern: { planned: 'Planned (surveyed core)' }, districtDensity: { open: 'Open (large blocks)', dense: 'Dense (small blocks)' },
	suburbs: { none: 'None (compact)' }, coreShape: { automatic: 'Automatic (as the ground shapes it)', star: 'Star (bastioned)' },
};
export const cityChoiceLabel = (parameter: CityChoiceParameter, choice: string): string => CHOICE_LABELS[parameter]?.[choice] ?? words(choice);
/** What the other choices of this profile do to a parameter: where one overrides it, leaves it without effect or changes what it applies to.
 * Shown under the parameter's row, so a choice that cannot act is never silent. */
export function cityProfileNotes(profile: CityProfile, environment: Pick<CityEnvironment, 'surroundings'>): Partial<Record<CityParameter, string>> {
	const notes: Partial<Record<CityParameter, string>> = {}, shaped = coreShapeOf(profile) !== 'automatic', old = profile.age === 'old' || profile.age === 'ancient';
	if (profile.walls === 'enclosing') notes.suburbs = 'No effect: Enclosing walls hold the whole City.';
	if (profile.walls === 'none' && (profile.fortifications === 'light' || profile.fortifications === 'strong')) notes.fortifications = 'Without a town wall this defends one approach court only.';
	else if (profile.walls === 'none' && profile.fortifications === 'citadel') notes.fortifications = 'Without a town wall only the citadel is built.';
	if (profile.walls === 'multiple' && profile.centres === 'one' && profile.fortifications !== 'citadel') notes.walls = 'With one centre this walls the core and one defended precinct.';
	if (shaped) notes.coreShape = profile.walls === 'enclosing' ? 'With Enclosing walls this is the outline of the whole City.' : profile.walls === 'full' ? 'The Full wall follows this outline.' : profile.centres !== 'one' ? 'Shapes the principal centre\'s core.' : 'Shapes the historic core; later growth spreads beyond it.';
	if (shaped && profile.pattern === 'waterfront') notes.pattern = 'Water cuts the chosen core shape short at the shore.';
	else if (shaped && profile.pattern === 'planned') notes.pattern = 'The surveyed founding grid is laid inside the chosen core shape.';
	if (profile.growth !== 'organic' && old && profile.pattern !== 'planned') notes.growth = `An ${profile.age === 'old' ? 'Old' : 'Ancient'} City keeps its historic core: only later quarters are surveyed. Founding pattern Planned surveys the core too.`;
	if (profile.growth === 'planned' || profile.pattern === 'planned') notes.regularity = profile.growth === 'planned' && (profile.pattern === 'planned' || profile.age === 'young') ? 'Little effect: this City is surveyed throughout.' : 'Applies to the streets that are not surveyed; surveyed quarters are grids regardless.';
	if (profile.age === 'young' && profile.pressure === 'declining') notes.pressure = 'A Young City has no earlier growth to fall back on: this only shortens its reach.';
	if (!environment.surroundings) for (const parameter of ['farmland', 'hamlets'] as const) if (profile[parameter] !== 'none') notes[parameter] = 'This map\'s frame was sized for the City alone and holds little countryside.';
	if (profile.farmland === 'none' && profile.fieldSystem && profile.fieldSystem !== 'automatic') notes.fieldSystem = 'No effect: there are no farms and fields.';
	return notes;
}
const words = (value: string): string => { const text = value.replace(/([a-z])([A-Z])/gu, '$1 $2').replace(/-/gu, ' ').toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1); };
const number = (value: number): string => value.toLocaleString(undefined, { maximumFractionDigits: 2 });
/** The City profile's sections of the Map configuration dialog, in the profile's own groups. */
const SECTIONS: readonly { id: string; label: string; icon: string; groups: readonly string[] }[] = [
	{ id: 'population', label: 'Population', icon: 'users', groups: ['Size'] }, { id: 'economy', label: 'Economy', icon: 'coins', groups: ['Economy'] },
	{ id: 'development', label: 'Development', icon: 'bar-chart-3', groups: ['Development'] }, { id: 'society', label: 'Society', icon: 'landmark', groups: ['Society'] },
	{ id: 'defense', label: 'Defense', icon: 'shield', groups: ['Defense'] }, { id: 'structure', label: 'Structure', icon: 'layout-grid', groups: ['Character', 'Structure'] },
	{ id: 'surroundings', label: 'Surroundings', icon: 'trees', groups: ['Surroundings'] }];
const GROUP_ICONS: Record<string, string> = { Size: 'users', Character: 'building-2', Economy: 'coins', Development: 'bar-chart-3', Society: 'landmark', Defense: 'shield', Structure: 'layout-grid', Surroundings: 'trees' };
/** One City profile draft as the dialog edits it. Every change stays in the draft: the map, its Region and Lore are untouched until the author accepts. */
export interface CityProfileEditor { draft(): CityProfileDraft; /** Without a redraw: randomization redraws once when it is done. */ set(next: CityProfileDraft): void; change(key: string, next: () => CityProfileDraft): void; }
export function cityProfileEditor(request: CityProfileRequest, refresh: (focus: string) => void): CityProfileEditor {
	let draft = structuredClone(request.draft);
	return { draft: () => draft, set: next => { draft = next; }, change: (key, next) => {
		try { draft = next(); } catch (error) { new Notice(error instanceof Error ? error.message.replace(/^Map needs repair: City profile /u, 'City profile: ') : 'That value is not supported.'); }
		refresh(`data-city-focus=${key}`);
	} };
}
/** Whether the draft differs from what is accepted. */
export function cityProfileChanged(request: Pick<CityProfileRequest, 'accepted'>, draft: CityProfileDraft): boolean { return !request.accepted || JSON.stringify([draft.profile, draft.locked]) !== JSON.stringify([request.accepted.profile, request.accepted.locked]); }
/** The parameters that differ from the accepted profile, as `Label: before → after`. */
export function cityProfileChanges(accepted: Pick<CitySettlement, 'profile' | 'locked'> | null, draft: CityProfileDraft): string[] {
	if (!accepted) return ['City profile: a new profile for this map'];
	const show = (value: unknown, absent = 'Automatic') => Array.isArray(value) ? value.map(item => words(String(item))).join(', ') || 'None' : typeof value === 'number' ? number(value) : value === undefined || value === null ? absent : typeof value === 'string' ? words(value) : JSON.stringify(value);
	const lines = CITY_PROFILE_GROUPS.flatMap(group => group.parameters).filter(parameter => JSON.stringify(accepted.profile[parameter]) !== JSON.stringify(draft.profile[parameter])).map(parameter => `${LABELS[parameter]}: ${[accepted, draft].map(({ profile }) => show(profile[parameter], parameter === 'theme' ? 'European' : undefined)).join(' → ')}`);
	if (!lines.length && JSON.stringify(accepted.locked) !== JSON.stringify(draft.locked)) lines.push('City profile: locks changed');
	return lines;
}
/** The status lines of a City profile draft: its accepted state, and whether this ground can hold it. */
export function cityProfileStatus(request: CityProfileRequest, draft: CityProfileDraft): { text: string; review?: boolean }[] {
	const capabilities = request.capabilities?.(draft) ?? cityEnvironmentCapabilities(request.environment, draft.profile), changed = cityProfileChanged(request, draft);
	const lines: { text: string; review?: boolean }[] = [{ review: request.review.state === 'review', text: request.creation
		? `Review the suggested profile for ${request.title}. Use profile continues to generation; it saves nothing yet. The frame is sized for these values, and Lore population takes precedence where set.`
		: (request.review.state === 'none' ? 'No profile has been accepted for this map yet. These values are a suggestion from its ground and population.' : request.review.state === 'review' ? `The accepted statistics need review. ${request.review.reasons.join(' ')} Accept the profile to update them.` : 'The accepted profile is current.')
			+ (changed && request.accepted ? ' This draft has changes that are not accepted.' : '') }];
	if (request.adaptations?.length && !changed) lines.push({ review: true, text: `The last generation adapted this City to its ground. ${request.adaptations.join(' ')} The accepted profile was kept as it is.` });
	if (capabilities.issues.length) lines.push({ review: true, text: capabilities.issues.join(' ') });
	if (request.generationRefusal) lines.push({ review: true, text: request.generationRefusal });
	return lines;
}
/** The profile's sections. The theme of a City that has an accepted profile is chosen in the map toolbar, so only a first profile asks for it here. Each group is a card of Setting rows (name with an information button, control, lock and reroll). */
export function cityProfileSections(request: CityProfileRequest, editor: CityProfileEditor): ConfigurationSection[] {
	const env = request.environment, lore = request.lorePopulation, explicit = request.review.explicit;
	const capabilities = () => request.capabilities?.(editor.draft()) ?? cityEnvironmentCapabilities(env, editor.draft().profile);
	const allowed = (parameter: CityParameter, value: string) => !capabilities().optionIssue(parameter, value);
	const rerollable = (parameter: CityParameter) => !editor.draft().locked.includes(parameter) && parameter !== 'areaKm2' && parameter !== 'population' && !AUTHORED_CITY_PARAMETERS.includes(parameter);
	const parameterRow = (el: HTMLElement, parameter: CityParameter, issues: CityCapabilities, note?: string) => {
		const draft = editor.draft(), profile = draft.profile, locked = draft.locked.includes(parameter), fixed = parameter === 'population' && explicit, row = new Setting(el).setName(LABELS[parameter]);
		information(row, LABELS[parameter], parameter === 'population' ? `${DESCRIPTIONS.population} ${explicit ? `Set in the City’s Location note, which takes precedence. The map’s own provisional figure is ${number(profile.population)}.` : 'Provisional: explicit Population in the City’s Location note takes precedence when it is set.'}` : DESCRIPTIONS[parameter]);
		if (parameter === 'population') row.addDropdown(dropdown => { for (const size of CITY_SIZES) dropdown.addOption(size, words(size)); dropdown.setValue(citySize(effectivePopulation(profile, lore))).setDisabled(fixed)
			.onChange(value => editor.change('size', () => editProfile(editor.draft(), 'population', sizePopulation(value as CitySize, editor.draft().seed, editor.draft().roll), env, lore)));
			dropdown.selectEl.setAttribute('aria-label', 'Size preset'); dropdown.selectEl.setAttribute('data-city-focus', 'size'); });
		if (parameter === 'population' || parameter === 'density' || parameter === 'areaKm2') row.addText(text => {
			const input = text.inputEl, limits = CITY_LIMITS[parameter]; input.type = 'number'; input.min = String(limits.min); input.max = String(parameter === 'areaKm2' ? Math.min(limits.max, issues.maxAreaKm2) : limits.max); input.step = parameter === 'areaKm2' ? '0.01' : parameter === 'density' ? '100' : '1';
			input.setAttribute('aria-label', LABELS[parameter]); input.setAttribute('data-city-focus', parameter); text.setValue(String(fixed ? effectivePopulation(profile, lore) : profile[parameter])).setDisabled(fixed);
			// Committed on change, not on every keystroke: the draft is redrawn when a value is accepted.
			input.addEventListener('change', () => editor.change(parameter, () => editProfile(editor.draft(), parameter, input.value === '' ? NaN : Number(input.value), env, lore)));
		});
		else if (parameter === 'industries') for (const slot of [0, 1, 2]) row.addDropdown(dropdown => {
			if (slot) dropdown.addOption('', 'None'); for (const industry of CITY_INDUSTRIES) dropdown.addOption(industry, words(industry));
			dropdown.setValue(profile.industries[slot] ?? '').onChange(value => editor.change(`industries:${slot}`, () => { const next: string[] = [...editor.draft().profile.industries]; next[slot] = value;
				return editProfile(editor.draft(), 'industries', [...new Set(next.filter(Boolean))] as CityIndustry[], env, lore); }));
			dropdown.selectEl.setAttribute('aria-label', `Major industry ${slot + 1}`); dropdown.selectEl.setAttribute('data-city-focus', `industries:${slot}`);
		});
		else row.addDropdown(dropdown => { for (const choice of CITY_CHOICES[parameter]) {
			const issue = issues.optionIssue(parameter, choice);
			dropdown.addOption(choice, cityChoiceLabel(parameter, choice) + (issue ? ' (unavailable)' : ''));
			const option = dropdown.selectEl.querySelector<HTMLOptionElement>(`option[value="${choice}"]`);
			if (option && issue) { option.disabled = true; option.title = issue; }
		}
			dropdown.setValue(profile[parameter] ?? CITY_CHOICES[parameter][0]).onChange(value => { if (allowed(parameter, value)) editor.change(parameter, () => editProfile(editor.draft(), parameter, value, env, lore)); });
			dropdown.selectEl.setAttribute('aria-label', LABELS[parameter]); dropdown.selectEl.setAttribute('data-city-focus', parameter); });
		row.addExtraButton(button => { button.setIcon(locked ? 'lock' : 'lock-open').setTooltip(parameter === 'theme' ? 'Theme stays as you choose it' : locked ? `Unlock ${LABELS[parameter].toLowerCase()}` : `Lock ${LABELS[parameter].toLowerCase()}`).setDisabled(fixed || parameter === 'theme')
			.onClick(() => editor.change(`lock:${parameter}`, () => lockParameter(editor.draft(), parameter, !locked, env, lore)));
			button.extraSettingsEl.setAttribute('aria-pressed', String(locked)); button.extraSettingsEl.setAttribute('data-city-focus', `lock:${parameter}`); });
		// The built-up area is derived, not drawn: unlocking it is what brings the suggestion back.
		// A core shape and a theme are the author's own choice: nothing suggests them, so their reroll stays disabled.
		if (parameter !== 'areaKm2') row.addExtraButton(button => { button.setIcon('dices').setTooltip(AUTHORED_CITY_PARAMETERS.includes(parameter) ? `${LABELS[parameter]} is never rerolled` : `Reroll ${LABELS[parameter].toLowerCase()}`).setDisabled(locked || fixed || AUTHORED_CITY_PARAMETERS.includes(parameter))
			.onClick(() => editor.change(`reroll:${parameter}`, () => rerollProfile(editor.draft(), env, lore, parameter, allowed))); button.extraSettingsEl.setAttribute('data-city-focus', `reroll:${parameter}`); });
		if (note) el.createDiv({ cls: 'saga-maps-muted saga-maps-city-parameter-note', text: note });
	};
	const sections: ConfigurationSection[] = SECTIONS.map(section => ({ id: section.id, label: section.label, icon: section.icon,
		render: el => {
			const issues = capabilities(), notes = cityProfileNotes(editor.draft().profile, env);

			for (const name of section.groups) { const group = CITY_PROFILE_GROUPS.find(item => item.name === name)!, body = card(el, { title: name, icon: GROUP_ICONS[name] ?? 'circle' }); for (const parameter of group.parameters) if (parameter !== 'theme' || !request.accepted) parameterRow(body, parameter, issues, notes[parameter]); }
		},
		// A section's randomization rerolls each of its unlocked values, as their own reroll buttons do; population and the derived built-up area keep their own controls.
		randomize: () => { for (const parameter of section.groups.flatMap(name => CITY_PROFILE_GROUPS.find(group => group.name === name)!.parameters)) if (rerollable(parameter)) editor.set(rerollProfile(editor.draft(), env, lore, parameter, allowed)); } }));
	sections.push({ id: 'statistics', label: 'Statistics', icon: 'bar-chart-2', lazy: true, render: el => writeStatistics(el.createDiv('saga-maps-city-statistics'), { ...request, draft: editor.draft(), subject: cityProfileChanged(request, editor.draft()) ? 'draft' : 'accepted' }) });
	return sections;
}
/** Reroll every unlocked City value at once, as Reroll unlocked does. */
export function rerollCityProfile(request: CityProfileRequest, editor: CityProfileEditor): void {
	const env = request.environment, capabilities = request.capabilities?.(editor.draft()) ?? cityEnvironmentCapabilities(env, editor.draft().profile);
	editor.set(rerollProfile(editor.draft(), env, request.lorePopulation, undefined, (parameter, value) => !capabilities.optionIssue(parameter, value)));
}
/** The City profile of one City map, edited as a draft in the Map configuration dialog with only its profile sections. Every
 * change stays in the dialog: the map, its Region and Lore are untouched until the author accepts, and closing discards the
 * draft. Resolves with the draft to accept, or null. The statistics shown are derived from the draft as it stands. */
export function editCityProfile(app: App, request: CityProfileRequest): Promise<CityProfileDraft | null> {
	return new Promise(resolve => {
		let result: CityProfileDraft | null = null, importing = false, dialog: ConfigurationDialog | null = null;
		const editor = cityProfileEditor(request, focus => dialog?.refresh(focus));
		const blocked = () => importing || !!request.generationRefusal || !!(request.capabilities?.(editor.draft()) ?? cityEnvironmentCapabilities(request.environment, editor.draft().profile)).issues.length;
		dialog = openConfiguration(app, { title: request.title, kind: 'City', modalClass: ['saga-maps-city-profile-modal'],
			sections: () => cityProfileSections(request, editor), status: () => cityProfileStatus(request, editor.draft()), randomizeAll: () => rerollCityProfile(request, editor),
			leading: (footer, open) => {
				if (!request.creation || !request.importImage) return;
				footer.controlEl.addClass('saga-maps-import-image-footer');
				if (request.useAtlas) footer.addButton(button => { button.setButtonText('Use atlas').onClick(() => { if (importing || open.closed) return; request.useAtlas!(); open.close(); }); });
				footer.addButton(button => { button.setButtonText('Import image').setDisabled(importing).onClick(() => {
					if (importing || open.closed) return; importing = true; open.refresh();
					void request.importImage!(button.buttonEl, () => !open.closed && importing).then(imported => { if (imported && !open.closed) open.close(); })
						.catch(error => { if (!open.closed) new Notice(error instanceof Error ? error.message : 'Image import failed.'); })
						.finally(() => { importing = false; if (!open.closed) open.refresh(); }); }); button.buttonEl.addClass('saga-maps-import-image-action'); });
			},
			actions: () => [{ label: request.creation ? 'Use profile' : 'Accept profile', cta: true, ...(blocked() ? { disabled: request.generationRefusal ?? 'Resolve the issues above first.' } : {}),
				run: () => { if (blocked() || !dialog || dialog.closed) return; result = editor.draft(); dialog.close(); } }],
			onClose: () => { importing = false; resolve(result); } });
	});
}
/** What the statistics dialog shows: the statistics of `draft` (the profile being edited, or the accepted one) for this
 * ground and population, with the hinterland, the map's own countryside and the accepted districts where it has them. */
export type CityStatisticsRequest = Pick<CityProfileRequest, 'draft' | 'environment' | 'accepted' | 'lorePopulation' | 'ground' | 'countryside' | 'fabric'> & { /** `accepted`: the map's accepted profile, opened from its details; otherwise a draft being edited. */ subject?: 'draft' | 'accepted' };
/** The City statistics dialog, opened from the profile dialog or from the map's details. Read only: it changes nothing. */
export function showCityStatistics(app: App, request: CityStatisticsRequest): void {
	new (class extends Modal { onOpen(): void { this.modalEl.addClass('saga-maps-city-statistics-modal'); this.titleEl.setText('City statistics'); writeStatistics(this.contentEl.createDiv('saga-maps-city-statistics'), request); } })(app).open();
}
export function writeStatistics(el: HTMLElement, request: CityStatisticsRequest): void {
	const draft = request.draft;
	const s = cityStatistics(draft.seed, draft.profile, effectivePopulation(draft.profile, request.lorePopulation), request.environment);
	const accepted = request.subject === 'accepted';
	el.createEl('h4', { text: accepted ? 'Statistics of the accepted profile' : 'Statistics for this draft' });
	el.createEl('p', { cls: 'saga-maps-muted', text: `Aggregate estimates for ${accepted ? 'the profile accepted for this map' : 'the profile as drafted, saved when it is accepted'}. They list no inhabitants, households or occupants.` });
	const section = (title: string, rows: readonly (readonly [string, string])[]) => { const box = el.createDiv('saga-maps-city-statistics-group'); box.createEl('h5', { text: title });
		const list = box.createEl('dl'); for (const [name, value] of rows) { list.createEl('dt', { text: name }); list.createEl('dd', { text: value }); } };
	const counted = (values: Record<string, number>) => Object.entries(values).map(([name, value]) => [words(name), number(value)] as const);
	section('Size', [['Population', number(s.population)], ['Households', `${number(s.households)} (about ${number(s.householdSize)} people each)`], ['Dwellings', `${number(s.dwellings)} (housing for ${number(s.housingCapacity)})`],
		['Built-up area', `${number(s.builtUpKm2)} km²`], ['Density', `${number(s.density)} people per km²`]]);
	section('Districts', s.districts.map(district => [`${words(district.role)} district`, `${number(district.population)} people, ${district.prosperity}`] as const));
	section(`Occupations (${number(s.workforce)} workers)`, counted(s.occupations));
	section('Major industries', s.industries.map(industry => [words(industry.id), `${number(industry.workers)} workers`] as const));
	section('Commercial', counted(s.requirements.commercial)); section('Civic', counted(s.requirements.civic)); section('Religious', counted(s.requirements.religious)); section('Military', counted(s.requirements.military));
	section('Food', [['Grain a year', `${number(s.food.grainTonnes)} t`], ['Farmland needed', `${number(s.food.farmlandKm2)} km²`], ['Grown locally', `${Math.round(s.food.localShare * 100)}%`], ['Imported', `${number(s.food.importTonnes)} t`], ...(s.food.surplusTonnes ? [['Surplus', `${number(s.food.surplusTonnes)} t`] as const] : [])]);
	// The hinterland is derived from the statistics above and never saved: what the City's own countryside must supply, by use.
	const need = hinterlandDemand(s, draft.profile, request.environment), land = request.countryside, of = (have: number, wanted: number) => `${number(have)} km²${wanted > 0 ? `, ${(Math.min(1, have / wanted) * 100).toFixed(have / wanted < .1 ? 1 : 0)}% of the need` : ''}`;
	section('Hinterland', [['Field system', `${words(need.system)}${draft.profile.fieldSystem && draft.profile.fieldSystem !== 'automatic' ? '' : ' (automatic)'}`], ['Arable', `${number(need.km2.arable)} km², ${Math.round(need.fallow * 100)}% of it fallow`], ['Meadow and pasture', `${number(need.km2.pasture)} km²`],
		['Woodland for fuel and timber', `${number(need.km2.woodland)} km²`], ['Gardens and orchards', `${number(need.km2.gardens)} km²`], ['Roads, water and rough ground', `${number(need.km2.waste)} km²`], ['Whole hinterland', `${number(need.totalKm2)} km², about ${number(need.radiusKm)} km around the City`]]);
	if (land) section('Countryside on this map', [['Arable', `${of(land.km2.arable, need.km2.arable)}${Object.keys(land.systems).length ? ` (${Object.keys(land.systems).map(words).join(', ').toLowerCase()})` : ''}`], ['Meadow and pasture', of(land.km2.pasture, need.km2.pasture)], ['Woodland', of(land.km2.woodland, need.km2.woodland)],
		['Market gardens and orchards', of(land.km2.gardens, need.km2.gardens)], ['Share of the hinterland this map holds', `${(Math.min(1, (land.cultivatedKm2 + land.km2.woodland) / Math.max(1e-9, need.totalKm2 - need.km2.waste)) * 100).toFixed(1)}%`]]);
	section('Buildings by function', counted(s.buildings));
	if (accepted && request.fabric) section('Buildings drawn on this map', [['Buildings', number(request.fabric.buildings)], ['Residential buildings', number(request.fabric.byFunction.residential ?? 0)]]);
	el.createEl('p', { cls: 'saga-maps-muted', text: 'Dwellings are housing units. A building can contain several dwellings; the profile estimates the required buildings separately.' });
	if (drawnBuildings(draft.profile, s.buildings.residential) !== s.buildings.residential) el.createEl('p', { cls: 'saga-maps-muted', text: `In the ${cityChoiceLabel('theme', themeOf(draft.profile))} theme a courtyard house is the home of several households, so the map draws about ${number(drawnBuildings(draft.profile, s.buildings.residential))} homes for the ${number(s.buildings.residential)} residential buildings above. Population and estimates are the same in every theme.` });
	const ground = request.ground;
	if (ground && ground.state !== 'none') section('Accepted districts on the map', ground.state === 'review' ? [['Streets and districts', 'Drawn for other districts than the accepted profile has. Generate that layer to apply the profile.']]
		: [...ground.districts.map(district => [`${words(district.role)} district`, `${district.neighbourhoods ? `${number(district.neighbourhoods)} neighbourhoods, ` : ''}${number(district.blocks)} blocks on ${number(district.areaKm2)} km²`] as const), ['Developed ground', `${number(ground.builtUpKm2 * 100)} ha / ${number((request.accepted?.statistics.builtUpKm2 ?? 0) * 100)} ha target`] as const]);
}
