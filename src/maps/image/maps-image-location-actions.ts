import type { TFile } from 'obsidian';
import type SagaPlugin from '../../main';
import { readGeographyField } from '../locations/geography';
import { scaleForLocation } from '../maps-contracts';
import { chooseMapImage } from './maps-image-import-modal';
import type { MapsOwnerScope } from '../storage/maps-owner';
import type { MapSnapshot } from '../storage/maps-storage';
import type { ImageMapDocument } from './maps-image-model';
import { emptyMap } from '../maps-model';
import { cityEnvironment, suggestProfile } from '../city/maps-city-profile';
import { editCityProfile } from '../city/configuration/maps-city-profile-modal';
import { editVillageProfile } from '../village/maps-village-profile-modal';

/** Independent image creation shares the ordinary Lore/primary/owner authorities;
 * it deliberately performs no procedural Region-anchor preflight. */
export async function importLocationMapImage(plugin: SagaPlugin, owner: MapsOwnerScope, file: TFile, canProceed: () => boolean, anchor?: HTMLElement): Promise<MapSnapshot<ImageMapDocument> | null> {
	await plugin.geography.eligible(file);
	const source = await plugin.lorePreparation.readAuthoritative(file), guard = plugin.lorePreparation.guardAuthoritative(file, source);
	const kind = readGeographyField(source, 'kind'), village = kind.state === 'valid' && kind.value === 'Village', scale = village ? 'city' : scaleForLocation(kind.value);
	if (kind.state !== 'valid' || !scale) throw new Error('Set a supported map Location kind before importing an image.');
	const catalog = JSON.stringify(plugin.getActiveLoreCatalog()), project = plugin.settings.activeProjectId;
	const current = () => {
		const active = plugin.getMapsOwner(); return canProceed() && guard() && plugin.settings.activeProjectId === project && JSON.stringify(plugin.getActiveLoreCatalog()) === catalog
			&& active.status === 'ready' && JSON.stringify(active.owner) === JSON.stringify(owner);
	};
	if (!current()) throw new Error('Location or map owner changed before import.');
	const choice = await chooseMapImage(plugin.app, anchor); if (!choice) return null;
	try {
		if (!current() || !choice.current()) throw new Error('Location or image changed. Choose it again.');
		return await plugin.maps.importImage(owner, file.path, scale, choice.prepared, () => current() && choice.current(), village ? 'village' : undefined);
	} finally { choice.release(); }
}

/** The same first parameters dialogs remain available when procedural geography
 * is unavailable. Their generation action refuses; image eligibility is independent. */
export async function reviewIndependentSettlementImage(plugin: SagaPlugin, owner: MapsOwnerScope, file: TFile, kind: 'City' | 'Village', refusal: string, current: () => boolean, useAtlas?: () => void): Promise<MapSnapshot<ImageMapDocument> | null> {
	let imported: MapSnapshot<ImageMapDocument> | null = null;
	const importImage = async (anchor?: HTMLElement, stillOpen: () => boolean = () => true) => { imported = await importLocationMapImage(plugin, owner, file, () => current() && stillOpen(), anchor); return !!imported; };
	const document = emptyMap('city', { kind: owner.kind, id: owner.id }, file.path, crypto.randomUUID());
	const source = await plugin.lorePreparation.readAuthoritative(file), reading = readGeographyField(source, 'population');
	const population = reading.state === 'valid' && typeof reading.value === 'number' ? reading.value : undefined;
	if (kind === 'City') {
		const environment = cityEnvironment(document), draft = suggestProfile(document.generator.seed, environment, population ?? 1000, population);
		await editCityProfile(plugin.app, { title: file.basename, draft, accepted: null, review: { state: 'none', population: population ?? draft.profile.population, explicit: population !== undefined, reasons: [] }, environment, creation: true, lorePopulation: population, importImage, ...(useAtlas ? { useAtlas } : {}), generationRefusal: refusal });
	} else await editVillageProfile(plugin.app, { title: file.basename, seed: document.generator.seed, document, record: { version: 1, profile: { form: null, livelihood: null, supporting: null }, population: { value: population ?? 1000, source: population === undefined ? 'default' : 'lore' } }, lorePopulation: population, importImage, ...(useAtlas ? { useAtlas } : {}), generationRefusal: refusal, initialCreation: true });
	return imported;
}
