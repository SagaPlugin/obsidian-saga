import { Notice, Setting, type App } from 'obsidian';
import type { MapDocument } from '../maps-model';
import { writeVillageStatistics } from './maps-village-statistics-modal';
import { VILLAGE_CHOICES, villageEffectivePopulation, villageFrameKm, validateVillageRecord, type VillageParameter, type VillageProfile, type VillageRecord } from './maps-village';
import { editVillageParameter, suggestVillageRecord, villageCreationLink, villageProfileContext } from './maps-village-profile';
import { card, information, openConfiguration, type ConfigurationDialog, type ConfigurationSection } from '../configuration/maps-configuration-modal';

const LABELS: Record<VillageParameter, string> = { form: 'Settlement form', livelihood: 'Primary livelihood', supporting: 'Supporting activity', compactness: 'Cluster compactness', dispersion: 'Satellite dispersion', age: 'Development history', prosperity: 'Building character', countryside: 'Surroundings', palisade: 'Palisade', core: 'Village core' };
const HELP: Record<VillageParameter, string> = {
	form: 'How the village is laid out. Clustered: homes along streets that follow the ground. Linear: one long street. Green: homes round a central green. Dispersed: a small main cluster with hamlets and outlying farms. Planned: a straight street, parallel back lanes and even plots.',
	livelihood: 'What most people live by. It decides the work places, the homes and how the land is used: farming villages plough most of it, pastoral ones keep hedged closes and wide grazing, mining and fishing villages have few fields and rough heath, forestry villages work the woods round them. Fishing needs a usable shore; generation refuses ground without one.',
	supporting: 'A second activity at a smaller scale. It adds its own work place and changes some of the land, for example closes for grazing or heath round a mine. It must differ from the primary livelihood.',
	compactness: 'How closely homes stand together: the space between them, the width of their plots and the size of their gardens. Satellite dispersion is a separate choice.',
	dispersion: 'Whether some of the households live in satellite hamlets with their own lanes. Difficult ground can limit how many are reached.',
	age: 'How long the village has been settled. In a Young one most homes have a plot of their own; in an Old one plots have been divided and more homes share yards.',
	prosperity: 'How well off the village is: its roofs, gardens, fences and walls, yards and outbuildings. Modest is mostly thatch and vegetable patches, Comfortable adds kitchen gardens, orchards and fences, Wealthy adds tile and slate, garden walls and formal gardens. Roads, plots, homes and the number of households stay the same.',
	countryside: 'The land round the village. Near frames it closely, among hedged closes with fewer open fields. Productive shows a wider map with large open fields. Regenerate the map to apply it. Population, compactness, dispersion and form also affect the size of the map.',
	palisade: 'A timber wall with a bank, a ditch and road gates. It encloses the whole village where one line can, otherwise its core, with the other homes outside. It can cross a stream. Messages says so when no safe line exists.',
	core: 'Natural lets homes spread as the ground suggests. Dense packs them round the centre on narrower plots and shared yards. Works with every settlement form.',
};
/** Choices whose word alone does not tell them apart. */
const CHOICE_LABELS: Partial<Record<VillageParameter, Record<string, string>>> = { countryside: { near: 'Near (hedged closes)', productive: 'Productive (open fields)' } };
/** What Automatic comes to for this profile, so choosing the same value by hand is no surprise. */
export function villageAutomatic(key: VillageParameter, profile: VillageProfile, population: number, roads: boolean): string {
	const livelihood = profile.livelihood ?? 'agriculture', form = profile.form ?? (livelihood === 'pastoral' ? 'dispersed' : livelihood === 'fishing' || livelihood === 'forestry' || livelihood === 'trade' && roads ? 'linear' : 'clustered');
	return key === 'form' ? words(form) : key === 'livelihood' ? 'Agriculture' : form === 'dispersed' || population >= 1000 ? 'by size' : 'None';
}
/** What the other choices of this profile do to a parameter: where one limits it or changes what it applies to. Shown under
 * the parameter's row, so a choice that cannot act fully is never silent. An ordinary profile shows none. */
