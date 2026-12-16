import type { TFile } from 'obsidian';
import type SagaPlugin from '../../main';
import { openContainingLocationMap } from './maps-location-ui';
import { readGeographyField } from './geography';
import { scaleForLocation } from '../maps-contracts';
import type { MapsOwnerScope } from '../storage/maps-owner';
import type { MapRecordSnapshot, MapSnapshot } from '../storage/maps-storage';
import type { GenerationOptions } from '../landscape/maps-generator';
import { reviewCityCreation } from '../city/configuration/maps-city-creation-modal';
import { editVillageProfile } from '../village/maps-village-profile-modal';
import { confirmMapsAction } from '../rendering/maps-modals';
import { configureStandaloneSettlement } from '../configuration/maps-configuration-dialogs';
import { isVillageMap, villageEffectivePopulation, villagePopulation, type VillageRecord } from '../village/maps-village';

/** A City or Village primary opened from its Location is an empty map until a source is chosen there, as every other map is. Generating
 * it reviews and makes it in place, keeping its identity: on one Region placement as that Region's linked child, through the guarded
 * child-map flow the Region itself uses; otherwise standalone on its own ground (Step 7A). Null when the review is cancelled. */
export async function generateSettlementMap(plugin: SagaPlugin, owner: MapsOwnerScope, file: TFile, empty: MapSnapshot, current: () => boolean, options: GenerationOptions): Promise<MapSnapshot | null> {
	const village = isVillageMap(empty.document), { placements } = await plugin.maps.geographyInfo(owner, file.path), hierarchy = await plugin.maps.hierarchyInfo(owner);
	const regions = placements.filter(placement => placement.state !== 'unplaced' && hierarchy.maps.find(map => map.mapId === placement.mapId)?.scale === 'region');
	if (regions.length !== 1) return plugin.mapsLore.standaloneSettlementMap(owner, file, options, current, { configure: request => configureStandaloneSettlement(plugin.app, request) }, empty);
	const parent = await plugin.maps.load(owner, regions[0]!.mapId), object = parent.document.objects.find(item => item.lorePath === file.path && item.geometry?.type === 'point');
	if (!object || !current()) throw new Error('This Location’s Region placement changed. Review it and try again; nothing was created.');
	const accepted = await plugin.mapsLore.childMap(owner, parent, object.id, true, `${parent.document.generator.seed}:${object.id}`, options, current,
		{ replaceEmpty: empty, ...(village ? { reviewVillageProfile: request => editVillageProfile(plugin.app, request) } : { reviewProfile: request => reviewCityCreation(plugin.app, request) }) });
	return accepted === parent ? null : plugin.maps.load(owner, empty.document.mapId);
}
/** A new Village's first request, before any review: automatic choices and the population Lore states, or the default. */
export function firstVillageRecord(reading: ReturnType<typeof readGeographyField>): VillageRecord {
	const population = villagePopulation(undefined, reading), record: VillageRecord = { version: 1, profile: { form: null, livelihood: null, supporting: null }, population, provisionalPopulation: population.value,
		/* A placeholder point, as an unlinked Village needs one; generation founds it on its ground. */ localPoint: [.5, .5] };
	return { ...record, population: villageEffectivePopulation(record, reading.state === 'valid' && typeof reading.value === 'number' ? reading.value : undefined) };
}

