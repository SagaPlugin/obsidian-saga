import { readMapImage } from '../image/maps-image-assets';
import { imageAreaChildBoundary } from '../landscape/maps-v2-inheritance';
import { TFile, type App } from 'obsidian';
import { buildGeographyEdit, GeographyService, geographyType, readGeographyField, readGeographyFields, type GeographyReadings } from './geography';
import { loreTypeResolver, resolveLoreType, type LoreTypeCatalog } from '../../lore/types/lore-type-identity';
import { LoreApplicabilityPreparation } from '../../lore/lore-preparation';
import { type EffectiveLoreIndex, type LoreIndexChange } from '../../lore/lore-index';
import { areaKind, emptyMap, isEmptyLandscapeMap, isEmptySettlementMap, mapId, serializeMapRecord, type MapDocument, type MapGeometry, type MapPoint, type MapScale, type PlacementState } from '../maps-model';
import { MapsStorage, type MapRecordSnapshot, type MapSnapshot, type SharedNote } from '../storage/maps-storage';
import { type MapsOwnerResolution, type MapsOwnerScope } from '../storage/maps-owner';
import { compatibleLocationKinds, placeMapArea, placeMapObject, proposeMapParent } from './maps-placement';
import { reconcileRouteLocations } from '../routes/maps-route-updates';
import { geometryMarker } from '../rendering/maps-projection';
import { createLoreInScope, type LoreCreationContext, type SourceIndependentLoreInput } from '../../lore/creation/lore-create';
import type { GenerationOptions } from '../landscape/maps-generator';
import { generateMap } from '../generation/maps-generation';
import { MAP_SCALE_CONTRACTS, mapLayerKinds, scaleForLocation } from '../maps-contracts';
import { childScales, supportedChildGeneration } from '../maps-hierarchy';
import { mapObjectKindLabel } from '../rendering/maps-presentation';
import { planRegeneration, recordCountryPointChanges, staleLayers } from '../generation/maps-regeneration';
import { areaRole, areasCurrent, areasLayer } from '../landscape/maps-v2-areas';
import { establishContinuity, setContinuity } from '../landscape/maps-continuity';
import { withProjection } from '../city/rendering/maps-city-projection';
import { handedObjects, inheritedAreas, inheritedLocations, placeInheritedAreas, planChildLink, planCityCreation, planCityCreationFrame, type ChildSync } from '../landscape/maps-v2-inheritance';
import { generateFramedCity } from '../city/generation/maps-city-frame';
import { mapExtent } from '../landscape/maps-continuity';
import { fitBorder, type BorderFit } from '../landscape/maps-v2-border';
import { acceptSettlement, cityEnvironment, initialSettlement, type CityEnvironment, type CityProfileDraft, type CitySettlement } from '../city/maps-city-profile';
import { isVillageMap, villageFrameKm, villagePopulation, villageEffectivePopulation, validateVillageRecord, type VillageRecord } from '../village/maps-village';
import { cityFrameKm, refitSettlement, settlementFrameNeed } from '../city/maps-city';
import { generateCityV2 } from '../city/generation/maps-city-v2';
import { cityCapabilities, cityCapabilityInput } from '../city/engine/maps-city-lab-profile';
import { standaloneRecipe, type StandaloneTerrainReview } from '../landscape/maps-settlement-terrain';
import { normalizeCityRecipe, type CityRecipe } from '../landscape/maps-v2-recipe';
import { villageCreationLink } from '../village/maps-village-profile';
import type { VillageProfileRequest } from '../village/maps-village-profile-modal';
import { isGeneratedMap, isImageMap, type ImageMapDocument, type MapRecord } from '../image/maps-image-model';

/** A new City's suggestion, read inside the guarded child action before any generation or writes. */
export interface CityCreationReview {
	parent: MapDocument; objectId: string; seed: string; title: string;
	settlement: CitySettlement; environment: CityEnvironment; lorePopulation?: number;
	importImage?: (anchor?: HTMLElement, stillOpen?: () => boolean) => Promise<boolean>; useAtlas?: () => void;
}
export interface CityCreationChoice { profile: CityProfileDraft; surroundings: boolean; }
/** The reviews of standalone settlement creation (Step 7A). `configure` reviews the settlement's profile and its own ground together
 * (the Map configuration dialog); without it, the profile and then the ground are reviewed in turn. Null cancels without writing. */
export interface StandaloneSettlementReview {
	city?: (request: { title: string; draft: CityProfileDraft; settlement: CitySettlement; environment: CityEnvironment; lorePopulation?: number }) => Promise<CityProfileDraft | null>;
	village?: (request: VillageProfileRequest) => Promise<VillageRecord | null>;
	terrain?: (request: StandaloneTerrainReview) => Promise<CityRecipe | null>;
	configure?: (request: StandaloneConfigurationRequest) => Promise<StandaloneConfiguration | null>;
}
/** What a standalone settlement is reviewed with: its suggested profile or Village request, its starting ground, and the frame and
 * refusal any combination of them gives. */
export interface StandaloneConfigurationRequest {
	title: string; kind: 'City' | 'Village'; recipe: CityRecipe;
	city?: { draft: CityProfileDraft; settlement: CitySettlement; environment: CityEnvironment; lorePopulation?: number };
	village?: VillageProfileRequest;
	assess: (recipe: CityRecipe, choice: StandaloneChoice) => { frameKm: readonly [number, number]; issue: string };
}
export interface StandaloneChoice { draft?: CityProfileDraft; record?: VillageRecord; }
export interface StandaloneConfiguration extends StandaloneChoice { recipe: CityRecipe; }
export interface CityCreationOptions {
	/** Explicit image-to-procedural conversion; ordinary creation never replaces a primary. */
	replaceImage?: MapSnapshot<ImageMapDocument>;
	/** The Location's empty primary (`isEmptySettlementMap`, `isEmptyLandscapeMap`), opened from its Location before any source was chosen:
	 * generated in place, keeping its identity. */
	replaceEmpty?: MapSnapshot;
	/** Absent: include countryside. */ surroundings?: boolean;
	/** Native entry points review first. Null cancels the entire child action without writing. */
	reviewProfile?: (request: CityCreationReview) => Promise<CityCreationChoice | null>;
	reviewVillageProfile?: (request: VillageProfileRequest) => Promise<VillageRecord | null>;
}

/** The Location's empty Region, Country or Continent map may be filled as its child map: still exactly the one reviewed, and of the scale its Kind asks for. */
function fillable(existing: MapRecordSnapshot | null, empty: MapSnapshot, scale: MapScale | null | undefined): void {
	if (!existing || existing.path !== empty.path || existing.content !== empty.content || !isEmptyLandscapeMap(existing.document)) throw new Error('This map changed before generation. Reload and review; nothing was created.');
	if (existing.document.scale !== scale) throw new Error(`This Location’s empty map was made for a ${existing.document.scale}, which its Kind no longer is. Delete that empty map, then generate the child map again; nothing was created.`);
}
function keepIdentity(input: MapDocument, empty: MapSnapshot): void { input.mapId = empty.document.mapId; input.revision = empty.document.revision; input.views = structuredClone(empty.document.views); }
/** Location kinds a semantic V2 area may stand for; an unset kind is left for the author to decide. */
const SEMANTIC_AREA_LORE_KINDS: readonly unknown[] = ['Region', 'Natural feature', 'Site'];

export interface PlacementIntent<D extends MapRecord = MapDocument> {
	owner: MapsOwnerScope; expected: MapSnapshot<D>; objectId: string; file: TFile; source: string; stored: string;
	point: MapPoint; state: Exclude<PlacementState, 'unplaced'>; parentPath: string; parentToken: string; conflicts: string[];
	catalogSnapshot: string;
	geometry?: MapGeometry;
	/** The note's Kind, and the other notes of this place the author agreed to replace on the maps that show it. */
	kind?: string; replaces?: ReadonlyMap<string, string>;
}
export interface PlacementProposal { paths: string[]; reason?: string; }