export function villageProfileNotes(profile: VillageProfile, population: number): Partial<Record<VillageParameter, string>> {
	const notes: Partial<Record<VillageParameter, string>> = {}, scattered = profile.form === 'dispersed';
	if (profile.livelihood === 'religious' && population < 60) notes.livelihood = 'Too few people for a religious house: the village has a chapel.';
	if (profile.supporting === 'religious' && population < 120) notes.supporting = 'Too few people for a religious house: the village has a chapel.';
	if (profile.palisade === 'timber' && (profile.compactness === 'open' || profile.dispersion === 'many' || scattered)) notes.palisade = 'Encloses the core only: the rest of this village is spread out.';
	if (profile.core === 'dense' && (scattered || profile.dispersion === 'many')) notes.core = 'Applies to the main cluster; hamlets and farms stay apart.';
	if (profile.dispersion === 'none' && profile.livelihood === 'mixed') notes.dispersion = 'A mixed village keeps one hamlet at its second work place.';
	else if (profile.dispersion === 'none' && scattered) notes.dispersion = 'Without hamlets, only outlying farms are dispersed.';
	if (profile.countryside === 'near' && villageFrameKm(population, profile)[1] === villageFrameKm(population, { ...profile, countryside: 'productive' })[1]) notes.countryside = 'The map is already at its smallest size: this changes the land only.';
	return notes;
}
/** The Village parameters' sections of the Map configuration dialog, in the order the dialog shows them. */
const SECTIONS: readonly { id: string; label: string; icon: string; cards: readonly { title: string; icon: string; parameters: readonly VillageParameter[] }[] }[] = [
	{ id: 'village-population', label: 'Population', icon: 'users', cards: [] },
	{ id: 'village-settlement', label: 'Settlement', icon: 'house', cards: [{ title: 'Form', icon: 'layout-grid', parameters: ['form', 'compactness', 'dispersion', 'core', 'palisade'] }] },
	{ id: 'village-economy', label: 'Economy', icon: 'wheat', cards: [{ title: 'Livelihood', icon: 'wheat', parameters: ['livelihood', 'supporting'] }] },
	{ id: 'village-character', label: 'Character', icon: 'landmark', cards: [{ title: 'Development and buildings', icon: 'landmark', parameters: ['age', 'prosperity'] }] },
	{ id: 'village-surroundings', label: 'Surroundings', icon: 'trees', cards: [{ title: 'Surroundings', icon: 'trees', parameters: ['countryside'] }] }];
