import { Notice, type App } from 'obsidian';
import type { CityCreationChoice, CityCreationReview } from '../../locations/maps-lore';
import { cityProfileChanges, cityProfileEditor, cityProfileSections, rerollCityProfile, type CityProfileRequest } from './maps-city-profile-modal';
import { card, openConfiguration, type ConfigurationDialog } from '../../configuration/maps-configuration-modal';
import { planCityCreation } from '../../landscape/maps-v2-inheritance';
import { cityCapabilities } from '../engine/maps-city-lab-profile';
import type { CityProfileDraft } from '../maps-city-profile';

/** The same initial profile and frame review for Region and Geography entry points, in one Map configuration dialog: the profile
 * is configured, and the review states both frames it gives and generates the chosen one. All state remains a private draft. */
export function reviewCityCreation(app: App, request: CityCreationReview): Promise<CityCreationChoice | null> {
	const { settlement, environment, lorePopulation, parent, objectId, seed, title } = request;
	const assess = (draft: CityProfileDraft, surroundings: boolean) => {
		const proposed = planCityCreation(parent, objectId, seed, { profile: draft, surroundings, ...(lorePopulation === undefined ? {} : { population: lorePopulation }) });
		const land = proposed?.link.inherited.anchors.find(a => a.ref.type === 'land')?.geometry, lake = proposed?.link.inherited.anchors.find(a => a.ref.type === 'lake')?.geometry;
		return { proposed, capability: cityCapabilities({ profile: draft.profile, ...(proposed ? { extent: proposed.link.recipe.extent } : {}), geography: { linked: !!proposed,
			coast: land?.shape === 'field' && land.samples.some(s => s.value <= 0), lake: lake?.shape === 'field' && lake.samples.some(s => s.value > 0) || !!proposed?.link.inherited.anchors.some(a => a.ref.type === 'lake-body'),
			river: !!proposed?.link.inherited.anchors.some(a => a.ref.type === 'river') } }) };
	};
	const profileRequest: CityProfileRequest = { title, creation: true, draft: { seed: settlement.seed, roll: settlement.roll, profile: settlement.profile, locked: settlement.locked }, accepted: null,
		review: { state: 'none', population: settlement.statistics.population, explicit: lorePopulation !== undefined, reasons: [] }, environment,
		capabilities: draft => { const around = assess(draft, true).capability, alone = assess(draft, false).capability; return around.issues.length ? alone : around; }, ...(lorePopulation === undefined ? {} : { lorePopulation }) };
	return new Promise(resolve => {
		let result: CityCreationChoice | null = null, importing = false, dialog: ConfigurationDialog | null = null;
		const editor = cityProfileEditor(profileRequest, focus => dialog?.refresh(focus)), size = (km: readonly number[]) => km.map(value => value.toLocaleString()).join(' × ');
		const frames = () => { const draft = editor.draft(), around = assess(draft, true), alone = assess(draft, false); return { around, alone }; };
		const choose = (surroundings: boolean) => { if (importing || !dialog || dialog.closed) return;
			const { around, alone } = frames(); if (!around.proposed || !alone.proposed) { new Notice('This City cannot be anchored on its Region map. Review its placement there; nothing was created.'); return; }
			result = { profile: editor.draft(), surroundings }; dialog.close(); };
		dialog = openConfiguration(app, { title, kind: 'City', modalClass: ['saga-maps-city-profile-modal'],
			sections: () => { const sections = cityProfileSections(profileRequest, editor), statistics = sections.pop()!;
				return [...sections, { id: 'generation', label: 'Generation', icon: 'sparkles', render: el => card(el, { title: 'Generation', icon: 'sparkles', description: 'The City is generated on its Region’s ground and stays linked to it.' })
					.createEl('p', { cls: 'saga-maps-muted', text: 'Its coast, relief, rivers, lakes, climate and inherited roads come from the Region; the City adds finer ground. The frame is chosen in the review.' }) }, statistics]; },
			status: () => { const issues = profileRequest.capabilities!(editor.draft()).issues;
				return [{ text: `Review the suggested profile for ${title}, then choose its frame. Nothing is created or saved until you generate.` }, ...(issues.length ? [{ review: true, text: issues.join(' ') }] : [])]; },
			randomizeAll: () => rerollCityProfile(profileRequest, editor),
			review: () => {
				const { around, alone } = frames(), issues = [...new Set([...around.capability.issues, ...alone.capability.issues])].filter(issue => around.capability.issues.includes(issue) && alone.capability.issues.includes(issue));
				return { changes: cityProfileChanges(profileRequest.draft, editor.draft()),
					effects: around.proposed && alone.proposed ? [`Generate a City map of ${title} on the same ground, sized for your reviewed City profile: ${size(around.proposed.link.transform.childKm)} km with the countryside around it, or ${size(alone.proposed.link.transform.childKm)} km for the City alone.`,
						'Its coast, relief, rivers, lakes, climate and inherited roads come from this Region; the City adds finer ground and stays linked. Unsupported geography still refuses without creating a map. The City remains a point here and claims no Region area. Lore and this map’s geometry are preserved.'] : [],
					issues: around.proposed && alone.proposed ? issues : ['This City cannot be anchored on its Region map. Review its placement there; nothing was created.', ...issues] };
			},
			leading: (footer, open) => {
				if (!request.importImage) return;
				footer.controlEl.addClass('saga-maps-import-image-footer');
				if (request.useAtlas) footer.addButton(button => { button.setButtonText('Use atlas').onClick(() => { if (importing || open.closed) return; request.useAtlas!(); open.close(); }); });
				footer.addButton(button => { button.setButtonText('Import image').setDisabled(importing).onClick(() => {
					if (importing || open.closed) return; importing = true; open.refresh();
					void request.importImage!(button.buttonEl, () => !open.closed && importing).then(imported => { if (imported && !open.closed) open.close(); }).catch(error => { if (!open.closed) new Notice(error instanceof Error ? error.message : 'Image import failed.'); })
						.finally(() => { importing = false; if (!open.closed) open.refresh(); }); }); button.buttonEl.addClass('saga-maps-import-image-action'); });
			},
			actions: () => { const { around, alone } = frames(), reason = (issues: readonly string[]) => importing ? 'An image import is in progress.' : issues.join(' ');
				return [{ label: 'Generate without surroundings', ...(reason(alone.capability.issues) ? { disabled: reason(alone.capability.issues) } : {}), run: () => choose(false) },
					{ label: 'Generate and bind', cta: true, ...(reason(around.capability.issues) ? { disabled: reason(around.capability.issues) } : {}), run: () => choose(true) }]; },
			onClose: () => { importing = false; resolve(result); } });
	});
}