/** Lore remains the semantic authority; this service only orchestrates the existing readers/writers. */
export class MapsLoreService {
	private parentReadings = new Map<string, { revision: number | undefined; link: string | null; kind: string | number | null; kindToken: string; parentToken: string }>();
	private parentScope = '';
	constructor(private app: App, private storage: MapsStorage, private preparation: LoreApplicabilityPreparation,
		private geography: GeographyService, private index: EffectiveLoreIndex,
		private current: () => { owner: MapsOwnerResolution; catalog: LoreTypeCatalog | null }) {}
	readings(path: string): GeographyReadings | undefined {
		if (this.index.geographyReadings) return this.index.geographyReadings(path);
		const content = this.index.content(path); return content === undefined ? undefined : readGeographyFields(content);
	}
	/** Explicit existing-map review, using the same authoritative buffers, eligibility,
	 * owner/catalog and exact-source guards as creation. No Lore or Map writes. */
	async prepareVillageParameters(owner: MapsOwnerScope, expected: MapSnapshot, canProceed: () => boolean): Promise<{ record: VillageRecord; lorePopulation?: number; populationWarning?: string; parent: MapSnapshot | null; current: () => boolean; parentCurrent: () => boolean }> {
		if (!isVillageMap(expected.document)) throw new Error('Population review needs a Village map.');
		const loaded = await this.storage.load(owner, expected.document.mapId);
		if (loaded.path !== expected.path || loaded.content !== expected.content) throw new Error('Village map changed. Reload and review Population.');
		const catalog = JSON.stringify(this.current().catalog), file = this.app.vault.getAbstractFileByPath(expected.document.locationPath);
		if (!(file instanceof TFile)) throw new Error('Restore this Village’s Location Lore before reviewing Population.');
		await this.geography.eligible(file);
		const source = await this.preparation.readAuthoritative(file), guard = this.preparation.guardAuthoritative(file, source);
		if (readGeographyField(source, 'kind').value !== 'Village') throw new Error('This map needs Village Kind in its Location Lore. Review Geography first.');
		const inherited = expected.document.generator.v2!.inherited;
		const parent = inherited ? await this.storage.load(owner, inherited.parentMapId) : null;
		if (inherited && (!parent || parent.document.childMaps.find(b => b.objectId === inherited.parentObjectId)?.childMapId !== expected.document.mapId)) throw new Error('Repair the Region binding before reviewing Population.');
		const reading = readGeographyField(source, 'population');
		const lorePopulation = reading.state === 'valid' && typeof reading.value === 'number' ? reading.value : undefined;
		const record = structuredClone(expected.document.generator.v2!.village!);
		record.provisionalPopulation ??= record.population.value;
		record.population = villageEffectivePopulation(record, lorePopulation);
		// The store owns Map freshness. Do not guard the old child bytes here: a paired
		// resize writes that child before its parent's final guarded write.
		const current = () => { const now = this.current(); return canProceed() && guard()
			&& now.owner.status === 'ready' && JSON.stringify(now.owner.owner) === JSON.stringify(owner) && JSON.stringify(now.catalog) === catalog; };
		// Used before generation and for a child-only Profile save. A paired resize
		// instead passes its captured parent to syncChild's exact byte/revision guards:
		// processMap deliberately invalidates the parent's cache before its own write.
		const parentCurrent = () => !parent || this.storage.isReadCurrent(parent);
		if (!current() || !parentCurrent()) throw new Error('Population inputs changed during review. Nothing was saved.');
		return { record, ...(lorePopulation === undefined ? {} : { lorePopulation }), ...(reading.state === 'invalid' ? { populationWarning: 'Lore Population is malformed and does not override the provisional value. Correct it in Lore Details.' } : {}), parent, current, parentCurrent };
	}
	/** Structural/naming/metadata changes must re-resolve links, even when another note changed.
	 * A plain content save with unchanged Kind/Parent cannot change child discovery. */
	childrenAffected(paths: readonly string[] | undefined, change: LoreIndexChange | undefined): boolean {
		if (!paths || !change || change.reason !== 'modified' || change.namingChanged) return true;
		if (!change.contentChanged) return false;
		return paths.some(path => {
			const prior = this.parentReadings.get(path);
			try {
				const fields = this.readings(path);
				return !!fields && (fields.parent.token !== (prior?.parentToken ?? '') || fields.kind.token !== (prior?.kindToken ?? ''));
			} catch { return !!prior?.link || !!prior?.kindToken; }
		});
	}
	children(ownerPath: string, includeRegionDescendants = false): { path: string; title: string }[] {
		const current = this.current(), catalog = current.catalog, scopeKey = JSON.stringify(current.owner);
		const resolve = loreTypeResolver(catalog);
		if (scopeKey !== this.parentScope) { this.parentReadings.clear(); this.parentScope = scopeKey; }
		const candidates = this.index.all(), paths = new Set(candidates.map(candidate => candidate.path));
		for (const path of this.parentReadings.keys()) if (!paths.has(path)) this.parentReadings.delete(path);
		const eligible = candidates.filter(candidate => {
			if (candidate.path === ownerPath || resolve(candidate.loreType).status !== 'eligible') return false;
			const revision = this.index.contentRevision(candidate.path); let cached = this.parentReadings.get(candidate.path);
			if (!cached || revision === undefined || cached.revision !== revision) {
				let link: string | null = null, kind: string | number | null = null, kindToken = '', parentToken = '';
				try { const fields = this.readings(candidate.path); if (!fields) return false;
					if (fields.parent.state === 'valid') link = String(fields.parent.value);
					kind = fields.kind.value; kindToken = fields.kind.token; parentToken = fields.parent.token;
				} catch { /* Preserve malformed metadata; it defines no parent. */ }
				cached = { revision, link, kind, kindToken, parentToken }; this.parentReadings.set(candidate.path, cached);
			}
			return !!cached.link;
		});
		const direct = eligible.filter(candidate => { const link = this.parentReadings.get(candidate.path)?.link; return link && this.app.metadataCache.getFirstLinkpathDest(link.slice(2, -2), candidate.path)?.path === ownerPath; });
		if (includeRegionDescendants) {
			const regions = new Set(direct.filter(candidate => this.parentReadings.get(candidate.path)?.kind === 'Region').map(candidate => candidate.path));
			direct.push(...eligible.filter(candidate => { const link = this.parentReadings.get(candidate.path)?.link; return link && regions.has(this.app.metadataCache.getFirstLinkpathDest(link.slice(2, -2), candidate.path)?.path ?? ''); }));
		}
		return direct.map(candidate => ({ path: candidate.path, title: candidate.title }));
	}
	proposal(snapshot: MapRecordSnapshot, file: TFile, point: MapPoint): PlacementProposal {
		const doc = snapshot.document; if (isImageMap(doc)) return { paths: [doc.locationPath] };
		// Administrative V2 areas contain points as linked polygons do, part by part; semantic overlays never imply parenthood.
		const proposal = proposeMapParent(point, doc.objects.flatMap(object => {
			const path = object.lorePath, geometry = object.geometry; if (!path || path === file.path || !geometry) return [];
			if (geometry.type === 'polygon') return [{ path, points: geometry.points }];
			return geometry.type === 'multipolygon' && areaRole(doc, object.id) === 'administrative' ? geometry.polygons.map(area => ({ path, points: area.outer, holes: area.holes })) : [];
		}), doc.locationPath);
		return proposal.status === 'ready' ? { paths: [proposal.path] } : { paths: proposal.paths, reason: proposal.reason };
	}
	/** Where this place's note would hang. A place that other maps show too keeps the Parent its note has: linking says which place it is, not what it belongs to. */
	async proposalFor(expected: MapRecordSnapshot, file: TFile, point: MapPoint, objectId?: string): Promise<PlacementProposal> {
		const kept = await this.keptParent(expected, file, objectId); return kept ? { paths: [kept] } : this.proposal(expected, file, point);
	}
	private async keptParent(expected: MapRecordSnapshot, file: TFile, objectId?: string): Promise<string | null> {
		const doc = expected.document, object = objectId ? doc.objects.find(item => item.id === objectId) : undefined;
		if (!isGeneratedMap(doc) || !object?.geometry || object.lorePath || areaRole(doc, object.id) === 'administrative' || (await this.storage.reviewNote(this.ownerOf(), expected as MapSnapshot, object.id)).length < 2) return null;
		const parent = readGeographyField(await this.preparation.readAuthoritative(file), 'parent');
		return parent.state === 'valid' && parent.value ? this.app.metadataCache.getFirstLinkpathDest(String(parent.value).slice(2, -2), file.path)?.path ?? null : null;
	}
	private ownerOf(): MapsOwnerScope { const { owner } = this.current(); if (owner.status !== 'ready') throw new Error('Map owner scope changed.'); return owner.owner; }
	/** What linking this note to the place meets on every map that shows it, this map first. Without a note, what taking the present one away meets. Read only. */
	async reviewNote(owner: MapsOwnerScope, expected: MapRecordSnapshot, objectId: string, path?: string): Promise<SharedNote[]> {
		if (!isGeneratedMap(expected.document)) return [];
		const file = path ? this.app.vault.getAbstractFileByPath(path) : null, kind = file instanceof TFile ? readGeographyField(await this.preparation.readAuthoritative(file), 'kind') : null;
		return this.storage.reviewNote(owner, expected as MapSnapshot, objectId, path, kind?.state === 'valid' ? String(kind.value) : undefined);
	}
	/** Completes a link that only some of the maps showing this place have, or settles which of two notes it has. Only the maps are written; the note stays as it is. */
	async shareNote(owner: MapsOwnerScope, expected: MapSnapshot, objectId: string, path: string, replaces: ReadonlyMap<string, string>, canProceed: () => boolean): Promise<MapSnapshot> {
		const valid = this.linkScope(owner, canProceed), file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) throw new Error('Location Lore is missing. Restore it or unlink the association.');
		await this.geography.eligible(file);
		const source = await this.preparation.readAuthoritative(file), guard = this.preparation.guardAuthoritative(file, source), kind = readGeographyField(source, 'kind');
		return this.storage.shareNote(owner, expected, { objectId, lorePath: path, replaces, ...(kind.state === 'valid' ? { kind: String(kind.value) } : {}) }, () => valid() && guard());
	}
	async prepare<D extends MapRecord>(owner: MapsOwnerScope, expected: MapSnapshot<D>, file: TFile, point: MapPoint, state: 'generated' | 'pinned', objectId?: string, chosenParent?: string, areaGeometry?: MapGeometry): Promise<PlacementIntent<D>> {
		const generated = isGeneratedMap(expected.document) ? expected.document : null;
		if (!generated && state !== 'pinned') throw new Error('Image maps require manually pinned placement.');
		const current = this.current();
		if (current.owner.status !== 'ready' || JSON.stringify(current.owner.owner) !== JSON.stringify(owner)) throw new Error('Map owner scope changed.');
		const loaded = await this.storage.loadRecord(owner, expected.document.mapId);
		if (loaded.content !== expected.content || loaded.path !== expected.path) throw new Error('Map changed; reload and review.');
		// A V2 area's footprint depends on the mesh alone, so only a replaced mesh blocks it; V1 partitions follow their layer's staleness.
		const role = areaGeometry && (!generated || generated.generator.v2) ? areaRole(expected.document, objectId ?? '') : null;
		if (areaGeometry && !generated && (!role || JSON.stringify(areaGeometry) !== JSON.stringify(expected.document.objects.find(o => o.id === objectId)?.geometry))) throw new Error('Choose a saved authored area before linking Lore.');
		if (areaGeometry && generated && (generated.generator.v2 ? !areasCurrent(generated) : staleLayers(generated).includes('subdivisions'))) throw new Error(generated.generator.v2
			? 'Areas were drawn on an earlier mesh. Re-fit areas to the current map before linking Lore.' : 'Subdivisions are stale. Review/regenerate their required inputs before assigning child Lore.');
		await this.geography.eligible(file);
		if (file.path === expected.document.locationPath) throw new Error('A map owner cannot be placed as its own child.');
		const source = await this.preparation.readAuthoritative(file), stored = await this.app.vault.read(file), parent = readGeographyField(source, 'parent');
		if (parent.state === 'invalid') throw new Error('Repair this Location’s parent metadata before placement.');
		const existingParent = parent.value ? this.app.metadataCache.getFirstLinkpathDest(String(parent.value).slice(2, -2), file.path)?.path : null;
		// An area belongs to the map's own Location. A semantic V2 area may instead keep a parent that is one of this map's linked
		// administrative areas (a forest inside a sub-Region); any other existing parent is disclosed as a change.
		const divisions = role === 'semantic' ? (generated ? areasLayer(generated)?.areas.administrative ?? [] : expected.document.objects.filter(o => o.areaRole === 'administrative').map(o => o.id)).flatMap(id => { const path = expected.document.objects.find(object => object.id === id)?.lorePath; return path && path !== file.path ? [path] : []; }) : [];
		// Image coordinates do not establish semantic parenthood. Keep an existing
		// validated parent; a missing parent still uses the explicit ordinary review.
		const kept = existingParent ? await this.keptParent(expected, file, objectId) : null;
		const proposal: PlacementProposal = kept ? { paths: [kept] } : !generated && !areaGeometry && existingParent ? { paths: [existingParent] } : areaGeometry ? { paths: [expected.document.locationPath, ...divisions] } : this.proposal(expected, file, point);
		if (!chosenParent && !areaGeometry && proposal.paths.length !== 1) throw new Error(proposal.reason ?? 'Choose the parent explicitly.');
		const parentPath = chosenParent ?? (areaGeometry && existingParent && proposal.paths.includes(existingParent) ? existingParent : proposal.paths[0]!);
		if (!proposal.paths.includes(parentPath)) throw new Error('Choose a disclosed containing parent.');
		const parentFile = this.app.vault.getAbstractFileByPath(parentPath); if (!(parentFile instanceof TFile)) throw new Error('The proposed parent is unresolved.');
		await this.geography.validateParent(file, this.geography.parentLink(parentFile, file));
		const childKind = readGeographyField(source, 'kind'), parentKind = readGeographyField(await this.preparation.readAuthoritative(parentFile), 'kind');
		const contract = MAP_SCALE_CONTRACTS[expected.document.scale];
		// A V2 administrative area says itself what it is: a Region, or on a Continent a Country or a direct Region. Its Lore must be that,
		// and its parent is the map's own Location, so a direct Region belongs to the Continent and to no Country.
		const areaObject = role === 'administrative' ? expected.document.objects.find(object => object.id === objectId) : undefined, wanted = areaObject ? mapObjectKindLabel(areaObject.kind) : contract.childKind;
		if (role === 'semantic') { if (childKind.state === 'valid' && !SEMANTIC_AREA_LORE_KINDS.includes(childKind.value)) throw new Error('A semantic area stands for a Region, Natural feature or Site. Review this Location’s kind in Geography first.'); }
		else if (areaGeometry && (childKind.state !== 'valid' || childKind.value !== wanted || parentKind.state !== 'valid' || parentKind.value !== contract.locationKind)) throw new Error(`${contract.locationKind} ${areaObject && wanted !== contract.childKind ? `${wanted} ` : ''}areas require ${wanted} Lore and a ${contract.locationKind} owner. Review Geography kind first.`);
		if (generated && !areaGeometry && areaKind(expected.document.scale) && childKind.value === contract.childKind) throw new Error(`Assign ${contract.childKind} Lore to a subdivision area; a ${contract.locationKind} ${contract.childKind} cannot be placed as a point.`);
		if (childKind.state === 'invalid' || parentKind.state === 'invalid') throw new Error('Repair Location kind metadata before placement.');
		const conflicts: string[] = [];
		if (!compatibleLocationKinds(childKind.value, parentKind.value)) conflicts.push('The child and parent kinds conflict. Keeping these author classifications requires an explicit choice.');
		if (parent.value && !existingParent) throw new Error('The current parent is unresolved. Repair it before placement.');
		if (existingParent && existingParent !== parentPath) conflicts.push(`Parent changes from ${existingParent} to ${parentPath}.`);
		const existing = expected.document.objects.find(object => object.id === objectId || (!areaGeometry && object.lorePath === file.path));
		if (existing?.lorePath && existing.lorePath !== file.path) throw new Error('This map object already binds another Location; unlink it deliberately first.');
		if (existing?.geometry && JSON.stringify(existing.geometry) !== JSON.stringify(areaGeometry ?? { type: 'point', point })) conflicts.push(`Replace the existing ${existing.placementState} placement.`);
		if (state === 'generated' && !areaGeometry && existingParent && existingParent !== parentPath) throw new Error('Auto-placement cannot change an existing parent. Use intentional manual placement.');
		const intent = { owner, expected, objectId: existing?.id ?? objectId ?? mapId('object'), file, source, stored, point, state, parentPath, parentToken: parent.token, conflicts,
			catalogSnapshot: JSON.stringify(current.catalog), ...(childKind.state === 'valid' ? { kind: String(childKind.value) } : {}), ...(areaGeometry ? { geometry: structuredClone(areaGeometry) } : {}) };
		if (areaGeometry && generated) placeMapArea(generated, intent.objectId, file.path, areaGeometry, state);
		return intent;
	}
	async prepareArea<D extends MapRecord>(owner: MapsOwnerScope, expected: MapSnapshot<D>, file: TFile, objectId: string, state: 'generated' | 'pinned'): Promise<PlacementIntent<D>> {
		const geometry = expected.document.objects.find(object => object.id === objectId)?.geometry, v2 = geometry?.type === 'multipolygon' && !!areaRole(expected.document, objectId);
		if (!geometry || geometry.type !== 'polygon' && !v2) throw new Error('Choose a generated child area.');
		// The V2 parent is settled inside `prepare` from the area's role and the note's current parent.
		return this.prepare(owner, expected, file, geometryMarker(geometry)!, state, objectId, v2 ? undefined : expected.document.locationPath, geometry);
	}
	async commit<D extends MapRecord>(intent: PlacementIntent<D>, confirmed: boolean, canProceed: () => boolean = () => true): Promise<MapSnapshot<D> | null> {
		if (!confirmed || !canProceed()) return null;
		return this.storage.exclusive(async () => {
			const guards: (() => boolean)[] = [];
			const validScope = () => { const now = this.current(); return canProceed() && now.owner.status === 'ready' && JSON.stringify(now.owner.owner) === JSON.stringify(intent.owner)
				&& JSON.stringify(now.catalog) === intent.catalogSnapshot && guards.every(guard => guard()); };
			if (!validScope()) throw new Error('Placement cancelled or owner scope changed.');
			const renewed = await this.prepare(intent.owner, intent.expected, intent.file, intent.point, intent.state, intent.objectId, intent.parentPath, intent.geometry);
			if (renewed.source !== intent.source || renewed.stored !== intent.stored || JSON.stringify(renewed.conflicts) !== JSON.stringify(intent.conflicts)) throw new Error('Lore changed after confirmation. Review the action again.');
			const parentFile = this.app.vault.getAbstractFileByPath(intent.parentPath); if (!(parentFile instanceof TFile)) throw new Error('Parent moved after preflight.');
			await this.geography.validateParent(intent.file, this.geography.parentLink(parentFile, intent.file), guards);
			const currentParent = readGeographyField(intent.source, 'parent');
			const resolved = currentParent.value ? this.app.metadataCache.getFirstLinkpathDest(String(currentParent.value).slice(2, -2), intent.file.path)?.path : null;
			const change = resolved === intent.parentPath ? null : buildGeographyEdit(intent.source, 'parent', this.geography.parentLink(parentFile, intent.file), intent.parentToken);
			const before = intent.expected.document;
			const placed = intent.geometry ? isImageMap(before) ? (() => { const next = structuredClone(before), object = next.objects.find(o => o.id === intent.objectId)!; object.lorePath = intent.file.path; object.placementState = 'pinned'; return next; })() : placeMapArea(before, intent.objectId, intent.file.path, intent.geometry, intent.state)
				: placeMapObject(before, intent.objectId, intent.file.path, intent.point, intent.state);
			const next = !isImageMap(before) && !isImageMap(placed) ? reconcileRouteLocations(before, placed, { canProceed: validScope }) : placed;
			if (!isImageMap(before) && !isImageMap(next)) recordCountryPointChanges(before, next);
			const attempted = structuredClone(next); attempted.revision = intent.expected.document.revision + 1;
			const attemptedContent = serializeMapRecord(attempted);
			try {
				if (change) await this.preparation.editFile(intent.file, source => { if (source !== intent.source || resolveLoreType(this.current().catalog, geographyType(source)).status !== 'eligible') throw new Error('Lore changed during placement.'); return change; }, validScope);
				const noteAfter = await this.preparation.readAuthoritative(intent.file);
				if (noteAfter !== (change?.content ?? intent.source)) throw new Error('Lore changed before the map save.');
				guards.push(this.preparation.guardAuthoritative(intent.file, noteAfter));
				if (!validScope()) throw new Error('Placement cancelled or scope changed before map save.');
				// The proposal clones this intent's document and the ordinary source gate
				// refuses mode changes, so the returned snapshot retains D.
				return await this.storage.saveRecordLocked(intent.owner, intent.expected, next, validScope, undefined, { kind: intent.kind, replaces: intent.replaces }) as MapSnapshot<D>;
			} catch (error) {
				const failures: string[] = [];
				try { await this.storage.restoreLocked(intent.expected, attemptedContent); } catch (failure) { failures.push(String(failure)); }
				if (change) try { await this.preparation.restoreExact(intent.file, intent.source, change.content, intent.stored); } catch (failure) { failures.push(String(failure)); }
				if (failures.length) {
					let path = '(repair record could not be saved)';
					try { const observedFile = this.app.vault.getAbstractFileByPath(intent.expected.path);
						const observed = async (read: () => Promise<string>) => { try { return await read(); } catch (failure) { return `Could not read observed content: ${failure instanceof Error ? failure.message : 'read failure'}`; } };
						path = await this.storage.repairRecord(intent.owner, { mapPath: intent.expected.path, lorePath: intent.file.path, expectedRevision: intent.expected.document.revision,
						mapBefore: intent.expected.content, mapAttempted: attemptedContent, loreBefore: intent.source, loreStoredBefore: intent.stored, loreAttempted: change?.content,
						observedMap: observedFile instanceof TFile ? await observed(() => this.app.vault.read(observedFile)) : 'Map file is missing or moved.',
						observedLore: await observed(() => this.preparation.readAuthoritative(intent.file)), failures }); } catch { /* The notice still names both surviving paths. */ }
					throw new Error(`Placement failed and needs repair: ${intent.expected.path}, ${intent.file.path}. Before/attempted/observed versions: ${path}. ${failures.join(' ')}`);
				}
				throw error;
			}
		});
	}

	/** A new Location note with no map binding, for the Atlas, whose reference is written separately once it is placed or linked. */
	createLocation(input: SourceIndependentLoreInput, context: () => LoreCreationContext, canProceed: () => boolean): Promise<TFile> { return createLoreInScope(this.app, this.index, input, context, canProceed); }
	async promote<D extends MapRecord>(owner: MapsOwnerScope, expected: MapSnapshot<D>, objectId: string, input: SourceIndependentLoreInput,
		context: () => LoreCreationContext, canProceed: () => boolean, newPoint?: MapPoint, /** Notes of this place on other maps the author agreed to replace. */ replaces?: ReadonlyMap<string, string>): Promise<{ file: TFile; snapshot: MapSnapshot<D> | null; repair?: string }> {
		const object = expected.document.objects.find(item => item.id === objectId);
		const generated = isGeneratedMap(expected.document) ? expected.document : null;
		const area = !!object && (!!generated && !!areaKind(generated.scale) && object.kind === areaKind(generated.scale) && object.geometry?.type === 'polygon'
			|| object.geometry?.type === 'multipolygon' && !!areaRole(expected.document, object.id));
		const point = object?.geometry?.type === 'point' ? object.geometry.point : area ? geometryMarker(object.geometry) : newPoint;
		if (!point || object?.lorePath || (object && object.geometry?.type !== 'point' && !area)) throw new Error('Select an unlinked point or child area to promote.');
		if (!canProceed()) throw new Error('Promotion cancelled.');
		const loaded = await this.storage.loadRecord(owner, expected.document.mapId); if (loaded.content !== expected.content) throw new Error('Map changed before promotion.');
		const file = await createLoreInScope(this.app, this.index, input, context, canProceed);
		try {
			const intent = area ? await this.prepareArea(owner, expected, file, objectId, object.placementState === 'pinned' ? 'pinned' : 'generated')
				: await this.prepare(owner, expected, file, point, 'pinned', objectId);
			if (intent.conflicts.length) throw new Error('The new note has a parent/kind conflict. Review and link the surviving note explicitly.');
			if (replaces) intent.replaces = replaces;
			const snapshot = await this.commit<MapRecord>(intent, true, canProceed); if (!snapshot) throw new Error('Binding cancelled after creation.');
			return { file, snapshot: snapshot as MapSnapshot<D> };
		} catch (error) { return { file, snapshot: null, repair: `Location created at ${file.path}; its map binding is incomplete. Use Link existing Location on the same feature to repair. ${error instanceof Error ? error.message : 'Binding failed.'}` }; }
	}
	/** Region maps that exist under this Country's Location and could be the ground it is generated around: the primary
	 * Region V2 map of each Region Location whose parent is the Country, generated, and not itself generated from a parent
	 * map. Beneath a Continent the same holds for the Country V2 maps of its Countries and the Region V2 maps of its direct
	 * Regions: Locations whose explicit parent is the Continent itself. A Region of one of its Countries is that Country's.
	 * Read from the active Lore index and the owner folder's inventory; nothing is written. */
	async regionMaps(owner: MapsOwnerScope, country: MapSnapshot): Promise<{ path: string; title: string; snapshot: MapSnapshot }[]> {
		const parent = country.document, scales = parent.generator.v2 ? childScales(parent.scale) : []; if (parent.scale === 'region' || !scales.length) return [];
		const kindOf = (path: string) => { try { return String(this.readings(path)?.kind.value ?? '').toLowerCase(); } catch { return ''; } };
		const regions = this.children(parent.locationPath).filter(candidate => (scales as readonly string[]).includes(kindOf(candidate.path)));
		if (!regions.length) return [];
		const catalog = await this.storage.summaryInventory(owner);
		const inventory = await this.storage.documents(owner, new Set(catalog.maps.filter(map => regions.some(region => region.path === map.locationPath)).map(map => map.mapId)));
		// A map whose geography was detached from this one is independent by the author's decision: it is not offered again.
		const detached = new Set(parent.childMaps.filter(binding => binding.continuity?.mode === 'detached').map(binding => binding.childMapId));
		return regions.flatMap(region => { const snapshot = inventory.maps.find(map => map.document.locationPath === region.path), doc = snapshot?.document;
			return snapshot && doc && doc.scale === kindOf(region.path) && doc.generator.id === `${doc.scale}-v2` && doc.layers.length && mapExtent(doc) && !doc.generator.v2?.inherited && !detached.has(doc.mapId) ? [{ path: region.path, title: region.title, snapshot }] : []; });
	}
	/** The Lore side of linking Region maps beneath a Country: every Location is eligible, each Region is a Region whose
	 * explicit parent is the Country, and the Country is a Country. Returns a guard that holds while none of those notes,
	 * the owner or the catalog has changed. No Lore is written: the parent links already say what the binding says. */
	async adoptionGuard(owner: MapsOwnerScope, countryPath: string, regionPaths: readonly string[]): Promise<() => boolean> {
		const current = this.current(), catalog = JSON.stringify(current.catalog);
		if (current.owner.status !== 'ready' || JSON.stringify(current.owner.owner) !== JSON.stringify(owner)) throw new Error('Map owner scope changed.');
		const countryFile = this.app.vault.getAbstractFileByPath(countryPath); if (!(countryFile instanceof TFile)) throw new Error('The Country’s Location Lore is missing.');
		await this.geography.eligible(countryFile);
		const countrySource = await this.preparation.readAuthoritative(countryFile), guards = [this.preparation.guardAuthoritative(countryFile, countrySource)];
		// A Country holds Regions; a Continent holds Countries and Regions directly. Each child's explicit parent is the map's own Location.
		// A World holds Continents.
		const owning = readGeographyField(countrySource, 'kind').value, held: readonly unknown[] = owning === 'World' ? ['Continent'] : owning === 'Continent' ? ['Country', 'Region'] : ['Region'];
		if (owning !== 'Country' && owning !== 'Continent' && owning !== 'World') throw new Error('A Country map needs Country Lore. Review its kind in Geography first.');
		for (const path of regionPaths) {
			const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) throw new Error(`${path} is missing. Restore the Region’s Lore before its map is placed.`);
			await this.geography.eligible(file);
			const source = await this.preparation.readAuthoritative(file), parent = readGeographyField(source, 'parent');
			if (!held.includes(readGeographyField(source, 'kind').value)) throw new Error(owning === 'World' ? `${path} is not Continent Lore. Review its kind in Geography first.` : owning === 'Continent' ? `${path} is neither Country nor Region Lore. Review its kind in Geography first.` : `${path} is not Region Lore. Review its kind in Geography first.`);
			if (parent.state !== 'valid' || this.app.metadataCache.getFirstLinkpathDest(String(parent.value).slice(2, -2), file.path)?.path !== countryPath) throw new Error(owning === 'World' ? `${path} is not a Continent of this World: set its parent in Geography first.` : owning === 'Continent' ? `${path} does not lie directly beneath this Continent: set its parent in Geography first.` : `${path} is not a Region of this Country: set its parent in Geography first.`);
			guards.push(this.preparation.guardAuthoritative(file, source));
		}
		return () => { const now = this.current(); return now.owner.status === 'ready' && JSON.stringify(now.owner.owner) === JSON.stringify(owner) && JSON.stringify(now.catalog) === catalog && guards.every(guard => guard()); };
	}
	/** A guard for an explicit link action: it holds while the owner scope and the catalog are what they were when the action
	 * began. No Lore is read or written: a link is geometry between two maps, and hierarchy, navigation and Lore stay as they are. */
	private linkScope(owner: MapsOwnerScope, canProceed: () => boolean): () => boolean {
		const current = this.current(), catalog = JSON.stringify(current.catalog);
		if (current.owner.status !== 'ready' || JSON.stringify(current.owner.owner) !== JSON.stringify(owner)) throw new Error('Map owner scope changed.');
		return () => { const now = this.current(); return canProceed() && now.owner.status === 'ready' && JSON.stringify(now.owner.owner) === JSON.stringify(owner) && JSON.stringify(now.catalog) === catalog; };
	}
	/** The other map of a link as the store holds it now; the leaf's own snapshot is the one it acted on. */
	private async stored(owner: MapsOwnerScope, mapId: string | undefined): Promise<MapSnapshot | null> {
		const found = mapId ? (await this.storage.documents(owner, new Set([mapId]))).maps.find(map => map.document.mapId === mapId) : undefined; return found ? this.storage.cloneSnapshot(found) : null;
	}
	/** **Detach geography** from either map of a link: `objectId` names the linked area when `leaf` is the parent map, and is
	 * null when `leaf` is the linked child map. Returns the leaf's own map as accepted. The binding, the hierarchy, navigation
	 * and every Lore note are untouched; only the continuity between the two maps ends, in one transaction. */
	async detachGeography(owner: MapsOwnerScope, leaf: MapSnapshot, objectId: string | null, canProceed: () => boolean): Promise<MapSnapshot> {
		const valid = this.linkScope(owner, canProceed);
		if (objectId !== null) {
			const child = await this.stored(owner, leaf.document.childMaps.find(binding => binding.objectId === objectId)?.childMapId);
			return (await this.storage.detachChild(owner, leaf, objectId, child, valid)).parent;
		}
		const held = leaf.document.generator.v2?.inherited; if (!held) throw new Error('This map’s geography is not linked to a parent area.');
		const parent = await this.stored(owner, held.parentMapId);
		// A child whose parent map is gone has nobody to stay continuous with: its own block is released alone.
		if (!parent) return this.storage.releaseChild(owner, leaf, valid);
		const saved = await this.storage.detachChild(owner, parent, held.parentObjectId, leaf, valid);
		if (!saved.child) throw new Error('This map no longer holds the geography of that link. Reload and review.');
		return saved.child;
	}
	/** **Regenerate border** from a linked child map: the map takes the border its area has on the parent now and keeps the
	 * rest. Generation runs first and writes nothing; the two maps are then saved as one transaction. */
	async fitBorder(owner: MapsOwnerScope, leaf: MapSnapshot, options: GenerationOptions, canProceed: () => boolean): Promise<{ snapshot: MapSnapshot; fit: BorderFit }> {
		const valid = this.linkScope(owner, () => canProceed() && !options.signal.aborted), held = leaf.document.generator.v2?.inherited;
		const parent = held ? await this.stored(owner, held.parentMapId) : null; if (!held || !parent) throw new Error('This map’s geography is not linked to a parent map that can be read.');
		const fit = await fitBorder(parent.document, leaf.document, options);
		if (!valid()) throw new Error('Regenerate border cancelled or scope changed. Nothing was saved.');
		const saved = await this.storage.fitChild(owner, parent, leaf, fit.objectId, fit.child, renewed => fit.link(fit.parent, renewed), valid); return { snapshot: saved.child, fit };
	}
	/** **Propagate to parent** from a linked child map: returns the child as accepted and how many places were carried up. */
	async propagateToParent(owner: MapsOwnerScope, leaf: MapSnapshot, canProceed: () => boolean): Promise<{ snapshot: MapSnapshot; places: number }> {
		const valid = this.linkScope(owner, canProceed), held = leaf.document.generator.v2?.inherited;
		const parent = held ? await this.stored(owner, held.parentMapId) : null; if (!held || !parent) throw new Error('This map’s geography is not linked to a parent map that can be read.');
		const saved = await this.storage.propagateChild(owner, parent, leaf, valid); return { snapshot: saved.child, places: saved.places };
	}
 private async imageAreaChildMap(owner: MapsOwnerScope, expected: MapSnapshot<ImageMapDocument>, objectId: string, create: boolean, seed: string, options: GenerationOptions, canProceed: () => boolean, empty?: MapSnapshot): Promise<MapSnapshot<ImageMapDocument>> {
  const current=this.current(), catalog=JSON.stringify(current.catalog), doc=expected.document, object=doc.objects.find(o=>o.id===objectId);
  if(current.owner.status!=='ready'||JSON.stringify(current.owner.owner)!==JSON.stringify(owner))throw new Error('Map owner scope changed.');
  const loaded=await this.storage.loadRecord(owner,doc.mapId);if(loaded.path!==expected.path||loaded.content!==expected.content)throw new Error('Parent map changed. Reload and review.');
  if(!object?.lorePath)throw new Error('Link the area to Location Lore first.');
  const file=this.app.vault.getAbstractFileByPath(object.lorePath),parentFile=this.app.vault.getAbstractFileByPath(doc.locationPath);
  if(!(file instanceof TFile)||!(parentFile instanceof TFile))throw new Error('Location Lore is missing.');
  await this.geography.eligible(file);await this.geography.eligible(parentFile);
  const source=await this.preparation.readAuthoritative(file),parentSource=await this.preparation.readAuthoritative(parentFile),kind=readGeographyField(source,'kind'),parentKind=readGeographyField(parentSource,'kind');
  if(kind.state!=='valid'||String(kind.value).toLowerCase()!==object.kind||parentKind.state!=='valid'||String(parentKind.value).toLowerCase()!==doc.scale)throw new Error('Location Kind no longer matches its area or parent map. Review Geography first.');
  const guards=[this.preparation.guardAuthoritative(file,source),this.preparation.guardAuthoritative(parentFile,parentSource)];
  const valid=()=>{const now=this.current();return canProceed()&&!options.signal.aborted&&now.owner.status==='ready'&&JSON.stringify(now.owner.owner)===JSON.stringify(owner)&&JSON.stringify(now.catalog)===catalog&&guards.every(g=>g());};
  const existing=await this.storage.primaryRecord(owner,file.path);
  if(!valid())throw new Error('Child action cancelled or scope changed.');
  if(!create){if(!existing)throw new Error('No primary map exists for this Location.');return this.storage.bindChild(owner,expected,objectId,existing,valid);}
  if(empty)fillable(existing,empty,scaleForLocation(kind.value));
  else if(existing)throw new Error('This Location already has a primary map. Bind the existing map instead.');
  const nativeSource=this.storage.imageSourceGuard(owner,doc.image);
  try {
   const boundary=imageAreaChildBoundary(doc,objectId),proof=await readMapImage(this.app.vault,owner,doc.image);
   const input=emptyMap(boundary.scale,{kind:owner.kind,id:owner.id},file.path,seed),config=input.generator.v2!;
   if(empty)keepIdentity(input,empty);
   config.recipe.extent={widthKm:boundary.transform.childKm[0],heightKm:boundary.transform.childKm[1]};
   if(config.recipe.scale!=='world'&&config.recipe.scale!=='city')delete config.recipe.size;
   config.authoredBoundary={polygons:boundary.polygons,extent:[...boundary.transform.childKm]};
   const proceed=()=>valid()&&proof.current()&&nativeSource.current();if(!proceed())throw new Error('Image changed before child generation.');
   const generated=await generateMap(input,planRegeneration(input,{requested:mapLayerKinds(input),seed}),options);
   return await(empty?this.storage.convertImageChild(owner,expected,objectId,empty,generated,proceed):this.storage.createChild(owner,expected,objectId,generated,proceed));
  } finally {nativeSource.release();}

 }

	async childMap(owner: MapsOwnerScope, expected: MapSnapshot, objectId: string, create: boolean, seed: string, options: GenerationOptions, canProceed: () => boolean, city?: CityCreationOptions): Promise<MapSnapshot>;
	async childMap(owner: MapsOwnerScope, expected: MapSnapshot<ImageMapDocument>, objectId: string, create: boolean, seed: string, options: GenerationOptions, canProceed: () => boolean, city?: CityCreationOptions): Promise<MapSnapshot<ImageMapDocument>>;
	async childMap(owner: MapsOwnerScope, expectedRecord: MapRecordSnapshot, objectId: string, create: boolean, seed: string, options: GenerationOptions, canProceed: () => boolean, city: CityCreationOptions = {}): Promise<MapRecordSnapshot> {
		if (isImageMap(expectedRecord.document)) return this.imageAreaChildMap(owner, expectedRecord as MapSnapshot<ImageMapDocument>, objectId, create, seed, options, canProceed, city.replaceEmpty);
		const expected = expectedRecord as MapSnapshot;
		const current = this.current(), catalog = JSON.stringify(current.catalog);
		const loaded = await this.storage.load(owner, expected.document.mapId);
		if (loaded.path !== expected.path || loaded.content !== expected.content) throw new Error('Parent map changed. Reload and review.');
		const object = expected.document.objects.find(item => item.id === objectId);
		if (!object?.lorePath) throw new Error('Link the parent object to Location Lore first.');
		const file = this.app.vault.getAbstractFileByPath(object.lorePath), parentFile = this.app.vault.getAbstractFileByPath(expected.document.locationPath);
		if (!(file instanceof TFile) || !(parentFile instanceof TFile)) throw new Error('Location Lore is missing. Restore or unlink the association.');
		await this.geography.eligible(file); await this.geography.eligible(parentFile);
		const source = await this.preparation.readAuthoritative(file), parentSource = await this.preparation.readAuthoritative(parentFile);
		const guards = [this.preparation.guardAuthoritative(file, source), this.preparation.guardAuthoritative(parentFile, parentSource)];
		const valid = () => { const now = this.current(); return canProceed() && !options.signal.aborted && now.owner.status === 'ready'
			&& JSON.stringify(now.owner.owner) === JSON.stringify(owner) && JSON.stringify(now.catalog) === catalog && guards.every(guard => guard()); };
		if (!valid()) throw new Error('Child action cancelled or scope changed.');
		const existingRecord = await this.storage.primaryRecord(owner, file.path);
		if (existingRecord && isImageMap(existingRecord.document) && (!city.replaceImage || existingRecord.path !== city.replaceImage.path || existingRecord.content !== city.replaceImage.content)) throw new Error('This Location has an image primary map. Open it to change its source.');
		if (city.replaceImage && (!existingRecord || !isImageMap(existingRecord.document) || existingRecord.document.mapId !== city.replaceImage.document.mapId)) throw new Error('The image primary changed before conversion.');
		const landscape = !!city.replaceEmpty && isEmptyLandscapeMap(city.replaceEmpty.document);
		if (city.replaceEmpty && !landscape && (!existingRecord || existingRecord.path !== city.replaceEmpty.path || existingRecord.content !== city.replaceEmpty.content || !isEmptySettlementMap(existingRecord.document))) throw new Error('This map changed before generation. Reload and review; nothing was created.');
		const replaced = city.replaceImage ?? city.replaceEmpty;
		const existing = existingRecord && !isImageMap(existingRecord.document) && !city.replaceEmpty ? existingRecord as MapSnapshot : null;
		const kind = readGeographyField(source, 'kind');
		const contract = MAP_SCALE_CONTRACTS[expected.document.scale], childScale = scaleForLocation(kind.value);
		// A City map is anchored on a City placed as a point on a Region V2 map, the one map whose ground is fine enough to hand it down.
		// Kind is Lore's: a map object's own kind never makes a place a City.
		const isCity = kind.state === 'valid' && kind.value === 'City', isVillage = kind.state === 'valid' && kind.value === 'Village';
		if (city.replaceImage && (!isCity && !isVillage || isVillage !== (city.replaceImage.document.settlement === 'village'))) throw new Error('Location Kind no longer agrees with this image settlement map. Review Geography before converting it.');
		if (landscape) fillable(existingRecord, city.replaceEmpty!, isCity || isVillage ? 'city' : childScale);
		if (city.replaceEmpty && !landscape && (!isCity && !isVillage || isVillage !== isVillageMap(city.replaceEmpty.document))) throw new Error('Location Kind no longer agrees with this map. Review Geography, then open the map again from the Location.');
		if (isVillage && readGeographyField(parentSource, 'kind').value !== 'Region') throw new Error('A Village child map needs Region Kind in its parent Location Lore. Review Geography first; nothing was changed.');
		// A Village map is anchored the same way, on a Village placed as a point there (Village Stage 2).
		if (isVillage && (expected.document.generator.id !== 'region-v2' || object.geometry?.type !== 'point' || !expected.document.layers.length)) throw new Error('A Village map is generated from a Village placed as a point on a generated Region V2 map. Open the Region map that holds this Village and create its map there.');
		if (isCity && (expected.document.generator.id !== 'region-v2' || object.geometry?.type !== 'point' || !expected.document.layers.length)) throw new Error('A City map is generated from a City placed as a point on a generated Region V2 map. Open the Region map that holds this City and create its map there.');
		if (expected.document.scale === 'city') throw new Error('A City or Village map holds no child maps.');
		// A V2 Continent binds Country maps to its Countries and Region maps to its direct Regions; every other map binds its one child kind.
		const kinds: readonly unknown[] = expected.document.generator.id === 'continent-v2' ? ['Country', 'Region'] : isCity ? ['City'] : isVillage ? ['Village'] : [contract.childKind];
		if (expected.document.scale !== 'region' && (kind.state !== 'valid' || !kinds.includes(kind.value) || object.kind !== String(kind.value).toLowerCase()
			|| readGeographyField(parentSource, 'kind').value !== contract.locationKind || existing && (existing.document.scale !== childScale ||
				(existing.document.generator.id !== `saga-${childScale}` && existing.document.generator.id !== `${childScale}-v2`))))
			throw new Error(`${contract.locationKind} ${contract.childKind} bindings require ${contract.childKind} Lore, a ${contract.locationKind} owner and a supported ${childScale ?? contract.childKind.toLowerCase()} child map. Repair the mismatch before binding.`);
		if (isCity && existing && (existing.document.generator.id !== 'city-v2' || isVillageMap(existing.document))) throw new Error('City bindings require City Lore and a City child map. Repair the mismatch before binding.');
		if (isVillage && existing && !isVillageMap(existing.document)) throw new Error('Village bindings require Village Lore and a Village child map. Repair the mismatch before binding.');
		if (!create) {
			if (!existing) throw new Error('No valid primary map exists for this Location. Restore its map or generate a supported child explicitly.');
			return this.storage.bindChild(owner, expected, objectId, existing, valid);
		}
		if (existing) throw new Error('This Location already has a primary map. Bind the existing map instead.');
		const retainImage = (input: MapDocument) => {
			if (!replaced) return;
			if (landscape) { keepIdentity(input, city.replaceEmpty!); return; }
			const overlays = input.views[0]?.overlays;
			input.mapId = replaced.document.mapId; input.revision = replaced.document.revision;
			input.objects.push(...structuredClone(replaced.document.objects));
			input.views = replaced.document.views.map(v => ({ id: v.id, name: v.name, visibleLayers: [], ...(overlays ? { overlays: [...overlays] } : {}) }));
			input.childMaps.push(...structuredClone(replaced.document.childMaps));
		};
		if (kind.state !== 'valid' || !childScale && !isVillage || !supportedChildGeneration(kind.value) || !kinds.includes(kind.value)) throw new Error('New child generation supports Region, Country and Continent Locations at their explicit parent scale, and City and Village Locations placed on a Region. Edit Kind in Geography or bind an existing map.');
		if (isVillage) {
			// A Village's frame follows authoritative population/Profile and inherited ground; its request is saved with the
			// map, and the Village engine generates its structure on the ground the Region hands down. Lore is read, never written.
			const reading = readGeographyField(source, 'population'), lorePopulation = reading.state === 'valid' && typeof reading.value === 'number' ? reading.value : undefined;
			const suggested = object.generatedPopulation, unusableSuggestion = suggested !== undefined && (!Number.isSafeInteger(suggested) || suggested < 1 || suggested > 10000);
			const population = villagePopulation(city.reviewVillageProfile && unusableSuggestion ? undefined : suggested, reading);
			let record: VillageRecord = { version: 1, profile: { form: null, livelihood: null, supporting: null }, population };
			let link = villageCreationLink(expected.document, objectId, record);
			if (!link) throw new Error('This Village cannot be anchored on its Region map. Review its placement there; nothing was created.');
			const input = emptyMap('city', { kind: owner.kind, id: owner.id }, file.path, seed);
			input.generator.v2!.recipe = link.recipe; input.generator.v2!.inherited = link.inherited; input.objects.push(...inheritedLocations(expected.document, link.inherited));
			if (city.reviewVillageProfile) {
				record.provisionalPopulation = population.value; record.population = villageEffectivePopulation(record, lorePopulation);
				const populationWarning = [reading.state === 'invalid' ? 'Lore Population is malformed and does not override the provisional value. Correct it in Lore Details.' : '', unusableSuggestion && lorePopulation === undefined ? 'The Region suggestion is outside the supported Village range; the provisional starting suggestion is 300.' : ''].filter(Boolean).join(' ');
				const reviewed = await city.reviewVillageProfile({ title: file.basename, seed, record, document: input, ...(lorePopulation === undefined ? {} : { lorePopulation }), ...(populationWarning ? { populationWarning } : {}), creation: { parent: expected.document, objectId } });
				if (!valid()) throw new Error('Child action cancelled or Lore changed during Village profile review.');
				if (!reviewed) return expected;
				validateVillageRecord(reviewed);
				if (JSON.stringify(reviewed.population) !== JSON.stringify(villageEffectivePopulation(reviewed, lorePopulation))) throw new Error('Village Population changed during review. Nothing was created.');
				record = structuredClone(reviewed); link = villageCreationLink(expected.document, objectId, record);
				if (!link) throw new Error('This Village cannot be framed on its Region. Nothing was created.');
				input.generator.v2!.recipe = link.recipe; input.generator.v2!.inherited = link.inherited;
				input.objects = inheritedLocations(expected.document, link.inherited);
			}
			input.generator.v2!.village = record;
			retainImage(input);
			const generated = await generateMap(input, planRegeneration(input, { requested: mapLayerKinds(input), seed }), options);
			if (!valid()) throw new Error('Child action cancelled or Lore changed during generation.');
			const bind = (bound: MapDocument, child: MapDocument) => withProjection(setContinuity(bound, objectId, establishContinuity(bound, objectId, child, link.transform, link.anchors.map(anchor => anchor.ref))), objectId, child);
			if (replaced) return this.storage.convertImageChild(owner, expected, objectId, replaced, generated, valid, bind);
			return this.storage.createChild(owner, expected, objectId, generated, valid, bind);
		}
		if (!childScale) throw new Error('New child generation needs a supported map scale.');
		const input = emptyMap(childScale, { kind: owner.kind, id: owner.id }, file.path, seed);
		// A Region, Country or Continent child of a V2 administrative area is the same ground: its extent, footprint and parent-visible geography
		// come from the area, and the continuity record is written with the binding. Any other child keeps independent geometry.
		// A City child is anchored on its point: its first frame is sized from explicit Lore Population where valid and otherwise the map's provisional one, and fitted to the Region's ground.
		const population = readGeographyField(source, 'population');
		const lorePopulation = population.state === 'valid' ? Number(population.value) : undefined;
		// A City's frame and its first profile are settled together, so the map begins in the frame its own City asks for.
		let founded = isCity ? planCityCreation(expected.document, objectId, seed, { ...(lorePopulation === undefined ? {} : { population: lorePopulation }), ...(city.surroundings === undefined ? {} : { surroundings: city.surroundings }) }) : null;
		if (founded && city.reviewProfile) {
			input.generator.v2!.recipe = founded.link.recipe; input.generator.v2!.inherited = founded.link.inherited;
			const choice = await city.reviewProfile({ parent: expected.document, objectId, seed, title: file.basename, settlement: founded.settlement, environment: cityEnvironment(input), ...(lorePopulation === undefined ? {} : { lorePopulation }) });
			if (!valid()) throw new Error('Child action cancelled or Lore changed during profile review.');
			if (!choice) return expected;
			founded = planCityCreation(expected.document, objectId, seed, { ...(lorePopulation === undefined ? {} : { population: lorePopulation }), surroundings: choice.surroundings, profile: choice.profile });
		}
		const planned = isCity ? founded?.link ?? null
			: childScale === 'region' || childScale === 'country' || childScale === 'continent' ? planChildLink(expected.document, objectId) : null, link = planned?.scale === childScale ? planned : null;
		if (isCity && !link) throw new Error('This City cannot be anchored on its Region map. Review its placement there; nothing was created.');
		if (link) { input.generator.v2!.recipe = link.recipe; input.generator.v2!.inherited = link.inherited; input.objects.push(...inheritedLocations(expected.document, link.inherited), ...handedObjects(expected.document, objectId)); }
		// Every City begins with its reviewed draft, or the unedited suggestion for noninteractive callers. Its seed is
		// the City's own on this Region, not the map's: regenerating ground never rerolls demographics. Lore is read, never written.
		if (isCity && link && founded) input.generator.v2!.settlement = founded.settlement;
		// Initial City creation uses the seed its profile/frame were reviewed with.
		// The unlocked seed still rerolls on later whole-map regeneration.
		retainImage(input);
		const plan = planRegeneration(input, { requested: mapLayerKinds(input), ...(isCity ? { seed } : {}) });
		let framing: ChildSync | null = null;
		const generated = isCity && link ? await generateFramedCity(input, plan, options, frame => {
			const parent = replaced ? { ...expected.document, childMaps: expected.document.childMaps.filter(b => b.objectId !== objectId) } : expected.document;
			framing = planCityCreationFrame(parent, input, frame); return framing.input;
		}) : await generateMap(input, plan, options);
		const finalHeld = generated.generator.v2?.inherited;
		// Linked areas of the parent inside the footprint need the child's mesh, so they are placed once it exists.
		const inherited = link && finalHeld ? inheritedAreas(expected.document, finalHeld) : [];
		// Generation already validates its complete result. With no areas to place, retain that private result.
		const document = inherited.length ? placeInheritedAreas(generated, inherited) : generated;
		if (!valid()) throw new Error('Child action cancelled or Lore changed during generation.');
		const framed = framing as ChildSync | null;
		const bind = framed ? framed.link : link ? (bound: MapDocument, child: MapDocument) => withProjection(setContinuity(bound, objectId, establishContinuity(bound, objectId, child, link.transform, link.anchors.map(anchor => anchor.ref))), objectId, child) : undefined;
		if (replaced) return this.storage.convertImageChild(owner, expected, objectId, replaced, document, valid, bind);
		return this.storage.createChild(owner, expected, objectId, document, valid, bind);
	}
	/** A City or Village map generated without a Region (Step 7A): the Location's own primary, on ground its compact terrain recipe
	 * makes, founded where generation finds dry ground. Lore is read, never written; nothing is linked, projected or written to any
	 * other map, so placing the Location on a Region or Country later gives navigation only. Both reviews come before generation;
	 * every guard is checked again before the one write, and a cancelled or failed attempt writes nothing. */
	async standaloneSettlementMap(owner: MapsOwnerScope, file: TFile, options: GenerationOptions, canProceed: () => boolean, review: StandaloneSettlementReview,
		/** The Location's empty City or Village primary, generated in place with its identity kept. */ replace?: MapSnapshot): Promise<MapSnapshot | null> {
		const current = this.current(), catalog = JSON.stringify(current.catalog);
		if (current.owner.status !== 'ready' || JSON.stringify(current.owner.owner) !== JSON.stringify(owner)) throw new Error('Map owner scope changed.');
		await this.geography.eligible(file);
		const source = await this.preparation.readAuthoritative(file), guard = this.preparation.guardAuthoritative(file, source);
		const valid = () => { const now = this.current(); return canProceed() && !options.signal.aborted && now.owner.status === 'ready'
			&& JSON.stringify(now.owner.owner) === JSON.stringify(owner) && JSON.stringify(now.catalog) === catalog && guard(); };
		const kind = readGeographyField(source, 'kind'), village = kind.state === 'valid' && kind.value === 'Village';
		if (kind.state !== 'valid' || kind.value !== 'City' && !village) throw new Error('A standalone settlement map needs City or Village Kind in its Location Lore. Review Geography first; nothing was created.');
		const primary = await this.storage.primaryRecord(owner, file.path);
		if (primary && !(replace && primary.path === replace.path && primary.content === replace.content && isEmptySettlementMap(primary.document) && isVillageMap(replace.document) === village))
			throw new Error(replace ? 'This map changed before generation. Reload and review; nothing was created.' : 'This Location already has a primary map. Open it instead; nothing was created.');
		if (!valid()) throw new Error('Map creation cancelled or Lore changed. Nothing was created.');
		const reading = readGeographyField(source, 'population'), lorePopulation = reading.state === 'valid' && typeof reading.value === 'number' ? reading.value : undefined;
		const seed = crypto.randomUUID(), input = emptyMap('city', { kind: owner.kind, id: owner.id }, file.path, seed), config = input.generator.v2!;
		if (replace) { input.mapId = replace.document.mapId; input.revision = replace.document.revision; input.views = structuredClone(replace.document.views); }
		config.recipe = standaloneRecipe();
		// The frame follows the reviewed profile or Village request; the issue is what refuses this ground for it.
		let frame: (recipe: CityRecipe, choice: StandaloneChoice) => CityRecipe, request: StandaloneConfigurationRequest;
		if (village) {
			// A Village's frame follows its population and parameters, as a linked one's does before the Region fits it.
			const population = villagePopulation(undefined, reading);
			const record: VillageRecord = { version: 1, profile: { form: null, livelihood: null, supporting: null }, population, provisionalPopulation: population.value, localPoint: [.5, .5] };
			record.population = villageEffectivePopulation(record, lorePopulation); config.village = record;
			frame = (recipe, choice) => { const held = choice.record ?? record, [widthKm, heightKm] = villageFrameKm(held.population.value, held.profile); return normalizeCityRecipe({ ...recipe, extent: { widthKm, heightKm }, surroundings: held.profile.countryside !== 'near' }); };
			request = { title: file.basename, kind: 'Village', recipe: frame(config.recipe, {}), village: { title: file.basename, seed, record, document: input, standalone: true, ...(lorePopulation === undefined ? {} : { lorePopulation }),
					...(reading.state === 'invalid' ? { populationWarning: 'Lore Population is malformed and does not override the provisional value. Correct it in Lore Details.' } : {}) },
				assess: (recipe, choice) => { const held = choice.record ?? record, sized = frame(recipe, choice), water = sized.constraints.landform !== 'landlocked' || sized.constraints.lakes.max > 0 || !!sized.local?.river;
					return { frameKm: [sized.extent.widthKm, sized.extent.heightKm], issue: held.profile.livelihood === 'fishing' && !water ? 'Fishing needs a landing on a sea, lake or river; a stream is too small. Choose a coast, an island, a lake or a river, or another livelihood.' : '' }; } };
		} else {
			// The first suggestion is made as a linked City's is; the profile review follows, and the ground the City is generated on accepts it.
			const settlement = initialSettlement(seed, input, lorePopulation ?? 5000, lorePopulation), suggested: CityProfileDraft = { seed: settlement.seed, roll: settlement.roll, profile: settlement.profile, locked: settlement.locked };
			const sized = (recipe: CityRecipe, profile: CityProfileDraft): MapDocument => {
				const doc: MapDocument = { ...input, generator: { ...input.generator, v2: { ...config, recipe, settlement: acceptSettlement(profile, cityEnvironment(input), lorePopulation) } } };
				const [widthKm, heightKm] = cityFrameKm(settlementFrameNeed(doc, lorePopulation)!); doc.generator.v2!.recipe = normalizeCityRecipe({ ...recipe, extent: { widthKm, heightKm } }); return doc;
			};
			frame = (recipe, choice) => sized(recipe, choice.draft ?? suggested).generator.v2!.recipe as CityRecipe;
			request = { title: file.basename, kind: 'City', recipe: frame(config.recipe, {}), city: { draft: suggested, settlement, environment: cityEnvironment(input), ...(lorePopulation === undefined ? {} : { lorePopulation }) },
				assess: (recipe, choice) => { const doc = sized(recipe, choice.draft ?? suggested), extent = doc.generator.v2!.recipe.extent; return { frameKm: [extent.widthKm, extent.heightKm], issue: cityCapabilities(cityCapabilityInput(doc)).issues.join(' ') }; } };
		}
		// Without one combined review, the profile and then the ground are reviewed in turn, as separate steps.
		const configure = review.configure ?? (async (asked: StandaloneConfigurationRequest): Promise<StandaloneConfiguration | null> => {
			const choice: StandaloneChoice = {};
			if (asked.village && review.village) { const reviewed = await review.village(asked.village); if (!valid()) throw new Error('Map creation cancelled or Lore changed during Village review. Nothing was created.'); if (!reviewed) return null; choice.record = reviewed; }
			if (asked.city && review.city) { const reviewed = await review.city({ title: asked.title, ...asked.city }); if (!valid()) throw new Error('Map creation cancelled or Lore changed during profile review. Nothing was created.'); if (!reviewed) return null; choice.draft = reviewed; }
			if (!review.terrain) throw new Error('Standalone creation needs a terrain review. Nothing was created.');
			const recipe = await review.terrain({ title: asked.title, kind: asked.kind, recipe: frame(asked.recipe, choice), assess: next => asked.assess(next, choice), ...(asked.kind === 'City' ? { surroundings: asked.recipe.surroundings } : {}) });
			return recipe ? { ...choice, recipe } : null;
		});
		const chosen = await configure(request);
		if (!valid()) throw new Error('Map creation cancelled or Lore changed during review. Nothing was created.');
		if (!chosen) return null;
		if (chosen.record) {
			validateVillageRecord(chosen.record);
			if (JSON.stringify(chosen.record.population) !== JSON.stringify(villageEffectivePopulation(chosen.record, lorePopulation))) throw new Error('Village Population changed during review. Nothing was created.');
			// The point is a placeholder until generation founds the Village on its ground.
			chosen.record = { ...structuredClone(chosen.record), localPoint: [.5, .5] };
		}
		const issue = request.assess(chosen.recipe, chosen).issue; if (issue) throw new Error(`${issue} Nothing was created.`);
		config.recipe = frame(chosen.recipe, chosen);
		if (chosen.record) config.village = chosen.record;
		const draft = village ? null : chosen.draft ?? request.city!.draft;
		if (draft) config.settlement = acceptSettlement(draft, cityEnvironment(input), lorePopulation);
		const plan = planRegeneration(input, { requested: mapLayerKinds(input), seed });
		// A City's reviewed profile is accepted again on the ground it is founded on, so it begins current.
		const generated = draft ? await generateCityV2(input, plan, options, undefined, physical => refitSettlement(physical, lorePopulation, true)) : await generateMap(input, plan, options);
		if (!valid()) throw new Error('Map creation cancelled or Lore changed during generation. Nothing was created.');
		return replace ? this.storage.save(owner, replace, generated, valid) : this.storage.createStandalone(owner, generated, valid);
	}
}