function words(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }
const DEFAULTS: Partial<Record<VillageParameter, string>> = { supporting: 'none', palisade: 'none', core: 'natural', compactness: 'balanced', age: 'established', prosperity: 'modest', countryside: 'productive' };
const SIZES = [{id:'hamlet',label:'Hamlet',people:100,max:249},{id:'small',label:'Small village',people:350,max:499},{id:'village',label:'Village',people:1000,max:2000},{id:'large',label:'Large village',people:3500,max:5000},{id:'exceptional',label:'Exceptional village',people:7500,max:10000}] as const;
export interface VillageProfileRequest {
	title:string;seed:string;record:VillageRecord;document:MapDocument;lorePopulation?:number;populationWarning?:string;
	creation?:{parent:MapDocument;objectId:string};parent?:MapDocument;
	importImage?:(anchor?:HTMLElement,stillOpen?:()=>boolean)=>Promise<boolean>; useAtlas?:()=>void; generationRefusal?:string; initialCreation?:boolean;
	/** First review of a standalone Village (Step 7A): suggested like a new linked one; its terrain is chosen with it. */ standalone?:boolean;
}
/** One Village request draft as the dialog edits it. Population is editable unless Lore overrides it. */
export interface VillageEditor { draft(): VillageRecord; set(next: VillageRecord): void; change(key: string, action: () => VillageRecord): void; }
export function villageEditor(request: VillageProfileRequest, refresh: (focus: string) => void): VillageEditor {
	let draft = (() => { const r = structuredClone(request.record); r.provisionalPopulation ??= r.population.value; r.population = villageEffectivePopulation(r, request.lorePopulation);
		return request.creation || request.standalone ? suggestVillageRecord(r, request.seed, villageProfileContext(request.document, r.population.value)) : r; })();
	const settle = (r: VillageRecord) => { r.population = villageEffectivePopulation(r, request.lorePopulation); validateVillageRecord(r); return r; };
	return { draft: () => draft, set: next => { draft = settle(next); }, change: (key, action) => {
		try { draft = settle(action()); } catch (error) { new Notice(error instanceof Error ? error.message.replace(/^Map needs repair: Village request /u, 'Village parameters: ') : 'That value is unavailable.'); }
		refresh(`data-village-focus=${key}`);
	} };
}
/** The requested frame of a linked Village for this draft, or why there is none. */
export function villageFrame(request: VillageProfileRequest, draft: VillageRecord): { km: readonly number[] | null; issue: string } | null {
	const parent = request.creation?.parent ?? request.parent, objectId = request.creation?.objectId ?? request.document.generator.v2?.inherited?.parentObjectId;
	if (!parent || !objectId) return null;
	try { const link = villageCreationLink(parent, objectId, draft); if (!link) throw new Error('The Region point is unavailable.'); return { km: link.transform.childKm, issue: '' }; }
	catch (error) { return { km: null, issue: error instanceof Error ? error.message : 'Frame unavailable.' }; }
}
/** The parameters that differ from the accepted request, as `Label: before → after`. */
export function villageChanges(before: VillageRecord, after: VillageRecord): string[] {
	const lines: string[] = [], show = (value: string | null | undefined) => value === null || value === undefined ? 'Automatic' : words(value);
	if (before.population.value !== after.population.value) lines.push(`Population: ${before.population.value.toLocaleString()} → ${after.population.value.toLocaleString()}`);
	for (const key of Object.keys(VILLAGE_CHOICES) as VillageParameter[]) if ((before.profile[key] ?? null) !== (after.profile[key] ?? null)) lines.push(`${LABELS[key]}: ${show(before.profile[key])} → ${show(after.profile[key])}`);
	if ((before.detailSalt ?? 0) !== (after.detailSalt ?? 0)) lines.push('Visual detail: rerolled');
	if (!lines.length && JSON.stringify(before.locked ?? []) !== JSON.stringify(after.locked ?? [])) lines.push('Village parameters: locks changed');
	return lines;
}
export function villageStatus(request: VillageProfileRequest): { text: string; review?: boolean }[] {
	const lines: { text: string; review?: boolean }[] = [];
	if (request.populationWarning) lines.push({ review: true, text: request.populationWarning });
	if (request.generationRefusal) lines.push({ review: true, text: request.generationRefusal });
	return lines;
}
/** The Village parameters as dialog sections; Setting rows with information, lock and reroll per parameter. */
export function villageSections(request: VillageProfileRequest, editor: VillageEditor): ConfigurationSection[] {
	const fixed = request.lorePopulation !== undefined, context = () => villageProfileContext(request.document, editor.draft().population.value);
	const row = (el: HTMLElement, key: VillageParameter, note?: string) => {
		const r = editor.draft(), locked = r.locked?.includes(key) ?? false, line = new Setting(el).setName(LABELS[key]); information(line, LABELS[key], HELP[key]);
		line.addDropdown(d => { if (key === 'form' || key === 'livelihood' || key === 'dispersion') d.addOption('', `Automatic (${villageAutomatic(key, r.profile, r.population.value, context().roads)})`); for (const choice of VILLAGE_CHOICES[key]) d.addOption(choice, CHOICE_LABELS[key]?.[choice] ?? words(choice));
			d.setValue(r.profile[key] ?? DEFAULTS[key] ?? ''); d.selectEl.setAttribute('data-village-focus', key); d.selectEl.setAttribute('aria-label', LABELS[key]); d.onChange(value => editor.change(key, () => editVillageParameter(editor.draft(), key, value))); });
		line.addExtraButton(b => { b.setIcon(locked ? 'lock' : 'lock-open').setTooltip(`${locked ? 'Unlock' : 'Lock'} ${LABELS[key].toLowerCase()}`).onClick(() => editor.change(`lock:${key}`, () => ({ ...editor.draft(), locked: locked ? (editor.draft().locked ?? []).filter(k => k !== key) : [...(editor.draft().locked ?? []), key] })));
			b.extraSettingsEl.setAttribute('aria-pressed', String(locked)); b.extraSettingsEl.setAttribute('data-village-focus', `lock:${key}`); });
		line.addExtraButton(b => { b.setIcon('dices').setTooltip(`Reroll ${LABELS[key].toLowerCase()}`).setDisabled(locked).onClick(() => editor.change(`reroll:${key}`, () => suggestVillageRecord(editor.draft(), request.seed, context(), key))); b.extraSettingsEl.setAttribute('data-village-focus', `reroll:${key}`); });
		if (note) el.createDiv({ cls: 'saga-maps-muted saga-maps-city-parameter-note', text: note });
	};
	const sections: ConfigurationSection[] = SECTIONS.map(section => ({ id: section.id, label: section.label, icon: section.icon,
		render: el => {
			const r = editor.draft();
			if (section.id === 'village-population') {

				const body = card(el, { title: 'Size', icon: 'users' }), population = new Setting(body).setName('Population');
				information(population, 'Population', `Choose a size preset or enter 1–10,000 people. This provisional population belongs to the map. Valid Population in the Location Lore note takes precedence without replacing the provisional value.${fixed ? ` Lore sets ${r.population.value.toLocaleString()}; the provisional value is ${r.provisionalPopulation!.toLocaleString()}.` : ''}${request.populationWarning ? ` ${request.populationWarning}` : ''} Population sizes accommodation demand and the requested map frame. Accepting saves the choice; generation applies structural changes. Lore is never edited here.`);
				let preset: HTMLSelectElement | null = null;
				population.addDropdown(d => { for (const size of SIZES) d.addOption(size.id, size.label); d.setValue(SIZES.find(s => r.population.value <= s.max)?.id ?? 'exceptional').setDisabled(fixed)
					.onChange(value => editor.change('size', () => ({ ...editor.draft(), provisionalPopulation: SIZES.find(s => s.id === value)!.people }))); d.selectEl.setAttribute('aria-label', 'Size preset'); d.selectEl.setAttribute('data-village-focus', 'size'); preset = d.selectEl; });
				population.addText(t => { t.setValue(String(r.population.value)).setDisabled(fixed); const input = t.inputEl; input.type = 'number'; input.min = '1'; input.max = '10000'; input.step = '1'; input.setAttribute('aria-label', 'Population'); input.setAttribute('data-village-focus', 'population');
					// Updated in place, never redrawn: the edit commits when focus leaves the field, and a pointer already on Accept must still click it.
					input.addEventListener('change', () => {
						try { editor.set({ ...editor.draft(), provisionalPopulation: input.value === '' ? NaN : Number(input.value) }); } catch (error) { new Notice(error instanceof Error ? error.message.replace(/^Map needs repair: Village request /u, 'Village parameters: ') : 'That value is unavailable.'); }
						input.value = String(editor.draft().population.value); if (preset) preset.value = SIZES.find(s => editor.draft().population.value <= s.max)?.id ?? 'exceptional';
					}); });
			}
			const notes = villageProfileNotes(r.profile, r.population.value);
			let body = el; for (const group of section.cards) { body = card(el, { title: group.title, icon: group.icon }); for (const key of group.parameters) row(body, key, notes[key]); }
			if (section.id === 'village-surroundings') { const frame = villageFrame(request, r); if (frame) { const line = new Setting(body).setName('Frame');
				information(line, 'Frame', 'The requested frame follows population, compactness, dispersion, form and Surroundings, fitted to the Region ground. Regenerate applies a required frame change automatically, including all physical layers. Kept Locations retain physical positions; an out-of-frame conflict refuses the resize.');
				if (frame.km) line.controlEl.createSpan({ text: `${frame.km.join(' × ')} km` }); else line.setDesc(frame.issue); } }
		},
		randomize: () => { for (const key of section.id === 'village-population' ? [] as VillageParameter[] : section.cards.flatMap(group => group.parameters)) if (!editor.draft().locked?.includes(key)) editor.set(suggestVillageRecord(editor.draft(), request.seed, context(), key)); } }));
	sections.push({ id: 'statistics', label: 'Statistics', icon: 'bar-chart-2', lazy: true, render: (el, signal) => writeVillageStatistics(el.createDiv(), editor.draft(), request.document, signal) });
	return sections;
}
/** The Visual detail control, shown under Generation: roofs, gardens and yard objects on the same roads, parcels and footprints. */
export function villageDetailRow(el: HTMLElement, editor: VillageEditor): void {
	const detail = new Setting(el).setName('Visual detail');
	information(detail, 'Visual detail', 'Changes roof materials, gardens, field detail, vegetation and yard objects on the same roads, plots and homes. Reroll changes this draft; accepting redraws it immediately without regenerating the village. Cancel discards it.');
	detail.addButton(b => { b.setButtonText('Reroll detail').onClick(() => editor.change('detail', () => ({ ...editor.draft(), detailSalt: ((editor.draft().detailSalt ?? 0) + 1) >>> 0 }))); b.buttonEl.setAttribute('data-village-focus', 'detail'); });
}
export function rerollVillage(request: VillageProfileRequest, editor: VillageEditor): void { editor.set(suggestVillageRecord(editor.draft(), request.seed, villageProfileContext(request.document, editor.draft().population.value))); }
/** The Village parameters of one map, edited as a draft in the Map configuration dialog. Linked creation reviews the fitted frame
 * before Generate and bind; editing an existing map accepts directly. Resolves with the record to accept, or null. */