const stillOwner = (plugin: SagaPlugin, owner: MapsOwnerScope) => () => { const now = plugin.getMapsOwner(); return now.status === 'ready' && JSON.stringify(now.owner) === JSON.stringify(owner); };
function readyOwner(plugin: SagaPlugin): MapsOwnerScope {
	const owner = plugin.getMapsOwner();
	if (owner.status !== 'ready') throw new Error(owner.message);
	return owner.owner;
}
/** Choosing a position needs a map to look at, so nothing is written until the leaf's Place here. */
export async function locateOnAtlas(plugin: SagaPlugin, file: TFile): Promise<void> {
	await plugin.geography.eligible(file);
	await plugin.openAtlas(readyOwner(plugin), { locate: file.path });
}
export async function showOnAtlas(plugin: SagaPlugin, file: TFile): Promise<void> { await plugin.openAtlas(readyOwner(plugin), { focus: file.path }); }
/** Only a map a source has filled needs a warning: it survives, but can't be reached from here on. */
export async function confirmAtlasOverOwnMap(plugin: SagaPlugin, owner: MapsOwnerScope, file: TFile): Promise<boolean> {
	return !await plugin.maps.holdsOwnMap(owner, file.path) || confirmMapsAction(plugin.app, 'Use the atlas', `${file.basename}’s own map stays saved, but it can’t be opened while the atlas is its primary map. To get back to it, stop using the atlas in ${file.basename}’s Lore panel.`, 'Use the atlas');
}
async function confirmStopUsingAtlas(plugin: SagaPlugin, owner: MapsOwnerScope, file: TFile): Promise<boolean> {
	const own = (await plugin.maps.geographyInfo(owner, file.path)).primary;
	return confirmMapsAction(plugin.app, 'Stop using the atlas', `${file.basename} ${own ? 'goes back to its own map' : 'will have no primary map until you choose a source for it'}. Its place on the atlas is kept.`, 'Stop using');
}
export async function setAtlasPrimary(plugin: SagaPlugin, file: TFile, primary: boolean): Promise<void> {
	const owner = readyOwner(plugin);
	if (primary ? !await confirmAtlasOverOwnMap(plugin, owner, file) : !await confirmStopUsingAtlas(plugin, owner, file)) return;
	await plugin.maps.setAtlasPrimary(owner, file.path, primary, stillOwner(plugin, owner));
}
/** Takes a path because a Location whose note is gone can still be removed, and asks just the same. */
export async function removeFromAtlas(plugin: SagaPlugin, lorePath: string): Promise<void> {
	const owner = readyOwner(plugin), name = lorePath.replace(/\.md$/u, '').split('/').pop() ?? lorePath;
	if (!await confirmMapsAction(plugin.app, 'Remove from atlas', `Forget where ${name} is on the atlas? The note and any other map stay as they are.`, 'Remove')) return;
	await plugin.maps.removeFromAtlas(owner, lorePath, stillOwner(plugin, owner));
}
export async function removeOwnerAtlas(plugin: SagaPlugin): Promise<void> {
	const owner = readyOwner(plugin), atlas = await plugin.maps.atlas(owner);
	if (!atlas) throw new Error('This project has no atlas.');
	const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`, { locations, areas = [], routes = [] } = atlas.document;
	if (!await confirmMapsAction(plugin.app, 'Remove geographical atlas', `Delete this atlas, with its ${plural(locations.length, 'location position')}, ${plural(areas.length, 'area')} and ${plural(routes.length, 'route')}? Lore notes and other maps stay as they are. Journeys assigned to its routes will ask for review. Open atlas tabs will show an empty atlas.`, 'Delete atlas')) return;
	await plugin.maps.removeAtlas(owner, stillOwner(plugin, owner));
}

/** The Geography primary-map action, shared with the native Location header. */
export async function openPrimaryLocationMap(plugin: SagaPlugin, file: TFile): Promise<void> {
	const owner = plugin.getMapsOwner();
	if (owner.status !== 'ready') throw new Error(owner.message);
	await plugin.geography.eligible(file);
	const authoritative = await plugin.lorePreparation.readAuthoritative(file);
	const kind = readGeographyField(authoritative, 'kind');
	if (kind.state === 'valid' && (kind.value === 'Site' || kind.value === 'Natural feature')) { await openContainingLocationMap(plugin, file); return; }
	const atlas = await plugin.maps.atlasInfo(owner.owner, file.path);
	if (atlas?.primary) { await plugin.openAtlas(owner.owner, atlas.focus ? { focus: file.path } : { locate: file.path, primary: true }); return; }
	// A Village map is a settlement-scale map, made like a City's from the Region that holds it.
	const village = kind.state === 'valid' && kind.value === 'Village', scale = village ? 'city' : scaleForLocation(kind.value);
	const catalog = JSON.stringify(plugin.getActiveLoreCatalog()), guard = plugin.lorePreparation.guardAuthoritative(file, authoritative);
	const resolve = async (stillOpen: () => boolean): Promise<string | null> => {
		const current = () => stillOpen() && guard() && catalog === JSON.stringify(plugin.getActiveLoreCatalog())
			&& JSON.stringify(plugin.getMapsOwner()) === JSON.stringify(owner);
		if (!current()) throw new Error('Location or map owner changed. Review and try again.');
		const { primary } = await plugin.maps.geographyInfo(owner.owner, file.path);
		if (!current()) throw new Error('Location or map owner changed. Review and try again.');
		if (!primary && (kind.state !== 'valid' || !scale)) throw new Error('Set this location’s kind to Region, Country, Continent, World, City or Village before creating a map.');
		let snapshot: typeof primary | MapRecordSnapshot = primary;
		// Every new map, a City's and a Village's included, starts as an empty frame; its source is chosen in the map itself.
		if (!snapshot) snapshot = await plugin.maps.create(owner.owner, file.path, crypto.randomUUID(), current, scale ?? 'region', village ? firstVillageRecord(readGeographyField(authoritative, 'population')) : undefined);
		if (!snapshot) return null;
		if (!current()) throw new Error('Location or map owner changed. Review and try again.');
		return 'mapId' in snapshot ? snapshot.mapId : snapshot.document.mapId;
	};
	// Every map opens its tab at once and is looked up (or created empty) in the new leaf, so cold owner validation has a visible loading state.
	await plugin.openMap(resolve, owner.owner, village ? 'village' : scale === 'city' ? 'city' : 'landscape');
}