export function editVillageProfile(app:App,request:VillageProfileRequest):Promise<VillageRecord|null> {
	return new Promise(resolve=>{
		let result:VillageRecord|null=null,importing=false,dialog:ConfigurationDialog|null=null;
		const editor=villageEditor(request,focus=>dialog?.refresh(focus));
		const frameIssue=()=>villageFrame(request,editor.draft())?.issue??'';
		const blocked=()=>importing||!!request.generationRefusal||!!frameIssue();
		const label=request.standalone?'Use parameters':request.creation||request.initialCreation?'Generate and bind':'Accept parameters';
		dialog=openConfiguration(app,{title:request.title,kind:'Village',modalClass:['saga-maps-city-profile-modal','saga-maps-village-profile-modal'],footerClass:'saga-maps-village-parameters-footer',
			sections:()=>{const sections=villageSections(request,editor);return[...sections.slice(0,-1),{id:'generation',label:'Generation',icon:'sparkles',render:el=>villageDetailRow(card(el,{title:'Generation',icon:'sparkles',description:'Changes that redraw without a structural regeneration.'}),editor)},sections.at(-1)!];},
			status:()=>villageStatus(request),randomizeAll:()=>rerollVillage(request,editor),
			...(request.creation?{review:()=>{const frame=villageFrame(request,editor.draft());return{changes:villageChanges(request.record,editor.draft()),
				effects:[`Generates a Village map of ${request.title} on its Region’s ground${frame?.km?`, ${frame.km.join(' × ')} km`:''}, and binds it to its point there. Lore and the Region’s geometry are preserved.`],issues:[frame?.issue,request.generationRefusal].filter((issue):issue is string=>!!issue)};}}:{}),
			leading:(footer,open)=>{
				if(!(request.creation||request.initialCreation||request.standalone)||!request.importImage)return;
				footer.controlEl.addClass('saga-maps-import-image-footer');
				if(request.useAtlas)footer.addButton(b=>{b.setButtonText('Use atlas').onClick(()=>{if(importing||open.closed)return;request.useAtlas!();open.close();});});
				footer.addButton(b=>{b.setButtonText('Import image').setDisabled(importing).onClick(()=>{if(importing||open.closed)return;importing=true;open.refresh();void request.importImage!(b.buttonEl,()=>!open.closed&&importing).then(imported=>{if(imported&&!open.closed)open.close();}).catch(error=>{if(!open.closed)new Notice(error instanceof Error?error.message:'Image import failed.');}).finally(()=>{importing=false;if(!open.closed)open.refresh();});});b.buttonEl.addClass('saga-maps-import-image-action');});
			},
			actions:()=>[{label,cta:true,...(blocked()?{disabled:request.generationRefusal||frameIssue()||'An image import is in progress.'}:{}),run:()=>{if(blocked()||!dialog||dialog.closed)return;result=editor.draft();dialog.close();}}],
			onClose:()=>{importing=false;resolve(result);}});
	});
}
